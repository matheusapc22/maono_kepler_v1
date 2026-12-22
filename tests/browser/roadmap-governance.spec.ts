import {test as base, expect, type Page, type Locator} from '@playwright/test';
import {readFileSync} from 'node:fs';
import {persistenceFixture} from '../helpers/project-persistence-fixture.mjs';
import {organizationManagementBrowserServer} from '../helpers/organization-management-browser-server.mjs';
import {openOrganizationSection} from './organization-workspace-navigation';

// Compiled UI, real session/ACL/routes and disposable SQLite. Only external
// provider HTTP is simulated; browser transport is restricted to loopback.
const migration = readFileSync(new URL('../../migrations/0046_roadmap_governance.sql', import.meta.url), 'utf8');
const schema = readFileSync(new URL('../../schema.sql', import.meta.url), 'utf8');
// As in roadmap-governance-rollout, the pre-0046 database excludes all later migrations too.
const schemaParts = schema.split(migration);
type Backend = ReturnType<typeof persistenceFixture> & {http: Awaited<ReturnType<typeof organizationManagementBrowserServer>>};
const test = base.extend<{backend: Backend; nativeTransport: void; beforeMigration: boolean; enableG1: boolean}>({
  beforeMigration: [false, {option: true}],
  enableG1: [true, {option: true}],
  baseURL: async ({backend}, runFixture) => runFixture(backend.http.origin),
  backend: async ({beforeMigration, enableG1}, runFixture, testInfo) => {
    const cleanup: Array<() => void> = [];
    expect(schemaParts, 'bootstrap must contain the exact migration 0046 once').toHaveLength(2);
    const backend = persistenceFixture({after: (fn: () => void) => cleanup.push(fn)}, {
      schemaSql: beforeMigration ? schemaParts[0] : schema,
    });
    backend.env.ORGANIZATION_MANAGEMENT_V1 = 'true';
    if (enableG1) backend.env.ROADMAP_GOVERNANCE_V1 = 'true';
    backend.db.exec(`
      UPDATE users SET role='super_admin' WHERE id=1;
      UPDATE organizations SET dropbox_root_path='/projects/'||slug;
      UPDATE organizations SET management_owner_id=1 WHERE id=1;
      INSERT INTO users(id,email,name,role,password_hash,active) VALUES
       (3,'first@offline.invalid','Primeira gestora','admin','offline-only',1),
       (4,'second@offline.invalid','Segundo gestor','admin','offline-only',1),
       (5,'inactive@offline.invalid','Admin inativo','admin','offline-only',0),
       (6,'external@offline.invalid','Admin externo','admin','offline-only',1);
      INSERT INTO organization_users(organization_id,user_id,access_level) VALUES
       (1,3,'admin'),(1,4,'editor'),(1,5,'admin'),(2,6,'admin');
    `);
    let http: Awaited<ReturnType<typeof organizationManagementBrowserServer>> | undefined;
    try {
      http = await organizationManagementBrowserServer(backend.env, String(testInfo.project.use.baseURL));
      await runFixture({...backend, http});
      expect(http.errors).toEqual([]);
      expect(backend.calls).toHaveLength(0);
      expect(backend.db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    } finally {await http?.close(); for (const fn of cleanup.reverse()) fn();}
  },
  nativeTransport: [async ({page, backend}, runFixture) => {
    await page.context().addCookies([{name: 'maono_session', value: 'offline-session-1', domain: '127.0.0.1', path: '/', httpOnly: true, sameSite: 'Lax'}]);
    await page.route(url => !['127.0.0.1', 'localhost'].includes(url.hostname), route => route.abort());
    try {await runFixture(); expect(backend.http.requests.some(request => request.path === '/api/session' && request.cookiePresent)).toBe(true);}
    finally {await page.unrouteAll({behavior: 'wait'});}
  }, {auto: true}],
});

const endpoint = '/api/admin/organization-management/organizations/1/roadmap-governance';
async function openGovernance(page: Page) {
  await page.goto('/admin?section=organizations');
  await page.getByRole('button', {name: 'Offline A', exact: true}).click();
  await openOrganizationSection(page, 'Gestor do Roadmap');
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText('Gestor vigente', {exact: true})).toBeVisible();
  return dialog;
}
async function choose(page: Page, dialog: Locator, label: string, option: string) {
  await dialog.getByRole('combobox', {name: label, exact: true}).click();
  await page.getByRole('listbox', {name: `Opções: ${label}`}).getByRole('option', {name: option, exact: true}).click();
}
async function draftAppointment(page: Page, dialog: Locator, reason = 'Nomeação expressa para a estratégia') {
  await choose(page, dialog, 'Admin gestor', 'Primeira gestora · first@offline.invalid');
  await dialog.getByLabel('Justificativa da alteração', {exact: true}).fill(reason);
  await dialog.getByRole('checkbox', {name: 'Confirmo esta alteração de gestor'}).check();
}
async function confirmed(dialog: Locator, button: string) {
  await dialog.getByRole('button', {name: button, exact: true}).click();
  await expect(dialog.getByText('Alteração do gestor confirmada e registrada no histórico.', {exact: true})).toBeVisible();
}
function state(backend: Backend) {return backend.db.prepare('SELECT * FROM roadmap_governance WHERE organization_id=1').get();}
function commandEvents(backend: Backend) {return backend.db.prepare("SELECT * FROM roadmap_governance_events WHERE organization_id=1 AND action IN ('appoint','replace','revoke') ORDER BY id").all();}

