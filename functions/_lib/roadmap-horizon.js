import { check, ManagementError, requestHash, text } from './organization-management-contract.js';
import { horizonMutationGuard } from './roadmap-governance.js';
import { decisionScopeSql, strategyContext } from './roadmap-strategy.js';

const fields = ['initiativeId', 'initiativeVersion', 'governanceVersion', 'operationalEpoch',
  'horizon', 'reason', 'nextReviewOn', 'evidenceId'];
const invalid = ok => check(ok, 'Confira os dados da decisão.', 400, 'HORIZON_INVALID');
const stale = () => new ManagementError('Recarregue e confirme a decisão novamente.', 409, 'HORIZON_STALE');
const scopeArgs = ({ tokenHash, userId, query }) => [tokenHash, userId, query.organizationId, query.roadmapId];

function parse(input) {
  invalid(input && typeof input === 'object' && !Array.isArray(input)
    && Object.keys(input).every(field => fields.includes(field)));
  const { initiativeId, initiativeVersion, governanceVersion, operationalEpoch, horizon, nextReviewOn, evidenceId = null } = input;
  for (const n of [initiativeId, initiativeVersion]) invalid(Number.isSafeInteger(n) && n > 0);
  for (const n of [governanceVersion, operationalEpoch]) invalid(Number.isSafeInteger(n) && n >= 0);
  invalid(evidenceId === null || (Number.isSafeInteger(evidenceId) && evidenceId > 0));
  invalid(['now', 'next', 'later'].includes(horizon));
  invalid(typeof nextReviewOn === 'string' && /^\d{4}-\d\d-\d\d$/.test(nextReviewOn)
    && !nextReviewOn.startsWith('0000') && Number.isFinite(Date.parse(nextReviewOn))
    && new Date(nextReviewOn).toISOString().slice(0, 10) === nextReviewOn);
  const reason = text(input.reason, 'Motivo', 1, 2000);
  return { initiativeId, initiativeVersion, governanceVersion, operationalEpoch, horizon, reason, nextReviewOn, evidenceId };
}

// A hint for an authorized Gantt response, never a credential for the write.
export async function showHorizonDecision(context) {
  const { env } = context;
  if (env.ROADMAP_HORIZON_V1 !== 'true' || env.ROADMAP_STRATEGY_V1 !== 'true'
    || env.ROADMAP_GOVERNANCE_V1 !== 'true') return false;
  try {
    const request = new Request(new URL(context.request.url).origin, { headers: context.request.headers });
    const ctx = await strategyContext({ ...context, request }, 'horizon');
    const row = await ctx.db.prepare(`${decisionScopeSql} SELECT active FROM decision`).bind(...scopeArgs(ctx)).first();
    return row?.active === 1;
  } catch { return false; }
}

// Recheck authority before disclosing even an existing receipt. A key belongs
// to one actor in one organization and cannot be reused for another plan.
async function inspect(ctx, command, key, hash) {
  const row = await ctx.db.prepare(`${decisionScopeSql}
    SELECT d.active,d.operational_epoch,d.governance_version,d.authority,
      i.horizon,i.version,i.status,e.id AS event_id,e.payload_hash,e.initiative_version
    FROM decision d JOIN roadmap_initiatives i ON i.organization_id=d.organization_id
      AND i.roadmap_id=d.roadmap_id AND i.id=?
    LEFT JOIN roadmap_horizon_events e ON e.organization_id=d.organization_id
      AND e.actor_id=? AND e.command_key=?`).bind(...scopeArgs(ctx), command.initiativeId, ctx.userId, key).first();
  check(row, 'Iniciativa indisponível.', 404, 'HORIZON_NOT_FOUND');
  check(row.active === 1, 'Organização pausada. Recarregue após a retomada.', 409, 'STRATEGY_PAUSED');
  if (row.event_id != null) {
    check(row.payload_hash === hash, 'Chave já usada em outra decisão.', 409, 'HORIZON_KEY_CONFLICT');
    return { receipt: { eventId: row.event_id, initiativeVersion: row.initiative_version, replayed: true } };
  }
  if (row.status !== 'active' || row.version !== command.initiativeVersion
    || row.governance_version !== command.governanceVersion || row.operational_epoch !== command.operationalEpoch
    || row.horizon === command.horizon) throw stale();
  return row;
}

