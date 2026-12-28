import assert from 'node:assert/strict';
import test from 'node:test';
import {
  adminEntry, adminFilters, adminPath, adminScope, adminShareRestriction,
  adminShareUrl, resolveAdminSlug, restoreAdminQuery,
} from '../src/pages/Admin/admin-query-session.ts';

const origin = 'https://qa.example.test';
const inventory = [{ id: 909, slug: 'floresta-norte' }];
const read = text => new URLSearchParams(text);
const share = (params, organizations = inventory) => new URL(adminShareUrl(origin + '/?token=private#secret', params, organizations));

test('section and operator isolate applied filters and active organization scopes', () => {
  const projects = read('section=projects');
  const organizations = read('section=organizations');
  const scope = adminScope('synthetic', '1', projects);
  assert.notEqual(scope, adminScope('other', '1', projects));
  assert.notEqual(scope, adminScope('synthetic', '2', projects));
  assert.notEqual(scope, adminScope('synthetic', '1', read('section=audit')));
  // A deletion may switch the active organization during its final session refresh.
  assert.equal(adminScope('synthetic', '1', organizations), adminScope('synthetic', '2', organizations));
  assert.notEqual(adminScope('synthetic', '1', organizations), adminScope('other', '1', organizations));
  assert.equal(adminPath(read('section=unknown&org_id=909')), '/admin?section=overview');
});

test('returning through the menu restores the applied search but not the previous page or details', () => {
  const original = read('section=projects&projectSearch=rio&projectOrganization=909&projectPage=4&projectPageSize=25');
  const current = read('section=projects');
  const stored = adminFilters(original).toString();
  const restored = restoreAdminQuery(current, null, stored);
  assert.equal(adminPath(restored), '/admin?section=projects');
  assert.equal(restored.get('projectSearch'), 'rio');
  assert.equal(restored.get('projectOrganization'), '909');
  assert.equal(restored.has('projectPage'), false);
  assert.equal(restored.has('projectPageSize'), false);
  const entry = restoreAdminQuery(current, original.toString(), stored);
  assert.equal(entry.get('projectPage'), '4');
  assert.equal(entry.get('projectPageSize'), '25');
  assert.equal(restoreAdminQuery(current, current.toString(), stored).toString(), 'section=projects');
  assert.equal(restoreAdminQuery(current, 'section=audit&audit_org=909', stored).toString(), 'section=projects');
});

test('empty or filtered shared queries replace stale filters and ignore operation and recovery keys', () => {
  const old = 'section=organizations&org_status=paused&org_id=909&org_mode=delete';
  const shared = read('section=organizations&shared=1&org_delete_key=private&org_operation=temp&org_id=909');
  assert.equal(restoreAdminQuery(shared, old, old).toString(), 'section=organizations');
  shared.set('org_q', 'mata & água');
  assert.deepEqual(Object.fromEntries(restoreAdminQuery(shared, old, old)), { section: 'organizations', org_q: 'mata & água' });
  assert.equal(share(read('section=organizations')).href, origin + '/admin?section=organizations&shared=1');
});

test('legacy recovery links become scoped entries and never reappear in a shared or saved query', () => {
  const old = read('section=organizations&org_q=test&org_status=active&org_plan=basic&org_sort=name&org_page=2&org_size=25&org_id=909&org_mode=delete&org_deletion=task&org_delete_key=secret&org_resolver=1&org_operation=private&org_tab=files');
  const entry = restoreAdminQuery(old, null, null);
  assert.equal(adminPath(entry), '/admin?section=organizations');
  assert.equal(entry.get('org_delete_key'), 'secret');
  assert.equal(entry.get('org_deletion'), 'task');
  assert.equal(restoreAdminQuery(read('section=organizations'), entry.toString(), null).get('org_mode'), 'delete');
  const filters = { section: 'organizations', org_q: 'test', org_status: 'active', org_plan: 'basic', org_sort: 'name' };
  assert.deepEqual(Object.fromEntries(adminFilters(entry)), filters);
  assert.deepEqual(Object.fromEntries(share(entry).searchParams), { ...filters, shared: '1' });
  assert.equal(share(entry).hash, '');
  assert.equal(share(entry).pathname, '/admin');
});

for (const [section, key] of [['projects', 'projectOrganization'], ['audit', 'audit_org']]) {
  test(section + ' shares only the authorized slug, resolves it in the receiving inventory and omits cursors', () => {
    const source = new URLSearchParams({ section, [key]: '909', audit_event: 'frame:7', audit_operation: 'private', audit_before: 'cursor', projectPage: '3' });
    const result = share(source);
    assert.deepEqual(Object.fromEntries(result.searchParams), { section, shared: '1', organizationSlug: 'floresta-norte' });
    assert.equal(result.href.includes('909'), false);
    const incoming = restoreAdminQuery(result.searchParams, null, null);
    assert.equal(resolveAdminSlug(incoming, []), null);
    assert.equal(resolveAdminSlug(incoming, inventory).get(key), '909');
    assert.equal(resolveAdminSlug(incoming, inventory).has('organizationSlug'), false);
    for (const directory of [[], [{ id: 909, slug: '909' }], [{ id: 909, slug: null }], [...inventory, { id: 42, slug: 'floresta-norte' }]]) {
      assert.match(adminShareRestriction(source, directory), /organização/);
      assert.throws(() => share(source, directory));
    }
  });
}

test('user administration links retain return context only for the corresponding entry', () => {
  const source = read('section=users&organization=909&org_id=909&org_tab=people&org_return=organizations&org_q=test&org_operation=secret');
  const entry = adminEntry(source);
  assert.equal(adminPath(entry), '/admin?section=users');
  assert.equal(entry.get('org_id'), '909');
  assert.equal(entry.get('org_return'), 'organizations');
  assert.equal(entry.has('org_operation'), false);
  assert.equal(adminFilters(entry).toString(), 'section=users');
  entry.set('section', 'organizations');
  const back = adminEntry(entry);
  assert.equal(back.get('org_tab'), 'people');
  assert.equal(back.get('org_q'), 'test');
  assert.equal(back.has('organization'), false);
});

test('P1 keeps panel filters and history within one Admin entry and separates grants', () => {
  const panel = read('section=roadmapPanel&org=5&detail=8&history=2&search=qa');
  assert.equal(adminPath(panel), '/admin?section=roadmapPanel');
  assert.deepEqual(restoreAdminQuery(read('section=roadmapPanel'), panel.toString(), null), adminEntry(panel));
  assert.equal(adminEntry(panel).get('detail'), '8');
  assert.equal(adminFilters(panel).toString(), 'section=roadmapPanel');
  assert.equal(restoreAdminQuery(read('section=roadmapAccess'), panel.toString(), null).toString(), 'section=roadmapAccess');
});
