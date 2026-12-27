// A private manifest is the commit marker for an upload. Its SHA-256 is pinned
// by the immutable D1 storage_ref. Neither filenames nor paths come from JSON.
import { downloadDropboxBinaryFile, getDropboxMetadata, uploadDropboxBinaryFile } from "./dropbox.js";
import { dropboxContentHashBlockDigest, dropboxContentHashFromBlockDigestsHex, DROPBOX_CONTENT_HASH_BLOCK_BYTES as BLOCK } from "./dropbox-content-hash.js";
import { isLocalStorageMode } from "./local-storage.js";
import { startLargeDropboxUploadSession, finishLargeDropboxUploadSession } from "./dropbox-large-upload.js";
import { assertMapConfigStorageRef, resolveMapConfigStorageFileName } from "./map-config-storage-ref.js";
import { getProjectConfigRevision } from "./project-config-revisions.js";

const SHA = /^[a-f0-9]{64}$/;
const MAX_MANIFEST = 64 * 1024;
const MAX_BYTES = 100 * 1024 * 1024;
const INLINE = 4096;
const INDEPENDENT_DATASETS = 16;
const encoder = new TextEncoder();

function integrity() {
  return Object.assign(new Error("Falha de integridade na configuração segmentada."), {
    code: "MAP_CONFIG_STORAGE_INTEGRITY_MISMATCH", status: 409,
  });
}

const hex = bytes => Array.from(bytes, n => n.toString(16).padStart(2, "0")).join("");
function partName(project, sha256) {
  if (!SHA.test(sha256)) throw integrity();
  return `.maono-part-${Number(project.organization_id)}-${Number(project.id)}-sha256-${sha256}.bin`;
}
function manifestName(project, baseRef) {
  // Resolve even during recovery before the manifest hash is known.
  return resolveMapConfigStorageFileName({ project, storageRef: baseRef }).replace(/\.json$/, ".parts-v1");
}
function missing(error) {
  return error?.code === "DROPBOX_PATH_NOT_FOUND" ||
    error?.code === "LOCAL_STORAGE_NOT_FOUND" || error?.status === 404;
}

async function bounded(response, limit) {
  const reader = response.body.getReader();
  const bytes = new Uint8Array(limit);
  let n = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (n + value.length > limit) throw integrity();
      bytes.set(value, n);
      n += value.length;
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally { reader.releaseLock(); }
  return bytes.subarray(0, n);
}

async function readPart(env, project, part) {
  if (typeof part === "string") return Uint8Array.from(atob(part), c => c.charCodeAt(0));
  const response = await downloadDropboxBinaryFile(env, project.dropbox_root_path, partName(project, part.sha256));
  const bytes = await bounded(response, part.size);
  if (bytes.length !== part.size || hex(await dropboxContentHashBlockDigest(bytes)) !== part.sha256) throw integrity();
  return bytes;
}

// A single-block Dropbox content_hash is SHA-256(SHA-256(bytes)). A successful
// metadata lookup avoids both uploading and downloading an unchanged dataset.
// The publication worker also reads back and validates the complete document.
async function putImmutable(env, project, name, bytes, digest, checkWrite, pending = null) {
  const root = project.dropbox_root_path;
  const contentHash = await dropboxContentHashFromBlockDigestsHex([digest]);
  async function verified(metadata) {
    if (Number(metadata?.size) !== bytes.length) throw integrity();
    if (isLocalStorageMode(env)) {
      const actual = await bounded(await downloadDropboxBinaryFile(env, root, name), bytes.length);
      if (hex(await dropboxContentHashBlockDigest(actual)) !== hex(digest)) throw integrity();
    } else if (metadata.content_hash !== contentHash) throw integrity();
    return metadata;
  }
  try { return await verified(await getDropboxMetadata(env, root, name)); }
  catch (error) { if (!missing(error)) throw error; }
  // A metadata read can span an archive and restore. Check the original
  // operation again before starting a session or committing a new object.
  await checkWrite();
  if (pending) {
    // Bytes from an unvalidated document must never become visible files.
    // The local development adapter has no sessions and caps maps at 8 MiB.
    if (isLocalStorageMode(env)) pending.push({ name, digest, bytes: bytes.slice() });
    else {
      const session = await startLargeDropboxUploadSession(env, bytes);
      if (!session.session_id) throw integrity();
      pending.push({ name, contentHash, sessionId: session.session_id, size: bytes.length });
    }
    return;
  }
  let result;
  try {
    result = await uploadDropboxBinaryFile(env, root, name, bytes, "application/octet-stream", {
      writeMode: "create", folderPrepared: true,
    });
  } catch (error) {
    // A race or lost provider response must not cause an overwrite.
    try { result = await getDropboxMetadata(env, root, name); }
    catch (lookup) { throw missing(lookup) ? error : lookup; }
  }
  return verified(result);
}

