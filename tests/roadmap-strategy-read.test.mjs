import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { onRequest } from '../functions/api/organizations/[id]/roadmaps/[roadmapId]/strategy.js';
import { onRequest as gantt } from '../functions/api/organizations/[id]/roadmaps/[roadmapId].js';
import { roadmapGovernanceFixture } from './helpers/roadmap-governance-fixture.mjs';

const sql = name => readFileSync(new URL('../migrations/' + name, import.meta.url), 'utf8');
const schema = sql('0047_roadmap_strategy.sql');

function fixture(t, hooks) {
  const f = roadmapGovernanceFixture(t, hooks);
  f.env.ROADMAP_STRATEGY_V1 = 'true';
  f.db.exec(sql('0011_roadmap_gantt.sql'));
  f.db.exec(`
    INSERT INTO organization_roadmaps(id,organization_id,name,start_date,end_date,created_by) VALUES
      (10,1,'Alfa','2026-01-01','2026-12-31',1),(11,1,'Outro plano','2026-01-01','2026-12-31',1),
      (20,2,'Beta','2026-01-01','2026-12-31',1),(12,1,'Legado','2026-01-01','2026-12-31',1);
    INSERT INTO roadmap_phases(id,organization_id,roadmap_id,name)
      SELECT id,organization_id,id,name FROM organization_roadmaps;
    INSERT INTO roadmap_tasks(id,organization_id,roadmap_id,phase_id,title,start_date,end_date,created_by)
      SELECT id,organization_id,id,id,name,start_date,end_date,1 FROM organization_roadmaps;`);
  f.callStrategy = async (query = '', { user = 5, org = 1, plan = 10, method = 'GET', handler = onRequest } = {}) => {
    const request = new Request(`https://local.invalid/api/organizations/${org}/roadmaps/${plan}`
      + (handler === onRequest ? '/strategy?' + query : ''), { method, headers: user ? f.headers(user) : {} });
    const response = await handler({ request, params: { id: String(org), roadmapId: String(plan) }, env: f.env });
    if (handler === onRequest) assert.equal(response.headers.get('Cache-Control'), 'private, no-store');
    return { status: response.status, body: await response.json() };
  };
  return f;
}

function seeded(t, hooks) {
  const f = fixture(t, hooks);
  f.db.exec(schema);
  f.db.exec(`
    INSERT INTO roadmap_objectives(id,organization_id,roadmap_id,title,version)
      SELECT id,organization_id,id,name,8 FROM organization_roadmaps WHERE id<>12;
    INSERT INTO roadmap_initiatives(id,organization_id,roadmap_id,objective_id,title,version)
      SELECT id,organization_id,id,id,name,9 FROM organization_roadmaps WHERE id<>12;
    INSERT INTO roadmap_initiatives(id,organization_id,roadmap_id,objective_id,title)
      VALUES(99,1,10,10,'Mais uma');
    INSERT INTO roadmap_initiative_tasks(organization_id,roadmap_id,initiative_id,task_id,is_primary)
      SELECT organization_id,id,id,id,1 FROM organization_roadmaps WHERE id<>12;
    INSERT INTO roadmap_evidence(id,organization_id,roadmap_id,initiative_id,source_ref,observed_on,summary,author_id,version)
      SELECT id,organization_id,id,id,'private-source','2026-01-01','private-summary',1,7
      FROM organization_roadmaps WHERE id<>12;
    INSERT INTO roadmap_horizon_events(id,organization_id,roadmap_id,initiative_id,actor_id,decision_mode,
      after_horizon,reason,next_review_on,governance_version,operational_epoch,initiative_version,command_key,payload_hash,evidence_id)
      SELECT id,organization_id,id,id,1,'fallback','now',name,'2026-02-01',0,0,9,'private-key-'||id,'private-hash',id
      FROM organization_roadmaps WHERE id<>12;`);
  return f;
}

