import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { roadmapGovernanceFixture } from './helpers/roadmap-governance-fixture.mjs';
import { getRoadmapGovernance, mutateRoadmapGovernance, resolveStrategyCapabilities, horizonMutationGuard } from '../functions/_lib/roadmap-governance.js';
import { deletionPreview, startDeletion, stepDeletion } from '../functions/_lib/organization-permanent-deletion.js';

const path = '/organizations/1/roadmap-governance';
const reason = 'Decisão de governança sintética';
const payload = (action = 'appoint', userId = 5, version = 0) => ({ action, ...(action === 'revoke' ? {} : { userId }), version, reason });
const count = f => f.events().length;

test('invalid switches never enable G1, including internal decisions and replay of a confirmed request', async t => {
  const f = roadmapGovernanceFixture(t), key = crypto.randomUUID();
  assert.equal((await f.nominate(5, 0, key)).status, 200);
  const before = f.events();
  for (const value of [undefined, 'false', '1', 'TRUE', ' true ', true]) {
    f.env.ROADMAP_GOVERNANCE_V1 = value;
    const expected = { status: 503, code: 'ROADMAP_GOVERNANCE_DISABLED' };
    await assert.rejects(resolveStrategyCapabilities(f.env, 1, f.actor), expected);
    assert.throws(() => horizonMutationGuard(f.env, { organizationId: 1, actorId: 1, version: 1, operationalEpoch: 0 }), expected);
    const replay = await f.nominate(5, 0, key);
    assert.equal(replay.status, 503);
    assert.equal(replay.data.error.code, expected.code);
    assert.equal(replay.data.operation, undefined);
  }
  assert.deepEqual(f.events(), before);
});

test('a failed optional G1 probe cannot interrupt the organization list', async t => {
  let failed = false;
  const f = roadmapGovernanceFixture(t, { beforeSql({ args }) {
    if (args.includes('roadmap_governance_events')) {
      failed = true;
      throw new Error('synthetic probe failure');
    }
  } });
  const r = await f.call('/organizations');
  assert.equal(failed, true);
  assert.equal(r.status, 200);
  assert.equal(r.data.capabilities.roadmapGovernance, false);
  assert.ok(r.data.organizations.some(org => org.id === 1));
});

test('permission revoked after the read transaction prevents release of candidates and history', async t => {
  let revoke = false;
  const f = roadmapGovernanceFixture(t, { afterBatch({ db }) {
    if (!revoke) return;
    revoke = false;
    db.exec("UPDATE users SET role='admin' WHERE id=1");
  } });
  assert.equal((await f.nominate()).status, 200);
  revoke = true;
  const r = await f.call(path);
  assert.equal(r.status, 403);
  assert.equal(r.data.history, undefined);
  assert.equal(r.data.candidates, undefined);
  assert.equal(r.data.governance, undefined);
});

test('a conflict after the command commits never resends it or duplicates its receipt', async t => {
  let changes = 2;
  const f = roadmapGovernanceFixture(t, { afterBatch({ db, statements }) {
    if (changes && statements.some(s => s.sql.includes('FROM roadmap_governance_events WHERE organization_id='))) {
      db.exec('UPDATE organizations SET active=1-active WHERE id=1');
      changes--;
    }
  } });
  const key = crypto.randomUUID();
  const first = await f.nominate(5, 0, key);
  assert.equal(first.status, 409);
  assert.equal(first.data.error.code, 'ROADMAP_GOVERNANCE_SNAPSHOT_CHANGED');
  const committed = f.events();
  assert.deepEqual(committed.map(r => r.action), ['appoint', 'pause', 'resume']);
  const retry = await f.nominate(5, 0, key);
  assert.equal(retry.status, 200);
  assert.equal(retry.data.operation.replayed, true);
  assert.equal(retry.data.operation.eventId, committed[0].id);
  assert.equal(retry.data.governance.operationalEpoch, 2);
  assert.deepEqual(f.events(), committed);
});

