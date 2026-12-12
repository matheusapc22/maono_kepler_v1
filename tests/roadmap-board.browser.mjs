import assert from 'node:assert/strict';
import { join } from 'node:path';
import test from 'node:test';
import { expect } from '@playwright/test';
import { onRequest as session } from '../functions/api/session.js';
import { openRoadmapBrowser, openRoadmapPage } from './helpers/roadmap-browser-fixture.mjs';
import { roadmapStrategyEditFixture } from './helpers/roadmap-strategy-edit-fixture.mjs';

const detailUrl = '/projects?rm_org=1&rm_plan=10&rm_initiative=10';
const taskUrl = detailUrl + '&rm_task=111';
const title = 'Mapear a cobertura municipal';
const task = 'Validar os limites municipais';
const detail = '[data-initiative-detail="10"]';
const card = '[data-initiative-id="10"]';
const deny = "INSERT INTO user_permission_denials(user_id,organization_id,permission) VALUES(5,1,'roadmap.view')";
const pause = 'UPDATE organizations SET active=0 WHERE id=1';
const resume = 'UPDATE organizations SET active=1 WHERE id=1';

async function fixture(t) {
  const f = roadmapStrategyEditFixture(t);
  f.env.ROADMAP_HORIZON_V1 = 'true';
  f.db.exec(`
    UPDATE organizations SET name='Alfa' WHERE id=1;
    UPDATE roadmap_phases SET name='Validação' WHERE id=10;
    UPDATE roadmap_objectives SET title='Ampliar a cobertura regional',
      expected_outcome='Cobrir os 12 municípios do piloto', indicator='Municípios mapeados' WHERE id=10;
    UPDATE roadmap_initiatives SET title='${title}', owner_id=5, horizon='now', next_review_on='2030-01-25',
      hypothesis='O mapa permite localizar áreas sem atendimento.' WHERE id=10;
    INSERT INTO roadmap_objectives(id,organization_id,roadmap_id,title) VALUES(30,1,10,'Melhorar a qualidade dos dados');
    INSERT INTO roadmap_initiatives(id,organization_id,roadmap_id,objective_id,title,horizon,next_review_on) VALUES
      (31,1,10,30,'Revisar as fontes de dados','now','2030-02-01'),
      (32,1,10,10,'Priorizar regiões do piloto','next','2030-02-21'),
      (33,1,10,30,'Consolidar indicadores regionais','later','2030-03-04'),
      (34,1,10,10,'Consultar as equipes locais',NULL,NULL);
  `);
  // The selected task is outside the first Gantt page and the initial search.
  const insert = f.db.prepare(`
    INSERT INTO roadmap_tasks(id,organization_id,roadmap_id,phase_id,title,start_date,end_date,
      duration_days,status,progress,priority,sort_order,created_by)
    VALUES(?,1,10,10,?,'2026-04-20','2026-07-24',96,'in_progress',65,'high',?,1)`);
  for (let id = 101; id <= 111; id++) insert.run(id, id === 111 ? task : 'Medir área ' + id, id);
  f.db.exec(`
    INSERT INTO roadmap_dependencies(organization_id,roadmap_id,predecessor_task_id,successor_task_id,created_by)
      VALUES(1,10,10,111,1);
    INSERT INTO roadmap_comments(organization_id,roadmap_id,task_id,author_user_id,content)
      VALUES(1,10,111,1,'Conferir o perímetro.');
    INSERT INTO roadmap_initiative_tasks(organization_id,roadmap_id,initiative_id,task_id,is_primary)
      VALUES(1,10,10,111,1);
  `);
  assert.equal((await f.nominate()).status, 200);
  return f;
}

function execution(f) {
  return ['tasks', 'phases', 'comments', 'dependencies'].map(table =>
    f.db.prepare('SELECT * FROM roadmap_' + table + ' ORDER BY id').all());
}

async function screenshot(page, name) {
  if (process.env.E2_EVIDENCE_DIR) {
    await page.screenshot({ path: join(process.env.E2_EVIDENCE_DIR, name + '.png'), animations: 'disabled' });
  }
}

