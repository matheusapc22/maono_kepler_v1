import { trashGuardEnabled } from "../../../../../_lib/project-trash-write-guard.js";
import { requireOrganizationPermission } from "../../../../../_lib/permissions.js";
import {
  fileDownloadHeaders,
  getFileDropboxPath,
  getOrganizationOrThrow,
  getRouteParam,
  methodNotAllowed,
  parsePositiveInteger,
} from "../../../../../_lib/organizations.js";
import {
  downloadOrganizationBinary,
  findVisibleOrganizationFile,
  organizationFileErrorResponse,
  organizationFileRequestId,
  recordOrganizationFileAudit,
} from "../../../../../_lib/organization-files.js";
import { requireProjectGeoJsonAccess } from "../../../../../_lib/geojson-access.js";
import {
  requireOrganizationStorageReady,
} from "../../../../../_lib/organization-storage-readiness.js";

export async function onRequest(context) {
  if (context.request.method === "GET") return onRequestGet(context);
  return methodNotAllowed(context.request.method, ["GET"]);
}

export async function onRequestGet({ env, request, params }) {
  const requestId = organizationFileRequestId(request);

  try {
    const organizationId = parsePositiveInteger(
      getRouteParam(params, "id"),
      "organizationId",
    );
    const fileId = parsePositiveInteger(
      getRouteParam(params, "fileId"),
      "fileId",
    );

    const { user } = await requireOrganizationPermission(
      env,
      request,
      "document.download",
      {
        organizationId,
        scopeType: "organization",
        resourceType: "document",
        resourceId: fileId,
      },
      {
        auditAction: "document.download",
        resourceType: "document",
        resourceId: fileId,
        auditOnSuccess: false,
      },
    );

    const organization = await getOrganizationOrThrow(env, organizationId);
    const file = await findVisibleOrganizationFile(
      env,
      fileId,
      organizationId,
    );

    if (!file) {
      const error = new Error("Arquivo não encontrado.");
      error.status = 404;
      error.code = "ORGANIZATION_FILE_NOT_FOUND";
      error.stage = "file.lookup";
      error.publicMessage = error.message;
      throw error;
    }

    const unavailable =
      file.deleted_at ||
      file.purged_at ||
      file.active === 0 ||
      String(file.status || "").toUpperCase() === "TRASHED";
    if (unavailable) {
      const error = new Error("Arquivo não encontrado.");
      error.status = 404;
      error.code = "ORGANIZATION_FILE_NOT_FOUND";
      error.stage = "file.lookup";
      error.publicMessage = error.message;
      throw error;
    }

    await requireProjectGeoJsonAccess(
      env,
      request,
      user,
      organizationId,
      file,
      { surface: "document.download", auditAllowed: true },
    );

    requireOrganizationStorageReady(organization, {
      operation: "document.download.readiness",
    });

    const dropboxPath = getFileDropboxPath(file);
    if (!dropboxPath) {
      const error = new Error("Arquivo sem caminho de armazenamento.");
      error.status = 500;
      error.code = "ORGANIZATION_FILE_PATH_MISSING";
      error.stage = "file.metadata";
      throw error;
    }

    const dropboxResponse = await downloadOrganizationBinary(env, dropboxPath);
    if (trashGuardEnabled(env)) {
      try {
        const current = await findVisibleOrganizationFile(env, fileId, organizationId);
        if (!current || getFileDropboxPath(current) !== dropboxPath) {
          throw Object.assign(new Error("Arquivo não encontrado."), {
            status: 404, code: "ORGANIZATION_FILE_NOT_FOUND", stage: "file.lookup",
          });
        }
      } catch (error) {
        try { await dropboxResponse.body?.cancel(); } catch { /* best effort */ }
        throw error;
      }
    }

    await recordOrganizationFileAudit(env, {
      request,
      requestId,
      userId: user.id,
      organizationId,
      projectId: file.project_id || null,
      action: "document.download",
      fileId,
      fileName: file.original_name || file.name || file.file_name,
      size: file.size_bytes || file.size || null,
    });

    return new Response(dropboxResponse.body, {
      status: 200,
      headers: {
        ...fileDownloadHeaders(file, dropboxResponse),
        "X-Request-Id": requestId,
        "Cache-Control": "private, no-store",
      },
    });
  } catch (error) {
    return organizationFileErrorResponse(error, requestId);
  }
}
