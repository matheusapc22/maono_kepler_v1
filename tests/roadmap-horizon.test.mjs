import assert from 'node:assert/strict';
import test from 'node:test';
import { onRequest as gantt } from '../functions/api/organizations/[id]/roadmaps/[roadmapId].js';
import { onRequest as horizon } from '../functions/api/organizations/[id]/roadmaps/[roadmapId]/horizon.js';
import { roadmapStrategyEditFixture } from './helpers/roadmap-strategy-edit-fixture.mjs';

const review = '2090-03-10';
const reason = 'Priorizar a revisão do levantamento na próxima entrega';
const history = 'resource=history&initiativeId=10';
const pause = 'UPDATE organizations SET active=0 WHERE id=1';
const resume = 'UPDATE organizations SET active=1 WHERE id=1';
const revokeView = "INSERT INTO user_permission_denials(user_id,organization_id,permission) VALUES(5,1,'roadmap.view')";

function fixture(t, hooks) {
  const f = roadmapStrategyEditFixture(t, hooks);
  f.env.ROADMAP_HORIZON_V1 = 'true';
  return f;
}

async function call(f, { user = 1, org = 1, plan = 10, query, body, key = crypto.randomUUID(), headers } = {}) {
  const path = 'https://local.invalid/api/organizations/' + org + '/roadmaps/' + plan + '/horizon';
  const request = new Request(query ? path + '?' + query : path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      ...(user ? f.headers(user) : {}), Origin: 'https://local.invalid',
      'Content-Type': 'application/json', 'X-Maono-Strategy': '1', 'Idempotency-Key': key, ...headers,
    },
    body: JSON.stringify(body),
  });
  const response = await horizon({ request, params: { id: String(org), roadmapId: String(plan) }, env: f.env });
  assert.equal(response.headers.get('Cache-Control'), 'private, no-store');
  const data = await response.json();
  assert.doesNotMatch(JSON.stringify(data), /private-source|private-summary|sourceRef|payloadHash|commandKey/);
  return { status: response.status, data };
}

async function ok(f, options) {
  const { status, data } = await call(f, options);
  assert.equal(status, 200, JSON.stringify(data));
  assert.equal(data.ok, true);
  return data;
}

function page(f, user = 1, query = 'resource=initiatives&limit=50') {
  return ok(f, { user, query });
}

function form(snapshot, values) {
  const { operationalEpoch, governanceVersion, items: [item] } = snapshot;
  return { initiativeId: item.id, initiativeVersion: item.version, governanceVersion, operationalEpoch,
    horizon: 'next', reason, nextReviewOn: review, ...values };
}

// Compare both sides of the transaction, including the absence of partial
// events. Governance itself can legitimately change during these requests.
const snapshot = f => ['roadmap_initiatives', 'roadmap_horizon_events', 'roadmap_events']
  .map(name => f.db.prepare('SELECT * FROM ' + name + ' ORDER BY id').all());
const events = f => f.db.prepare('SELECT * FROM roadmap_horizon_events ORDER BY id').all();

async function reject(f, options, statuses) {
  const before = snapshot(f);
  const { status, data } = await call(f, options);
  assert.ok(statuses.includes(status), status + ' ' + JSON.stringify(data));
  assert.equal(data.ok, false);
  for (const field of ['items', 'total', 'eventId', 'decisionMode']) assert.equal(data[field], undefined);
  assert.deepEqual(snapshot(f), before);
}

async function bundle(f, user) {
  const request = new Request('https://local.invalid/api/organizations/1/roadmaps/10', { headers: f.headers(user) });
  const response = await gantt({ request, params: { id: '1', roadmapId: '10' }, env: f.env });
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.deepEqual(data.tasks.map(task => task.id), [10]);
  return data.horizonDecision === true;
}

test('E1-C: the Gantt stays available when decision support is off and only advertises it to a decision maker', async t => {
  const f = fixture(t);
  assert.equal((await f.nominate(6)).status, 200);
  const body = form(await page(f));
  assert.equal(await bundle(f, 5), false);
  assert.equal(await bundle(f, 6), true);
  assert.equal(await bundle(f, 1), true);
  for (const flag of ['ROADMAP_HORIZON_V1', 'ROADMAP_GOVERNANCE_V1', 'ROADMAP_STRATEGY_V1']) {
    delete f.env[flag];
    assert.equal(await bundle(f, 1), false);
    await reject(f, {}, [503]);
    await reject(f, { body }, [503]);
    f.env[flag] = 'true';
  }
  f.db.exec('DROP INDEX idx_strategy_one_primary');
  assert.equal(await bundle(f, 1), false);
  await reject(f, { body }, [503]);
});

