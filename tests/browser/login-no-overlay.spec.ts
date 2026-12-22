import { expect, test, type Page } from "@playwright/test";

// Exercise the real inline boot code, both with Vite modules and built assets.
// All API requests use synthetic data and external assets are unavailable.
const organization = { id: 7, name: "Organização de teste", slug: "teste", active: true };
const entryScript = /\/(?:src\/main\.tsx|assets\/index-[\w-]+\.js)(?:\?.*)?$/;
const projectsScript = /\/(?:src\/pages\/Projects\.ts|assets\/Projects-[\w-]+\.js)(?:\?.*)?$/;
const form = "form.maono-login-page__form";
type FrameLog = { frames: number; loader: boolean; form: boolean };
type ObservedWindow = typeof window & { sampleLogin: () => FrameLog };

function gate() {
  let release!: () => void;
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}

async function setup(page: Page, authenticated = false) {
  const state = {
    reads: 0, posts: [] as string[], sessionStatus: 200,
    sessionDelay: Promise.resolve(), loginDelay: Promise.resolve(),
  };
  // Sample before the first application script and throughout route transitions.
  // An assertion only after the form is ready misses a one-frame loader.
  await page.addInitScript(() => {
    const log: FrameLog = { frames: 0, loader: false, form: false };
    function sample() {
      if (document.body && /^\/(?:login\/?)?$/.test(location.pathname)) {
        log.frames++;
        const visible = (node: Element) => node.getClientRects().length > 0 &&
          getComputedStyle(node).visibility === "visible";
        const layers = document.querySelectorAll(".mm-loading-overlay--viewport:not(.mm-boot-failed), .mm-universal-loader");
        if (Array.from(layers).some(visible)) log.loader = true;
        const fields = document.querySelector("form.maono-login-page__form");
        if (fields && visible(fields)) log.form = true;
      }
      return log;
    }
    (window as ObservedWindow).sampleLogin = sample;
    function observe() {
      sample();
      requestAnimationFrame(observe);
    }
    requestAnimationFrame(observe);
  });
  await page.route(url => !["127.0.0.1", "localhost"].includes(url.hostname), route => route.abort());
  await page.route("**/api/**", async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() !== "GET") state.posts.push(request.method() + " " + path);
    if (path === "/api/session") {
      state.reads++;
      await state.sessionDelay;
      if (state.sessionStatus !== 200) return route.fulfill({ status: state.sessionStatus, json: { ok: false } });
      return route.fulfill({ json: authenticated ? {
        authenticated: true, user: { id: 3, name: "Pessoa de teste", email: "qa@example.test", role: "super_admin", activeOrganizationId: 7 },
        activeOrganization: organization, organizations: [organization], projects: [],
      } : { authenticated: false, user: null, organizations: [], projects: [], activeOrganization: null } });
    }
    if (path === "/api/auth/login") {
      await state.loginDelay;
      authenticated = true;
      return route.fulfill({ json: { ok: true } });
    }
    if (path === "/api/auth/logout") {
      authenticated = false;
      return route.fulfill({ json: { ok: true } });
    }
    return route.fulfill({ json: {
      ok: true, enabled: false, items: [], users: [], access: [], organizations: [organization],
      projects: [], notifications: [], tickets: [], pagination: { total: 0, hasMore: false },
    } });
  });
  return state;
}

async function checkFrames(page: Page, noForm = false) {
  // WebKit can defer animation frames until a held module is loaded. Also
  // sample synchronously at each gate while the normal frame observer runs.
  const log = await page.evaluate(() => (window as ObservedWindow).sampleLogin());
  expect(log.frames).toBeGreaterThan(0);
  expect(log.loader, "login displayed a loading layer").toBe(false);
  if (noForm) expect(log.form, "login displayed fields before resolving the session").toBe(false);
}

async function pauseEntry(page: Page, path: string) {
  const script = gate();
  let held = false;
  await page.route(entryScript, async route => {
    held = true;
    await script.promise;
    await route.continue();
  });
  await page.goto(path, { waitUntil: "commit" });
  await expect.poll(() => held).toBe(true);
  await page.locator("#app-boot-fallback").waitFor({ state: "attached" });
  await expect.poll(() => page.evaluate(() => "__MAONO_BOOT_TIMEOUT__" in window)).toBe(true);
  return script;
}

