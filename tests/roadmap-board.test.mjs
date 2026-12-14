import assert from 'node:assert/strict';
import test from 'node:test';
import { onRequest as gantt } from '../functions/api/organizations/[id]/roadmaps/[roadmapId].js';
import { onRequest as board } from '../functions/api/organizations/[id]/roadmaps/[roadmapId]/board.js';
import { onRequest as plans } from '../functions/api/organizations/[id]/roadmaps/strategy-plans.js';
import { roadmapStrategyEditFixture } from './helpers/roadmap-strategy-edit-fixture.mjs';

// Two organizations, two populated plans and an empty legacy plan in A.
// E1-A grants read, E1-B grants edit to Admin 5, Admin 6 has only a panel grant.
function fixture(t, hooks) {
  const f = roadmapStrategyEditFixture(t, hooks);
  f.env.ROADMAP_HORIZON_V1 = 'true';
  f.db.exec(`
    INSERT INTO organization_roadmaps(id,organization_id,name,start_date,end_date,created_by)
      VALUES(12,1,'Legado','2026-01-01','2026-12-31',1);
    UPDATE roadmap_objectives SET problem='Incerteza',expected_outcome='Medir',indicator='Percentual',baseline='10%',owner_id=5 WHERE id=10;
    UPDATE roadmap_initiatives SET horizon='now',next_review_on='2030-03-18',version=2,hypothesis='Medir primeiro',owner_id=5 WHERE id=10;
    INSERT INTO roadmap_objectives(id,organization_id,roadmap_id,title) VALUES(30,1,10,'Qualidade');
    INSERT INTO roadmap_initiatives(id,organization_id,roadmap_id,objective_id,title,horizon,next_review_on) VALUES
      (31,1,10,30,'Revisar mapa','next','2030-04-01'),
      (32,1,10,30,'Revisar dados','later','2030-05-01'),
      (33,1,10,10,'Aguardando',NULL,NULL);
    INSERT INTO roadmap_initiative_tasks(organization_id,roadmap_id,initiative_id,task_id,is_primary)
      SELECT organization_id,id,id,id,1 FROM organization_roadmaps WHERE id<>12;
    INSERT INTO roadmap_initiative_tasks(organization_id,roadmap_id,initiative_id,task_id,is_primary)
      VALUES(1,10,31,10,0);
    INSERT INTO roadmap_tasks(id,organization_id,roadmap_id,phase_id,title,start_date,end_date,created_by)
      VALUES(34,1,10,10,'Sem vínculo','2026-03-10','2026-03-11',1);
    INSERT INTO roadmap_horizon_events(organization_id,roadmap_id,initiative_id,actor_id,decision_mode,
      after_horizon,reason,next_review_on,governance_version,operational_epoch,initiative_version,command_key,payload_hash,evidence_id)
      SELECT organization_id,id,id,1,'fallback','now','Histórico '||name,'2030-03-18',0,0,2,'private-key-'||id,'private-hash',id
      FROM organization_roadmaps WHERE id<>12;`);
  return f;
}

const ids = rows => rows.map(row => row.id).sort((a, b) => a - b);
const link = 'initiativeId=10&taskId=10';
const deny = "INSERT INTO user_permission_denials(user_id,organization_id,permission) VALUES(5,1,'roadmap.view')";
const pause = 'UPDATE organizations SET active=0 WHERE id=1';
const resume = 'UPDATE organizations SET active=1 WHERE id=1';

