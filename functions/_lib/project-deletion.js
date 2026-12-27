import { sha256Hex } from "./auth.js";
import { readTrashCommand, trashAdminFence, TrashAdminError } from "./project-trash-admin.js";
import { inventory, verifyDependencies, verifyStoragePlan } from "./project-deletion-inventory.js";
import { removeExclusive } from "./project-deletion-provider.js";

const invalid = () => new TrashAdminError(400, "PROJECT_DELETION_INVALID", "Confira os dados da confirmação.");
const missing = () => new TrashAdminError(404, "PROJECT_DELETION_NOT_FOUND", "Operação não encontrada.");
const conflict = () => new TrashAdminError(409, "PROJECT_DELETION_CONFLICT",
  "O projeto ou suas dependências mudaram. Consulte a lixeira antes de continuar.");
const leaseSeconds = 180;
const batchSize = 5;

export function deletionFlags(env) {
  const canPreviewDeletion = env.PROJECT_DELETION_PREVIEW_V1 === "true";
  return { canPreviewDeletion, canDelete: canPreviewDeletion && env.PROJECT_PERMANENT_DELETION_V1 === "true" };
}

async function current(admin, projectId) {
  const fence = trashAdminFence(admin);
  return admin.db.prepare(`SELECT d.*, d.lease_until > unixepoch() AS busy,
      (SELECT count(*) FROM project_deletion_items WHERE operation_id=d.id AND state='REMOVED') AS removed
    FROM project_deletions d WHERE d.project_id=? AND d.organization_id_snapshot=? AND ${fence.sql}`)
    .bind(projectId, admin.organizationId, ...fence.args).first();
}

function publicStatus(env, admin, op) {
  if (!op) throw missing();
  return {
    projectId: op.project_id, organizationId: op.organization_id_snapshot, operationId: op.id,
    status: op.state === "RUNNING" && !op.busy ? "PAUSED" : op.state, total: op.total, removed: op.removed,
    canResume: deletionFlags(env).canDelete && admin.actorId === op.actor_id && !op.busy && op.state !== "COMPLETED",
  };
}

function preview(snapshot) {
  const { projectId, organizationId, organizationName, name, trashVersion, metadataVersion, configRevision,
    inventoryHash, dependencies, blockers, items } = snapshot;
  const count = disposition => items.filter(item => item.disposition === disposition).length;
  return { projectId, organizationId, organizationName, name, trashVersion, metadataVersion, configRevision,
    inventoryHash, dependencies, blockers, exclusive: count("exclusive"), shared: count("shared"), unknown: count("unknown") };
}

async function begin(env, admin, projectId, command) {
  const { body, key } = command;
  const { confirmationName, expectedTrashVersion, inventoryHash, acknowledgeIrreversible } = body;
  if (Object.keys(body).length !== 5 || typeof confirmationName !== "string" || !confirmationName ||
      typeof inventoryHash !== "string" || !/^[0-9a-f]{64}$/.test(inventoryHash) ||
      !Number.isSafeInteger(expectedTrashVersion) || expectedTrashVersion % 2 !== 1 ||
      acknowledgeIrreversible !== true) throw invalid();
  const { actorId, organizationId, db } = admin;
  const payloadHash = await sha256Hex(JSON.stringify([1, "PERMANENT_DELETE", actorId, projectId,
    organizationId, confirmationName, expectedTrashVersion, inventoryHash, true]));
  const previous = await current(admin, projectId);
  if (previous) {
    if (previous.actor_id !== actorId || previous.command_key !== key || previous.payload_hash !== payloadHash) throw conflict();
    return { op: previous, replay: true };
  }
  const snapshot = await inventory(env, admin, projectId);
  const summary = preview(snapshot);
  if (summary.projectId !== projectId || summary.organizationId !== organizationId ||
      summary.name !== confirmationName || summary.trashVersion !== expectedTrashVersion ||
      summary.inventoryHash !== inventoryHash || summary.blockers.length || summary.unknown ||
      summary.exclusive + summary.shared !== snapshot.items.length) throw conflict();
  const id = crypto.randomUUID();
  const fence = trashAdminFence(admin);
  // Atomically pin the immutable plan. No external write before D1 commits it.
  const create = db.prepare(`INSERT INTO project_deletions
    (id,project_id,organization_id_snapshot,actor_id,trash_version,command_key,payload_hash,
     inventory_hash,dependency_hash,dependencies,virtual_file_id,has_favorites,total)
    SELECT ?,p.id,p.organization_id,?,t.version,?,?,?,?,?,?,?,?
    FROM projects p JOIN project_trash t ON t.project_id=p.id
    WHERE p.id=? AND p.organization_id=? AND p.name=? AND p.active=1
      AND (p.lifecycle_state IS NULL OR p.lifecycle_state='ACTIVE')
      AND t.version=? AND p.metadata_version=? AND p.config_revision IS ?
      AND NOT EXISTS (SELECT 1 FROM project_deletion_attempts WHERE actor_id=? AND command_key=?)
      AND ${fence.sql}`).bind(id, actorId, key, payloadHash, inventoryHash, snapshot.dependencyHash,
        JSON.stringify({ ...summary.dependencies, access: snapshot.access }), snapshot.virtualFileId ?? null, Number(snapshot.hasFavorites),
        summary.exclusive, projectId, organizationId, confirmationName, expectedTrashVersion,
        summary.metadataVersion, summary.configRevision, actorId, key, ...fence.args);
  const items = snapshot.items.map(({ path, id, rev, kind, disposition }) => [path, id, rev, kind, disposition]);
  const insert = db.prepare(`INSERT INTO project_deletion_items
      (operation_id,ordinal,path,provider_id,rev,kind,disposition,state)
    SELECT ?,key,json_extract(value,'$[0]'),json_extract(value,'$[1]'),json_extract(value,'$[2]'),
      json_extract(value,'$[3]'),json_extract(value,'$[4]'),
      CASE json_extract(value,'$[4]') WHEN 'shared' THEN 'PRESERVED' ELSE 'PENDING' END
    FROM json_each(?) WHERE EXISTS (SELECT 1 FROM project_deletions WHERE id=?)`)
    .bind(id, JSON.stringify(items), id);
  try {
    await db.batch([create, insert]);
  } catch (error) {
    const winner = await current(admin, projectId);
    if (winner?.actor_id === actorId && winner.command_key === key && winner.payload_hash === payloadHash)
      return { op: winner, replay: true };
    if (winner || /PROJECT_DELETION_|UNIQUE constraint/.test(error.message)) throw conflict();
    throw error;
  }
  const op = await current(admin, projectId);
  if (op?.id !== id) throw conflict();
  return { op, replay: false };
}

