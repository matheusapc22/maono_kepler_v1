// Actual local workerd D1, with disposable synthetic data and no remote binding.
// Install: npm install --prefix .tmp/roadmap-governance-d1 --no-audit --no-fund --package-lock=false --save-exact wrangler@4.140.0
// Run: G1_WRANGLER_PACKAGE=.tmp/roadmap-governance-d1/node_modules/wrangler node --test tests/roadmap-governance-workerd.contract.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { getRoadmapGovernance, mutateRoadmapGovernance, resolveStrategyCapabilities, horizonMutationGuard } from '../functions/_lib/roadmap-governance.js';
import { onRequest as management } from '../functions/api/admin/organization-management/[[path]].js';
import { onRequest as strategy } from '../functions/api/organizations/[id]/roadmaps/[roadmapId]/strategy.js';

const packageDir = resolve(process.env.G1_WRANGLER_PACKAGE || '.tmp/roadmap-governance-d1/node_modules/wrangler');
const require = createRequire(join(packageDir, 'package.json'));
assert.equal(require('./package.json').version, '4.140.0');
assert.equal(require('workerd/package.json').version, '1.20260923.1');
assert.equal(require('miniflare/package.json').version, '5.20260923.0-alpha');
const { Miniflare, convertV4MiniflareOptions, Log, LogLevel } = require('miniflare');
const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const migration = read('migrations/0046_roadmap_governance.sql');
const bootstrap = read('schema.sql');
assert.ok(bootstrap.trimEnd().endsWith(migration.trimEnd()), 'bootstrap must contain the exact migration 0046');
const beforeMigration = bootstrap.slice(0, bootstrap.lastIndexOf(migration.trimEnd()));

// Use async HTTP only as transport. SQL, prepared statements, batches, triggers,
// constraints and metadata execute in env.DB inside workerd, not in this adapter.
// This avoids Miniflare's synchronous binding proxy, which can deadlock in a
// managed executor. Node SQLite below only parses fixture statements.
const worker = `export default { async fetch(request, env) {
  try {
    const input = await request.json();
    const statement = value => env.DB.prepare(value.sql).bind(...value.values);
    const result = input.batch
      ? await env.DB.batch(input.batch.map(statement))
      : await statement(input)[input.method]();
    return Response.json({result});
  } catch (error) { return Response.json({error:String(error)}, {status:500}); }
} };`;

const enabled = DB => ({ DB, ROADMAP_GOVERNANCE_V1: 'true' });

async function fixture(t, { migrate = true } = {}) {
  const mf = new Miniflare(convertV4MiniflareOptions({
    modules: true, script: worker, compatibilityDate: '2026-09-23',
    host: '127.0.0.1', port: 0, cf: false,
    d1Databases: { DB: 'synthetic-roadmap-governance' }, d1Persist: false,
    outboundService: () => { throw new Error('External requests forbidden in this local contract'); },
    log: new Log(LogLevel.ERROR),
  }));
  t.after(() => mf.dispose());
  const transport = async input => {
    const response = await mf.dispatchFetch('http://localhost/synthetic-d1', {
      method: 'POST', body: JSON.stringify(input), headers: { 'content-type': 'application/json' },
    });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error);
    return body.result;
  };
  const db = {
    prepare(sql) {
      const make = values => ({
        sql, values,
        bind: (...bound) => make(bound),
        all: () => transport({ sql, values, method: 'all' }),
        run: () => transport({ sql, values, method: 'run' }),
        first: async column => {
          const row = (await transport({ sql, values, method: 'all' })).results[0] || null;
          return column === undefined ? row : row?.[column] ?? null;
        },
      });
      return make([]);
    },
    batch: statements => transport({ batch: statements.map(({ sql, values }) => ({ sql, values })) }),
  };
  const parser = new DatabaseSync(':memory:');
  t.after(() => parser.close());
  async function setup(sql) {
    const statements = [];
    while (!/^(?:\s|--[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)*$/.test(sql)) {
      const statement = parser.prepare(sql), first = statement.sourceSQL;
      assert.ok(first.length > 0);
      statement.run();
      statements.push(db.prepare(first));
      sql = sql.slice(first.length);
    }
    // Setup only: preserve complete trigger bodies; do not depend on D1's batch
    // statement limit for the unrelated platform bootstrap.
    for (let i = 0; i < statements.length; i += 40) await db.batch(statements.slice(i, i + 40));
  }
  await setup(beforeMigration);
  await db.prepare("INSERT INTO users(id,email,name,role,password_hash) VALUES(1,'sa@synthetic.invalid','Synthetic SA','super_admin','unused')").run();
  await db.prepare("INSERT INTO organizations(id,name,slug,dropbox_root_path,active) VALUES(1,'Legacy active','legacy-active','/synthetic/legacy-active',1),(2,'Legacy paused','legacy-paused','/synthetic/legacy-paused',0)").run();
  if (migrate) await setup(migration);
  let nextId = 100;
  async function organization() {
    const id = ++nextId, manager = id * 10, replacement = manager + 1;
    await db.batch([
      db.prepare('INSERT INTO users(id,email,name,role,password_hash) VALUES(?,?,?,?,?),(?,?,?,?,?)').bind(
        manager, `manager-${id}@synthetic.invalid`, `Manager ${id}`, 'admin', 'unused',
        replacement, `replacement-${id}@synthetic.invalid`, `Replacement ${id}`, 'admin', 'unused'),
      db.prepare('INSERT INTO organizations(id,name,slug,dropbox_root_path) VALUES(?,?,?,?)').bind(id, `Synthetic ${id}`, `synthetic-${id}`, `/synthetic/${id}`),
      db.prepare("INSERT INTO organization_users(organization_id,user_id,access_level) VALUES(?,?,'viewer'),(?,?,'editor')").bind(id, manager, id, replacement),
    ]);
    const membership = await db.prepare('SELECT id FROM organization_users WHERE organization_id=? AND user_id=?').bind(id, manager).first('id');
    return { id, manager, replacement, membership };
  }
  const state = id => db.prepare('SELECT * FROM roadmap_governance WHERE organization_id=?').bind(id).first();
  const events = async id => (await db.prepare('SELECT * FROM roadmap_governance_events WHERE organization_id=? ORDER BY id').bind(id).all()).results;
  let command = 0;
  const key = () => `synthetic-g1-command-${++command}`;
  const appoint = (org, version = 0, commandKey = key(), target = org.manager, database = db) => mutateRoadmapGovernance(
    enabled(database), org.id, { id: 1 }, commandKey,
    { action: 'appoint', userId: target, version, reason: 'Synthetic explicit nomination' });
  return { db, setup, organization, state, events, key, appoint };
}