async function call(f, query = '', { org = 1, plan = 10, user = 5, handler = board, method = 'GET' } = {}) {
  const target = handler === plans ? 'strategy-plans' : plan + (handler === board ? '/board' : '');
  const url = 'https://local.invalid/api/organizations/' + org + '/roadmaps/' + target;
  const request = new Request(query ? url + '?' + query : url, { method, headers: user ? f.headers(user) : {} });
  const params = handler === plans ? { id: String(org) } : { id: String(org), roadmapId: String(plan) };
  const response = await handler({ request, params, env: f.env });
  const data = await response.json();
  if (handler !== gantt || response.ok) assert.equal(response.headers.get('Cache-Control'), 'private, no-store');
  if (handler !== gantt) {
    assert.equal(response.headers.get('Allow'), 'GET');
    assert.doesNotMatch(JSON.stringify(data), /private-|@example|@offline|commandKey|payloadHash|sourceRef|source_ref|summary/);
  }
  return { status: response.status, data };
}

async function get(f, query = '', options) {
  const { status, data } = await call(f, query, options);
  assert.equal(status, 200, JSON.stringify(data));
  assert.equal(data.ok, true);
  return data;
}

async function blocked(f, status, query = '', options) {
  const response = await call(f, query, options);
  assert.equal(response.status, status, query + ' ' + JSON.stringify(response.data));
  assert.equal(response.data.ok, false);
  for (const key of ['items', 'plans', 'counts', 'detail', 'objectives', 'total', 'nextCursor', 'managerName', 'organizationName']) {
    assert.equal(response.data[key], undefined, key);
  }
  assert.doesNotMatch(JSON.stringify(response.data), /Offline [AB]|Alfa|Beta|Outro plano|Histórico/);
}

test('E2: board and discovery only accept GET and honor the G1/E1 readiness gates independently of Gantt', async t => {
  const f = fixture(t);
  const changes = () => f.db.prepare('SELECT total_changes() AS n').get().n;
  const before = changes();
  for (const handler of [board, plans]) {
    await blocked(f, 401, '', { handler, user: 0 });
    await blocked(f, 401, '', { handler, user: 8 });
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) await blocked(f, 405, '', { handler, method });
  }
  assert.equal(changes(), before);
  assert.equal((await get(f, '', { handler: gantt })).strategyBoard, true);
  async function unavailable() {
    for (const handler of [board, plans]) await blocked(f, 503, '', { handler });
    const bundle = await get(f, '', { handler: gantt });
    assert.notEqual(bundle.strategyBoard, true);
    assert.deepEqual(ids(bundle.tasks), [10, 34]);
  }
  for (const name of ['ROADMAP_GOVERNANCE_V1', 'ROADMAP_STRATEGY_V1']) {
    delete f.env[name];
    await unavailable();
    f.env[name] = 'true';
  }
  f.db.exec('DROP INDEX idx_strategy_one_primary');
  await unavailable();
});

test('E2: the empty legacy plan stays empty and no read backfills initiatives or links', async t => {
  const f = fixture(t);
  f.db.exec(`INSERT INTO roadmap_phases(id,organization_id,roadmap_id,name) VALUES(12,1,12,'Antiga');
    INSERT INTO roadmap_tasks(id,organization_id,roadmap_id,phase_id,title,start_date,end_date,created_by)
      VALUES(12,1,12,12,'Já existente','2026-03-01','2026-04-01',1)`);
  const before = f.db.prepare('SELECT total_changes() AS n').get().n;
  const page = await get(f, '', { plan: 12 });
  assert.equal(page.total, 0);
  assert.deepEqual(page.counts, { now: 0, next: 0, later: 0, unset: 0 });
  assert.deepEqual(page.items, []);
  assert.deepEqual(page.objectives, []);
  assert.equal(page.detail, null);
  assert.equal(f.db.prepare('SELECT total_changes() AS n').get().n, before);
});

test('E2: Gantt and board keep read access without advertising writes if the E1 transaction guard is absent', async t => {
  const f = fixture(t);
  assert.equal((await f.nominate()).status, 200);
  const before = await get(f, 'search=Alfa', { handler: gantt });
  assert.equal(before.strategyBoard, true);
  assert.equal(before.strategyEditing, true);
  assert.equal(before.horizonDecision, true);
  f.db.exec('DROP TABLE project_save_transaction_guard');
  const after = await get(f, 'search=Alfa', { handler: gantt });
  assert.equal(after.strategyBoard, true);
  assert.notEqual(after.strategyEditing, true);
  assert.notEqual(after.horizonDecision, true);
  assert.deepEqual(after.tasks, before.tasks);
  const page = await get(f, link);
  assert.equal(page.detail.id, 10);
  assert.equal(page.canEdit, false);
  assert.equal(page.decisionMode, null);
});

