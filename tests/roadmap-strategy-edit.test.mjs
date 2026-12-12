import assert from 'node:assert/strict';
import test from 'node:test';
import { onRequest as gantt } from '../functions/api/organizations/[id]/roadmaps/[roadmapId].js';
import { roadmapStrategyEditFixture as fixture } from './helpers/roadmap-strategy-edit-fixture.mjs';

const objective = { resource: 'objectives', id: 10, version: 1, title: 'Objetivo revisado' };
const initiative = { resource: 'initiatives', id: 10, version: 1, title: 'Iniciativa revisada' };
const evidence = {
  resource: 'evidence', initiativeId: 10, sourceRef: 'ref-privada', observedOn: '2026-01-02', summary: 'síntese privada',
};
const primary = { resource: 'tasks', action: 'link', initiativeId: 10, taskId: 10, isPrimary: true };
const revoke = "UPDATE user_permissions SET active=0 WHERE user_id=5 AND permission='roadmap.strategy.edit'";

async function open(f, user = 5, query = 'resource=objectives') {
  const { status, body } = await f.edit({ user, query });
  assert.equal(status, 200, JSON.stringify(body));
  assert.doesNotMatch(JSON.stringify(body), /private-|ref-privada|síntese privada|sourceRef|authorId|summary/);
  return body;
}

function form({ strategyVersion, operationalEpoch }, values) {
  return { strategyVersion, operationalEpoch, ...values };
}

async function save(f, values, user = 5) {
  const page = await open(f, user);
  assert.equal(page.canEdit, true);
  const { status, body } = await f.edit({ user, body: form(page, values) });
  assert.equal(status, 200, JSON.stringify(body));
  assert.equal(body.ok, true);
  assert.ok(Number.isSafeInteger(body.id) && body.id > 0);
  return body.id;
}

// Compare business data and audit together to detect partial effects on rejection.
function snapshot(f) {
  return ['roadmap_objectives', 'roadmap_initiatives', 'roadmap_evidence', 'roadmap_initiative_tasks',
    'roadmap_horizon_events', 'roadmap_events', 'roadmap_tasks'].map(table => f.db.prepare('SELECT * FROM ' + table).all());
}

async function rejected(f, options, allowed = [400, 403, 404, 409, 422]) {
  const { status, body } = await f.edit(options);
  assert.ok(allowed.includes(status), status + ' ' + JSON.stringify(body));
  assert.equal(body.ok, false);
  assert.equal(body.items, undefined);
  assert.equal(body.total, undefined);
}

test('E1-B-01: pause blocks every resource even for Super Admin, resume needs a fresh snapshot and explicit save', async t => {
  const f = fixture(t);
  const before = snapshot(f);
  const actors = [5, 1];
  const initial = await Promise.all(actors.map(user => open(f, user)));
  f.db.exec('UPDATE organizations SET active=0 WHERE id=1');
  for (const [index, user] of actors.entries()) {
    const paused = await open(f, user);
    assert.equal(paused.canEdit, false);
    assert.equal(paused.operationalEpoch, initial[index].operationalEpoch + 1);
    for (const command of [objective, initiative, evidence, primary]) {
      await rejected(f, { user, body: form(paused, command) }, [409]);
    }
  }
  f.db.exec('UPDATE organizations SET active=1 WHERE id=1');
  for (const [index, user] of actors.entries()) {
    await rejected(f, { user, body: form(initial[index], objective) }, [409]);
    const reloaded = await open(f, user);
    assert.equal(reloaded.canEdit, true);
    assert.equal(reloaded.operationalEpoch, initial[index].operationalEpoch + 2);
    assert.deepEqual(reloaded.items, initial[index].items);
  }
  assert.deepEqual(snapshot(f), before);
  await save(f, objective);
  assert.equal((await open(f)).items[0].title, objective.title);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM roadmap_events').get().n, 1);
  const stale = form(await open(f), initiative);
  f.db.exec(revoke);
  for (const user of [5, 6]) {
    await rejected(f, { user }, [403, 404]);
    await rejected(f, { user, body: stale }, [403, 404]);
  }
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM roadmap_events').get().n, 1);
  await save(f, initiative, 1);
});