async function expectNoGovernance(page: Page) {
  const dialog = page.getByRole('dialog');
  await expect(page).toHaveURL(/\/admin\?section=organizations$/);
  await expect(dialog.getByLabel('Nome', {exact: true})).toBeVisible();
  await expect(dialog.getByText('Gestor do Roadmap', {exact: true})).toHaveCount(0);
  await expect(dialog.locator('.aog-roadmap-governance')).toHaveCount(0);
  await expect(dialog.getByRole('button', {name: 'Ajuda de Dados gerais'})).toBeVisible();
  return dialog;
}

for (const enableG1 of [false, true]) test.describe(`Gestão ativa antes da 0046 com G1 ${enableG1 ? 'solicitada' : 'ausente'}`, () => {
  test.use({beforeMigration: true, enableG1});
  test('link direto mantém a gestão disponível e não consulta a G1 indisponível', async ({page, backend}) => {
    const url = '/admin?section=organizations&org_id=1&org_tab=roadmap';
    expect(backend.db.prepare("SELECT name FROM sqlite_master WHERE name='roadmap_governance'").get()).toBeUndefined();
    async function checkUnavailable(width: number) {
      await page.setViewportSize({width, height: 900});
      const start = backend.http.requests.length;
      await page.goto(url);
      const dialog = await expectNoGovernance(page);
      await openOrganizationSection(page, 'Pessoas');
      await expect(dialog.getByText('Primeira gestora', {exact: true})).toBeVisible();
      expect(backend.http.requests.slice(start).some(request => request.path === endpoint)).toBe(false);
      const writes = () => backend.db.prepare('SELECT total_changes() AS n').get().n;
      const before = writes();
      const get = await page.request.get(endpoint);
      const post = await page.request.post(endpoint, {
        headers: {Origin: backend.http.origin, 'X-Maono-Management': '1', 'Idempotency-Key': 'offline-unavailable-governance'},
        data: {action: 'appoint', userId: 3, version: 0, reason: 'Teste sem habilitação'},
      });
      for (const response of [get, post]) {
        expect(response.status()).toBe(503);
        expect((await response.json()).error.code).toBe(enableG1 ? 'ROADMAP_GOVERNANCE_SCHEMA_REQUIRED' : 'ROADMAP_GOVERNANCE_DISABLED');
      }
      expect(writes()).toBe(before);
    }
    await checkUnavailable(1366);
    if (!enableG1) {
      backend.db.exec(migration);
      await checkUnavailable(390);
      expect(commandEvents(backend)).toHaveLength(0);
    }
  });
});

