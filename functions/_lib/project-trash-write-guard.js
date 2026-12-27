// M-01 is a release prerequisite for Pages AND both processors. No journal
// access in the legacy path. Never downgrade an already guarded operation.
const latest = 'SELECT COALESCE(MAX(version), 0) FROM project_trash_events WHERE project_id = ?';
export const trashConflict = 'PROJECT_TRASH_VERSION_CONFLICT';

export function trashCheckUnavailable() {
  return Object.assign(new Error('Não foi possível conferir a situação do projeto.'), {
    status: 503,
    code: 'PROJECT_TRASH_CHECK_UNAVAILABLE',
  });
}
export function trashVersionConflict() {
  return Object.assign(new Error('O projeto mudou. Preserve seu rascunho e reabra o mapa.'), {
    status: 409,
    code: trashConflict,
  });
}

export function trashGuardEnabled(env) {
  const setting = String(env.PROJECT_TRASH_WRITE_GUARD_V1 ?? 'false').toLowerCase();
  if (setting !== 'false' && setting !== 'true') throw trashCheckUnavailable();
  return setting === 'true';
}

export function operationTrashVersion(op) {
  const json = op.domain_json ?? op.manifest_json;
  return json == null ? op.trashVersion : JSON.parse(json).trashVersion;
}

// Version zero is compatible with older clients ONLY while the verified
// journal has no events. An odd version always means TRASHED (0049 CHECK).
export function writeFence(env, projectId, origin) {
  if (!trashGuardEnabled(env)) {
    if (origin !== undefined) throw trashCheckUnavailable();
    return { sql: '', args: [] };
  }
  const version = origin === undefined ? 0 : origin;
  if (!Number.isSafeInteger(version) || version < 0 || version % 2 !== 0) throw trashVersionConflict();
  return { version, sql: ` AND (${latest}) = ?`, args: [projectId, version] };
}

async function currentVersion(db, projectId) {
  try {
    const row = await db.prepare(`SELECT (${latest}) AS version`).bind(projectId).first();
    if (!Number.isSafeInteger(row?.version) || row.version < 0) throw trashCheckUnavailable();
    if (row.version % 2 !== 0) throw trashVersionConflict();
    return row.version;
  } catch (error) {
    if (error.code === trashConflict) throw error;
    throw trashCheckUnavailable();
  }
}

// Only opening a fresh workspace can obtain a new version. Upload, retry,
// and recovery must use the origin frozen in the operation, never refresh it.
export async function projectWriteContext(env, projectId) {
  if (!trashGuardEnabled(env)) return {};
  const db = env.DB.withSession ? env.DB.withSession('first-primary') : env.DB;
  return { trashVersion: await currentVersion(db, projectId) };
}

export async function assertWriteVersion(db, env, projectId, origin) {
  const fence = writeFence(env, projectId, origin);
  if (fence.sql && projectId != null && (await currentVersion(db, projectId)) !== fence.version)
    throw trashVersionConflict();
  return fence;
}

export async function assertOperationVersion(env, op) {
  if (!op) return;
  const origin = operationTrashVersion(op);
  if (origin === undefined && !trashGuardEnabled(env)) return;
  const db = env.DB?.withSession ? env.DB.withSession('first-primary') : env.DB;
  await assertWriteVersion(db, env, op.project_id, origin);
}