test('E1-B: Gantt advertises editing only to authorized users and stays available without strategy', async t => {
  const f = fixture(t);
  async function bundle(user) {
    const request = new Request('https://local.invalid/api/organizations/1/roadmaps/10', { headers: f.headers(user) });
    const response = await gantt({ request, env: f.env, params: { id: '1', roadmapId: '10' } });
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.deepEqual(result.tasks.map(x => x.id), [10]);
    return result.strategyEditing === true;
  }
  assert.equal(await bundle(5), true);
  assert.equal(await bundle(6), false);
  f.db.exec(revoke);
  assert.equal(await bundle(5), false);
  assert.equal(await bundle(1), true);
  delete f.env.ROADMAP_STRATEGY_EDIT_V1;
  assert.equal(await bundle(1), false);
  f.env.ROADMAP_STRATEGY_EDIT_V1 = 'true';
  f.db.exec('DROP INDEX idx_strategy_one_primary');
  assert.equal(await bundle(1), false);
  await rejected(f, { user: 1 }, [503]);
});

test('E1-B: editing is opt-in, same-origin and requires an authenticated session', async t => {
  const f = fixture(t);
  const body = form(await open(f), objective);
  const before = snapshot(f);
  await rejected(f, { user: 0, body }, [401]);
  await rejected(f, { body, headers: { Origin: 'https://elsewhere.invalid' } }, [403]);
  await rejected(f, { body, headers: { 'X-Maono-Strategy': '' } }, [400, 403]);
  for (const flag of ['ROADMAP_STRATEGY_EDIT_V1', 'ROADMAP_STRATEGY_V1', 'ROADMAP_GOVERNANCE_V1']) {
    delete f.env[flag];
    await rejected(f, {}, [503]);
    await rejected(f, { body }, [503]);
    f.env[flag] = 'true';
  }
  assert.deepEqual(snapshot(f), before);
});

test('E1-01: editing is scoped to the organization, plan, parent and eligible owner', async t => {
  const f = fixture(t);
  const page = await open(f);
  assert.deepEqual(page.items.map(x => x.id), [10]);
  const before = snapshot(f);
  for (const id of [11, 20]) {
    for (const values of [
      { ...objective, id }, { ...initiative, id }, { ...initiative, objectiveId: id },
      { ...evidence, initiativeId: id }, { ...evidence, correctsId: id },
      { ...primary, taskId: id }, { ...primary, initiativeId: id },
    ]) await rejected(f, { body: form(page, values) });
    await rejected(f, { query: 'resource=objectives&id=' + id }, [404]);
    await rejected(f, { query: 'resource=evidence&initiativeId=' + id }, [404]);
  }
  for (const ownerId of [7, 8]) {
    await rejected(f, { body: form(page, { ...objective, ownerId }) });
    await rejected(f, { body: form(page, { ...initiative, ownerId }) });
  }
  await rejected(f, { user: 1, org: 2, plan: 10, body: form(page, objective) });
  f.db.exec(`INSERT INTO organization_users(user_id,organization_id,access_level) VALUES(5,2,'owner');
    UPDATE sessions SET active_organization_id=2 WHERE user_id=5`);
  await rejected(f, { org: 2, plan: 20, body: form(page, { ...objective, id: 20 }) }, [403, 404]);
  await rejected(f, { body: form(page, objective) }, [403, 404]);
  assert.deepEqual(snapshot(f), before);
});

