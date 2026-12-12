import { check, ManagementError, text } from './organization-management-contract.js';
import { editorScopeSql, strategyContext } from './roadmap-strategy.js';

const invalid = (ok, message = 'Dados da edição inválidos.') => check(ok, message, 400, 'STRATEGY_INVALID_EDIT');
const stale = () => new ManagementError('Recarregue os dados e confirme a edição novamente.', 409, 'STRATEGY_STALE');
const id = value => { invalid(Number.isSafeInteger(value) && value > 0); return value; };
const optional = value => value == null ? null : text(value, 'Texto', 0, 2000) || null;
const common = ['resource', 'operationalEpoch', 'strategyVersion'];

function exact(input, fields) {
  invalid(Object.keys(input).every(key => common.includes(key) || fields.includes(key)),
    'A edição contém campos não permitidos.');
}

function entity(input) {
  const objective = input.resource === 'objectives';
  const fields = objective
    ? { problem: 'problem', expectedOutcome: 'expected_outcome', indicator: 'indicator', baseline: 'baseline' }
    : { hypothesis: 'hypothesis' };
  const update = Object.hasOwn(input, 'id');
  exact(input, ['title', 'ownerId', 'status', ...Object.keys(fields),
    ...(objective ? [] : ['objectiveId']), ...(update ? ['id', 'version'] : [])]);
  const values = {};
  if (!update || 'title' in input) values.title = text(input.title, 'Título', 1, 180);
  if ('ownerId' in input) values.owner_id = input.ownerId === null ? null : id(input.ownerId);
  if ('status' in input) {
    invalid(['active', 'archived'].includes(input.status));
    values.status = input.status;
  }
  for (const [key, column] of Object.entries(fields)) {
    if (key in input) values[column] = optional(input[key]);
  }
  if (!objective && (!update || 'objectiveId' in input)) values.objective_id = id(input.objectiveId);
  invalid(Object.keys(values).length > 0);
  return {
    table: objective ? 'roadmap_objectives' : 'roadmap_initiatives',
    values, action: update ? 'update' : 'create',
    ...(update ? { id: id(input.id), version: id(input.version) } : {}),
  };
}

function parse(input, userId) {
  invalid(input && typeof input === 'object' && !Array.isArray(input));
  for (const v of [input.operationalEpoch, input.strategyVersion]) invalid(Number.isSafeInteger(v) && v >= 0);
  if (input.resource === 'objectives' || input.resource === 'initiatives') return entity(input);
  if (input.resource === 'evidence') {
    exact(input, ['initiativeId', 'observedOn', 'sourceRef', 'summary', 'correctsId']);
    const date = input.observedOn;
    invalid(typeof date === 'string' && /^\d{4}-\d\d-\d\d$/.test(date) && Number.isFinite(Date.parse(date))
      && new Date(date).toISOString().slice(0, 10) === date, 'Data da evidência inválida.');
    return {
      table: 'roadmap_evidence', action: input.correctsId == null ? 'create' : 'correct',
      values: {
        initiative_id: id(input.initiativeId), observed_on: date, author_id: userId,
        source_ref: text(input.sourceRef, 'Referência', 1, 500),
        summary: text(input.summary, 'Síntese', 1, 2000),
        corrects_id: input.correctsId == null ? null : id(input.correctsId),
      },
    };
  }
  invalid(input.resource === 'tasks' && ['link', 'unlink'].includes(input.action));
  const link = input.action === 'link';
  exact(input, ['action', 'initiativeId', 'taskId', ...(link ? ['isPrimary'] : [])]);
  if (link) invalid(typeof input.isPrimary === 'boolean');
  return {
    table: 'roadmap_initiative_tasks', action: input.action, id: id(input.taskId),
    values: { initiative_id: id(input.initiativeId), task_id: input.taskId,
      ...(link ? { is_primary: Number(input.isPrimary) } : {}) },
  };
}

function scopeArgs({ tokenHash, userId, query }) {
  return [tokenHash, userId, query.organizationId, query.roadmapId];
}

async function current(ctx) {
  const scope = await ctx.db.prepare(`${editorScopeSql} SELECT * FROM editor`).bind(...scopeArgs(ctx)).first();
  check(scope, 'Edição indisponível para esta organização.', 403, 'STRATEGY_FORBIDDEN');
  check(scope.active === 1, 'Organização pausada. A estratégia está somente para leitura.', 409, 'STRATEGY_PAUSED');
  return scope;
}

// This optional hint must never make the Gantt depend on an enabled strategy or its schema.
export async function showStrategyEditor(context) {
  if (context.env.ROADMAP_STRATEGY_EDIT_V1 !== 'true' || context.env.ROADMAP_STRATEGY_V1 !== 'true'
    || context.env.ROADMAP_GOVERNANCE_V1 !== 'true') return false;
  try {
    const request = new Request(new URL(context.request.url).origin, { headers: context.request.headers });
    await current(await strategyContext({ ...context, request }, 'edit'));
    return true;
  } catch { return false; }
}

