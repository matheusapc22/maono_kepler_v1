import { restoreApprovedPreviewPipeline } from "./helpers/project-thumbnail-preservation.mjs";
import { restoreLintModuleExtraction } from './helpers/lint-module-extraction-preservation.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { transformSync } from 'esbuild';
import { adminPath } from '../src/pages/Admin/admin-query-session.ts';
import { restoreAdminProjectsProgressiveLoading, progressiveBaselines } from './helpers/admin-projects-progressive-preservation.mjs';
import { restoreApprovedAdminWorkspace, adminWorkspaceBaseline } from './helpers/admin-workspace-preservation.mjs';

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8').replace(/\r\n/g,'\n');
const admin = read('src/pages/Admin.tsx');
const projects = read('src/pages/Projects.tsx');
const grid = read('src/pages/Projects/components/ProjectsSection.tsx');
const card = read('src/pages/Projects/components/ProjectCard.tsx');
const ui = read('src/pages/Projects/components/ProjectPagesUi.tsx');
const policy = transformSync(read('src/components/loading/region-loading-policy.ts'), { loader: 'ts', format: 'esm' }).code;
const { isRegionAccessDenied, isRegionAuthenticationError } = await import(`data:text/javascript;base64,${Buffer.from(policy).toString('base64')}`);
const tick = () => new Promise(resolve => setImmediate(resolve));
function deferred() { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; }
function compileCallback(source, start, end, context) {
  const expression = source.slice(source.indexOf(start) + start.length, source.indexOf(end, source.indexOf(start)));
  const { code } = transformSync(`const callback = ${expression};`, { loader: 'ts', target: 'es2022' });
  return new Function(...Object.keys(context), `${code}\nreturn callback;`)(...Object.values(context));
}
function adminHarness(organizationsWorkspace = false) {
  const state = { projects: [], users: [], organizations: [], access: [], error: '', usersAccessEpoch: 0, regions: Object.fromEntries(['projects', 'users', 'organizations', 'access'].map(key => [key, { pending: true, loaded: false, error: '' }])) };
  const requests = [], requestRef = { current: 0 }, controllerRef = { current: null };
  const set = key => next => { state[key] = typeof next === 'function' ? next(state[key]) : next; };
  const refresh = compileCallback(admin, 'const refreshAdminData = useCallback(', ', [organizationsWorkspace]);', {
    organizationsWorkspace,
    requestRef, controllerRef, AbortController, isRegionAccessDenied, isRegionAuthenticationError, setUsersAccessEpoch: set('usersAccessEpoch'),
    setError: set('error'), setSuccess: set('success'), setRegions: set('regions'), setProjects: set('projects'), setUsers: set('users'), setOrganizations: set('organizations'), setAccess: set('access'),
    readJson: response => response,
    normalizeUserError: error => ({ message: error.message || 'Falha simulada', retryable: error.retryable === true || Number(error.status) >= 500 }),
    fetch: (path, options) => { const gate = deferred(); requests.push({ path, options, ...gate }); return gate.promise; },
  });
  return { state, requests, refresh, requestRef, controllerRef, resolve(index, data) { requests[index].resolve(data); } };
}
function settleBatch(h, start, suffix = '') {
  h.resolve(start, { projects: [{ id: 1, name: `Projeto${suffix}` }] });
  h.resolve(start + 1, { access: [{ id: 1 }], users: [{ id: 9 }] });
  h.resolve(start + 2, { users: [{ id: 2, name: `Usuário${suffix}` }] });
  h.resolve(start + 3, { organizations: [{ id: 3, name: `Organização${suffix}` }] });
}

test('organizations workspace cancels legacy reads without loading unrelated admin regions',async()=>{
  const h=adminHarness(true);
  await h.refresh();
  assert.equal(h.requests.length,0);
  assert.equal(h.requestRef.current,1);
  assert.ok(Object.values(h.state.regions).every(region=>!region.pending&&!region.loaded));
});

test('missing or malformed administrative collections are unavailable instead of fabricated empty lists', async () => {
  for (const [key, index, payload] of [
    ['projects', 0, {}], ['projects', 0, { projects: [null] }],
    ['organizations', 3, {}], ['organizations', 3, { organizations: 'invalid' }],
    ['users', 2, { users: [null] }], ['users', 2, {}],
  ]) {
    const h = adminHarness(), finished = h.refresh();
    const payloads = [{ projects: [] }, { access: [] }, { users: [] }, { organizations: [] }];
    payloads[index] = payload;
    payloads.forEach((value, requestIndex) => h.resolve(requestIndex, value));
    await finished;
    assert.equal(h.state.regions[key].loaded, false, key);
    assert.notEqual(h.state.regions[key].error, '', key);
    assert.deepEqual(h.state[key], [], key);
  }
});

