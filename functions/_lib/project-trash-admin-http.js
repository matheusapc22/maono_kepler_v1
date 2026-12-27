import { deletionFlags } from "./project-deletion.js";
import { sha256Hex } from "./auth.js";
import { jsonResponse, methodNotAllowed } from "./http.js";
import {
  readTrashCommand, requireTrashAdmin, trashAdminFence,
  TrashAdminError, trashAdminErrorResponse, trashAdminHeaders,
} from "./project-trash-admin.js";
import { recoveryFence, verifyRecovery } from "./project-trash-admin-recovery.js";
import { visibilityDb } from "./project-trash-visibility.js";

const invalid = () => new TrashAdminError(400, "PROJECT_TRASH_INVALID_REQUEST", "Confira os dados da confirmação.");
const missing = () => new TrashAdminError(404, "PROJECT_NOT_FOUND", "Projeto não encontrado.");
const stale = () => new TrashAdminError(409, "PROJECT_TRASH_STATE_CHANGED", "Confira o nome e atualize a situação do projeto.");
const latest = "(SELECT coalesce(max(version), 0) FROM project_trash_events WHERE project_id = p.id)";
const receiptFields = `project_id AS projectId, organization_id_snapshot AS organizationId,
  event_type AS eventType, version, created_at AS createdAt`;

async function listTrash(admin, flags) {
  const fence = trashAdminFence(admin);
  const deletion = flags.canPreviewDeletion
    ? ", (SELECT d.state FROM project_deletions d WHERE d.project_id=t.project_id) AS deletionStatus"
    : "";
  const { results } = await admin.db.prepare(`
    SELECT t.project_id AS projectId, t.organization_id AS organizationId, p.name,
           t.version AS trashVersion, t.trashed_at AS trashedAt${deletion}
    FROM project_trash t JOIN projects p ON p.id = t.project_id
    WHERE t.organization_id = ? AND ${fence.sql}
    ORDER BY t.trashed_at DESC, t.project_id DESC`)
    .bind(admin.organizationId, ...fence.args).all();
  return { organizationId: admin.organizationId, projects: results, ...flags };
}

async function target(db, admin, projectId, restore) {
  const fence = trashAdminFence(admin);
  const p = await db.prepare(`
    SELECT p.*, o.name AS organization_name, o.dropbox_root_path AS organization_root, ${latest} AS trash_version
    FROM projects p JOIN organizations o ON o.id = p.organization_id
    WHERE p.id = ? AND p.organization_id = ? AND ${fence.sql}`)
    .bind(projectId, admin.organizationId, ...fence.args).first();
  if (!p) throw missing();
  if (p.active !== 1 || (p.lifecycle_state != null && p.lifecycle_state !== "ACTIVE") ||
      p.trash_version % 2 !== Number(restore)) throw stale();
  return p;
}

function confirmation(p) {
  return {
    projectId: p.id, organizationId: p.organization_id, organizationName: p.organization_name,
    name: p.name, trashVersion: p.trash_version, metadataVersion: p.metadata_version,
    configRevision: p.config_revision,
  };
}

const version = value => Number.isSafeInteger(value) && value >= 0;

async function intention(request, admin, projectId, restore) {
  const { key, body } = await readTrashCommand(request);
  const { organizationId, confirmationName, expectedTrashVersion, expectedMetadataVersion,
    expectedConfigRevision, reasonCode } = body;
  if (Object.keys(body).length !== 6 || !version(organizationId) || organizationId < 1 ||
      typeof confirmationName !== "string" || !confirmationName || confirmationName.includes("\0") ||
      !version(expectedTrashVersion) || !version(expectedMetadataVersion) ||
      (expectedConfigRevision !== null && !version(expectedConfigRevision)) ||
      reasonCode !== (restore ? "USER_RECOVERY" : "USER_REQUEST")) throw invalid();
  if (organizationId !== admin.organizationId) throw missing();
  if (expectedTrashVersion % 2 !== Number(restore)) throw stale();
  const eventType = restore ? "RESTORED" : "TRASHED";
  const hash = await sha256Hex(JSON.stringify([
    1, eventType, admin.actorId, projectId, organizationId, confirmationName,
    expectedTrashVersion, expectedMetadataVersion, expectedConfigRevision, reasonCode,
  ]));
  return { key, hash, eventType, projectId, ...body };
}