async function get(f, query = '', options) {
  const { status, body } = await f.callStrategy(query, options);
  assert.equal(status, 200, JSON.stringify(body));
  assert.equal(body.readOnly, true);
  assert.doesNotMatch(JSON.stringify(body), /private-|@example|@offline|membership|actor_id|active_organization_id|payload_hash|source_ref|summary/);
  return body;
}

async function absent(f, query, options) {
  const result = await f.callStrategy(query, options);
  assert.equal(result.status, 404);
  assert.deepEqual(result.body, { ok: false, code: 'STRATEGY_NOT_FOUND', error: 'Recurso não encontrado.' });
}

test('E1-A: authenticated, opt-in only, fails closed on missing schema, guard, index or G1', async t => {
  const f = fixture(t);
  assert.equal((await f.callStrategy('', { user: 0 })).status, 401);
  assert.equal((await f.callStrategy('', { user: 8 })).status, 401);
  const unavailable = async code => {
    const r = await f.callStrategy();
    assert.equal(r.status, 503);
    assert.equal(r.body.code, code);
  };
  delete f.env.ROADMAP_STRATEGY_V1;
  await unavailable('STRATEGY_DISABLED');
  f.env.ROADMAP_STRATEGY_V1 = 'true';
  await unavailable('STRATEGY_SCHEMA_REQUIRED');
  f.db.exec(schema);
  delete f.env.ROADMAP_GOVERNANCE_V1;
  await unavailable('ROADMAP_GOVERNANCE_DISABLED');
  f.env.ROADMAP_GOVERNANCE_V1 = 'true';
  for (const object of ['TRIGGER roadmap_evidence_delete_guard', 'INDEX idx_strategy_one_primary']) {
    f.db.exec('SAVEPOINT partial; DROP ' + object);
    await unavailable('STRATEGY_SCHEMA_REQUIRED');
    f.db.exec('ROLLBACK TO partial; RELEASE partial');
  }
  f.db.exec('DROP TRIGGER roadmap_governance_journal');
  await unavailable('ROADMAP_GOVERNANCE_SCHEMA_REQUIRED');
});

test('E1-A: scope is applied to lists, titles, totals, direct IDs and every child projection', async t => {
  const f = seeded(t);
  assert.equal((await get(f)).total, 2);
  assert.equal((await get(f, 'search=ALFA')).total, 1);
  for (const needle of ['Beta', 'Outro+plano', '%25', '_']) {
    const page = await get(f, 'search=' + needle);
    assert.equal(page.total, 0);
    assert.deepEqual(page.items, []);
  }
  const empty = await get(f, '', { plan: 12 });
  assert.equal(empty.total, 0);
  assert.deepEqual(empty.items, []);
  assert.equal((await get(f, 'objectiveId=10')).total, 2);
  await absent(f, 'objectiveId=11');
  await absent(f, 'objectiveId=20');
  for (const resource of ['objectives', 'initiatives', 'evidence', 'tasks', 'history']) {
    const child = ['evidence', 'tasks', 'history'].includes(resource);
    const base = 'resource=' + resource;
    const query = base + (child ? '&initiativeId=10' : '');
    const result = await get(f, query + '&id=10');
    assert.equal(result.total, 1);
    assert.equal(result.items[0].id, 10);
    assert.doesNotMatch(JSON.stringify(result), /Beta|Outro plano/);
    if (resource === 'tasks') assert.equal(result.items[0].isPrimary, true);
    if (resource === 'history') assert.equal(result.items[0].reason, 'Alfa');
    for (const id of [11, 20, 300]) {
      await absent(f, query + '&id=' + id);
      if (child) await absent(f, base + '&initiativeId=' + id);
    }
  }
  await absent(f, '', { user: 7 });
  await absent(f, '', { org: 2, plan: 20 });
  await absent(f, '', { user: 1, org: 2, plan: 10 });
  for (const user of [1, 7]) {
    const own = await get(f, '', { org: 2, plan: 20, user });
    assert.equal(own.total, 1);
    assert.equal(own.items[0].title, 'Beta');
  }
  f.db.exec("UPDATE organization_roadmaps SET status='archived' WHERE id=10");
  await absent(f, '', { user: 1 });
});

