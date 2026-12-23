import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { extname } from 'node:path';
import test from 'node:test';
import { editInBrowser } from '../scripts/acceptance/rf20-browser.mjs';

const origin = 'https://maps.maonotecnologia.com.br';
const endpoint = '/api/projects/qa-project/metadata';
const hash = b => createHash('sha256').update(b).digest('hex');
const scope = { projectId: 3, organizationId: 2, editorId: 8, slug: 'qa-project', organizationSlug: 'qa-synthetic' };
const organization = { id: 2, slug: scope.organizationSlug, active: true, name: 'Offline', accessLevel: 'editor' };
const permissions = ['project.view', 'project.edit'];
const session = {
  authenticated: true, permissions, deniedPermissions: [], activeOrganization: organization, organizations: [organization],
  user: { id: 8, name: 'QA offline', email: 'sample@example.invalid', role: 'editor', activeOrganizationId: 2, permissions, deniedPermissions: [] },
};
const before = {
  name: 'QA offline', description: 'Original', metadataVersion: 6, createdAt: '2026-12-14T20:29:00Z',
  updatedAt: '2027-01-01T01:15:00Z', id: scope.projectId, slug: scope.slug, active: true,
  organizationId: 2, organization, accessLevel: 'editor', permissions, thumbnailStatus: 'MISSING',
  createdBy: { id: 8, name: 'Private creator' }, updatedBy: { id: 8, name: 'Private editor' },
};
const marker = 'Offline marker';
const after = { ...before, metadataVersion: 7, description: marker };
const input = {
  origin, scope, before, marker, cookie: 'maono_session=synthetic-local-only', assertAdmission: async () => {},
  assets: { entryPath: '/assets/index-a.js', entrySha256: hash('entry'), projectsPath: '/assets/Projects-b.js', projectsSha256: hash('projects') },
};

