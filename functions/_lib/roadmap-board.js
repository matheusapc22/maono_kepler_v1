import { sha256Hex } from './auth.js';
import { check } from './organization-management-contract.js';
import {
  boardScopeSql, organizationScopeSql, positive, resources, scopeSql, strategyContext, valid,
} from './roadmap-strategy.js';

const found = value => check(value, 'Recurso não encontrado.', 404, 'STRATEGY_NOT_FOUND');
const planIds = params => ({ organizationId: positive(params.id), roadmapId: positive(params.roadmapId) });
const scopeArgs = ctx => [ctx.tokenHash, ctx.userId, ctx.query.organizationId, ctx.query.roadmapId,
  Number(ctx.query.pausedOnly ?? false)];

// A paused-only link may outlive the pause, or the session may have selected
// a different active organization. Never serve active data through that link.
const visible = prefix => `${prefix}, visible AS (SELECT * FROM authorized WHERE active=0 OR ?=0)`;

function readParams(url, fields = []) {
  const q = new URL(url).searchParams;
  const allowed = new Set(['pausedOnly', ...fields]);
  for (const key of q.keys()) valid(allowed.delete(key));
  valid(!q.has('pausedOnly') || q.get('pausedOnly') === '1');
  return q;
}

// The active Gantt selector can be unavailable during a pause. Discover plans
// only inside the explicit E1 read scope, without granting access to the Gantt.
export async function readStrategyPlans(context) {
  const { db, tokenHash, userId, query } = await strategyContext(context, 'read', (params, url) => ({
    organizationId: positive(params.id), pausedOnly: readParams(url).has('pausedOnly'),
  }));
  const { organizationId, pausedOnly } = query;
  const { results } = await db.prepare(`${organizationScopeSql}
    SELECT a.active, r.id, r.name FROM authorized_org a
    LEFT JOIN organization_roadmaps r ON r.organization_id=a.organization_id AND r.status<>'archived'
    WHERE a.active=0 OR ?=0 ORDER BY r.id DESC`).bind(tokenHash, userId, organizationId, Number(pausedOnly)).all();
  found(results[0]);
  return {
    organizationId, organizationActive: results[0].active === 1,
    plans: results.filter(row => row.id != null).map(({ id, name }) => ({ id, name })),
  };
}

function parseBoard(params, url) {
  const q = readParams(url, ['search', 'objectiveId', 'horizon', 'initiativeId', 'taskId', 'limit', 'cursor']);
  const id = key => q.has(key) ? positive(q.get(key)) : null;
  const initiativeId = id('initiativeId');
  const taskId = id('taskId');
  valid(!taskId || initiativeId);
  const search = (q.get('search') ?? '').trim();
  valid(search.length <= 120 && !search.includes('\0'));
  const horizon = q.get('horizon');
  valid([null, 'now', 'next', 'later', 'unset'].includes(horizon));
  const limit = id('limit') ?? 100;
  valid(limit <= 100);
  const cursor = q.get('cursor');
  valid(cursor === null || /^[1-9]\d{0,15}\.[a-f0-9]{64}$/.test(cursor));
  return { ...planIds(params), search, horizon, initiativeId, taskId, objectiveId: id('objectiveId'),
    pausedOnly: q.has('pausedOnly'), limit, cursor, before: cursor ? positive(cursor.split('.')[0]) : null };
}

// A single optional probe for both surfaces. Hints never authorize writes.
// Missing edit-only dependencies must not take down a valid read.
function permissions(ctx) {
  return ctx.db.prepare(`${visible(boardScopeSql)}
    SELECT a.*, o.name AS organizationName, r.name AS roadmapName, m.manager_name AS managerName,
      EXISTS(SELECT 1 FROM can_edit) AS editor, (SELECT authority FROM decision) AS authority,
      EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='project_save_transaction_guard') AS hasGuard,
      EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='roadmap_events') AS hasEvents
    FROM visible a JOIN assignment m ON m.organization_id=a.organization_id
    JOIN organizations o ON o.id=a.organization_id
    JOIN organization_roadmaps r ON r.organization_id=a.organization_id AND r.id=a.roadmap_id`).bind(...scopeArgs(ctx));
}