for (const attempt of ['consulta', 'gravação']) test(`desligamento em tela aberta remove só a G1 na ${attempt}`, async ({page, backend}) => {
  const dialog = await openGovernance(page);
  await openOrganizationSection(page, 'Dados gerais');
  await dialog.getByLabel('Nome', {exact: true}).fill('Rascunho da gestão');
  await openOrganizationSection(page, 'Gestor do Roadmap');
  await draftAppointment(page, dialog);
  backend.env.ROADMAP_GOVERNANCE_V1 = 'false';
  await dialog.getByRole('button', {name: attempt === 'consulta' ? 'Recarregar governança' : 'Nomear gestor', exact: true}).click();
  await expectNoGovernance(page);
  await expect(dialog.getByLabel('Nome', {exact: true})).toHaveValue('Rascunho da gestão');
  await openOrganizationSection(page, 'Pessoas');
  await expect(dialog.getByText('Primeira gestora', {exact: true})).toBeVisible();
  expect(commandEvents(backend)).toHaveLength(0);
});

test('mudança de ciclo entre páginas exige recarga sem misturar históricos nem perder o rascunho', async ({page, backend}) => {
  backend.db.exec('UPDATE organizations SET active=1-active WHERE id=1;'.repeat(22));
  const dialog = await openGovernance(page);
  await draftAppointment(page, dialog);
  const records = dialog.getByRole('region', {name: 'Histórico de governança do Roadmap'}).getByRole('listitem');
  await expect(records).toHaveCount(20);
  backend.db.exec('UPDATE organizations SET active=0 WHERE id=1');
  await dialog.getByRole('button', {name: 'Carregar histórico anterior'}).click();
  await expect(dialog.getByRole('alert')).toContainText('A governança mudou');
  await expect(records).toHaveCount(20);
  await expect(dialog.getByRole('button', {name: 'Nomear gestor', exact: true})).toBeDisabled();
  await dialog.getByRole('button', {name: 'Recarregar governança'}).click();
  await expect(dialog.getByText(/Organização pausada: objetivos/)).toBeVisible();
  await expect(dialog.getByLabel('Justificativa da alteração', {exact: true})).toHaveValue('Nomeação expressa para a estratégia');
  await expect(dialog.getByRole('checkbox', {name: 'Confirmo esta alteração de gestor'})).not.toBeChecked();
  expect(commandEvents(backend)).toHaveLength(0);
});

test('conflito na leitura após gravar não confirma nem reenvia automaticamente a nomeação', async ({page, backend}) => {
  const dialog = await openGovernance(page);
  await draftAppointment(page, dialog);
  await page.route(`**${endpoint}`, async route => {
    if (route.request().method() !== 'POST') return route.continue();
    const response = await route.fetch();
    expect(response.status()).toBe(200);
    await route.fulfill({status: 409, json: {ok: false, error: {code: 'ROADMAP_GOVERNANCE_SNAPSHOT_CHANGED'}}});
  });
  await dialog.getByRole('button', {name: 'Nomear gestor', exact: true}).click();
  await expect(dialog.getByRole('alert')).toContainText('A alteração pode ter sido registrada');
  await expect(dialog.getByRole('checkbox', {name: 'Confirmo esta alteração de gestor'})).toBeDisabled();
  await dialog.getByRole('button', {name: 'Recarregar governança'}).click();
  await expect(dialog.getByText('Gestor nomeado', {exact: true})).toBeVisible();
  await expect(dialog.getByLabel('Justificativa da alteração', {exact: true})).toHaveValue('Nomeação expressa para a estratégia');
  await expect(dialog.getByRole('checkbox', {name: 'Confirmo esta alteração de gestor'})).not.toBeChecked();
  expect(backend.http.requests.filter(request => request.method === 'POST')).toHaveLength(1);
  expect(commandEvents(backend)).toHaveLength(1);
});

