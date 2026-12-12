import { check, object, integer, text, requestHash, ManagementError } from './organization-management-contract.js';

const TABLE = 'roadmap_governance';
const HISTORY = 'roadmap_governance_events';
const REQUIRED_TRIGGERS = [
  'roadmap_governance_events_no_update', 'roadmap_governance_events_no_delete',
  'roadmap_governance_organization_created', 'roadmap_governance_initial_state',
  'roadmap_governance_identity', 'roadmap_governance_transition',
  'roadmap_governance_command_authority', 'roadmap_governance_automatic_authority',
  'roadmap_governance_journal', 'roadmap_governance_user_ineligible',
  'roadmap_governance_user_removed', 'roadmap_governance_user_replaced',
  'roadmap_governance_membership_removed', 'roadmap_governance_membership_changed',
  'roadmap_governance_membership_replaced', 'roadmap_governance_operational_cycle',
  'org_delete_guard_roadmap_governance_insert', 'org_delete_guard_roadmap_governance_update',
  'roadmap_governance_delete_guard',
];
const one = (env, sql, ...args) => env.DB.prepare(sql).bind(...args).first();
const all = async (env, sql, ...args) => (await env.DB.prepare(sql).bind(...args).all()).results || [];
const eligible = `m.organization_id=g.organization_id AND m.id=g.membership_id AND m.user_id=g.manager_user_id
  AND u.id=m.user_id AND u.active=1 AND lower(trim(u.role))='admin'`;

// Only an explicit operator opt-in enables G1. The migration, the general
// management flag and the optional operations audit cannot switch it on.
const enabled = env => env?.ROADMAP_GOVERNANCE_V1 === 'true';
function requireEnabled(env) {
  check(enabled(env), 'A governança do Roadmap está desativada.', 503, 'ROADMAP_GOVERNANCE_DISABLED');
}

async function schemaReady(env) {
  const names = await all(env, `SELECT name FROM sqlite_master WHERE
    (type='table' AND name IN (?,?)) OR
    (type='index' AND name IN ('idx_roadmap_governance_manager','idx_roadmap_governance_history')) OR
    (type='trigger' AND name IN (${REQUIRED_TRIGGERS.map(() => '?').join(',')}))`,
  TABLE, HISTORY, ...REQUIRED_TRIGGERS);
  return names.length === REQUIRED_TRIGGERS.length + 4;
}

/** Optional capability: even a failed G1 probe must leave management usable. */
export async function roadmapGovernanceAvailable(env) {
  if (!enabled(env)) return false;
  try { return await schemaReady(env); }
  catch { return false; }
}

/** Direct calls must pass the same switch and schema check on every request. */
export async function requireRoadmapGovernanceReady(env) {
  requireEnabled(env);
  check(await schemaReady(env),
    'A governança do Roadmap aguarda a migration 0046 confirmada neste ambiente.', 503, 'ROADMAP_GOVERNANCE_SCHEMA_REQUIRED');
}

async function currentActor(env, actor) {
  const row = await one(env, 'SELECT id,name,role,active FROM users WHERE id=? AND active=1', integer(actor?.id, 'Usuário'));
  check(row, 'A sessão não está mais autorizada.', 403, 'ROADMAP_GOVERNANCE_FORBIDDEN');
  return row;
}

async function requireSuperAdmin(env, actor) {
  const row = await currentActor(env, actor);
  check(String(row.role).trim().toLowerCase() === 'super_admin', 'Somente Super Admin pode administrar a nomeação.', 403, 'ROADMAP_GOVERNANCE_FORBIDDEN');
  return row;
}

function stateQuery(env, organizationId) {
  return env.DB.prepare(`SELECT g.*,o.active AS organization_active,
    u.id AS valid_manager_id,u.name AS manager_name,u.email AS manager_email
    FROM ${TABLE} g JOIN organizations o ON o.id=g.organization_id
    LEFT JOIN organization_users m ON m.id=g.membership_id AND m.organization_id=g.organization_id AND m.user_id=g.manager_user_id
    LEFT JOIN users u ON ${eligible}
    WHERE g.organization_id=? AND NOT EXISTS(SELECT 1 FROM organization_deletions d WHERE d.organization_id=g.organization_id)`).bind(organizationId);
}