test('E1-C: named manager and Super Admin share authority without changing the appointment, task or phase', async t => {
  const f = fixture(t);
  assert.equal((await f.nominate(6)).status, 200);
  delete f.env.ROADMAP_STRATEGY_EDIT_V1;
  f.db.exec('INSERT INTO roadmap_initiative_tasks(organization_id,roadmap_id,initiative_id,task_id,is_primary) VALUES(1,10,10,10,1)');
  const dependencies = () => ['roadmap_tasks', 'roadmap_phases', 'roadmap_initiative_tasks', 'roadmap_governance',
    'roadmap_governance_events', 'roadmap_evidence'].map(table => f.db.prepare('SELECT * FROM ' + table).all());
  const before = dependencies();
  const manager = await page(f, 6);
  assert.equal(manager.decisionMode, 'manager');
  assert.deepEqual(manager.items.map(row => row.id), [10]);
  assert.equal(manager.items[0].horizon, null);
  const first = await ok(f, { user: 6, body: form(manager) });
  assert.equal(first.initiativeVersion, 2);
  assert.equal(first.replayed, false);
  const admin = await page(f);
  assert.equal(admin.decisionMode, 'intervention');
  assert.equal(admin.items[0].horizon, 'next');
  assert.equal(admin.items[0].nextReviewOn, review);
  const proofs = await page(f, 1, 'resource=evidence&initiativeId=10');
  assert.deepEqual(proofs.items.map(row => row.id), [10]);
  const second = await ok(f, { body: form(admin, { horizon: 'now', evidenceId: 10 }) });
  assert.equal(second.initiativeVersion, 3);
  await ok(f, { user: 6, body: form(await page(f, 6), { horizon: 'later', evidenceId: null }) });
  assert.deepEqual(dependencies(), before);
  const rows = events(f);
  assert.deepEqual(rows.map(row => [row.actor_id, row.decision_mode, row.before_horizon, row.after_horizon,
    row.initiative_version, row.evidence_id]), [
    [6, 'manager', null, 'next', 2, null], [1, 'intervention', 'next', 'now', 3, 10], [6, 'manager', 'now', 'later', 4, null],
  ]);
  for (const row of rows) {
    assert.equal(row.governance_version, manager.governanceVersion);
    assert.equal(row.operational_epoch, manager.operationalEpoch);
    assert.equal(row.reason, reason);
    assert.equal(row.next_review_on, review);
  }
  const log = await page(f, 6, history);
  assert.deepEqual(log.items.map(x => [x.id, x.actorId, x.decisionMode, x.afterHorizon]),
    [[rows[2].id, 6, 'manager', 'later'], [second.eventId, 1, 'intervention', 'now'], [first.eventId, 6, 'manager', 'next']]);
  assert.equal(log.total, 3);
  assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(), []);
});

test('E1-C: editing and panel grants cannot decide, and a nomination does not cross organizations', async t => {
  const f = fixture(t);
  const fallback = await page(f);
  assert.equal(fallback.decisionMode, 'fallback');
  for (const user of [5, 6]) {
    await reject(f, { user }, [404]);
    await reject(f, { user, body: form(fallback) }, [404]);
  }
  assert.equal((await f.nominate()).status, 200);
  const manager = await page(f, 5);
  f.db.exec(`INSERT INTO organization_users(organization_id,user_id,access_level) VALUES(2,5,'owner');
    INSERT INTO user_permissions(user_id,organization_id,permission) VALUES(5,2,'roadmap.strategy.edit');
    UPDATE sessions SET active_organization_id=2 WHERE user_id=5`);
  const beta = await ok(f, { org: 2, plan: 20 });
  assert.equal(beta.decisionMode, 'fallback');
  await reject(f, { user: 5, org: 2, plan: 20 }, [404]);
  await reject(f, { user: 5, org: 2, plan: 20, body: form(beta) }, [404]);
  await reject(f, { user: 5, body: form(manager) }, [404]);
  f.db.exec('UPDATE sessions SET active_organization_id=1 WHERE user_id=5');
  f.db.exec(revokeView);
  await reject(f, { user: 5, query: history }, [404]);
  await reject(f, { user: 5, body: form(manager) }, [404]);
});