for (const width of [1366, 390]) test(`nomeia, substitui e revoga durante pausa sem alterar o responsável (${width}px)`, async ({page, backend}) => {
  await page.setViewportSize({width, height: 900});
  backend.db.exec('UPDATE organizations SET active=0 WHERE id=1');
  const before = backend.db.prepare('SELECT management_owner_id FROM organizations WHERE id=1').get();
  const dialog = await openGovernance(page);
  await expect(dialog.getByText(/Organização pausada: objetivos/)).toBeVisible();
  await expect(dialog.getByRole('combobox', {name: 'Admin gestor', exact: true}).locator('option')).toHaveCount(3);
  await draftAppointment(page, dialog);
  await confirmed(dialog, 'Nomear gestor');
  expect(state(backend).manager_user_id).toBe(3);
  await choose(page, dialog, 'Admin gestor', 'Segundo gestor · second@offline.invalid');
  await dialog.getByLabel('Justificativa da alteração', {exact: true}).fill('Substituição expressa do gestor');
  await dialog.getByRole('checkbox', {name: 'Confirmo esta alteração de gestor'}).check();
  await confirmed(dialog, 'Substituir gestor');
  expect(state(backend).manager_user_id).toBe(4);
  await choose(page, dialog, 'Ação sobre o gestor', 'Revogar nomeação');
  await dialog.getByLabel('Justificativa da alteração', {exact: true}).fill('Revogação expressa da nomeação');
  await dialog.getByRole('checkbox', {name: 'Confirmo esta alteração de gestor'}).check();
  await confirmed(dialog, 'Revogar nomeação');
  expect(state(backend).manager_user_id).toBeNull();
  expect(commandEvents(backend).map(event => event.action)).toEqual(['appoint', 'replace', 'revoke']);
  expect(backend.db.prepare('SELECT management_owner_id FROM organizations WHERE id=1').get()).toEqual(before);
  expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  expect(backend.http.requests.filter(request => request.method === 'POST').every(request => request.path === endpoint)).toBe(true);
});

test('conflito preserva rascunho entre abas e exige recarga e confirmação nova', async ({page, backend}) => {
  const dialog = await openGovernance(page);
  await draftAppointment(page, dialog, 'Rascunho preservado após edição concorrente');
  await openOrganizationSection(page, 'Dados gerais');
  await dialog.getByLabel('Nome', {exact: true}).fill('Rascunho cadastral independente');
  await openOrganizationSection(page, 'Gestor do Roadmap');
  await expect(dialog.getByLabel('Justificativa da alteração', {exact: true})).toHaveValue('Rascunho preservado após edição concorrente');
  await dialog.getByRole('checkbox', {name: 'Confirmo esta alteração de gestor'}).check();
  const concurrent = await page.request.post(endpoint, {headers: {Origin: backend.http.origin, 'X-Maono-Management': '1', 'Idempotency-Key': 'offline-concurrent-nomination'}, data: {action: 'appoint', userId: 4, version: 0, reason: 'Nomeação em outra sessão'}});
  expect(concurrent.status()).toBe(200);
  await dialog.getByRole('button', {name: 'Nomear gestor', exact: true}).click();
  await expect(dialog.getByRole('alert')).toContainText('Seu rascunho foi preservado');
  expect(commandEvents(backend)).toHaveLength(1);
  await expect(dialog.getByRole('button', {name: 'Nomear gestor', exact: true})).toBeDisabled();
  await dialog.getByRole('button', {name: 'Recarregar governança'}).click();
  await expect(dialog.getByRole('button', {name: 'Substituir gestor', exact: true})).toBeDisabled();
  await expect(dialog.getByRole('checkbox', {name: 'Confirmo esta alteração de gestor'})).not.toBeChecked();
  expect(commandEvents(backend)).toHaveLength(1);
  await dialog.getByRole('checkbox', {name: 'Confirmo esta alteração de gestor'}).check();
  await confirmed(dialog, 'Substituir gestor');
  expect(state(backend).manager_user_id).toBe(3);
  await openOrganizationSection(page, 'Dados gerais');
  await expect(dialog.getByLabel('Nome', {exact: true})).toHaveValue('Rascunho cadastral independente');
});