async function replay(admin, command) {
  const fence = trashAdminFence(admin);
  const row = await admin.db.prepare(`
    SELECT ${receiptFields}, payload_hash FROM project_trash_events
    WHERE actor_id = ? AND command_key = ? AND ${fence.sql}`)
    .bind(admin.actorId, command.key, ...fence.args).first();
  if (!row) return null;
  const { payload_hash, ...receipt } = row;
  if (payload_hash !== command.hash || row.organizationId !== admin.organizationId ||
      row.projectId !== command.projectId || row.eventType !== command.eventType) {
    throw new TrashAdminError(409, "PROJECT_TRASH_KEY_CONFLICT", "Esta confirmação já foi usada em outra solicitação.");
  }
  return receipt;
}

async function appendEvent(env, admin, command, restore) {
  const p = await target(visibilityDb(env), admin, command.projectId, restore);
  if (p.trash_version !== command.expectedTrashVersion || p.name !== command.confirmationName ||
      p.metadata_version !== command.expectedMetadataVersion || p.config_revision !== command.expectedConfigRevision) {
    throw stale();
  }
  if (restore) await verifyRecovery(env, p);
  const recovery = restore ? recoveryFence(p) : { sql: "", args: [] };
  const fence = trashAdminFence(admin);
  // The next event is the sole mutation. IS preserves a nullable legacy
  // revision and 0049 serializes both the project version and actor/key.
  const row = await admin.db.prepare(`
    INSERT INTO project_trash_events
      (project_id, organization_id_snapshot, version, event_type, actor_id, reason_code, command_key, payload_hash)
    SELECT p.id, p.organization_id, ?, ?, ?, ?, ?, ?
    FROM projects p JOIN organizations o ON o.id = p.organization_id
    WHERE p.id = ? AND p.organization_id = ? AND p.active = 1
      AND (p.lifecycle_state IS NULL OR p.lifecycle_state = 'ACTIVE') AND p.lifecycle_state IS ?
      AND p.name = ? AND p.metadata_version = ? AND p.config_revision IS ?
      AND ${latest} = ? AND ${fence.sql} ${recovery.sql}
    RETURNING ${receiptFields}`)
    .bind(command.expectedTrashVersion + 1, command.eventType, admin.actorId, command.reasonCode,
      command.key, command.hash, command.projectId, admin.organizationId, p.lifecycle_state,
      command.confirmationName, command.expectedMetadataVersion, command.expectedConfigRevision,
      command.expectedTrashVersion, ...fence.args, ...recovery.args).first();
  if (!row) throw stale();
  return row;
}

async function transition(env, request, admin, projectId, restore) {
  const command = await intention(request, admin, projectId, restore);
  const previous = await replay(admin, command);
  if (previous) return previous;
  try {
    return await appendEvent(env, admin, command, restore);
  } catch (error) {
    // A competing request or a lost D1 response may have committed first.
    // Reauthorize on the primary before looking up the historical receipt.
    const current = await requireTrashAdmin(env, request);
    if (current.actorId !== admin.actorId || current.organizationId !== admin.organizationId) throw stale();
    const receipt = await replay(current, command);
    if (receipt) return receipt;
    if (/PROJECT_DELETION_LOCKED|PROJECT_TRASH_(VERSION_CONFLICT|COMMAND_REUSED|TARGET_INELIGIBLE)|ORGANIZATION_DELETION_LOCKED/.test(error?.message)) {
      throw stale();
    }
    throw error;
  }
}

export function trashRoute(action, method = "GET") {
  return async ({ env, request, params }) => {
    if (request.method !== method) return methodNotAllowed([method], { headers: trashAdminHeaders });
    try {
      const canRestore = String(env.PROJECT_TRASH_RESTORE_V1).toLowerCase() === "true";
      const canMove = canRestore && String(env.PROJECT_TRASH_MOVE_V1).toLowerCase() === "true";
      const restore = action === "restore";
      if (!(action === "trash" ? canMove : canRestore)) throw missing();
      const admin = await requireTrashAdmin(env, request);
      if (new URL(request.url).search) throw invalid();
      const options = { headers: trashAdminHeaders };
      if (action === "list") return jsonResponse(await listTrash(admin, { canRestore, canMove, ...deletionFlags(env) }), options);
      const id = Number(params.id);
      if (!Number.isSafeInteger(id) || id < 1 || String(id) !== String(params.id)) throw invalid();
      const data = method === "GET"
        ? confirmation(await target(admin.db, admin, id, restore))
        : await transition(env, request, admin, id, restore);
      return jsonResponse(data, options);
    } catch (error) {
      return trashAdminErrorResponse(error);
    }
  };
}