test('E1-C: scope checks include the evidence parent, direct links, history and the plan', async t => {
  const f = fixture(t);
  f.db.exec(`INSERT INTO roadmap_initiatives(id,organization_id,roadmap_id,objective_id,title) VALUES(12,1,10,10,'Outra iniciativa');
    INSERT INTO roadmap_evidence(id,organization_id,roadmap_id,initiative_id,source_ref,observed_on,summary,author_id)
      VALUES(12,1,10,12,'private-source','2026-01-01','private-summary',1)`);
  const body = form(await page(f, 1, 'resource=initiatives&id=10'));
  for (const id of [11, 20]) {
    await reject(f, { query: 'resource=initiatives&id=' + id }, [404]);
    for (const resource of ['history', 'evidence']) await reject(f, { query: 'resource=' + resource + '&initiativeId=' + id }, [404]);
    await reject(f, { body: { ...body, initiativeId: id } }, [404, 409]);
  }
  for (const evidenceId of [11, 12, 20]) await reject(f, { body: { ...body, evidenceId } }, [404, 409, 422]);
  await reject(f, { org: 2, plan: 10, body }, [404]);
  await reject(f, { plan: 11, body }, [404, 409]);
  f.db.exec("UPDATE roadmap_initiatives SET status='archived' WHERE id=10");
  await reject(f, { body }, [404, 409]);
});

test('E1-C: authenticated, same-origin command requires a real date, a reason and exact versioned input', async t => {
  const f = fixture(t);
  const body = form(await page(f));
  await reject(f, { user: 0, body }, [401]);
  await reject(f, { body, headers: { Origin: 'https://elsewhere.invalid' } }, [403]);
  await reject(f, { body, headers: { 'X-Maono-Strategy': '' } }, [403]);
  await reject(f, { key: '', body }, [400]);
  for (const changes of [
    { reason: undefined }, { reason: ' \n ' }, { reason: 'x'.repeat(2001) }, { nextReviewOn: undefined },
    { nextReviewOn: '2090-02-29' }, { nextReviewOn: '2090-04-31' }, { nextReviewOn: '2090-2-01' },
    { horizon: 'urgent' }, { evidenceId: -1 }, { actorId: 5 }, { decisionMode: 'manager' },
    { initiativeVersion: undefined }, { governanceVersion: undefined }, { operationalEpoch: undefined },
  ]) await reject(f, { body: { ...body, ...changes } }, [400]);
  await ok(f, { body });
  await reject(f, { body: form(await page(f), { reason: 'Novo motivo para o mesmo horizonte' }) }, [409]);
});

test('E1-C: pause rejects both decision makers and a complete cycle invalidates every previous snapshot', async t => {
  const f = fixture(t);
  assert.equal((await f.nominate()).status, 200);
  const users = [1, 5];
  const opened = await Promise.all(users.map(user => page(f, user)));
  const before = snapshot(f);
  f.db.exec(pause);
  for (const [i, user] of users.entries()) {
    const paused = await page(f, user);
    assert.equal(paused.organizationActive, false);
    assert.equal(paused.operationalEpoch, opened[i].operationalEpoch + 1);
    await reject(f, { user, body: form(opened[i]) }, [409]);
    await reject(f, { user, body: form(paused) }, [409]);
  }
  f.db.exec(resume);
  for (const [i, user] of users.entries()) {
    const current = await page(f, user);
    assert.equal(current.organizationActive, true);
    assert.equal(current.operationalEpoch, opened[i].operationalEpoch + 2);
    assert.deepEqual(current.items, opened[i].items);
    await reject(f, { user, body: form(opened[i]) }, [409]);
    await reject(f, { user, body: form(current, { operationalEpoch: opened[i].operationalEpoch }) }, [409]);
  }
  assert.equal(f.state().manager_user_id, 5);
  assert.deepEqual(snapshot(f), before);
  await ok(f, { user: 5, body: form(await page(f, 5)) });
  assert.equal(events(f).length, 1);
});