// Interleave a real competing command outside the adapter's serialized SQL queue.
function beforeFirstRead(f, prefix, interleave) {
  let intercepted = false;
  return { ...f.env, DB: { ...f.env.DB, prepare(sql) {
    const statement = f.env.DB.prepare(sql);
    if (!sql.startsWith(prefix)) return statement;
    return { ...statement, bind(...values) { statement.bind(...values); return this; }, async first() {
      if (!intercepted) { intercepted = true; await interleave(); }
      return statement.first();
    } };
  } } };
}

test('upgrade and canonical bootstrap agree; existing and new organizations start without nominations', () => {
  const migration = readFileSync(new URL('../migrations/0046_roadmap_governance.sql', import.meta.url), 'utf8');
  const schema = readFileSync(new URL('../schema.sql', import.meta.url), 'utf8');
  const parts = schema.split(migration);
  assert.equal(parts.length, 2, 'bootstrap must contain the exact migration 0046 once');
  const d = new DatabaseSync(':memory:');
  try {
    d.exec(parts[0]);
    d.exec("INSERT INTO organizations(id,name,slug,dropbox_root_path) VALUES(1,'Antes','antes','/projects/antes')");
    d.exec(migration);
    d.exec("INSERT INTO organizations(id,name,slug,dropbox_root_path,active) VALUES(2,'Depois','depois','/projects/depois',0)");
    assert.deepEqual(d.prepare('SELECT organization_id,manager_user_id,version,operational_epoch FROM roadmap_governance ORDER BY organization_id').all().map(x => ({ ...x })), [
      { organization_id: 1, manager_user_id: null, version: 0, operational_epoch: 0 },
      { organization_id: 2, manager_user_id: null, version: 0, operational_epoch: 0 },
    ]);
    assert.equal(d.prepare('SELECT COUNT(*) n FROM roadmap_governance_events').get().n, 0);
    assert.deepEqual(d.prepare('PRAGMA foreign_key_check').all(), []);
  } finally { d.close(); }
});

test('real HTTP snapshot scopes eligible Admins and separates owner, nomination, strategy and panel rights', async t => {
  const f = roadmapGovernanceFixture(t);
  const before = f.db.prepare('SELECT management_owner_id FROM organizations WHERE id=1').get();
  const r = await f.call(path);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.headers.get('cache-control'), 'private, no-store');
  assert.deepEqual(r.data.candidates.map(x => x.id), [5, 6]);
  assert.equal(r.data.governance.manager, null);
  assert.equal(r.data.governance.canDecideHorizon, true);
  assert.equal(r.data.governance.version, 0);
  const named = await f.nominate();
  assert.equal(named.status, 200, JSON.stringify(named.data));
  assert.equal(named.data.governance.manager.id, 5);
  assert.equal(named.data.operation.replayed, false);
  assert.deepEqual(f.db.prepare('SELECT management_owner_id FROM organizations WHERE id=1').get(), before);
  assert.equal(f.db.prepare('SELECT role FROM users WHERE id=5').get().role, 'admin');
  assert.equal(f.db.prepare("SELECT COUNT(*) n FROM user_permissions WHERE user_id=5").get().n, 0);
  for (const userId of [2, 5, 6, 7]) assert.equal((await f.call(path, undefined, {}, userId)).status, 403);
  assert.equal((await f.call(path, undefined, {}, 8)).status, 401);
});

test('appoint, replace and revoke preserve one current manager and immutable audit, including paused governance', async t => {
  const f = roadmapGovernanceFixture(t);
  assert.equal((await f.nominate()).status, 200);
  const replaced = await f.nominate(6, 1, crypto.randomUUID(), 1, 'replace');
  assert.equal(replaced.status, 200, JSON.stringify(replaced.data));
  assert.equal(replaced.data.governance.manager.id, 6);
  assert.equal((await resolveStrategyCapabilities(f.env, 1, { id: 5 })).canDecideHorizon, false);
  assert.equal((await resolveStrategyCapabilities(f.env, 1, { id: 6 })).canDecideHorizon, true);
  f.db.exec('UPDATE organizations SET active=0 WHERE id=1');
  const revoked = await f.call(path, payload('revoke', undefined, 2), { 'Idempotency-Key': crypto.randomUUID() });
  assert.equal(revoked.status, 200, JSON.stringify(revoked.data));
  assert.equal(revoked.data.governance.manager, null);
  assert.equal(revoked.data.governance.canManageNomination, true);
  assert.equal(revoked.data.governance.canDecideHorizon, false);
  assert.deepEqual(f.events().map(e => e.action), ['appoint', 'replace', 'pause', 'revoke']);
  assert.throws(() => f.db.exec("UPDATE roadmap_governance_events SET reason='edited'"), /HISTORY_IMMUTABLE/);
  assert.throws(() => f.db.exec('DELETE FROM roadmap_governance_events'), /HISTORY_IMMUTABLE/);
});