test('404 invalidates previously loaded administrative regions and never offers authorization retry', async () => {
  const h = adminHarness(), first = h.refresh(); settleBatch(h, 0); await first;
  const next = h.refresh();
  for (const index of [4, 6, 7]) h.requests[index].reject(Object.assign(new Error('Unavailable'), { status: 404 }));
  h.resolve(5, { access: [] }); await next;
  for (const key of ['projects', 'users', 'organizations']) {
    assert.equal(h.state.regions[key].loaded, false);
    assert.equal(h.state.regions[key].retryable, false);
    assert.deepEqual(h.state[key], []);
  }
});

test('an explicitly malformed users collection cannot fall through to valid legacy data', async () => {
  for (const users of [null, false, 0, '', {}]) {
    const h = adminHarness(), finished = h.refresh();
    h.resolve(0, { projects: [] });
    h.resolve(1, { access: [], users: [{ id: 99, name: 'Legacy user', active: true }] });
    h.resolve(2, { users });
    h.resolve(3, { organizations: [] });
    await finished;
    assert.equal(h.state.regions.users.loaded, false);
    assert.notEqual(h.state.regions.users.error, '');
    assert.deepEqual(h.state.users, []);
  }
});

test('Admin starts all four original authorized GETs immediately and reveals each result independently', async () => {
  const h = adminHarness(), finished = h.refresh();
  assert.deepEqual(h.requests.map(request => request.path), ['/api/admin/projects', '/api/admin/access', '/api/admin/users', '/api/admin/organizations']);
  assert.ok(h.requests.every(request => request.options.credentials === 'include' && request.options.signal));
  h.resolve(0, { projects: [{ id: 1 }] }); await tick();
  assert.equal(h.state.regions.projects.loaded, true); assert.equal(h.state.regions.projects.pending, false);
  assert.equal(h.state.regions.organizations.pending, true); assert.equal(h.state.regions.users.pending, true);
  h.resolve(2, { users: [{ id: 5 }] }); await tick();
  assert.deepEqual(h.state.users, [{ id: 5 }]); assert.equal(h.state.regions.access.pending, true);
  h.requests[3].reject(new Error('Organizações indisponíveis')); h.resolve(1, { access: [] }); await finished;
  assert.equal(h.state.regions.organizations.pending, false); assert.match(h.state.regions.organizations.error, /indisponíveis/);
  assert.equal(h.state.projects.length, 1); assert.equal(h.state.users.length, 1);
});

test('successful users response retains authoritative empty arrays and only falls back when users are omitted', async () => {
  for (const usersData of [{ users: [] }, {}]) {
    const h = adminHarness(), finished = h.refresh();
    h.resolve(0, { projects: [] }); h.resolve(3, { organizations: [] });
    h.resolve(2, usersData); await tick();
    if (!usersData.users) assert.equal(h.state.regions.users.pending, true);
    else assert.equal(h.state.regions.users.loaded, true);
    h.resolve(1, { users: [{ id: 9 }], access: [] }); await finished;
    assert.deepEqual(h.state.users, usersData.users || [{ id: 9 }]);
  }
  const h = adminHarness(), finished = h.refresh();
  h.resolve(0, { projects: [] }); h.resolve(1, { users: [{ id: 9 }] }); h.resolve(3, { organizations: [] });
  h.requests[2].reject(new Error('Users request failed')); await finished;
  assert.deepEqual(h.state.users, []); assert.equal(h.state.regions.users.loaded, false);
});

test('refresh preserves valid data on transient failure but denied regions discard it', async () => {
  const h = adminHarness(), first = h.refresh(); settleBatch(h, 0); await first;
  const second = h.refresh();
  assert.equal(h.state.projects[0].name, 'Projeto'); assert.equal(h.state.regions.projects.loaded, true);
  h.requests[4].reject(Object.assign(new Error('Service unavailable'), { status: 503 }));
  h.resolve(5, { access: [] }); h.requests[6].reject(Object.assign(new Error('Forbidden'), { status: 403 })); h.resolve(7, { organizations: [] });
  await second;
  assert.equal(h.state.projects.length, 1); assert.equal(h.state.regions.projects.pending, false);
  assert.deepEqual(h.state.users, []); assert.equal(h.state.regions.users.loaded, false); assert.equal(h.state.regions.users.pending, false);
  assert.equal(h.state.regions.projects.retryable, true);
  assert.equal(h.state.regions.users.retryable, false);
});

