import { normalizeRole } from "./auth.js";
import { can, requireOrganizationPermission } from "./permissions.js";
import { getAccessGovernanceCapabilities } from "./access-governance.js";
import {
  getDb, getManagementTotals, getOrganizationById,
  managementColumns, sanitizeOrganization,
} from "./organizations.js";
import { resolveOrganizationPolicy } from "./organization-limit-service.js";
import { withRequestSchema } from "./request-schema.js";
import { sha256 } from "./ticket-export-domain.js";

const permissions = {
  users: "users.view",
  limits: "limits.view",
  organization: "organization.view",
};

function forbidden() {
  return Object.assign(new Error("Acesso indisponível."), { status: 403, code: "FORBIDDEN" });
}

// Management screens need a current membership, even if the old session still
// names this organization. Validate the live profile at the end of each read.
// Include the actor's effective rights only in the server-side digest.
export async function checkManagementAccess(env, org, user, permission, revision = false) {
  // The users and access-governance GETs can target another organization in
  // Admin. A super admin needs no delegation or membership for these reads.
  // Projects revision digests still include the complete access snapshot.
  if (!revision && user.role === "super_admin" &&
      (permission === undefined || permission === permissions.users)) {
    const actor = await getDb(env).prepare(`
      SELECT u.role FROM users u JOIN organizations o ON o.id = ? AND o.active = 1
      WHERE u.id = ? AND u.active = 1
    `).bind(org, user.id).first();
    if (!actor || normalizeRole(actor.role) !== user.role) throw forbidden();
    return actor;
  }

  const { organization_users: members } = await managementColumns(env);
  const active = members.has("active") ? " AND (ou.active = 1 OR ou.active IS NULL)" : "";
  // organizationPermissionAllows requires an explicit grant for these roles.
  // Recheck it in the same snapshot as membership and denials. Revision
  // digests still need the full list, ordinary reads only the requested right.
  const needsGrant = Boolean(permission) && (user.role === "viewer" || user.role === "editor");
  const now = new Date().toISOString();
  const params = revision ? [user.role, now] : needsGrant ? [now, permission] : [];
  const access = await getDb(env).prepare(`
    SELECT u.role, ou.access_level AS membership,
    (SELECT json_group_array(permission) FROM (
      SELECT permission FROM user_permission_denials
      WHERE user_id = u.id AND organization_id = o.id ORDER BY permission)) denials
    ${revision ? `,
    (SELECT json_group_array(json_array(permission, scope_type)) FROM (
      SELECT permission, scope_type FROM role_permissions
      WHERE role = ? AND active = 1 AND scope_type IN ('organization','global')
      ORDER BY permission,scope_type)) roleGrants` : ""}
    ${revision || needsGrant ? `,
    (SELECT json_group_array(json_array(permission, organization_id, expires_at)) FROM (
      SELECT permission, organization_id, expires_at FROM user_permissions
      WHERE user_id = u.id AND (organization_id = o.id OR (organization_id IS NULL AND project_id IS NULL))
        AND active = 1 AND (expires_at IS NULL OR julianday(expires_at) > julianday(?))
        ${revision ? "" : "AND permission = ?"}
      ORDER BY permission,organization_id,expires_at)) grants` : ""}
    FROM users u JOIN organizations o ON o.id = ? AND o.active = 1
    LEFT JOIN organization_users ou ON ou.user_id = u.id AND ou.organization_id = o.id${active}
    WHERE u.id = ? AND u.active = 1
  `).bind(...params, org, user.id).first();
  if (!access || normalizeRole(access.role) !== user.role) throw forbidden();
  if (user.role !== "super_admin" && (
    Number(user.activeOrganizationId) !== Number(org) || !access.membership ||
    (permission && JSON.parse(access.denials).includes(permission))
  )) throw forbidden();
  if (needsGrant) {
    // A short grant can expire while the database request is in flight.
    const receivedAt = Date.now();
    const valid = JSON.parse(access.grants).some(([code, , expires]) =>
      code === permission && (expires === null || Date.parse(expires) > receivedAt));
    if (!valid) throw forbidden();
  }
  return access;
}