test('E2: search and filters apply before totals, grouping and paging within one plan', async t => {
  const f = fixture(t);
  const page = await get(f);
  assert.equal(page.organizationId, 1);
  assert.equal(page.roadmapId, 10);
  assert.equal(page.total, 4);
  assert.deepEqual(page.counts, { now: 1, next: 1, later: 1, unset: 1 });
  assert.deepEqual(ids(page.items), [10, 31, 32, 33]);
  assert.deepEqual(ids(page.objectives), [10, 30]);
  const first = await get(f, 'search=REVISAR&objectiveId=30&limit=1');
  assert.equal(first.total, 2);
  assert.deepEqual(first.counts, { now: 0, next: 1, later: 1, unset: 0 });
  assert.equal(first.items.length, 1);
  assert.ok(first.nextCursor);
  const next = await get(f, 'search=REVISAR&objectiveId=30&limit=1&cursor=' + first.nextCursor);
  assert.equal(next.nextCursor, null);
  assert.deepEqual(ids([...first.items, ...next.items]), [31, 32]);
  assert.deepEqual(next.counts, first.counts);
  assert.deepEqual(ids((await get(f, 'search=REVISAR&horizon=next')).items), [31]);
  assert.deepEqual(ids((await get(f, 'horizon=unset')).items), [33]);
  for (const term of ['31', '%2331']) assert.deepEqual(ids((await get(f, 'search=' + term)).items), [31]);
  for (const term of ['Beta', 'Outro+plano', '%25', '_', '%2320']) {
    const empty = await get(f, 'search=' + term);
    assert.equal(empty.total, 0);
    assert.deepEqual(empty.items, []);
    assert.deepEqual(empty.counts, { now: 0, next: 0, later: 0, unset: 0 });
  }
});

test('E2: direct selection outside a filter resolves the original task, primary or supporting, only in its initiative', async t => {
  const f = fixture(t);
  const before = await get(f, '', { handler: gantt });
  const page = await get(f, link + '&search=Revisar&limit=1');
  assert.doesNotMatch(JSON.stringify(page), /Outro plano|Iniciativa Beta|Histórico Beta/);
  assert.equal(page.total, 2);
  const { detail } = page;
  assert.equal(detail.id, 10);
  assert.equal(detail.hypothesis, 'Medir primeiro');
  assert.equal(detail.nextReviewOn, '2030-03-18');
  assert.equal(detail.ownerName, 'Admin Alfa');
  assert.equal(detail.taskCount, 1);
  assert.deepEqual(ids(detail.tasks), [10]);
  assert.equal(detail.tasks[0].isPrimary, true);
  assert.equal(detail.tasks[0].title, 'Tarefa Alfa');
  assert.deepEqual(ids(detail.evidence), [10]);
  assert.deepEqual(detail.history.map(row => [row.reason, row.afterHorizon, row.evidenceId]), [['Histórico Alfa', 'now', 10]]);
  const objective = page.objectives.find(item => item.id === detail.objectiveId);
  assert.deepEqual([objective.problem, objective.expectedOutcome, objective.indicator, objective.baseline],
    ['Incerteza', 'Medir', 'Percentual', '10%']);
  const shared = await get(f, 'initiativeId=31&taskId=10');
  assert.deepEqual(ids(shared.detail.tasks), [10]);
  assert.equal(shared.detail.tasks[0].isPrimary, false);
  const after = await get(f, '', { handler: gantt });
  assert.deepEqual(after.phases, before.phases);
  assert.deepEqual(after.tasks, before.tasks);
  const task = after.tasks.find(row => row.id === shared.detail.tasks[0].id);
  assert.deepEqual([task.startDate, task.endDate, task.phaseId, task.progress], ['2026-01-01', '2026-12-31', 10, 30]);
  await blocked(f, 404, 'initiativeId=32&taskId=10');
  await blocked(f, 404, 'initiativeId=10&taskId=34');
  assert.deepEqual((await get(f, 'initiativeId=33')).detail.tasks, []);
});