test('local D1: management stays available through 0046, explicit activation and G1 rollback', { timeout: 120000 }, async t => {
  const { db, setup, organization, state, events, key } = await fixture(t, { migrate: false });
  const org = await organization();
  const env = { DB: db, ORGANIZATION_MANAGEMENT_V1: 'true', APP_ENV: 'local' };
  const token = 'synthetic-g1-local-session';
  await db.batch([
    db.prepare("INSERT INTO organization_users(organization_id,user_id,access_level) VALUES(?,1,'owner')").bind(org.id),
    db.prepare("INSERT INTO sessions(token_hash,user_id,active_organization_id,expires_at) VALUES(?,1,?,'2099-01-01T00:00:00Z')")
      .bind(createHash('sha256').update(token).digest('hex'), org.id),
  ]);
  const detail = `/organizations/${org.id}`, endpoint = `${detail}/roadmap-governance`;
  const nomination = { action: 'appoint', userId: org.manager, version: 0, reason: 'Local rollout check' };
  async function call(path, expected, body) {
    const request = new Request(`https://local.invalid/api/admin/organization-management${path}`, {
      method: body ? 'POST' : 'GET', body: JSON.stringify(body),
      headers: { Cookie: `maono_session=${token}`, Origin: 'https://local.invalid', 'Content-Type': 'application/json',
        'X-Maono-Management': '1', 'Idempotency-Key': key() },
    });
    const response = await management({ env, request });
    const data = await response.json();
    assert.equal(response.status, expected, JSON.stringify(data));
    return data;
  }
  async function unavailable(code = 'ROADMAP_GOVERNANCE_DISABLED') {
    const workspace = await call('/organizations', 200);
    assert.equal(workspace.capabilities.roadmapGovernance, false);
    assert.ok(workspace.organizations.some(row => row.id === org.id));
    assert.equal((await call(detail, 200)).organization.id, org.id);
    assert.equal((await call(endpoint, 503)).error.code, code);
    assert.equal((await call(endpoint, 503, nomination)).error.code, code);
  }

  await unavailable(); // No flag, no 0046.
  env.ROADMAP_GOVERNANCE_V1 = 'true';
  await unavailable('ROADMAP_GOVERNANCE_SCHEMA_REQUIRED');
  delete env.ROADMAP_GOVERNANCE_V1;
  await setup(migration);
  await unavailable(); // Applying 0046 alone must not expose the new endpoints.
  assert.equal((await state(org.id)).manager_user_id, null);
  assert.deepEqual(await events(org.id), []);
  env.ROADMAP_GOVERNANCE_V1 = 'true';
  assert.equal((await call('/organizations', 200)).capabilities.roadmapGovernance, true);
  const result = await call(endpoint, 200, nomination);
  assert.equal(result.governance.manager.id, org.manager);
  const appointed = await state(org.id), journal = await events(org.id);
  assert.deepEqual(journal.map(event => event.action), ['appoint']);
  env.ROADMAP_GOVERNANCE_V1 = 'false';
  await unavailable();
  assert.deepEqual(await state(org.id), appointed);
  assert.deepEqual(await events(org.id), journal);
  // Reverting the surface must not disable the mandatory journal or durable invalidation.
  await db.batch([
    db.prepare('UPDATE organizations SET active=0 WHERE id=?').bind(org.id),
    db.prepare('UPDATE organizations SET active=1 WHERE id=?').bind(org.id),
    db.prepare('UPDATE users SET active=0 WHERE id=?').bind(org.manager),
    db.prepare('UPDATE users SET active=1 WHERE id=?').bind(org.manager),
  ]);
  const history = await events(org.id);
  assert.deepEqual(history[0], journal[0]);
  assert.deepEqual(history.map(event => event.action), ['appoint', 'pause', 'resume', 'invalidate']);
  assert.equal((await state(org.id)).manager_user_id, null);
  assert.equal((await db.prepare('PRAGMA quick_check').first()).quick_check, 'ok');
  assert.deepEqual((await db.prepare('PRAGMA foreign_key_check').all()).results, []);
});

