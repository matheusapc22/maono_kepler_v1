import { sha256Hex } from './auth.js';
import { check, object, integer } from './organization-management-contract.js';
import { positive, strategyContext, valid } from './roadmap-strategy.js';

// A dedicated cross-organization projection. Never feed these grants into can().
const actor = `WITH actor AS (
 SELECT u.id,s.active_organization_id AS currentOrg,lower(trim(u.role)) AS role
 FROM sessions s JOIN users u ON u.id=s.user_id
 WHERE s.token_hash=? AND u.id=? AND u.active=1 AND julianday(s.expires_at)>julianday('now')
 AND lower(trim(u.role))=?
)`;
const scope =
  actor +
  `, scope AS (
 SELECT o.id AS org,o.name AS organization,o.active,g.manager_user_id AS managerId,
   coalesce(manager.name,'Super Admin') AS manager,g.operational_epoch AS epoch,
   g.version AS governanceVersion,m.version,m.membership_id AS membership
 FROM actor a JOIN organizations o ON 1=1 JOIN roadmap_governance g ON g.organization_id=o.id
 LEFT JOIN users manager ON manager.id=g.manager_user_id
 LEFT JOIN roadmap_panel_members m ON m.user_id=a.id AND m.organization_id=o.id
 WHERE (a.role='super_admin' OR m.granted=1)
 AND NOT EXISTS(SELECT 1 FROM organization_deletions d WHERE d.organization_id=o.id)
)`;

function parse(request, allowed) {
  const q = new URL(request.url).searchParams;
  const keys = new Set(allowed);
  for (const key of q.keys()) valid(keys.delete(key));
  return q;
}

async function panelContext(context, role) {
  const { db, tokenHash, userId } = await strategyContext(context, 'read', () => ({}));
  const args = [tokenHash, userId, role];
  const statement = (sql, ...params) => db.prepare(sql).bind(...args, ...params);
  const current = await statement(actor + ' SELECT * FROM actor').first();
  check(current, 'Acesso indisponível.', 403, 'PANEL_FORBIDDEN');
  const guards = await db
    .prepare(
      `SELECT count(*) AS n FROM sqlite_master WHERE type='trigger' AND name IN
    ('roadmap_panel_account_replaced','roadmap_panel_unlink','roadmap_panel_move','roadmap_panel_replace','roadmap_panel_ineligible',
     'roadmap_panel_immutable_update','roadmap_panel_immutable_delete','roadmap_panel_append_only','roadmap_panel_deletion_claim')`,
    )
    .first();
  check(guards?.n === 9, 'Painel indisponível.', 503, 'PANEL_SCHEMA_REQUIRED');
  return { db, statement };
}

export async function listMembers(context) {
  const { statement } = await panelContext(context, 'super_admin');
  const org = positive(parse(context.request, ['org']).get('org'));
  const { results } = await statement(
    scope +
      `
    SELECT m.user_id AS userId,m.membership_id AS membership,m.granted,m.version,u.name
    FROM scope s JOIN roadmap_panel_members m ON m.organization_id=s.org
    JOIN users u ON u.id=m.user_id AND u.active=1 AND lower(trim(u.role))='admin'
    WHERE s.org=? ORDER BY u.name,u.id`,
    org,
  ).all();
  return { members: results };
}

// One conditional append is both the effective change and the audit record.
// A stale form cannot authorize a new membership or undo a concurrent revoke.
export async function changeGrant(context, body) {
  const { statement } = await panelContext(context, 'super_admin');
  object(body, ['org', 'userId', 'membership', 'version', 'action']);
  valid(['grant', 'revoke'].includes(body.action));
  const result = await statement(
    scope +
      `
    INSERT INTO roadmap_panel_events(organization_id_snapshot,user_id,membership_id,action,actor_id)
    SELECT s.org,m.user_id,m.membership_id,?,a.id FROM actor a CROSS JOIN scope s
    JOIN roadmap_panel_members m ON m.organization_id=s.org
    JOIN users u ON u.id=m.user_id AND u.active=1 AND lower(trim(u.role))='admin'
    WHERE s.org=? AND m.user_id=? AND m.membership_id=? AND m.version=? AND m.granted=?
    RETURNING id AS version`,
    body.action,
    integer(body.org),
    integer(body.userId),
    integer(body.membership),
    integer(body.version, 'Versão', 0),
    Number(body.action === 'revoke'),
  ).first();
  check(result, 'Atualize os acessos antes de continuar.', 409, 'PANEL_ACCESS_CHANGED');
  return result;
}

function filters(q) {
  const clauses = [],
    args = [];
  for (const key of ['org', 'plan', 'managerId']) {
    if (q.has(key)) {
      if (key === 'managerId' && q.get(key) === 'fallback') {
        clauses.push('managerId IS NULL');
        continue;
      }
      clauses.push(key + '=?');
      args.push(positive(q.get(key)));
    }
  }
  if (q.has('search')) {
    const term = q.get('search').trim();
    valid(term.length <= 120 && !term.includes('\0'));
    clauses.push("instr(lower(organization||' '||name||' '||manager),lower(?))>0");
    args.push(term);
  }
  for (const key of ['from', 'to']) {
    if (!q.has(key)) continue;
    const day = q.get(key);
    valid(
      /^\d{4}-\d\d-\d\d$/.test(day) &&
        Number.isFinite(Date.parse(day)) &&
        new Date(day).toISOString().startsWith(day),
    );
    clauses.push(key === 'from' ? 'end_date>=?' : 'start_date<=?');
    args.push(day);
  }
  valid(!q.has('from') || !q.has('to') || q.get('from') <= q.get('to'));
  return { where: clauses.length ? ' WHERE ' + clauses.join(' AND ') : '', args };
}