// Drive the actual route guard without installing Chromium. A request reaches
// the simulated upstream only when the guard calls route.fetch().
function fixture(change = {}) {
  const sent = [], controller = new AbortController();
  let intercept, admissions = 0, closes = 0, state = before, value = before.description;
  const frame = {};
  const request = async (path, data, method = 'GET', payload) => {
    const url = new URL(path, origin).href;
    const req = {
      method: () => method, url: () => url, frame: () => frame, resourceType: () => 'script',
      isNavigationRequest: () => false, postData: () => payload, headers: () => ({ 'content-type': 'application/json' }),
    };
    await intercept({
      request: () => req,
      abort: async () => {},
      fulfill: async () => {},
      async fetch(options) {
        sent.push({ path, method, options });
        if (method === 'PATCH' && change.lost) throw new Error('PRIVATE EXCEPTION ' + input.cookie);
        return {
          url: () => path === '/api/session' && change.sessionRedirect ? 'https://invalid.example/api/session' : url,
          headers: () => ({ 'content-type': 'application/json' }),
          body: () => Buffer.from(data), json: () => data,
          status: () => method === 'PATCH' ? change.status ?? 200 : 200,
        };
      },
    });
  };
  const load = async () => {
    await request(input.assets.entryPath, 'entry');
    await request(input.assets.projectsPath, state === after && change.assetDrift ? 'other' : 'projects');
    await request('/api/session', { ...session, ...change.session });
    const projects = change.duplicate ? [state, state] : [state === after && change.stale ? before : state];
    if (state !== after || !change.skipReloadList) await request('/api/projects', { ok: true, projects });
    if (state === after ? change.doubleReload : change.doubleInitial) await request('/api/projects', { ok: true, projects });
    if (change.early) await request(endpoint, {}, 'PATCH');
  };
  const click = async name => {
    if (name === 'Editar informações') {
      await request(endpoint, { ok: true, project: { ...state, ...change.metadata } });
      value = state.description;
    }
    if (name !== 'Salvar alterações') return;
    const body = JSON.stringify({ name: before.name, description: value, metadataVersion: 6, ...change.body });
    const send = () => request(change.path ?? endpoint, { ok: true, project: after }, change.method ?? 'PATCH', body);
    await (change.twice ? Promise.all([send(), send()]) : send());
    state = after;
    const refresh = () => request('/api/projects', { ok: true, projects: change.refreshProjects ?? [state] });
    await (change.doubleRefresh ? Promise.all([refresh(), refresh()]) : refresh());
  };
  const text = {
    'Criado em': '14 de dez. de 2026, 17:29',
    'Última alteração em': change.display ?? '31 de dez. de 2026, 22:15',
  };
  const locator = label => ({
    locator: selector => locator(selector === 'dd' ? label : selector), filter: ({ has }) => locator(has),
    getByRole: (_role, options) => locator(String(options.name)),
    getByLabel: () => locator(''), waitFor: async () => {}, click: async () => click(label),
    inputValue: async () => label.includes('Título') ? before.name : value,
    fill: async next => { if (label.includes('Descrição')) value = next; },
    innerText: async () => text[label],
    getAttribute: async key => {
      if (key === 'data-project-slug' && label === 'INFORMAÇÕES DO PROJETO') {
        if (change.noPanelSlug) return null;
        if (state === after && change.wrongSlugAfterReload) return 'other-project';
        return change.panelSlug ?? state.slug;
      }
      if (key !== 'data-metadata-version' || change.noPanelVersion) return null;
      if (state === after && change.stalePanelAfterReload) return String(before.metadataVersion);
      return change.panelVersion ?? String(state.metadataVersion);
    },
    scrollIntoViewIfNeeded: async () => {},
    evaluate: async evaluateHistory => {
      if (label === 'INFORMAÇÕES DO PROJETO') return; // No fonts or animations in this fixture.
      if (change.history) {
        // Exercise the real shape guard. Any geometry read here would already
        // be too late: no private or mislabeled cell may enter the crop.
        const labels = ['Organização', 'Criado por', 'Criado em', 'Última alteração por', 'Última alteração em'];
        const children = labels.map(textContent => ({
          matches: tag => tag === 'div',
          children: [{ matches: tag => tag === 'dt', textContent }, { matches: tag => tag === 'dd' }],
        }));
        change.history(children);
        return evaluateHistory({ children });
      }
      return change.crop ? null : { width: 10, height: 10, x: 8, y: 12 };
    },
  });
  const page = {
    ...locator(''), url: () => origin + '/projects', getByText: label => label,
    setDefaultTimeout() {}, mainFrame: () => frame, goto: load, reload: load, evaluate: async () => true,
    screenshot: async () => {
      if (!change.wrongSize) return Buffer.alloc(0);
      const bytes = Buffer.alloc(65);
      bytes.write('89504e470d0a1a0a', 'hex');
      bytes.writeUInt32BE(11, 16);
      bytes.writeUInt32BE(10, 20);
      return bytes;
    },
  };
  const context = {
    addCookies: async () => {}, cookies: async url => {
      assert.ok(url === origin + endpoint || url === origin + '/api/projects');
      const changed = (change.lateCookie && admissions) || (change.refreshCookie && state === after);
      return [{ name: 'maono_session', value: changed ? 'other' : change.cookie ?? 'synthetic-local-only' }];
    },
    newPage: async () => page, route: async (_pattern, callback) => { intercept = callback; }, routeWebSocket: async () => {},
  };
  const chromium = { launch: async () => ({
    newContext: async () => context, close: async () => { closes++; },
  }) };
  const run = () => editInBrowser({ ...input, chromium, signal: controller.signal, assertAdmission: async () => {
    admissions++;
    if (change.cancel) controller.abort();
    if (change.denied) throw new Error('PRIVATE EXCEPTION ' + input.cookie);
  } });
  return { run, sent, get admissions() { return admissions; }, get closes() { return closes; } };
}