test('contextual retry is restricted to recoverable reads and never turns authorization failure into a retry', async () => {
  for (const [status, retryable] of [[503, true], [400, false], [403, false]]) {
    const h = adminHarness(), finished = h.refresh();
    h.requests[0].reject(Object.assign(new Error('Synthetic failure'), { status, retryable: status === 403 }));
    h.resolve(1, { access: [] }); h.resolve(2, { users: [] }); h.resolve(3, { organizations: [] });
    await finished;
    assert.equal(h.state.regions.projects.retryable, retryable);
  }
  assert.match(admin, /state\.retryable && <button[^>]+disabled=\{isRefreshing\}/);
  assert.match(admin, /if \(!isRefreshing\) void refreshAdminData\(\)/);
  assert.doesNotMatch(admin, /\? "Atualizando\.\.\." : "Atualizar"/);
});

test('Admin authentication loss invalidates companions so their late successes cannot restore private data', async () => {
  const h = adminHarness(), first = h.refresh(); settleBatch(h, 0); await first;
  const next = h.refresh();
  h.requests[6].reject(Object.assign(new Error('Session expired'), { status: 401, code: 'AUTH_SESSION_EXPIRED' }));
  await tick();
  assert.ok(h.requests.slice(4).every(request => request.options.signal.aborted));
  assert.ok(Object.values(h.state.regions).every(region => !region.pending && !region.loaded));
  h.resolve(4, { projects: [{ id: 99 }] }); h.resolve(5, { access: [{ id: 99 }] }); h.resolve(7, { organizations: [{ id: 99 }] });
  await next;
  for (const key of ['projects', 'users', 'organizations', 'access']) assert.deepEqual(h.state[key], []);
  assert.equal(h.state.usersAccessEpoch, 1);
  assert.match(admin, /onMessage=\{handleMessage\}/);
  assert.match(admin, /const handleMessage = useCallback/);
});

test('a newer refresh wins even if an aborted old request subsequently resolves', async () => {
  const h = adminHarness(), old = h.refresh(), latest = h.refresh();
  assert.equal(h.requests[0].options.signal.aborted, true);
  settleBatch(h, 4, ' novo'); await latest;
  const expected = structuredClone(h.state);
  settleBatch(h, 0, ' antigo'); await old;
  assert.deepEqual(h.state, expected);
});

test('unmount or authorization-context invalidation prevents pending reads from publishing', async () => {
  const h = adminHarness(), pending = h.refresh();
  h.requestRef.current += 1; h.controllerRef.current.abort();
  const before = structuredClone(h.state); settleBatch(h, 0); await pending;
  assert.deepEqual(h.state, before);
  assert.match(admin, /return <AdminQueryProvider actor=\{String\(user\?\.id \?\? ""\)\} organization=\{[^}]+\}>\s*<AdminWorkspace key=\{contextKey\} user=\{user\} logout=\{logout\} \/>\s*<\/AdminQueryProvider>/);
  for (const field of ['user?.id', 'user?.role', 'user?.activeOrganizationId', 'user?.permissions', 'user?.deniedPermissions']) assert.ok(admin.includes(field));
});

function projectHarness() {
  const state = { items: [], all: [], dataKey: null, loaded: null, error: null, loading: false };
  const requests = [], sequence = { current: 0 }, controller = { current: null }, org = { current: '1' }, dataKeyRef = { current: null };
  const setter = key => next => { state[key] = next; if (key === 'dataKey') dataKeyRef.current = next; };
  const refresh = compileCallback(projects, 'const loadProjectSection = useCallback(\n    ', ',\n    [activeOrganizationId, catalogCache]', {
    activeOrganizationId: 1, projectsRequestSequenceRef: sequence, projectsRequestControllerRef: controller,
    activeOrganizationKeyRef: org, projectDataKeyRef: dataKeyRef, favoriteOverridesRef: { current: new Map() },
    AbortController, DOMException, isRegionAccessDenied, setAllProjects: setter('all'), setAllProjectsReadState: setter('allReadState'), setProjectItems: setter('items'), setProjectDataKey: setter('dataKey'), setLoadedProjectSection: setter('loaded'), setProjectsLoading: setter('loading'), setProjectsError: setter('error'), setProjectsContextKey: () => {},
    catalogCache: { clear() {} }, currentCatalog: () => undefined, favoriteContextEpochRef: {current:{value:0}},
    setFavoriteBusySlugs: setter('busy'), setProjectActionError: setter('actionError'), setAccessEpoch: setter('accessEpoch'),
    loadCatalogView: (_cache, _org, _section, signal) => {
      const gate = deferred(); requests.push({ options: { signal }, ...gate });
      return gate.promise.then(projects => ({ projects }));
    },
    normalizeUserError: error => ({ message: error.message || 'Falha simulada' }), sameProject: (a, b) => a.id === b.id,
  });
  return { state, refresh, requests, org };
}

