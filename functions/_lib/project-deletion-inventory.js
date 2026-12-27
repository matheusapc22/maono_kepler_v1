import { sha256Hex } from "./auth.js";
import { getDropboxClient } from "./dropbox-client.js";
import { dropboxContentHashFromBlockDigestsHex } from "./dropbox-content-hash.js";
import { getPreviewFileNameFromConfigFile, getRevisionedPreviewFileNameFromConfigFile, joinDropboxPath } from "./dropbox.js";
import { readMapConfigIndex } from "./map-config-parts.js";
import { assertMapConfigStorageRef, resolveMapConfigStorageFileName } from "./map-config-storage-ref.js";
import { previewArtifactFileName } from "./project-preview-payload.js";
import { visibilityDb } from "./project-trash-visibility.js";
import { address, changed, readDependencies, requireTrashed, targetQuery } from "./project-deletion-inventory-d1.js";

const ordered = (a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
const validPath = path => typeof path === "string" && path.startsWith("/") &&
  !/[\\\u0000-\u001f]/.test(path) && path.slice(1).split("/").every(s => s && s !== "." && s !== ".." && s === s.trim());
const requireKnown = condition => { if (!condition) throw changed(); };

// Unlike the document browser, include internal storage names and request
// explicit sharing metadata. One listing per folder, never a lookup per file.
async function listStorage(env, project, blockers) {
  const root = address(project.dropbox_root_path);
  const org = address(project.organization_root);
  const files = new Map(), seenIds = new Set(), cursors = new Set();
  if (!validPath(project.dropbox_root_path) || !validPath(org) || !root.startsWith(org + "/")) {
    blockers.add("UNCERTAIN_OWNERSHIP");
    return files;
  }
  if (String(env.STORAGE_DRIVER ?? "dropbox").trim().toLowerCase() !== "dropbox") {
    blockers.add("STORAGE_UNAVAILABLE");
    return files;
  }
  const client = getDropboxClient(env);
  let cursor;
  try {
    do {
      const action = cursor ? "list_folder/continue" : "list_folder";
      const body = cursor ? { cursor } : {
        path: project.dropbox_root_path, recursive: false, include_deleted: false,
        include_has_explicit_shared_members: true, include_non_downloadable_files: true,
      };
      const response = await client.request({
        operation: "files." + action.replace("/", "."),
        url: "https://api.dropboxapi.com/2/files/" + action,
        buildInit: ({ accessToken }) => ({
          method: "POST", redirect: "error",
          headers: { Authorization: "Bearer " + accessToken, "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }),
      });
      if (!response.ok) throw new Error();
      const page = await response.json();
      requireKnown(Array.isArray(page?.entries) && typeof page.has_more === "boolean");
      for (const file of page.entries) {
        const path = file?.path_lower;
        if (file?.[".tag"] !== "file" || !validPath(path) || path !== address(path) ||
            path.slice(0, path.lastIndexOf("/")) !== root ||
            (file.path_display && address(file.path_display) !== path) ||
            files.has(path) || (file.id && seenIds.has(file.id))) {
          blockers.add("INVENTORY_INCOMPLETE");
          continue;
        }
        files.set(path, file);
        seenIds.add(file.id);
      }
      if (!page.has_more) break;
      cursor = page.cursor;
      requireKnown(typeof cursor === "string" && cursor && !cursors.has(cursor) && cursors.size < 100);
      cursors.add(cursor);
    } while (cursor);
  } catch {
    blockers.add("STORAGE_UNAVAILABLE");
  }
  return files;
}

// Dropbox hashes the concatenated block digests. A manifest, PNG and each
// individual segment fit one 4 MiB block. Their own SHA-256 is its digest.
async function singleBlockHash(sha) {
  requireKnown(/^[0-9a-f]{64}$/.test(sha));
  return dropboxContentHashFromBlockDigestsHex([Uint8Array.from(sha.match(/../g), x => parseInt(x, 16))]);
}

async function expectedStorage(env, project, rows, files, blockers) {
  const expected = new Map();
  const root = project.dropbox_root_path;
  function add(name, kind, { size, version, hash } = {}) {
    const path = address(joinDropboxPath(root, name));
    const file = files.get(path);
    const mismatch = !file || (size != null && file.size !== size) ||
      (version != null && file.rev !== version) || (hash != null && file.content_hash !== hash);
    if (mismatch || (expected.has(path) && expected.get(path) !== kind)) {
      blockers.add("STORAGE_MISMATCH");
      expected.set(path, "unknown");
    } else {
      expected.set(path, kind);
    }
    return !mismatch;
  }

  const revisions = new Map(rows.revisions.map(row => [row.revision, row]));
  const saves = new Map(rows.saves.map(row => [row.id, row]));
  const configs = new Map();
  for (const row of rows.saves) {
    requireKnown(row.organization_id === project.organization_id);
    if (!row.payload_stored_at && row.state !== "PUBLISHED") continue;
    requireKnown(row.storage_provider === "dropbox" && row.storage_ref);
    const ref = assertMapConfigStorageRef(row.storage_ref, project.id, null, project.organization_id);
    requireKnown(ref.operationId === row.id && ref.uploadEpoch === row.upload_epoch);
    configs.set(row.storage_ref, row);
  }
  for (const row of rows.revisions) {
    if (row.status !== "READY") continue;
    requireKnown(row.storage_provider === "dropbox" && row.published_at);
    const ref = assertMapConfigStorageRef(row.storage_ref, project.id, row.revision, project.organization_id);
    if (ref.operationId) {
      const op = saves.get(ref.operationId);
      requireKnown(op?.state === "PUBLISHED" && op.id === row.save_operation_id &&
        op.storage_ref === row.storage_ref && op.checksum === row.checksum &&
        op.size_bytes === row.size_bytes && op.storage_provider_version === row.storage_provider_version);
    }
    configs.set(row.storage_ref, row);
  }
  if (project.config_storage_ref) {
    const head = revisions.get(project.config_revision);
    requireKnown(head?.status === "READY" && head.storage_ref === project.config_storage_ref &&
      head.checksum === project.config_checksum && head.size_bytes === project.config_size_bytes &&
      head.storage_provider === project.config_storage_provider &&
      head.storage_provider_version === project.config_storage_provider_version);
  } else {
    // A legacy path alone cannot distinguish a replacement from the original.
    requireKnown(!project.config_revision && project.lifecycle_state == null &&
      (project.config_storage_provider_hash || project.config_storage_provider_version));
    add(project.default_config_file, "json", { size: project.config_size_bytes,
      version: project.config_storage_provider_version, hash: project.config_storage_provider_hash });
  }

  for (const [storageRef, row] of configs) {
    const name = resolveMapConfigStorageFileName({ project, storageRef, revision: row.revision });
    const ref = assertMapConfigStorageRef(storageRef, project.id, row.revision, project.organization_id);
    const version = row.storage_provider_version;
    if (!ref.manifestHash) {
      const hash = row.storage_provider_hash || (row.checksum_algorithm === "dropbox-content-hash" ? row.checksum : null);
      requireKnown(hash || version);
      add(name, "json", { size: row.size_bytes, version, hash });
      continue;
    }
    // The published logical hash and byte count describe assembled JSON, not
    // the manifest. Read each pinned manifest once, even for many receipts.
    if (!add(name, "manifest", { version, hash: await singleBlockHash(ref.manifestHash) })) continue;
    const index = await readMapConfigIndex(env, {
      project, storageRef, checksum: row.checksum, sizeBytes: row.size_bytes,
    });
    for (const part of index.parts) {
      if (typeof part === "string") continue;
      const partName = `.maono-part-${project.organization_id}-${project.id}-sha256-${part.sha256}.bin`;
      add(partName, "part", { size: part.size, hash: await singleBlockHash(part.sha256) });
    }
  }
  for (const op of rows.previews) {
    if (!op.payload_stored_at && op.state !== "READY") continue;
    requireKnown(op.organization_id === project.organization_id && op.storage_provider === "dropbox" &&
      address(op.storage_root) === address(root));
    add(previewArtifactFileName(op), "png", { size: op.size_bytes,
      version: op.storage_provider_version, hash: await singleBlockHash(op.image_checksum) });
  }
  if (project.preview_artifact_id) {
    requireKnown(rows.previews.some(op => op.id === project.preview_artifact_id && op.state === "READY"));
  } else if (project.preview_status === "READY" || project.preview_revision != null) {
    // Legacy PNGs have no immutable provider receipt. Keep them for review.
    const name = project.preview_revision > 0
      ? getRevisionedPreviewFileNameFromConfigFile(project.default_config_file, project.preview_revision)
      : getPreviewFileNameFromConfigFile(project.default_config_file);
    add(name, "unknown");
    blockers.add("UNCERTAIN_OWNERSHIP");
  }
  return expected;
}

function classify(files, expected, { rows, virtualFileId, blockers }) {
  const paths = new Set(), ids = new Set();
  for (const row of rows.files) {
    if (row.id === virtualFileId) continue;
    paths.add(address(row.dropbox_path));
    if (row.dropbox_file_id) ids.add(row.dropbox_file_id);
  }
  for (const row of [...rows.tickets, ...rows.uploads]) {
    paths.add(address(row.path));
    if (row.provider_id) ids.add(row.provider_id);
  }
  const result = [];
  for (const [path, file] of files) {
    const id = file.id ?? null, rev = file.rev ?? null;
    const alias = paths.has(path) || ids.has(id);
    const kind = expected.get(path) ?? (alias ? "document" : "unknown");
    let disposition = "unknown";
    if (kind !== "unknown" && !file.symlink_info && !file.export_info && !file.file_lock_info &&
        file.is_downloadable !== false && Number.isSafeInteger(file.size) && file.size > 0) {
      if (alias || file.sharing_info || file.has_explicit_shared_members === true) disposition = "shared";
      else if (file.has_explicit_shared_members === false && typeof id === "string" && /^id:[A-Za-z0-9_-]+$/.test(id) &&
        typeof rev === "string" && /^[A-Za-z0-9_-]+$/.test(rev)) disposition = "exclusive";
    }
    if (disposition === "unknown") blockers.add("UNCERTAIN_OWNERSHIP");
    result.push({ path, id, rev, kind, disposition });
  }
  return result.sort(ordered);
}

export async function inventory(env, admin, projectId) {
  const project = requireTrashed(await targetQuery(visibilityDb(env), admin, projectId).first());
  const blockers = new Set();
  const files = await listStorage(env, project, blockers);
  const d1 = await readDependencies(env, admin, project, [...files.values()]);
  for (const code of d1.blockers) blockers.add(code);
  let expected = new Map();
  if (!blockers.has("STORAGE_UNAVAILABLE") && !blockers.has("UNCERTAIN_OWNERSHIP")) {
    try { expected = await expectedStorage(env, project, d1.rows, files, blockers); }
    catch { blockers.add("INVENTORY_INCOMPLETE"); }
  }
  // A manifest download can outlive the session or a restore. Authorize the
  // scoped target again after those reads, including an unsuccessful download.
  if (d1.rows.saves.some(row => row.storage_ref?.includes("/parts-v1/"))) {
    const live = requireTrashed(await targetQuery(visibilityDb(env), admin, projectId).first());
    if (live.trash_version !== project.trash_version) throw changed();
  }
  const items = classify(files, expected, { ...d1, blockers });
  const { dependencies, virtualFileId, dependencyHash, hasFavorites } = d1;
  const states = [...blockers].sort();
  const physical = items.map(item => {
    const file = files.get(item.path);
    return [item, file.size, file.content_hash, file.has_explicit_shared_members, Boolean(file.sharing_info)];
  });
  const inventoryHash = await sha256Hex(JSON.stringify([1, d1.reviewHash, physical, states]));
  return {
    projectId, organizationId: project.organization_id, organizationName: project.organization_name,
    name: project.name, trashVersion: project.trash_version, metadataVersion: project.metadata_version,
    configRevision: project.config_revision, items, blockers: states, dependencies,
    virtualFileId, hasFavorites, dependencyHash, inventoryHash, access: d1.access,
  };
}

export async function verifyDependencies(env, admin, projectId, dependencyHash, approvedAccess, items) {
  const project = requireTrashed(await targetQuery(visibilityDb(env), admin, projectId).first());
  const current = await readDependencies(env, admin, project, items);
  if (current.blockers.size || current.dependencyHash !== dependencyHash ||
      current.access.some(entry => !approvedAccess.has(entry))) throw changed();
  return true;
}

// Compare the complete folder with the remaining plan before resuming and
// before removing the D1 project. A missing in-flight item is reconciled by
// ID as well as by path in removeExclusive, never by absence here alone.
export async function verifyStoragePlan(env, admin, projectId, items) {
  const project = requireTrashed(await targetQuery(visibilityDb(env), admin, projectId).first());
  const blockers = new Set();
  const files = await listStorage(env, project, blockers);
  if (blockers.size) throw changed();
  for (const item of items) {
    const file = files.get(item.path);
    if (!file) {
      if (!["REMOVING", "REMOVED"].includes(item.state)) throw changed();
      continue;
    }
    if (item.state === "REMOVED" || file.id !== item.id || file.rev !== item.rev) throw changed();
    if (item.disposition === "exclusive" &&
        (file.has_explicit_shared_members !== false || file.sharing_info || file.symlink_info)) throw changed();
    files.delete(item.path);
  }
  if (files.size) throw changed();
}
