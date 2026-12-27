// The organization lifecycle and its catch-all handler are pinned by V4.
// Intercept only the document read, applying visibility BEFORE pagination.
import { requirePermission } from "../../../_lib/permissions.js";
import { check, integer, ManagementError } from "../../../_lib/organization-management-contract.js";
import { requireManagementReady, organizationRow } from "../../../_lib/organization-management-service.js";
import { visibleFileSql } from "../../../_lib/project-file-protection.js";
import { visibilityDb } from "../../../_lib/project-trash-visibility.js";
import { trashGuardEnabled } from "../../../_lib/project-trash-write-guard.js";

export async function onRequest({ request, env, next }) {
  const url = new URL(request.url);
  const route = url.pathname.split("/").filter(Boolean);
  if (request.method !== "GET" || route.length !== 6 ||
      route.slice(0, 4).join("/") !== "api/admin/organization-management/organizations" ||
      route[5] !== "documents") return next();

  const requestId = crypto.randomUUID();
  const respond = (value, status = 200) => Response.json(value, {
    status,
    headers: {
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "X-Request-Id": requestId,
    },
  });
  const authorize = (organizationId) => requirePermission(env, request, "admin.panel.access",
    organizationId == null ? { scopeType: "global" } : { scopeType: "organization", organizationId },
    { audit: false, auditOnSuccess: false, resourceType: "organization", resourceId: organizationId ?? "management" });
  try {
    if (!trashGuardEnabled(env)) return next();
    const { user } = await authorize(null);
    check(user?.role === "super_admin", "A gestão global é restrita ao Super Admin.", 403,
      "MANAGEMENT_SUPER_ADMIN_REQUIRED");
    await requireManagementReady(env);
    const id = integer(route[4]);
    await authorize(id);
    await organizationRow(env, id);
    const page = integer(url.searchParams.get("page") || 1, "Página");
    const { results } = await visibilityDb(env).prepare(`
      SELECT id, name, file_type fileType, size_bytes sizeBytes, folder_id folderId,
             is_project isProject, created_at createdAt
      FROM organization_files
      WHERE organization_id=? AND active=1 AND status='ACTIVE'
        AND deleted_at IS NULL AND purged_at IS NULL${visibleFileSql(env)}
      ORDER BY name COLLATE NOCASE, id LIMIT 21 OFFSET ?
    `).bind(id, (page - 1) * 20).all();
    return respond({ ok: true, files: results.slice(0, 20), page, hasMore: results.length > 20, readOnly: true });
  } catch (error) {
    const status = Number(error.status || error.statusCode) || 503;
    const denied = status === 401 || status === 403;
    return respond({ ok: false, error: {
      message: error instanceof ManagementError ? error.message : denied ? "Acesso negado." : "Consulta indisponível.",
      code: error instanceof ManagementError || denied ? error.code : "PROJECT_TRASH_CHECK_UNAVAILABLE",
      category: denied ? "PERMISSION" : "INFRASTRUCTURE",
      retryable: status === 503, requestId,
    } }, status);
  }
}
