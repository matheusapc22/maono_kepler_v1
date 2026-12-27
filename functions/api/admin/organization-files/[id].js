import { visibleFileSql } from "../../../_lib/project-file-protection.js";
import {
  assertFileStillUnlinked,
  UNLINKED_PROJECT_FILE_SQL,
} from "../../../_lib/project-file-protection.js";
import {
  errorResponse,
  jsonResponse,
  methodNotAllowed,
  readJsonBody,
} from "../../../_lib/http.js";
import { requireSession } from "../../../_lib/auth.js";
import { requirePermission } from "../../../_lib/permissions.js";
import { deleteDropboxPath } from "../../../_lib/dropbox.js";
import { logAudit } from "../../../_lib/projects.js";
import { isInternalOrganizationFile } from "../../../_lib/project-internal-files.js";

function normalizePositiveInteger(value) {
  const numberValue = Number(value);

  return Number.isInteger(numberValue) && numberValue > 0 ? numberValue : null;
}

function isUnsafeDropboxDeletePath(path) {
  const normalizedPath = String(path || "")
    .trim()
    .replace(/\\/g, "/")
    .replace(/\/+$/g, "");

  return (
    !normalizedPath ||
    normalizedPath === "/" ||
    normalizedPath === "." ||
    normalizedPath === ".."
  );
}