test('E2: the board cannot resolve an owner outside the current membership or with a disabled account', async t => {
  const f = fixture(t);
  f.db.exec(`DELETE FROM organization_users WHERE organization_id=1 AND user_id=5;
    UPDATE roadmap_objectives SET owner_id=7 WHERE id=10;
    UPDATE roadmap_initiatives SET owner_id=8 WHERE id=31`);
  const page = await get(f, link, { user: 6 });
  assert.equal(page.detail.ownerName, null);
  assert.equal(page.objectives.find(row => row.id === 10).ownerName, null);
  assert.equal(page.items.find(row => row.id === 31).ownerName, null);
  assert.doesNotMatch(JSON.stringify(page), /Admin Alfa|Admin Externo|Admin Inativo/);
});

test('E2: foreign plan, objective, initiative and task IDs cannot resolve through a direct link', async t => {
  const f = fixture(t);
  for (const user of [5, 1]) {
    for (const id of [11, 20, 999]) {
      for (const query of ['objectiveId=' + id, 'initiativeId=' + id, 'initiativeId=10&taskId=' + id]) {
        await blocked(f, 404, query, { user });
      }
    }
    await blocked(f, 404, link, { org: 2, plan: 10, user });
    await blocked(f, 404, link, { plan: 11, user });
  }
  for (const handler of [board, plans]) await blocked(f, 404, '', { org: 2, plan: 20, handler });
  const beta = await get(f, 'initiativeId=20&taskId=20', { org: 2, plan: 20, user: 7 });
  assert.equal(beta.total, 1);
  assert.equal(beta.detail.title, 'Iniciativa Beta');
  assert.deepEqual(ids(beta.detail.tasks), [20]);
});

test('E2: reject ambiguous links and a cursor reused across identities, plans, filters or pause cycles', async t => {
  const f = fixture(t);
  for (const q of ['organizationId=2', 'search=x&search=y', 'initiativeId=10&initiativeId=11', 'horizon=soon',
    'taskId=10', 'objectiveId=1e1', 'limit=101', 'limit=0', 'cursor=invalid']) await blocked(f, 400, q);
  await blocked(f, 400, 'organizationId=2', { handler: plans });
  const cursor = (await get(f, 'limit=1')).nextCursor;
  assert.ok(cursor);
  const q = 'limit=1&cursor=' + cursor;
  for (const options of [{ user: 6 }, { plan: 11 }]) await blocked(f, 400, q, options);
  for (const filter of ['&objectiveId=10', '&horizon=now', '&search=mapa']) await blocked(f, 400, q + filter);
  f.db.exec(pause + ';' + resume);
  await blocked(f, 400, q);
  f.db.exec(deny);
  await blocked(f, 404, q);
});

