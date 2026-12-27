import { getDropboxClient } from "./dropbox-client.js";
import { assertDropboxPathWritable } from "./dropbox.js";
import { isLocalStorageMode } from "./local-storage.js";
import { TrashAdminError } from "./project-trash-admin.js";

const changed = () => new TrashAdminError(409, "PROJECT_DELETE_STORAGE_CHANGED",
  "O arquivo mudou ou deixou de ser exclusivo. Confira o inventário.");
const uncertain = () => new TrashAdminError(503, "PROJECT_DELETE_STORAGE_UNCONFIRMED",
  "Não foi possível confirmar o estado do arquivo. Retome a operação para conferir.");
const suffixes = new Map([["json", ".json"], ["png", ".png"], ["manifest", ".parts-v1"], ["part", ".bin"]]);

function options(accessToken, payload) {
  return {
    method: "POST",
    redirect: "error",
    headers: { Authorization: "Bearer " + accessToken, "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  };
}

function matches(file, item) {
  return file?.[".tag"] === "file" && file.id === item.id &&
    file.rev === item.rev && file.path_lower === item.path;
}

async function inspect(client, item, path) {
  let response, file;
  try {
    response = await client.request({
      operation: "files.get_metadata",
      url: "https://api.dropboxapi.com/2/files/get_metadata",
      buildInit: ({ accessToken }) => options(accessToken, {
        path, include_deleted: false, include_has_explicit_shared_members: true,
      }),
    });
    file = await response.json();
  } catch {
    throw uncertain();
  }
  // Neither an HTTP 404 nor an error_summary string proves absence.
  if (response.status === 409 && file?.error?.[".tag"] === "path" &&
      file.error.path?.[".tag"] === "not_found") return false;
  if (!response.ok) throw uncertain();
  if (!matches(file, item) || file.has_explicit_shared_members !== false ||
      file.sharing_info || file.symlink_info || file.file_lock_info || file.export_info ||
      file.is_downloadable === false) throw changed();
  return true;
}

async function present(client, item) {
  const [byId, byPath] = await Promise.all([
    inspect(client, item, item.id), inspect(client, item, item.path),
  ]);
  if (byId !== byPath) throw changed();
  return byId;
}

// Only the server-side inventory may supply the item. Never delete by path or
// fall back to folder deletion. A moved or replaced file requires review.
export async function removeExclusive(env, source, { recovering, authorize } = {}) {
  const item = { ...source };
  const driver = String(env.STORAGE_DRIVER ?? "dropbox").trim().toLowerCase();
  if (driver !== "dropbox" || isLocalStorageMode(env) || typeof authorize !== "function") throw uncertain();
  if (item.disposition !== "exclusive" || !suffixes.has(item.kind) ||
      typeof item.id !== "string" || !/^id:[A-Za-z0-9_-]+$/.test(item.id) ||
      typeof item.rev !== "string" || !/^[A-Za-z0-9_-]+$/.test(item.rev) ||
      typeof item.path !== "string" || item.path !== item.path.toLowerCase() ||
      !item.path.startsWith("/") || !item.path.endsWith(suffixes.get(item.kind)) ||
      /[\\\u0000-\u001f]/.test(item.path) ||
      item.path.slice(1).split("/").some(s => !s || s === "." || s === "..")) throw changed();

  const client = getDropboxClient(env);
  if (!await present(client, item)) {
    if (recovering !== true) throw changed();
    return { removed: true, reconciled: true };
  }

  let sent = false;
  let reconciled = false;
  try {
    const response = await client.request({
      operation: "files.delete_v2",
      url: "https://api.dropboxapi.com/2/files/delete_v2",
      maxRetries: 0,
      buildInit: async ({ accessToken }) => {
        const init = options(accessToken, { path: item.id, parent_rev: item.rev });
        try {
          // Refresh the D1 lease and session after OAuth and provider reads.
          await assertDropboxPathWritable(env, item.path);
          if (await authorize() === false) throw changed();
        } catch (error) {
          const safe = error instanceof TrashAdminError ? error : error?.status === 409 ? changed() : uncertain();
          // DropboxClient must propagate a refusal, not turn it into a transport error.
          throw Object.assign(safe, { retryable: false });
        }
        sent = true;
        return init;
      },
    });
    if (response.status === 409) throw changed();
    if (response.ok) {
      if (!matches((await response.json())?.metadata, item)) throw changed();
    } else if (response.status >= 500) reconciled = true;
    else throw uncertain();
  } catch (error) {
    if (error instanceof TrashAdminError) throw error;
    if (!sent || !["DROPBOX_TIMEOUT", "DROPBOX_UNAVAILABLE"].includes(error?.code)) throw uncertain();
    reconciled = true;
  }
  // A lost response can only be resolved by observing both identities. Never
  // repeat the mutation inside a request, even if the first one timed out.
  if (await present(client, item)) throw uncertain();
  return { removed: true, reconciled };
}
