import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { resolveStrategyCapabilities } from '../functions/_lib/roadmap-governance.js';
import { roadmapGovernanceFixture } from './helpers/roadmap-governance-fixture.mjs';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
// The historical test schema includes 0011, unlike schema.sql. Apply the complete
// historical 0044 variant so the real inventory sees the original Gantt guards.
const schemaSql = [
  read('tests/fixtures/deletion-historical-safety/schema.sql'),
  read('scripts/migrations/candidates/0044_organization_permanent_deletion_historical.sql'),
  read('migrations/0045_operation_audit_frames.sql'),
].join('\n');
const governance = read('migrations/0046_roadmap_governance.sql');
const strategy = read('migrations/0047_roadmap_strategy.sql');

function beforeG1(t) {
  const f = roadmapGovernanceFixture(t, { schemaSql });
  f.db.exec("UPDATE organizations SET dropbox_root_path='/projects/' || slug");
  assert.equal(f.db.prepare('PRAGMA foreign_keys').get().foreign_keys, 1);
  assert.equal(f.db.prepare(`SELECT count(*) n FROM sqlite_master
    WHERE name IN ('roadmap_governance','roadmap_objectives')`).get().n, 0);
  return f;
}

function seedStrategy(db) {
  db.exec(`INSERT INTO organization_roadmaps(id,organization_id,name,start_date,end_date,created_by)
      VALUES(1,1,'Plano A','2026-01-01','2026-12-31',1);
    INSERT INTO roadmap_objectives(organization_id,roadmap_id,title) VALUES(1,1,'Objetivo A');`);
}

async function ok(response) {
  const { status, data } = await response;
  assert.equal(status, 200, JSON.stringify(data));
  return data;
}

async function transition(f, kind) {
  const { organization } = await ok(f.call('/organizations/1'));
  assert.equal(organization.active, kind === 'pause');
  const items = [{ id: 1, version: organization.version, reason: 'Validação local do ciclo da organização' }];
  const op = await ok(f.call('/operations', { kind, items }, { 'Idempotency-Key': crypto.randomUUID() }));
  const step = await ok(f.call(`/operations/${op.id}/step`, {}));
  assert.equal(step.items[0].state, 'succeeded', JSON.stringify(step));
  const updated = await ok(f.call('/organizations/1'));
  assert.equal(updated.organization.active, kind === 'resume');
  assert.ok(updated.organization.version > organization.version);
}

for (const audit of ['false', 'true']) {
  test(`E1-A: Gestão stays independent with G1 off through 0045, 0046 and 0047 (audit ${audit})`, async t => {
    const f = beforeG1(t);
    delete f.env.ROADMAP_GOVERNANCE_V1;
    f.env.ADMIN_AUDIT_OPERATIONS_V1 = audit;
    for (const upgrade of [null, governance, strategy]) {
      if (upgrade) f.db.exec(upgrade);
      if (upgrade === strategy) seedStrategy(f.db);

      const start = f.sqlCalls.length;
      const list = await ok(f.call('/organizations'));
      assert.equal(list.capabilities.edits, true);
      assert.equal(list.capabilities.roadmapGovernance, false);
      assert.ok(list.organizations.some(o => o.id === 1 && o.name === 'Offline A' && o.active));
      const detail = await ok(f.call('/organizations/1'));
      assert.equal(detail.organization.name, 'Offline A');
      for (const attempt of [await f.call('/organizations/1/roadmap-governance'), await f.nominate()]) {
        assert.equal(attempt.status, 503);
        assert.equal(attempt.data.error.code, 'ROADMAP_GOVERNANCE_DISABLED');
      }
      await transition(f, 'pause');
      await transition(f, 'resume');
      assert.equal(f.sqlCalls.slice(start).some(({ sql, args }) =>
        /roadmap_(governance|objectives|initiatives|evidence|initiative_tasks|horizon_events)/.test(sql)
        || args.includes('roadmap_governance')), false, 'Management must work without probing strategy or governance');
    }
    assert.equal(f.state().manager_user_id, null);
    assert.deepEqual(f.events().map(e => e.action), ['pause', 'resume', 'pause', 'resume']);
    assert.equal(f.db.prepare('SELECT title FROM roadmap_objectives').get().title, 'Objetivo A');
    assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(), []);
    assert.equal(f.db.prepare('PRAGMA quick_check').get().quick_check, 'ok');
  });
}