test('perda e retorno da elegibilidade não restauram nomeação e não apagam o motivo', async ({page, backend}) => {
  const dialog = await openGovernance(page);
  await draftAppointment(page, dialog);
  backend.db.exec("UPDATE users SET role='client' WHERE id=3");
  await dialog.getByRole('button', {name: 'Nomear gestor', exact: true}).click();
  await expect(dialog.getByRole('alert')).toContainText('elegibilidade mudou');
  expect(commandEvents(backend)).toHaveLength(0);
  backend.db.exec("UPDATE users SET role='admin' WHERE id=3");
  await dialog.getByRole('button', {name: 'Recarregar governança'}).click();
  await expect(dialog.getByLabel('Justificativa da alteração', {exact: true})).toHaveValue('Nomeação expressa para a estratégia');
  await expect(dialog.getByRole('checkbox', {name: 'Confirmo esta alteração de gestor'})).not.toBeChecked();
  await dialog.getByRole('checkbox', {name: 'Confirmo esta alteração de gestor'}).check();
  await confirmed(dialog, 'Nomear gestor');
  backend.db.exec("UPDATE users SET role='client' WHERE id=3; UPDATE users SET role='admin' WHERE id=3");
  await dialog.getByRole('button', {name: 'Recarregar governança'}).click();
  await expect(dialog.getByText('Sem gestor nomeado. Em organização ativa, o Super Admin decide o horizonte.', {exact: true})).toBeVisible();
  expect(state(backend).manager_user_id).toBeNull();
  expect(commandEvents(backend)).toHaveLength(1);
  await draftAppointment(page, dialog, 'Nova nomeação depois do retorno à elegibilidade');
  await confirmed(dialog, 'Nomear gestor');
  expect(commandEvents(backend)).toHaveLength(2);
});

test('falha de auditoria não confirma alteração e preserva rascunho', async ({page, backend}) => {
  const dialog = await openGovernance(page);
  await draftAppointment(page, dialog, 'Teste de gravação com auditoria obrigatória');
  backend.db.exec("CREATE TRIGGER offline_audit_failure BEFORE INSERT ON roadmap_governance_events BEGIN SELECT RAISE(ABORT,'OFFLINE_AUDIT_FAILURE'); END");
  await dialog.getByRole('button', {name: 'Nomear gestor', exact: true}).click();
  await expect(dialog.getByRole('alert')).toContainText('A operação não foi confirmada nesta tela');
  expect(commandEvents(backend)).toHaveLength(0);
  expect(state(backend).manager_user_id).toBeNull();
  await expect(dialog.getByLabel('Justificativa da alteração', {exact: true})).toHaveValue('Teste de gravação com auditoria obrigatória');
  await expect(dialog.getByText('Alteração do gestor confirmada e registrada no histórico.', {exact: true})).toHaveCount(0);
  backend.db.exec('DROP TRIGGER offline_audit_failure');
  await dialog.getByRole('checkbox', {name: 'Confirmo esta alteração de gestor'}).check();
  await confirmed(dialog, 'Nomear gestor');
  expect(commandEvents(backend)).toHaveLength(1);
});

test('resposta perdida permite repetição confirmada sem duplicar auditoria', async ({page, backend}) => {
  const dialog = await openGovernance(page);
  await draftAppointment(page, dialog, 'Operação confirmada com resposta perdida');
  let first = true;
  await page.route(`**${endpoint}`, async route => {
    if (route.request().method() !== 'POST' || !first) {await route.continue(); return;}
    first = false;
    const response = await route.fetch();
    expect(response.status()).toBe(200);
    await route.abort('failed');
  });
  await dialog.getByRole('button', {name: 'Nomear gestor', exact: true}).click();
  await expect(dialog.getByRole('alert')).toContainText('A operação não foi confirmada nesta tela');
  expect(commandEvents(backend)).toHaveLength(1);
  await expect(dialog.getByRole('checkbox', {name: 'Confirmo esta alteração de gestor'})).not.toBeChecked();
  await dialog.getByRole('checkbox', {name: 'Confirmo esta alteração de gestor'}).check();
  await dialog.getByRole('button', {name: 'Nomear gestor', exact: true}).click();
  await expect(dialog.getByText('Operação já confirmada. O registro de auditoria foi preservado.', {exact: true})).toBeVisible();
  expect(commandEvents(backend)).toHaveLength(1);
});

