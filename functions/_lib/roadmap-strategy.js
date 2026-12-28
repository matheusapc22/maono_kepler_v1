import { requireSession, SESSION_COOKIE_NAME, sha256Hex } from './auth.js';
import { getCookie } from './http.js';
import { check } from './organization-management-contract.js';
import { requireRoadmapGovernanceReady } from './roadmap-governance.js';

// Read projections only. No grant to resolve a protected evidence source exists
// yet. Never project its URL, summary, snapshots, command key or payload hash.
export const resources = {
  objectives: {
    table: 'roadmap_objectives', search: true,
    columns: 'x.title, x.problem, x.expected_outcome AS expectedOutcome, x.indicator, x.baseline, x.status, x.version',
  },
  initiatives: {
    table: 'roadmap_initiatives', search: true,
    columns: `x.objective_id AS objectiveId, x.title, x.hypothesis, x.status,
      x.horizon, x.next_review_on AS nextReviewOn, x.version`,
  },
  evidence: {
    table: 'roadmap_evidence', child: true,
    columns: 'x.initiative_id AS initiativeId, x.observed_on AS observedOn, x.corrects_id AS correctsId, x.version',
  },
  history: {
    table: 'roadmap_horizon_events', child: true,
    columns: `x.initiative_id AS initiativeId, x.actor_id AS actorId, x.decision_mode AS decisionMode,
      x.before_horizon AS beforeHorizon, x.after_horizon AS afterHorizon, x.reason,
      x.next_review_on AS nextReviewOn, x.initiative_version AS initiativeVersion, x.created_at AS createdAt`,
  },
  tasks: {
    table: 'roadmap_initiative_tasks', child: true, key: 'task_id',
    columns: 'x.initiative_id AS initiativeId, x.is_primary AS isPrimary, t.title',
    join: `JOIN roadmap_tasks t ON t.organization_id=x.organization_id AND t.roadmap_id=x.roadmap_id
      AND t.id=x.task_id AND t.archived_at IS NULL`,
  },
};

export function valid(ok) {
  check(ok, 'Parâmetros de consulta inválidos.', 400, 'STRATEGY_INVALID_QUERY');
}

export function positive(value) {
  valid(/^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value)));
  return Number(value);
}

function parseQuery(params, url) {
  const query = new URL(url).searchParams;
  const resource = query.get('resource') ?? 'initiatives';
  valid(Object.hasOwn(resources, resource));
  const spec = resources[resource];
  const allowed = new Set(['resource', 'id', 'cursor', 'limit']);
  if (spec.child) allowed.add('initiativeId');
  if (spec.search) allowed.add('search');
  if (resource === 'initiatives') allowed.add('objectiveId');
  for (const name of query.keys()) valid(allowed.delete(name)); // Also reject duplicate keys.
  const limit = positive(query.get('limit') ?? 20);
  const search = (query.get('search') ?? '').trim();
  valid(limit <= 50 && search.length <= 120 && !search.includes('\0'));
  const id = query.has('id') ? positive(query.get('id')) : null;
  const parentId = spec.child ? positive(query.get('initiativeId'))
    : query.has('objectiveId') ? positive(query.get('objectiveId')) : null;
  const cursor = query.get('cursor');
  valid(cursor === null || (!id && /^[1-9]\d{0,15}\.[a-f0-9]{64}$/.test(cursor)));
  return {
    organizationId: positive(params.id), roadmapId: positive(params.roadmapId),
    resource, spec, limit, search, id, parentId, cursor,
    before: cursor ? positive(cursor.split('.')[0]) : null,
  };
}

// One snapshot for session, membership, roadmap.view, governance, count and
// records. Generic can() denies paused orgs outright and accepts some legacy
// session-only memberships. Neither exception belongs in a strategy read.
// A paused org can disappear from the active selector. Only this GET may read
// it by explicit scope while the membership AND permission remain valid.
// Only administrative roles come from the account. Resolve all other roles
// from this membership (including the legacy client alias), also for cursors.
export const organizationScopeSql = `WITH scope AS (
  SELECT o.id AS organization_id, o.active, g.version AS governance_version, g.operational_epoch,
    u.id AS actor_id, s.active_organization_id, m.id AS membership,
    CASE
      WHEN lower(trim(u.role)) IN ('admin','super_admin') THEN lower(trim(u.role))
      WHEN lower(trim(m.access_level))='client' THEN 'owner'
      WHEN lower(trim(m.access_level)) IN ('owner','editor','viewer') THEN lower(trim(m.access_level))
    END AS role
  FROM organizations o
  JOIN roadmap_governance g ON g.organization_id=o.id
  JOIN sessions s ON s.token_hash=? AND julianday(s.expires_at)>julianday('now')
  JOIN users u ON u.id=s.user_id AND u.id=? AND u.active=1
  LEFT JOIN organization_users m ON m.organization_id=o.id AND m.user_id=u.id
  WHERE o.id=?
    AND NOT EXISTS (SELECT 1 FROM organization_deletions d WHERE d.organization_id=o.id)
), authorized_org AS (
  SELECT c.organization_id, c.active, c.governance_version, c.operational_epoch, c.membership, c.role
  FROM scope c
  WHERE c.role='super_admin' OR (
    c.membership IS NOT NULL AND (c.active_organization_id=c.organization_id OR c.active=0)
    AND NOT EXISTS (SELECT 1 FROM user_permission_denials d
      WHERE d.user_id=c.actor_id AND d.organization_id=c.organization_id AND d.permission='roadmap.view')
    AND (c.role IN ('admin','owner') OR
      (c.role IN ('editor','viewer') AND (
        EXISTS (SELECT 1 FROM role_permissions p WHERE p.role=c.role
          AND p.permission='roadmap.view' AND p.active=1 AND p.scope_type IN ('global','organization'))
        OR EXISTS (SELECT 1 FROM user_permissions p WHERE p.user_id=c.actor_id AND p.active=1
          AND p.permission='roadmap.view' AND p.project_id IS NULL
          AND (p.organization_id IS NULL OR p.organization_id=c.organization_id)
          AND (p.expires_at IS NULL OR julianday(p.expires_at)>julianday('now')))
      ))
    )
  )
)`;