async function checkTask(page) {
  const row = page.locator('.roadmap-gantt-row');
  await expect(row).toHaveCount(1);
  await expect(row).toContainText(task);
  await expect(row).toContainText('Validação');
  await expect(row.locator('.roadmap-task-bar')).toHaveAttribute('aria-label',
    /20 de abr\. de 2026 a 24 de jul\. de 2026, 65% concluído/);
  await expect(page.getByRole('heading', { name: 'Gantt · Tarefa #111' })).toBeVisible();
}

async function unavailable(page) {
  await expect(page.getByText(/Estratégia indisponível|Você não possui permissão para acessar Roadmap/).first()).toBeVisible();
  await expect(page.locator('[data-horizon], [data-initiative-id], [data-initiative-detail], .roadmap-gantt-row')).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText(title);
  await expect(page.locator('body')).not.toContainText(task);
  await expect(page.locator('body')).not.toContainText(/Objetivo Beta|Tarefa Beta|Iniciativa Beta/);
}

test('E2: keyboard round trip from the filtered board to the linked Gantt task and back preserves execution', async t => {
  const f = await fixture(t);
  const before = execution(f);
  const { page, button, posts } = await openRoadmapPage(t, f, 5);
  const rows = page.locator('.roadmap-gantt-row');
  await expect(rows).toHaveCount(10);
  await expect(rows.filter({ hasText: task })).toHaveCount(0);
  await page.getByRole('searchbox', { name: 'Buscar tarefa' }).fill('Alfa');
  await expect(rows).toHaveCount(1);
  await button('Estratégia').press('Enter');
  const board = page.getByRole('region', { name: 'Quadro estratégico' });
  const cards = board.locator('[data-initiative-id]');
  await expect(cards).toHaveCount(5);
  await expect(board.locator('[draggable="true"]')).toHaveCount(0);
  for (const [key, count] of [['now', 2], ['next', 1], ['later', 1], ['unset', 1]]) {
    const column = board.locator('[data-horizon="' + key + '"]');
    await expect(column.locator('[data-initiative-id]')).toHaveCount(count);
    await expect(column.locator('h3 span')).toHaveText(String(count));
  }
  await screenshot(page, '01-quadro');
  const search = board.getByLabel('Buscar iniciativa');
  const objective = board.locator('select[aria-label="Objetivo"]');
  const horizon = board.locator('select[aria-label="Horizonte"]');
  await search.fill('Beta');
  await expect(board).toHaveAttribute('aria-busy', 'false');
  await expect(board).toContainText('Nenhuma iniciativa encontrada');
  await expect(cards).toHaveCount(0);
  await search.fill('');
  await expect(cards).toHaveCount(5);
  await objective.selectOption('10');
  await expect(cards).toHaveCount(3);
  await horizon.selectOption('now');
  await expect(cards).toHaveCount(1);
  await search.fill('cobertura');
  await expect(cards).toContainText(title);
  await board.locator(card).press('Enter');
  const link = page.locator(detail + ' [data-task-id="111"] a');
  await expect(link).toContainText('Ver no Gantt');
  await expect(link).toHaveAttribute('href', taskUrl);
  await screenshot(page, '05-detalhe');
  await link.press('Enter');
  await checkTask(page);
  await screenshot(page, '02-gantt');
  await button('Voltar à estratégia').press('Enter');
  await expect(page.locator(detail)).toContainText(title);
  await expect(cards).toHaveCount(1);
  await expect(search).toHaveValue('cobertura');
  await expect(objective).toHaveValue('10');
  await expect(horizon).toHaveValue('now');
  await page.goto(taskUrl);
  await checkTask(page);
  assert.deepEqual(posts, []);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM roadmap_events').get().n, 0);
  assert.deepEqual(execution(f), before);
});