// Identity, grants, selected organization, pause cycle, plan revision and foreign
// keys are all rechecked by the mutation itself. Preflight is only for better errors.
function writes(ctx, input, command) {
  const { db } = ctx;
  const { table, values, action } = command;
  const args = [...scopeArgs(ctx), input.operationalEpoch, input.strategyVersion];
  const predicates = ['a.active=1', 'a.operational_epoch=?', 'a.strategy_version=?'];
  function reference(tableName, key, condition = '', extra = []) {
    predicates.push(`EXISTS (SELECT 1 FROM ${tableName} ref WHERE ref.organization_id=a.organization_id
      AND ref.roadmap_id=a.roadmap_id AND ref.id=? ${condition})`);
    args.push(key, ...extra);
  }
  if (values.owner_id != null) {
    predicates.push(`EXISTS (SELECT 1 FROM organization_users m JOIN users u ON u.id=m.user_id
      WHERE m.organization_id=a.organization_id AND u.active=1 AND u.id=?)`);
    args.push(values.owner_id);
  }
  if (values.objective_id) reference('roadmap_objectives', values.objective_id, "AND ref.status='active'");
  if (values.initiative_id) {
    reference('roadmap_initiatives', values.initiative_id, action === 'unlink' ? '' : "AND ref.status='active'");
  }
  if (values.corrects_id) {
    reference('roadmap_evidence', values.corrects_id, `AND ref.initiative_id=? AND NOT EXISTS
      (SELECT 1 FROM roadmap_evidence newer WHERE newer.organization_id=ref.organization_id
        AND newer.roadmap_id=ref.roadmap_id AND newer.initiative_id=ref.initiative_id AND newer.corrects_id=ref.id)`,
    [values.initiative_id]);
  }
  if (values.task_id) reference('roadmap_tasks', values.task_id, action === 'unlink' ? '' : 'AND ref.archived_at IS NULL');

  const prefix = `${editorScopeSql}, allowed AS (
    SELECT a.organization_id,a.roadmap_id FROM editor a WHERE ${predicates.join(' AND ')}
  )`;
  const stmt = (sql, ...params) => db.prepare(prefix + ' ' + sql).bind(...args, ...params);
  const scoped = '(organization_id,roadmap_id) IN (SELECT organization_id,roadmap_id FROM allowed)';
  const keys = Object.keys(values);
  const params = Object.values(values);
  if (action === 'update') {
    return [stmt(`UPDATE ${table} SET ${keys.map(k => k + '=?').join(',')},
      version=version+1,updated_at=CURRENT_TIMESTAMP WHERE ${scoped} AND id=? AND version=?
      AND (${keys.map(k => k + ' IS NOT ?').join(' OR ')}) RETURNING id`,
    ...params, command.id, command.version, ...params)];
  }
  if (action === 'unlink') {
    return [stmt(`DELETE FROM roadmap_initiative_tasks WHERE ${scoped}
      AND initiative_id=? AND task_id=? RETURNING task_id AS id`, values.initiative_id, values.task_id)];
  }
  const statements = [];
  if (values.is_primary === 1) {
    statements.push(stmt(`UPDATE roadmap_initiative_tasks SET is_primary=0 WHERE ${scoped}
      AND task_id=? AND initiative_id<>? AND is_primary=1`, values.task_id, values.initiative_id));
  }
  // Identifiers are taken only from the fixed server-side field maps in parse().
  const conflict = action === 'link' ? `ON CONFLICT(organization_id,roadmap_id,initiative_id,task_id)
    DO UPDATE SET is_primary=excluded.is_primary WHERE is_primary<>excluded.is_primary RETURNING task_id AS id` : 'RETURNING id';
  statements.push(stmt(`INSERT INTO ${table}(organization_id,roadmap_id,${keys.join(',')})
    SELECT organization_id,roadmap_id,${keys.map(() => '?').join(',')} FROM allowed WHERE 1 ${conflict}`, ...params));
  return statements;
}

export async function editStrategy(context, input) {
  const ctx = await strategyContext(context, 'edit');
  const { db, userId, query } = ctx;
  const scope = await current(ctx);
  const command = parse(input, userId);
  if (input.operationalEpoch !== scope.operational_epoch || input.strategyVersion !== scope.strategy_version) throw stale();
  const statements = writes(ctx, input, command);
  const { task_id, initiative_id, corrects_id, is_primary } = command.values;
  // changes() refers to the immediately preceding domain write, never the
  // optional demotion. Do not copy evidence text, references or titles to audit.
  const audit = db.prepare(`INSERT INTO roadmap_events
    (organization_id,roadmap_id,task_id,actor_user_id,event_type,metadata)
    SELECT ?,?,?,?, ?,json_object('id',COALESCE(?,last_insert_rowid()),'initiativeId',?,
      'correctsId',?,'isPrimary',?,'operationalEpoch',?,'previousRevision',?)
    WHERE changes()=1`).bind(query.organizationId, query.roadmapId, task_id ?? null, userId,
    'strategy.' + input.resource + '.' + command.action, command.id ?? null, initiative_id ?? null,
    corrects_id ?? null, is_primary ?? null, input.operationalEpoch, input.strategyVersion);
  // Reuse the existing SQLite transaction assertion from 0039. On success it
  // writes nothing. On zero changes it aborts the entire batch, even if an
  // audit trigger silently ignored the insert, or a primary had been demoted.
  const guard = db.prepare('INSERT INTO project_save_transaction_guard(value) SELECT 0 WHERE changes()<>1');
  try {
    const results = await db.batch([...statements, audit, guard]);
    return { id: results[statements.length - 1].results[0].id };
  } catch (error) {
    if (!/CHECK constraint failed: value\s*=\s*1\b/i.test(String(error?.message))) throw error;
    await current(ctx); // Distinguish authorization loss from an obsolete form.
    throw stale();
  }
}