function checkLaunchEnv(env) {
  const allowed = process.platform === 'win32'
    ? ['SystemRoot', 'USERPROFILE', 'LOCALAPPDATA', 'TEMP', 'TMP']
    : ['HOME', 'TMPDIR', 'LANG', 'PATH'];
  // Never print process.env as an assertion operand, even on regression.
  assert.ok(env && env !== process.env);
  assert.deepEqual(Object.keys(env).sort(), allowed.filter(name => process.env[name]).sort());
  for (const name of Object.keys(env)) assert.ok(env[name] === process.env[name]);
}

test('RF20 | Chromium receives only the required system environment, never operator credentials', async t => {
  const names = [
    'MAONO_ACCEPTANCE_CLOUDFLARE_API_TOKEN', 'MAONO_ACCEPTANCE_RF20_D1_READ_TOKEN',
    'MAONO_ACCEPTANCE_RF20_QA_CREDENTIALS_JSON', 'GITHUB_TOKEN', 'ACTIONS_RUNTIME_TOKEN',
    'RF20_UNRELATED_PRIVATE_VALUE',
  ];
  for (const key of names) {
    if (Object.hasOwn(process.env, key)) continue;
    process.env[key] = 'RF20-private-sentinel';
    t.after(() => { delete process.env[key]; });
  }
  let launched;
  const chromium = { async launch(options) { launched = options; throw Error('stop before browser'); } };
  await assert.rejects(editInBrowser({ ...input, chromium }), { code: 'RF20_BROWSER_UI' });
  checkLaunchEnv(launched.env);
  assert.ok(!Object.values(launched.env).includes('RF20-private-sentinel'));
});

test('RF20 | origin, cookie, slug, snapshot and asset validation precede launch', async () => {
  let launches = 0;
  const chromium = { async launch() { launches++; } };
  for (const overrides of [
    { origin: origin + '.invalid' }, { cookie: input.cookie + '; other=1' },
    { scope: { ...scope, slug: '../forbidden' } }, { marker: before.description },
    { before: { ...before, createdAt: '2026-02-30T15:01:00Z' } },
    { assets: { ...input.assets, projectsPath: '/api/session' } },
    { assets: { ...input.assets, entrySha256: 'short' } },
    { signal: AbortSignal.abort() },
  ]) {
    await assert.rejects(editInBrowser({ ...input, chromium, ...overrides }), error => error.code.startsWith('RF20_BROWSER_'));
  }
  assert.equal(launches, 0);
});