test('E2: the board exposes E1-B edit and E1-C decision separately, and honors each gate', async t => {
  const f = fixture(t);
  async function capabilities(user, edit, mode, name) {
    const page = await get(f, '', { user });
    assert.equal(page.canEdit, edit);
    assert.equal(page.decisionMode, mode);
    assert.equal(page.managerName, name);
    assert.equal(page.governanceVersion, f.state().version);
  }
  await capabilities(1, true, 'fallback', null);
  await capabilities(5, true, null, null);
  await capabilities(6, false, null, null);
  assert.equal((await f.nominate(6)).status, 200);
  await capabilities(1, true, 'intervention', 'Admin Beta');
  await capabilities(5, true, null, 'Admin Beta');
  await capabilities(6, false, 'manager', 'Admin Beta');
  assert.equal((await f.nominate(5, f.state().version, crypto.randomUUID(), 1, 'replace')).status, 200);
  await capabilities(6, false, null, 'Admin Alfa');
  await capabilities(5, true, 'manager', 'Admin Alfa');
  delete f.env.ROADMAP_HORIZON_V1;
  await capabilities(5, true, null, 'Admin Alfa');
  delete f.env.ROADMAP_STRATEGY_EDIT_V1;
  await capabilities(1, false, null, 'Admin Alfa');
  f.env.ROADMAP_HORIZON_V1 = 'true';
  await capabilities(5, false, 'manager', 'Admin Alfa');
  f.db.exec('UPDATE users SET active=0 WHERE id=5; UPDATE users SET active=1 WHERE id=5');
  await capabilities(1, false, 'fallback', null);
  await capabilities(5, false, null, null);
});

test('E2: authorized readers keep discovery and detail during pause, without edits or decisions, Gantt stays closed', async t => {
  const f = fixture(t);
  assert.equal((await f.nominate(6)).status, 200);
  const before = await get(f, link);
  f.db.exec(pause);
  for (const user of [1, 5, 6]) {
    const catalog = await get(f, '', { user, handler: plans });
    assert.equal(catalog.organizationId, 1);
    assert.equal(catalog.organizationActive, false);
    assert.deepEqual(ids(catalog.plans), [10, 11, 12]);
    const page = await get(f, link, { user });
    assert.equal(page.organizationActive, false);
    assert.equal(page.canEdit, false);
    assert.equal(page.decisionMode, null);
    assert.equal(page.managerName, 'Admin Beta');
    assert.equal(page.operationalEpoch, before.operationalEpoch + 1);
    assert.deepEqual(page.detail, before.detail);
    assert.deepEqual(page.counts, before.counts);
    assert.equal((await call(f, '', { user, handler: gantt })).status, 403);
  }
  for (const handler of [board, plans]) await blocked(f, 404, '', { user: 7, handler });
  f.db.exec(resume);
  const after = await get(f, link, { user: 6 });
  assert.equal(after.operationalEpoch, before.operationalEpoch + 2);
  assert.equal(after.decisionMode, 'manager');
  assert.equal(after.governanceVersion, before.governanceVersion);
});

test('E2: paused-only discovery and links cannot disclose active data before pause or after resume', async t => {
  const f = fixture(t);
  const paused = 'pausedOnly=1';
  const request = paused + '&' + link + '&limit=1';
  for (const handler of [board, plans]) {
    for (const invalid of ['pausedOnly=0', 'pausedOnly=true', paused + '&' + paused]) {
      await blocked(f, 400, invalid, { handler });
    }
    await blocked(f, 404, paused, { handler });
  }
  f.db.exec(pause + '; UPDATE sessions SET active_organization_id=2 WHERE user_id=5');
  assert.equal((await get(f, paused, { handler: plans })).organizationActive, false);
  const page = await get(f, request);
  assert.equal(page.organizationActive, false);
  assert.equal(page.detail.id, 10);
  assert.equal(page.canEdit, false);
  assert.ok(page.nextCursor);
  await blocked(f, 400, 'limit=1&cursor=' + page.nextCursor);
  assert.equal((await get(f, request + '&cursor=' + page.nextCursor)).total, 4);
  await blocked(f, 404, request, { user: 7 });
  f.db.exec(resume);
  for (const user of [1, 5]) {
    await blocked(f, 404, request, { user });
    await blocked(f, 404, paused, { handler: plans, user });
  }
  assert.equal((await get(f, link, { user: 1 })).organizationActive, true);
});

async function hidden(f) {
  await blocked(f, 404, '', { handler: plans });
  for (const q of ['', 'search=Alfa', 'objectiveId=10&horizon=now', link]) await blocked(f, 404, q);
}