function requireState(row) {
  check(row, 'Organização não disponível para a governança.', 404, 'ROADMAP_GOVERNANCE_NOT_FOUND');
  return row;
}

function capabilities(row, actor) {
  const superAdmin = String(actor.role).trim().toLowerCase() === 'super_admin';
  const manager = row.valid_manager_id == null ? null : {
    id: Number(row.valid_manager_id), name: row.manager_name || row.manager_email,
    email: row.manager_email, membershipId: Number(row.membership_id),
  };
  return {
    organizationId: Number(row.organization_id), version: Number(row.version),
    operationalEpoch: Number(row.operational_epoch), organizationActive: Number(row.organization_active) === 1,
    manager, canManageNomination: superAdmin,
    canDecideHorizon: Number(row.organization_active) === 1 && (superAdmin || manager?.id === Number(actor.id)),
    strategyReadOnly: Number(row.organization_active) !== 1,
  };
}

/** Internal E1 contract only. It grants neither strategy editing nor panel access.
 * Consumers must separately authorize reading their resource. For a mutation use
 * horizonMutationGuard in the actual UPDATE, never this preflight result alone.
 */
export async function resolveStrategyCapabilities(env, organizationIdValue, actor) {
  await requireRoadmapGovernanceReady(env);
  const organizationId = integer(organizationIdValue, 'Organização');
  const [identity, snapshot] = await env.DB.batch([
    env.DB.prepare(`SELECT u.id,u.role,EXISTS(
      SELECT 1 FROM organization_users m WHERE m.organization_id=? AND m.user_id=u.id
    ) AS linked FROM users u WHERE u.id=? AND u.active=1`).bind(organizationId, integer(actor?.id, 'Usuário')),
    stateQuery(env, organizationId),
  ]);
  const current = identity.results[0];
  check(current, 'A sessão não está mais autorizada.', 403, 'ROADMAP_GOVERNANCE_FORBIDDEN');
  const superAdmin = String(current.role).trim().toLowerCase() === 'super_admin';
  return capabilities(requireState((superAdmin || current.linked) && snapshot.results[0]), current);
}

/** Embeddable SQL for E1's final conditional write. No actual horizon API exists
 * in G1. Caller must also constrain its target org/Roadmap/resource/version and
 * atomically condition its journal on the effect. Positional values are ordered.
 */
export function horizonMutationGuard(env, { organizationId, actorId, version, operationalEpoch }) {
  requireEnabled(env);
  return {
    sql: `EXISTS(SELECT 1 FROM roadmap_governance g
      JOIN organizations o ON o.id=g.organization_id
      JOIN users a ON a.id=? AND a.active=1
      WHERE g.organization_id=? AND g.version=? AND g.operational_epoch=? AND o.active=1
      AND NOT EXISTS(SELECT 1 FROM organization_deletions d WHERE d.organization_id=o.id)
      AND (lower(trim(a.role))='super_admin' OR
        (lower(trim(a.role))='admin' AND a.id=g.manager_user_id AND EXISTS(
          SELECT 1 FROM organization_users m WHERE m.id=g.membership_id AND m.user_id=a.id AND m.organization_id=o.id))))`,
    values: [integer(actorId, 'Usuário'), integer(organizationId, 'Organização'), integer(version, 'Versão', 0), integer(operationalEpoch, 'Ciclo operacional', 0)],
  };
}