for (const [label, change, reason, admissions = 0, writes = 0] of [
  ['editor', { session: { user: { ...session.user, role: 'admin' } } }, 'IDENTITY'],
  ['organization', { session: { activeOrganization: { ...organization, id: 9 } } }, 'IDENTITY'],
  ['permission', { session: { deniedPermissions: ['project.edit'] } }, 'IDENTITY'],
  ['cookie change', { cookie: 'other' }, 'IDENTITY'],
  ['cookie change during admission', { lateCookie: true }, 'IDENTITY', 1],
  ['duplicate list target', { duplicate: true }, 'LIST'],
  ['repeated initial list', { doubleInitial: true }, 'LIST'],
  ['duplicate catalog refresh in flight', { doubleRefresh: true }, 'LIST', 1, 1],
  ['missing refresh target', { refreshProjects: [] }, 'LIST', 1, 1],
  ['duplicate refresh target', { refreshProjects: [after, after] }, 'LIST', 1, 1],
  ['cookie changed at refresh', { refreshCookie: true }, 'IDENTITY', 1, 1],
  ['stale catalog refresh', { refreshProjects: [before] }, 'SNAPSHOT', 1, 1],
  ['different editor at refresh', { refreshProjects: [{ ...after, updatedBy: { id: 9 } }] }, 'SNAPSHOT', 1, 1],
  ['different organization at refresh', { refreshProjects: [{ ...after, organizationId: 9 }] }, 'SNAPSHOT', 1, 1],
  ['different access level at refresh', { refreshProjects: [{ ...after, accessLevel: 'owner' }] }, 'SNAPSHOT', 1, 1],
  ['refresh cannot replace reload evidence', { skipReloadList: true }, 'LOAD', 1, 1],
  ['repeated list after reload', { doubleReload: true }, 'LIST', 1, 1],
  ['wrong project', { metadata: { id: 4 } }, 'SNAPSHOT'],
  ['stale version', { metadata: { metadataVersion: 5 } }, 'SNAPSHOT'],
  ['missing dialog slug', { noPanelSlug: true }, 'PANEL'],
  ['wrong dialog slug before admission', { panelSlug: 'other-project' }, 'PANEL'],
  ['wrong dialog slug after reload', { wrongSlugAfterReload: true }, 'PANEL', 1, 1],
  ['missing history version', { noPanelVersion: true }, 'PANEL'],
  ['wrong history version before admission', { panelVersion: '5' }, 'PANEL'],
  ['noncanonical history version', { panelVersion: '06' }, 'PANEL'],
  ['stale history version after reload', { stalePanelAfterReload: true }, 'PANEL', 1, 1],
  ['write before UI', { early: true }, 'WRITE'],
  ['cross-origin', { path: 'https://example.invalid/' }, 'ORIGIN'],
  ['wrong path', { path: endpoint + '?other' }, 'WRITE'],
  ['wrong method', { method: 'POST' }, 'WRITE'],
  ['protected field', { body: { slug: 'altered' } }, 'WRITE'],
  ['name change', { body: { name: 'altered' } }, 'WRITE'],
  ['unapproved description', { body: { description: 'other' } }, 'WRITE'],
  ['duplicate write in flight', { twice: true }, 'WRITE'],
  ['window refusal', { denied: true }, 'ADMISSION', 1],
  ['abort after grant', { cancel: true }, 'ABORTED', 1],
  ['session response from another URL with HTTP 200', { sessionRedirect: true }, 'REDIRECT'],
  ['redirect', { status: 307 }, 'REDIRECT', 1, 1],
  ['conflict', { status: 409 }, 'HTTP', 1, 1],
  ['lost response', { lost: true }, 'TRANSPORT', 1, 1],
  ['asset drift after reload', { assetDrift: true }, 'ASSETS', 1, 1],
  ['stale list after reload', { stale: true }, 'SNAPSHOT', 1, 1],
  ['display mismatch', { display: '01/01/2027 01:15' }, 'TIME', 1, 1],
  ['unexpected extra history row', { history: cells => cells.push(cells[0]) }, 'CROP', 1, 1],
  ['timestamp and actor swapped', { history: cells => { [cells[1], cells[2]] = [cells[2], cells[1]]; } }, 'CROP', 1, 1],
  ['extra content in timestamp cell', { history: cells => cells[4].children.push(cells[0].children[1]) }, 'CROP', 1, 1],
  ['unsafe crop', { crop: true }, 'CROP', 1, 1],
  ['PNG dimensions differ from the restricted crop', { wrongSize: true }, 'PNG', 1, 1],
  ['invalid PNG', {}, 'PNG', 1, 1],
]) {
  test('RF20 | fail closed on ' + label, async () => {
    const f = fixture(change);
    await assert.rejects(f.run(), error => {
      assert.equal(error.code, 'RF20_BROWSER_' + reason);
      assert.doesNotMatch(String(error) + JSON.stringify(error), /PRIVATE|synthetic-local-only|qa-project|Offline marker/);
      return true;
    });
    assert.equal(f.closes, 1);
    assert.equal(f.admissions, admissions);
    assert.equal(f.sent.filter(e => e.method !== 'GET').length, writes);
    for (const { options } of f.sent) {
      assert.equal(options.maxRedirects, 0);
      assert.equal(options.maxRetries, 0);
    }
  });
}

