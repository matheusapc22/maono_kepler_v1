import assert from 'node:assert/strict';
import test from 'node:test';
import { adminUsersFixture } from './helpers/admin-users-sqlite.mjs';
import { persistenceFixture } from './helpers/project-persistence-fixture.mjs';
import { onRequest as globalUser } from '../functions/api/admin/users/[id].js';
import { onRequest as organizationUser } from '../functions/api/organizations/[id]/users/[userId].js';
import { onRequest as membershipByUser } from '../functions/api/admin/users/[id]/organizations/[organizationId].js';
import { onRequest as membershipById } from '../functions/api/admin/organization-users/[id].js';
import { onRequest as legacyAssignment } from '../functions/api/admin/organizations/[id]/users.js';
import { onRequest as legacyOrganization } from '../functions/api/admin/organizations/[id].js';
import { onRequest as syncDropbox } from '../functions/api/admin/organizations/sync-dropbox.js';
import { onRequest as management } from '../functions/api/admin/organization-management/[[path]].js';
import { updateOrganizationLifecycle } from '../functions/_lib/organization-lifecycle.js';
import { mutateRoadmapGovernance, resolveStrategyCapabilities, horizonMutationGuard } from '../functions/_lib/roadmap-governance.js';

// These are the existing account/membership/lifecycle handlers against the full
// canonical schema. Only D1's local adapter and the external Dropbox provider are
// simulated; no test simulates an invalidation or an operational revision.
const actor = { id: 1, role: 'super_admin' };
const state = (f, org = 1) => ({ ...f.db.prepare('SELECT * FROM roadmap_governance WHERE organization_id=?').get(org) });
const events = (f, org = 1) => f.db.prepare('SELECT * FROM roadmap_governance_events WHERE organization_id=? ORDER BY id').all(org).map(row => ({ ...row }));
async function nominate(f, org = 1, userId = 2) {
  return mutateRoadmapGovernance(f.env, org, actor, crypto.randomUUID(), {
    action: 'appoint', userId, version: state(f, org).version, reason: 'Nomeação expressa para ensaio de integração.',
  });
}
async function fixture(t) {
  const f = await adminUsersFixture(t);
  f.env.ROADMAP_GOVERNANCE_V1 = 'true';
  f.db.exec("UPDATE users SET role='admin',name='Gestor sintético' WHERE id=2");
  await nominate(f);
  return f;
}
const callGlobal = (f, body, method = 'PATCH') => globalUser({ env: f.env, request: f.request(method, body), params: { id: '2' } });
const callOrganization = (f, body, method = 'PATCH') => organizationUser({ env: f.env, request: f.request(method, body), params: { id: '1', userId: '2' } });
const callMembership = (f, method, body) => membershipByUser({ env: f.env, request: f.request(method, body), params: { id: '2', organizationId: '1' } });
async function expectStatus(responsePromise, status) {
  const response = await responsePromise;
  assert.equal(response.status, status, await response.text());
}
async function assertDurableLoss(f, restore) {
  await restore();
  // First governance/capability read occurs only after the eligibility returns.
  assert.equal(state(f).manager_user_id, null);
  assert.equal(state(f).version, 2);
  assert.equal(events(f).filter(event => event.action === 'invalidate').length, 1);
  assert.equal((await resolveStrategyCapabilities(f.env, 1, { id: 2 })).canDecideHorizon, false);
  assert.equal((await resolveStrategyCapabilities(f.env, 1, actor)).canDecideHorizon, true);
  assert.equal(events(f).length, 2);
  await nominate(f);
  assert.equal((await resolveStrategyCapabilities(f.env, 1, { id: 2 })).canDecideHorizon, true);
  assert.equal(events(f).length, 3);
}

for (const [name, call] of [['global', callGlobal], ['organization', callOrganization]]) {
  for (const [kind, loss, restore] of [
    ['role', { role: 'viewer' }, { role: 'admin' }],
    ['active', { active: false }, { active: true }],
  ]) test(`${name} ${kind} writer: loss and return without governance read needs a new nomination`, async t => {
    const f = await fixture(t);
    await expectStatus(call(f, loss), 200);
    await assertDurableLoss(f, () => expectStatus(call(f, restore), 200));
  });
  test(`${name} password branch cannot preserve an ineligible manager`, async t => {
    const f = await fixture(t);
    await expectStatus(call(f, { role: 'viewer', password: 'synthetic-safe-new-password' }), 200);
    await assertDurableLoss(f, () => expectStatus(call(f, { role: 'admin' }), 200));
  });
}

