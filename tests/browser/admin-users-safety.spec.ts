import { expect, test } from '@playwright/test';
import { setupAdmin, deferred, expectAdminFixtureIntegrity } from './fixtures/admin-workspace';

test.afterEach(async ({ page }) => { await expectAdminFixtureIntegrity(page); });

test('Super Admin requires both access reads, isolates organizations and retries without repeating a grant', async ({ page }) => {
  test.setTimeout(90_000);
  const parentRefresh = deferred();
  let waitingForProjects = false;
  const fixture = await setupAdmin(page, {
    section: 'users', role: 'super_admin',
    beforeRead: async (resource, attempt) => {
      if (resource === 'projects' && attempt > 1) {
        waitingForProjects = true;
        await parentRefresh.promise;
      }
    },
  });
  // The session is in organization 1. The same viewer belongs to two other
  // organizations with different sets of manageable features.
  const organizations = [2, 3].map(id => ({
    id, name: `Organização de teste ${id}`, slug: `teste-${id}`, assigned: true, accessLevel: 'viewer', active: true,
  }));
  type Fault = {
    resource: 'users' | 'access-governance';
    cause: 401 | 403 | 404 | 500 | 503 | 'offline' | 'invalid-json' | 'malformed' | 'other-organization';
  };
  let fault: Fault | undefined;
  const reads: string[] = [], grants: unknown[] = [];
  const revision = deferred();
  await page.route('**/api/admin/users/2/organizations', route => route.request().method() === 'GET'
    ? route.fulfill({ json: { ok: true, organizations } }) : route.fallback());
  await page.route('**/api/organizations/2/users/2/permissions', async route => {
    if (route.request().method() !== 'POST') return route.fallback();
    const body = route.request().postDataJSON();
    grants.push(body);
    fault = { resource: 'access-governance', cause: 503 };
    await route.fulfill({ json: { ok: true, grant: { organizationId: 2, userId: 2, permission: body.permission } } });
  });
  await page.route(/\/api\/organizations\/[23]\/(users|access-governance)$/, async route => {
    if (route.request().method() !== 'GET') return route.fallback();
    const [, , , id, resource] = new URL(route.request().url()).pathname.split('/');
    reads.push(`${id}/${resource}`);
    const cause = fault?.resource === resource ? fault.cause : undefined;
    if (cause === 'offline') return route.abort('failed');
    if (cause === 'invalid-json') return route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":' });
    if (typeof cause === 'number') {
      if (grants.length) await revision.promise;
      return route.fulfill({ status: cause, json: { ok: false, error: 'Mensagem interna do servidor.' } });
    }
    const organizationId = cause === 'other-organization' ? 1 : Number(id);
    const permissions = [id === '2' ? 'ticket.view' : 'project.create'];
    if (resource === 'users') {
      const person = {
        id: 2, organizationId, name: `Pessoa da equipe ${id}`, role: 'viewer', accessLevel: 'viewer', active: true,
        permissions: grants.length && id === '2' ? permissions : [],
      };
      return route.fulfill({ json: { ok: true, users: cause === 'malformed' ? person : [person] } });
    }
    const capabilities = {
      mode: 'super_admin', organizationId, canManageAdditionalAccesses: true, canGrant: true, canRevoke: true,
      allowedPermissions: cause === 'malformed' ? null : permissions,
      grantPermissions: permissions, revokePermissions: permissions, allowedTargetLevels: ['viewer'],
      delegation: null, reason: 'SUPER_ADMIN',
    };
    return route.fulfill({ json: { ok: true, capabilities } });
  });

  await page.getByRole('button', { name: 'Gerenciar acessos', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Gerenciar funcionalidades e acessos', exact: true });
  const alert = dialog.getByRole('alert');
  const authority = dialog.getByText('Autoridade do Super Admin', { exact: true });
  const save = dialog.getByRole('button', { name: 'Salvar acessos', exact: true });
  const retry = dialog.getByRole('button', { name: 'Tentar novamente', exact: true });
  const tickets = dialog.getByRole('checkbox', { name: /Acompanhar chamados/ });
  const projects = dialog.getByRole('checkbox', { name: /Criar novos projetos/ });
  async function expectReads(id: number) {
    await expect.poll(() => [...reads].sort()).toEqual([`${id}/access-governance`, `${id}/users`]);
  }
  async function open(id: number) {
    reads.length = 0;
    await page.getByRole('article').filter({ hasText: `Organização de teste ${id}` })
      .getByRole('button', { name: 'Abrir concessão/revogação', exact: true }).click();
    await expect(dialog).toBeVisible();
    await expectReads(id);
  }
  async function close() {
    await dialog.getByRole('button', { name: 'Fechar', exact: true }).last().click();
    await expect(dialog).toHaveCount(0);
  }
  async function expectBlocked() {
    await expect(alert).toHaveCount(1);
    await expect(alert).toBeVisible();
    await expect(alert).toHaveText(/\S/);
    await expect(dialog).not.toContainText(/delegação|mensagem interna do servidor|Pessoa da equipe/i);
    await expect(authority).toHaveCount(0);
    await expect(dialog.getByRole('checkbox')).toHaveCount(0);
    await expect(save).toBeDisabled();
  }
  async function retryReads() {
    fault = undefined;
    reads.length = 0;
    await retry.click();
    await expectReads(2);
    await expect(authority).toBeVisible();
    await expect(alert).toHaveCount(0);
    await expect(tickets).toBeEnabled();
    await expect(save).toBeDisabled();
  }

  const failures: Fault[] = [
    { resource: 'users', cause: 500 }, { resource: 'access-governance', cause: 500 },
    { resource: 'users', cause: 401 }, { resource: 'access-governance', cause: 403 },
    { resource: 'users', cause: 404 }, { resource: 'access-governance', cause: 503 },
    { resource: 'users', cause: 'offline' }, { resource: 'users', cause: 'invalid-json' },
    { resource: 'users', cause: 'malformed' }, { resource: 'access-governance', cause: 'malformed' },
    { resource: 'access-governance', cause: 'other-organization' },
  ];
  for (const scenario of failures) await test.step(`${scenario.resource} ${scenario.cause}`, async () => {
    fault = scenario;
    await open(2);
    await expectBlocked();
    const { cause, resource } = scenario;
    if (cause === 401) await expect(alert).toContainText(/sessão|entr[eá]|login|autentica/i);
    if (cause === 403) await expect(alert).toContainText(/permissão|acesso|autoriza/i);
    if (cause === 404) await expect(alert).toContainText(/organização|indisponível|encontrad/i);
    if (cause === 500 || cause === 503) await expect(alert).toContainText(resource === 'users'
      ? 'Não foi possível carregar a equipe.' : 'Não foi possível carregar as permissões.');
    if (cause === 500 || cause === 503 || cause === 'offline') {
      await retryReads();
      await expect(tickets).not.toBeChecked();
    }
    await close();
    expect(grants).toEqual([]);
  });

  fault = undefined;
  await open(3);
  await expect(authority).toBeVisible();
  await expect(projects).toBeEnabled();
  await expect(tickets).toHaveCount(0);
  await close();
  await open(2);
  await expect(authority).toBeVisible();
  await expect(projects).toHaveCount(0);
  await tickets.check();
  await expect(save).toBeEnabled();
  reads.length = 0;
  await save.click();
  try {
    await expectReads(2);
    await expect(tickets).toHaveCount(0);
    await expect(authority).toHaveCount(0);
    const closeButtons = dialog.getByRole('button', { name: 'Fechar', exact: true });
    await expect(closeButtons.first()).toBeDisabled();
    await expect(closeButtons.last()).toBeDisabled();
  } finally {
    revision.release();
  }
  await expectBlocked();
  await expect(alert).toContainText('Alterações salvas.');
  await expect(alert).toContainText('Não foi possível carregar as permissões.');
  try {
    await expect.poll(() => waitingForProjects).toBe(true);
    await expect(retry).toBeEnabled();
    await retryReads();
    await expect(tickets).toBeChecked();
    await close();
  } finally {
    parentRefresh.release();
  }
  expect(grants).toEqual([{ permission: 'ticket.view' }]);
  expect(fixture.mutations).toEqual([]);
});

test('repeated membership action preserves the draft and focus after an owner conflict', async ({ page }) => {
  await setupAdmin(page, { section: 'users' });
  const gate = deferred(); let writes = 0;
  await page.route(/\/api\/admin\/users\/2\/organizations(?:\/1)?$/, async route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { ok: true, organizations: [{ id: 1, name: 'Synthetic organization', slug: 'synthetic', assigned: true, accessLevel: 'owner', active: true }] } });
    writes++; await gate.promise;
    await route.fulfill({ status: 409, json: { ok: false, code: 'LAST_OWNER_REMOVAL_BLOCKED', error: 'Blocked', category: 'PERMISSION', retryable: false } });
  });
  await page.getByRole('button', { name: 'Editar', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Gerenciar usuário', exact: true });
  await dialog.getByLabel('Nome completo', { exact: true }).fill('Rascunho preservado');
  await dialog.getByRole('tab', { name: /Organizações/ }).click();
  const action = dialog.getByRole('button', { name: 'Remover acesso à organização', exact: true });
  await action.focus(); await page.keyboard.press('Enter'); await page.keyboard.press('Enter');
  await expect.poll(() => writes).toBe(1);
  await dialog.getByRole('tab', { name: /Dados do usuário/ }).click();
  const name = dialog.getByLabel('Nome completo', { exact: true });
  await name.focus(); gate.release();
  await expect(page.getByText(/Mantenha outro responsável ativo/)).toBeVisible();
  await expect(name).toHaveValue('Rascunho preservado'); await expect(name).toBeFocused();
  for (const label of [/Dados do usuário/, /Organizações/, /Funcionalidades/, /Delegação/]) {
    const tab = dialog.getByRole('tab', { name: label });
    await tab.click();
    await expect(tab).toBeFocused();
    await expect(tab).toHaveAttribute('aria-selected', 'true');
  }
  await dialog.getByRole('tab', { name: /Organizações/ }).click();
  await expect(action).toHaveAttribute('aria-pressed', 'true');
  await expect(dialog.getByRole('tab', { name: /Organizações/ })).toBeFocused();
  await page.keyboard.press('Escape'); await expect(dialog).toHaveCount(0);
});

test('Back cancels the old view and a late membership success cannot publish into the next section', async ({ page }) => {
  const fixture = await setupAdmin(page);
  await page.locator('.admin-nav').getByRole('button', { name: 'Usuários e Permissões', exact: true }).click();
  const gate = deferred(); let writes = 0;
  await page.route(/\/api\/admin\/users\/2\/organizations(?:\/1)?$/, async route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { ok: true, organizations: [{ id: 1, name: 'Synthetic organization', slug: 'synthetic', assigned: true, accessLevel: 'viewer', active: true }] } });
    writes++; await gate.promise;
    await route.fulfill({ json: { ok: true, removed: true } });
  });
  await page.getByRole('button', { name: 'Editar', exact: true }).click();
  await page.getByRole('tab', { name: /Organizações/ }).click();
  await page.getByRole('button', { name: 'Remover acesso à organização', exact: true }).click();
  await expect.poll(() => writes).toBe(1);
  await page.goBack();
  await expect(page).toHaveURL(/section=overview|\/admin$/);
  const reads = fixture.requests.filter(value => value === 'GET /api/admin/users').length;
  gate.release();
  await page.goForward();
  await expect(page.getByRole('button', { name: 'Editar', exact: true })).toBeVisible();
  await expect(page.getByText('Organização removida.', { exact: true })).toHaveCount(0);
  expect(fixture.requests.filter(value => value === 'GET /api/admin/users')).toHaveLength(reads);
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('failed account deletion keeps the editable draft and permits cancellation', async ({ page }) => {
  await setupAdmin(page, { section: 'users' });
  let writes = 0; const gate = deferred();
  page.on('dialog', dialog => dialog.accept());
  await page.route('**/api/admin/users/2', async route => {
    expect(route.request().method()).toBe('DELETE'); writes++; await gate.promise;
    await route.fulfill({ status: 409, json: { ok: false, code: 'USER_TICKET_HISTORY_RETAINED', error: 'Retained' } });
  });
  await page.getByRole('button', { name: 'Editar', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Gerenciar usuário', exact: true });
  const input = dialog.getByLabel('Nome completo', { exact: true });
  await input.fill('Rascunho após retenção');
  await dialog.getByRole('button', { name: 'Excluir usuário', exact: true }).click();
  await expect(dialog.getByRole('button', { name: 'Excluir usuário', exact: true })).toBeDisabled();
  await expect.poll(() => writes).toBe(1); gate.release();
  await expect(dialog.getByRole('button', { name: 'Cancelar', exact: true })).toBeEnabled();
  await expect(input).toHaveValue('Rascunho após retenção');
  await dialog.getByRole('button', { name: 'Cancelar', exact: true }).click();
  await expect(dialog).toHaveCount(0);
});
