import { downloadDropboxBinaryFile, getDropboxMetadata, normalizeDropboxFolderPath } from "./dropbox.js";
import { isLocalStorageMode } from "./local-storage.js";
import { openSegmentedMapConfig } from "./map-config-parts.js";
import { isSegmentedMapConfigRef, resolveMapConfigStorageFileName } from "./map-config-storage-ref.js";
import { verifyProjectConfigBytes } from "./project-config-integrity.js";
import { assertActiveProjectInvariant } from "./project-lifecycle.js";
import { TrashAdminError } from "./project-trash-admin.js";
import { trashCheckUnavailable } from "./project-trash-write-guard.js";

function unavailable() {
  return new TrashAdminError(409, "PROJECT_TRASH_RECOVERY_BLOCKED",
    "Não foi possível confirmar o arquivo publicado do projeto. Ele continua na lixeira.");
}

// The project already occupies its quota (active = 1). Recovery never allocates
// a slot, recreates user_projects, resets favorites or grants past membership.
// Verify the live pointer, file link and revision again at the event boundary.
export function recoveryFence(project) {
  return {
    sql: `AND p.dropbox_root_path = ? AND p.default_config_file = ? AND o.dropbox_root_path = ?
      AND p.organization_file_id IS ?
      AND (p.organization_file_id IS NULL OR EXISTS (
        SELECT 1 FROM organization_files f WHERE f.id = p.organization_file_id
        AND f.organization_id = p.organization_id AND f.active = 1
        AND f.deleted_at IS NULL AND f.purged_at IS NULL AND f.status = 'ACTIVE'))
      AND p.config_storage_ref IS ? AND p.config_storage_provider IS ?
      AND p.config_storage_provider_hash IS ? AND p.config_storage_provider_version IS ?
      AND p.config_size_bytes IS ? AND p.config_checksum_algorithm IS ? AND p.config_checksum IS ?
      AND (p.config_storage_ref IS NULL OR EXISTS (
        SELECT 1 FROM project_config_revisions r
        WHERE r.project_id = p.id AND r.revision = p.config_revision AND r.status = 'READY'
          AND r.published_at IS NOT NULL AND r.storage_ref = p.config_storage_ref
          AND r.storage_provider = p.config_storage_provider AND r.size_bytes = p.config_size_bytes
          AND r.checksum_algorithm = p.config_checksum_algorithm AND r.checksum = p.config_checksum))`,
    args: [project.dropbox_root_path, project.default_config_file, project.organization_root,
      project.organization_file_id, project.config_storage_ref, project.config_storage_provider,
      project.config_storage_provider_hash, project.config_storage_provider_version,
      project.config_size_bytes, project.config_checksum_algorithm, project.config_checksum],
  };
}

export async function verifyRecovery(env, project) {
  const root = normalizeDropboxFolderPath(project.dropbox_root_path).toLowerCase();
  const org = normalizeDropboxFolderPath(project.organization_root).toLowerCase();
  if (!org || (root !== org && !root.startsWith(org + "/")) ||
      root.split("/").some(part => part === "." || part === "..")) throw unavailable();

  const revision = project.config_revision;
  const storageRef = project.config_storage_ref;
  const sizeBytes = project.config_size_bytes;
  const checksum = project.config_checksum;
  const local = isLocalStorageMode(env);
  try {
    if (project.lifecycle_state === "ACTIVE" || revision > 0 || storageRef != null) {
      assertActiveProjectInvariant(project);
      if (project.config_storage_provider !== (local ? "local-d1" : "dropbox")) throw unavailable();
    }
    if (isSegmentedMapConfigRef(storageRef)) {
      // Verifies the signed-off manifest and each referenced part; do not
      // buffer a large assembled map in the Pages process.
      const response = await openSegmentedMapConfig(env, { project, revision, storageRef, checksum, sizeBytes });
      await response.body.pipeTo(new WritableStream());
      return;
    }
    const name = storageRef ? resolveMapConfigStorageFileName({ project, revision, storageRef }) : project.default_config_file;
    const meta = await getDropboxMetadata(env, project.dropbox_root_path, name);
    if (!Number.isSafeInteger(meta?.size) || meta.size < 1 || (sizeBytes != null && meta.size !== sizeBytes) ||
        (project.config_storage_provider_version && meta.rev !== project.config_storage_provider_version) ||
        (!local && project.config_storage_provider_hash && meta.content_hash !== project.config_storage_provider_hash)) {
      throw unavailable();
    }
    // Legacy unversioned files can have neither a checksum nor a ledger.
    if (!checksum) return;
    if (!local && project.config_checksum_algorithm === "dropbox-content-hash") {
      if (meta.content_hash !== checksum) throw unavailable();
      return;
    }
    if (!local && project.config_storage_provider_hash) return;
    const response = await downloadDropboxBinaryFile(env, project.dropbox_root_path, name);
    // Cloudflare supports incremental SHA-256 for historical JSON objects.
    if (project.config_checksum_algorithm === "sha256" && crypto.DigestStream) {
      const stream = new crypto.DigestStream("SHA-256");
      await response.body.pipeTo(stream);
      const hex = Array.from(new Uint8Array(await stream.digest), b => b.toString(16).padStart(2, "0")).join("");
      if (hex !== checksum) throw unavailable();
      return;
    }
    await verifyProjectConfigBytes(await response.arrayBuffer(), {
      expectedAlgorithm: project.config_checksum_algorithm, expectedChecksum: checksum, expectedSizeBytes: meta.size,
    });
  } catch (error) {
    if (["DROPBOX_PATH_NOT_FOUND", "LOCAL_STORAGE_NOT_FOUND"].includes(error.code) ||
        (error.status === 409 && error.code !== "DROPBOX_METADATA_FAILED")) throw unavailable();
    throw trashCheckUnavailable();
  }
}