test('E2: editing a link uses E1-B, moving a card requires E1-C and reconfirmation after a pause cycle', async t => {
  const f = await fixture(t);
  const before = execution(f);
  const { page, button, posts } = await openRoadmapBrowser(t, f, 5);
  await page.goto(detailUrl);
  const selected = page.locator(detail);
  await button('Vincular tarefa').click();
  const edit = page.getByRole('dialog', { name: 'Editar estratégia' });
  await edit.getByLabel('Buscar tarefa por título ou ID').fill('#10');
  await edit.locator('select[aria-label="Tarefa"]').selectOption('10');
  await edit.locator('select[name="action"]').selectOption('support');
  await button('Salvar').click();
  await expect(edit).toContainText('Alterações salvas.');
  await edit.getByRole('button', { name: 'Fechar' }).click();
  await expect(selected.locator('[data-task-id="10"]')).toContainText('Tarefa Alfa');
  const editEndpoint = '/api/organizations/1/roadmaps/10/strategy-edit';
  const endpoint = '/api/organizations/1/roadmaps/10/horizon';
  assert.deepEqual(posts, [editEndpoint]);
  await button('Decidir horizonte').click();
  const dialog = page.getByRole('dialog', { name: 'Decidir horizonte' });
  const reason = 'Aguardar a revisão da malha municipal.';
  await expect(dialog.locator('[name="initiativeId"]')).toHaveValue('10');
  await dialog.locator('[name="horizon"]').selectOption('next');
  await dialog.locator('[name="reason"]').fill(reason);
  await dialog.locator('[name="nextReviewOn"]').fill('2030-03-21');
  const submit = async (action, status) => {
    const saved = page.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname === endpoint);
    await button(action).click();
    assert.equal((await saved).status(), status);
  };
  f.db.exec(pause + ';' + resume);
  await submit('Salvar decisão', 409);
  await expect(dialog.locator('[name="reason"]')).toHaveValue(reason);
  await expect(dialog.locator('[name="reason"]')).toBeDisabled();
  await button('Recarregar').click();
  await expect(button('Confirmar')).toBeEnabled();
  const events = () => f.db.prepare('SELECT * FROM roadmap_horizon_events').all();
  assert.equal(events().length, 0);
  assert.equal(f.db.prepare('SELECT horizon FROM roadmap_initiatives WHERE id=10').get().horizon, 'now');
  assert.deepEqual(posts, [editEndpoint, endpoint]);
  await submit('Confirmar', 200);
  await expect(dialog).toContainText('Decisão registrada.');
  await dialog.getByRole('button', { name: 'Fechar' }).click();
  await expect(page.locator('[data-horizon="next"] ' + card)).toContainText(title);
  assert.deepEqual(posts, [editEndpoint, endpoint, endpoint]);
  assert.deepEqual(events().map(e => [e.initiative_id, e.before_horizon, e.after_horizon, e.reason]), [[10, 'now', 'next', reason]]);
  assert.deepEqual(f.db.prepare('SELECT * FROM roadmap_events').all().map(e => [e.task_id, e.event_type]), [[10, 'strategy.tasks.link']]);
  assert.deepEqual(execution(f), before);
});

test('E2: revocation detected by E1-C submission clears the modal and board without a focus event', async t => {
  const f = await fixture(t);
  const { page, button, posts } = await openRoadmapBrowser(t, f, 5);
  await page.goto(detailUrl);
  await button('Decidir horizonte').click();
  const dialog = page.getByRole('dialog', { name: 'Decidir horizonte' });
  await dialog.locator('[name="horizon"]').selectOption('next');
  await dialog.locator('[name="reason"]').fill('Rever o cronograma de validação.');
  await dialog.locator('[name="nextReviewOn"]').fill('2030-03-21');
  await expect(button('Salvar decisão')).toBeEnabled();
  f.db.exec(deny);
  const response = page.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname.endsWith('/horizon'));
  await button('Salvar decisão').click();
  assert.ok([403, 404].includes((await response).status()));
  await unavailable(page);
  await expect(dialog).toHaveCount(0);
  assert.deepEqual(posts, ['/api/organizations/1/roadmaps/10/horizon']);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM roadmap_horizon_events').get().n, 0);
  assert.equal(f.db.prepare('SELECT horizon FROM roadmap_initiatives WHERE id=10').get().horizon, 'now');
});

test('E2: an empty plan displays zero totals after loading without backfilling data', async t => {
  const f = await fixture(t);
  f.db.exec(`INSERT INTO organization_roadmaps(id,organization_id,name,start_date,end_date,created_by)
    VALUES(12,1,'Plano vazio','2026-01-01','2026-12-31',1)`);
  const { page, posts } = await openRoadmapBrowser(t, f, 5);
  await page.goto('/projects?rm_org=1&rm_plan=12');
  const board = page.locator('.roadmap-strategy-board');
  await expect(board).toHaveAttribute('aria-busy', 'false');
  await expect(board).toContainText('Nenhuma iniciativa encontrada');
  await expect(board.locator('[data-horizon] h3 span')).toHaveText(['0', '0', '0']);
  await expect(board.locator('[data-initiative-id], [data-initiative-detail]')).toHaveCount(0);
  assert.deepEqual(posts, []);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM roadmap_initiatives WHERE roadmap_id=12').get().n, 0);
});