test('Projects preserves same-region successful results on transient errors and clears 403 results', async () => {
  const h = projectHarness(), first = h.refresh('all'); h.requests[0].resolve([{ id: 1, slug: 'mapa' }]); await first;
  const second = h.refresh('all'); h.requests[1].reject(Object.assign(new Error('Retryable'), { status: 503 })); await second;
  assert.equal(h.state.items.length, 1); assert.equal(h.state.dataKey, '["1","all"]'); assert.equal(h.state.loading, false);
  const denied = h.refresh('all'); h.requests[2].reject(Object.assign(new Error('Denied'), { status: 403 })); await denied;
  assert.deepEqual(h.state.items, []); assert.deepEqual(h.state.all, []); assert.equal(h.state.dataKey, null);
});

test('Projects never reuses another section result or accepts an old context response', async () => {
  const h = projectHarness(), first = h.refresh('all'); h.requests[0].resolve([{ id: 1 }]); await first;
  const differentSection = h.refresh('recent'); h.requests[1].reject(Object.assign(new Error('Retryable'), { status: 503 })); await differentSection;
  assert.deepEqual(h.state.items, []); assert.equal(h.state.dataKey, null);
  const obsolete = h.refresh('all'), latest = h.refresh('favorites'); h.requests[3].resolve([{ id: 5, favorite: true }]); await latest;
  h.requests[2].resolve([{ id: 6 }]); await obsolete; assert.equal(h.state.items[0].id, 5);
  const oldOrganization = h.refresh('all'); h.org.current = '2'; h.requests[4].resolve([{ id: 9 }]); await oldOrganization; assert.equal(h.state.items[0].id, 5);
});

test('sidebar counts distinguish unknown session defaults, valid cached counts, authoritative zero and denied access', () => {
  const start = projects.indexOf('  const currentAllProjectsRead =');
  const end = projects.indexOf('\n\n  useEffect(', start);
  const code = transformSync(projects.slice(start, end), { loader: 'ts', target: 'es2022' }).code;
  const count = new Function('allProjectsReadState', 'activeOrganizationKey', 'projectContextIsCurrent', 'allProjects', 'sessionProjects', 'sessionSnapshotExpired', 'useMemo', `${code}; return activeProjectsCount;`);
  const get = (readState, all, session, organizationKey = '1', expired = false) => count(readState, organizationKey, true, all, session, expired, callback => callback());
  assert.equal(get(null, [], []), null);
  assert.equal(get(null, [], [{ active: true }], '1', true), null);
  assert.equal(get(null, [], [{ active: true }, { active: false }]), 1);
  assert.equal(get({ organizationKey: '1', status: 'ready' }, [], [{ active: true }]), 0);
  assert.equal(get({ organizationKey: '1', status: 'ready' }, [{ active: true }], []), 1);
  assert.equal(get({ organizationKey: '1', status: 'denied' }, [], [{ active: true }]), null);
  assert.equal(get({ organizationKey: '1', status: 'ready' }, [{ active: true }], [], '2'), null);
});