export async function getRoadmapGovernance(env, organizationIdValue, actor, url = null) {
  await requireRoadmapGovernanceReady(env);
  const current = await requireSuperAdmin(env, actor);
  const organizationId = integer(organizationIdValue, 'Organização');
  const beforeValue = url ? new URL(url).searchParams.get('before') : null;
  const before = beforeValue == null ? Number.MAX_SAFE_INTEGER : integer(beforeValue, 'Cursor');
  // One D1 transaction for all three views, including the snapshot returned
  // after a command. Only reads may be retried, never the command itself.
  for (let attempt = 0; attempt < 2; attempt++) {
    const [snapshot, candidates, history] = await env.DB.batch([
      stateQuery(env, organizationId),
      env.DB.prepare(`SELECT u.id,u.name,u.email,m.id AS membershipId FROM organization_users m JOIN users u ON u.id=m.user_id
        WHERE m.organization_id=? AND u.active=1 AND lower(trim(u.role))='admin' ORDER BY u.name COLLATE NOCASE,u.id`).bind(organizationId),
      env.DB.prepare(`SELECT id,action,actor_id AS actorId,actor_name AS actorName,executor_kind AS executorKind,reason,cause,
        created_at AS createdAt,version,operational_epoch AS operationalEpoch,before_manager_id AS beforeManagerId,after_manager_id AS afterManagerId
        FROM ${HISTORY} WHERE organization_id=? AND id<? ORDER BY id DESC LIMIT 21`).bind(organizationId, before),
    ]);
    const row = requireState(snapshot.results[0]);
    // The final authorization check also detects a change since the batch,
    // including active -> paused -> active with no change of appointment.
    const latest = await one(env, `SELECT g.version,g.operational_epoch FROM users u
      LEFT JOIN ${TABLE} g ON g.organization_id=? AND NOT EXISTS(
        SELECT 1 FROM organization_deletions d WHERE d.organization_id=g.organization_id)
      WHERE u.id=? AND u.active=1 AND lower(trim(u.role))='super_admin'`, organizationId, current.id);
    check(latest, 'Somente Super Admin pode administrar a nomeação.', 403, 'ROADMAP_GOVERNANCE_FORBIDDEN');
    if (latest.version == null) throw new ManagementError('Organização não disponível para a governança.', 404, 'ROADMAP_GOVERNANCE_NOT_FOUND');
    if (latest.version !== row.version || latest.operational_epoch !== row.operational_epoch) continue;
    const events = history.results;
    return { governance: capabilities(row, current), candidates: candidates.results, history: events.slice(0, 20), next: events.length > 20 ? events[19].id : null };
  }
  throw new ManagementError('A governança mudou durante a consulta. Recarregue os dados.', 409, 'ROADMAP_GOVERNANCE_SNAPSHOT_CHANGED');
}

function commandInput(input) {
  object(input, ['action', 'userId', 'version', 'reason']);
  check(['appoint', 'replace', 'revoke'].includes(input.action), 'Ação de nomeação inválida.');
  const output = { action: input.action, version: integer(input.version, 'Versão', 0), reason: text(input.reason, 'Justificativa', 5, 500) };
  if (input.action === 'revoke') check(input.userId === undefined, 'Revogação não recebe novo gestor.');
  else output.userId = integer(input.userId, 'Gestor');
  return output;
}

const conflict = () => new ManagementError('A nomeação mudou. Recarregue e confirme novamente, preservando sua justificativa.', 409, 'ROADMAP_GOVERNANCE_CONFLICT');

