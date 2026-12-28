import { STRATEGY_EDIT_PERMISSION, strategyEditEnabled } from "./access-governance.js";
import { guardedAudit } from "./owner-retention.js";
import {
  getDb, getTableColumns, parsePositiveInteger,
  listOrganizationUsers as listMembers,
  grantOrganizationPermission as grantStandard,
  revokeOrganizationPermission as revokeStandard,
} from "./organizations.js";

// Keep E1-B at the users HTTP boundary. The shared organization service is
// also a reviewed dependency of the historical deletion operator.
function createApiError(message, status, code) {
  return Object.assign(new Error(message), { status, code });
}

function getActorRole(actor) {
  const role = String(actor?.role || "viewer").trim().toLowerCase();
  if (!["viewer", "editor", "owner", "admin", "super_admin"].includes(role)) {
    throw createApiError("Role inválida.", 400, "INVALID_ROLE");
  }
  return role;
}

// The general listing includes project grants. Only retain the number of
// active, direct strategy grants for each member, in the original order.
// Never add a permission that was absent from the authorized list.
export async function listOrganizationUsers(env, organizationId) {
  const users = await listMembers(env, organizationId);
  const permission = STRATEGY_EDIT_PERMISSION;
  if (!users.some(user => user.permissions.includes(permission))) return users;

  const counts = new Map();
  if (strategyEditEnabled(env)) {
    const columns = await getTableColumns(env, "user_permissions");
    if (columns.has("organization_id") && columns.has("project_id")) {
      const where = ["organization_id = ?", "permission = ?", "project_id IS NULL"];
      const args = [parsePositiveInteger(organizationId, "organizationId"), permission];
      if (columns.has("active")) where.push("(active = 1 OR active IS NULL)");
      if (columns.has("expires_at")) {
        where.push("(expires_at IS NULL OR expires_at > ?)");
        args.push(new Date().toISOString());
      }
      const { results } = await getDb(env).prepare(
        `SELECT user_id, count(*) AS n FROM user_permissions WHERE ${where.join(" AND ")} GROUP BY user_id`,
      ).bind(...args).all();
      for (const row of results) counts.set(String(row.user_id), row.n);
    }
  }
  return users.map(user => {
    let remaining = counts.get(String(user.id)) ?? 0;
    return { ...user, permissions: user.permissions.filter(code => code !== permission || remaining-- > 0) };
  });
}

// The generic permission writer accepts legacy schemas and may clear a denial.
// Strategy editing requires the canonical direct scope and preserves all denials.
async function changeStrategyAccess(env, organizationId, userId, actor, grant) {
  if (!strategyEditEnabled(env) || getActorRole(actor) !== "super_admin") {
    throw createApiError("Acesso indisponível.", 403, "STRATEGY_GRANT_FORBIDDEN");
  }
  const db = getDb(env);
  const permission = STRATEGY_EDIT_PERMISSION;
  const authority = `EXISTS (SELECT 1 FROM users a JOIN organization_users m ON m.organization_id=?1 AND m.user_id=?2
    JOIN users u ON u.id=m.user_id
    WHERE a.id=?3 AND a.active=1 AND lower(trim(a.role))='super_admin'
      AND NOT EXISTS (SELECT 1 FROM organization_deletions d WHERE d.organization_id=?1)
      ${grant ? "AND u.active=1 AND lower(trim(u.role))='admin'" : ""})`;
  const scope = "organization_id=?1 AND user_id=?2 AND permission=?4 AND project_id IS NULL AND active=1";
  const mutation = grant
    ? `INSERT INTO user_permissions (organization_id,user_id,permission,project_id,active)
       SELECT ?1,?2,?4,NULL,1 WHERE ${authority}
       AND NOT EXISTS (SELECT 1 FROM user_permission_denials WHERE organization_id=?1 AND user_id=?2 AND permission=?4)
       AND NOT EXISTS (SELECT 1 FROM user_permissions WHERE ${scope}
         AND (expires_at IS NULL OR julianday(expires_at)>julianday('now')))`
    : `UPDATE user_permissions SET active=0 WHERE ${scope} AND ${authority}`;
  const action = grant ? "permission.grant" : "permission.revoke";
  const details = { organizationId, resourceType: "user", resourceId: userId, result: "success", metadata: { permission } };
  try {
    await db.batch([
      db.prepare(mutation).bind(organizationId, userId, actor.id, permission),
      guardedAudit(env, { sql: "changes()>0", args: [] }, { userId: actor.id, action, details }),
      // Require one receipt, including when a single revoke closes duplicate local grants.
      db.prepare("INSERT INTO project_save_transaction_guard(value) SELECT 0 WHERE changes()<>1"),
    ]);
  } catch (error) {
    if (!/CHECK constraint failed: value\s*=\s*1\b/i.test(String(error?.message))) throw error;
    throw createApiError("Recarregue os acessos da organização.", 409, "STRATEGY_GRANT_CONFLICT");
  }
  return { userId, organizationId, permission };
}

export function grantOrganizationPermission(env, organizationId, targetUserId, permission, actor, options) {
  if (permission !== STRATEGY_EDIT_PERMISSION) {
    return grantStandard(env, organizationId, targetUserId, permission, actor, options);
  }
  return changeStrategyAccess(env, parsePositiveInteger(organizationId, "organizationId"),
    parsePositiveInteger(targetUserId, "userId"), actor, true);
}

export function revokeOrganizationPermission(env, organizationId, targetUserId, permission, actor) {
  if (permission !== STRATEGY_EDIT_PERMISSION) {
    return revokeStandard(env, organizationId, targetUserId, permission, actor);
  }
  return changeStrategyAccess(env, parsePositiveInteger(organizationId, "organizationId"),
    parsePositiveInteger(targetUserId, "userId"), actor, false);
}
