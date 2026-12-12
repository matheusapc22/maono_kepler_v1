import assert from 'node:assert/strict';
import test from 'node:test';
import { expect } from '@playwright/test';
import { openRoadmapPage } from './helpers/roadmap-browser-fixture.mjs';
import { roadmapStrategyEditFixture } from './helpers/roadmap-strategy-edit-fixture.mjs';

const draft = 'Rascunho da organização Alfa';

async function openDraft(t, userId, inFlight = true) {
  const f = roadmapStrategyEditFixture(t);
  const { page, button, roadmap, posts, finishRefresh } = await openRoadmapPage(t, f, userId, inFlight);
  const title = page.locator('dialog.strategy-editor input[name="title"]');
  await button('Editar estratégia').click();
  await page.getByRole('combobox', { name: 'Objetivo', exact: true }).selectOption('10');
  await expect(title).toHaveValue('Objetivo Alfa');
  await title.fill(draft);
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
