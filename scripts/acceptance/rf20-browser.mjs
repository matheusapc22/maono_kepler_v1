import { AcceptanceError } from './production-acceptance-lib.mjs';
import { hash, ORIGIN } from './rf20-window.mjs';

const VIEWPORT = { width: 1672, height: 941 };
const display = new Intl.DateTimeFormat('pt-BR', {
  timeZone: 'America/Sao_Paulo', dateStyle: 'medium', timeStyle: 'short',
});
const spaces = text => text.replace(/\s+/g, ' ').trim();
const positive = n => Number.isSafeInteger(n) && n > 0;
const slug = s => typeof s === 'string' && s.length <= 255 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(s);
const utc = s => typeof s === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(s) &&
  Number.isFinite(Date.parse(s)) && new Date(s).toISOString() === s.slice(0, -1) + '.000Z';

// Playwright otherwise copies the operator's environment, including Pages,
// D1 and QA credentials, into Chromium. The session is added separately.
function chromiumEnvironment() {
  const names = process.platform === 'win32'
    ? ['SystemRoot', 'USERPROFILE', 'LOCALAPPDATA', 'TEMP', 'TMP']
    : ['HOME', 'TMPDIR', 'LANG', 'PATH'];
  const env = {};
  for (const name of names) {
    if (process.env[name]) env[name] = process.env[name];
  }
  return env;
}

// Never forward Playwright's call log (URLs, accessibility names, field values)
// or an exception from an external transport to the operator report.
class BrowserFailure extends AcceptanceError {
  constructor(reason) {
    super('RF20_BROWSER_' + reason, 'TZ-09 interrompido na verificação do navegador. Etapa ' + reason + '.');
  }
}
function check(condition, reason) {
  if (!condition) throw new BrowserFailure(reason);
}
function validate({ origin, cookie, scope, before, marker, assets, assertAdmission }) {
  check(origin === ORIGIN && typeof cookie === 'string' && /^maono_session=[a-zA-Z0-9._~+=/-]+$/.test(cookie), 'ORIGIN');
  check(positive(scope?.organizationId) && positive(scope.projectId) && positive(scope.editorId) &&
    slug(scope.slug) && slug(scope.organizationSlug) && typeof assertAdmission === 'function', 'SCOPE');
  check(positive(before?.metadataVersion) && positive(before.metadataVersion + 1) &&
    typeof before.name === 'string' && before.name.length >= 3 && before.name.length <= 120 &&
    before.name.trim().replace(/\s+/g, ' ') === before.name &&
    [before.description, marker].every(value => typeof value === 'string' && value.length > 0 &&
      value.length <= 1000 && value.trim() === value && !value.includes('\r')) &&
    marker !== before.description && utc(before.createdAt) && utc(before.updatedAt), 'BEFORE');
  check(assets && typeof assets.entryPath === 'string' && /^\/assets\/index-[\w-]{1,128}\.js$/.test(assets.entryPath) &&
    typeof assets.projectsPath === 'string' && /^\/assets\/Projects-[\w-]{1,128}\.js$/.test(assets.projectsPath) &&
    [assets.entrySha256, assets.projectsSha256].every(digest => typeof digest === 'string' && /^[a-f0-9]{64}$/.test(digest)), 'ASSETS');
}

function verifySession(data, scope) {
  const { user, activeOrganization, permissions, deniedPermissions } = data;
  check(data.authenticated === true && user?.id === scope.editorId && user.role === 'editor' &&
    user.activeOrganizationId === scope.organizationId && activeOrganization?.id === scope.organizationId &&
    activeOrganization.slug === scope.organizationSlug && activeOrganization.active !== false &&
    Array.isArray(permissions) && Array.isArray(deniedPermissions) &&
    ['project.view', 'project.edit'].every(p => permissions.includes(p) && !deniedPermissions.includes(p) &&
      !user.deniedPermissions?.includes(p)), 'IDENTITY');
}

function verifyProject(project, { scope, before, marker }, changed, patch) {
  check(project?.id === scope.projectId && project.slug === scope.slug && project.active === true &&
    ['editor', 'owner'].includes(project.accessLevel) && project.organizationId === scope.organizationId &&
    (project.organization_id === undefined || project.organization_id === scope.organizationId) &&
    project.organization?.id === scope.organizationId && project.organization.slug === scope.organizationSlug &&
    project.name === before.name && project.description === (changed ? marker : before.description) &&
    project.metadataVersion === before.metadataVersion + Number(changed) &&
    project.createdAt === before.createdAt && utc(project.updatedAt) &&
    (changed ? project.updatedBy?.id === scope.editorId && project.updatedAt >= before.updatedAt &&
      (!patch || project.updatedAt === patch.updatedAt) : project.updatedAt === before.updatedAt), 'SNAPSHOT');
  return project;
}