function publicOrganizationFile(row) {
  return {
    id: row.id,
    organizationId: row.organization_id,
    name: row.name,
    fileName: row.file_name,
    fileType: row.file_type,
    sizeBytes: row.size_bytes,
    isProject: Boolean(row.is_project),
    active: Boolean(row.active),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

async function requireAdminPanelAccessForOrganizationFile(
  env,
  request,
  user,
  file,
  action,
) {
  const organizationId = normalizePositiveInteger(file.organization_id);

  return requirePermission(
    env,
    request,
    "admin.panel.access",
    {
      organizationId,
      scopeType: "organization",
    },
    {
      user,
      resourceType: "organization_file",
      resourceId: file.id,
      auditAction: action,
      auditOnSuccess: false,
    },
  );
}

async function getOrganizationFile(env, fileId) {
  return env.DB.prepare(
    `SELECT *
     FROM organization_files
     WHERE id = ?${visibleFileSql(env)}
     LIMIT 1`,
  )
    .bind(fileId)
    .first();
}

async function updateOrganizationFile(env, current, body) {
  const fileId = current.id;
  const name = String(body?.name ?? current.name).trim();
  const isProject =
    body?.isProject === true
      ? 1
      : body?.isProject === false
        ? 0
        : Number(current.is_project || 0);
  const active =
    body?.active === true
      ? 1
      : body?.active === false
        ? 0
        : Number(current.active || 0);

  if (!name) {
    return {
      error: errorResponse(
        "Informe o nome do arquivo.",
        400,
        "ORGANIZATION_FILE_NAME_REQUIRED",
      ),
    };
  }

  const withdrawing = (current.active && !active) || (current.is_project && !isProject);
  const updated = await env.DB.prepare(
    `UPDATE organization_files
     SET name = ?, is_project = ?, active = ?, updated_at = CURRENT_TIMESTAMP
     WHERE id = ? AND active IS ? AND is_project IS ?
       ${withdrawing ? `AND ${UNLINKED_PROJECT_FILE_SQL}` : ""}
     RETURNING *`,
  )
    .bind(name, isProject, active, fileId, current.active, current.is_project)
    .first();

  if (!updated) return { error: protectedFileConflict() };
  return { file: updated };
}

function protectedFileConflict() {
  return errorResponse(
    "O arquivo mudou ou está protegido por um projeto.",
    409,
    "ORGANIZATION_FILE_PROJECT_PROTECTED",
  );
}

async function deleteOrganizationFile(env, current, hardDeleteDropbox) {
  const file = await env.DB.prepare(
    `UPDATE organization_files
     SET active = 0, is_project = 0, updated_at = CURRENT_TIMESTAMP
     WHERE id = ? AND organization_id IS ? AND dropbox_path = ?
       AND ${UNLINKED_PROJECT_FILE_SQL}
     RETURNING *`,
  )
    .bind(current.id, current.organization_id, current.dropbox_path)
    .first();

  if (!file) return { error: protectedFileConflict() };

  if (hardDeleteDropbox) {
    await assertFileStillUnlinked(env.DB, file);
    await deleteDropboxPath(env, file.dropbox_path);
  }
  return { file };
}

export async function onRequest(context) {
  const { request, env, params } = context;

  try {
    const sessionUser = await requireSession(env, request);
    const fileId = normalizePositiveInteger(params.id);

    if (!fileId) {
      return errorResponse(
        "ID do arquivo inválido.",
        400,
        "ORGANIZATION_FILE_ID_INVALID",
      );
    }

    const currentFile = await getOrganizationFile(env, fileId);

    if (!currentFile || isInternalOrganizationFile(currentFile)) {
      return errorResponse(
        "Arquivo não encontrado.",
        404,
        "ORGANIZATION_FILE_NOT_FOUND",
      );
    }

    if (request.method === "GET") {
      await requireAdminPanelAccessForOrganizationFile(
        env,
        request,
        sessionUser,
        currentFile,
        "admin.organization_files.view",
      );

      return jsonResponse({
        ok: true,
        file: publicOrganizationFile(currentFile),
      });
    }

    if (request.method === "PUT" || request.method === "PATCH") {
      const { user } = await requireAdminPanelAccessForOrganizationFile(
        env,
        request,
        sessionUser,
        currentFile,
        "admin.organization_files.update",
      );

      const body = await readJsonBody(request);
      const { file, error } = await updateOrganizationFile(
        env,
        currentFile,
        body,
      );

      if (error) {
        return error;
      }

      await logAudit(env, {
        userId: user.id,
        action: "admin.organization_files.update",
        details: {
          fileId,
          organizationId: file.organization_id,
          fileName: file.file_name,
          name: file.name,
          fileType: file.file_type,
          isProject: Boolean(file.is_project),
          active: Boolean(file.active),
        },
      });

      return jsonResponse({
        ok: true,
        file: publicOrganizationFile(file),
      });
    }

    if (request.method === "DELETE") {
      const url = new URL(request.url);
      const hardDeleteDropbox = url.searchParams.get("dropbox") === "true";

      const { user } = await requireAdminPanelAccessForOrganizationFile(
        env,
        request,
        sessionUser,
        currentFile,
        hardDeleteDropbox
          ? "admin.organization_files.delete_dropbox"
          : "admin.organization_files.deactivate",
      );

      if (hardDeleteDropbox && isUnsafeDropboxDeletePath(currentFile.dropbox_path)) {
        await logAudit(env, {
          userId: user.id,
          action: "admin.organization_files.delete_dropbox",
          details: {
            fileId,
            organizationId: currentFile.organization_id,
            fileName: currentFile.file_name,
            fileType: currentFile.file_type,
            hardDeleteDropbox: true,
            result: "denied",
            reason: "DROPBOX_ROOT_DELETE_BLOCKED",
          },
        });

        return errorResponse(
          "Não é permitido excluir a raiz do Dropbox.",
          400,
          "DROPBOX_ROOT_DELETE_BLOCKED",
        );
      }

      const { file, error } = await deleteOrganizationFile(
        env,
        currentFile,
        hardDeleteDropbox,
      );

      if (error) {
        return error;
      }

      await logAudit(env, {
        userId: user.id,
        action: hardDeleteDropbox
          ? "admin.organization_files.delete_dropbox"
          : "admin.organization_files.deactivate",
        details: {
          fileId,
          organizationId: file.organization_id,
          fileName: file.file_name,
          fileType: file.file_type,
          hardDeleteDropbox,
          deactivatedProjects: [],
        },
      });

      return jsonResponse({
        ok: true,
        deactivatedProjects: 0,
      });
    }

    return methodNotAllowed(["GET", "PUT", "PATCH", "DELETE"]);
  } catch (error) {
    return errorResponse(
      error.message,
      error.status || 500,
      error.code || "ADMIN_ORGANIZATION_FILE_ERROR",
    );
  }
}
