import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { parse, nodes } from './helpers/users-access-preservation.mjs';
import ts from 'typescript';
import {
  authorizeOrganizationPermissionMutation, DELEGABLE_PERMISSION_CATALOG, getAccessGovernanceCapabilities,
} from '../functions/_lib/access-governance.js';
import { COMMERCIAL_ACCESSES, accessFromCode } from '../src/pages/Projects/components/user-access-commercial.ts';
import { restoreRoadmapAccess } from './helpers/roadmap-access-preservation.mjs';
import { roadmapStrategyEditFixture } from './helpers/roadmap-strategy-edit-fixture.mjs';

const catalog = 'src/pages/Projects/components/user-access-commercial.ts';
const manager = 'src/components/access/OrganizationPermissionManager.tsx';
const governance = 'functions/_lib/access-governance.js';
const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const edit = 'roadmap.strategy.edit';

test('E1-B: one commercial label, no native or delegated strategy right, ticket options retained', () => {
  const entries = COMMERCIAL_ACCESSES.filter(item => item.code === edit);
  assert.equal(entries.length, 1);
  assert.equal(accessFromCode(edit).name, 'Editar estratégia');
  assert.equal(entries[0].group, 'Roadmap');
  assert.equal(accessFromCode('ticket.access.manage').group, 'Central de chamados');
  assert.ok(!DELEGABLE_PERMISSION_CATALOG.some(item => item.code === edit));
  const source = read(manager);
  const native = source.match(/const ADMIN_OWNER_NATIVE_ACCESS_CODES = new Set\((\[[\s\S]*?\])\);/);
  assert.ok(native);
  assert.ok(!native[1].includes(edit));
  assert.ok(native[1].includes('"ticket.access.manage"'));
});

test('E1-B: selector preserves ticket options through target changes and excludes ineligible users', () => {
  const source = read(manager);
  const ast = parse(source);
  const initializer = name => {
    const matches = nodes(ast, node => ts.isVariableDeclaration(node) && node.name.getText() === name);
    assert.equal(matches.length, 1);
    return matches[0].initializer.getText();
  };
  const eligible = initializer('eligiblePeople');
  const options = initializer('accessOptions');
  const codes = ['ticket.view', edit, 'ticket.comment'];
  const people = [{ id: 5, role: 'admin', active: true }, { id: 6, role: 'admin', active: false },
    { id: 7, role: 'viewer', active: true }];
  const context = { read: { status: "ready", people }, governance: { mode: 'super_admin', allowedPermissions: codes }, mode: 'admin',
    actorUserId: 1, useMemo: fn => fn(), grantPermissions: new Set(codes), selectedPermissions: [edit], accessFromCode };
  const users = runInNewContext(eligible, context);
  assert.deepEqual(Array.from(users, user => user.id), [5, 7]);
  const visible = target => Array.from(runInNewContext(options, { ...context, target }), item => item.code);
  assert.deepEqual(visible(users[0]), codes);
  assert.deepEqual(visible(users[1]), ['ticket.view', 'ticket.comment']);
  context.governance.mode = 'organization';
  assert.deepEqual(visible(users[0]), ['ticket.view', 'ticket.comment']);
});

test('E1-B: only direct editing changes in the Super Admin capabilities, never ticket or audit policy', async t => {
  const { actor, env } = roadmapStrategyEditFixture(t);
  const enabled = await getAccessGovernanceCapabilities(env, 1, actor);
  for (const flag of ['ROADMAP_GOVERNANCE_V1','ROADMAP_STRATEGY_V1','ROADMAP_STRATEGY_EDIT_V1']) {
    const disabled = await getAccessGovernanceCapabilities({ ...env, [flag]: 'false' }, 1, actor);
    for (const field of ['grantPermissions','revokePermissions','allowedPermissions']) {
      assert.deepEqual(enabled[field].filter(code => code !== edit), disabled[field]);
      assert.equal(enabled[field].filter(code => code === edit).length, 1);
      assert.ok(!enabled[field].includes('roadmap.panel.view'));
    }
  }
  assert.ok(enabled.grantPermissions.includes('ticket.view'));
  assert.ok(!enabled.grantPermissions.includes('audit.view'));
  assert.ok(enabled.revokePermissions.includes('audit.view'));
});

test('E1-B: manager/editor and panel permission cannot delegate editing, both refusals are audited', async t => {
  const f = roadmapStrategyEditFixture(t);
  assert.equal((await f.nominate()).status, 200);
  for (const id of [5, 6]) {
    const actor = { id, role: 'admin', activeOrganizationId: 1 };
    const args = { env: f.env, request: f.request('/'), actor, organizationId: 1,
      targetUserId: id === 5 ? 6 : 5, permission: edit, operation: 'grant' };
    await assert.rejects(authorizeOrganizationPermissionMutation(args), { code: 'STRATEGY_GRANT_FORBIDDEN' });
  }
  const logs = f.db.prepare("SELECT user_id,details FROM audit_logs WHERE action='delegated.operation.denied' ORDER BY id").all();
  assert.deepEqual(logs.map(row => row.user_id), [5, 6]);
  for (const row of logs) {
    const details = JSON.parse(row.details);
    assert.equal(details.result, 'denied');
    assert.equal(details.metadata.permission, edit);
    assert.equal(details.metadata.code, 'STRATEGY_GRANT_FORBIDDEN');
  }
});

test('E1-B inverse rejects missing, duplicate and changed fragments and retains unrelated changes', () => {
  for (const [path, original, mutation] of [
    [catalog, 'Editar estratégia', 'Outra ação'],
    [manager, '&& target?.role', '|| target?.role'],
    [manager, 'selectedPermissions, target]', 'selectedPermissions]'],
    [governance, '|| !isSuperAdmin(actor)', '&& !isSuperAdmin(actor)'],
    [governance, 'Number(target.active) !== 1', 'false'],
    [governance, 'if (strategyEditEnabled(env)) grantPermissions.push', 'if (true) grantPermissions.push'],
  ]) {
    const source = read(path);
    const previous = restoreRoadmapAccess(path, source);
    assert.notEqual(previous, source);
    assert.throws(() => restoreRoadmapAccess(path, previous), assert.AssertionError);
    assert.throws(() => restoreRoadmapAccess(path, source + source), assert.AssertionError);
    assert.throws(() => restoreRoadmapAccess(path, source.replace(original, mutation)), assert.AssertionError);
    const changed = source.replace('ticket.view', 'ticket.other');
    assert.notEqual(restoreRoadmapAccess(path, changed), previous);
  }
});