test('pending footer does not invent totals and resolved grid/filter controls stay mounted', () => {
  assert.match(grid, /ProjectGridSkeleton pageSize=\{pageSize\} announce=\{false\}/);
  assert.match(grid, /loading && !loaded/); assert.match(grid, /disabled=\{false\}/);
  assert.match(ui, /refreshing \? `Exibindo \$\{visibleCount\}\/\$\{total\}\. Atualizando projetos\.` : "Carregando projetos\."/);
  assert.match(ui, /<LoadingStatus loading=\{loading\}/);
  assert.doesNotMatch(admin, /!hasLoaded|admin-main" aria-busy/);
});

test('thumbnail loading is scoped to preview, with decode/error guards and ready content preserved', () => {
  const article = card.slice(card.indexOf('<article'), card.indexOf('>\n      <div', card.indexOf('<article')));
  assert.doesNotMatch(article, /aria-busy/);
  assert.match(card, /className="mm-project-card__preview"\s+aria-busy=\{previewBusy\}/);
  assert.match(card, /if \(displayedSourceRef.current !== failedUrl\) return/);
  assert.match(card, /return \(\) => \{ displayedSourceRef.current = null; \}/);
  assert.match(card, /presentation === "loading-neutral" && creation !== "waiting" \? <Skeleton/);
  assert.match(card, /<LoadingStatus loading=\{previewBusy\}/);
});

test('strict inverses preserve all prior Admin user controls, project selectors and shell business code', () => {
  for (const [path, hash] of Object.entries(progressiveBaselines)) {
    const source = read(path), restored = restoreAdminProjectsProgressiveLoading(path, restoreApprovedPreviewPipeline(path, restoreLintModuleExtraction(path, source)));
    assert.equal(createHash('sha256').update(restored).digest('hex'), hash, path);
  }
  const path = 'src/pages/Admin/components/AdminUserManagerLegacy.tsx', source = read(path);
  const mutated = source.replace('onClick={() => setCreating(true)}', 'onClick={() => setCreating(false)}');
  assert.notEqual(mutated, source);
  let rejected = false;
  try { rejected = createHash('sha256').update(restoreAdminProjectsProgressiveLoading(path, restoreLintModuleExtraction(path, mutated))).digest('hex') !== progressiveBaselines[path]; }
  catch (error) { assert.ok(error instanceof assert.AssertionError); rejected = true; }
  assert.equal(rejected, true, 'unrelated creation behavior must not be accepted as a loading delta');
});

test('Admin workspace extraction preserves the complete pinned predecessor and rejects changed business logic', () => {
  const path = 'src/pages/Admin.tsx';
  const hash = source => createHash('sha256').update(source).digest('hex');
  const restore = source => restoreApprovedAdminWorkspace(path, restoreLintModuleExtraction(path, source));
  assert.equal(hash(restore(admin)), adminWorkspaceBaseline);
  // These mutations are deliberately outside presentation-only differences.
  // An exact inverse either rejects the edit or leaves a differing pinned hash.
  for (const [before, after] of [
    ['normalizeRole(user?.role) !== "super_admin"', 'normalizeRole(user?.role) !== "viewer"'],
    ['read("/api/admin/projects")', 'read("/api/projects")'],
    ['revision === requestRef.current', 'revision !== requestRef.current'],
    ['setProjects([]); setOrganizations([]); setUsers([]); setAccess([]);', 'setProjects([]); setOrganizations([]); setAccess([]);'],
    ['projects.filter((item) => item.active !== false)', 'projects.filter((item) => item.active === false)'],
    ['sum + Number(org.fileCount || 0)', 'sum + Number(org.fileCount || 1)'],
    ['onRefresh={refreshAdminData}', 'onRefresh={async () => {}}'],
    ['retryable: !denied && presentation.retryable === true', 'retryable: presentation.retryable === true'],
    ['loading && !authenticated', 'loading && authenticated'],
    ['const globalOrganizations = import.meta.env.VITE_ORGANIZATION_MANAGEMENT_V1 === "true" && params.get("section") === "organizations";', 'const globalOrganizations = true;'],
    ['user?.role, organizationContext, user?.permissions', 'user?.role, organizationContext'],
    ['if (accessChanged && (location.state?.adminEntry', 'if (false && (location.state?.adminEntry'],
    ['location.state?.organizationDeletionReceipt || params.size > 1', 'params.size > 1'],
    ['return <Navigate to={adminPath(params)} replace />;', 'return null;'],

  ]) {
    const changed = admin.replace(before, after);
    assert.notEqual(changed, admin, before);
    let rejected = false;
    try { rejected = hash(restore(changed)) !== adminWorkspaceBaseline; }
    catch (error) { assert.ok(error instanceof assert.AssertionError); rejected = true; }
    assert.equal(rejected, true, `protected Admin logic: ${before}`);
  }
  // The shared preservation entry point also retains the full Admin baseline.
  assert.equal(hash(restoreAdminProjectsProgressiveLoading(path, restoreLintModuleExtraction(path, admin))), adminWorkspaceBaseline);
});

const presentationCode = transformSync(read('src/components/loading/initial-loading-presentation.ts'), { loader: 'ts', format: 'esm' }).code;
const { advanceInitialLoadingPresentation: advancePresentation, readInitialLoadingPresentation: presentationState } = await import(`data:text/javascript;base64,${Buffer.from(presentationCode).toString('base64')}`);

test('Admin fast responses update real data immediately while titles precede volatile presentation at80/260ms', async () => {
  const h = adminHarness();
  const input = () => ({ scopeKey: 'admin-projects', pending: h.state.regions.projects.pending, hasData: h.state.regions.projects.loaded, failed: Boolean(h.state.regions.projects.error) });
  let visual = advancePresentation(null, input(), 0);
  const done = h.refresh(); settleBatch(h, 0); await done;
  assert.equal(h.state.regions.projects.pending, false);
  assert.equal(h.state.projects[0].name, 'Projeto');
  visual = advancePresentation(visual, input(), 30);
  assert.deepEqual(presentationState(visual), { structurePending: true, contentPending: true });
  visual = advancePresentation(visual, input(), 80);
  assert.deepEqual(presentationState(visual), { structurePending: false, contentPending: true });
  visual = advancePresentation(visual, input(), 259);
  assert.equal(presentationState(visual).contentPending, true);
  visual = advancePresentation(visual, input(), 260);
  assert.deepEqual(presentationState(visual), { structurePending: false, contentPending: false });
  assert.match(admin, /pending: regions\.projects\.pending, hasData: regions\.projects\.loaded/);
  assert.match(admin, /contentPending=\{projectPresentation\.contentPending\}/);
  assert.match(admin, /<h1><StaticLoadingText pending=\{structurePending\}>\{sectionTitle\(section\)\}/);
});

test('Projects slow responses reveal immediately after total minimum; valid refresh snapshots never replay stages', async () => {
  const h = projectHarness(), done = h.refresh('all');
  const input = () => ({ scopeKey: '1:all', pending: h.state.loading, hasData: h.state.dataKey === '["1","all"]', failed: Boolean(h.state.error) });
  let visual = advancePresentation(null, input(), 0);
  visual = advancePresentation(visual, input(), 500);
  assert.deepEqual(presentationState(visual), { structurePending: false, contentPending: true });
  h.requests[0].resolve([{ id: 1, slug: 'ready' }]); await done;
  visual = advancePresentation(visual, input(), 500);
  assert.deepEqual(presentationState(visual), { structurePending: false, contentPending: false });
  const refresh = h.refresh('all'); visual = advancePresentation(visual, input(), 510);
  assert.deepEqual(presentationState(visual), { structurePending: false, contentPending: false });
  assert.deepEqual(presentationState(advancePresentation(null, input(), 510)), { structurePending: false, contentPending: false });
  h.requests[1].resolve([]); await refresh;
  assert.match(grid, /style=\{contentPending \? \{ display: "none" \} : undefined\}/);
  assert.match(grid, /contentPending && !loaded \|\| !loaded && error/);
  assert.match(grid, /refreshing=\{loaded && !contentPending\}/);
  assert.match(grid, /initialPresentationPending=\{contentPending && index < initialPreviewCount\}/);
  assert.match(grid, /initialPreviewCount = useSkeletonCount\(\{ layout: "grid", pageSize \}\)/);
  assert.match(card, /loading=\{initialPresentationPending \|\| showGenerationSvg \? "eager" : "lazy"\}/);
  assert.doesNotMatch(projects.slice(projects.indexOf('const loadProjectSection = useCallback('), projects.indexOf('    [activeOrganizationId, catalogCache],')), /setTimeout|structurePending|contentPending/);
});

test('initial presentation inverses reject changed permissions, payloads, destinations and timer settings', () => {
  for (const [path, before, after] of [
    ['src/pages/Projects.tsx', 'PERMISSION.PROJECT_CREATE,', 'PERMISSION.PROJECT_EDIT,'],
    ['src/pages/ProjectsSidebar.tsx', 'return isSuperAdmin(user);', 'return true;'],
    ['src/pages/Admin/components/AdminUserManagerLegacy.tsx', 'method: "PATCH",', 'method: "POST",'],
    ['src/pages/Projects/components/ProjectPagesUi.tsx', 'to="/maps/new/create"', 'to="/projects"'],
    ['src/pages/Projects.tsx', 'scopeKey: JSON.stringify([user?.id, activeOrganizationKey, sidebarSection])', 'scopeKey: projectsLoading'],
  ]) {
    const original = read(path), mutated = original.replace(before, after);
    assert.notEqual(original, mutated, path);
    let rejected = false;
    try { rejected = createHash('sha256').update(restoreAdminProjectsProgressiveLoading(path, mutated)).digest('hex') !== progressiveBaselines[path]; }
    catch (error) { assert.ok(error instanceof assert.AssertionError); rejected = true; }
    assert.equal(rejected, true, `${path}: ${before}`);
  }
});

test('Admin loading announcements distinguish first partial/held results from refreshes of revealed regions', () => {
  const expression = admin.match(/<LoadingStatus loading=\{isRefreshing \|\| presentationPending\} refreshing=\{([^}]+)\}/)?.[1];
  assert.ok(expression);
  const refreshing = new Function('regions', 'projectPresentation', 'organizationPresentation', 'userPresentation', `return (${expression});`);
  const pending = { pending: true, loaded: false }, ready = { pending: false, loaded: true }, updating = { pending: true, loaded: true };
  const held = { contentPending: true }, shown = { contentPending: false };
  assert.equal(refreshing({ projects: ready, organizations: pending, users: pending }, shown, held, held), false, 'one revealed initial result is not a refresh of other pending regions');
  assert.equal(refreshing({ projects: ready, organizations: ready, users: ready }, held, held, held), false, 'fast ready data still in initial presentation is not updating');
  assert.equal(refreshing({ projects: updating, organizations: ready, users: ready }, shown, shown, shown), true, 'a real refresh of mounted data is updating');
  assert.equal(refreshing({ projects: ready, organizations: ready, users: updating }, shown, shown, shown), true);
});