for (const paused of [false, true]) {
  test('E2: membership, grant expiry and denial control all projections while ' + (paused ? 'paused' : 'active'), async t => {
    const f = fixture(t);
    f.db.exec(`UPDATE users SET role='editor' WHERE id=5;
      DELETE FROM role_permissions WHERE role='viewer' AND permission='roadmap.view';
      INSERT INTO organization_users(organization_id,user_id,access_level) VALUES(2,5,'editor');`);
    if (paused) f.db.exec(pause + '; UPDATE sessions SET active_organization_id=2 WHERE user_id=5');
    await hidden(f); // No fallback to the global role or to the other organization's membership.
    f.db.exec("INSERT INTO user_permissions(user_id,organization_id,permission) VALUES(5,1,'roadmap.view')");
    assert.equal((await get(f, link)).canEdit, false);
    f.db.exec("UPDATE user_permissions SET expires_at='2001-01-01' WHERE user_id=5 AND permission='roadmap.view'");
    await hidden(f);
    f.db.exec("UPDATE organization_users SET access_level='editor' WHERE user_id=5 AND organization_id=1");
    assert.equal((await get(f, link)).detail.id, 10);
    assert.deepEqual(ids((await get(f, '', { handler: plans })).plans), [10, 11, 12]);
    f.db.exec(deny);
    await hidden(f);
    f.db.exec('DELETE FROM user_permission_denials WHERE user_id=5; DELETE FROM organization_users WHERE user_id=5 AND organization_id=1');
    await hidden(f);
  });
}

test('E2: denial in the final SQL snapshot defeats an earlier valid session even for the appointed manager', async t => {
  let revoke = false;
  const f = fixture(t, { beforeSql({ db, sql }) {
    if (revoke && sql.includes('WITH scope AS')) {
      revoke = false;
      db.exec(deny);
    }
  } });
  assert.equal((await f.nominate()).status, 200);
  assert.equal((await get(f, link)).decisionMode, 'manager');
  for (const handler of [board, plans]) {
    revoke = true;
    await blocked(f, 404, handler === board ? link : '', { handler });
    assert.equal(revoke, false);
    f.db.exec('DELETE FROM user_permission_denials WHERE user_id=5');
  }
});

test('E2: archived tasks, initiatives and plans no longer resolve or contribute to board totals', async t => {
  const f = fixture(t);
  f.db.exec('UPDATE roadmap_tasks SET archived_at=CURRENT_TIMESTAMP WHERE id=10');
  await blocked(f, 404, link);
  const item = await get(f, 'initiativeId=10');
  assert.deepEqual(item.detail.tasks, []);
  assert.equal(item.detail.taskCount, 0);
  assert.equal(item.items.find(row => row.id === 31).taskCount, 0);
  f.db.exec("UPDATE roadmap_initiatives SET status='archived' WHERE id=10");
  await blocked(f, 404, 'initiativeId=10');
  assert.deepEqual((await get(f)).counts, { now: 0, next: 1, later: 1, unset: 1 });
  f.db.exec("UPDATE organization_roadmaps SET status='archived' WHERE id=10");
  await blocked(f, 404);
  assert.deepEqual(ids((await get(f, '', { handler: plans })).plans), [11, 12]);
});

test('E2: a deletion claim hides board and plan discovery even for Super Admin, with no effect on other organizations', async t => {
  const f = fixture(t);
  f.db.exec(`INSERT INTO organization_deletions(id,organization_id,actor_id,idempotency_key,requested_version,name,slug,path)
    VALUES('synthetic',1,1,'local-claim',1,'Offline A','offline-a','/offline/a')`);
  await hidden(f);
  await blocked(f, 404, link, { user: 1 });
  await blocked(f, 404, '', { user: 1, handler: plans });
  assert.equal((await get(f, '', { org: 2, plan: 20, user: 1 })).total, 1);
});