test('E1-02: a manager, Gantt rights, panel, expired, global or role grants cannot replace an explicit local Admin grant', async t => {
  const f = fixture(t);
  const page = await open(f);
  const before = snapshot(f);
  assert.equal((await f.nominate(6)).status, 200);
  f.db.exec(`INSERT INTO projects(id,name,slug,organization_id,dropbox_root_path)
      VALUES(1,'Example','example',1,'/offline/a/example');
    INSERT INTO user_permissions(user_id,organization_id,permission,project_id)
      VALUES(6,1,'roadmap.strategy.edit',1);
    INSERT INTO user_permissions(user_id,organization_id,permission,expires_at) VALUES
      (6,1,'roadmap.manage',NULL),(6,NULL,'roadmap.strategy.edit',NULL),
      (6,2,'roadmap.strategy.edit',NULL),(6,1,'roadmap.strategy.edit','2001-01-01');
    INSERT INTO role_permissions(role,permission,scope_type,active) VALUES('admin','roadmap.strategy.edit','organization',1)`);
  await rejected(f, { user: 6, body: form(page, objective) }, [403, 404]);
  for (const permission of ['roadmap.strategy.edit', 'roadmap.view']) {
    f.db.prepare('INSERT INTO user_permission_denials(user_id,organization_id,permission) VALUES(5,1,?)').run(permission);
    await rejected(f, { body: form(page, objective) }, [403, 404]);
    f.db.exec('DELETE FROM user_permission_denials WHERE user_id=5');
  }
  f.db.exec("UPDATE users SET role='owner' WHERE id=5");
  await rejected(f, { body: form(page, objective) }, [403, 404]);
  assert.deepEqual(snapshot(f), before);
});

test('E1-B: recheck session, account, membership, permission and cycle inside the write transaction', async t => {
  for (const sql of [
    'DELETE FROM sessions WHERE user_id=5',
    'UPDATE users SET active=0 WHERE id=5',
    'DELETE FROM organization_users WHERE user_id=5',
    revoke,
    'UPDATE organizations SET active=0 WHERE id=1; UPDATE organizations SET active=1 WHERE id=1',
  ]) {
    let change;
    const f = fixture(t, { beforeBatch({ db }) {
      if (change) { db.exec(change); change = null; }
    } });
    const page = await open(f);
    const before = snapshot(f);
    change = sql;
    await rejected(f, { body: form(page, objective) }, [401, 403, 404, 409]);
    assert.equal(change, null);
    assert.deepEqual(snapshot(f), before);
  }
});

test('E1-B: create, version and edit without giving the editor any horizon or review command', async t => {
  const f = fixture(t);
  const objectiveId = await save(f, { resource: 'objectives', title: 'Original', problem: 'Problema', ownerId: 6 });
  const id = await save(f, { resource: 'initiatives', title: 'Nova iniciativa', objectiveId, ownerId: 5 });
  const page = await open(f);
  assert.equal(page.items[0].ownerId, 6);
  const edit = { resource: 'initiatives', id, version: 1, title: 'Revisada', hypothesis: 'Hipótese' };
  for (const field of [{ horizon: 'now' }, { nextReviewOn: '2026-01-01' }]) {
    for (const values of [edit, { resource: 'initiatives', objectiveId, title: 'Nova' }]) {
      await rejected(f, { body: form(page, { ...values, ...field }) }, [400, 422]);
    }
  }
  await save(f, edit);
  const after = snapshot(f);
  await rejected(f, { body: form(page, edit) }, [409]);
  await rejected(f, { body: form(await open(f), edit) }, [409]);
  // Even with a fresh version, an unchanged form must not bump versions or create an event.
  await rejected(f, { body: form(await open(f), { ...edit, version: 2 }) }, [409]);
  assert.deepEqual(snapshot(f), after);
  const [updated] = (await open(f, 5, 'resource=initiatives&id=' + id)).items;
  assert.equal(updated.title, edit.title);
  assert.equal(updated.version, 2);
  assert.equal(updated.horizon, null);
  assert.equal(updated.nextReviewOn, null);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM roadmap_horizon_events').get().n, 0);
});