function renderAdminBoundary({authenticated=true,loading=false,user,section='organizations',enabled=true,query={},locationState=null,accessRef={current:null},effects=[]}={}) {
  const start=admin.indexOf('const AdminPage: React.FC = '),end=admin.indexOf('\n\nfunction AdminWorkspace',start);
  assert.ok(start>=0&&end>start);
  const {code}=transformSync(admin.slice(start,end),{loader:'tsx',format:'cjs',target:'es2022',jsxFactory:'element',define:{'import.meta.env.VITE_ORGANIZATION_MANAGEMENT_V1':JSON.stringify(enabled?'true':'false')}});
  const params=new URLSearchParams({section,...query});
  const names=['useSession','useSearchParams','useLocation','useRef','useEffect','normalizeRole','AdminPageSkeleton','Navigate','AdminWorkspace','AdminQueryProvider','adminPath','element'];
  const values=[()=>({authenticated,loading,user,logout:()=>{}}),()=>[params],()=>({pathname:'/admin',search:`?${params}`,state:locationState}),()=>accessRef,effect=>effects.push(effect),role=>role,'skeleton','redirect','workspace','query-provider',adminPath,(type,props,...children)=>({type,props,children})];
  const result=new Function(...names,`${code}; return AdminPage();`)(...values);
  if(result.type!=='query-provider')return result;
  assert.equal(result.props.actor,String(user.id));
  assert.equal(result.props.organization,String(user.activeOrganizationId));
  assert.equal(result.children.length,1);
  assert.equal(result.children[0].type,'workspace');
  return result.children[0];
}
const boundaryActor={id:1,role:'super_admin',activeOrganizationId:1,organizationId:1,organization_id:1,permissions:['admin.panel.access'],deniedPermissions:[],scopes:['admin']};

