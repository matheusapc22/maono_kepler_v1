import { normalizeRole, requireSession, sha256Hex } from "./auth.js";
import { getActiveOrganizationId } from "./projects.js";
import { listProjectsForActiveOrganization, recentProjectExpiry, sortByUpdatedAtDesc } from "./project-list.js";
import { primarySaveEnvironment } from "./project-save-protocol.js";

function forbidden() {
  return Object.assign(new Error("Acesso ao catálogo indisponível."), { status: 403 });
}

// Both reads use the current session's organization, including for super admins.
// Check membership independently of the project rows so that a revoked user
// and an authorized person with an empty catalog never share a result.
async function currentMembership(env, user, org) {
  if (!org || Number(getActiveOrganizationId(user)) !== Number(org)) throw forbidden();
  const actor = await env.DB.prepare(`
    SELECT u.role, ou.access_level AS membership
    FROM users u
    JOIN organizations o ON o.id = ? AND o.active = 1
    LEFT JOIN organization_users ou ON ou.organization_id = o.id AND ou.user_id = u.id
    WHERE u.id = ? AND u.active = 1
  `).bind(org, user.id).first();
  if (!actor || normalizeRole(actor.role) !== user.role ||
      (user.role !== "super_admin" && !actor.membership)) throw forbidden();
  return actor.membership;
}

// Derive the response and the initial marker from the same rows. Only the
// background check uses the smaller column set. Descriptions are versioned by
// metadata_version and project configuration changes by config_revision.
export async function projectCatalog(env, user, projects) {
  const org = Number(getActiveOrganizationId(user));
  if (!org) return null;
  const membership = await currentMembership(env, user, org);

  const now = Date.now();
  const favoriteIds = projects.favoritesUnavailable ? null : [];
  const recentIds = [], content = [], access = [];
  let nextExpiry = Infinity;
  for (const p of sortByUpdatedAtDesc(projects)) {
    if (Number(p.organizationId) !== org) throw forbidden();
    const expiry = recentProjectExpiry(p);
    if (expiry > now) {
      recentIds.push(p.id);
      nextExpiry = Math.min(nextExpiry, expiry);
    }
    if (p.favorite) favoriteIds?.push(p.id);
    access.push([p.id, p.accessLevel, p.canEditMetadata]);
    content.push([
      p.id, p.slug, p.name, p.metadataVersion, p.createdAt, p.updatedAt, p.createdBy, p.updatedBy,
      p.lifecycle?.version, p.lifecycle?.state, p.configRevision,
      p.thumbnailStatus, p.thumbnailRevision, p.thumbnailUpdatedAt, p.artifactId, p.jobState, p.thumbnailAttempts,
    ]);
  }
  // Reordering by date alone must not be mistaken for an access change.
  access.sort((left, right) => left[0] - right[0]);
  const accessRevision = await sha256Hex(JSON.stringify([org, user.id, user.role, membership, access]));
  const revision = await sha256Hex(JSON.stringify([
    accessRevision, projects[0]?.organization, content, recentIds, favoriteIds,
  ]));
  return {
    recentIds, favoriteIds, serverTime: new Date(now).toISOString(),
    nextExpiryAt: Number.isFinite(nextExpiry) ? new Date(nextExpiry).toISOString() : null,
    revision, accessRevision,
  };
}

export async function readProjectCatalogRevision(source, request, org) {
  const env = primarySaveEnvironment(source);
  const user = await requireSession(env, request);
  if (!org || Number(getActiveOrganizationId(user)) !== Number(org)) throw forbidden();
  const projects = await listProjectsForActiveOrganization(env, user, { revisionOnly: true });
  const { revision, accessRevision } = await projectCatalog(env, user, projects);
  return { ok: true, revision, accessRevision };
}