test('input, CSRF, candidate and non-SA attempts fail without a success event', async t => {
  const f = roadmapGovernanceFixture(t);
  for (const userId of [2, 7, 8, 999]) {
    const r = await f.nominate(userId);
    assert.equal(r.status, 422, JSON.stringify(r.data));
  }
  for (const body of [{ ...payload(), surprise: true }, { ...payload(), version: -1 }, { ...payload(), reason: 'x' }, payload('revoke')]) {
    const r = await f.call(path, body, { 'Idempotency-Key': crypto.randomUUID() });
    assert.ok([400, 409].includes(r.status), JSON.stringify(r.data));
  }
  assert.equal((await f.call(path, payload(), { 'Idempotency-Key': 'short' })).status, 400);
  assert.equal((await f.call(path, payload(), { Origin: 'https://outside.invalid', 'Idempotency-Key': crypto.randomUUID() })).status, 403);
  assert.equal((await f.call(path, payload(), { 'Idempotency-Key': crypto.randomUUID() }, 5)).status, 403);
  assert.equal(count(f), 0);
});

test('stale version and no-op commands cannot produce success events', async t => {
  const f = roadmapGovernanceFixture(t);
  await f.nominate();
  for (const body of [payload('replace', 6, 0), payload('replace', 5, 1), payload('appoint', 6, 1)]) {
    assert.equal((await f.call(path, body, { 'Idempotency-Key': crypto.randomUUID() })).status, 409);
  }
  assert.equal(count(f), 1);
  assert.equal(f.state().manager_user_id, 5);
});

test('concurrent competing commands have one winner; identical concurrent replay has one receipt', async t => {
  const f = roadmapGovernanceFixture(t);
  const key = crypto.randomUUID();
  const same = await Promise.all([f.nominate(5, 0, key), f.nominate(5, 0, key)]);
  assert.deepEqual(same.map(r => r.status), [200, 200]);
  assert.equal(same[0].data.operation.eventId, same[1].data.operation.eventId);
  assert.equal(count(f), 1);
  const race = await Promise.all([
    f.call(path, payload('revoke', undefined, 1), { 'Idempotency-Key': crypto.randomUUID() }),
    f.nominate(6, 1, crypto.randomUUID(), 1, 'replace'),
  ]);
  assert.deepEqual(race.map(r => r.status).sort(), [200, 409]);
  assert.equal(count(f), 2);
});

for (const phase of ['state', 'candidate']) test(`a matching winner before the ${phase} read replays its receipt before rejecting changed preconditions`, async t => {
  const f = roadmapGovernanceFixture(t), key = crypto.randomUUID();
  let winner;
  const env = beforeFirstRead(f, phase === 'state' ? 'SELECT g.*' : 'SELECT m.id FROM organization_users', async () => {
    winner = await mutateRoadmapGovernance(f.env, 1, f.actor, key, payload());
    if (phase === 'candidate') f.db.exec('UPDATE users SET active=0 WHERE id=5');
  });
  const replay = await mutateRoadmapGovernance(env, 1, f.actor, key, payload());
  assert.equal(replay.operation.eventId, winner.operation.eventId);
  assert.equal(replay.operation.replayed, true);
  assert.equal(replay.governance.manager?.id ?? null, phase === 'candidate' ? null : 5);
  assert.deepEqual(f.events().map(event => event.action), phase === 'candidate' ? ['appoint', 'invalidate'] : ['appoint']);
});