function actions(env, row) {
  const writable = row.active === 1 && row.hasGuard === 1;
  return {
    canEdit: writable && env.ROADMAP_STRATEGY_EDIT_V1 === 'true' && row.hasEvents === 1 && row.editor === 1,
    decisionMode: writable && env.ROADMAP_HORIZON_V1 === 'true' ? row.authority : null,
  };
}

export async function strategyHints(context) {
  const { env } = context;
  if (env.ROADMAP_STRATEGY_V1 !== 'true' || env.ROADMAP_GOVERNANCE_V1 !== 'true') return {};
  try {
    const ctx = await strategyContext(context, 'read', planIds);
    const row = await permissions(ctx).first();
    if (!row) return {};
    const { canEdit, decisionMode } = actions(env, row);
    return { strategyBoard: true, ...(canEdit && { strategyEditing: true }), ...(decisionMode && { horizonDecision: true }) };
  } catch { return {}; } // Keep the Gantt available without G1/E1.
}

// A former or unrelated member's name cannot be resolved via an old owner_id.
const ownerJoin = `LEFT JOIN organization_users member ON member.organization_id=x.organization_id
    AND member.user_id=x.owner_id
  LEFT JOIN users owner ON owner.id=member.user_id AND owner.active=1`;
const taskCount = `(SELECT count(*) FROM roadmap_initiative_tasks x ${resources.tasks.join}
  WHERE x.organization_id=i.organization_id AND x.roadmap_id=i.roadmap_id AND x.initiative_id=i.id)`;
const cards = `${visible(scopeSql)}, cards AS (
  SELECT x.organization_id, x.roadmap_id, x.id, x.objective_id AS objectiveId, x.title, x.hypothesis,
    x.horizon, x.next_review_on AS nextReviewOn, owner.name AS ownerName, x.version
  FROM visible a JOIN roadmap_initiatives x ON x.organization_id=a.organization_id AND x.roadmap_id=a.roadmap_id
  ${ownerJoin}
  WHERE x.status='active'
)`;
const cardFields = `i.id, i.objectiveId, i.title, i.hypothesis, i.horizon,
  i.nextReviewOn, i.ownerName, i.version, ${taskCount} AS taskCount`;