// Access to the organization and access to its metrics are separate decisions.
// The same projection is used by the GET and the revision check.
export async function readOrganizationSummary(env, org, user) {
  const organization = await getOrganizationById(env, org);
  const decision = await can(env, user, "organization.metrics.view", {
    organizationId: org, scopeType: "organization",
  });
  const metrics = decision.allowed ? await getManagementTotals(env, org) : null;
  return sanitizeOrganization(organization, metrics);
}

// Include the visible fields instead of a MAX(updated_at) watermark. Membership,
// permission and older profile changes can occur without touching the latest row.
async function teamRevision(env, org, now) {
  const { organization_users: members, users } = await managementColumns(env);
  const fields = ["name", "full_name", "email", "role", "active", "created_at", "updated_at"]
    .filter(name => users.has(name)).map(name => "u." + name);
  if (members.has("created_at")) fields.push("ou.created_at");
  const row = await getDb(env).prepare(`
    WITH team AS MATERIALIZED (
      SELECT u.id, json_array(u.id,ou.access_level,${fields.join(",")}) AS data
      FROM organization_users ou JOIN users u ON u.id = ou.user_id
      WHERE ou.organization_id = ?
        ${members.has("active") ? "AND (ou.active = 1 OR ou.active IS NULL)" : ""}
      ORDER BY u.id
    ) SELECT
      (SELECT json_group_array(json(data)) FROM team) people,
      (SELECT json_group_array(json_array(user_id,permission)) FROM (
        SELECT g.user_id,g.permission FROM user_permissions g JOIN team t ON g.user_id=t.id
        WHERE g.organization_id=? AND (g.active=1 OR g.active IS NULL)
          AND (g.expires_at IS NULL OR g.expires_at > ?) ORDER BY g.user_id,g.permission
      )) grants,
      (SELECT json_group_array(json_array(user_id,permission)) FROM (
        SELECT d.user_id,d.permission FROM user_permission_denials d JOIN team t ON d.user_id=t.id
        WHERE d.organization_id=? ORDER BY d.user_id,d.permission
      )) denials
  `).bind(org, org, now, org).first();
  if (!row) throw new Error("Incomplete team revision");
  return sha256([org, row]);
}

async function limitsRevision(env, org) {
  const organization = await getOrganizationById(env, org);
  const usage = await getManagementTotals(env, org, "limitsRevision");
  return sha256([org, resolveOrganizationPolicy(organization, env), usage]);
}

export async function readManagementRevision(source, request, org, section) {
  if (!Object.hasOwn(permissions, section)) {
    throw Object.assign(new Error("Invalid management section"), { status: 400 });
  }
  const env = withRequestSchema(source);
  const context = { organizationId: org, scopeType: "organization", resourceType: "organization" };
  const permission = permissions[section];
  const { user } = await requireOrganizationPermission(env, request, permission, context, { audit: false });
  const parts = {};
  let delegationExpiry = null;
  let metrics = false;
  if (section === "users") {
    const [people, capabilities, limits] = await Promise.all([
      teamRevision(env, org, new Date().toISOString()),
      getAccessGovernanceCapabilities(env, org, user),
      can(env, user, "limits.view", context),
    ]);
    parts.people = people;
    parts.governance = await sha256(capabilities);
    if (capabilities.reason === "DELEGATION_ACTIVE") delegationExpiry = capabilities.delegation.expiresAt;
    if (limits.allowed) parts.limits = await limitsRevision(env, org);
  } else if (section === "organization") {
    const summary = await readOrganizationSummary(env, org, user);
    metrics = Boolean(summary.metrics);
    parts.organization = await sha256(summary);
  } else {
    parts.limits = await limitsRevision(env, org);
  }

  const access = await checkManagementAccess(env, org, user, permission, true);
  const deadlines = [user.sessionExpiresAt, delegationExpiry,
    ...JSON.parse(access.grants).map(grant => grant[2])].filter(Boolean)
    .map(value => Date.parse(value)).filter(Number.isFinite);
  const expiresAt = deadlines.length ? new Date(Math.min(...deadlines)).toISOString() : null;
  const accessRevision = await sha256([
    org, section, user.id, access, metrics, Boolean(parts.limits), parts.governance,
  ]);
  const revision = await sha256([accessRevision, parts]);
  return { ok: true, revision, accessRevision, parts, expiresAt };
}