for (const change of ['payload', 'authority']) test(`a winner between receipt lookup and state read still rejects a different ${change}`, async t => {
  const f = roadmapGovernanceFixture(t), key = crypto.randomUUID();
  const env = beforeFirstRead(f, 'SELECT g.*', async () => {
    await mutateRoadmapGovernance(f.env, 1, f.actor, key, payload());
    if (change === 'authority') f.db.exec("UPDATE users SET role='admin' WHERE id=1");
  });
  await assert.rejects(mutateRoadmapGovernance(env, 1, f.actor, key, payload('appoint', change === 'payload' ? 6 : 5)), {
    code: change === 'payload' ? 'ROADMAP_GOVERNANCE_IDEMPOTENCY_CONFLICT' : 'ROADMAP_GOVERNANCE_FORBIDDEN',
  });
  assert.equal(count(f), 1);
  assert.equal(f.state().manager_user_id, 5);
});

test('replay reuses the immutable event after later revocation, while current authorization and hash are required', async t => {
  const f = roadmapGovernanceFixture(t); const key = crypto.randomUUID();
  const first = await f.nominate(5, 0, key);
  await f.call(path, payload('revoke', undefined, 1), { 'Idempotency-Key': crypto.randomUUID() });
  const replay = await f.nominate(5, 0, key);
  assert.equal(replay.status, 200); assert.equal(replay.data.operation.eventId, first.data.operation.eventId);
  assert.equal(replay.data.operation.replayed, true); assert.equal(replay.data.governance.manager, null);
  assert.equal(count(f), 2);
  assert.equal((await f.nominate(6, 0, key)).status, 409);
  f.db.exec("UPDATE users SET role='admin' WHERE id=1");
  assert.equal((await f.nominate(5, 0, key)).status, 403);
  await assert.rejects(mutateRoadmapGovernance(f.env, 1, f.actor, key, payload()), { code: 'ROADMAP_GOVERNANCE_FORBIDDEN' });
});

for (const cause of ['actor', 'candidate']) test(`final CAS revalidates ${cause} changed after preflight without false success`, async t => {
  let fired = false;
  const f = roadmapGovernanceFixture(t, { beforeBatch({ db, statements }) {
    if (!fired && statements.some(s => s.sql.startsWith('UPDATE roadmap_governance SET manager_user_id='))) {
      fired = true; db.exec(`UPDATE users SET active=0 WHERE id=${cause === 'actor' ? 1 : 5}`);
    }
  } });
  const r = await f.nominate();
  assert.equal(r.status, cause === 'actor' ? 403 : 409, JSON.stringify(r.data));
  assert.equal(f.state().manager_user_id, null); assert.equal(count(f), 0);
});

test('mandatory journal failure rolls back nomination and source eligibility mutation even with audit flag off', async t => {
  const f = roadmapGovernanceFixture(t);
  f.db.exec("CREATE TRIGGER inject_g1_audit_failure AFTER INSERT ON roadmap_governance_events BEGIN SELECT RAISE(ABORT,'G1_AUDIT_FAILURE'); END");
  const failure = await f.nominate();
  assert.equal(failure.status, 500); assert.equal(f.state().version, 0); assert.equal(count(f), 0);
  assert.doesNotMatch(JSON.stringify(failure.data), /G1_AUDIT_FAILURE|INSERT|SELECT/);
  f.db.exec('DROP TRIGGER inject_g1_audit_failure'); await f.nominate();
  f.db.exec("CREATE TRIGGER inject_g1_audit_failure AFTER INSERT ON roadmap_governance_events BEGIN SELECT RAISE(ABORT,'G1_AUDIT_FAILURE'); END");
  assert.throws(() => f.db.exec('UPDATE users SET active=0 WHERE id=5'), /G1_AUDIT_FAILURE/);
  assert.equal(f.db.prepare('SELECT active FROM users WHERE id=5').get().active, 1);
  assert.equal(f.state().manager_user_id, 5); assert.equal(count(f), 1);
});

