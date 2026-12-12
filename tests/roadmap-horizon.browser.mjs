import assert from 'node:assert/strict';
import { join } from 'node:path';
import test from 'node:test';
import { expect } from '@playwright/test';
import { openRoadmapPage } from './helpers/roadmap-browser-fixture.mjs';
import { roadmapStrategyEditFixture } from './helpers/roadmap-strategy-edit-fixture.mjs';

const endpoint = '/api/organizations/1/roadmaps/10/horizon';
const reason = 'A equipe validou o escopo do piloto com a organização Alfa.';
const review = '2030-03-21';

async function openDecision(t, userId, { nominate = true, evidence = false } = {}) {
  const f = roadmapStrategyEditFixture(t);
  f.env.ROADMAP_HORIZON_V1 = 'true';
  // A nominated manager does not need a separate grant to edit the strategy.
  f.db.exec("UPDATE user_permissions SET active=0 WHERE user_id=5 AND permission='roadmap.strategy.edit'");
  if (nominate) assert.equal((await f.nominate()).status, 200);
  const { page, button, posts, finishRefresh } = await openRoadmapPage(t, f, userId);
  if (userId === 5) await expect(button('Editar estratégia')).toHaveCount(0);
  await button('Decidir horizonte').click();
  const dialog = page.getByRole('dialog', { name: 'Decidir horizonte' });
  const field = name => dialog.locator('[name="' + name + '"]');
  await field('initiativeId').selectOption('10');
  await field('horizon').selectOption('next');
  await field('reason').fill(reason);
  await expect(button('Salvar decisão')).toBeDisabled();
  await field('reason').fill('  ');
  await field('nextReviewOn').fill(review);
  await expect(button('Salvar decisão')).toBeDisabled();
  await field('reason').fill(reason);
  if (evidence) await field('evidenceId').selectOption('10');
  await expect(button('Salvar decisão')).toBeEnabled();

  const screenshot = async name => {
    if (process.env.E1C_EVIDENCE_DIR) await page.screenshot({ path: join(process.env.E1C_EVIDENCE_DIR, name + '.png') });
  };
  const active = value => f.db.prepare('UPDATE organizations SET active=? WHERE id=1').run(value);
  const task = () => f.db.prepare('SELECT * FROM roadmap_tasks WHERE id=10').get();
  const originalTask = task();
  const initiative = () => ({ ...f.db.prepare('SELECT horizon,next_review_on,version FROM roadmap_initiatives WHERE id=10').get() });
  const events = () => f.db.prepare('SELECT * FROM roadmap_horizon_events').all();

  async function submit(action, status, epoch) {
    const saved = page.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname === endpoint);
    await button(action).click();
    const response = await saved;
    assert.equal(response.status(), status);
    assert.equal(response.request().postDataJSON().operationalEpoch, epoch);
  }
  function unchanged(count) {
    assert.deepEqual(posts, Array(count).fill(endpoint));
    assert.deepEqual(initiative(), { horizon: null, next_review_on: null, version: 1 });
    assert.equal(events().length, 0);
  }
  async function locked(count) {
    await expect(button('Recarregar')).toBeEnabled();
    await expect(field('reason')).toHaveValue(reason);
    await expect(field('reason')).toBeDisabled();
    await expect(button('Confirmar')).toHaveCount(0);
    unchanged(count);
  }
  async function reload(count) {
    await button('Recarregar').click();
    await expect(button('Confirmar')).toBeEnabled();
    await expect(field('reason')).toHaveValue(reason);
    await expect(field('horizon')).toHaveValue('next');
    await expect(field('nextReviewOn')).toHaveValue(review);
    if (evidence) await expect(field('evidenceId')).toHaveValue('10');
    unchanged(count);
  }
  async function confirm(mode, count) {
    const before = f.state();
    await submit('Confirmar', 200, before.operational_epoch);
    await expect(dialog).toContainText('Decisão registrada.');
    assert.deepEqual(posts, Array(count).fill(endpoint));
    assert.deepEqual(initiative(), { horizon: 'next', next_review_on: review, version: 2 });
    const rows = events();
    assert.equal(rows.length, 1);
    const [event] = rows;
    assert.equal(event.actor_id, userId);
    assert.equal(event.decision_mode, mode);
    assert.equal(event.before_horizon, null);
    assert.equal(event.after_horizon, 'next');
    assert.equal(event.reason, reason);
    assert.equal(event.next_review_on, review);
    assert.equal(event.evidence_id, evidence ? 10 : null);
    assert.equal(event.initiative_version, 2);
    assert.equal(event.operational_epoch, before.operational_epoch);
    assert.equal(event.governance_version, before.version);
    assert.deepEqual(f.state(), before);
    assert.deepEqual(task(), originalTask);
  }
  return { f, page, dialog, field, active, finishRefresh, submit, unchanged, locked, reload, confirm, screenshot };
}

