import assert from 'node:assert/strict';
import test from 'node:test';
import { expect } from '@playwright/test';
import { localRequest, openRoadmapBrowser } from './helpers/roadmap-browser-fixture.mjs';
import { panelFixture, handlers } from './helpers/roadmap-panel-fixture.mjs';

async function setup(t, user = 6, viewport) {
  const f = panelFixture(t);
  await f.change(1);
  await f.change(2);
  const { page, button } = await openRoadmapBrowser(t, f, user, { viewport });
  await page.route('https://local.invalid/admin**', (route) => route.fulfill({ path: 'dist/index.html' }));
  await page.route('**/api/**', async (route) => {
    const handler = handlers[new URL(route.request().url()).pathname];
    if (!handler) return route.fallback();
    const request = await localRequest(page, route.request());
    const result = await handler({ env: f.env, request });
    await route.fulfill({
      status: result.status,
      body: await result.text(),
      headers: Object.fromEntries(result.headers),
    });
  });
  const focus = () => page.evaluate(() => window.dispatchEvent(new Event('focus')));
  const tab = page.locator('.mm-sidebar-item').filter({ hasText: 'Roadmaps consolidados' });
  return { ...f, page, button, focus, tab };
}

test('P1: pause, filters, canonical detail, history, back, partial and final revocation', async (t) => {
  const { page, button, db, change, focus, tab } = await setup(t);
  await page.goto('/projects');
  await tab.click();
  await expect(button('Consultar Alfa')).toBeVisible();
  db.exec('UPDATE organizations SET active=0 WHERE id=1');
  await focus();
  await expect(page.locator('.rm-panel-grid')).toContainText('Pausada');
  await page.getByRole('searchbox', { name: 'Buscar', exact: true }).fill('Alfa');
  await button('Filtrar').press('Enter');
  await expect(button('Consultar Beta')).toHaveCount(0);
  await button('Consultar Alfa').click();
  await expect(page.locator('.rm-panel')).toContainText('Histórico Alfa');
  await expect(page.getByText('Abrir no Roadmap de origem')).toHaveAttribute(
    'href',
    '/projects?rm_org=1&rm_plan=10&rm_initiative=10',
  );
  await button('Voltar aos resultados').click();
  await expect(page.getByRole('searchbox', { name: 'Buscar', exact: true })).toHaveValue('Alfa');
  await button('Limpar').click();
  await expect(button('Consultar Beta')).toBeVisible();
  await change(1, 'revoke');
  await focus();
  await expect(button('Consultar Alfa')).toHaveCount(0);
  await expect(button('Consultar Beta')).toBeVisible();
  await change(2, 'revoke');
  await focus();
  await expect(tab).toHaveCount(0);
  await expect(page.locator('.rm-panel')).toHaveCount(0);
});

for (const change of ['revoke', 'unlink', 'switch']) {
  test('P1: delayed successful detail discarded after ' + change, async (t) => {
    const f = await setup(t);
    const { page, button, focus } = f;
    await page.goto('/projects?panel=1');
    await expect(button('Consultar Alfa')).toBeVisible();
    await page.evaluate(() => {
      const json = Response.prototype.json;
      Response.prototype.json = async function () {
        const data = await json.call(this);
        if (data.detail?.plan === 10) {
          Response.prototype.json = json;
          await new Promise((resolve) => {
            window.releasePanel = resolve;
          });
        }
        return data;
      };
    });
    await button('Consultar Alfa').click();
    await page.waitForFunction(() => typeof window.releasePanel === 'function');
    if (change === 'switch') {
      await page.locator('[aria-label*="Trocar organização ativa"]').first().click();
      await page.locator('[role="option"]').filter({ hasText: 'Organização secundária' }).first().click();
      await expect(page.locator('.rm-panel')).toHaveCount(0);
      await expect(page).not.toHaveURL(/panel=1/);
    } else {
      if (change === 'revoke') await f.change(1, 'revoke');
      else f.db.exec('DELETE FROM organization_users WHERE user_id=6 AND organization_id=1');
      await focus();
      await expect(button('Voltar à lista')).toBeVisible();
    }
    await page.evaluate(async () => {
      window.releasePanel();
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    });
    await expect(page.getByText('Histórico Alfa')).toHaveCount(0);
    if (change !== 'switch') {
      await button('Voltar à lista').click();
      await expect(button('Consultar Beta')).toBeVisible();
      await expect(button('Consultar Alfa')).toHaveCount(0);
    }
  });
}

test('P1: Super Admin has only the global entry and a separate access screen', async (t) => {
  const { page, tab, button, db } = await setup(t, 1);
  await page.goto('/projects');
  await expect(page.locator('.mm-sidebar-item').first()).toBeVisible();
  await expect(tab).toHaveCount(0);
  await page.goto('/admin?section=roadmapPanel');
  await expect(button('Consultar Beta')).toBeVisible();
  await expect(button('Consultar Alfa')).toBeVisible();
  await expect(page.locator('.rm-panel')).not.toContainText('Conceder consulta');
  await page.goto('/admin?section=roadmapAccess');
  await page.locator('.rm-panel select').selectOption('1');
  await button('Revogar consulta').click();
  await expect(button('Conceder consulta')).toHaveCount(2);
  assert.equal(
    db.prepare('SELECT action FROM roadmap_panel_events ORDER BY id DESC LIMIT 1').get().action,
    'revoke',
  );
});

test('P1: mobile layout and network error remove stale data and allow retry', async (t) => {
  const { page, button } = await setup(t, 6, { width: 390, height: 844 });
  await page.goto('/projects?panel=1');
  await expect(button('Consultar Alfa')).toBeVisible();
  assert.ok(await page.locator('.rm-panel').evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  await page.route('**/api/roadmap-panel?detail=10', (route) => route.abort(), { times: 1 });
  await button('Consultar Alfa').click();
  await expect(button('Tentar novamente')).toBeVisible();
  await expect(page.getByText('Histórico Alfa')).toHaveCount(0);
  await button('Tentar novamente').click();
  await expect(page.getByText('Histórico Alfa')).toBeVisible();
});