test('E2: paused mobile access keeps the authorized board read-only without enabling the Gantt', async t => {
  const f = await fixture(t);
  f.db.exec(pause);
  const before = execution(f);
  const { page, button, posts } = await openRoadmapBrowser(t, f, 5, { viewport: { width: 390, height: 844 } });
  await page.goto(taskUrl);
  await unavailable(page);
  await button('Voltar à estratégia').click();
  const board = page.locator('.roadmap-strategy-board');
  await expect(board).toContainText('Estratégia somente para leitura');
  await expect(page.locator(detail)).toContainText(title);
  await expect(page.locator(detail)).toContainText(task);
  await expect(page.locator(detail + ' [data-task-id="111"] a')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Decidir horizonte|Editar|Registrar evidência|Vincular tarefa/ })).toHaveCount(0);
  assert.equal(await board.evaluate(element => element.getBoundingClientRect().right <= window.innerWidth), true);
  await button('Fechar detalhe').click();
  await expect(board).toHaveAttribute('aria-busy', 'false');
  await expect(board.locator('[data-initiative-detail], .strategy-objective')).toHaveCount(0);
  await board.evaluate(element => element.scrollIntoView({ block: 'start' }));
  await screenshot(page, '03-pausa-celular');
  await board.locator('.strategy-lanes').evaluate(element => element.scrollIntoView({ block: 'start' }));
  await screenshot(page, '06-quadro-celular');
  assert.deepEqual(posts, []);
  assert.deepEqual(execution(f), before);
});

test('E2: denied and mismatched links never render another organization, plan, initiative or task', async t => {
  const f = await fixture(t);
  const { page, posts } = await openRoadmapBrowser(t, f, 5);
  for (const url of [detailUrl.replace('rm_org=1', 'rm_org=2'), detailUrl.replace('rm_plan=10', 'rm_plan=11'),
    detailUrl.replace('rm_initiative=10', 'rm_initiative=20'), detailUrl + '&rm_task=20']) {
    await page.goto(url);
    await unavailable(page);
  }
  // Stale session metadata still claims roadmap.view. Live SQL is authoritative.
  f.db.exec(deny);
  await page.goto(taskUrl);
  await unavailable(page);
  await screenshot(page, '04-acesso-negado');
  f.db.exec(pause);
  await page.goto(detailUrl);
  await unavailable(page);
  f.db.exec("DELETE FROM user_permission_denials WHERE user_id=5; DELETE FROM organization_users WHERE user_id=5 AND organization_id=1");
  await page.goto(detailUrl);
  await unavailable(page);
  assert.deepEqual(posts, []);
});

test('E2: failed Gantt discovery during a pause can still open an authorized plan from Projects', async t => {
  const f = await fixture(t);
  const { page, button, roadmap, posts } = await openRoadmapBrowser(t, f, 5);
  await page.goto('/projects');
  await expect(roadmap).toBeVisible();
  f.db.exec(pause);
  await roadmap.click();
  await page.getByLabel('Roadmap para consulta').selectOption('10');
  await button('Estratégia').click();
  await expect(page.locator(card)).toContainText(title);
  await expect(button('Editar estratégia')).toHaveCount(0);
  await expect(page.locator('.roadmap-gantt-row')).toHaveCount(0);
  f.db.exec(deny);
  await button('Atualizar').click();
  await unavailable(page);
  assert.deepEqual(posts, []);
});

async function serveSession(page, f) {
  await page.route('**/api/session', async route => {
    const req = route.request();
    const response = await session({ request: new Request(req.url(), { headers: await req.allHeaders() }), env: f.env });
    await route.fulfill({ status: response.status, json: await response.json() });
  });
}