test('G1 migration and authority invariants on pinned local workerd D1', { timeout: 120000 }, async t => {
  const { db, setup, organization, state, events, key, appoint } = await fixture(t);

  await t.test('0046 upgrades active and paused legacy organizations without inferred appointments', async () => {
    for (const id of [1, 2]) {
      const row = await state(id);
      assert.equal(row.manager_user_id, null);
      assert.equal(row.version, 0);
      assert.equal(row.operational_epoch, 0);
      assert.deepEqual(await events(id), []);
    }
    assert.equal((await db.prepare('PRAGMA foreign_keys').first()).foreign_keys, 1);
  });

  await t.test('D1 returns matching governance, candidates and history across a pause or lost eligibility', async () => {
    const org = await organization();
    await appoint(org);
    // Let an independent writer commit after the read transaction, before final authorization.
    const readDuring = (...writes) => getRoadmapGovernance(enabled({ ...db, async batch(statements) {
      const result = await db.batch(statements);
      if (writes.length) await writes.shift().run();
      return result;
    } }), org.id, { id: 1 });
    const active = value => db.prepare('UPDATE organizations SET active=? WHERE id=?').bind(value, org.id);
    const paused = await readDuring(active(0));
    assert.equal(paused.governance.organizationActive, false);
    assert.equal(paused.governance.canDecideHorizon, false);
    assert.equal(paused.governance.manager.id, org.manager);
    assert.equal(paused.governance.operationalEpoch, 1);
    assert.equal(paused.history[0].action, 'pause');
    assert.equal(paused.history[0].operationalEpoch, paused.governance.operationalEpoch);

    await active(1).run();
    const lost = await readDuring(db.prepare('UPDATE users SET active=0 WHERE id=?').bind(org.manager));
    assert.equal(lost.governance.manager, null);
    assert.equal(lost.governance.version, 2);
    assert.deepEqual(lost.candidates.map(c => c.id), [org.replacement]);
    assert.equal(lost.history[0].action, 'invalidate');
    assert.equal(lost.history[0].version, lost.governance.version);

    await assert.rejects(readDuring(active(0), active(1)), {
      status: 409, code: 'ROADMAP_GOVERNANCE_SNAPSHOT_CHANGED',
    });
    assert.deepEqual((await events(org.id)).map(event => event.action),
      ['appoint', 'pause', 'resume', 'invalidate', 'pause', 'resume']);
  });

  await t.test('concurrent identical commands have one effect and receipt; replay requires current SA authority', async () => {
    const org = await organization(), commandKey = key();
    const results = await Promise.all([appoint(org, 0, commandKey), appoint(org, 0, commandKey)]);
    assert.equal(results[0].operation.eventId, results[1].operation.eventId);
    assert.equal((await state(org.id)).version, 1);
    assert.equal((await events(org.id)).length, 1);
    await assert.rejects(appoint(org, 0, commandKey, org.replacement), { code: 'ROADMAP_GOVERNANCE_IDEMPOTENCY_CONFLICT' });
    await db.prepare("UPDATE users SET role='admin' WHERE id=1").run();
    await assert.rejects(appoint(org, 0, commandKey), { code: 'ROADMAP_GOVERNANCE_FORBIDDEN' });
    await db.prepare("UPDATE users SET role='super_admin' WHERE id=1").run();
    assert.equal((await appoint(org, 0, commandKey)).operation.replayed, true);
    assert.equal((await events(org.id)).length, 1);
  });

  await t.test('identical winner between receipt lookup and state read is still an idempotent replay', async () => {
    const org = await organization(), commandKey = key();
    let firstResult, intercepted = false;
    const racing = { ...db, prepare(sql) {
      if (!sql.startsWith('SELECT g.*')) return db.prepare(sql);
      return { bind(...values) {
        const statement = db.prepare(sql).bind(...values);
        return { ...statement, first: async () => {
          if (!intercepted) {
            intercepted = true;
            firstResult = await appoint(org, 0, commandKey);
          }
          return statement.first();
        } };
      } };
    } };
    const secondResult = await appoint(org, 0, commandKey, org.manager, racing);
    assert.equal(secondResult.operation.eventId, firstResult.operation.eventId);
    assert.equal(secondResult.operation.replayed, true);
    assert.equal((await state(org.id)).version, 1);
    assert.equal((await events(org.id)).length, 1);
  });

  await t.test('eligibility or version lost between preflight and batch yields zero rows and no success event', async () => {
    for (const loss of ['eligibility', 'version']) {
      const org = await organization();
      const commandKey = key();
      const racing = { ...db, batch: async statements => {
        if (loss === 'eligibility') await db.prepare('UPDATE users SET active=0 WHERE id=?').bind(org.manager).run();
        else await appoint(org, 0, key(), org.replacement);
        const result = await db.batch(statements);
        assert.equal(result[0].meta.changes, 0);
        assert.deepEqual(result[1].results, []);
        return result;
      } };
      await assert.rejects(appoint(org, 0, commandKey, org.manager, racing), { code: 'ROADMAP_GOVERNANCE_CONFLICT' });
      const journal = await events(org.id);
      assert.equal(journal.some(event => event.command_key === commandKey), false);
      assert.equal(journal.length, loss === 'version' ? 1 : 0);
    }
  });

  await t.test('D1 batch failure rolls back earlier writes, their trigger effects and their journal', async () => {
    const org = await organization();
    await appoint(org);
    const before = await state(org.id), history = await events(org.id);
    await assert.rejects(db.batch([
      db.prepare('UPDATE users SET active=0 WHERE id=?').bind(org.manager),
      db.prepare('INSERT INTO organization_management_assertions(ok) VALUES(0)'),
    ]), /CHECK constraint failed/);
    assert.equal(await db.prepare('SELECT active FROM users WHERE id=?').bind(org.manager).first('active'), 1);
    assert.deepEqual(await state(org.id), before);
    assert.deepEqual(await events(org.id), history);
  });

  await t.test('mandatory audit failure rolls back nomination and the original eligibility or pause writer', async () => {
    const org = await organization();
    await setup(`CREATE TRIGGER synthetic_fail_roadmap_journal AFTER INSERT ON roadmap_governance_events WHEN NEW.organization_id=${org.id} BEGIN SELECT RAISE(ABORT,'SYNTHETIC_AUDIT_FAILURE'); END;`);
    await assert.rejects(appoint(org), /SYNTHETIC_AUDIT_FAILURE/);
    assert.equal((await state(org.id)).version, 0);
    assert.deepEqual(await events(org.id), []);
    await setup('DROP TRIGGER synthetic_fail_roadmap_journal;');
    await appoint(org);
    const before = await state(org.id), history = await events(org.id);
    await setup(`CREATE TRIGGER synthetic_fail_roadmap_journal AFTER INSERT ON roadmap_governance_events WHEN NEW.organization_id=${org.id} BEGIN SELECT RAISE(ABORT,'SYNTHETIC_AUDIT_FAILURE'); END;`);
    await assert.rejects(db.prepare('UPDATE users SET active=0 WHERE id=?').bind(org.manager).run(), /SYNTHETIC_AUDIT_FAILURE/);
    await assert.rejects(db.prepare('UPDATE organizations SET active=0 WHERE id=?').bind(org.id).run(), /SYNTHETIC_AUDIT_FAILURE/);
    assert.equal(await db.prepare('SELECT active FROM users WHERE id=?').bind(org.manager).first('active'), 1);
    assert.equal(await db.prepare('SELECT active FROM organizations WHERE id=?').bind(org.id).first('active'), 1);
    assert.deepEqual(await state(org.id), before);
    assert.deepEqual(await events(org.id), history);
    await setup('DROP TRIGGER synthetic_fail_roadmap_journal;');
  });

  await t.test('account role or active loss and return within one batch never revives the appointment', async () => {
    for (const [column, lost, returned] of [['role', 'client', 'admin'], ['active', 0, 1]]) {
      const org = await organization();
      await appoint(org);
      await db.batch([
        db.prepare(`UPDATE users SET ${column}=? WHERE id=?`).bind(lost, org.manager),
        db.prepare(`UPDATE users SET ${column}=? WHERE id=?`).bind(returned, org.manager),
      ]);
      const row = await state(org.id), journal = await events(org.id);
      assert.equal(row.manager_user_id, null);
      assert.equal(row.version, 2);
      assert.deepEqual(journal.map(event => event.action), ['appoint', 'invalidate']);
      assert.equal((await resolveStrategyCapabilities(enabled(db), org.id, { id: org.manager })).canDecideHorizon, false);
      assert.equal((await resolveStrategyCapabilities(enabled(db), org.id, { id: 1 })).canDecideHorizon, true);
      await appoint(org, 2);
      assert.equal((await state(org.id)).manager_user_id, org.manager);
      assert.equal((await events(org.id)).length, 3);
    }
  });

  await t.test('membership deletion/reinsertion or identity change/return is durable; access-level UPSERT is harmless', async () => {
    for (const loss of ['delete', 'identity']) {
      const org = await organization();
      await appoint(org);
      await db.batch(loss === 'delete' ? [
        db.prepare('DELETE FROM organization_users WHERE id=?').bind(org.membership),
        db.prepare("INSERT INTO organization_users(id,organization_id,user_id,access_level) VALUES(?,?,?,'viewer')").bind(org.membership, org.id, org.manager),
      ] : [
        db.prepare('UPDATE organization_users SET id=id+100000 WHERE id=?').bind(org.membership),
        db.prepare('UPDATE organization_users SET id=? WHERE id=?').bind(org.membership, org.membership + 100000),
      ]);
      assert.equal((await state(org.id)).manager_user_id, null);
      assert.equal((await state(org.id)).version, 2);
      assert.equal((await events(org.id)).length, 2);
    }
    const org = await organization();
    await appoint(org);
    await db.prepare("INSERT INTO organization_users(organization_id,user_id,access_level) VALUES(?,?,'editor') ON CONFLICT(organization_id,user_id) DO UPDATE SET access_level=excluded.access_level").bind(org.id, org.manager).run();
    await db.prepare("INSERT OR IGNORE INTO organization_users(organization_id,user_id,access_level) VALUES(?,?,'viewer')").bind(org.id, org.manager).run();
    assert.equal((await state(org.id)).version, 1);
    assert.equal((await events(org.id)).length, 1);
  });

  await t.test('REPLACE invalidates with recursive triggers off for same or new membership id and user identity', async () => {
    await db.prepare('PRAGMA recursive_triggers=OFF').run();
    for (const replace of ['same-membership', 'new-membership', 'user']) {
      const org = await organization();
      await appoint(org);
      if (replace === 'same-membership') await db.prepare("INSERT OR REPLACE INTO organization_users(id,organization_id,user_id,access_level) VALUES(?,?,?,'viewer')").bind(org.membership, org.id, org.manager).run();
      else if (replace === 'new-membership') await db.prepare("INSERT OR REPLACE INTO organization_users(organization_id,user_id,access_level) VALUES(?,?,'viewer')").bind(org.id, org.manager).run();
      else await db.prepare("INSERT OR REPLACE INTO users(id,email,name,role,password_hash) VALUES(?,?,?,'admin','unused')").bind(org.manager, `manager-${org.id}@synthetic.invalid`, 'Replacement identity').run();
      assert.equal((await state(org.id)).manager_user_id, null);
      assert.equal((await state(org.id)).version, 2);
      assert.equal((await events(org.id)).length, 2);
    }
  });

  await t.test('user deletion and FK membership cascade produce a single retained invalidation', async () => {
    const org = await organization();
    await appoint(org);
    await db.prepare('DELETE FROM users WHERE id=?').bind(org.manager).run();
    assert.equal(await db.prepare('SELECT count(*) AS n FROM organization_users WHERE user_id=?').bind(org.manager).first('n'), 0);
    assert.equal((await state(org.id)).version, 2);
    const journal = await events(org.id);
    assert.equal(journal.length, 2);
    assert.equal(journal[1].before_manager_id, org.manager);
    assert.equal(journal[1].executor_kind, 'system');
  });

  await t.test('pause/resume preserves nomination, advances epoch twice, and rejects the old horizon guard even for SA', async () => {
    const org = await organization();
    await appoint(org);
    const guard = actorId => horizonMutationGuard(enabled(db), { organizationId: org.id, actorId, version: 1, operationalEpoch: 0 });
    const allowed = async value => (await db.prepare(`SELECT ${value.sql} AS allowed`).bind(...value.values).first()).allowed;
    assert.equal(await allowed(guard(org.manager)), 1);
    assert.equal(await allowed(guard(1)), 1); // SA intervention does not revoke a valid manager.
    await db.prepare('UPDATE organizations SET active=0 WHERE id=?').bind(org.id).run();
    assert.equal(await allowed(guard(org.manager)), 0);
    assert.equal(await allowed(guard(1)), 0);
    assert.equal((await resolveStrategyCapabilities(enabled(db), org.id, { id: 1 })).strategyReadOnly, true);
    await mutateRoadmapGovernance(enabled(db), org.id, { id: 1 }, key(), { action: 'replace', userId: org.replacement, version: 1, reason: 'Administrative change while paused' });
    assert.equal((await state(org.id)).manager_user_id, org.replacement);
    await db.prepare('UPDATE organizations SET active=1 WHERE id=?').bind(org.id).run();
    const row = await state(org.id);
    assert.equal(row.version, 2);
    assert.equal(row.operational_epoch, 2);
    assert.equal(await allowed(guard(1)), 0);
    assert.equal(await allowed(horizonMutationGuard(enabled(db), { organizationId: org.id, actorId: org.replacement, version: 2, operationalEpoch: 2 })), 1);
    await db.prepare("UPDATE organizations SET active=active,storage_error='synthetic observation' WHERE id=?").bind(org.id).run();
    assert.equal((await state(org.id)).operational_epoch, 2);
    assert.deepEqual((await events(org.id)).map(event => event.action), ['appoint', 'pause', 'replace', 'resume']);
    // Also isolate pause->resume with no membership/nomination mutation at all.
    const unchanged = await organization();
    await appoint(unchanged);
    await db.batch([
      db.prepare('UPDATE organizations SET active=0 WHERE id=?').bind(unchanged.id),
      db.prepare('UPDATE organizations SET active=1 WHERE id=?').bind(unchanged.id),
    ]);
    assert.equal((await state(unchanged.id)).version, 1);
    assert.equal((await state(unchanged.id)).operational_epoch, 2);
    assert.equal((await state(unchanged.id)).manager_user_id, unchanged.manager);
    assert.equal(await allowed(horizonMutationGuard(enabled(db), { organizationId: unchanged.id, actorId: 1, version: 1, operationalEpoch: 0 })), 0);
  });

  await t.test('existing owner retention aborts also roll back any G1 trigger work regardless of trigger order', async () => {
    const org = await organization();
    await db.batch([
      db.prepare("UPDATE organization_users SET access_level='owner' WHERE id=?").bind(org.membership),
      db.prepare('UPDATE organizations SET management_owner_id=? WHERE id=?').bind(org.manager, org.id),
    ]);
    await appoint(org);
    const before = await state(org.id), history = await events(org.id);
    for (const statement of [
      db.prepare('UPDATE users SET active=0 WHERE id=?').bind(org.manager),
      db.prepare('DELETE FROM organization_users WHERE id=?').bind(org.membership),
    ]) {
      await assert.rejects(statement.run(), /MANAGEMENT_OWNER_REASSIGN_REQUIRED/);
      assert.deepEqual(await state(org.id), before);
      assert.deepEqual(await events(org.id), history);
    }
  });

  await t.test('deletion fence blocks commands but cannot prevent global eligibility invalidation', async () => {
    const a = await organization(), b = await organization();
    await db.prepare("INSERT INTO organization_users(organization_id,user_id,access_level) VALUES(?,?,'viewer')").bind(b.id, a.manager).run();
    await appoint(a);
    await appoint(b, 0, key(), a.manager);
    await db.prepare('UPDATE organizations SET active=0 WHERE id=?').bind(a.id).run();
    await db.prepare(`INSERT INTO organization_deletions(id,organization_id,actor_id,idempotency_key,requested_version,name,slug,path)
      SELECT ?,id,1,?,management_version,name,slug,dropbox_root_path FROM organizations WHERE id=?`).bind(`synthetic-delete-${a.id}`, key(), a.id).run();
    await assert.rejects(mutateRoadmapGovernance(enabled(db), a.id, { id: 1 }, key(), {
      action: 'revoke', version: 1, reason: 'Must not mutate a tombstoned organization',
    }), { code: 'ROADMAP_GOVERNANCE_NOT_FOUND' });
    await db.batch([
      db.prepare('UPDATE users SET active=0 WHERE id=?').bind(a.manager),
      db.prepare('UPDATE users SET active=1 WHERE id=?').bind(a.manager),
    ]);
    for (const org of [a, b]) {
      assert.equal((await state(org.id)).manager_user_id, null);
      assert.equal((await state(org.id)).version, 2);
      assert.equal((await events(org.id)).filter(event => event.action === 'invalidate').length, 1);
    }
    await assert.rejects(db.prepare('DELETE FROM roadmap_governance WHERE organization_id=?').bind(a.id).run(), /STATE_RETAINED/);
    const retained = await events(a.id);
    await db.prepare("UPDATE organization_deletions SET state='storage_deleted' WHERE organization_id=?").bind(a.id).run();
    await db.prepare('DELETE FROM roadmap_governance WHERE organization_id=?').bind(a.id).run();
    assert.equal(await state(a.id), null);
    assert.deepEqual(await events(a.id), retained);
  });

  await t.test('history is immutable and organization state/history remain isolated', async () => {
    const a = await organization(), b = await organization();
    await appoint(a);
    const beforeB = await state(b.id);
    const event = (await events(a.id))[0];
    await assert.rejects(db.prepare("UPDATE roadmap_governance_events SET reason='changed' WHERE id=?").bind(event.id).run(), /HISTORY_IMMUTABLE/);
    await assert.rejects(db.prepare('DELETE FROM roadmap_governance_events WHERE id=?').bind(event.id).run(), /HISTORY_IMMUTABLE/);
    await assert.rejects(resolveStrategyCapabilities(enabled(db), b.id, { id: a.manager }), { code: 'ROADMAP_GOVERNANCE_NOT_FOUND' });
    assert.deepEqual(await state(b.id), beforeB);
    assert.deepEqual(await events(b.id), []);
  });
});