test('E1-A: upgrading a paused organization preserves G1 administration but blocks strategic writes', async t => {
  const f = beforeG1(t);
  f.db.exec(governance);
  await transition(f, 'pause');
  const journal = f.events();
  f.db.exec(strategy);
  assert.deepEqual(f.events(), journal);
  const named = await ok(f.nominate());
  assert.equal(named.governance.manager.id, 5);
  assert.equal(named.governance.canManageNomination, true);
  for (const id of [1, 5]) {
    const caps = await resolveStrategyCapabilities(f.env, 1, { id });
    assert.equal(caps.strategyReadOnly, true);
    assert.equal(caps.canDecideHorizon, false);
  }
  await transition(f, 'resume');
  const resumed = await resolveStrategyCapabilities(f.env, 1, { id: 5 });
  assert.equal(resumed.canDecideHorizon, true);
  assert.equal(resumed.manager.id, 5);
  assert.equal(resumed.operationalEpoch, 2);
  seedStrategy(f.db);
  f.env.ROADMAP_GOVERNANCE_V1 = 'false';
  await transition(f, 'pause');
  assert.throws(() => f.db.exec("UPDATE roadmap_objectives SET title='Changed' WHERE organization_id=1"),
    /ROADMAP_STRATEGY_READ_ONLY/);
  await transition(f, 'resume');
  assert.equal(f.db.prepare('SELECT title FROM roadmap_objectives').get().title, 'Objetivo A');
  assert.equal(f.state().manager_user_id, 5);
  assert.deepEqual(f.events().map(e => e.action), ['pause', 'appoint', 'resume', 'pause', 'resume']);
});

test('E1-A: deletion inventory protects strategy only in the owning organization, without claiming a job', async t => {
  const f = beforeG1(t);
  f.env.ADMIN_AUDIT_OPERATIONS_V1 = 'true';
  f.db.exec(governance);
  const pause = id => f.db.prepare(`UPDATE organizations SET active=0, storage_status='DISABLED',
    updated_at='2020-01-01 00:00:00' WHERE id=?`).run(id);
  pause(2);
  const preview = () => ok(f.call('/organizations/2/deletion-preview'));
  assert.equal((await preview()).eligible, true);
  f.db.exec(strategy);
  assert.equal((await preview()).eligible, true, 'Empty 0047 tables must not block deletion');
  seedStrategy(f.db);
  pause(1);
  const other = await preview();
  assert.equal(other.eligible, true, JSON.stringify(other.blockers));
  assert.deepEqual(other.blockers, []);
  const owner = await ok(f.call('/organizations/1/deletion-preview'));
  assert.equal(owner.eligible, false);
  assert.ok(owner.blockers.some(b => b.code === 'LINKED_DATA' && b.resourceType === 'roadmap_objectives' && b.count === 1));
  assert.ok(owner.blockers.every(b => b.code !== 'UNGUARDED_DEPENDENCY'));
  // Negative control on the disposable database: a missing guard must be detected even for B.
  f.db.exec('DROP TRIGGER org_delete_guard_roadmap_objectives_update');
  const incomplete = await preview();
  assert.equal(incomplete.eligible, false);
  assert.ok(incomplete.blockers.some(b => b.code === 'UNGUARDED_DEPENDENCY'));
  assert.equal(f.db.prepare('SELECT count(*) n FROM organization_deletions').get().n, 0);
  assert.equal(f.calls.length, 0);
});
