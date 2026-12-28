import assert from 'node:assert/strict';
import { join } from 'node:path';
import test from 'node:test';
import { chromium, expect } from '@playwright/test';
import { build } from 'esbuild';
import { onRequest } from '../functions/api/organizations/[id]/roadmaps/[roadmapId]/strategy-edit.js';
import { roadmapStrategyEditFixture } from './helpers/roadmap-strategy-edit-fixture.mjs';

// Isolate the editor from the rest of the Gantt. Its requests still run the actual
// Pages handler, session checks and SQL against a disposable in-memory database.
const origin = 'https://local.invalid';
const endpoint = '/api/organizations/1/roadmaps/10/strategy-edit';

async function editorApp() {
  const { outputFiles } = await build({
    stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
      import { createRoot } from 'react-dom/client';
      import './src/maono-design-tokens.css';
      import Editor from './src/pages/Projects/components/RoadmapStrategyEditor';
      const bundle = {
        roadmap: { id: 10, organizationId: 1, name: 'Alfa' },
        strategyEditing: true, assignees: [], tasks: [{ id: 10, title: 'Tarefa Alfa' }],
      };
      createRoot(document.querySelector('main')).render(<Editor bundle={bundle} />);
    ` },
    jsx: 'automatic', bundle: true, write: false, outfile: 'editor.js',
  });
  const asset = extension => outputFiles.find(file => file.path.endsWith(extension)).text;
  return `<!doctype html><html lang="pt-BR"><meta charset="utf-8"><style>
    body { background:#0b1220; color:white; font:14px system-ui; }
    * { box-sizing:border-box; }
    ${asset('.css')}</style><main></main><script>${asset('.js')}</script></html>`;
}

async function launchEditor(t) {
  const f = roadmapStrategyEditFixture(t);
  const app = await editorApp();
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ locale: 'pt-BR', serviceWorkers: 'block' });
  page.setDefaultTimeout(5000);
  const posts = [], failures = [];
  page.on('pageerror', error => failures.push(error.message));
  await page.route('**/*', async route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.href === origin + '/') return route.fulfill({ contentType: 'text/html', body: app });
    if (url.origin !== origin || url.pathname !== endpoint) {
      failures.push('Unexpected request: ' + url.pathname);
      return route.abort();
    }
    const request = new Request(url, {
      method: req.method(), headers: await req.allHeaders(), body: req.postData(),
    });
    const response = await onRequest({ request, env: f.env, params: { id: '1', roadmapId: '10' } });
    if (req.method() === 'POST') posts.push({ operationalEpoch: req.postDataJSON().operationalEpoch, status: response.status });
    return route.fulfill({
      status: response.status, headers: Object.fromEntries(response.headers), body: await response.text(),
    });
  });

  const button = name => page.getByRole('button', { name, exact: true });
  const title = page.getByRole('textbox', { name: 'Título' });
  async function open(user) {
    await page.context().addCookies([{ url: origin, name: 'maono_session', value: 'offline-session-' + user }]);
    await page.goto(origin);
    await button('Editar estratégia').click();
  }
  return { page, f, open, button, title, failures, posts };
}

test('E1-B-01: pause, reload, explicit confirmation and revocation in the real editor', { timeout: 90000 }, async t => {
  const { page, f, open, button, title, failures, posts } = await launchEditor(t);
  const denied = page.getByText('Você não tem permissão para editar esta estratégia.');
  async function focus() {
    const response = page.waitForResponse(r => new URL(r.url()).pathname === endpoint && r.request().method() === 'GET');
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await response;
  }
  const active = value => f.db.prepare('UPDATE organizations SET active=? WHERE id=1').run(value);
  const record = () => ({ ...f.db.prepare('SELECT title, version FROM roadmap_objectives WHERE id=10').get() });
  const screenshot = async name => {
    if (process.env.E1B_EVIDENCE_DIR) await page.screenshot({ path: join(process.env.E1B_EVIDENCE_DIR, name + '.png') });
  };
  async function edit(user, draft) {
    await open(user);
    await page.getByRole('combobox', { name: 'Objetivo', exact: true }).selectOption('10');
    await expect(title).toHaveValue(record().title);
    await title.fill(draft);
  }

  const initial = record();
  for (const user of [5, 1]) { // Organization editor, then Super Admin.
    const draft = 'Rascunho ' + user;
    await edit(user, draft);
    active(0);
    await button('Salvar').click();
    await expect(button('Recarregar')).toBeVisible();
    await expect(title).toHaveValue(draft);
    await expect(button('Salvar')).toBeHidden();
    assert.equal(posts.at(-1).status, 409);
    assert.deepEqual(record(), initial);
    await screenshot('pausa-' + user);
    active(1);
  }

  // Both transitions happen between opening and submitting. The objective
  // version, permissions and account are deliberately unchanged.
  const revised = 'Objetivo Alfa revisado';
  await edit(5, revised);
  const opened = f.state().operational_epoch;
  active(0);
  active(1);
  await button('Salvar').click();
  await expect(button('Recarregar')).toBeVisible();
  await expect(title).toHaveValue(revised);
  assert.equal(posts.at(-1).operationalEpoch, opened);
  assert.deepEqual(posts.map(p => p.status), [409, 409, 409]);
  assert.deepEqual(record(), initial);
  await screenshot('ciclo-antigo');
  await focus();
  await expect(button('Confirmar')).toHaveCount(0);
  await button('Recarregar').click();
  await expect(button('Confirmar')).toBeEnabled();
  await expect(title).toHaveValue(revised);
  assert.equal(posts.length, 3);
  assert.deepEqual(record(), initial);
  await screenshot('nova-confirmacao');
  await button('Confirmar').click();
  await expect(page.getByText('Alterações salvas.')).toBeVisible();
  assert.equal(posts.at(-1).operationalEpoch, opened + 2);
  assert.deepEqual(posts.map(p => p.status), [409, 409, 409, 200]);
  assert.deepEqual(record(), { title: revised, version: initial.version + 1 });

  await edit(5, 'Não pode gravar');
  f.db.exec("UPDATE user_permissions SET active=0 WHERE user_id=5 AND permission='roadmap.strategy.edit'");
  await button('Salvar').click();
  await expect(denied).toBeVisible();
  await expect(title).toHaveCount(0);
  assert.ok([403, 404].includes(posts.at(-1).status));

  // Refocusing a previously authorized draft after revocation must clear its data.
  f.db.exec("UPDATE user_permissions SET active=1 WHERE user_id=5 AND permission='roadmap.strategy.edit'");
  await edit(5, 'Rascunho que deve ser removido');
  f.db.exec("UPDATE user_permissions SET active=0 WHERE user_id=5 AND permission='roadmap.strategy.edit'");
  await focus();
  await expect(denied).toBeVisible();
  await expect(title).toHaveCount(0);

  // A stale launcher must not give a P1-only account the editor.
  await open(6);
  await expect(denied).toBeVisible();
  await expect(title).toHaveCount(0);
  await expect(button('Salvar')).toHaveCount(0);
  await screenshot('somente-consulta');
  assert.equal(posts.length, 5);
  assert.deepEqual(record(), { title: revised, version: initial.version + 1 });
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM roadmap_events').get().n, 1);
  assert.deepEqual(failures, []);
});

test('E1-B: submit all four editor forms without changing the Gantt or deciding a horizon', { timeout: 90000 }, async t => {
  const { page, f, open, button, title, failures, posts } = await launchEditor(t);
  const select = (name, value) => page.getByRole('combobox', { name }).selectOption(String(value));
  async function tab(name) {
    await button(name).click();
    await expect(button(name)).toHaveAttribute('aria-pressed', 'true');
  }
  const task = () => f.db.prepare('SELECT * FROM roadmap_tasks WHERE id=10').get();
  const original = task();
  async function save() {
    const [response] = await Promise.all([
      page.waitForResponse(r => r.request().method() === 'POST'), button('Salvar').click(),
    ]);
    assert.equal(response.status(), 200);
    await expect(page.getByText('Alterações salvas.')).toBeVisible();
  }

  await open(5);
  await title.fill('Objetivo novo');
  await save();
  const objective = f.db.prepare("SELECT id FROM roadmap_objectives WHERE title='Objetivo novo'").get();
  await tab('Iniciativas');
  await select('Objetivo', objective.id);
  await title.fill('Iniciativa nova');
  await save();
  const initiative = f.db.prepare('SELECT id, horizon FROM roadmap_initiatives WHERE objective_id=?').get(objective.id);
  assert.equal(initiative.horizon, null);

  await tab('Evidências');
  await select('Iniciativa', 10);
  await select('Evidência', 10);
  await page.getByLabel('Referência da fonte').fill('Referência local');
  await page.getByLabel('Data de observação').fill('2026-02-01');
  await page.getByLabel('Síntese').fill('Correção fictícia');
  await save();
  assert.equal(f.db.prepare('SELECT author_id FROM roadmap_evidence WHERE corrects_id=10').get().author_id, 5);
  await expect(page.getByText('Correção fictícia')).toHaveCount(0);

  await tab('Tarefas');
  await select('Iniciativa', initiative.id);
  await select(/^Tarefa/, 10);
  await select('Vínculo com a tarefa', 'primary');
  await save();
  const primary = f.db.prepare('SELECT initiative_id FROM roadmap_initiative_tasks WHERE task_id=10 AND is_primary=1').get();
  assert.equal(primary.initiative_id, initiative.id);
  await select(/^Tarefa/, 10);
  await select('Vínculo com a tarefa', 'unlink');
  await save();
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM roadmap_initiative_tasks WHERE task_id=10').get().n, 0);
  assert.deepEqual(task(), original);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM roadmap_horizon_events').get().n, 0);
  assert.equal(posts.length, 5);
  assert.deepEqual(failures, []);
});