// Re-check session, authority, organization, operation and generation in each
// critical statement. A timed-out worker cannot publish after another claim.
function scope(admin, op, lease) {
  const fence = trashAdminFence(admin);
  return {
    sql: `id=? AND project_id=? AND organization_id_snapshot=? AND actor_id=?
      AND state='RUNNING' AND lease=? AND lease_until>unixepoch()
      AND EXISTS (SELECT 1 FROM project_trash t WHERE t.project_id=project_deletions.project_id
        AND t.version=project_deletions.trash_version AND t.organization_id=project_deletions.organization_id_snapshot)
      AND ${fence.sql}`,
    lease, args: [op.id, op.project_id, admin.organizationId, admin.actorId, lease, ...fence.args],
  };
}

async function claim(admin, op, key) {
  const lease = crypto.randomUUID();
  const { db, actorId } = admin;
  const fence = trashAdminFence(admin);
  const update = db.prepare(`UPDATE project_deletions SET state='RUNNING', lease=?, lease_until=unixepoch()+?
    WHERE id=? AND actor_id=? AND organization_id_snapshot=?
      AND (state IN ('PENDING','PAUSED') OR (state='RUNNING' AND lease_until<=unixepoch()))
      AND NOT EXISTS (SELECT 1 FROM project_deletion_attempts WHERE actor_id=? AND command_key=?)
      AND NOT EXISTS (SELECT 1 FROM project_deletions d WHERE d.actor_id=? AND d.command_key=? AND d.id<>?)
      AND ${fence.sql} RETURNING id`)
    .bind(lease, leaseSeconds, op.id, actorId, admin.organizationId, actorId, key, actorId, key, op.id, ...fence.args);
  const receipt = db.prepare(`INSERT INTO project_deletion_attempts(actor_id,command_key,operation_id)
    SELECT actor_id,?,id FROM project_deletions WHERE id=? AND lease=?`).bind(key, op.id, lease);
  const [result] = await db.batch([update, receipt]);
  return result.results?.length ? lease : null;
}