export async function mutateRoadmapGovernance(env, organizationIdValue, actor, keyValue, input) {
  await requireRoadmapGovernanceReady(env);
  const current = await requireSuperAdmin(env, actor);
  const organizationId = integer(organizationIdValue, 'Organização');
  const key = text(keyValue || '', 'Chave de idempotência', 16, 160);
  const payload = commandInput(input);
  const hash = await requestHash({ organizationId, ...payload });
  const receiptQuery = `SELECT id,action,version,payload_hash FROM ${HISTORY} WHERE actor_id=? AND command_key=?`;
  const replayResult = async (receipt, replayed) => {
    await requireSuperAdmin(env, actor);
    check(receipt.payload_hash === hash, 'Chave já utilizada para outro conteúdo.', 409, 'ROADMAP_GOVERNANCE_IDEMPOTENCY_CONFLICT');
    return { ...await getRoadmapGovernance(env, organizationId, actor), operation: {
      eventId: receipt.id, action: receipt.action, version: receipt.version, replayed,
    } };
  };
  const readReceipt = async () => {
    await requireSuperAdmin(env, actor);
    return one(env, receiptQuery, current.id, key);
  };
  // A matching command may commit after our first receipt lookup and before any
  // precondition read. Recheck its immutable receipt before rejecting stale state.
  const rejectUnlessReplayed = async error => {
    const receipt = await readReceipt();
    if (receipt) return replayResult(receipt, true);
    throw error;
  };
  const existing = await readReceipt();
  if (existing) return replayResult(existing, true);
  const previous = requireState(await stateQuery(env, organizationId).first());
  if (Number(previous.version) !== payload.version ||
    (payload.action === 'appoint' ? previous.manager_user_id !== null : previous.manager_user_id === null) ||
    (payload.action === 'replace' && Number(previous.manager_user_id) === payload.userId)) return rejectUnlessReplayed(conflict());
  let membershipId = null;
  if (payload.userId !== undefined) {
    const candidate = await one(env, `SELECT m.id FROM organization_users m JOIN users u ON u.id=m.user_id
      WHERE m.organization_id=? AND m.user_id=? AND u.active=1 AND lower(trim(u.role))='admin'`, organizationId, payload.userId);
    if (!candidate) return rejectUnlessReplayed(new ManagementError('Selecione um Admin ativo e vinculado à organização.', 422, 'ROADMAP_MANAGER_INELIGIBLE'));
    membershipId = candidate.id;
  }
  const targetUserId = payload.userId ?? null;
  const expectedManager = previous.manager_user_id;
  let result;
  try {
    result = await env.DB.batch([
      env.DB.prepare(`UPDATE ${TABLE} SET manager_user_id=?,membership_id=?,version=version+1,
        action=?,actor_id=?,reason=?,cause=NULL,command_key=?,payload_hash=?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
        WHERE organization_id=? AND version=? AND manager_user_id IS ?
        AND EXISTS(SELECT 1 FROM users WHERE id=? AND active=1 AND lower(trim(role))='super_admin')
        AND NOT EXISTS(SELECT 1 FROM organization_deletions WHERE organization_id=?)
        AND NOT EXISTS(SELECT 1 FROM ${HISTORY} WHERE actor_id=? AND command_key=?)
        AND (? IS NULL OR EXISTS(SELECT 1 FROM organization_users m JOIN users u ON u.id=m.user_id
          WHERE m.id=? AND m.organization_id=? AND m.user_id=? AND u.active=1 AND lower(trim(u.role))='admin'))`)
        .bind(targetUserId, membershipId, payload.action, current.id, payload.reason, key, hash,
          organizationId, payload.version, expectedManager, current.id, organizationId, current.id, key,
          targetUserId, membershipId, organizationId, targetUserId),
      env.DB.prepare(receiptQuery).bind(current.id, key),
    ]);
  } catch (error) {
    if (/ROADMAP_GOVERNANCE_AUTHORITY_CHANGED/.test(String(error))) return rejectUnlessReplayed(conflict());
    if (/ORGANIZATION_DELETION_LOCKED/.test(String(error))) throw new ManagementError('Organização não disponível para a governança.', 404, 'ROADMAP_GOVERNANCE_NOT_FOUND');
    throw error;
  }
  // The immutable journal is the receipt, including concurrent identical replay.
  await requireSuperAdmin(env, actor);
  const receipt = result[1]?.results?.[0];
  if (!receipt) return rejectUnlessReplayed(conflict());
  return replayResult(receipt, Number(result[0]?.meta?.changes || 0) === 0);
}