for (const cause of ['role', 'active', 'membership']) test(`loss and return of ${cause} without intervening read permanently invalidates nomination`, async t => {
  const f = roadmapGovernanceFixture(t); await f.nominate();
  const membership = f.state().membership_id;
  if (cause === 'role') f.db.exec("BEGIN; UPDATE users SET role='viewer' WHERE id=5; UPDATE users SET role='admin' WHERE id=5; COMMIT");
  if (cause === 'active') f.db.exec('BEGIN; UPDATE users SET active=0 WHERE id=5; UPDATE users SET active=1 WHERE id=5; COMMIT');
  if (cause === 'membership') f.db.exec(`BEGIN; DELETE FROM organization_users WHERE id=${membership}; INSERT INTO organization_users(id,organization_id,user_id,access_level) VALUES(${membership},1,5,'viewer'); COMMIT`);
  assert.equal(f.state().manager_user_id, null);
  assert.equal((await resolveStrategyCapabilities(f.env, 1, { id: 5 })).canDecideHorizon, false);
  assert.equal((await resolveStrategyCapabilities(f.env, 1, f.actor)).canDecideHorizon, true);
  const event = f.events().at(-1); assert.equal(event.action, 'invalidate'); assert.equal(event.actor_id, null); assert.equal(event.executor_kind, 'system');
  assert.equal((await f.nominate(5, 2)).status, 200);
  assert.equal((await resolveStrategyCapabilities(f.env, 1, { id: 5 })).canDecideHorizon, true);
});

test('innocent access-level UPSERT retains nomination, but membership REPLACE and identity changes invalidate', async t => {
  const f = roadmapGovernanceFixture(t); await f.nominate();
  const membership = f.state().membership_id;
  f.db.exec("INSERT INTO organization_users(organization_id,user_id,access_level) VALUES(1,5,'owner') ON CONFLICT(organization_id,user_id) DO UPDATE SET access_level='owner'");
  assert.equal(f.state().manager_user_id, 5); assert.equal(count(f), 1);
  f.db.exec(`PRAGMA recursive_triggers=OFF; INSERT OR REPLACE INTO organization_users(id,organization_id,user_id,access_level) VALUES(${membership},1,5,'viewer')`);
  assert.equal(f.state().manager_user_id, null); assert.equal(f.events().at(-1).cause, 'membership_replaced');
  await f.nominate(5, 2);
  f.db.exec(`UPDATE organization_users SET id=${membership + 100} WHERE id=${membership}`);
  assert.equal(f.state().manager_user_id, null); assert.equal(f.events().at(-1).cause, 'membership_changed');
});

test('user DELETE/REPLACE never revives nomination and history survives identity disappearance', async t => {
  const f = roadmapGovernanceFixture(t); await f.nominate();
  f.db.exec("PRAGMA recursive_triggers=OFF; INSERT OR REPLACE INTO users(id,name,email,role,active,password_hash) VALUES(5,'Replacement','admin-a@example.test','admin',1,'synthetic')");
  assert.equal(f.state().manager_user_id, null); assert.equal(count(f), 2);
  f.db.exec("INSERT INTO organization_users(organization_id,user_id,access_level) VALUES(1,5,'viewer')");
  await f.nominate(5, 2);
  f.db.exec('DELETE FROM users WHERE id=5');
  assert.equal(f.state().manager_user_id, null); assert.equal(count(f), 4);
  assert.equal(f.events()[0].after_manager_id, 5);
  assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(), []);
});