test('local D1: E1-A isolates strategy and preserves authorized reads only during a pause', { timeout: 120000 }, async t => {
  const { db, setup, organization, appoint, state, events } = await fixture(t);
  // The Gantt schema is a separate migration, absent from the management bootstrap.
  await setup(read('migrations/0011_roadmap_gantt.sql'));
  const a = await organization(), b = await organization();
  await appoint(a);
  const initial = await state(a.id), journal = await events(a.id);
  await setup(read('migrations/0047_roadmap_strategy.sql'));
  assert.deepEqual(await state(a.id), initial);
  assert.deepEqual(await events(a.id), journal);

  const env = { ...enabled(db), APP_ENV: 'local', ORGANIZATION_MANAGEMENT_V1: 'true', ROADMAP_STRATEGY_V1: 'true' };
  const token = id => 'synthetic-strategy-session-' + id;
  await db.batch([
    db.prepare("UPDATE users SET role='viewer' WHERE id=?").bind(a.replacement),
    db.prepare("UPDATE users SET role='editor' WHERE id=?").bind(b.replacement),
    db.prepare("INSERT INTO organization_users(organization_id,user_id,access_level) VALUES(?,?,'viewer'),(?,?,'viewer')")
      .bind(a.id, b.replacement, b.id, a.replacement),
    db.prepare("DELETE FROM role_permissions WHERE role='viewer' AND permission='roadmap.view'"),
  ]);
  for (const userId of [1, a.manager, a.replacement, b.replacement]) {
    await db.prepare("INSERT INTO sessions(token_hash,user_id,active_organization_id,expires_at) VALUES(?,?,?,'2099-01-01T00:00:00Z')")
      .bind(createHash('sha256').update(token(userId)).digest('hex'), userId, a.id).run();
  }
  for (const [org, roadmap, title] of [[a, 10, 'Local'], [b, 20, 'External']]) {
    await db.batch([
      db.prepare("INSERT INTO organization_roadmaps(id,organization_id,name,start_date,end_date,created_by) VALUES(?,?,?,'2026-01-01','2026-12-31',1)")
        .bind(roadmap, org.id, title),
      db.prepare('INSERT INTO roadmap_objectives(id,organization_id,roadmap_id,title) VALUES(?,?,?,?)')
        .bind(roadmap + 1, org.id, roadmap, title),
      db.prepare('INSERT INTO roadmap_initiatives(id,organization_id,roadmap_id,objective_id,title,version) VALUES(?,?,?,?,?,3)')
        .bind(roadmap + 2, org.id, roadmap, roadmap + 1, title),
    ]);
  }
  async function get(userId, org, roadmap, query, expected) {
    const request = new Request(`https://local.invalid/api/organizations/${org.id}/roadmaps/${roadmap}/strategy${query}`, {
      headers: { Cookie: `maono_session=${token(userId)}` },
    });
    const result = await strategy({ env, request, params: { id: String(org.id), roadmapId: String(roadmap) } });
    const data = await result.json();
    assert.equal(result.status, expected, JSON.stringify(data));
    assert.equal(result.headers.get('Cache-Control'), 'private, no-store');
    if (expected !== 200) {
      assert.equal(data.items, undefined);
      assert.equal(data.total, undefined);
    }
    return data;
  }
  assert.equal((await get(a.manager, a, 10, '', 200)).organizationActive, true);
  assert.equal((await get(a.manager, a, 10, '?search=External', 200)).total, 0);
  await get(a.manager, b, 20, '', 404);
  await get(1, a, 20, '', 404);
  await get(1, a, 10, '?id=22', 404);
  await get(1, a, 10, '?objectiveId=21', 404);
  assert.equal((await get(a.replacement, a, 10, '', 200)).organizationActive, true);
  await get(b.replacement, a, 10, '', 404);
  await db.batch([
    db.prepare('UPDATE organizations SET active=0 WHERE id=?').bind(a.id),
    db.prepare('UPDATE sessions SET active_organization_id=? WHERE user_id IN (?,?)').bind(b.id, a.replacement, b.replacement),
  ]);
  await get(b.replacement, a, 10, '?id=12', 404);
  await get(a.replacement, b, 20, '', 404);
  assert.equal((await get(b.replacement, b, 20, '', 200)).total, 1);
  await assert.rejects(db.prepare("UPDATE roadmap_initiatives SET title='Blocked' WHERE id=12").run(), /ROADMAP_STRATEGY_READ_ONLY/);
  for (const actor of [a.manager, 1, a.replacement]) {
    const page = await get(actor, a, 10, '', 200);
    assert.equal(page.organizationActive, false);
    assert.equal(page.readOnly, true);
    assert.equal(page.operationalEpoch, 1);
    assert.equal(page.governanceVersion, initial.version);
    assert.equal(page.total, 1);
    assert.deepEqual(page.items.map(x => [x.id, x.title, x.version]), [[12, 'Local', 3]]);
  }
  assert.equal((await state(a.id)).manager_user_id, a.manager);
  delete env.ROADMAP_GOVERNANCE_V1;
  assert.equal((await get(1, a, 10, '', 503)).code, 'ROADMAP_GOVERNANCE_DISABLED');
  assert.deepEqual((await db.prepare('PRAGMA foreign_key_check').all()).results, []);
  assert.equal(await db.prepare('PRAGMA quick_check').first('quick_check'), 'ok');
});