test('E1-A: cursors never grant access and cannot cross users, filters, resources, cycles or Roadmaps', async t => {
  const f = seeded(t);
  const first = await get(f, 'limit=1');
  assert.equal(first.items[0].id, 99);
  const next = 'limit=1&cursor=' + first.nextCursor;
  const second = await get(f, next);
  assert.equal(second.items[0].id, 10);
  assert.equal(second.total, 2);
  assert.equal(second.nextCursor, null);
  for (const opt of [{ plan: 11 }, { user: 6 }]) assert.equal((await f.callStrategy(next, opt)).status, 400);
  for (const q of [next + '&search=alfa', next + '&resource=objectives', next + '&id=10', 'id=1&id=2',
    'resource=constructor', 'limit=51', 'organizationId=2', 'resource=history', 'id=1e1', 'cursor=bad']) {
    assert.equal((await f.callStrategy(q)).status, 400, q);
  }
  f.db.exec('UPDATE organizations SET active=0 WHERE id=1; UPDATE organizations SET active=1 WHERE id=1');
  assert.equal((await f.callStrategy(next)).status, 400);
  f.db.exec('DELETE FROM organization_users WHERE user_id=5');
  await absent(f, next);
});

test('E1-A: paused strategy remains readable for authorized users only, with no writes even as Super Admin', async t => {
  const f = seeded(t);
  assert.equal((await f.nominate()).status, 200);
  const before = await get(f, 'id=10');
  assert.equal(before.governanceVersion, 1);
  assert.equal(before.items[0].version, 9);
  assert.equal((await get(f, 'resource=objectives')).items[0].version, 8);
  assert.equal((await get(f, 'resource=evidence&initiativeId=10')).items[0].version, 7);
  assert.equal(before.organizationActive, true);
  f.db.exec(`UPDATE organizations SET active=0 WHERE id=1;
    UPDATE sessions SET active_organization_id=NULL WHERE user_id=5;`);
  const changes = () => f.db.prepare('SELECT total_changes() AS n').get().n;
  const start = changes();
  for (const user of [1, 5, 6]) {
    const paused = await get(f, 'id=10', { user });
    assert.equal(paused.organizationActive, false);
    assert.equal(paused.operationalEpoch, before.operationalEpoch + 1);
    assert.deepEqual(paused.items, before.items);
    for (const method of ['POST', 'DELETE', 'PUT', 'PATCH']) {
      assert.equal((await f.callStrategy('id=10', { user, method })).status, 405);
    }
    assert.equal((await f.callStrategy('', { user, handler: gantt })).status, 403);
  }
  await absent(f, '', { user: 7 });
  assert.equal(changes(), start);
  assert.equal(f.state().manager_user_id, 5);
  f.db.exec('UPDATE organizations SET active=1 WHERE id=1');
  await absent(f, '', { user: 5 }); // Reactivated scope must be selected again.
  f.db.exec('UPDATE sessions SET active_organization_id=1 WHERE user_id=5');
  assert.equal((await get(f)).operationalEpoch, before.operationalEpoch + 2);
  assert.equal(f.state().manager_user_id, 5);
});