async function finalize(admin, op, lock) {
  const { db } = admin;
  const owned = "EXISTS (SELECT 1 FROM project_deletions WHERE id=? AND state='FINALIZING' AND lease=?)";
  const { lease } = lock;
  const statements = [
    db.prepare(`UPDATE project_deletions SET state='FINALIZING' WHERE ${lock.sql}`).bind(...lock.args),
    db.prepare(`INSERT INTO project_deletion_audit_links(operation_id,audit_id)
      SELECT ?,id FROM audit_logs WHERE project_id=? AND ${owned}`).bind(op.id, op.project_id, op.id, lease),
  ];
  if (op.has_favorites) statements.push(db.prepare(`DELETE FROM favorite_projects WHERE project_id=? AND ${owned}`)
    .bind(op.project_id, op.id, lease));
  statements.push(db.prepare(`DELETE FROM projects WHERE id=? AND organization_id=? AND ${owned}`)
    .bind(op.project_id, admin.organizationId, op.id, lease));
  if (op.virtual_file_id != null) {
    statements.push(db.prepare(`DELETE FROM organization_files WHERE id=? AND organization_id=?
      AND project_id IS NULL AND is_project=1 AND NOT EXISTS (SELECT 1 FROM projects WHERE organization_file_id=?)
      AND ${owned}`).bind(op.virtual_file_id, admin.organizationId, op.virtual_file_id, op.id, lease));
  }
  statements.push(db.prepare(`UPDATE project_deletions SET state='COMPLETED',completed_at=CURRENT_TIMESTAMP,
    lease=NULL,lease_until=NULL WHERE id=? AND state='FINALIZING' AND lease=? RETURNING id`).bind(op.id, lease));
  const result = await db.batch(statements);
  if (!result.at(-1).results?.length) throw conflict();
}

async function execute(env, admin, op, key) {
  if (!op || op.actor_id !== admin.actorId) throw missing();
  const { db } = admin;
  const lease = await claim(admin, op, key);
  if (!lease) return;
  const lock = scope(admin, op, lease);
  const release = state => db.prepare(`UPDATE project_deletions SET state=?,lease=NULL,lease_until=NULL
    WHERE id=? AND state='RUNNING' AND lease=?`).bind(state, op.id, lease).run();
  try {
    const { results: items } = await db.prepare(`SELECT ordinal,kind,path,provider_id AS id,rev,disposition,state
      FROM project_deletion_items WHERE operation_id=? ORDER BY ordinal`).bind(op.id).all();
    const work = items.filter(item => item.disposition === "exclusive");
    if (work.length !== op.total) throw conflict();
    const approvedAccess = new Set(JSON.parse(op.dependencies).access);
    const authorize = async () => {
      await verifyDependencies(env, admin, op.project_id, op.dependency_hash, approvedAccess, items);
      const row = await db.prepare(`UPDATE project_deletions SET lease_until=unixepoch()+?
        WHERE ${lock.sql} RETURNING id`).bind(leaseSeconds, ...lock.args).first();
      if (!row) throw conflict();
    };
    const pending = work.filter(item => item.state !== "REMOVED");
    if (key !== op.command_key) await verifyStoragePlan(env, admin, op.project_id, items);
    for (const item of pending.slice(0, batchSize)) {
      const recovering = item.state === "REMOVING";
      const mark = async (from, to) => {
        const saved = await db.prepare(`UPDATE project_deletion_items SET state=?
          WHERE operation_id=? AND ordinal=? AND state=?
            AND EXISTS (SELECT 1 FROM project_deletions WHERE ${lock.sql}) RETURNING ordinal`)
          .bind(to, op.id, item.ordinal, from, ...lock.args).first();
        if (!saved) throw conflict();
      };
      await removeExclusive(env, item, {
        recovering,
        authorize: async () => {
          await authorize();
          if (!recovering) await mark("PENDING", "REMOVING");
        },
      });
      await mark("REMOVING", "REMOVED");
      item.state = "REMOVED";
    }
    if (pending.length > batchSize) await release("PENDING");
    else {
      await verifyStoragePlan(env, admin, op.project_id, items);
      await authorize();
      await finalize(admin, op, lock);
    }
  } catch (error) {
    await release("PAUSED");
    throw error;
  }
}

export async function handleProjectDeletion(env, admin, projectId, request, action) {
  if (action === "preview") {
    if (await current(admin, projectId)) throw conflict();
    return preview(await inventory(env, admin, projectId));
  }
  if (action === "status") return publicStatus(env, admin, await current(admin, projectId));
  const command = await readTrashCommand(request);
  if (command.body.organizationId !== admin.organizationId) throw invalid();
  if (action === "start") {
    const { op, replay } = await begin(env, admin, projectId, command);
    if (!replay) await execute(env, admin, op, command.key);
  } else {
    if (Object.keys(command.body).length !== 2 || typeof command.body.operationId !== "string") throw invalid();
    const op = await current(admin, projectId);
    if (op?.id !== command.body.operationId || op.actor_id !== admin.actorId) throw missing();
    if (op.command_key === command.key) throw conflict();
    if (op.state !== "COMPLETED") await execute(env, admin, op, command.key);
  }
  return publicStatus(env, admin, await current(admin, projectId));
}