async function finishPart(env, project, item, checkWrite) {
  if (item.bytes) return putImmutable(env, project, item.name, item.bytes, item.digest, checkWrite);
  const root = project.dropbox_root_path;
  await checkWrite();
  let metadata;
  try {
    metadata = await finishLargeDropboxUploadSession(env, item.sessionId, item.size,
      root, item.name, new Uint8Array(0), { writeMode: "create" });
  } catch (error) {
    try { metadata = await getDropboxMetadata(env, root, item.name); }
    catch (lookup) { throw missing(lookup) ? error : lookup; }
  }
  if (metadata?.content_hash !== item.contentHash || Number(metadata.size) !== item.size) throw integrity();
}

export function createMapConfigPartsWriter(env, project, baseRef, manifest, checkWrite) {
  const name = manifestName(project, baseRef);
  const parts = [], boundaries = [], pending = [];
  const known = new Set();
  let validated = false;
  const buffer = new Uint8Array(BLOCK);
  let used = 0, dataset = false, count = 0, inlineBytes = 0;

  // Bound both the request count and the list of offsets independently of the
  // number of Kepler tables. The tail shares blocks, still isolated from config.
  function boundary(offset, kind) {
    if (kind === "dataset") count++;
    if (kind === "end" || count <= INDEPENDENT_DATASETS || (count === INDEPENDENT_DATASETS + 1 && kind === "dataset")) {
      boundaries.push({ offset, dataset: kind === "dataset" });
    }
  }

  async function flush() {
    if (!used) return;
    const bytes = buffer.subarray(0, used);
    if (!dataset && used <= INLINE && inlineBytes + used <= 16 * 1024) {
      parts.push(btoa(String.fromCharCode(...bytes)));
      inlineBytes += used;
    } else {
      const digest = await dropboxContentHashBlockDigest(bytes);
      const sha256 = hex(digest);
      if (!known.has(sha256)) {
        await putImmutable(env, project, partName(project, sha256), bytes, digest, checkWrite, validated ? null : pending);
        known.add(sha256);
      }
      parts.push({ sha256, size: used });
    }
    used = 0;
  }

  async function append(bytes) {
    for (let i = 0; i < bytes.length;) {
      const n = Math.min(BLOCK - used, bytes.length - i);
      buffer.set(bytes.subarray(i, i + n), used);
      i += n;
      used += n;
      if (used === BLOCK) await flush();
    }
  }

  async function block(bytes, offset) {
    let cursor = 0;
    while (boundaries.length && boundaries[0].offset <= offset + bytes.length) {
      const cut = boundaries.shift();
      const end = cut.offset - offset;
      if (end < cursor) throw integrity();
      await append(bytes.subarray(cursor, end));
      await flush();
      dataset = cut.dataset;
      cursor = end;
    }
    await append(bytes.subarray(cursor));
  }

  async function commit({ finalBlock, offset }) {
    validated = true;
    for (const item of pending) await finishPart(env, project, item, checkWrite);
    await block(finalBlock, offset);
    await flush();
    if (boundaries.length) throw integrity();
    const bytes = encoder.encode(JSON.stringify({
      format: 1, baseRef, sizeBytes: manifest.sizeBytes, checksum: manifest.checksum, parts,
    }));
    if (bytes.length > MAX_MANIFEST) throw integrity();
    const digest = await dropboxContentHashBlockDigest(bytes);
    const metadata = await putImmutable(env, project, name, bytes, digest, checkWrite);
    return { storageRef: baseRef + "/parts-v1/" + hex(digest), metadata };
  }
  return { boundary, block, commit };
}