for (const paused of [false, true]) {
  for (const [user, accountRole, levelA, levelB] of [
    [5, 'editor', 'viewer', 'editor'],
    [6, 'viewer', 'editor', 'viewer'],
  ]) {
    test(`E1-A: membership in ${paused ? 'paused' : 'active'} A is ${levelA} despite ${accountRole} account and ${levelB} in B`, async t => {
      const f = seeded(t);
      f.db.exec("DELETE FROM role_permissions WHERE role='viewer' AND permission='roadmap.view'");
      f.db.prepare('UPDATE users SET role=? WHERE id=?').run(accountRole, user);
      f.db.prepare('UPDATE organization_users SET access_level=? WHERE organization_id=1 AND user_id=?').run(levelA, user);
      f.db.prepare('INSERT INTO organization_users(organization_id,user_id,access_level) VALUES(2,?,?)').run(user, levelB);
      f.db.prepare('UPDATE sessions SET active_organization_id=2 WHERE user_id=?').run(user);
      const b = { user, org: 2, plan: 20 };
      if (levelB === 'viewer') await absent(f, '', b);
      else assert.deepEqual((await get(f, '', b)).items.map(row => row.id), [20]);

      // While A is paused the session stays on B, whose access is the opposite.
      if (paused) f.db.exec('UPDATE organizations SET active=0 WHERE id=1');
      else f.db.prepare('UPDATE sessions SET active_organization_id=1 WHERE user_id=?').run(user);
      if (levelA === 'viewer') {
        for (const q of ['', 'search=Alfa', 'id=10', 'resource=history&initiativeId=10']) await absent(f, q, { user });
      } else {
        const page = await get(f, '', { user });
        assert.equal(page.organizationActive, !paused);
        assert.equal(page.total, 2);
        assert.deepEqual(page.items.map(row => row.id), [99, 10]);
        await absent(f, 'id=20', { user });
        f.db.exec("DELETE FROM role_permissions WHERE role='editor' AND permission='roadmap.view'");
        await absent(f, '', { user });
      }
    });
  }
}

test('E1-A: only a local owner or an administrative account has native access without a grant', async t => {
  const f = seeded(t);
  f.db.exec("DELETE FROM role_permissions WHERE permission='roadmap.view'");
  for (const active of [1, 0]) {
    f.db.prepare('UPDATE organizations SET active=? WHERE id=1').run(active);
    assert.equal((await get(f, '', { user: 5 })).total, 2); // Admin with viewer membership.
    assert.equal((await get(f, '', { user: 1, org: 2, plan: 20 })).total, 1); // Super Admin without membership.
    for (const role of ['owner', 'client']) {
      f.db.prepare('UPDATE users SET role=? WHERE id=6').run(role);
      for (const level of ['viewer', 'editor', '', 'invalid', 'admin', 'super_admin']) {
        f.db.prepare('UPDATE organization_users SET access_level=? WHERE user_id=6 AND organization_id=1').run(level);
        await absent(f, '', { user: 6 });
      }
    }
    f.db.exec("UPDATE users SET role='viewer' WHERE id=6");
    for (const level of ['owner', 'client']) {
      f.db.prepare('UPDATE organization_users SET access_level=? WHERE user_id=6 AND organization_id=1').run(level);
      assert.equal((await get(f, '', { user: 6 })).total, 2);
    }
  }
});

test('E1-A: pagination follows the effective membership level on every read', async t => {
  const f = seeded(t);
  f.db.exec("UPDATE users SET role='viewer' WHERE id=6");
  const cursor = (await get(f, 'limit=1', { user: 6 })).nextCursor;
  const next = 'limit=1&cursor=' + cursor;
  f.db.exec("UPDATE users SET role='owner' WHERE id=6");
  assert.equal((await get(f, next, { user: 6 })).items[0].id, 10);
  f.db.exec("UPDATE organization_users SET access_level='viewer' WHERE user_id=6 AND organization_id=1");
  assert.equal((await f.callStrategy(next, { user: 6 })).status, 400);
  assert.equal((await get(f, '', { user: 6 })).total, 2);
  f.db.exec("DELETE FROM role_permissions WHERE role='viewer' AND permission='roadmap.view'");
  await absent(f, next, { user: 6 });
});