function navigation() {
  return { assets: new Set(), session: false, listRequested: false, list: null, metadata: null, opening: false };
}

// All network traffic is intercepted at context level, including popup requests.
// route.continue() would leave redirects outside the request guard. Instead pass
// the original response through unchanged after checking it, with no retries.
function guard(input, context, page, stop, active) {
  const { origin, cookie, scope, before, marker, assets, assertAdmission } = input;
  const endpoint = '/api/projects/' + scope.slug + '/metadata';
  const hashes = new Map([[assets.entryPath, assets.entrySha256], [assets.projectsPath, assets.projectsSha256]]);
  const body = JSON.stringify({ name: before.name, description: marker, metadataVersion: before.metadataVersion });
  const first = navigation();
  let current = first, armed = false, attempted = false, patch, refreshStarted = false, finishRefresh;
  const refreshed = new Promise(resolve => { finishRefresh = resolve; });
  async function verifyCookie(url) {
    const session = (await context.cookies(url)).filter(c => c.name === 'maono_session');
    check(session.length === 1 && cookie === 'maono_session=' + session[0].value, 'IDENTITY');
  }

  async function intercept(route) {
    const nav = current;
    try {
      active();
      const req = route.request(), url = new URL(req.url()), method = req.method();
      const path = url.pathname;
      check(url.origin === origin && !url.username && !url.password && req.frame() === page.mainFrame(), 'ORIGIN');
      // Preview metrics are optional. Do not create telemetry or renew a session.
      if (method === 'POST' && ['/api/observability/project-preview', '/cdn-cgi/rum'].includes(path)) {
        await route.abort('blockedbyclient');
        return;
      }
      const api = path.startsWith('/api/');
      let refresh = false;
      if (method === 'GET') {
        if (api ? !['/api/session', '/api/projects', endpoint].includes(path) :
          path !== '/projects' && !/^\/(?:assets|images|fonts)\/[\w./-]+$/.test(path)) {
          await route.abort('blockedbyclient');
          return;
        }
        check(!req.isNavigationRequest() || req.url() === origin + '/projects', 'NAVIGATION');
        if (api) check(req.url() === origin + path, 'ENDPOINT');
        if (path === endpoint) check(nav.opening && !nav.metadata, 'ORDER');
        if (path === '/api/projects') {
          // Saving metadata invalidates the catalog once, before the explicit reload.
          // Reserve each read before yielding so concurrent duplicates never reach the server.
          if (nav.listRequested) {
            check(nav === first && nav.session && nav.list && nav.metadata && patch && !refreshStarted, 'LIST');
            refreshStarted = refresh = true;
          }
          nav.listRequested = true;
          if (patch) {
            await verifyCookie(req.url());
            active();
          }
        }
      } else {
        check(method === 'PATCH' && req.url() === origin + endpoint && armed && !attempted &&
          req.headers()['content-type'] === 'application/json' && req.postData() === body, 'WRITE');
        // Consume the grant before yielding, including for a failed admission.
        attempted = true;
        armed = false;
        await verifyCookie(req.url());
        active();
        try { await assertAdmission(); } catch { throw new BrowserFailure('ADMISSION'); }
        await verifyCookie(req.url());
        active();
      }
      const response = await route.fetch({ maxRedirects: 0, maxRetries: 0, timeout: 20_000 });
      active();
      const status = response.status();
      check(response.url() === req.url() && !(status >= 300 && status < 400), 'REDIRECT');
      if (hashes.has(path)) {
        check(req.url() === origin + path && status === 200 && req.resourceType() === 'script' &&
          hash(await response.body()) === hashes.get(path), 'ASSETS');
        nav.assets.add(path);
      }
      if (api) {
        check(status === 200 && /^application\/json(?:;|$)/i.test(response.headers()['content-type']), 'HTTP');
        const data = await response.json();
        check(current === nav, 'ORDER');
        if (path === '/api/session') {
          verifySession(data, scope);
          nav.session = true;
        } else {
          check(data.ok === true, 'HTTP');
          if (path === '/api/projects') {
            const matches = data.projects.filter(p => p.id === scope.projectId || p.slug === scope.slug);
            check(matches.length === 1, 'LIST');
            const project = verifyProject(matches[0], input, Boolean(patch), patch);
            if (patch) check(project.accessLevel === first.list.accessLevel, 'SNAPSHOT');
            if (!refresh) nav.list = project;
          } else if (method === 'PATCH') {
            patch = verifyProject(data.project, input, true);
          } else {
            check(!nav.metadata, 'ORDER');
            nav.metadata = verifyProject(data.project, input, Boolean(patch), patch);
          }
        }
      }
      await route.fulfill({ response });
      if (refresh) finishRefresh();
    } catch (error) {
      stop(error instanceof BrowserFailure ? error : new BrowserFailure('TRANSPORT'));
      try { await route.abort('blockedbyclient'); } catch { /* Context already closing. */ }
    }
  }

  return {
    intercept,
    refreshed,
    opening() {
      active();
      check(current.session && current.assets.size === 2 && current.list, 'LOAD');
      current.opening = true;
    },
    get metadata() { return current.metadata; },
    arm() {
      active();
      check(current.metadata && !patch && !attempted, 'ORDER');
      armed = true;
    },
    reload() {
      check(patch && attempted, 'SAVE');
      current = navigation();
    },
    result() {
      active();
      check(patch && current !== first && current.metadata && current.list, 'RELOAD');
      return { patch, get: current.metadata, lista: current.list };
    },
  };
}