export const scopeSql = `${organizationScopeSql}, authorized AS (
  SELECT a.*, r.id AS roadmap_id FROM authorized_org a
  JOIN organization_roadmaps r ON r.organization_id=a.organization_id AND r.id=? AND r.status<>'archived'
)`;

// The editor is a strict subset of the existing read scope. Neither a role
// grant, a global grant, a project grant nor a nomination is an edit grant.
const editAccess = `can_edit AS (
  SELECT a.* FROM authorized a JOIN scope c ON c.organization_id=a.organization_id
  WHERE a.role='super_admin' OR (a.role='admin'
    AND EXISTS (SELECT 1 FROM user_permissions p WHERE p.user_id=c.actor_id
      AND p.organization_id=a.organization_id AND p.project_id IS NULL
      AND p.permission='roadmap.strategy.edit' AND p.active=1
      AND (p.expires_at IS NULL OR julianday(p.expires_at)>julianday('now')))
    AND NOT EXISTS (SELECT 1 FROM user_permission_denials d WHERE d.user_id=c.actor_id
      AND d.organization_id=a.organization_id AND d.permission='roadmap.strategy.edit'))
)`;

// The last committed strategy event is the revision of this plan's form,
// including evidence and task links which have no mutable row version.
export const editorScopeSql = `${scopeSql}, ${editAccess}, editor AS (
  SELECT a.*, COALESCE((SELECT MAX(e.id) FROM roadmap_events e
    WHERE e.organization_id=a.organization_id AND e.roadmap_id=a.roadmap_id
      AND e.event_type GLOB 'strategy.*'),0) AS strategy_version
  FROM can_edit a
)`;

// The decision scope is independent from the editor. A paused organization
// still admits an authorized GET, but never a mutation. Resolve the effective
// mode in the same snapshot as the actor, membership, page and its count.
const decisionAccess = `assignment AS (
  SELECT a.organization_id, manager.id AS manager_id, manager.name AS manager_name
  FROM authorized a JOIN roadmap_governance g ON g.organization_id=a.organization_id
  LEFT JOIN organization_users member ON member.id=g.membership_id
    AND member.organization_id=g.organization_id AND member.user_id=g.manager_user_id
  LEFT JOIN users manager ON manager.id=member.user_id AND manager.active=1 AND lower(trim(manager.role))='admin'
), decision AS (
  SELECT a.*, CASE WHEN a.role='admin' THEN 'manager'
      WHEN d.manager_id IS NULL THEN 'fallback' ELSE 'intervention' END AS authority
  FROM authorized a JOIN scope c ON c.organization_id=a.organization_id
  JOIN assignment d ON d.organization_id=a.organization_id
  WHERE a.role='super_admin' OR (a.role='admin' AND c.actor_id=d.manager_id)
)`;

export const decisionScopeSql = `${scopeSql}, ${decisionAccess}`;
export const boardScopeSql = `${decisionScopeSql}, ${editAccess}`;