test('E1-A: nomination or management rights never override a denial, an expired grant or a missing membership', async t => {
  const f = seeded(t);
  await f.nominate();
  f.db.exec(`INSERT INTO user_permission_denials(user_id,organization_id,permission) VALUES(5,1,'roadmap.view');
    UPDATE users SET role='viewer' WHERE id=6;
    UPDATE organization_users SET access_level='viewer' WHERE user_id=6 AND organization_id=1;
    DELETE FROM role_permissions WHERE role='viewer' AND permission='roadmap.view';
    INSERT INTO user_permissions(user_id,organization_id,permission,expires_at)
      VALUES(6,1,'roadmap.manage',NULL),(6,1,'roadmap.view','2001-01-01'),(6,2,'roadmap.view',NULL);`);
  await absent(f, '');
  await absent(f, '', { user: 6 });
  f.db.exec('UPDATE organizations SET active=0 WHERE id=1');
  await absent(f, '');
  f.db.exec("UPDATE user_permissions SET expires_at='2099-01-01' WHERE user_id=6 AND organization_id=1");
  assert.equal((await get(f, '', { user: 6 })).total, 2);
  f.db.exec("INSERT INTO user_permission_denials(user_id,organization_id,permission) VALUES(6,1,'roadmap.view')");
  await absent(f, '', { user: 6 });
  f.db.exec('DELETE FROM user_permission_denials WHERE user_id=6');
  f.db.exec('DELETE FROM organization_users WHERE user_id=6');
  await absent(f, '', { user: 6 });
});

for (const change of [
  'DELETE FROM sessions WHERE user_id=5',
  'UPDATE users SET active=0 WHERE id=5',
  'DELETE FROM organization_users WHERE user_id=5',
  "INSERT INTO user_permission_denials(user_id,organization_id,permission) VALUES(5,1,'roadmap.view')",
  'UPDATE sessions SET active_organization_id=2 WHERE user_id=5',
]) {
  test('E1-A: recheck in the final SQL snapshot after ' + change.split(' ').slice(0,3).join(' '), async t => {
    let changed = false;
    const f = seeded(t, { beforeSql({ db, sql }) {
      if (!changed && sql.includes('WITH scope AS')) { changed = true; db.exec(change); }
    } });
    await absent(f, 'id=10');
    assert.equal(changed, true);
  });
}

test('E1-A: role grants and explicit denials are checked on every read, including while paused', async t => {
  const f = seeded(t);
  for (const role of ['viewer', 'editor', 'owner', 'client', 'admin']) {
    f.db.prepare('UPDATE users SET role=? WHERE id=6').run(role);
    f.db.prepare('UPDATE organization_users SET access_level=? WHERE user_id=6 AND organization_id=1')
      .run(role === 'admin' ? 'viewer' : role);
    assert.equal((await get(f, '', { user: 6 })).total, 2);
    f.db.exec('UPDATE organizations SET active=0 WHERE id=1');
    assert.equal((await get(f, '', { user: 6 })).organizationActive, false);
    f.db.exec("INSERT INTO user_permission_denials(user_id,organization_id,permission) VALUES(6,1,'roadmap.view')");
    await absent(f, '', { user: 6 });
    f.db.exec('UPDATE organizations SET active=1 WHERE id=1');
    await absent(f, '', { user: 6 });
    f.db.exec('DELETE FROM user_permission_denials WHERE user_id=6');
  }
});

test('E1-A: a deletion claim closes reads even to Super Admin without hiding other organizations', async t => {
  const f = seeded(t);
  f.db.exec(`INSERT INTO organization_deletions(id,organization_id,actor_id,idempotency_key,requested_version,name,slug,path)
    VALUES('synthetic',1,1,'local-claim',1,'Offline A','offline-a','/offline/a')`);
  for (const user of [1, 5]) await absent(f, 'resource=history&initiativeId=10', { user });
  assert.equal((await get(f, '', { org: 2, plan: 20, user: 1 })).total, 1);
});