async function openPanel(page, scope, traffic) {
  check(page.url() === ORIGIN + '/projects' &&
    await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone === 'UTC' &&
      window.innerWidth === 1672 && window.innerHeight === 941 && window.devicePixelRatio === 1), 'VIEWPORT');
  await page.getByRole('heading', { name: 'Todos os Projetos', exact: true, level: 1 }).waitFor();
  const filters = page.getByRole('form', { name: 'Filtros de projetos' });
  await filters.getByLabel('Buscar', { exact: true }).fill(scope.slug);
  await filters.getByRole('button', { name: 'Aplicar', exact: true }).click();
  const card = page.locator('.mm-project-card').filter({ has: page.locator('.mm-project-card__metadata-slug[title="' + scope.slug + '"]') });
  await card.waitFor();
  traffic.opening();
  await card.getByRole('button', { name: /^Mais ações do projeto / }).click();
  await page.getByRole('menuitem', { name: 'Editar informações', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'INFORMAÇÕES DO PROJETO', exact: true });
  const title = dialog.getByRole('textbox', { name: /^Título\b/ });
  const description = dialog.getByRole('textbox', { name: /^Descrição/ });
  await description.waitFor();
  const metadata = traffic.metadata;
  const history = dialog.locator('dl.mm-project-metadata-history');
  const field = label => history.locator('div').filter({ has: page.getByText(label, { exact: true }) });
  // Check the dialog's internal project identity and the history version
  // against the verified GET both before admission and after reload.
  check(metadata && await title.inputValue() === metadata.name && await description.inputValue() === metadata.description &&
    await dialog.getAttribute('data-project-slug') === metadata.slug &&
    await history.getAttribute('data-metadata-version') === String(metadata.metadataVersion), 'PANEL');
  return { dialog, title, description, history, field };
}

async function capture(page, { dialog, history, field }, metadata) {
  // The panel starts its entrance animation only after the first GET resolves.
  await dialog.evaluate(async panel => {
    await document.fonts.ready;
    await Promise.all(panel.getAnimations().map(animation => animation.finished));
  });
  await history.scrollIntoViewIfNeeded();
  const created = field('Criado em'), updated = field('Última alteração em');
  const tela = { criadoEm: await created.locator('dd').innerText(), alteradoEm: await updated.locator('dd').innerText() };
  check(spaces(tela.criadoEm) === spaces(display.format(new Date(metadata.createdAt))) &&
    spaces(tela.alteradoEm) === spaces(display.format(new Date(metadata.updatedAt))), 'TIME');
  // Current two-column history places both timestamps in adjacent cells on
  // the right. Refuse a changed layout rather than collecting names or slugs.
  const clip = await history.evaluate(dl => {
    const cells = [...dl.children];
    const labels = ['Organização', 'Criado por', 'Criado em', 'Última alteração por', 'Última alteração em'];
    if (cells.length !== labels.length || cells.some((cell, index) =>
      !cell.matches('div') || cell.children.length !== 2 || !cell.children[0].matches('dt') ||
      cell.children[0].textContent !== labels[index] || !cell.children[1].matches('dd'))) return null;
    const targets = [cells[2], cells[4]];
    const [a, b] = targets.map(cell => cell.getBoundingClientRect());
    if (a.left !== b.left || a.right !== b.right || b.top < a.bottom || b.top - a.bottom > 2) return null;
    const x = Math.ceil(a.left), y = Math.ceil(a.top), right = Math.floor(b.right), bottom = Math.floor(b.bottom);
    if (x < 0 || y < 0 || right > innerWidth || bottom > innerHeight) return null;
    for (const cell of cells) {
      const rect = cell.getBoundingClientRect();
      if (!targets.includes(cell)) {
        if (rect.right > x && rect.left < right && rect.bottom > y && rect.top < bottom) return null;
        continue;
      }
      for (const child of cell.children) {
        const r = child.getBoundingClientRect();
        if (!child.checkVisibility({ opacityProperty: true, visibilityProperty: true }) ||
          r.width < 1 || r.height < 1 || r.left < x || r.top < y || r.right > right || r.bottom > bottom ||
          child.scrollWidth > child.clientWidth || child.scrollHeight > child.clientHeight ||
          document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) !== child) return null;
      }
    }
    return { x, y, width: right - x, height: bottom - y };
  });
  check(clip, 'CROP');
  const png = await page.screenshot({ type: 'png', clip, animations: 'disabled', scale: 'css' });
  check(Buffer.isBuffer(png) && png.length > 64 && png.length <= 25_000_000 && png.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' &&
    png.readUInt32BE(16) === clip.width && png.readUInt32BE(20) === clip.height, 'PNG');
  return { tela, png };
}