function selectPage(db, userId, tokenHash, query, access) {
  const editing = access === 'edit';
  const [prefix, source] = access === 'horizon' ? [decisionScopeSql, 'decision']
    : editing ? [editorScopeSql, 'editor'] : [scopeSql, 'authorized'];
  const { organizationId, roadmapId, spec, parentId, search, id, before, limit } = query;
  const args = [tokenHash, userId, organizationId, roadmapId];
  const key = spec.key ?? 'id';
  const parent = spec.child ? 'roadmap_initiatives' : 'roadmap_objectives';
  const parentKey = spec.child ? 'initiative_id' : 'objective_id';
  // Table/column names come only from the fixed projections above. A missing
  // parent must be indistinguishable from a valid ID in a different scope.
  const joinParent = parentId ? `JOIN ${parent} parent ON parent.organization_id=s.organization_id
    AND parent.roadmap_id=s.roadmap_id AND parent.id=?` : '';
  if (parentId) args.push(parentId);
  const filters = [];
  if (parentId) { filters.push(`x.${parentKey}=?`); args.push(parentId); }
  if (id) { filters.push(`x.${key}=?`); args.push(id); }
  if (search) { filters.push('instr(lower(x.title),lower(?))>0'); args.push(search); }
  if (before) args.push(before);
  args.push(limit + 1);
  const extra = editing && spec.search ? ', x.owner_id AS ownerId'
    : access === 'horizon' && query.resource === 'history' ? ', x.evidence_id AS evidenceId' : '';
  return db.prepare(`${prefix},
    target AS (SELECT s.* FROM ${source} s ${joinParent}),
    matches AS (
      SELECT x.${key} AS id, ${spec.columns}${extra}
      FROM target a JOIN ${spec.table} x ON x.organization_id=a.organization_id AND x.roadmap_id=a.roadmap_id
      ${spec.join ?? ''}
      ${filters.length ? 'WHERE ' + filters.join(' AND ') : ''}
    ),
    page AS (SELECT * FROM matches ${before ? 'WHERE id<?' : ''} ORDER BY id DESC LIMIT ?)
    SELECT a.*, (SELECT count(*) FROM matches) AS total, page.*
    FROM target a LEFT JOIN page ON 1 ORDER BY page.id DESC`).bind(...args).all();
}

export async function strategyContext({ env, request, params }, access, parse = parseQuery) {
  const actor = await requireSession(env, request);
  check(env.ROADMAP_STRATEGY_V1 === 'true', 'Estratégia indisponível.', 503, 'STRATEGY_DISABLED');
  if (access === 'horizon') check(env.ROADMAP_HORIZON_V1 === 'true', 'Decisão indisponível.', 503, 'HORIZON_DISABLED');
  if (access === 'edit') check(env.ROADMAP_STRATEGY_EDIT_V1 === 'true', 'Edição indisponível.', 503, 'STRATEGY_EDIT_DISABLED');
  await requireRoadmapGovernanceReady(env);
  const query = parse(params, request.url);
  if (access === 'horizon') valid(['initiatives', 'history', 'evidence'].includes(query.resource));
  const tokenHash = await sha256Hex(getCookie(request, SESSION_COOKIE_NAME));
  const db = env.DB.withSession?.('first-primary') ?? env.DB;
  const tables = Object.values(resources).map(spec => spec.table);
  const guards = tables.flatMap(table => [
    'org_delete_guard_' + table + '_insert', 'org_delete_guard_' + table + '_update', table + '_delete_guard',
  ]);
  const indexes = ['idx_strategy_roadmap_scope', 'idx_strategy_task_scope', 'idx_strategy_one_primary'];
  if (access === 'edit') tables.push('roadmap_events');
  if (access === 'edit' || access === 'horizon') tables.push('project_save_transaction_guard');
  const schema = await db.prepare(`SELECT count(*) AS n FROM sqlite_master
    WHERE (type='table' AND name IN (${tables.map(() => '?').join(',')}))
      OR (type='trigger' AND name IN (${guards.map(() => '?').join(',')}))
      OR (type='index' AND name IN (?,?,?))`).bind(...tables, ...guards, ...indexes).first();
  check(schema?.n === tables.length + guards.length + indexes.length, 'Estratégia indisponível.', 503, 'STRATEGY_SCHEMA_REQUIRED');

  return { db, userId: actor.id, tokenHash, query };
}

export async function readStrategy(context, access = 'read') {
  const editing = access === 'edit';
  const deciding = access === 'horizon';
  const { db, userId, tokenHash, query } = await strategyContext(context, access);
  const { results } = await selectPage(db, userId, tokenHash, query, access);
  const scope = results[0];
  check(scope && (!query.id || scope.id != null), 'Recurso não encontrado.', 404, 'STRATEGY_NOT_FOUND');
  const { organizationId, roadmapId, resource, parentId, search, cursor, before, limit } = query;
  // A cursor is a position, never an authorization. Scope is rechecked in SQL on every page.
  const position = async id => id + '.' + await sha256Hex(JSON.stringify([
    userId, scope.role, scope.membership, organizationId, roadmapId, scope.operational_epoch,
    ...(editing ? ['edit', scope.strategy_version] : []),
    ...(deciding ? ['horizon', scope.authority] : []),
    scope.governance_version, resource, parentId, search, id,
  ]));
  if (cursor) valid(cursor === await position(before));
  const items = results.filter(row => row.id != null).slice(0, limit).map(row => {
    const { organization_id, roadmap_id, active, governance_version, operational_epoch, strategy_version, membership, role, authority, total, ...item } = row;
    if (resource === 'tasks') item.isPrimary = Boolean(item.isPrimary);
    return item;
  });
  return {
    organizationId, roadmapId, resource, items, total: scope.total,
    nextCursor: results.length > limit ? await position(items.at(-1).id) : null,
    organizationActive: scope.active === 1, readOnly: (!editing && !deciding) || scope.active !== 1,
    ...(deciding ? { decisionMode: scope.authority } : {}),
    ...(editing ? { canEdit: scope.active === 1, strategyVersion: scope.strategy_version } : {}),
    governanceVersion: scope.governance_version, operationalEpoch: scope.operational_epoch,
  };
}