export async function decideHorizon(context, input) {
  const ctx = await strategyContext(context, 'horizon');
  const { db, userId, query: { organizationId, roadmapId } } = ctx;
  const command = parse(input);
  const key = text(context.request.headers.get('Idempotency-Key') ?? '', 'Chave da decisão', 16, 160);
  const hash = await requestHash({ organizationId, roadmapId, ...command });
  const current = await inspect(ctx, command, key, hash);
  if (current.receipt) return current.receipt;

  const { governanceVersion, operationalEpoch, initiativeId, initiativeVersion, evidenceId,
    horizon, nextReviewOn, reason } = command;
  const guard = horizonMutationGuard(context.env, { organizationId, actorId: userId,
    version: governanceVersion, operationalEpoch });
  // Compare both the old value and the authority mode with the journal inputs.
  // A change between the read and this batch must not produce a false event.
  const write = db.prepare(`${decisionScopeSql}
    UPDATE roadmap_initiatives SET horizon=?, next_review_on=?, version=version+1, updated_at=CURRENT_TIMESTAMP
    WHERE (organization_id,roadmap_id) IN (SELECT organization_id,roadmap_id FROM decision WHERE authority=?)
      AND id=? AND status='active' AND version=? AND horizon IS ? AND horizon IS NOT ?
      AND ${guard.sql}
      AND (? IS NULL OR EXISTS (SELECT 1 FROM roadmap_evidence v WHERE v.organization_id=?
        AND v.roadmap_id=? AND v.initiative_id=? AND v.id=?
        AND NOT EXISTS (SELECT 1 FROM roadmap_evidence newer
          WHERE newer.organization_id=v.organization_id AND newer.roadmap_id=v.roadmap_id
            AND newer.initiative_id=v.initiative_id AND newer.corrects_id=v.id)))
      AND NOT EXISTS (SELECT 1 FROM roadmap_horizon_events h
        WHERE h.organization_id=? AND h.actor_id=? AND h.command_key=?)`)
    .bind(...scopeArgs(ctx), horizon, nextReviewOn, current.authority, initiativeId, initiativeVersion,
      current.horizon, horizon, ...guard.values, evidenceId, organizationId, roadmapId, initiativeId,
      evidenceId, organizationId, userId, key);
  const journal = db.prepare(`INSERT INTO roadmap_horizon_events
    (organization_id,roadmap_id,initiative_id,actor_id,decision_mode,before_horizon,after_horizon,
      reason,next_review_on,evidence_id,governance_version,operational_epoch,initiative_version,command_key,payload_hash)
    SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,?,? WHERE changes()=1 RETURNING id`)
    .bind(organizationId, roadmapId, initiativeId, userId, current.authority, current.horizon, horizon,
      reason, nextReviewOn, evidenceId, governanceVersion, operationalEpoch, initiativeVersion + 1, key, hash);
  // Same transaction assertion as E1-B. An ignored journal insert also rolls
  // back the initiative. Success never writes an assertion row.
  const assertJournal = db.prepare('INSERT INTO project_save_transaction_guard(value) SELECT 0 WHERE changes()<>1');
  try {
    const [, event] = await db.batch([write, journal, assertJournal]);
    return { eventId: event.results[0].id, initiativeVersion: initiativeVersion + 1, replayed: false };
  } catch (error) {
    // A concurrent repeat can commit after inspect(). Use the same scope to
    // distinguish an exact replay from authorization loss or a stale form.
    if (!/CHECK constraint failed: value\s*=\s*1\b|ROADMAP_HISTORY_IMMUTABLE/i.test(String(error?.message))) throw error;
    const latest = await inspect(ctx, command, key, hash);
    if (latest.receipt) return latest.receipt;
    throw stale();
  }
}