test('E2: a member without roadmap.view in this organization cannot open an initiative or task, even while paused', async t => {
  const f = await fixture(t);
  f.db.exec(`
    UPDATE users SET role='viewer' WHERE id=6;
    DELETE FROM role_permissions WHERE role='editor' AND permission='roadmap.view';
    INSERT INTO organization_users(organization_id,user_id,access_level) VALUES(2,6,'viewer');
  `);
  const { page, posts } = await openRoadmapBrowser(t, f, 6);
  await serveSession(page, f);
  await page.goto(taskUrl);
  await unavailable(page);
  f.db.exec(pause);
  await page.goto(detailUrl);
  await unavailable(page);
  assert.deepEqual(posts, []);
});

test('E2: a fresh session omitting the paused organization still permits only its authorized read link', async t => {
  const f = await fixture(t);
  f.db.exec(pause);
  const { page, posts } = await openRoadmapBrowser(t, f, 5);
  await serveSession(page, f);
  for (const active of [null, 2]) {
    if (active) f.db.exec("INSERT INTO organization_users(organization_id,user_id,access_level) VALUES(2,5,'viewer')");
    const restored = page.waitForResponse(r => new URL(r.url()).pathname === '/api/session');
    await page.goto(detailUrl);
    const context = await (await restored).json();
    assert.equal(context.activeOrganization?.id ?? null, active);
    await expect(page.locator(detail)).toContainText(title);
    await expect(page.locator('.roadmap-strategy-board')).toContainText('Estratégia somente para leitura');
    await expect(page.locator('body')).not.toContainText('Iniciativa Beta');
    assert.equal(f.db.prepare('SELECT active_organization_id FROM sessions WHERE user_id=5').get().active_organization_id, active);
  }
  // A paused-only URL must not turn into a live cross-organization view.
  f.db.exec(resume);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await unavailable(page);
  f.db.exec(pause);
  f.db.exec(deny);
  await page.goto(detailUrl);
  await unavailable(page);
  assert.deepEqual(posts, []);
});

// Defer delivery after reading the real JSON. A subsequent AbortController
// cannot cancel an already parsed result, so the scope check must also work.
async function holdSearch(page) {
  await page.evaluate(() => {
    const original = Response.prototype.json;
    Response.prototype.json = async function () {
      const data = await original.call(this);
      const url = new URL(this.url, location.href);
      if (!this.ok || !url.pathname.endsWith('/10/board') || url.searchParams.get('search') !== 'cobertura') return data;
      Response.prototype.json = original;
      await new Promise(resolve => { window.releaseBoard = resolve; });
      return data;
    };
  });
  await page.getByLabel('Buscar iniciativa').fill('cobertura');
  await page.waitForFunction(() => typeof window.releaseBoard === 'function');
  return () => page.evaluate(async () => {
    window.releaseBoard();
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
}

for (const change of ['revocation', 'organization switch']) {
  test('E2: a successful response arriving after ' + change + ' cannot restore the previous scope', async t => {
    const f = await fixture(t);
    f.db.exec("INSERT INTO organization_users(organization_id,user_id,access_level) VALUES(2,6,'viewer')");
    const { page, button, roadmap, posts } = await openRoadmapBrowser(t, f, 6);
    await page.goto(detailUrl);
    await expect(page.locator(detail)).toContainText(title);
    const release = await holdSearch(page);
    if (change === 'revocation') {
      f.db.exec("INSERT INTO user_permission_denials(user_id,organization_id,permission) VALUES(6,1,'roadmap.view')");
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await unavailable(page);
      await release();
      await unavailable(page);
    } else {
      await page.locator('[aria-label*="Trocar organização ativa"]').first().click();
      await page.locator('[role="option"]').filter({ hasText: 'Organização secundária' }).first().click();
      await expect(page.locator(detail)).toHaveCount(0);
      await roadmap.click();
      await expect(page.locator('.roadmap-gantt-row').first()).toContainText('Tarefa Beta');
      await button('Estratégia').click();
      await expect(page.locator('[data-initiative-id="20"]')).toContainText('Iniciativa Beta');
      await release();
      await expect(page.locator('[data-initiative-id]')).toHaveCount(1);
      await expect(page.locator('[data-initiative-id="20"]')).toContainText('Iniciativa Beta');
      await expect(page.getByLabel('Buscar iniciativa')).toHaveValue('');
      await expect(page.locator('body')).not.toContainText(title);
      await expect(page.locator('body')).not.toContainText(task);
      await expect(button('Decidir horizonte')).toHaveCount(0);
    }
    assert.deepEqual(posts, []);
  });
}
