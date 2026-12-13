import assert from 'node:assert/strict';
import test from 'node:test';
import { panelFixture } from './helpers/roadmap-panel-fixture.mjs';
import { onRequest as horizon } from '../functions/api/organizations/[id]/roadmaps/[roadmapId]/horizon.js';

test('P1-01 limits search, choices, totals, filters, details and history to the intersection', async (t) => {
  const f = panelFixture(t);
  assert.equal((await f.callPanel()).status, 403); // legacy permission is not a grant
  await f.change(1);
  const { data } = await f.callPanel(6, 'detail=10');
  assert.equal(data.total, 2);
  assert.equal(data.detail.events[0].reason, 'Histórico Alfa');
  assert.equal(data.rows[0].overdue, 1);
  assert.equal(data.rows[0].nowCount, 1);
  assert.doesNotMatch(JSON.stringify(data), /Beta|private-source|private-summary|payload_hash|cmd10/);
  for (const query of ['search=Beta', 'org=2', 'plan=20', 'managerId=7', 'from=2030-01-01']) {
    const result = await f.callPanel(6, query);
    assert.equal(result.data.total, 0);
    assert.doesNotMatch(JSON.stringify(result), /Beta/);
  }
  for (const query of ['detail=20', 'org=2&detail=10', 'detail=20&history=21'])
    assert.equal((await f.callPanel(6, query)).status, 404);
  for (const query of ['org=1&org=2', 'cursor=20', 'history=1', 'page=-1', 'detail=0', 'to=2030-02-31'])
    assert.equal((await f.callPanel(6, query)).status, 400);
});

test('P1-02 pause keeps authorized reads, revoke and unlink remove only that scope', async (t) => {
  const f = panelFixture(t);
  await f.change(1);
  await f.change(2);
  f.db.exec('UPDATE organizations SET active=0 WHERE id=1');
  const { data } = await f.callPanel(6, 'detail=10');
  assert.equal(data.total, 3);
  assert.equal(data.detail.active, 0);
  assert.equal((await f.callPanel(1, '', 'admin/')).data.total, 3);
  await f.change(1, 'revoke');
  assert.equal((await f.callPanel(6, 'detail=10')).status, 404);
  assert.equal((await f.callPanel()).data.total, 1);
  f.db.exec('DELETE FROM organization_users WHERE organization_id=2 AND user_id=6');
  assert.equal((await f.callPanel(6, 'scope=1')).data.available, false);
  assert.equal((await f.callPanel()).status, 403);
  assert.deepEqual(
    f.db
      .prepare('SELECT action FROM roadmap_panel_events ORDER BY id')
      .all()
      .map((r) => r.action),
    ['grant', 'grant', 'revoke', 'invalidate'],
  );
});

test('P1-03 only Super Admin can administer access, no mixed route, stale write or audit mutation', async (t) => {
  const f = panelFixture(t);
  const body = await f.change(1);
  assert.equal((await f.callPanel(6, '', 'access', body)).status, 403);
  assert.equal((await f.callPanel(6, 'org=1', 'access')).status, 403);
  assert.equal((await f.callPanel(6, '', 'admin/')).status, 403);
  assert.equal((await f.callPanel(1)).status, 403);
  assert.equal((await f.callPanel(6, '', '', body)).status, 405);
  assert.equal((await f.callPanel(1, '', 'admin/', body)).status, 405);
  assert.equal((await f.callPanel(1, '', 'access', body)).status, 409);
  assert.equal((await f.callPanel(1, '', 'access', { ...body, org: 2 })).status, 409);
  assert.throws(() => f.db.exec('DELETE FROM roadmap_panel_events'), /IMMUTABLE/);
  f.db.exec('UPDATE users SET active=0 WHERE id=6; UPDATE users SET active=1 WHERE id=6');
  assert.equal((await f.callPanel()).status, 403);
  assert.equal(f.db.prepare('PRAGMA quick_check').get().quick_check, 'ok');
  assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(), []);
});

test('P1 does not imply editing or horizon authority, manager and editor do not inherit P1', async (t) => {
  const f = panelFixture(t);
  assert.equal((await f.nominate()).status, 200);
  assert.equal((await f.callPanel(5)).status, 403);
  await f.change(1);
  assert.ok([403, 404].includes((await f.edit({ user: 6 })).status));
  f.env.ROADMAP_HORIZON_V1 = 'true';
  const request = new Request('https://local.invalid/api/organizations/1/roadmaps/10/horizon', {
    headers: f.headers(6),
  });
  assert.ok(
    [403, 404].includes(
      (await horizon({ env: f.env, request, params: { id: '1', roadmapId: '10' } })).status,
    ),
  );
  await f.change(1, 'grant', 5);
  await f.change(1, 'revoke', 5);
  assert.equal(f.state().manager_user_id, 5);
  assert.equal((await f.edit({ user: 5 })).status, 200);
});

test('revocation immediately before the D1 snapshot cannot return previously authorized data', async (t) => {
  let remove = false;
  const f = panelFixture(t, {
    beforeBatch({ db }) {
      if (remove) db.exec('DELETE FROM organization_users WHERE user_id=6 AND organization_id=1');
    },
  });
  await f.change(1);
  await f.change(2);
  remove = true;
  const result = await f.callPanel();
  assert.equal(result.data.total, 1);
  assert.doesNotMatch(JSON.stringify(result), /Alfa/);
});

test('P1: invalidation survives a new membership, demotion and restoration of the account', async (t) => {
  const f = panelFixture(t);
  const old = await f.change(1);
  f.db.exec(`DELETE FROM organization_users WHERE organization_id=1 AND user_id=6;
    INSERT INTO organization_users(organization_id,user_id,access_level) VALUES(1,6,'viewer')`);
  assert.equal((await f.callPanel()).status, 403);
  assert.equal((await f.callPanel(1, '', 'access', old)).status, 409);
  await f.change(1);
  f.db.exec("UPDATE users SET role='viewer' WHERE id=6; UPDATE users SET role='admin' WHERE id=6");
  assert.equal((await f.callPanel()).status, 403);
  await f.change(1);
  f.db.exec('DELETE FROM sessions WHERE user_id=6');
  assert.equal((await f.callPanel()).status, 401);
});

test('P1: independent reads work without editing, respect fallback, pagination and G1/E1 prerequisites', async (t) => {
  const f = panelFixture(t);
  await f.change(1);
  delete f.env.ROADMAP_STRATEGY_EDIT_V1;
  assert.equal((await f.callPanel(6, 'managerId=fallback')).data.total, 2);
  assert.equal((await f.nominate()).status, 200);
  assert.equal((await f.callPanel(6, 'managerId=fallback')).data.total, 0);
  assert.equal((await f.callPanel(6, 'managerId=5')).data.total, 2);
  assert.equal((await f.callPanel(6, 'page=2')).data.rows.length, 0);
  for (const name of ['ROADMAP_GOVERNANCE_V1', 'ROADMAP_STRATEGY_V1']) {
    delete f.env[name];
    assert.equal((await f.callPanel()).status, 503);
    f.env[name] = 'true';
  }
  f.db.exec('DROP TRIGGER roadmap_panel_unlink');
  assert.equal((await f.callPanel()).status, 503);
});