function validateIndex(index, baseRef, checksum, sizeBytes) {
  if (index?.format !== 1 || index.baseRef !== baseRef || !SHA.test(index.checksum) ||
      (checksum != null && index.checksum !== checksum) ||
      !Number.isSafeInteger(index.sizeBytes) || index.sizeBytes < 1 || index.sizeBytes > MAX_BYTES ||
      (sizeBytes != null && index.sizeBytes !== Number(sizeBytes)) ||
      !Array.isArray(index.parts) || index.parts.length > 80) throw integrity();
  let total = 0;
  for (const part of index.parts) {
    if (typeof part === "string") {
      const length = atob(part).length;
      if (!length || length > INLINE) throw integrity();
      total += length;
    } else {
      if (!SHA.test(part?.sha256) || !Number.isSafeInteger(part?.size) || part.size < 1 || part.size > BLOCK) throw integrity();
      total += part.size;
    }
  }
  if (total !== index.sizeBytes) throw integrity();
}

export async function readMapConfigIndex(env, { project, storageRef, checksum, sizeBytes }, recover = false) {
  const parsed = assertMapConfigStorageRef(storageRef, project.id, null, project.organization_id);
  if (!project.dropbox_root_path || parsed.kind !== "operation" || (!recover && !parsed.manifestHash)) throw integrity();
  const baseRef = storageRef.split("/parts-v1/")[0];
  const name = manifestName(project, baseRef);
  let response;
  try { response = await downloadDropboxBinaryFile(env, project.dropbox_root_path, name); }
  catch (error) {
    if (recover && missing(error)) return null;
    throw error;
  }
  const bytes = await bounded(response, MAX_MANIFEST);
  const hash = hex(await dropboxContentHashBlockDigest(bytes));
  if (parsed.manifestHash && parsed.manifestHash !== hash) throw integrity();
  let index;
  try {
    index = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    validateIndex(index, baseRef, checksum, sizeBytes);
  } catch { throw integrity(); }
  return { ...index, storageRef: baseRef + "/parts-v1/" + hash };
}

export function segmentedResponse(env, project, index) {
  let i = 0;
  const body = new ReadableStream({
    async pull(controller) {
      if (i === index.parts.length) { controller.close(); return; }
      // Verify a part before releasing any bytes from it. The trusted manifest
      // binds order and length. An invalid or missing part aborts the stream.
      controller.enqueue(await readPart(env, project, index.parts[i++]));
    },
  }, { highWaterMark: 0 });
  return new Response(body, { headers: {
    "Content-Type": "application/json; charset=utf-8", "Content-Length": String(index.sizeBytes),
    "Cache-Control": "private, no-store",
  } });
}

export async function openSegmentedMapConfig(env, { project, revision, storageRef, checksum, sizeBytes }) {
  // An operation URI is deliberately independent of its revision number.
  // The ledger binds every published read, even when an older caller has only
  // a historical reference. Unpublished recovery uses readMapConfigIndex.
  const ref = assertMapConfigStorageRef(storageRef, project.id, revision, project.organization_id);
  if (!ref.manifestHash || revision == null) throw integrity();
  const row = await getProjectConfigRevision(env, project.id, revision);
  if (!row?.published_at || row.status !== "READY" || row.storage_ref !== storageRef ||
      row.save_operation_id !== ref.operationId || row.storage_provider !== (isLocalStorageMode(env) ? "local-d1" : "dropbox") ||
      row.checksum_algorithm !== "dropbox-content-hash" || !SHA.test(row.checksum) ||
      !Number.isSafeInteger(row.size_bytes) || row.size_bytes < 1 ||
      (checksum != null && row.checksum !== checksum) ||
      (sizeBytes != null && row.size_bytes !== Number(sizeBytes))) throw integrity();
  const index = await readMapConfigIndex(env, { project, storageRef, checksum: row.checksum, sizeBytes: row.size_bytes });
  return segmentedResponse(env, project, index);
}
