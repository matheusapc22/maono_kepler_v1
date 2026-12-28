import assert from 'node:assert/strict';
import test from 'node:test';
import { getAccessGovernanceCapabilities } from '../functions/_lib/access-governance.js';
import { onRequestGet } from '../functions/api/organizations/[id]/users.js';
import { onRequestPost } from '../functions/api/organizations/[id]/users/[userId]/permissions.js';
import { onRequestDelete } from '../functions/api/organizations/[id]/users/[userId]/permissions/[permission].js';
import { roadmapStrategyEditFixture } from './helpers/roadmap-strategy-edit-fixture.mjs';

const permission = 'roadmap.strategy.edit';

function setup(t) {
  const f = roadmapStrategyEditFixture(t);
  f.db.exec("INSERT INTO organization_users(user_id, organization_id, access_level) VALUES (6,2,'viewer')");
  async function change({ org = 1, user = 6, actor = 1, grant = true } = {}) {
    const url = `https://local.invalid/api/organizations/${org}/users/${user}/permissions`;
    const request = new Request(grant ? url : url + '/' + permission, {
      method: grant ? 'POST' : 'DELETE',
      headers: { ...f.headers(actor), Origin: 'https://local.invalid', 'Content-Type': 'application/json' },
      body: grant ? JSON.stringify({ permission }) : undefined,
    });
    const handler = grant ? onRequestPost : onRequestDelete;
    const response = await handler({ env: f.env, request, params: { id: String(org), userId: String(user), permission } });
    return response.status;
  }
  async function listed(org = 1) {
    const request = new Request(`https://local.invalid/api/organizations/${org}/users`, { headers: f.headers(1) });
    const response = await onRequestGet({ env: f.env, request, params: { id: String(org) } });
    const result = await response.json();
    assert.equal(response.status, 200, JSON.stringify(result));
    return result.users.find(person => person.id === 6).permissions;
  }
  const granted = async org => (await listed(org)).includes(permission);
  const capabilities = () => getAccessGovernanceCapabilities(f.env, 1, f.actor);
  return { ...f, change, granted, listed, capabilities };
}

test('E1-B: explicit per-organization grant and revoke through the existing Super Admin routes', async t => {
  const f = setup(t);
  assert.ok((await f.capabilities()).grantPermissions.includes(permission));
  assert.equal(await f.change(), 201);
  assert.equal(await f.granted(1), true);
  assert.equal(await f.granted(2), false);
  assert.equal((await f.edit({ user: 6 })).status, 200);
  assert.equal(await f.change({ org: 2 }), 201);
  f.db.exec("INSERT INTO user_permissions (user_id, organization_id, permission) VALUES(6,1,'roadmap.strategy.edit')");
  assert.equal(await f.change({ grant: false }), 200);
  assert.equal(await f.granted(1), false);
  assert.ok([403,404].includes((await f.edit({ user: 6 })).status));
  assert.equal(await f.granted(2), true);
  f.db.exec('UPDATE sessions SET active_organization_id=2 WHERE user_id=6');
  assert.equal((await f.edit({ user: 6, org: 2, plan: 20 })).status, 200);
  const log = f.db.prepare("SELECT action, details FROM audit_logs WHERE user_id=1 AND action LIKE 'permission.%' ORDER BY id").all();
  assert.deepEqual(log.map(row => [row.action, JSON.parse(row.details).organizationId]),
    [['permission.grant', 1], ['permission.grant', 2], ['permission.revoke', 1]]);
});

test('E1-B: strategy grants require opt-in, Super Admin, active linked Admin and no explicit denial', async t => {
  const f = setup(t);
  for (const flag of ['ROADMAP_GOVERNANCE_V1','ROADMAP_STRATEGY_V1','ROADMAP_STRATEGY_EDIT_V1']) {
    delete f.env[flag];
    assert.equal((await f.capabilities()).grantPermissions.includes(permission), false);
    assert.equal(await f.change(), 403);
    f.env[flag] = 'true';
  }
  for (const invalid of [{ actor: 5 }, { user: 1 }, { user: 8 }, { user: 7 }, { user: 2, org: 2 }]) {
    assert.ok([403,404].includes(await f.change(invalid)));
  }
  f.db.prepare('INSERT INTO user_permission_denials(user_id,organization_id,permission) VALUES (6,1,?)').run(permission);
  assert.equal(await f.change(), 409);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM user_permission_denials WHERE user_id=6').get().n, 1);
  assert.equal(await f.granted(1), false);
});

test('E1-B: a failed access receipt rolls the grant or revocation back', async t => {
  const f = setup(t);
  f.db.exec("CREATE TRIGGER omit_grant BEFORE INSERT ON audit_logs BEGIN SELECT RAISE(IGNORE); END");
  assert.equal(await f.change(), 409);
  assert.equal(await f.granted(1), false);
  f.db.exec('DROP TRIGGER omit_grant');
  assert.equal(await f.change(), 201);
  f.db.exec("CREATE TRIGGER omit_revoke BEFORE INSERT ON audit_logs BEGIN SELECT RAISE(IGNORE); END");
  assert.equal(await f.change({ grant: false }), 409);
  assert.equal(await f.granted(1), true);
});

test('E1-B: the users route excludes project, inactive and expired strategy grants and preserves other codes', async t => {
  const f = setup(t);
  f.db.exec(`
    INSERT INTO projects(id,organization_id,name,slug,dropbox_root_path) VALUES(77,1,'Fictício','synthetic-access','/offline/77');
    INSERT INTO user_permissions(user_id,organization_id,project_id,permission,active,expires_at) VALUES
      (6,1,77,'roadmap.strategy.edit',1,NULL),
      (6,1,NULL,'roadmap.strategy.edit',0,NULL),
      (6,1,NULL,'roadmap.strategy.edit',1,'2000-01-01T00:00:00Z'),
      (6,1,NULL,'document.upload',1,NULL);`);
  const other = await f.listed();
  assert.ok(other.includes('document.upload'));
  assert.ok(!other.includes(permission));
  assert.equal(await f.change(), 201);
  assert.deepEqual(await f.listed(), [...other, permission].sort());
  delete f.env.ROADMAP_STRATEGY_EDIT_V1;
  assert.deepEqual(await f.listed(), other);
  assert.equal(await f.change({ grant: false }), 403);
  f.env.ROADMAP_STRATEGY_EDIT_V1 = 'true';
  assert.equal(await f.change({ grant: false }), 200);
  assert.deepEqual(await f.listed(), other);
  assert.equal(f.db.prepare('SELECT active FROM user_permissions WHERE project_id=77').get().active, 1);
});

test('E1-B: the generic permission writer rejects strategy codes before any mutation', async t => {
  const f = setup(t);
  const { grantOrganizationPermission, revokeOrganizationPermission } = await import('../functions/_lib/organizations.js');
  for (const write of [grantOrganizationPermission, revokeOrganizationPermission]) {
    await assert.rejects(write(f.env, 1, 6, permission, f.actor), {code: 'UNKNOWN_PERMISSION'});
  }
  assert.equal(await f.granted(1), false);
});