export async function editInBrowser({ origin, cookie, scope, before, marker, assertAdmission, assets, signal, chromium }) {
  const input = { origin, cookie, scope, before, marker, assertAdmission, assets };
  validate(input);
  let browser, failure, interrupt, closing = false;
  const interrupted = new Promise(resolve => { interrupt = resolve; });
  const stop = error => { failure ??= error; interrupt(); };
  const cancel = () => stop(new BrowserFailure('ABORTED'));
  const active = () => {
    check(!closing, 'CLOSE');
    if (signal?.aborted) cancel();
    if (failure) throw failure;
  };
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    active();
    const engine = chromium ?? (await import('playwright')).chromium;
    browser = await engine.launch({ headless: true, timeout: 20_000, env: chromiumEnvironment() });
    active();
    const context = await browser.newContext({
      timezoneId: 'UTC', locale: 'pt-BR', viewport: VIEWPORT, deviceScaleFactor: 1,
      serviceWorkers: 'block', acceptDownloads: false,
    });
    await context.addCookies([{ name: 'maono_session', value: cookie.slice('maono_session='.length),
      url: origin, secure: true, httpOnly: true, sameSite: 'Strict' }]);
    const page = await context.newPage();
    page.setDefaultTimeout(20_000);
    const traffic = guard(input, context, page, stop, active);
    await context.route('**/*', traffic.intercept);
    await context.routeWebSocket('**/*', async ws => {
      stop(new BrowserFailure('SOCKET'));
      try { await ws.close(); } catch { /* No upstream connection was opened. */ }
    });
    async function journey() {
      active();
      await page.goto(origin + '/projects', { waitUntil: 'domcontentloaded' });
      const first = await openPanel(page, scope, traffic);
      await first.description.fill(marker);
      check(await first.title.inputValue() === before.name && await first.description.inputValue() === marker, 'EDIT');
      traffic.arm();
      await first.dialog.getByRole('button', { name: 'Salvar alterações', exact: true }).click();
      // The intercepted PATCH first checks the Pages queue, D1 and lease.
      // The enclosing suite abort signal still caps the entire journey.
      await first.dialog.waitFor({ state: 'hidden', timeout: 120_000 });
      // Do not abort an in-flight catalog read or reuse it as reload evidence.
      let timer;
      try {
        const timeout = new Promise((_, reject) => {
          timer = setTimeout(() => reject(new BrowserFailure('LIST')), 20_000);
        });
        await Promise.race([traffic.refreshed, interrupted, timeout]);
        active();
      } finally {
        clearTimeout(timer);
      }
      traffic.reload();
      await page.reload({ waitUntil: 'domcontentloaded' });
      const second = await openPanel(page, scope, traffic);
      const evidence = await capture(page, second, traffic.metadata);
      return { ...traffic.result(), ...evidence };
    }
    const result = await Promise.race([journey(), interrupted]);
    active();
    return result;
  } catch (error) {
    throw failure ?? (error instanceof BrowserFailure ? error : new BrowserFailure('UI'));
  } finally {
    closing = true;
    signal?.removeEventListener('abort', cancel);
    try { await browser?.close(); } catch { throw new BrowserFailure('CLOSE'); }
  }
}
