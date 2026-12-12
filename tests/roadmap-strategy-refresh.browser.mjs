import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join, sep } from 'node:path';
import test from 'node:test';
import { chromium, expect } from '@playwright/test';
import { onRequest as index } from '../functions/api/organizations/[id]/roadmaps.js';
import { onRequest as gantt } from '../functions/api/organizations/[id]/roadmaps/[roadmapId].js';
import { onRequest as editor } from '../functions/api/organizations/[id]/roadmaps/[roadmapId]/strategy-edit.js';
import { roadmapStrategyEditFixture } from './helpers/roadmap-strategy-edit-fixture.mjs';

// Build first. Serve the compiled Projects route from disk, with synthetic session
// and navigation. All Roadmap requests use the real handlers and a disposable DB.
const dist = join(process.cwd(), 'dist');
const origin = 'https://local.invalid';
const draft = 'Rascunho da organização Alfa';
const isRefresh = url => url.pathname === '/api/organizations/1/roadmaps/10' && url.searchParams.get('search') === 'Tarefa';

async function openDraft(t, userId, inFlight = true) {
  assert.ok(existsSync(join(dist, 'index.html')), 'Run npm run build before testing the compiled Roadmap');
  const f = roadmapStrategyEditFixture(t);
  const browser = await chromium.launch();
  const page = await browser.newPage({ locale: 'pt-BR', serviceWorkers: 'block', viewport: { width: 1440, height: 900 } });
  const release = Promise.withResolvers();
  const posts = [], failures = [];
  t.after(async () => {
    release.resolve();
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
    const match = path.match(/^\/api\/organizations\/(\d+)\/roadmaps(?:\/(\d+)(\/strategy-edit)?)?$/);
    if (match) {
      if (isRefresh(url)) await release.promise;
      const request = new Request(url, { method: req.method(), headers: await req.allHeaders(), body: req.postData() });
      if (req.method() === 'POST') posts.push(path);
      const handler = match[3] ? editor : match[2] ? gantt : index;
      const result = await handler({ request, env: f.env, params: { id: match[1], roadmapId: match[2] } });
      return route.fulfill({ status: result.status, headers: Object.fromEntries(result.headers), body: await result.text() });
    }
    if (req.method() !== 'GET' || path.includes('/roadmaps')) failures.push(req.method() + ' ' + path);
    return route.fulfill({ json: { ok: true, projects: [], notifications: [], unreadCount: 0, jobs: [], enabled: false } });
  });

  const button = name => page.getByRole('button', { name, exact: true });
  const title = page.locator('dialog.strategy-editor input[name="title"]');
  const roadmap = page.locator('.mm-sidebar-item').filter({ hasText: 'Roadmap' });
  await page.goto(origin + '/projects');
  await roadmap.click();
  await expect(button('Editar estratégia')).toBeVisible();
  const selector = page.locator('.roadmap-header-actions select').first();
  if (await selector.inputValue() !== '10') await selector.selectOption('10');
  await expect(page.locator('.roadmap-gantt-row').first()).toContainText('Tarefa Alfa');

  if (inFlight) {
    // A search refresh can already be in flight when the modal opens. Hold it
    // before the handler checks access, then finish it after the state change.
    const started = page.waitForRequest(req => isRefresh(new URL(req.url())));
    await page.getByRole('searchbox', { name: 'Buscar tarefa' }).fill('Tarefa');
    await started;
  }
  await button('Editar estratégia').click();
  await page.getByRole('combobox', { name: 'Objetivo', exact: true }).selectOption('10');
  await expect(title).toHaveValue('Objetivo Alfa');
  await title.fill(draft);
  const finishRefresh = async status => {
    const response = page.waitForResponse(res => isRefresh(new URL(res.url())));
    if (!inFlight) {
      // The modal makes the toolbar inert. Use its native input event to
      // initiate a real filter refresh *after* typing and pausing.
      await page.locator('.roadmap-workspace input[type="search"]').evaluate(input => {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        setter.call(input, 'Tarefa');
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
    }
    release.resolve();
    assert.equal((await response).status(), status);
  };
  const noSave = () => {
    assert.deepEqual(posts, []);
    assert.equal(f.db.prepare('SELECT version FROM roadmap_objectives WHERE id=10').get().version, 1);
    assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM roadmap_events').get().n, 0);
  };
  return { page, button, title, roadmap, db: f.db, posts, finishRefresh, noSave };
}

for (const [id, role] of [[5, 'Admin'], [1, 'Super Admin']]) {
  test('E1-B-01: full Roadmap keeps the authorized draft across a paused refresh for ' + role, async t => {
    const { page, button, title, db, posts, finishRefresh, noSave } = await openDraft(t, id, false);
    const owner = page.locator('dialog.strategy-editor select[name="ownerId"]');
    await owner.selectOption('5');
    db.exec('UPDATE organizations SET active=0 WHERE id=1');
    await finishRefresh(403);
    await expect(page.locator('dialog.strategy-editor')).toContainText('Organização pausada');
    await expect(button('Recarregar')).toBeEnabled();
    await expect(title).toBeVisible();
    await expect(owner).toHaveValue('5');
    await expect(title).toHaveValue(draft);
    await expect(title).toBeDisabled();
    await expect(button('Salvar')).toHaveCount(0);
    await expect(page.locator('.roadmap-gantt-row')).toHaveCount(0);
    await page.locator('dialog.strategy-editor form').evaluate(form => form.requestSubmit());
    noSave();

    db.exec('UPDATE organizations SET active=1 WHERE id=1');
    const recheck = page.waitForResponse(res => res.request().method() === 'GET' && new URL(res.url()).pathname.endsWith('/strategy-edit'));
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    assert.equal((await recheck).status(), 200);
    await expect(button('Recarregar')).toBeEnabled();
    await expect(title).toBeDisabled();
    await expect(title).toHaveValue(draft);
    noSave();
    await button('Recarregar').click();
    await expect(page.locator('.roadmap-gantt-row').first()).toContainText('Tarefa Alfa');
    await expect(button('Confirmar')).toBeEnabled();
    await expect(owner).toHaveValue('5');
    await expect(title).toHaveValue(draft);
    noSave();
    await button('Confirmar').click();
    await expect.poll(() => db.prepare('SELECT title FROM roadmap_objectives WHERE id=10').get().title).toBe(draft);
    assert.deepEqual(posts, ['/api/organizations/1/roadmaps/10/strategy-edit']);
    assert.equal(db.prepare('SELECT owner_id FROM roadmap_objectives WHERE id=10').get().owner_id, 5);
    assert.equal(db.prepare('SELECT version FROM roadmap_objectives WHERE id=10').get().version, 2);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM roadmap_events').get().n, 1);
  });
}

for (const paused of [false, true]) {
  test('E1-B-01: revocation clears the draft on refresh while ' + (paused ? 'paused' : 'active'), async t => {
    const { db, page, title, finishRefresh, noSave } = await openDraft(t, 5);
    if (paused) db.exec('UPDATE organizations SET active=0 WHERE id=1');
    db.exec("UPDATE user_permissions SET active=0 WHERE user_id=5 AND permission='roadmap.strategy.edit'");
    await finishRefresh(paused ? 403 : 200);
    await expect(page.locator('dialog.strategy-editor')).toContainText('Você não tem permissão');
    await expect(title).toHaveCount(0);
    noSave();
  });
}

test('E1-B-01: switching organizations removes the draft even when the Admin can edit both', async t => {
  const { db, page, title, roadmap, button, noSave } = await openDraft(t, 5, false);
  db.exec(`INSERT INTO organization_users(organization_id,user_id,access_level) VALUES(2,5,'viewer');
    INSERT INTO user_permissions(user_id,organization_id,permission) VALUES(5,2,'roadmap.strategy.edit')`);
  // Dispatch through the real switcher to simulate a context change while
  // the native modal prevents ordinary pointer access to the sidebar.
  await page.locator('[aria-label*="Trocar organização ativa"]').first().dispatchEvent('click');
  await page.locator('[role="option"]').filter({ hasText: 'Organização secundária' }).first().dispatchEvent('click');
  await expect(title).toHaveCount(0);
  await roadmap.click();
  await expect(page.locator('.roadmap-gantt-row').first()).toContainText('Tarefa Beta');
  await button('Editar estratégia').click();
  await expect(title).toHaveValue('');
  noSave();
});

test('E1-B-01: revocation during a pause clears an already preserved draft on recheck', async t => {
  const { page, title, db, finishRefresh, noSave } = await openDraft(t, 5);
  db.exec('UPDATE organizations SET active=0 WHERE id=1');
  await finishRefresh(403);
  const dialog = page.locator('dialog.strategy-editor');
  await expect(dialog).toContainText('Organização pausada');
  await expect(title).toHaveValue(draft);
  await expect(title).toBeDisabled();
  db.exec("UPDATE user_permissions SET active=0 WHERE user_id=5 AND permission='roadmap.strategy.edit'");
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(dialog).toContainText('Você não tem permissão');
  await expect(title).toHaveCount(0);
  noSave();
});