test('E1-C: replacing or revoking a manager removes decision rights and changes the Super Admin mode', async t => {
  const f = fixture(t);
  assert.equal((await f.nominate()).status, 200);
  const previous = form(await page(f, 5));
  assert.equal((await f.nominate(6, 1, crypto.randomUUID(), 1, 'replace')).status, 200);
  await reject(f, { user: 5, query: history }, [404]);
  await reject(f, { user: 5, body: previous }, [404]);
  await reject(f, { user: 1, body: previous }, [409]);
  const fresh = form(await page(f, 6));
  const revoke = await f.call('/organizations/1/roadmap-governance',
    { action: 'revoke', version: 2, reason: 'Encerrar a nomeação temporária' }, { 'Idempotency-Key': crypto.randomUUID() });
  assert.equal(revoke.status, 200);
  await reject(f, { user: 6, body: fresh }, [404]);
  await ok(f, { body: form(await page(f)) });
  assert.equal(events(f)[0].decision_mode, 'fallback');
});

for (const [label, loss, restore] of [
  ['account', 'UPDATE users SET active=0 WHERE id=5', 'UPDATE users SET active=1 WHERE id=5'],
  ['role', "UPDATE users SET role='owner' WHERE id=5", "UPDATE users SET role='admin' WHERE id=5"],
  ['membership', 'DELETE FROM organization_users WHERE user_id=5',
    "INSERT INTO organization_users(user_id,organization_id,access_level) VALUES(5,1,'viewer')"],
]) {
  test('E1-C: losing and recovering the ' + label + ' cannot resurrect the old nomination', async t => {
    const f = fixture(t);
    assert.equal((await f.nominate()).status, 200);
    const old = form(await page(f, 5));
    f.db.exec(loss);
    assert.equal(f.state().manager_user_id, null);
    await reject(f, { user: 5, body: old }, [401, 404]);
    f.db.exec(restore);
    await reject(f, { user: 5 }, [404]);
    await reject(f, { user: 5, body: old }, [404]);
    await ok(f, { body: form(await page(f)) });
    assert.equal((await f.nominate(5, f.state().version)).status, 200);
    await ok(f, { user: 5, body: form(await page(f, 5), { horizon: 'now' }) });
    assert.deepEqual(events(f).map(row => row.decision_mode), ['fallback', 'manager']);
  });
}

test('E1-C: final transaction rechecks the session, authority and operational cycle after preflight', async t => {
  for (const sql of [
    'DELETE FROM sessions WHERE user_id=5', 'UPDATE users SET active=0 WHERE id=5',
    "UPDATE users SET role='owner' WHERE id=5", 'DELETE FROM organization_users WHERE user_id=5',
    revokeView, pause, pause + '; ' + resume,
  ]) {
    let change;
    const f = fixture(t, { beforeBatch({ db, statements }) {
      if (change && statements.some(s => /UPDATE\s+roadmap_initiatives/i.test(s.sql))) {
        db.exec(change);
        change = null;
      }
    } });
    assert.equal((await f.nominate()).status, 200);
    const body = form(await page(f, 5));
    change = sql;
    await reject(f, { user: 5, body }, [401, 403, 404, 409]);
    assert.equal(change, null);
  }
});

test('E1-C: repeated requests return the same receipt, changed content conflicts and revoked users cannot replay', async t => {
  const f = fixture(t);
  assert.equal((await f.nominate()).status, 200);
  const command = { user: 5, body: form(await page(f, 5)), key: crypto.randomUUID() };
  const responses = await Promise.all([ok(f, command), ok(f, command)]);
  assert.deepEqual(responses.map(r => r.replayed).sort(), [false, true]);
  const [event] = events(f);
  assert.ok(responses.every(r => r.eventId === event.id && r.initiativeVersion === 2));
  await reject(f, { ...command, body: { ...command.body, reason: 'Outro motivo para a iniciativa' } }, [409]);
  await ok(f, { body: form(await page(f), { horizon: 'later' }) });
  const before = snapshot(f);
  const replay = await ok(f, command);
  assert.equal(replay.replayed, true);
  assert.equal(replay.eventId, event.id);
  assert.deepEqual(snapshot(f), before);
  assert.equal((await f.nominate(6, f.state().version, crypto.randomUUID(), 1, 'replace')).status, 200);
  await reject(f, command, [404]);
  assert.equal(events(f).length, 2);
});

