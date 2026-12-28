import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join, sep } from 'node:path';
import { chromium, expect, firefox, webkit } from '@playwright/test';
import { onRequest as index } from '../../functions/api/organizations/[id]/roadmaps.js';
import { onRequest as gantt } from '../../functions/api/organizations/[id]/roadmaps/[roadmapId].js';
import { onRequest as editor } from '../../functions/api/organizations/[id]/roadmaps/[roadmapId]/strategy-edit.js';
import { onRequest as horizon } from '../../functions/api/organizations/[id]/roadmaps/[roadmapId]/horizon.js';
import { onRequest as board } from '../../functions/api/organizations/[id]/roadmaps/[roadmapId]/board.js';
import { onRequest as plans } from '../../functions/api/organizations/[id]/roadmaps/strategy-plans.js';

// Build first. Serve the compiled Projects route from disk, with synthetic session
// and navigation. All Roadmap requests use the real handlers and a disposable DB.
const dist = join(process.cwd(), 'dist');
const origin = 'https://local.invalid';
const engine = new Map([['chromium', chromium], ['firefox', firefox], ['webkit', webkit]])
  .get(process.env.E2_BROWSER ?? 'chromium');
const isRefresh = url => url.pathname === '/api/organizations/1/roadmaps/10' && url.searchParams.get('search') === 'Tarefa';

// WebKit omits Cookie on intercepted requests. Only forward the disposable
// session actually present in this context for this exact mock origin.
export async function localRequest(page, req) {
  const url = new URL(req.url());
  assert.equal(url.origin, origin);
  const headers = await req.allHeaders();
  if (engine === webkit && !headers.cookie) {
    const cookies = await page.context().cookies(url.href);
    const session = cookies.find(c => c.name === 'maono_session' && /^offline-session-\d+$/.test(c.value));
    if (session) headers.cookie = 'maono_session=' + session.value;
  }
  return new Request(url, { method: req.method(), headers, body: req.postData() });
}

export async function openRoadmapBrowser(t, f, userId, { viewport = { width: 1440, height: 900 } } = {}) {
  assert.ok(existsSync(join(dist, 'index.html')), 'Run npm run build before testing the compiled Roadmap');
  assert.ok(engine, 'Expected E2_BROWSER to be chromium, firefox or webkit');
  const browser = await engine.launch();
  const page = await browser.newPage({ locale: 'pt-BR', serviceWorkers: 'block', viewport, baseURL: origin });
  const release = Promise.withResolvers();
  const posts = [], failures = [];
  t.after(async () => {
    release.resolve();
    await page.unrouteAll({ behavior: "wait" });
    await browser.close();
    assert.deepEqual(failures, []);
  });
  page.setDefaultTimeout(10000);
  page.on('pageerror', error => failures.push(error.message));
  await page.context().addCookies([{ url: origin, name: 'maono_session', value: 'offline-session-' + userId }]);
  let organizationId = 1;
  const organizations = [
    { id: 1, name: 'Alfa', slug: 'alpha', active: true },
    { id: 2, name: 'Organização secundária', slug: 'beta', active: true },
  ];
  const session = () => ({
    authenticated: true, projects: [], organizations,
    activeOrganization: organizations.find(org => org.id === organizationId),
    user: { id: userId, name: 'Operador', email: 'qa@example.test', role: userId === 1 ? 'super_admin' : 'admin',
      organizationId, activeOrganizationId: organizationId, permissions: ['roadmap.view'] },
  });

  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url()), path = url.pathname;
    if (url.origin !== origin) return route.abort();
    if (!path.startsWith('/api/')) {
      const asset = join(dist, path === '/projects' ? 'index.html' : path);
      if (!asset.startsWith(dist + sep) || !existsSync(asset)) return route.abort();
      return route.fulfill({ path: asset });
    }
    if (path === '/api/session') return route.fulfill({ json: session() });
    if (path === '/api/session/active-organization' && req.method() === 'PUT') {
      organizationId = Number(req.postDataJSON().organizationId);
      f.db.prepare('UPDATE sessions SET active_organization_id=? WHERE user_id=?').run(organizationId, userId);
      return route.fulfill({ json: { ok: true, ...session() } });
    }
    const match = path.match(/^\/api\/organizations\/(\d+)\/roadmaps(?:\/(strategy-plans|\d+)(?:\/(strategy-edit|horizon|board))?)?$/);
    if (match) {
      if (isRefresh(url)) await release.promise;
      const request = await localRequest(page, req);
      if (req.method() === 'POST') posts.push(path);
      const handler = match[3] ? { horizon, board, 'strategy-edit': editor }[match[3]]
        : match[2] === 'strategy-plans' ? plans : match[2] ? gantt : index;
      const result = await handler({ request, env: f.env, params: { id: match[1], roadmapId: match[2] } });
      return route.fulfill({ status: result.status, headers: Object.fromEntries(result.headers), body: await result.text() });
    }
    if (req.method() !== 'GET' || path.includes('/roadmaps')) failures.push(req.method() + ' ' + path);
    return route.fulfill({ json: { ok: true, projects: [], notifications: [], unreadCount: 0, jobs: [], enabled: false } });
  });

  const button = name => page.getByRole('button', { name, exact: true });
  const roadmap = page.locator('.mm-sidebar-item').filter({ hasText: 'Roadmap' });
  return { page, button, roadmap, posts, release };
}

export async function openRoadmapPage(t, f, userId, inFlight = false) {
  const { page, button, roadmap, posts, release } = await openRoadmapBrowser(t, f, userId);
  await page.goto('/projects');
  await roadmap.click();
  const selector = page.locator('.roadmap-header-actions select').first();
  await expect(selector.locator('option[value="10"]')).toHaveCount(1);
  await expect(selector).toBeEnabled();
  if (await selector.inputValue() !== '10') await selector.selectOption('10');
  await expect(page.locator('.roadmap-gantt-row').first()).toContainText('Tarefa Alfa');

  if (inFlight) {
    // A search refresh can already be in flight when the modal opens. Hold it
    // before the handler checks access, then finish it after the state change.
    const started = page.waitForRequest(req => isRefresh(new URL(req.url())));
    await page.getByRole('searchbox', { name: 'Buscar tarefa' }).fill('Tarefa');
    await started;
  }
  const finishRefresh = async status => {
    const response = page.waitForResponse(res => isRefresh(new URL(res.url())));
    if (!inFlight) {
      // The modal makes the toolbar inert. Use its native input event to
      // initiate a real filter refresh after typing and pausing.
      await page.locator('.roadmap-workspace input[type="search"]').evaluate(input => {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        setter.call(input, 'Tarefa');
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
    }
    release.resolve();
    assert.equal((await response).status(), status);
  };
  return { page, button, roadmap, posts, finishRefresh };
}