const removalRoutes = {
  'user/organization': f => callMembership(f, 'DELETE'),
  'legacy membership ID': f => membershipById({ env: f.env, request: f.request('DELETE'), params: { id: '2' } }),
  'organization user': f => callOrganization(f, undefined, 'DELETE'),
};
for (const [name, remove] of Object.entries(removalRoutes)) test(`${name}: removal and reattachment cannot revive the old nomination`, async t => {
  const f = await fixture(t);
  await expectStatus(remove(f), 200);
  await assertDurableLoss(f, () => expectStatus(callMembership(f, 'PUT', { accessLevel: 'viewer' }), 200));
});

const accessRoutes = {
  'user/organization UPSERT': f => callMembership(f, 'PUT', { accessLevel: 'viewer' }),
  'legacy membership ID': f => membershipById({ env: f.env, request: f.request('PATCH', { accessLevel: 'viewer' }), params: { id: '2' } }),
  'legacy assignment UPSERT': f => legacyAssignment({ env: f.env, request: f.request('POST', { userId: 2, accessLevel: 'viewer' }), params: { id: '1' } }),
  'organization user': f => callOrganization(f, { accessLevel: 'viewer' }),
};
for (const [name, change] of Object.entries(accessRoutes)) test(`${name}: access level alone preserves membership identity and nomination`, async t => {
  const f = await fixture(t), before = state(f);
  await expectStatus(change(f), name === 'legacy assignment UPSERT' ? 201 : 200);
  assert.deepEqual(state(f), before);
  assert.equal(events(f).length, 1);
  assert.equal((await resolveStrategyCapabilities(f.env, 1, { id: 2 })).canDecideHorizon, true);
});

test('global account loss invalidates every nominated organization, not only the current context', async t => {
  const f = await fixture(t);
  f.db.exec("INSERT INTO organization_users(organization_id,user_id,access_level) VALUES(2,2,'viewer')");
  await nominate(f, 2);
  await expectStatus(callOrganization(f, { active: false }), 200);
  await expectStatus(callOrganization(f, { active: true }), 200);
  for (const org of [1, 2]) {
    assert.equal(state(f, org).manager_user_id, null);
    assert.equal(events(f, org).filter(event => event.action === 'invalidate').length, 1);
  }
});

test('last-owner guard rejects deactivation/removal without changing G1 or its history', async t => {
  const f = await fixture(t);
  f.db.exec('DELETE FROM organization_users WHERE user_id=3');
  const before = state(f), journal = events(f);
  await expectStatus(callGlobal(f, { active: false }), 409);
  await expectStatus(callMembership(f, 'DELETE'), 409);
  assert.deepEqual(state(f), before);
  assert.deepEqual(events(f), journal);
  assert.equal(f.db.prepare('SELECT active FROM users WHERE id=2').get().active, 1);
});

test('legacy cleanup failure rolls back membership loss and its mandatory invalidation event', async t => {
  const f = await fixture(t), before = state(f), journal = events(f);
  f.db.exec("CREATE TRIGGER g1_fail_cleanup BEFORE DELETE ON user_permissions BEGIN SELECT RAISE(ABORT,'synthetic_cleanup_failure'); END");
  await expectStatus(callMembership(f, 'DELETE'), 500);
  assert.deepEqual(state(f), before);
  assert.deepEqual(events(f), journal);
  assert.ok(f.db.prepare('SELECT 1 FROM organization_users WHERE id=2').get());
});

test('mandatory G1 audit failure prevents a real legacy account mutation from confirming', async t => {
  const f = await fixture(t), before = state(f), journal = events(f);
  f.db.exec("CREATE TRIGGER g1_fail_audit BEFORE INSERT ON roadmap_governance_events WHEN NEW.action='invalidate' BEGIN SELECT RAISE(ABORT,'synthetic_G1_audit_failure'); END");
  await expectStatus(callGlobal(f, { active: false }), 500);
  assert.deepEqual(state(f), before);
  assert.deepEqual(events(f), journal);
  assert.equal(f.db.prepare('SELECT active FROM users WHERE id=2').get().active, 1);
});