test('E1-C: concurrent manager and Super Admin decisions on one version commit only one change and one event', async t => {
  const f = fixture(t);
  assert.equal((await f.nominate()).status, 200);
  const body = form(await page(f));
  const responses = await Promise.all([call(f, { user: 5, body }), call(f, { body: { ...body, horizon: 'now' } })]);
  assert.deepEqual(responses.map(r => r.status).sort(), [200, 409]);
  const [initiatives, log] = snapshot(f);
  assert.equal(log.length, 1);
  assert.equal(log[0].actor_id, responses[0].status === 200 ? 5 : 1);
  assert.equal(initiatives[0].version, 2);
  assert.equal(initiatives[0].horizon, log[0].after_horizon);
  assert.equal(initiatives[0].version, log[0].initiative_version);
});

test('E1-C: a skipped update cannot create history and missing history always rolls back the decision', async t => {
  const f = fixture(t);
  const cmd = { body: form(await page(f)), key: crypto.randomUUID() };
  for (const [target, action] of [
    ['UPDATE ON roadmap_initiatives', 'IGNORE'],
    ['INSERT ON roadmap_horizon_events', 'IGNORE'],
    ['INSERT ON roadmap_horizon_events', "ABORT,'synthetic history failure'"],
  ]) {
    f.db.exec('CREATE TRIGGER skip_write BEFORE ' + target + ' BEGIN SELECT RAISE(' + action + '); END');
    await reject(f, cmd, [409, 500, 503]);
    f.db.exec('DROP TRIGGER skip_write');
  }
  await ok(f, cmd);
  assert.equal(events(f).length, 1);
  assert.equal(f.db.prepare('PRAGMA quick_check').get().quick_check, 'ok');
});

test('E1-C: an E1-B edit and a horizon change invalidate each other through the initiative version', async t => {
  const f = fixture(t);
  const original = await page(f);
  const draft = { resource: 'initiatives', id: 10, title: 'Iniciativa atualizada',
    operationalEpoch: original.operationalEpoch, strategyVersion: (await f.edit()).body.strategyVersion, version: 1 };
  assert.equal((await f.edit({ body: draft })).status, 200);
  await reject(f, { body: form(original) }, [409]);
  const prior = await page(f);
  const edit = { ...draft, title: 'Mais uma atualização', version: prior.items[0].version,
    strategyVersion: (await f.edit()).body.strategyVersion };
  await ok(f, { body: form(prior) });
  const before = snapshot(f);
  assert.equal((await f.edit({ body: edit })).status, 409);
  assert.deepEqual(snapshot(f), before);
  const [item] = (await page(f)).items;
  assert.equal(item.title, draft.title);
  assert.equal(item.horizon, 'next');
  assert.equal(item.version, 3);
});

test('E1-C: history pagination checks the original actor, authority, scope and operational cycle', async t => {
  const f = fixture(t);
  assert.equal((await f.nominate()).status, 200);
  for (const value of ['later', 'now']) await ok(f, { body: form(await page(f), { horizon: value }) });
  const first = await page(f, 1, history + '&limit=1');
  assert.equal(first.total, 2);
  assert.equal(first.items.length, 1);
  assert.equal(first.items[0].afterHorizon, 'now');
  assert.ok(first.nextCursor);
  const query = history + '&cursor=' + first.nextCursor;
  const next = await page(f, 1, query);
  assert.equal(next.total, 2);
  assert.equal(next.items.length, 1);
  assert.equal(next.items[0].afterHorizon, 'later');
  assert.equal(next.nextCursor, null);
  await reject(f, { user: 5, query }, [400]);
  await reject(f, { plan: 11, query }, [404]);
  f.db.exec(pause);
  await reject(f, { query }, [400]);
  const paused = await page(f, 5, history);
  assert.equal(paused.total, 2);
  assert.equal(paused.readOnly, true);
});

test('E1-C: a correction during review requires a current evidence reference and preserves prior history', async t => {
  const f = fixture(t);
  const initial = form(await page(f), { evidenceId: 10 });
  await ok(f, { body: initial });
  const opened = form(await page(f), { horizon: 'later', evidenceId: 10 });
  f.db.exec(`INSERT INTO roadmap_evidence(id,organization_id,roadmap_id,initiative_id,source_ref,observed_on,summary,author_id,corrects_id)
    VALUES(111,1,10,10,'private-source','2026-01-02','private-summary',1,10)`);
  await reject(f, { body: opened }, [409]);
  await ok(f, { body: { ...opened, evidenceId: 111 } });
  const { items } = await page(f, 1, history);
  assert.deepEqual(items.map(row => row.evidenceId), [111, 10]);
});