test('local D1: E1-B-01 rejects paused, stale and revoked edits and transfers the primary task link atomically', { timeout: 120000 }, async t => {
  const { onRequest: edit } = await import('../functions/api/organizations/[id]/roadmaps/[roadmapId]/strategy-edit.js');
  const { db, setup, organization } = await fixture(t);
  await setup(read('migrations/0011_roadmap_gantt.sql'));
  await setup(read('migrations/0047_roadmap_strategy.sql'));
  const { id, manager: editor, replacement: reader } = await organization();
  const env = { ...enabled(db), APP_ENV: 'local', ORGANIZATION_MANAGEMENT_V1: 'true',
    ROADMAP_STRATEGY_V1: 'true', ROADMAP_STRATEGY_EDIT_V1: 'true' };
  const token = actor => 'local-edit-session-' + actor;
  await db.batch([
    ...[1, editor, reader].map(actor => db.prepare(
      "INSERT INTO sessions(token_hash,user_id,active_organization_id,expires_at) VALUES(?,?,?,'2099-01-01T00:00:00Z')"
    ).bind(createHash('sha256').update(token(actor)).digest('hex'), actor, id)),
    db.prepare(`INSERT INTO user_permissions(user_id,organization_id,permission)
      VALUES(?,?,'roadmap.strategy.edit'),(?,?,'roadmap.panel.view')`).bind(editor, id, reader, id),
    db.prepare(`INSERT INTO organization_roadmaps(id,organization_id,name,start_date,end_date,created_by)
      VALUES(10,?,'Local','2026-01-01','2026-12-31',1)`).bind(id),
    db.prepare("INSERT INTO roadmap_objectives(id,organization_id,roadmap_id,title) VALUES(11,?,10,'Initial')").bind(id),
    db.prepare(`INSERT INTO roadmap_initiatives(id,organization_id,roadmap_id,objective_id,title)
      VALUES(12,?,10,11,'First'),(13,?,10,11,'Second')`).bind(id, id),
    db.prepare("INSERT INTO roadmap_phases(id,organization_id,roadmap_id,name) VALUES(14,?,10,'Planning')").bind(id),
    db.prepare(`INSERT INTO roadmap_tasks(id,organization_id,roadmap_id,phase_id,title,start_date,end_date,progress,created_by)
      VALUES(15,?,10,14,'Same task','2026-01-02','2026-01-03',35,1)`).bind(id),
  ]);
  const url = `https://local.invalid/api/organizations/${id}/roadmaps/10/strategy-edit`;
  async function call(actor, body) {
    const request = new Request(body ? url : url + '?resource=objectives', {
      method: body ? 'POST' : 'GET', body: JSON.stringify(body),
      headers: { Cookie: `maono_session=${token(actor)}`, Origin: 'https://local.invalid',
        'Content-Type': 'application/json', 'X-Maono-Strategy': '1' },
    });
    const response = await edit({ env, request, params: { id: String(id), roadmapId: '10' } });
    const data = await response.json();
    assert.equal(data.ok, response.status === 200, JSON.stringify(data));
    return { status: response.status, data };
  }
  const open = async (actor, active = true) => {
    const { status, data } = await call(actor);
    assert.equal(status, 200, JSON.stringify(data));
    assert.equal(data.canEdit, active);
    return { operationalEpoch: data.operationalEpoch, strategyVersion: data.strategyVersion };
  };
  const auditCount = () => db.prepare("SELECT count(*) AS n FROM roadmap_events WHERE event_type LIKE 'strategy.%'").first('n');
  const objective = () => db.prepare('SELECT title, version FROM roadmap_objectives WHERE id=11').first();
  const draft = { resource: 'objectives', id: 11, version: 1, title: 'Reviewed' };
  const forms = new Map();
  for (const actor of [editor, 1]) forms.set(actor, { ...await open(actor), ...draft });
  await db.prepare('UPDATE organizations SET active=0 WHERE id=?').bind(id).run();
  for (const [actor, form] of forms) {
    await open(actor, false);
    assert.equal((await call(actor, form)).status, 409);
  }
  await db.prepare('UPDATE organizations SET active=1 WHERE id=?').bind(id).run();
  for (const [actor, form] of forms) assert.equal((await call(actor, form)).status, 409);
  const reloaded = await open(editor);
  assert.equal(reloaded.operationalEpoch, forms.get(editor).operationalEpoch + 2);
  assert.equal(reloaded.strategyVersion, forms.get(editor).strategyVersion);
  assert.deepEqual(await objective(), { title: 'Initial', version: 1 });
  assert.equal(await auditCount(), 0);
  const confirmed = { ...reloaded, ...draft };
  assert.equal((await call(editor, confirmed)).status, 200);
  assert.equal((await call(editor, confirmed)).status, 409);
  const next = { ...await open(editor), ...draft, version: 2, title: 'Forbidden' };
  await db.prepare('UPDATE user_permissions SET active=0 WHERE user_id=?').bind(editor).run();
  for (const actor of [editor, reader]) assert.ok([403, 404].includes((await call(actor, next)).status));
  assert.deepEqual(await objective(), { title: 'Reviewed', version: 2 });
  assert.equal(await auditCount(), 1);

  const task = () => db.prepare('SELECT * FROM roadmap_tasks WHERE id=15').first();
  const original = await task();
  const links = async () => (await db.prepare('SELECT initiative_id, is_primary FROM roadmap_initiative_tasks WHERE task_id=15').all()).results;
  const link = { ...await open(1), resource: 'tasks', action: 'link', taskId: 15, isPrimary: true };
  const attempts = await Promise.all([12, 13].map(initiativeId => call(1, { ...link, initiativeId })));
  assert.deepEqual(attempts.map(r => r.status).sort(), [200, 409], JSON.stringify(attempts));
  const winner = attempts[0].status === 200 ? 12 : 13;
  const other = winner === 12 ? 13 : 12;
  const before = [{ initiative_id: winner, is_primary: 1 }];
  assert.deepEqual(await links(), before);
  assert.equal(await auditCount(), 2);
  const transfer = { ...link, ...await open(1), initiativeId: other };
  for (const failure of ["ABORT,'SYNTHETIC_AUDIT_FAILURE'", 'IGNORE']) {
    await setup(`CREATE TRIGGER synthetic_fail_strategy_event BEFORE INSERT ON roadmap_events
      WHEN NEW.event_type LIKE 'strategy.%' BEGIN SELECT RAISE(${failure}); END;`);
    assert.notEqual((await call(1, transfer)).status, 200);
    assert.deepEqual(await links(), before);
    assert.equal(await auditCount(), 2);
    await setup('DROP TRIGGER synthetic_fail_strategy_event;');
  }
  assert.equal((await call(1, transfer)).status, 200);
  assert.equal((await call(1, transfer)).status, 409);
  assert.deepEqual((await links()).sort((a, b) => a.is_primary - b.is_primary), [
    { initiative_id: winner, is_primary: 0 }, { initiative_id: other, is_primary: 1 },
  ]);
  assert.equal(await auditCount(), 3);
  assert.deepEqual(await task(), original);
  assert.deepEqual((await db.prepare('PRAGMA foreign_key_check').all()).results, []);
  assert.equal(await db.prepare('PRAGMA quick_check').first('quick_check'), 'ok');
});