for (const path of ["/", "/login?passwordChanged=1"]) {
  test("silent login before JavaScript and during the session check at " + path, async ({ page }) => {
    const state = await setup(page);
    const session = gate();
    state.sessionDelay = session.promise;
    const script = await pauseEntry(page, path);
    try {
      await checkFrames(page, true);
      await expect(page.locator("body")).toHaveCSS("background-image", /\/images\/Piramides_Maono\.png/);
      await expect(page.locator("body")).not.toHaveCSS("overflow-y", "hidden");
      expect(state.reads).toBe(0);
      script.release();
      await expect.poll(() => state.reads).toBeGreaterThan(0);
      await checkFrames(page, true);
    } finally {
      script.release();
      session.release();
    }
    const email = page.getByLabel("E-mail", { exact: true });
    await email.click();
    await expect(email).toBeFocused();
    const imageWidth = await page.evaluate(async () => {
      const image = new Image();
      image.src = "/images/Piramides_Maono.png";
      await image.decode();
      return image.naturalWidth;
    });
    expect(imageWidth).toBeGreaterThan(0);
    if (path.includes("passwordChanged")) await expect(page.getByText(/Senha alterada/)).toBeVisible();
    await expect(page.locator("#app-boot-fallback")).toHaveCount(0);
    await checkFrames(page);
  });
}

test("silent login retains a usable retry after the boot deadline", async ({ page }) => {
  await setup(page);
  await page.clock.install();
  const script = await pauseEntry(page, "/login/");
  try {
    await checkFrames(page, true);
    await page.clock.fastForward(12_001);
    const retry = page.getByRole("button", { name: "Tentar novamente" });
    await expect(page.getByRole("alert")).toContainText("Não foi possível iniciar");
    expect(await retry.evaluate(button => {
      const r = button.getBoundingClientRect();
      const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      return hit === button || button.contains(hit);
    })).toBe(true);
    await retry.focus();
    await expect(retry).toBeFocused();
  } finally {
    script.release();
  }
});

test("the startup loader still works outside the login route", async ({ page }) => {
  await setup(page);
  const script = await pauseEntry(page, "/admin");
  try {
    await expect(page.locator("#app-boot-fallback .mm-universal-loader")).toBeVisible();
  } finally {
    script.release();
  }
});

test("silent login recovers from a failed session check without submitting credentials", async ({ page }) => {
  const state = await setup(page);
  state.sessionStatus = 403;
  await page.goto("/login");
  await expect(page.getByRole("alert")).toContainText(/sessão/i);
  state.sessionStatus = 200;
  await page.getByRole("button", { name: "Tentar novamente" }).click();
  await expect(page.getByRole("button", { name: "Entrar", exact: true })).toBeEnabled();
  expect(state.reads).toBeGreaterThan(1);
  expect(state.posts).toEqual([]);
  await checkFrames(page);
});

for (const next of ["/projects?cc_view=list", "/admin?section=users"]) {
  test("silent login preserves the form while submitting and refreshing for " + next, async ({ page }) => {
    const state = await setup(page);
    await page.goto("/login?next=" + encodeURIComponent(next));
    const password = page.getByLabel("Senha", { exact: true });
    const submit = page.getByRole("button", { name: "Entrar", exact: true });
    await page.getByLabel("E-mail", { exact: true }).fill("qa@example.test");
    await password.fill("synthetic-only-value");
    const login = gate(), refresh = gate(), initialReads = state.reads;
    state.loginDelay = login.promise;
    state.sessionDelay = refresh.promise;
    try {
      await password.press("Enter");
      await expect.poll(() => state.posts.length).toBe(1);
      await expect(submit).toBeDisabled();
      await expect(page.locator(form)).toHaveAttribute("aria-busy", "true");
      await expect(page.getByRole("status")).toContainText("Verificando credenciais.");
      await page.keyboard.press("Enter");
      await page.keyboard.press("Enter");
      await checkFrames(page);
      login.release();
      await expect.poll(() => state.reads).toBeGreaterThan(initialReads);
      await expect(password).toHaveValue("synthetic-only-value");
      await expect(submit).toBeVisible();
      await expect(submit).toBeDisabled();
      await expect(page.locator(form)).toHaveAttribute("aria-busy", "true");
      await checkFrames(page);
    } finally {
      login.release();
      refresh.release();
    }
    await expect(page).toHaveURL(next);
    await checkFrames(page);
    expect(state.posts).toEqual(["POST /api/auth/login"]);
  });
}

test("silent login skips credentials during Projects preload and restores them on logout", async ({ page }) => {
  const state = await setup(page, true);
  const projects = gate();
  let preparing = false;
  await page.route(projectsScript, async route => {
    preparing = true;
    await projects.promise;
    await route.continue();
  });
  try {
    await page.goto("/login", { waitUntil: "commit" });
    await expect.poll(() => preparing).toBe(true);
    await expect(page).toHaveURL("/login");
    await checkFrames(page, true);
  } finally {
    projects.release();
  }
  await expect(page).toHaveURL("/projects");
  await checkFrames(page, true);
  await page.getByRole("button", { name: "Sair da conta", exact: true }).click();
  await expect(page).toHaveURL(/\/login(?:\?next=(?:\/|%2F)projects)?$/);
  await page.getByLabel("E-mail", { exact: true }).click();
  await expect(page.getByLabel("E-mail", { exact: true })).toBeFocused();
  await checkFrames(page);
  expect(state.posts).toEqual(["POST /api/auth/logout"]);
});