function boardPage(ctx) {
  const { search, horizon, objectiveId, before, limit } = ctx.query;
  const filters = [];
  const args = scopeArgs(ctx);
  if (objectiveId) { filters.push('objectiveId=?'); args.push(objectiveId); }
  if (horizon === 'unset') filters.push('horizon IS NULL');
  else if (horizon) { filters.push('horizon=?'); args.push(horizon); }
  if (search) {
    filters.push('(instr(lower(title),lower(?))>0 OR CAST(id AS TEXT)=?)');
    args.push(search, search.replace(/^#/, ''));
  }
  if (before) args.push(before);
  // Counts cover the entire filtered scope, independent of the cursor.
  return ctx.db.prepare(`${cards}, matches AS (
      SELECT * FROM cards ${filters.length ? 'WHERE ' + filters.join(' AND ') : ''}
    ), counts AS (
      SELECT count(*) AS total, count(*) FILTER (WHERE horizon='now') AS now,
        count(*) FILTER (WHERE horizon='next') AS next, count(*) FILTER (WHERE horizon='later') AS later,
        count(*) FILTER (WHERE horizon IS NULL) AS unset FROM matches
    ), page AS (SELECT * FROM matches ${before ? 'WHERE id<?' : ''} ORDER BY id DESC LIMIT ?)
    SELECT counts.*, ${cardFields} FROM counts LEFT JOIN page i ON 1 ORDER BY i.id DESC`).bind(...args, limit + 1);
}

const recent = 50;
function detailStatements(ctx) {
  const { initiativeId } = ctx.query;
  if (!initiativeId) return [];
  const select = sql => ctx.db.prepare(sql).bind(...scopeArgs(ctx), initiativeId);
  const children = (spec, extra = '', limit = '') => select(`${visible(scopeSql)}
    SELECT x.${spec.key ?? 'id'} AS id, ${spec.columns}${extra}
    FROM visible a JOIN ${spec.table} x ON x.organization_id=a.organization_id AND x.roadmap_id=a.roadmap_id
    ${spec.join ?? ''}
    WHERE x.initiative_id=? ORDER BY x.${spec.key ?? 'id'} DESC ${limit}`);
  const cap = 'LIMIT ' + (recent + 1);
  return [
    select(`${cards} SELECT ${cardFields} FROM cards i WHERE i.id=?`),
    children(resources.tasks),
    children(resources.evidence, '', cap),
    children(resources.history, ', x.evidence_id AS evidenceId', cap),
  ];
}

function selectedDetail(query, [selection, links, evidence, history]) {
  if (!query.initiativeId) return null;
  found(selection.results[0]);
  const tasks = links.results.map(({ id, title, isPrimary }) => ({ id, title, isPrimary: Boolean(isPrimary) }));
  found(!query.taskId || tasks.some(task => task.id === query.taskId));
  return {
    ...selection.results[0], tasks,
    evidence: evidence.results.slice(0, recent).map(({ id, observedOn, correctsId }) => ({ id, observedOn, correctsId })),
    history: history.results.slice(0, recent),
    hasMoreEvidence: evidence.results.length > recent, hasMoreHistory: history.results.length > recent,
  };
}

export async function readBoard(context) {
  const ctx = await strategyContext(context, 'read', parseBoard);
  const { db, userId, query } = ctx;
  const { organizationId, roadmapId, objectiveId, search, horizon, cursor, before, limit } = query;
  // One D1 read transaction. Each statement joins the same authorized scope.
  // A deep link selects independently of the current filters or page.
  const [goals, page, ...selection] = await db.batch([
    db.prepare(`${visible(scopeSql)}
      SELECT x.id, x.title, x.problem, x.expected_outcome AS expectedOutcome, x.indicator, x.baseline,
        owner.name AS ownerName
      FROM visible a JOIN roadmap_objectives x ON x.organization_id=a.organization_id AND x.roadmap_id=a.roadmap_id
      ${ownerJoin}
      WHERE x.status='active' OR EXISTS (SELECT 1 FROM roadmap_initiatives i WHERE i.organization_id=x.organization_id
        AND i.roadmap_id=x.roadmap_id AND i.objective_id=x.id AND i.status='active')
      ORDER BY x.title, x.id`).bind(...scopeArgs(ctx)),
    boardPage(ctx), ...detailStatements(ctx),
    // Recheck time-limited grants and session expiry at the end of the batch.
    permissions(ctx),
  ]);
  const row = selection.pop().results[0];
  found(row && (!objectiveId || goals.results.some(goal => goal.id === objectiveId)));
  const position = async id => id + '.' + await sha256Hex(JSON.stringify([
    'board', userId, row.role, row.membership, organizationId, roadmapId, row.operational_epoch,
    row.governance_version, query.pausedOnly, objectiveId, search, horizon, id,
  ]));
  if (cursor) valid(cursor === await position(before));
  const { now, next, later, unset, total } = page.results[0];
  const items = page.results.filter(item => item.id != null).slice(0, limit)
    .map(({ now, next, later, unset, total, ...item }) => item);
  return {
    organizationId, organizationName: row.organizationName, roadmapId, roadmapName: row.roadmapName,
    organizationActive: row.active === 1, governanceVersion: row.governance_version,
    operationalEpoch: row.operational_epoch, managerName: row.managerName, ...actions(context.env, row),
    objectives: goals.results, counts: { now, next, later, unset }, total, items,
    nextCursor: page.results.length > limit ? await position(items.at(-1).id) : null,
    detail: selectedDetail(query, selection),
  };
}