test('local D1: E1-C commits the horizon and its journal once under concurrent decisions and failures', { timeout: 120000 }, async t => {
  const { onRequest: horizon } = await import('../functions/api/organizations/[id]/roadmaps/[roadmapId]/horizon.js');
  const { db, setup, organization, appoint, state } = await fixture(t);
  await setup(read('migrations/0011_roadmap_gantt.sql'));
  await setup(read('migrations/0047_roadmap_strategy.sql'));
  const org = await organization();
  const { id, manager } = org;
  const env = { ...enabled(db), APP_ENV: 'local', ROADMAP_STRATEGY_V1: 'true', ROADMAP_HORIZON_V1: 'true' };
  const token = actor => 'synthetic-horizon-session-' + actor;
  await db.batch([
    ...[1, manager].map(actor => db.prepare(
      "INSERT INTO sessions(token_hash,user_id,active_organization_id,expires_at) VALUES(?,?,?,'2099-01-01T00:00:00Z')"
    ).bind(createHash('sha256').update(token(actor)).digest('hex'), actor, id)),
    db.prepare(`INSERT INTO organization_roadmaps(id,organization_id,name,start_date,end_date,created_by)
      VALUES(10,?,'Local','2026-01-01','2026-12-31',1)`).bind(id),
    db.prepare("INSERT INTO roadmap_objectives(id,organization_id,roadmap_id,title) VALUES(11,?,10,'Objective')").bind(id),
    db.prepare("INSERT INTO roadmap_initiatives(id,organization_id,roadmap_id,objective_id,title) VALUES(12,?,10,11,'Plan')").bind(id),
  ]);
  await appoint(org);
  const url = `https://local.invalid/api/organizations/${id}/roadmaps/10/horizon`;
  async function call(actor, body, key = crypto.randomUUID()) {
    const request = new Request(body ? url : url + '?resource=initiatives', {
      method: body ? 'POST' : 'GET', body: JSON.stringify(body),
      headers: { Cookie: `maono_session=${token(actor)}`, Origin: 'https://local.invalid',
        'Content-Type': 'application/json', 'X-Maono-Strategy': '1', 'Idempotency-Key': key },
    });
    const response = await horizon({ env, request, params: { id: String(id), roadmapId: '10' } });
    return { status: response.status, data: await response.json() };
  }
  async function open(actor, target) {
    const { status, data } = await call(actor);
    assert.equal(status, 200, JSON.stringify(data));
    assert.equal(data.items[0].id, 12);
    return {
      initiativeId: 12, initiativeVersion: data.items[0].version, governanceVersion: data.governanceVersion,
      operationalEpoch: data.operationalEpoch, horizon: target, reason: 'Synthetic decision', nextReviewOn: '2030-03-01',
    };
  }
  const initiative = () => db.prepare('SELECT version,horizon,next_review_on FROM roadmap_initiatives WHERE id=12').first();
  const events = async () => (await db.prepare('SELECT * FROM roadmap_horizon_events ORDER BY id').all()).results;
  const initial = await initiative();
  const drafts = new Map();
  for (const actor of [manager, 1]) drafts.set(actor, await open(actor, 'now'));
  const active = value => db.prepare('UPDATE organizations SET active=? WHERE id=?').bind(value, id);
  await active(0).run();
  for (const [actor, form] of drafts) assert.equal((await call(actor, form)).status, 409);
  await active(1).run();
  for (const [actor, form] of drafts) assert.equal((await call(actor, form)).status, 409);
  const fresh = await open(manager, 'now');
  assert.equal(fresh.operationalEpoch, drafts.get(manager).operationalEpoch + 2);
  assert.equal(fresh.governanceVersion, drafts.get(manager).governanceVersion);
  assert.deepEqual(await initiative(), initial);
  assert.deepEqual(await events(), []);

  // Exercise changes() on actual D1, including a silently skipped UPDATE or
  // mandatory journal INSERT. Both halves must disappear on every failure.
  for (const [operation, failure] of [
    ['UPDATE ON roadmap_initiatives', 'IGNORE'],
    ['INSERT ON roadmap_horizon_events', 'IGNORE'],
    ['INSERT ON roadmap_horizon_events', "ABORT,'SYNTHETIC_JOURNAL_FAILURE'"],
  ]) {
    await setup(`CREATE TRIGGER synthetic_fail_horizon BEFORE ${operation} BEGIN SELECT RAISE(${failure}); END;`);
    assert.notEqual((await call(manager, fresh)).status, 200);
    assert.deepEqual(await initiative(), initial);
    assert.deepEqual(await events(), []);
    await setup('DROP TRIGGER synthetic_fail_horizon;');
  }

  const key = crypto.randomUUID();
  const pair = await Promise.all([call(manager, fresh, key), call(manager, fresh, key)]);
  assert.deepEqual(pair.map(r => r.status), [200, 200], JSON.stringify(pair));
  assert.deepEqual(pair.map(r => r.data.replayed).sort(), [false, true]);
  assert.equal(pair[0].data.eventId, pair[1].data.eventId);
  assert.equal((await call(manager, { ...fresh, reason: 'Changed' }, key)).status, 409);
  const first = await events();
  assert.equal(first.length, 1);
  assert.equal(first[0].id, pair[0].data.eventId);
  assert.equal(first[0].actor_id, manager);
  assert.equal(first[0].decision_mode, 'manager');
  assert.equal(first[0].before_horizon, null);
  assert.equal(first[0].after_horizon, fresh.horizon);
  assert.equal(first[0].next_review_on, fresh.nextReviewOn);
  assert.equal(first[0].reason, fresh.reason);
  assert.equal(first[0].initiative_version, initial.version + 1);
  assert.deepEqual(await initiative(), { version: first[0].initiative_version, horizon: 'now', next_review_on: fresh.nextReviewOn });

  // Distinct decisions for the same version must not both win.
  const managerForm = await open(manager, 'next'), adminForm = await open(1, 'later');
  const decisions = await Promise.all([call(manager, managerForm), call(1, adminForm)]);
  assert.deepEqual(decisions.map(r => r.status).sort(), [200, 409], JSON.stringify(decisions));
  const managerWon = decisions[0].status === 200;
  const history = await events();
  assert.equal(history.length, 2);
  assert.deepEqual(history[0], first[0]);
  assert.equal(history[1].decision_mode, managerWon ? 'manager' : 'intervention');
  assert.equal(history[1].actor_id, managerWon ? manager : 1);
  assert.equal(history[1].before_horizon, 'now');
  assert.equal(history[1].after_horizon, managerWon ? 'next' : 'later');
  assert.equal(history[1].initiative_version, initial.version + 2);
  assert.deepEqual(await initiative(), {
    version: history[1].initiative_version, horizon: history[1].after_horizon, next_review_on: history[1].next_review_on,
  });
  assert.equal((await call(1, await open(1, 'now'))).status, 200);
  assert.equal((await events())[2].decision_mode, 'intervention');
  assert.equal((await state(id)).manager_user_id, manager);
  const old = await open(manager, 'next');
  await db.batch([
    db.prepare('UPDATE users SET active=0 WHERE id=?').bind(manager),
    db.prepare('UPDATE users SET active=1 WHERE id=?').bind(manager),
  ]);
  assert.equal((await state(id)).manager_user_id, null);
  assert.equal((await call(manager, old)).status, 404);
  assert.equal((await events()).length, 3);
  assert.equal((await call(1, await open(1, 'later'))).status, 200);
  const final = await events();
  assert.equal(final.length, 4);
  assert.equal(final[3].decision_mode, 'fallback');
  assert.equal(final[3].initiative_version, initial.version + 4);
  assert.equal((await initiative()).horizon, 'later');
  assert.deepEqual((await db.prepare('PRAGMA foreign_key_check').all()).results, []);
  assert.equal(await db.prepare('PRAGMA quick_check').first('quick_check'), 'ok');
});