test('authenticated session refresh retains global organization workspace but authentication and role loss still deny it',()=>{
  const ready=renderAdminBoundary({user:boundaryActor});
  const refreshing=renderAdminBoundary({user:boundaryActor,loading:true});
  assert.equal(ready.type,'workspace');assert.equal(refreshing.type,'workspace');
  assert.equal(refreshing.props.key,ready.props.key);
  assert.equal(renderAdminBoundary({authenticated:false,loading:true,user:null}).type,'skeleton');
  const anonymous=renderAdminBoundary({authenticated:false,user:null});
  assert.equal(anonymous.type,'redirect');assert.equal(anonymous.props.to,'/login?next=/admin');
  const revoked=renderAdminBoundary({user:{...boundaryActor,role:'viewer'},loading:true});
  assert.equal(revoked.type,'redirect');assert.equal(revoked.props.to,'/projects');
});

test('only global organization management keeps state across active organization changes; actor and permissions still remount',()=>{
  const first=renderAdminBoundary({user:boundaryActor});
  const nextOrganization={...boundaryActor,activeOrganizationId:2,organizationId:2,organization_id:2};
  assert.equal(renderAdminBoundary({user:nextOrganization}).props.key,first.props.key);
  for(const changed of [
    {...boundaryActor,id:2},
    {...boundaryActor,permissions:[]},
    {...boundaryActor,deniedPermissions:['admin.panel.access']},
    {...boundaryActor,scopes:[]},
  ])assert.notEqual(renderAdminBoundary({user:changed}).props.key,first.props.key);
  for(const options of [{section:'projects'},{section:'users'},{section:'overview'},{section:'organizations',enabled:false}]){
    assert.notEqual(renderAdminBoundary({...options,user:boundaryActor}).props.key,renderAdminBoundary({...options,user:nextOrganization}).props.key);
  }
});

