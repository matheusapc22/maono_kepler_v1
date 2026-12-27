import { trashGuardEnabled } from "../../../../../_lib/project-trash-write-guard.js";
import { can, requireOrganizationPermission } from "../../../../../_lib/permissions.js";
import {
  fileDownloadHeaders,
  getFileDropboxPath,
  getDb,
  getOrganizationOrThrow,
  getRouteParam,
  methodNotAllowed,
  parsePositiveInteger,
} from "../../../../../_lib/organizations.js";
import {
  downloadOrganizationBinary,
  findOrganizationDocument,
  organizationFileErrorResponse,
  organizationFileRequestId,
  recordOrganizationFileAudit,
} from "../../../../../_lib/organization-files.js";
import { isProjectGeoJsonFile, requireProjectGeoJsonAccess } from "../../../../../_lib/geojson-access.js";
import { assertMapConfigStorageRef, resolveMapConfigStorageFileName } from "../../../../../_lib/map-config-storage-ref.js";
import { openSegmentedMapConfig } from "../../../../../_lib/map-config-parts.js";
import { assertActiveProjectInvariant } from "../../../../../_lib/project-lifecycle.js";
import { downloadDropboxBinaryFile, joinDropboxPath } from "../../../../../_lib/dropbox.js";
import {
  DROPBOX_CONTENT_HASH_BLOCK_BYTES, dropboxContentHashBlockDigest, dropboxContentHashFromBlockDigestsHex,
} from "../../../../../_lib/dropbox-content-hash.js";
import { isLocalStorageMode } from "../../../../../_lib/local-storage.js";
import {
  requireOrganizationStorageReady,
} from "../../../../../_lib/organization-storage-readiness.js";

function integrityError() {
  return Object.assign(new Error("Não foi possível confirmar a integridade da revisão."), {
    status: 409, code: "MAP_CONFIG_STORAGE_INTEGRITY_MISMATCH",
  });
}

// Hold at most one 4 MiB hash block plus the current transport chunk. A short,
// overlong or corrupt stream cannot complete, even when metadata looks valid.
function verifiedJsonBody(source, size, checksum) {
  const reader = source.getReader(), digests = [];
  let remaining = size, pending = new Uint8Array();
  return new ReadableStream({
    async pull(controller) {
      try {
        const block = new Uint8Array(Math.min(remaining, DROPBOX_CONTENT_HASH_BLOCK_BYTES));
        let offset = 0;
        while (offset < block.length) {
          if (!pending.length) {
            const { done, value } = await reader.read();
            if (done || !(value instanceof Uint8Array)) throw integrityError();
            pending = value;
          }
          const n = Math.min(pending.length, block.length - offset);
          block.set(pending.subarray(0, n), offset);
          offset += n;
          pending = pending.subarray(n);
        }
        remaining -= block.length;
        digests.push(await dropboxContentHashBlockDigest(block));
        if (!remaining && (pending.length || !(await reader.read()).done ||
            await dropboxContentHashFromBlockDigestsHex(digests) !== checksum)) throw integrityError();
        controller.enqueue(block);
        if (!remaining) controller.close();
      } catch {
        await reader.cancel().catch(() => {});
        throw integrityError();
      }
    },
    cancel(reason) { return reader.cancel(reason); },
  }, { highWaterMark: 0 });
}

async function openRevision(env, project, ref) {
  const storageRef = project.config_storage_ref, checksum = project.config_checksum, sizeBytes = project.config_size_bytes;
  if (ref.manifestHash) return openSegmentedMapConfig(env, {
    project, revision: project.config_revision, storageRef, checksum, sizeBytes,
  });
  const name = resolveMapConfigStorageFileName({ project, storageRef, revision: project.config_revision });
  const upstream = await downloadDropboxBinaryFile(env, project.dropbox_root_path, name);
  if (!isLocalStorageMode(env)) {
    // Check this download's own metadata, never a prior lookup of a mutable path.
    let metadata;
    try { metadata = JSON.parse(upstream.headers.get("Dropbox-API-Result")); } catch { /* rejected below */ }
    if (metadata?.content_hash !== checksum || metadata.size !== sizeBytes ||
        (project.config_storage_provider_version && metadata.rev !== project.config_storage_provider_version)) {
      await upstream.body?.cancel().catch(() => {});
      throw integrityError();
    }
  }
  return new Response(verifiedJsonBody(upstream.body, sizeBytes, checksum), {
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}

// Only the project's own virtual configuration document represents the
// current map. An independently uploaded source must keep its original bytes.
export async function openLinkedConfig(env, user, organizationId, file) {
  if (!file.project_id || Number(file.is_project) !== 1 || !isProjectGeoJsonFile(file)) return null;
  const project = await getDb(env).prepare(
    "SELECT * FROM projects WHERE id=? AND organization_id=? AND organization_file_id=?",
  ).bind(file.project_id, organizationId, file.id).first();
  if (!project?.config_storage_ref?.startsWith("project-config://organizations/")) return null;
  const decision = await can(env, user, "project.view", { project, projectId: project.id, organizationId });
  if (!decision.allowed || project.active !== 1 || project.lifecycle_state !== "ACTIVE" ||
      getFileDropboxPath(file) !== joinDropboxPath(project.dropbox_root_path, project.default_config_file || "config.kepler.json")) {
    throw Object.assign(new Error("Arquivo não encontrado."), { status: 404, code: "ORGANIZATION_FILE_NOT_FOUND" });
  }
  assertActiveProjectInvariant(project);
  const ref = assertMapConfigStorageRef(project.config_storage_ref, project.id, project.config_revision, organizationId);
  const provider = isLocalStorageMode(env) ? "local-d1" : "dropbox";
  if (project.config_storage_provider !== provider || project.config_checksum_algorithm !== "dropbox-content-hash" ||
      project.config_storage_provider_hash !== project.config_checksum) throw integrityError();
  // The assembled reader checks its own revision ledger before fetching parts.
  if (!ref.manifestHash) {
    const published = await getDb(env).prepare(
      `SELECT 1 FROM project_config_revisions
       WHERE project_id=? AND revision=? AND status='READY' AND published_at IS NOT NULL
         AND save_operation_id=? AND storage_ref=? AND storage_provider=?
         AND checksum_algorithm='dropbox-content-hash' AND checksum=? AND size_bytes=?`,
    ).bind(project.id, project.config_revision, ref.operationId, project.config_storage_ref, provider,
      project.config_checksum, project.config_size_bytes).first();
    if (!published) throw integrityError();
  }
  try { return await openRevision(env, project, ref); }
  catch (error) {
    if (error.code === "MAP_CONFIG_STORAGE_INTEGRITY_MISMATCH") throw integrityError();
    const missing = error.code === "DROPBOX_PATH_NOT_FOUND";
    throw Object.assign(new Error("Não foi possível baixar a revisão do projeto."), {
      status: missing ? 404 : 502, code: missing ? "ORGANIZATION_FILE_NOT_FOUND" : "DROPBOX_DOWNLOAD_FAILED",
    });
  }
}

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
    const file = await findOrganizationDocument(env, organizationId, fileId);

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

    const dropboxResponse = await openLinkedConfig(env, user, organizationId, file) ??
      await downloadOrganizationBinary(env, dropboxPath);
    if (trashGuardEnabled(env)) {
      try {
        const current = await findOrganizationDocument(env, organizationId, fileId);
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