for (const [userId, mode] of [[5, 'manager'], [1, 'intervention']]) {
  test('E1-C: a full pause cycle invalidates an untouched form before the first submit for ' + mode, async t => {
    const d = await openDecision(t, userId, { evidence: userId === 1 });
    const opened = d.f.state();
    // No focus event, Gantt refresh or initiative edit between opening and submitting.
    d.active(0);
    d.active(1);
    assert.equal(d.f.state().version, opened.version);
    assert.equal(d.f.state().operational_epoch, opened.operational_epoch + 2);
    await d.submit('Salvar decisão', 409, opened.operational_epoch);
    await d.locked(1);
    await d.screenshot('ciclo-antigo-' + mode);
    await d.reload(1);
    await d.screenshot('nova-confirmacao-' + mode);
    await d.confirm(mode, 2);
    assert.equal(d.f.state().manager_user_id, 5);
  });

  test('E1-C: Gantt refresh during the pause preserves a locked draft for ' + mode, async t => {
    const d = await openDecision(t, userId);
    d.active(0);
    await d.finishRefresh(403);
    await expect(d.dialog).toContainText('Organização pausada');
    await expect(d.field('reason')).toBeVisible();
    await expect(d.page.locator('.roadmap-gantt-row')).toHaveCount(0);
    await d.dialog.locator('form').evaluate(form => form.requestSubmit());
    await d.locked(0);
    await d.screenshot('pausa-' + mode);
    d.active(1);
    await d.reload(0);
    await d.confirm(mode, 1);
  });
}

test('E1-C: replacement during a pause clears the former manager draft on recheck', async t => {
  const d = await openDecision(t, 5);
  d.active(0);
  await d.finishRefresh(403);
  await expect(d.dialog).toContainText('Organização pausada');
  await d.locked(0);
  assert.equal((await d.f.nominate(6, d.f.state().version, crypto.randomUUID(), 1, 'replace')).status, 200);
  await d.page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(d.dialog).toContainText('Você não tem permissão');
  await expect(d.field('reason')).toHaveCount(0);
  d.unchanged(0);
});

test('E1-C: a pause blocks a Super Admin fallback until resume, reload and explicit confirmation', async t => {
  const d = await openDecision(t, 1, { nominate: false });
  d.active(0);
  await d.submit('Salvar decisão', 409, 0);
  await d.locked(1);
  d.active(1);
  await d.reload(1);
  await d.confirm('fallback', 2);
  await d.dialog.locator('summary').click();
  await expect(d.dialog.getByText(reason, { exact: true })).toBeVisible();
  await d.screenshot('historico');
});

test('E1-C: an editor without an appointment cannot open a decision from the Roadmap', async t => {
  const f = roadmapStrategyEditFixture(t);
  f.env.ROADMAP_HORIZON_V1 = 'true';
  const { button } = await openRoadmapPage(t, f, 5);
  await expect(button('Editar estratégia')).toBeVisible();
  await expect(button('Decidir horizonte')).toHaveCount(0);
});

test('E1-C: a manager changing organization loses the draft and the decision button outside their mandate', async t => {
  const d = await openDecision(t, 5);
  d.f.db.exec("INSERT INTO organization_users(organization_id,user_id,access_level) VALUES(2,5,'viewer')");
  await d.page.locator('[aria-label*="Trocar organização ativa"]').first().dispatchEvent('click');
  await d.page.locator('[role="option"]').filter({ hasText: 'Organização secundária' }).first().dispatchEvent('click');
  await expect(d.dialog).toHaveCount(0);
  await d.page.locator('.mm-sidebar-item').filter({ hasText: 'Roadmap' }).click();
  await expect(d.page.locator('.roadmap-gantt-row').first()).toContainText('Tarefa Beta');
  await expect(d.page.getByRole('button', { name: 'Decidir horizonte' })).toHaveCount(0);
  d.unchanged(0);
});

test('E1-C: a fresh appointment restores the button on refresh but never revives a denied draft', async t => {
  const d = await openDecision(t, 5);
  const { f, page, dialog } = d;
  assert.equal((await f.nominate(6, f.state().version, crypto.randomUUID(), 1, 'replace')).status, 200);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(dialog).toContainText('Você não tem permissão');
  await dialog.getByRole('button', { name: 'Fechar' }).click();
  const open = page.getByRole('button', { name: 'Decidir horizonte', exact: true });
  await expect(open).toHaveCount(0);
  assert.equal((await f.nominate(5, f.state().version, crypto.randomUUID(), 1, 'replace')).status, 200);
  await d.finishRefresh(200);
  await open.click();
  await d.field('initiativeId').selectOption('10');
  await expect(d.field('reason')).toHaveValue('');
  await expect(d.field('nextReviewOn')).toHaveValue('');
  d.unchanged(0);
});