test('real account deletion retains exactly one invalidation journal after membership and user disappear', async t => {
  const f = await fixture(t);
  await expectStatus(callGlobal(f, undefined, 'DELETE'), 200);
  assert.equal(f.db.prepare('SELECT id FROM users WHERE id=2').get(), undefined);
  assert.equal(state(f).manager_user_id, null);
  assert.equal(events(f).filter(event => event.action === 'invalidate').length, 1);
  assert.equal(events(f)[0].after_manager_id, 2);
  assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(), []);
});

async function lifecycleFixture(t, hooks) {
  const f = persistenceFixture(t, hooks);
  f.env.ROADMAP_GOVERNANCE_V1 = 'true';
  f.db.exec(`UPDATE users SET role='super_admin' WHERE id=1;
    UPDATE users SET role='admin' WHERE id=2;
    INSERT INTO organization_users(organization_id,user_id,access_level) VALUES(1,2,'viewer');
    UPDATE organizations SET dropbox_root_path='/projects/offline-a' WHERE id=1;`);
  await nominate(f);
  return f;
}
const legacyOrgCall = (f, body) => legacyOrganization({ env: f.env, params: { id: '1' }, request: new Request('https://local.invalid/api/admin/organizations/1', { method: 'PATCH', headers: { ...f.headers(), 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) });
const validGuard = async (f, captured, user = 2) => {
  const guard = horizonMutationGuard(f.env, { organizationId: 1, actorId: user, version: captured.version, operationalEpoch: captured.operational_epoch });
  return (await f.env.DB.prepare(`SELECT ${guard.sql} AS allowed`).bind(...guard.values).first()).allowed;
};

test('real legacy pause/resume invalidates old E1 context for SA and manager without invalidating nomination', async t => {
  const f = await lifecycleFixture(t), before = state(f);
  assert.equal(await validGuard(f, before), 1);
  await expectStatus(legacyOrgCall(f, { active: false }), 200);
  assert.equal((await resolveStrategyCapabilities(f.env, 1, actor)).canDecideHorizon, false);
  assert.equal((await resolveStrategyCapabilities(f.env, 1, { id: 2 })).canDecideHorizon, false);
  await expectStatus(legacyOrgCall(f, { active: true }), 200);
  const after = state(f);
  assert.equal(after.manager_user_id, before.manager_user_id);
  assert.equal(after.version, before.version);
  assert.equal(after.operational_epoch, before.operational_epoch + 2);
  for (const user of [1, 2]) {
    assert.equal(await validGuard(f, before, user), 0);
    assert.equal(await validGuard(f, after, user), 1);
  }
  assert.deepEqual(events(f).map(event => event.action), ['appoint', 'pause', 'resume']);
});

test('real lifecycle metadata/no-op active updates do not invent pause cycles', async t => {
  const f = await lifecycleFixture(t), before = state(f);
  await updateOrganizationLifecycle(f.env, 1, { name: 'Nome atualizado', active: true });
  await updateOrganizationLifecycle(f.env, 1, { active: true });
  assert.deepEqual(state(f), before);
  assert.equal(events(f).length, 1);
});

test('management operation pause/resume and replay preserve nomination but advance the E1 revision exactly twice', async t => {
  const f = await lifecycleFixture(t), before = state(f);
  f.env.ORGANIZATION_MANAGEMENT_V1 = 'true';
  async function call(path, body, key = crypto.randomUUID()) {
    const response = await management({ env: f.env, request: new Request(`https://local.invalid/api/admin/organization-management${path}`, {
      method: 'POST', headers: { ...f.headers(), Origin: 'https://local.invalid', 'Content-Type': 'application/json', 'X-Maono-Management': '1', 'Idempotency-Key': key }, body: JSON.stringify(body),
    }) });
    const data = await response.json();
    assert.equal(response.status, 200, JSON.stringify(data));
    return data;
  }
  for (const kind of ['pause', 'resume']) {
    const version = f.db.prepare('SELECT management_version FROM organizations WHERE id=1').get().management_version;
    const operation = await call('/operations', { kind, items: [{ id: 1, version, reason: 'Ciclo operacional de teste' }] });
    const result = await call(`/operations/${operation.id}/step`, {});
    assert.equal(result.items[0].state, 'succeeded', JSON.stringify(result));
    const epoch = state(f).operational_epoch;
    await call(`/operations/${operation.id}/step`, {});
    assert.equal(state(f).operational_epoch, epoch);
  }
  assert.equal(state(f).manager_user_id, before.manager_user_id);
  assert.equal(state(f).version, before.version);
  assert.equal(state(f).operational_epoch, before.operational_epoch + 2);
  assert.equal(await validGuard(f, before), 0);
  assert.deepEqual(events(f).map(event => event.action), ['appoint', 'pause', 'resume']);
});

test('Dropbox sync resume goes through the same operational revision, even without a resume button', async t => {
  const f = await lifecycleFixture(t, { beforeProvider: async ({ op, args }) => {
    if (op === 'list_folder' && args.path === '/projects') return Response.json({ entries: [{ '.tag': 'folder', name: 'offline-a', path_display: '/projects/offline-a', path_lower: '/projects/offline-a', id: 'id:synthetic-org' }], has_more: false });
    if (op === 'list_folder') return Response.json({ entries: [], has_more: false });
  } });
  const before = state(f);
  await expectStatus(legacyOrgCall(f, { active: false }), 200);
  const response = await syncDropbox({ env: f.env, request: new Request('https://local.invalid/api/admin/organizations/sync-dropbox', { method: 'POST', headers: f.headers() }) });
  assert.equal(response.status, 200, await response.text());
  assert.equal(f.db.prepare('SELECT active FROM organizations WHERE id=1').get().active, 1);
  assert.equal(state(f).operational_epoch, before.operational_epoch + 2);
  assert.equal(state(f).manager_user_id, 2);
  assert.equal(await validGuard(f, before), 0);
});

test('permanent deletion removes current G1 state but retains the nomination journal and global account', async t => {
  let exists = true;
  const f = await lifecycleFixture(t, { beforeProvider: async ({ op, args }) => {
    if (op === 'get_metadata' && args.path.startsWith('/organizations/')) return Response.json({ error_summary: 'path/not_found/...' }, { status: 409 });
    if (op === 'get_metadata') return exists ? Response.json({ '.tag': 'folder', id: 'id:g1-delete', path_lower: '/projects/offline-a' }) : Response.json({ error_summary: 'path/not_found/...' }, { status: 409 });
    if (op === 'list_folder') return Response.json({ entries: [], has_more: false });
    if (op === 'delete_v2') { assert.equal(args.path, 'id:g1-delete'); exists = false; return Response.json({ metadata: { '.tag': 'folder', id: 'id:g1-delete' } }); }
  } });
  f.env.ORGANIZATION_MANAGEMENT_V1 = 'true';
  f.env.ORGANIZATION_PERMANENT_DELETE_V1 = 'true';
  await expectStatus(legacyOrgCall(f, { active: false }), 200);
  f.db.exec("UPDATE organizations SET updated_at='2020-01-01 00:00:00' WHERE id=1");
  const journal = events(f);
  async function call(path, body) {
    const response = await management({ env: f.env, request: new Request(`https://local.invalid/api/admin/organization-management${path}`, { method: body === undefined ? 'GET' : 'POST', headers: { ...f.headers(), Origin: 'https://local.invalid', 'Content-Type': 'application/json', 'X-Maono-Management': '1', 'Idempotency-Key': crypto.randomUUID() }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }) });
    const data = await response.json();
    assert.equal(response.status, 200, JSON.stringify(data));
    return data;
  }
  assert.equal((await call('/organizations/1/deletion-preview')).eligible, true);
  const version = f.db.prepare('SELECT management_version FROM organizations WHERE id=1').get().management_version;
  const { deletion } = await call('/organizations/1/permanent-delete', { version, confirmation: 'EXCLUIR PERMANENTEMENTE' });
  f.db.prepare("UPDATE organization_deletions SET not_before='2020-01-01T00:00:00Z' WHERE id=?").run(deletion.id);
  assert.equal((await call(`/deletions/${deletion.id}/step`, {})).deletion.state, 'completed');
  assert.equal(f.db.prepare('SELECT 1 FROM roadmap_governance WHERE organization_id=1').get(), undefined);
  assert.equal(f.db.prepare('SELECT 1 FROM organizations WHERE id=1').get(), undefined);
  assert.ok(f.db.prepare('SELECT 1 FROM users WHERE id=2').get());
  assert.deepEqual(events(f), journal);
  assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(), []);
});
