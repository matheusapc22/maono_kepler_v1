import { SESSION_COOKIE_NAME, sha256Hex } from "./auth.js";
import { getCookie, errorResponse } from "./http.js";
import { requirePermission } from "./permissions.js";
import { visibilityDb } from "./project-trash-visibility.js";
import { trashGuardEnabled, trashCheckUnavailable } from "./project-trash-write-guard.js";

export const trashAdminHeaders = {
  "Cache-Control": "private, no-store",
  Vary: "Cookie",
  "X-Content-Type-Options": "nosniff",
};

export class TrashAdminError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function trashAdminErrorResponse(error) {
  // errorResponse records code, status and correlation ID only. Do not log
  // provider errors, cookies, command keys or the typed project name.
  const safe = error instanceof TrashAdminError ? error : trashCheckUnavailable();
  return errorResponse(safe.message, safe.status, safe.code, null, { headers: trashAdminHeaders });
}

const unauthorized = () => new TrashAdminError(401, "AUTH_SESSION_EXPIRED", "Sessão inválida ou expirada.");
const denied = () => new TrashAdminError(403, "AUTH_PERMISSION_DENIED", "Acesso restrito à organização ativa.");
const invalid = () => new TrashAdminError(400, "PROJECT_TRASH_INVALID_REQUEST", "Confira os dados da confirmação.");

const sessionSql = `
  FROM sessions s JOIN users u ON u.id = s.user_id
  LEFT JOIN organizations org ON org.id = s.active_organization_id
  WHERE s.token_hash = ? AND julianday(s.expires_at) > julianday('now') AND u.active = 1`;

// A global Super Admin still has to select an explicit, live session scope.
// Repeat this predicate inside every command, including after provider I/O.
const authoritySql = `u.role = 'super_admin' AND org.active = 1
  AND NOT EXISTS (SELECT 1 FROM organization_deletions d WHERE d.organization_id = org.id)
  AND NOT EXISTS (SELECT 1 FROM user_permission_denials n
    WHERE n.user_id = u.id AND n.organization_id = org.id AND n.permission = 'admin.panel.access')`;

export function trashAdminFence({ actorId, organizationId, tokenHash }) {
  return {
    sql: `EXISTS (SELECT 1 ${sessionSql} AND u.id = ? AND org.id = ? AND ${authoritySql})`,
    args: [tokenHash, actorId, organizationId],
  };
}

export async function requireTrashAdmin(env, request) {
  if (!trashGuardEnabled(env)) throw trashCheckUnavailable();
  const url = new URL(request.url);
  const origin = request.headers.get("Origin");
  if ((origin !== null && origin !== url.origin) ||
      ![null, "same-origin", "none"].includes(request.headers.get("Sec-Fetch-Site")) ||
      (request.method === "POST" && (origin !== url.origin || request.headers.get("X-Maono-Management") !== "1"))) {
    throw denied();
  }
  let token;
  try { token = getCookie(request, SESSION_COOKIE_NAME); } catch { throw unauthorized(); }
  if (!token) throw unauthorized();
  const tokenHash = await sha256Hex(token);
  // Never fall back to a profile organization when the session has no selection.
  const user = await visibilityDb(env).prepare(`
    SELECT u.id, u.role, u.active, s.active_organization_id AS activeOrganizationId,
           (${authoritySql}) AS eligible ${sessionSql}`).bind(tokenHash).first();
  if (!user) throw unauthorized();
  const organizationId = user.activeOrganizationId;
  if (user.eligible !== 1 || !Number.isSafeInteger(organizationId) || organizationId < 1) throw denied();
  try {
    await requirePermission(env, request, "admin.panel.access", { organizationId, scopeType: "organization" },
      { user, auditOnSuccess: false });
  } catch (error) {
    if (error?.status === 403) throw denied();
    throw error;
  }
  return { db: visibilityDb(env), actorId: user.id, organizationId, tokenHash };
}

export async function readTrashCommand(request) {
  const key = request.headers.get("Idempotency-Key");
  if (!key || !/^[A-Za-z0-9_-]{16,128}$/.test(key) ||
      request.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
    throw invalid();
  }
  const reader = request.body?.getReader();
  if (!reader) throw invalid();
  const bytes = new Uint8Array(4096);
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (size + value.byteLength > bytes.length) {
        await reader.cancel();
        throw invalid();
      }
      bytes.set(value, size);
      size += value.byteLength;
    }
    const body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, size)));
    if (!body || typeof body !== "object" || Array.isArray(body)) throw invalid();
    return { key, body };
  } catch {
    throw invalid();
  } finally {
    reader.releaseLock();
  }
}