test('actor or permission transition removes resumable operation URLs and receipts before mounting another workspace',()=>{
  const accessRef={current:null},effects=[];
  const query={org_q:'Consulta preservada',org_status:'paused',org_page:'2',org_id:'1',org_tab:'general',org_mode:'delete',org_operation:'operation-1',org_deletion:'deletion-1',org_delete_key:'same-key'};
  const locationState={organizationDeletionReceipt:'old-actor-proof',returnTo:'organizations'};
  const context={query,locationState,accessRef,effects};
  const initial=renderAdminBoundary({...context,user:boundaryActor});
  assert.equal(initial.type,'workspace');
  effects.splice(0).forEach(effect=>effect());
  const activeChange=renderAdminBoundary({...context,user:{...boundaryActor,activeOrganizationId:2,organizationId:2,organization_id:2},loading:true});
  assert.equal(activeChange.type,'workspace');assert.equal(activeChange.props.key,initial.props.key);
  effects.splice(0).forEach(effect=>effect());
  for(const changed of [{...boundaryActor,id:2},{...boundaryActor,permissions:[]},{...boundaryActor,deniedPermissions:['admin.panel.access']},{...boundaryActor,scopes:[]}]){
    for(const entry of [
      {query,locationState},
      {query,locationState:null},
      {query:{},locationState:{adminEntry:'previous-query'}},
      {query:{},locationState:{organizationDeletionReceipt:'old-actor-proof'}},
    ]){
      const before=structuredClone(entry);
      const result=renderAdminBoundary({...context,...entry,user:changed});
      assert.equal(result.type,'redirect','No child can reopen the previous access context during the transition');
      assert.equal(result.props.replace,true);
      assert.equal(result.props.to,'/admin?section=organizations');
      assert.equal(result.props.state,undefined,'No recovery keys, history pointers or previous actor receipts may be forwarded');
      assert.deepEqual(entry,before,'Router history state is not mutated');
    }
  }
});

function renderAdminRouteGuard({authenticated=true,loading=false,user=boundaryActor}={}) {
  const routes=read('src/Routes.tsx');
  const start=routes.indexOf('const AdminRouteGuard:'),end=routes.indexOf('\n\nconst AuthCallback',start);
  assert.ok(start>=0&&end>start);
  const {code}=transformSync(routes.slice(start,end),{loader:'tsx',format:'cjs',target:'es2022',jsxFactory:'element',jsxFragment:'Fragment'});
  const location={pathname:'/admin',search:'?section=organizations&org_id=1'};
  const child={type:'persistent-organization-form'};
  const names=['useSession','useLocation','normalizeRole','buildLoginRedirect','AdminPageSkeleton','RestrictedAccess','Navigate','element','Fragment','child'];
  const values=[()=>({authenticated,loading,user}),()=>location,role=>role,value=>`/login?next=${encodeURIComponent(value.pathname+value.search)}`,'skeleton','restricted','redirect',(type,props,...children)=>({type,props,children}),'fragment',child];
  const result=new Function(...names,`${code}; return AdminRouteGuard({children:child});`)(...values);
  return {result,child};
}

test('outer Admin route guard keeps authenticated refresh children while initial loading and revoked access remain blocked',()=>{
  for(const loading of [false,true]){
    const {result,child}=renderAdminRouteGuard({loading});
    assert.equal(result.type,'fragment');assert.deepEqual(result.children,[child]);
    const revokedRole=renderAdminRouteGuard({loading,user:{...boundaryActor,role:'viewer'}}).result;
    assert.equal(revokedRole.type,'restricted');assert.deepEqual(revokedRole.children,[]);
  }
  assert.equal(renderAdminRouteGuard({authenticated:false,loading:true,user:null}).result.type,'skeleton');
  const anonymous=renderAdminRouteGuard({authenticated:false,user:null}).result;
  assert.equal(anonymous.type,'redirect');assert.equal(anonymous.props.replace,true);
  assert.equal(anonymous.props.to,'/login?next=%2Fadmin%3Fsection%3Dorganizations%26org_id%3D1');
  assert.equal(renderAdminRouteGuard({loading:true,user:null}).result.type,'restricted');
});