test('P1: real local D1 grants, cross-organization isolation, snapshot and unlink', {timeout:120000}, async t => {
  const {readPanel,changeGrant} = await import('../functions/_lib/roadmap-panel.js');
  const {db,setup,organization} = await fixture(t);
  for (const file of ['0011_roadmap_gantt','0047_roadmap_strategy','0048_roadmap_panel']) {
    await setup(read('migrations/'+file+'.sql'));
  }
  const a = await organization(), b = await organization();
  const env = {...enabled(db),APP_ENV:'local',ROADMAP_STRATEGY_V1:'true'};
  const token = id => 'synthetic-panel-'+id;
  for (const id of [1,a.manager]) {
    await db.prepare("INSERT INTO sessions(token_hash,user_id,active_organization_id,expires_at) VALUES(?,?,?,'2099-01-01T00:00:00Z')")
      .bind(createHash('sha256').update(token(id)).digest('hex'),id,a.id).run();
  }
  await db.prepare("INSERT INTO organization_users(user_id,organization_id,access_level) VALUES(?,?,'viewer')").bind(a.manager,b.id).run();
  for (const org of [a,b]) {
    await db.prepare("INSERT INTO organization_roadmaps(organization_id,name,start_date,end_date,created_by) VALUES(?,?,'2026-01-01','2026-12-31',1)")
      .bind(org.id,'Plan '+org.id).run();
  }
  const ctx = id => ({env,request:new Request('https://local.invalid/api/roadmap-panel',{headers:{Cookie:'maono_session='+token(id)}})});
  const grant = {action:'grant',userId:a.manager,org:a.id,membership:a.membership,version:0};
  const race = await Promise.allSettled([changeGrant(ctx(1),grant),changeGrant(ctx(1),grant)]);
  assert.equal(race.filter(r=>r.status==='fulfilled').length,1,JSON.stringify(race));
  const panel = () => readPanel(ctx(a.manager),'admin');
  assert.deepEqual((await panel()).rows.map(r=>r.org),[a.id]);
  await db.prepare('UPDATE organizations SET active=0 WHERE id=?').bind(a.id).run();
  assert.equal((await panel()).rows[0].active,0);
  await db.prepare('DELETE FROM organization_users WHERE id=?').bind(a.membership).run();
  await assert.rejects(panel(),{code:'PANEL_FORBIDDEN'});
  assert.equal(await db.prepare('SELECT count(*) AS n FROM roadmap_panel_events').first('n'),2);
  assert.deepEqual((await db.prepare('PRAGMA foreign_key_check').all()).results,[]);
  assert.equal(await db.prepare('PRAGMA quick_check').first('quick_check'),'ok');
});