// Optional local integration after building the app. No Playwright dependency
// in the normal (pre-install) operator contract test job. No HTTP listener,
// remote session, pass-through request, browser cache, or on-disk evidence.
if (process.env.RF20_OFFLINE_BROWSER === '1') test('RF20 | isolated built application, reload and cropped real pixels', async () => {
  const { chromium } = await import('playwright');
  const dist = new URL('../dist/', import.meta.url);
  const files = readdirSync(new URL('assets/', dist));
  const entryPath = readFileSync(new URL('index.html', dist), 'utf8').match(/src="(\/assets\/index-[\w-]+\.js)"/)[1];
  const projectsPath = '/assets/' + files.find(name => /^Projects-[\w-]+\.js$/.test(name));
  const bytes = path => readFileSync(new URL(path.slice(1), dist));
  const assets = { entryPath, projectsPath, entrySha256: hash(bytes(entryPath)), projectsSha256: hash(bytes(projectsPath)) };
  let state = before;
  const calls = [];
  const local = {
    async launch(options) {
      checkLaunchEnv(options.env);
      const browser = await chromium.launch({ ...options,
        ...(process.platform === 'win32' ? { channel: 'chrome' } : {}),
        args: ['--host-resolver-rules=MAP * ~NOTFOUND', '--disable-background-networking'],
      });
      return {
        close: () => browser.close(),
        async newContext(settings) {
          const context = await browser.newContext({ ...settings, offline: true });
          // Supply only local bytes to the guard's network adapter. Even if the
          // browser requests another origin, no real fetch or continue exists.
          const register = context.route.bind(context);
          context.route = (pattern, guard) => register(pattern, route => {
            const req = route.request(), path = new URL(req.url()).pathname;
            return guard({
              request: () => req,
              abort: () => route.abort(),
              async fetch() {
                const type = { '.js': 'application/javascript', '.css': 'text/css', '.svg': 'image/svg+xml',
                  '.woff2': 'font/woff2', '.png': 'image/png' }[extname(path)];
                let data, body, contentType = 'application/json';
                if (path.startsWith('/api/')) calls.push(req.method() + ' ' + path);
                if (path === '/api/session') data = { ...session, projects: [state] };
                else if (path === '/api/projects') data = { ok: true, projects: [state] };
                else if (path === endpoint) {
                  if (req.method() === 'PATCH') state = after;
                  data = { ok: true, project: state };
                } else if (path === '/projects') {
                  body = bytes('/index.html');
                  contentType = 'text/html; charset=utf-8';
                } else if (/^\/(?:assets|images)\/[\w.-]+$/.test(path)) {
                  body = bytes(path);
                  contentType = type || 'application/octet-stream';
                } else {
                  body = Buffer.alloc(0);
                  contentType = 'application/octet-stream';
                }
                return {
                  headers: () => ({ 'content-type': contentType }), body: () => body ?? Buffer.from(JSON.stringify(data)),
                  json: () => data, status: () => 200, url: () => req.url(),
                };
              },
              fulfill: ({ response }) => route.fulfill({ headers: response.headers(), body: response.body() }),
            });
          });
          return context;
        },
      };
    },
  };
  const result = await editInBrowser({ ...input, assets, chromium: local, assertAdmission: async () => { calls.push('ADMIT'); } });
  assert.deepEqual(calls, [
    'GET /api/session', 'GET /api/projects', 'GET ' + endpoint, 'ADMIT', 'PATCH ' + endpoint, 'GET /api/projects',
    'GET /api/session', 'GET /api/projects', 'GET ' + endpoint,
  ]);
  for (const key of ['patch', 'get', 'lista']) assert.deepEqual(result[key], after);
  assert.match(result.tela.criadoEm, /14.*dez.*2026.*17:29/);
  assert.match(result.tela.alteradoEm, /31.*dez.*2026.*22:15/);
  assert.ok(result.png.readUInt32BE(16) < 400 && result.png.readUInt32BE(20) < 250);
});