test('E1-04: concurrent links, atomic primary switch, optional primary and unlink preserve the original Gantt task', async t => {
  const f = fixture(t);
  const tasks = () => f.db.prepare('SELECT * FROM roadmap_tasks').all();
  const before = tasks();
  const second = await save(f, { resource: 'initiatives', title: 'Segunda', objectiveId: 10 });
  const alternate = { ...primary, initiativeId: second };
  const page = await open(f);
  const attempts = await Promise.all([primary, alternate].map(values => f.edit({ body: form(page, values) })));
  assert.deepEqual(attempts.map(r => r.status).sort(), [200, 409]);
  const winner = attempts[0].status === 200 ? primary : alternate;
  const other = winner === primary ? alternate : primary;
  const links = () => f.db.prepare('SELECT initiative_id,is_primary FROM roadmap_initiative_tasks WHERE task_id=10').all()
    .map(x => [x.initiative_id, x.is_primary]).sort((a, b) => a[0] - b[0]);
  assert.deepEqual(links(), [[winner.initiativeId, 1]]);
  await save(f, { ...other, isPrimary: false });
  await save(f, other);
  assert.deepEqual(links(), [10, second].map(id => [id, Number(id === other.initiativeId)]));
  await save(f, { ...other, isPrimary: false });
  assert.deepEqual(links(), [[10, 0], [second, 0]]);
  await save(f, { resource: 'tasks', action: 'unlink', initiativeId: 10, taskId: 10 });
  assert.deepEqual(links(), [[second, 0]]);
  f.db.exec("UPDATE roadmap_tasks SET archived_at='2026-01-02' WHERE id=10");
  await rejected(f, { body: form(await open(f), primary) });
  f.db.exec('UPDATE roadmap_tasks SET archived_at=NULL WHERE id=10');
  assert.deepEqual(tasks(), before);
});

test('E1-05: evidence corrections are new rows, authored by the session and redacted in responses and events', async t => {
  const f = fixture(t);
  const id = await save(f, evidence);
  const correction = await save(f, { ...evidence, correctsId: id, summary: 'Correção' }, 1);
  const rows = f.db.prepare('SELECT id,author_id,corrects_id,summary FROM roadmap_evidence WHERE id>=? ORDER BY id').all(id);
  assert.deepEqual(rows.map(r => [r.id, r.author_id, r.corrects_id, r.summary]),
    [[id, 5, null, evidence.summary], [correction, 1, id, 'Correção']]);
  const page = await open(f, 5, 'resource=evidence&initiativeId=10');
  assert.equal(page.items[0].correctsId, id);
  await rejected(f, { body: form(page, { ...evidence, authorId: 1 }) }, [400, 422]);
  await rejected(f, { body: form(page, { ...evidence, observedOn: '2026-02-30' }) }, [400, 422]);
  const audit = f.db.prepare('SELECT * FROM roadmap_events').all();
  assert.equal(audit.length, 2);
  assert.doesNotMatch(JSON.stringify(audit), /ref-privada|síntese privada|Correção/);
});

test('E1-B: audit failure rolls back primary reassignment and other edits', async t => {
  const f = fixture(t);
  await save(f, primary);
  const second = await save(f, { resource: 'initiatives', title: 'Outra', objectiveId: 10 });
  f.db.exec("CREATE TRIGGER fail_audit BEFORE INSERT ON roadmap_events BEGIN SELECT RAISE(ABORT,'test rollback'); END");
  const page = await open(f);
  const before = snapshot(f);
  for (const command of [objective, { ...primary, initiativeId: second }, evidence]) {
    await rejected(f, { body: form(page, command) }, [500, 503]);
    assert.deepEqual(snapshot(f), before);
  }
  f.db.exec(`DROP TRIGGER fail_audit;
    CREATE TRIGGER ignore_audit BEFORE INSERT ON roadmap_events BEGIN SELECT RAISE(IGNORE); END`);
  await rejected(f, { body: form(page, { ...primary, initiativeId: second }) }, [409, 500, 503]);
  assert.deepEqual(snapshot(f), before);
});