test('perda de Super Admin com painel aberto retira dados e bloqueia a operação', async ({page, backend}) => {
  const dialog = await openGovernance(page);
  await draftAppointment(page, dialog);
  backend.db.exec("UPDATE users SET role='admin' WHERE id=1");
  await dialog.getByRole('button', {name: 'Nomear gestor', exact: true}).click();
  await expect(page.getByRole('region', {name: 'Governança do Roadmap'})).toHaveCount(0);
  await expect(page.getByText('Gestor vigente', {exact: true})).toHaveCount(0);
  expect(commandEvents(backend)).toHaveLength(0);
});

test('Admin não abre administração de gestor por link direto', async ({page, backend}) => {
  backend.db.exec("UPDATE users SET role='admin' WHERE id=1");
  await page.goto('/admin?section=organizations&org_id=1&org_tab=roadmap');
  await expect(page.getByText('Gestor vigente', {exact: true})).toHaveCount(0);
  const response = await page.request.post(endpoint, {headers: {Origin: backend.http.origin, 'X-Maono-Management': '1', 'Idempotency-Key': 'offline-unauthorized-nomination'}, data: {action: 'appoint', userId: 3, version: 0, reason: 'Tentativa sem Super Admin'}});
  expect(response.status()).toBe(403);
  expect(commandEvents(backend)).toHaveLength(0);
});

test('pausa e retomada preservam gestor e avançam o contexto operacional', async ({page, backend}) => {
  const dialog = await openGovernance(page);
  await draftAppointment(page, dialog);
  await confirmed(dialog, 'Nomear gestor');
  const initial = state(backend);
  backend.db.exec('UPDATE organizations SET active=0 WHERE id=1');
  await dialog.getByRole('button', {name: 'Recarregar governança'}).click();
  await expect(dialog.getByText(/Organização pausada: objetivos/)).toBeVisible();
  expect(state(backend).manager_user_id).toBe(3);
  expect(state(backend).operational_epoch).toBe(initial.operational_epoch + 1);
  backend.db.exec('UPDATE organizations SET active=1 WHERE id=1');
  await dialog.getByRole('button', {name: 'Recarregar governança'}).click();
  await expect(dialog.getByText(/Organização pausada: objetivos/)).toHaveCount(0);
  expect(state(backend).manager_user_id).toBe(3);
  expect(state(backend).operational_epoch).toBe(initial.operational_epoch + 2);
  expect(commandEvents(backend)).toHaveLength(1);
  await expect(dialog.getByRole('button', {name: 'Substituir gestor', exact: true})).toBeDisabled();
});

test('resposta de consulta antiga não restaura dados após acesso negado', async ({page, backend}) => {
  const dialog = await openGovernance(page);
  let release!: () => void, started!: () => void;
  const gate = new Promise<void>(resolve => {release = resolve;});
  const pending = new Promise<void>(resolve => {started = resolve;});
  let first = true;
  await page.route(`**${endpoint}`, async route => {
    if (route.request().method() !== 'GET' || !first) {await route.continue(); return;}
    first = false;
    const response = await route.fetch();
    started();
    await gate;
    await route.fulfill({response}).catch(() => {});
  });
  try {
    await dialog.getByRole('button', {name: 'Recarregar governança'}).click();
    await pending;
    await openOrganizationSection(page, 'Dados gerais');
    backend.db.exec("UPDATE users SET role='admin' WHERE id=1");
    await openOrganizationSection(page, 'Gestor do Roadmap');
    await expect(page.getByText('Gestor vigente', {exact: true})).toHaveCount(0);
    release();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(commandEvents(backend)).toHaveLength(0);
  } finally {release();}
});


test('histórico identifica Super Admin sem nome como usuário, não como sistema', async ({page, backend}) => {
  backend.db.exec('UPDATE users SET name=NULL WHERE id=1');
  const dialog = await openGovernance(page);
  await draftAppointment(page, dialog);
  await confirmed(dialog, 'Nomear gestor');
  await expect(dialog.getByRole('region', {name: 'Histórico de governança do Roadmap'}).getByText(/Usuário #1/)).toBeVisible();
  expect(commandEvents(backend)[0].actor_id).toBe(1);
});