test('operational epoch detects pause/resume ABA, preserves nomination and guards future final writes for manager and SA', async t => {
  const f = roadmapGovernanceFixture(t); await f.nominate();
  f.db.exec('CREATE TABLE synthetic_strategy(id INTEGER PRIMARY KEY,value INTEGER); INSERT INTO synthetic_strategy VALUES(1,0)');
  const mutate = async (actorId, version, operationalEpoch) => {
    const guard = horizonMutationGuard(f.env, { organizationId: 1, actorId, version, operationalEpoch });
    return f.env.DB.prepare(`UPDATE synthetic_strategy SET value=value+1 WHERE id=1 AND (${guard.sql})`).bind(...guard.values).run();
  };
  assert.equal((await mutate(1, 1, 0)).meta.changes, 1);
  assert.equal((await mutate(5, 1, 0)).meta.changes, 1);
  assert.equal((await mutate(6, 1, 0)).meta.changes, 0);
  f.db.exec("UPDATE organizations SET active=active,storage_status='READY' WHERE id=1");
  assert.equal(f.state().operational_epoch, 0);
  f.db.exec('UPDATE organizations SET active=0 WHERE id=1');
  assert.equal(f.state().manager_user_id, 5); assert.equal(f.state().version, 1);
  assert.equal((await mutate(1, 1, 1)).meta.changes, 0);
  const paused = await resolveStrategyCapabilities(f.env, 1, f.actor);
  assert.equal(paused.strategyReadOnly, true); assert.equal(paused.canManageNomination, true); assert.equal(paused.canDecideHorizon, false);
  f.db.exec('UPDATE organizations SET active=1 WHERE id=1');
  assert.equal(f.state().operational_epoch, 2); assert.equal(f.state().manager_user_id, 5);
  assert.equal((await mutate(1, 1, 0)).meta.changes, 0); assert.equal((await mutate(5, 1, 0)).meta.changes, 0);
  assert.equal((await mutate(5, 1, 2)).meta.changes, 1);
  f.db.exec('UPDATE organizations SET active=0 WHERE id=1; UPDATE users SET active=0 WHERE id=5; UPDATE users SET active=1 WHERE id=5; UPDATE organizations SET active=1 WHERE id=1');
  assert.equal(f.state().manager_user_id, null);
  assert.equal((await mutate(5, 2, 4)).meta.changes, 0);
  assert.equal((await mutate(1, 2, 4)).meta.changes, 1);
});

test('history pagination and direct organization references stay scoped; missing readiness guard fails closed', async t => {
  const f = roadmapGovernanceFixture(t);
  for (let i = 0; i < 22; i++) f.db.exec(`UPDATE organizations SET active=${i % 2} WHERE id=1`);
  const first = await f.call(path); assert.equal(first.data.history.length, 20); assert.ok(first.data.next);
  const second = await f.call(`${path}?before=${first.data.next}`); assert.equal(second.data.history.length, 2);
  assert.equal(new Set([...first.data.history, ...second.data.history].map(e => e.id)).size, 22);
  assert.equal((await f.call('/organizations/2/roadmap-governance')).data.history.length, 0);
  await assert.rejects(resolveStrategyCapabilities(f.env, 2, { id: 5 }), { status: 404 });
  f.db.exec('DROP TRIGGER roadmap_governance_membership_replaced');
  assert.equal((await f.call(path)).status, 503);
});

test('authorized permanent deletion removes only current state and retains mandatory governance history', async t => {
  const f = roadmapGovernanceFixture(t);
  f.db.exec("INSERT INTO organizations(id,name,slug,dropbox_root_path,active,storage_status,updated_at) VALUES(3,'G1 Delete','g1-delete','/projects/g1-delete',0,'DISABLED','2020-01-01'); INSERT INTO organization_users(organization_id,user_id,access_level) VALUES(3,5,'viewer')");
  const appointed = await f.nominate(5, 0, crypto.randomUUID(), 3); assert.equal(appointed.status, 200, JSON.stringify(appointed.data));
  const preview = await deletionPreview(f.env, 3, f.actor); assert.equal(preview.eligible, true, JSON.stringify(preview));
  const started = await startDeletion(f.env, f.actor, 3, crypto.randomUUID(), { version: preview.version, confirmation: 'EXCLUIR PERMANENTEMENTE' });
  f.db.prepare("UPDATE organization_deletions SET not_before='2020-01-01' WHERE id=?").run(started.deletion.id);
  const missing = () => { throw Object.assign(new Error('Missing synthetic folder'), { code: 'DROPBOX_PATH_NOT_FOUND', status: 404 }); };
  const result = await stepDeletion(f.env, f.actor, started.deletion.id, {
    authorizeGlobal: async () => ({ user: f.actor }), authorizeOrganization: async () => {},
    deletionStorage: { metadata: missing, metadataLegacy: missing, metadataId: missing },
  });
  assert.equal(result.deletion.state, 'completed', JSON.stringify(result));
  assert.equal(f.db.prepare('SELECT id FROM organizations WHERE id=3').get(), undefined);
  assert.equal(f.state(3), undefined); assert.equal(f.events(3).length, 1);
  assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(), []);
  await assert.rejects(getRoadmapGovernance(f.env, 3, f.actor), { status: 404 });
});