const plans =
  scope +
  `, plans AS (
 SELECT s.*,r.id AS plan,r.name,r.start_date,r.end_date
 FROM scope s JOIN organization_roadmaps r ON r.organization_id=s.org
 WHERE r.status<>'archived' AND r.archived_at IS NULL
)`;
const live = ` JOIN roadmap_initiatives i ON i.organization_id=p.org AND i.roadmap_id=p.plan AND i.status='active'
 JOIN roadmap_objectives b ON b.organization_id=p.org AND b.roadmap_id=p.plan AND b.id=i.objective_id AND b.status='active'`;

export async function readPanel(context, role) {
  const { db, statement } = await panelContext(context, role);
  const q = parse(context.request, [
    'scope',
    'org',
    'plan',
    'managerId',
    'from',
    'to',
    'search',
    'page',
    'detail',
    'history',
  ]);
  const probe = q.has('scope');
  valid(!probe || (q.size === 1 && q.get('scope') === '1'));
  const detail = q.has('detail') ? positive(q.get('detail')) : null;
  valid(!q.has('history') || detail);
  const page = q.has('page') ? positive(q.get('page')) : 1;
  valid(page <= 1000000);
  const { where, args } = filters(q);
  const visible = plans + ', filtered AS (SELECT * FROM plans' + where + ')';
  const statements = [
    statement(
      scope +
        ` SELECT a.id,a.currentOrg,s.org,s.membership,s.version,s.epoch,s.governanceVersion
      FROM actor a LEFT JOIN scope s ON 1=1 ORDER BY s.org`,
    ),
  ];
  if (!probe) {
    statements.push(
      statement(
        scope + ' SELECT org,organization,active,managerId,manager FROM scope ORDER BY organization,org',
      ),
      statement(plans + ' SELECT org,plan,name FROM plans ORDER BY name,plan'),
      statement(visible + ' SELECT count(*) AS total FROM filtered', ...args),
      statement(
        visible +
          `, stats AS (
        SELECT p.plan AS pid,count(*) AS initiatives,sum(i.horizon='now') AS nowCount,
         sum(i.horizon='next') AS nextCount,sum(i.horizon='later') AS laterCount,
         sum(CASE WHEN i.next_review_on<date('now','-3 hours') THEN 1 ELSE 0 END) AS overdue
        FROM filtered p ${live} GROUP BY p.plan)
        SELECT p.org,p.organization,p.active,p.manager,p.plan,p.name,p.start_date,p.end_date,
          coalesce(initiatives,0) AS initiatives,coalesce(nowCount,0) AS nowCount,
          coalesce(nextCount,0) AS nextCount,coalesce(laterCount,0) AS laterCount,coalesce(overdue,0) AS overdue
        FROM filtered p LEFT JOIN stats ON stats.pid=p.plan
        ORDER BY p.organization,p.name,p.plan LIMIT 20 OFFSET ?`,
        ...args,
        (page - 1) * 20,
      ),
    );
    if (detail) {
      const selected = visible + ', selected AS (SELECT * FROM filtered WHERE plan=?)';
      statements.push(
        statement(
          selected + ' SELECT org,plan,name,organization,active,manager FROM selected',
          ...args,
          detail,
        ),
        statement(
          selected +
            ` SELECT i.id,i.title,b.title AS objective,i.horizon,i.next_review_on AS review
          FROM selected p ${live} ORDER BY i.id`,
          ...args,
          detail,
        ),
        statement(
          selected +
            ` SELECT h.id,i.title,h.before_horizon AS previous,h.after_horizon AS horizon,
          h.created_at AS created,h.reason,h.next_review_on AS review
          FROM selected p ${live} JOIN roadmap_horizon_events h ON h.organization_id=p.org
          AND h.roadmap_id=p.plan AND h.initiative_id=i.id WHERE h.id<? ORDER BY h.id DESC LIMIT 21`,
          ...args,
          detail,
          q.has('history') ? positive(q.get('history')) : Number.MAX_SAFE_INTEGER,
        ),
      );
    }
  }
  // D1 batch gives scope, options, aggregates, detail and history the same snapshot.
  const [identity, organizations, options, totals, rows, plan, initiatives, events] = (
    await db.batch(statements)
  ).map((result) => result.results);
  check(identity.length, 'Sessão indisponível.', 403, 'PANEL_FORBIDDEN');
  const access = {
    actorId: identity[0].id,
    revision: await sha256Hex(JSON.stringify(identity)),
    currentOrg: identity[0].currentOrg,
    available: role === 'super_admin' || identity[0].org != null,
  };
  if (probe) return access;
  check(access.available, 'Acesso indisponível.', 403, 'PANEL_FORBIDDEN');
  check(!detail || plan.length, 'Roadmap indisponível.', 404, 'PANEL_NOT_FOUND');
  return {
    ...access,
    consultedAt: new Date().toISOString(),
    organizations,
    options,
    rows,
    total: totals[0].total,
    detail: detail
      ? { ...plan[0], initiatives, events: events.slice(0, 20), more: events.length > 20 }
      : null,
  };
}
