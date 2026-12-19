import { expect, test, type Page } from "@playwright/test";
import type { RoadmapBundle, RoadmapSummary, RoadmapTask } from "../../src/pages/Projects/components/roadmap-types";

// Actual compiled React route with intercepted synthetic data, never production acceptance.
const NOW = "2026-10-04T12:00:00.000Z";
const roadmap: RoadmapSummary = { id: 1, organizationId: 1, name: "Entregas do trimestre", startDate: "2026-09-01", endDate: "2026-12-31", calendarPolicy: "business_days", timezone: "America/Sao_Paulo", status: "active", version: 1, createdAt: NOW, updatedAt: NOW };
const tasks: RoadmapTask[] = Array.from({ length: 36 }, (_, index) => ({
  id: index + 1, roadmapId: 1, phaseId: index % 2 + 1, phaseName: index % 2 ? "Validação" : "Planejamento", phaseColor: "#c5a059",
  title: `Entrega ${String(index + 1).padStart(2, "0")} · revisão territorial`, description: "Tarefa de demonstração para revisão visual.",
  startDate: index === 35 ? "2026-11-15" : "2026-09-10", endDate: "2026-11-15", durationDays: index === 35 ? 1 : 67, status: index !== 35 && index % 2 ? "in_progress" : "planned", progress: index !== 35 && index % 2 ? 45 : 0,
  priority: "normal", assigneeId: index % 2 + 2, assigneeName: index % 2 ? "Bruno Lima" : "Ana Souza", isMilestone: index === 35,
  sortOrder: index, version: 1, createdAt: NOW, updatedAt: NOW,
}));
const errors = new WeakMap<Page, string[]>();
const writes = new WeakMap<Page, string[]>();
type FixtureLink = { id: number; predecessorTaskId: number; successorTaskId: number };
type FixtureOptions = { links?: FixtureLink[]; losePhaseReply?: boolean; dataset?: RoadmapTask[]; emptyIndex?: boolean; fail?: boolean; failIndex?: boolean; delay?: Promise<void>; indexDelay?: Promise<void>; role?: string; multipleRoadmaps?: boolean; beforeIndex?: (organizationId: number) => Promise<void>; beforeBundle?: (params: URLSearchParams, context: { organizationId: number; roadmapId: number }) => Promise<void> };
async function setup(page: Page, options: FixtureOptions = {}) {
  const state = structuredClone(options.dataset ?? tasks);
  const initialPhases = [{ id: 1, name: "Planejamento", color: "#c5a059", sortOrder: 0 }, { id: 2, name: "Validação", color: "#c5a059", sortOrder: 1 }];
  const phases = [...initialPhases];
  const requests: { path: string; method: string; params: URLSearchParams; body: Record<string, unknown> | null }[] = [];
  let fail = options.fail, failIndex = options.failIndex, organizationId = 1;
  const organizations = [{ id: 1, name: "Organização de demonstração", slug: "demo", active: true }, { id: 2, name: "Organização secundária", slug: "second", active: true }];
  const session = () => ({ authenticated: true, user: { id: 1, name: "Operador de demonstração", email: "qa@example.test", role: options.role ?? "super_admin", activeOrganizationId: organizationId, organizationId, permissions: options.role === "viewer" ? ["roadmap.view", "roadmap.comment.create"] : [] }, projects: [], organizations, activeOrganization: organizations.find(item => item.id === organizationId) });
  errors.set(page, []); writes.set(page, []);
  page.on("pageerror", error => errors.get(page)?.push(error.message));
  page.on("console", message => { if (message.type() === "error" && !message.text().includes("503")) errors.get(page)?.push(message.text()); });
  const links = structuredClone(options.links ?? []);
  await page.clock.setFixedTime(new Date(NOW));
  await page.route("**/api/**", async route => {
    const request = route.request(), url = new URL(request.url()), path = url.pathname, method = request.method();
    const body = request.postData() ? JSON.parse(request.postData()!) as Record<string, unknown> : null;
    requests.push({ path, method, params: url.searchParams, body });
    if (path.endsWith("/workspace-revision")) return route.fulfill({ json: { ok: true, revision: "1", accessRevision: "A" } });
    if (path === "/api/session") return route.fulfill({ json: session() });
    if (path === "/api/session/active-organization" && method === "PUT") { organizationId = Number(body?.organizationId); return route.fulfill({ json: { ok: true, ...session() } }); }
    if (["/api/projects", "/api/projects/recent", "/api/projects/favorites"].includes(path)) return route.fulfill({ json: { ok: true, projects: [] } });
    if (path === "/api/organizations/1/roadmaps/1/phases" && method === "POST") {
      const phase = { id: phases.length + 1, name: String(body?.name), color: "#c5a059", sortOrder: phases.length };
      phases.push(phase);
      if (options.losePhaseReply) return route.fulfill({ status: 503, json: { ok: false } });
      return route.fulfill({ status: 201, json: { ok: true, phase } });
    }
    const roadmapsMatch = path.match(/^\/api\/organizations\/(\d+)\/roadmaps(?:\/(\d+))?$/);
    if (roadmapsMatch) {
      const requestedOrganization = Number(roadmapsMatch[1]), roadmapId = Number(roadmapsMatch[2] || 1);
      const selectedRoadmap = { ...roadmap, organizationId: requestedOrganization, id: roadmapId, name: roadmapId === 2 ? "Outro planejamento" : roadmap.name };
      if (!roadmapsMatch[2]) {
        await options.indexDelay; await options.beforeIndex?.(requestedOrganization);
        if (failIndex) return route.fulfill({ status: 503, json: { ok: false, error: "Não foi possível carregar o roadmap.", code: "SERVICE_UNAVAILABLE" } });
        return route.fulfill({ json: { roadmaps: options.emptyIndex ? [] : [selectedRoadmap, ...(options.multipleRoadmaps ? [{ ...selectedRoadmap, id: 2, name: "Outro planejamento" }] : [])] } });
      }
      await options.delay; await options.beforeBundle?.(url.searchParams, { organizationId: requestedOrganization, roadmapId });
      if (fail) return route.fulfill({ status: 503, json: { ok: false, error: "Não foi possível carregar o roadmap.", code: "SERVICE_UNAVAILABLE" } });
      const params = url.searchParams;
      const source = requestedOrganization === 2 ? state.slice(0, 4) : roadmapId === 2 ? state.slice(0, 3) : state;
      const filtered = source.filter(task => (!params.get("search") || task.title.toLowerCase().includes(params.get("search")!.toLowerCase())) && (!params.get("status") || task.status === params.get("status")) && (!params.get("phaseId") || String(task.phaseId) === params.get("phaseId")) && (!params.get("assigneeId") || String(task.assigneeId) === params.get("assigneeId")));
      const bundle: RoadmapBundle = { roadmap: selectedRoadmap, phases: requestedOrganization === 1 && roadmapId === 1 ? phases : initialPhases, assignees: [{ id: 2, name: "Ana Souza" }, { id: 3, name: "Bruno Lima" }], metrics: { progress: filtered.length ? Math.round(filtered.reduce((sum, task) => sum + task.progress, 0) / filtered.length) : 0, inProgress: filtered.filter(task => task.status === "in_progress").length, overdue: 0, blocked: 0, nextMilestone: filtered.find(task => task.isMilestone) ?? null }, tasks: filtered.map(task => ({ ...task, roadmapId })) };
      return route.fulfill({ json: bundle });
    }
    if (/\/roadmaps\/1\/tasks\/\d+\/comments$/.test(path)) {
      return route.fulfill({ json: { comments: method === "POST" ? [{ id: 1, content: body?.content, authorId: 1, authorName: "Operador de demonstração", createdAt: NOW }] : [] } });
    }
    const depsMatch = path.match(/^\/api\/organizations\/1\/roadmaps\/1\/tasks\/(\d+)\/dependencies(?:\/(\d+))?$/);
    if (depsMatch) {
      const taskId = Number(depsMatch[1]);
      if (method === "POST") {
        const dependency = { id: links.length + 1, predecessorTaskId: Number(body?.predecessorTaskId), successorTaskId: taskId };
        links.push(dependency);
        return route.fulfill({ status: 201, json: { ok: true, dependency } });
      }
      if (method === "DELETE") {
        const index = links.findIndex(link => link.id === Number(depsMatch[2]) && (link.successorTaskId === taskId || link.predecessorTaskId === taskId));
        if (index < 0) return route.fulfill({ status: 404, json: { ok: false, code: "DEPENDENCY_NOT_FOUND" } });
        links.splice(index, 1);
        return route.fulfill({ json: { ok: true } });
      }
      return route.fulfill({ json: { ok: true, candidates: state.filter(t => t.id !== taskId),
        links: links.filter(l => l.predecessorTaskId === taskId || l.successorTaskId === taskId).map(l => ({ ...l,
          predecessorTitle: state.find(t => t.id === l.predecessorTaskId)?.title ?? "Tarefa arquivada",
          successorTitle: state.find(t => t.id === l.successorTaskId)?.title ?? "Tarefa arquivada",
        })),
      } });
    }
    const taskMatch = path.match(/\/roadmaps\/1\/tasks\/(\d+)$/);
    if (taskMatch && method === "PATCH") {
      const task = state.find(item => item.id === Number(taskMatch[1]))!;
      Object.assign(task, body);
      return route.fulfill({ json: { task } });
    }
    if (method !== "GET") { writes.get(page)?.push(`${method} ${path}`); return route.fulfill({ status: 400, json: { ok: false } }); }
    return route.fulfill({ json: { ok: true, notifications: [], unreadCount: 0, jobs: [], enabled: false } });
  });
  await page.goto("/projects");
  await page.locator(".mm-sidebar-item").filter({ hasText: "Roadmap" }).click();
  await expect(page.getByRole("heading", { name: "Roadmap", exact: true, level: 1 })).toBeVisible();
  return { requests, state, recover: () => { fail = false; failIndex = false; } };
}
const shell = (page: Page) => page.locator(".roadmap-workspace");
const region = (page: Page) => shell(page).locator(".roadmap-scroll");
const pagination = (page: Page) => shell(page).locator(".mm-docs-pagination");
async function choose(page: Page, name: string, option: string) {
  await shell(page).getByRole("combobox", { name, exact: true }).click();
  await page.getByRole("listbox", { name: `Opções: ${name}`, exact: true }).getByRole("option", { name: option, exact: true }).click();
}
async function overflow(page: Page) {
  return page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1);
}
async function expectFullWidthFilters(page: Page) {
  const gap = await shell(page).locator(".roadmap-tools").evaluate(element => {
    const style = getComputedStyle(element);
    const inner = element.querySelector(".roadmap-filters")!.getBoundingClientRect();
    const available = element.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    return Math.abs(available - inner.width);
  });
  expect(gap, "Filters fill the available panel width").toBeLessThanOrEqual(1);
}
test.afterEach(async ({ page }) => { expect(errors.get(page) ?? []).toEqual([]); expect(writes.get(page) ?? []).toEqual([]); });

test("Nova fase updates the filter and editor while preserving an open draft", async ({ page }) => {
  const { requests } = await setup(page);
  await shell(page).getByRole("button", { name: "Fases", exact: true }).click();
  await page.getByRole("dialog", { name: "Fases" }).getByRole("button", { name: "Fechar fases" }).click();
  await shell(page).getByRole("button", { name: "Nova tarefa" }).click();
  const draft = page.getByRole("dialog", { name: "Nova tarefa" });
  await draft.getByLabel("Título").fill("Rascunho preservado");
  await draft.getByRole("button", { name: "Fases", exact: true }).click();
  const panel = page.getByRole("dialog", { name: "Fases", exact: true });
  await panel.getByRole("button", { name: "Nova fase" }).click();
  await panel.getByLabel("Nome da fase").fill("Homologação");
  await panel.getByRole("button", { name: "Criar fase" }).dblclick();
  await expect(panel.getByRole("listitem").filter({ hasText: "Homologação" })).toHaveCount(1);
  await panel.getByRole("button", { name: "Fechar fases" }).click();
  await expect(draft.getByLabel("Título")).toHaveValue("Rascunho preservado");
  await draft.getByRole("combobox", { name: "Fase", exact: true }).click();
  await page.getByRole("listbox", { name: "Opções: Fase", exact: true }).getByRole("option", { name: "Homologação" }).click();
  await draft.getByRole("button", { name: "Fechar", exact: true }).click();
  await choose(page, "Fase", "Homologação");
  expect(requests.filter(r => r.method === "POST").map(r => r.path)).toEqual(["/api/organizations/1/roadmaps/1/phases"]);
});

test("confirmed phase survives a failed read and a read-only retry keeps the draft intact", async ({ page }) => {
  const { requests, state } = await setup(page);
  const originalTasks = structuredClone(state);
  await shell(page).getByRole("button", { name: "Nova tarefa" }).click();
  const draft = page.getByRole("dialog", { name: "Nova tarefa" });
  const title = draft.getByLabel("Título");
  const phase = draft.getByRole("combobox", { name: "Fase", exact: true });
  await title.fill("Revisão em andamento");
  await phase.selectOption("2");
  await draft.getByRole("button", { name: "Fases", exact: true }).click();
  const panel = page.getByRole("dialog", { name: "Fases", exact: true });
  await panel.getByRole("button", { name: "Nova fase" }).click();
  await panel.getByLabel("Nome da fase").fill("Homologação");
  const calls: string[] = [];
  page.on("request", req => {
    if (/\/roadmaps\/1(?:\/phases)?$/.test(new URL(req.url()).pathname)) calls.push(req.method());
  });
  await page.route(url => url.pathname === "/api/organizations/1/roadmaps/1", route => route.fulfill({ status: 503, json: { ok: false } }), { times: 1 });
  await panel.getByRole("button", { name: "Criar fase" }).dblclick();
  await expect(panel.getByRole("status")).toHaveText("A fase foi criada, mas a lista não foi atualizada");
  await expect(panel.getByRole("listitem").filter({ hasText: "Homologação" })).toHaveCount(0);
  await panel.getByRole("button", { name: "Atualizar lista" }).click();
  await expect(panel.getByRole("status")).toHaveText("Fase criada: Homologação.");
  await expect(panel.getByRole("listitem").filter({ hasText: "Homologação" })).toHaveCount(1);
  await panel.getByRole("button", { name: "Fechar fases" }).click();
  await expect(title).toHaveValue("Revisão em andamento");
  await expect(phase).toHaveValue("2");
  await expect(phase.locator("option").filter({ hasText: "Homologação" })).toHaveCount(1);
  const filter = shell(page).locator(".roadmap-filters").getByRole("combobox", { name: "Fase", exact: true });
  await expect(filter.locator("option").filter({ hasText: "Homologação" })).toHaveCount(1);
  await expect(filter).toHaveValue("");
  expect(calls).toEqual(["POST", "GET", "GET"]);
  expect(requests.filter(r => r.method !== "GET").map(r => r.path)).toEqual(["/api/organizations/1/roadmaps/1/phases"]);
  expect(state).toEqual(originalTasks);
});

test("an uncertain phase write requires a successful read even after reopening the panel", async ({ page }) => {
  const { requests } = await setup(page, { losePhaseReply: true });
  const open = shell(page).getByRole("button", { name: "Fases", exact: true });
  const panel = page.getByRole("dialog", { name: "Fases", exact: true });
  await open.click();
  await panel.getByRole("button", { name: "Nova fase" }).click();
  await panel.getByLabel("Nome da fase").fill("Validação final");
  await page.route(url => url.pathname === "/api/organizations/1/roadmaps/1", route => route.fulfill({ status: 503, json: { ok: false } }), { times: 1 });
  await panel.getByRole("button", { name: "Criar fase" }).click();
  await expect(panel.getByRole("status")).toContainText("Não foi possível confirmar a criação");
  await panel.getByRole("button", { name: "Fechar fases" }).click();
  await open.click();
  await expect(panel.getByRole("button", { name: /Criar fase|Nova fase/ })).toHaveCount(0);
  await panel.getByRole("button", { name: "Atualizar lista" }).click();
  await expect(panel.getByRole("status")).toHaveText("A fase consta na lista atualizada.");
  await expect(panel.getByRole("listitem").filter({ hasText: "Validação final" })).toHaveCount(1);
  expect(requests.filter(r => r.method === "POST")).toHaveLength(1);
});

test("an uncertain phase write missing from a fresh list allows only an explicit resubmission", async ({ page }) => {
  await setup(page);
  await shell(page).getByRole("button", { name: "Fases", exact: true }).click();
  const panel = page.getByRole("dialog", { name: "Fases", exact: true });
  await panel.getByRole("button", { name: "Nova fase" }).click();
  await panel.getByLabel("Nome da fase").fill("Homologação");
  const calls: string[] = [];
  page.on("request", req => {
    if (/\/roadmaps\/1(?:\/phases)?$/.test(new URL(req.url()).pathname)) calls.push(req.method());
  });
  await page.route("**/roadmaps/1/phases", route => route.fulfill({ status: 503, json: { ok: false } }), { times: 1 });
  await panel.getByRole("button", { name: "Criar fase" }).click();
  await expect(panel.getByRole("status")).toContainText("A fase não consta na lista atualizada");
  await expect(panel.getByLabel("Nome da fase")).toHaveValue("Homologação");
  expect(calls).toEqual(["POST", "GET"]);
  await panel.getByRole("button", { name: "Criar fase" }).click();
  await expect(panel.getByRole("status")).toHaveText("Fase criada: Homologação.");
  expect(calls).toEqual(["POST", "GET", "POST", "GET"]);
});

test("a phase read abandoned on navigation cannot confirm an update on another Roadmap", async ({ page }) => {
  const { requests } = await setup(page, { multipleRoadmaps: true });
  const panel = page.getByRole("dialog", { name: "Fases", exact: true });
  const open = shell(page).getByRole("button", { name: "Fases", exact: true });
  await open.click();
  await panel.getByRole("button", { name: "Nova fase" }).click();
  await panel.getByLabel("Nome da fase").fill("Só no primeiro Roadmap");
  let release!: () => void;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  await page.route(url => url.pathname === "/api/organizations/1/roadmaps/1", async route => {
    await waiting;
    await route.fallback();
  }, { times: 1 });
  const readStarted = page.waitForRequest(req => new URL(req.url()).pathname === "/api/organizations/1/roadmaps/1");
  await panel.getByRole("button", { name: "Criar fase" }).click();
  await readStarted;
  try {
    await panel.getByRole("button", { name: "Fechar fases" }).click();
    await choose(page, "Roadmap ativo", "Outro planejamento");
    await open.click();
    await expect(panel.getByRole("button", { name: "Nova fase" })).toBeVisible();
  } finally { release(); }
  await expect(panel.getByRole("status")).toHaveCount(0);
  await expect(panel.getByRole("listitem").filter({ hasText: "Só no primeiro Roadmap" })).toHaveCount(0);
  expect(requests.filter(r => r.method === "POST")).toHaveLength(1);
});

test("minimal header, Gantt and shared quantity footer remain stable with many tasks", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1000 }); await setup(page);
  await expect(shell(page).locator(".roadmap-gantt-row")).toHaveCount(10);
  await expectFullWidthFilters(page);
  await expect(shell(page).locator(".roadmap-header p, .roadmap-header small")).toHaveCount(0);
  await expect(shell(page).getByRole("navigation").getByRole("link", { name: "Início" })).toHaveAttribute("href", "/projects");
  expect(await shell(page).locator(".roadmap-header").evaluate(el => getComputedStyle(el).backgroundImage)).toBe("none");
  const footer = shell(page).locator(".roadmap-pagination");
  await expect(footer.getByRole("status")).toHaveText("Exibindo 10/36.");
  await expect(footer.getByRole("combobox", { name: "Itens por página" })).toHaveValue("10");
  await expect(footer.getByRole("button", { name: "Página anterior" })).toBeDisabled();
  await expect(footer.getByRole("button", { name: "Próxima página" })).toBeEnabled();
  await expect(footer.locator("time")).toHaveCount(0);
  await footer.scrollIntoViewIfNeeded();
  const before = await footer.boundingBox();
  expect(await region(page).evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true);
  await region(page).evaluate(el => { el.scrollTop = el.scrollHeight; el.scrollLeft = el.scrollWidth; });
  await expect(shell(page).locator(".roadmap-gantt-row").last()).toBeVisible();
  expect((await footer.boundingBox())?.y).toBe(before?.y);
  expect(await overflow(page)).toBe(false);
  await region(page).evaluate(el => { el.scrollTop = 0; el.scrollLeft = 0; });
  await page.setViewportSize({ width: 1440, height: 1300 });
  await shell(page).getByRole("heading", { name: "Roadmap", exact: true }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("roadmap-desktop.png"), fullPage: true });
  const labels = await shell(page).locator(".roadmap-gantt-head > div > span").evaluateAll(elements => elements.map(element => { const rect = element.getBoundingClientRect(); return { text: element.textContent, left: rect.left, right: rect.right, width: rect.width }; }));
  await testInfo.attach("timeline-label-geometry", { body: JSON.stringify({ labels, overlaps: labels.slice(1).map((label, index) => ({ left: labels[index].text, right: label.text, pixels: Math.max(0, labels[index].right - label.left) })).filter(item => item.pixels > 0) }, null, 2), contentType: "application/json" });
  for (let index = 1; index < labels.length; index += 1) expect(labels[index].left, `Timeline labels ${labels[index - 1].text} / ${labels[index].text} do not overlap`).toBeGreaterThanOrEqual(labels[index - 1].right);
  await choose(page, "Escala do cronograma", "Mês");
  await expect(shell(page).getByRole("combobox", { name: "Escala do cronograma" })).toHaveValue("month");
  await shell(page).getByRole("navigation").getByRole("link", { name: "Início" }).click();
  await expect(page.getByRole("heading", { name: "Todos os Projetos", exact: true })).toBeVisible();
});

test("all existing filters preserve requests, task order and clearing in the list", async ({ page }) => {
  const { requests } = await setup(page);
  await expect(shell(page).locator(".roadmap-gantt-row")).toHaveCount(10);
  await shell(page).getByRole("button", { name: "Lista", exact: true }).click();
  await expect(shell(page).getByRole("combobox", { name: "Escala do cronograma" })).toBeDisabled();
  await choose(page, "Status", "Em andamento");
  await choose(page, "Fase", "Validação");
  await choose(page, "Responsável", "Bruno Lima");
  await shell(page).getByRole("searchbox", { name: "Buscar tarefa" }).fill("Entrega 02");
  await expect(shell(page).locator(".roadmap-list tbody tr")).toHaveCount(1);
  await expect(shell(page).locator(".roadmap-list tbody tr").first()).toContainText("Entrega 02");
  const params = requests.filter(request => request.path.endsWith("/roadmaps/1")).at(-1)!.params;
  for (const [key, value] of [["status", "in_progress"], ["phaseId", "2"], ["assigneeId", "3"], ["search", "Entrega 02"]]) expect(params.get(key)).toBe(value);
  await shell(page).getByRole("button", { name: "Limpar filtros", exact: true }).click();
  await expect(shell(page).locator(".roadmap-list tbody tr")).toHaveCount(10);
  await expect(shell(page).locator(".roadmap-list tbody tr").first()).toContainText("Entrega 01");
  await expect(shell(page).getByRole("button", { name: "Limpar filtros", exact: true })).toBeDisabled();
});

test("keyboard select and task details preserve editing and comments", async ({ page }, testInfo) => {
  const { requests } = await setup(page, { dataset: tasks.slice(0, 2) });
  const status = shell(page).getByRole("combobox", { name: "Status", exact: true });
  await status.focus(); await page.keyboard.press("Enter");
  await expect(page.getByRole("listbox", { name: "Opções: Status", exact: true })).toBeVisible();
  await page.keyboard.press("ArrowDown"); await page.keyboard.press("Escape");
  await expect(status).toHaveValue(""); await expect(status).toBeFocused();
  await shell(page).locator(".roadmap-gantt-row").first().focus(); await page.keyboard.press("Enter");
  const drawer = page.getByRole("dialog"); await expect(drawer).toBeVisible();
  expect(await drawer.evaluate(element => getComputedStyle(element).colorScheme)).toBe("dark");
  for (const type of ["range", "checkbox"]) expect(await drawer.locator(`input[type="${type}"]`).evaluate(element => getComputedStyle(element).accentColor)).toBe("rgb(242, 199, 102)");
  await page.screenshot({ path: testInfo.outputPath("roadmap-task-desktop.png"), fullPage: false });
  await drawer.getByLabel("Título", { exact: true }).fill("Entrega revisada");
  await drawer.getByRole("button", { name: "Salvar tarefa", exact: true }).click();
  await expect(drawer).toHaveCount(0);
  await expect(shell(page).locator(".roadmap-gantt-row").first()).toContainText("Entrega revisada");
  expect(requests.some(item => item.method === "PATCH" && item.path.endsWith("/tasks/1") && item.body?.title === "Entrega revisada")).toBe(true);
  await shell(page).locator(".roadmap-gantt-row").first().click();
  await drawer.getByPlaceholder("Adicione um comentário...").fill("Revisão conferida.");
  await drawer.getByRole("button", { name: "Comentar", exact: true }).click();
  await expect(drawer.locator(".roadmap-comments")).toContainText("Revisão conferida.");
  await drawer.getByRole("button", { name: "Fechar", exact: true }).click();
  await expect(drawer).toHaveCount(0);
});

test("mobile keeps both real views scrollable without clipping the footer", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 }); await setup(page);
  await expect(shell(page).locator(".roadmap-list tbody tr")).toHaveCount(10);
  await expectFullWidthFilters(page);
  expect(await overflow(page)).toBe(false);
  await shell(page).getByRole("button", { name: "Gantt", exact: true }).click();
  await expect(shell(page).getByRole("table", { name: "Cronograma Gantt" })).toBeVisible();
  expect(await region(page).evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true);
  await shell(page).locator(".roadmap-pagination").scrollIntoViewIfNeeded();
  const before = await shell(page).locator(".roadmap-pagination").boundingBox();
  await region(page).evaluate(el => { el.scrollTop = el.scrollHeight; el.scrollLeft = el.scrollWidth; });
  expect((await shell(page).locator(".roadmap-pagination").boundingBox())?.y).toBe(before?.y);
  expect(await overflow(page)).toBe(false);
  await shell(page).getByRole("button", { name: "Lista", exact: true }).click();
  await expect(region(page)).toHaveJSProperty("scrollLeft", 0);
  await expect(region(page)).toHaveJSProperty("scrollTop", 0);
  await page.screenshot({ path: testInfo.outputPath("roadmap-mobile-footer.png"), fullPage: true });
  await shell(page).getByRole("heading", { name: "Roadmap", exact: true }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("roadmap-mobile.png"), fullPage: true });
  await shell(page).locator(".roadmap-primary-action").click();
  const drawer = page.getByRole("dialog"); await expect(drawer).toBeVisible();
  await drawer.getByRole("combobox", { name: "Fase", exact: true }).click();
  await expect(page.getByRole("listbox", { name: "Opções: Fase", exact: true })).toBeVisible();
  expect(await overflow(page)).toBe(false);
  await page.screenshot({ path: testInfo.outputPath("roadmap-task-mobile.png"), fullPage: false });
  await page.keyboard.press("Escape");
  await drawer.getByRole("button", { name: "Fechar", exact: true }).click();
  await expect(drawer).toHaveCount(0);
});

test("few tasks and no matches retain real zero-count pagination", async ({ page }, testInfo) => {
  await setup(page, { dataset: tasks.slice(0, 1) });
  await expect(shell(page).locator(".roadmap-gantt-row")).toHaveCount(1);
  expect(await region(page).evaluate(el => el.clientHeight)).toBeGreaterThanOrEqual(280);
  await shell(page).getByRole("searchbox", { name: "Buscar tarefa" }).fill("inexistente");
  await expect(shell(page).getByText("Nenhuma tarefa no período", { exact: true })).toBeVisible();
  await expect(pagination(page).getByRole("status")).toHaveText("Exibindo 0/0.");
  await expect(pagination(page).getByRole("button", { name: "Página anterior" })).toBeDisabled();
  await expect(pagination(page).getByRole("button", { name: "Próxima página" })).toBeDisabled();
  await expect(pagination(page).locator(".mm-docs-page-number")).toHaveText("1");
  await page.screenshot({ path: testInfo.outputPath("roadmap-empty.png"), fullPage: true });
});

test("initial loading and service error recover in the same minimal workspace", async ({ page }) => {
  let release!: () => void; const delay = new Promise<void>(resolve => { release = resolve; });
  const fixture = await setup(page, { delay, fail: true });
  await expect(pagination(page).getByRole("status")).toHaveText("Carregando roadmap.");
  release(); await expect(shell(page).getByRole("alert")).toBeVisible();
  await expect(shell(page).getByText("Nenhum roadmap ativo", { exact: true })).toHaveCount(0);
  fixture.recover(); await shell(page).getByRole("button", { name: "Tentar novamente", exact: true }).click();
  await expect(shell(page).locator(".roadmap-gantt-row")).toHaveCount(10);
  await expect(shell(page).getByRole("alert")).toHaveCount(0);
});

test("empty roadmap collection and read-only access preserve permission controls", async ({ page }) => {
  await setup(page, { emptyIndex: true, role: "viewer" });
  await expect(shell(page).getByText("Nenhum roadmap ativo", { exact: true })).toBeVisible();
  await expect(shell(page).getByRole("button", { name: "Criar roadmap", exact: true })).toHaveCount(0);
  await expect(shell(page).locator(".roadmap-pagination")).toHaveCount(0);
});

test("an incomplete dependency response keeps the task editor usable and can be retried", async ({ page }) => {
  await setup(page);
  await page.route("**/tasks/1/dependencies", route => route.fulfill({ json: { ok: true } }), { times: 1 });
  await shell(page).locator(".roadmap-gantt-row").first().click();
  const drawer = page.getByRole("dialog");
  const panel = drawer.getByRole("region", { name: "Dependências" });
  await expect(panel.getByRole("alert")).toBeVisible();
  await drawer.getByLabel("Título", { exact: true }).fill("Rascunho preservado");
  await panel.getByRole("button", { name: "Tentar novamente" }).click();
  await expect(panel.getByText("Nenhuma predecessora.")).toBeVisible();
  await expect(drawer.getByLabel("Título", { exact: true })).toHaveValue("Rascunho preservado");
});

test("dependency survives a filtered page and is visible from both tasks", async ({ page }) => {
  const { requests } = await setup(page);
  const search = shell(page).getByRole("searchbox", { name: "Buscar tarefa" });
  const drawer = page.getByRole("dialog");
  await search.fill("Entrega 01");
  await expect(shell(page).locator(".roadmap-gantt-row")).toHaveCount(1);
  await shell(page).locator(".roadmap-gantt-row").click();
  await drawer.getByRole("searchbox", { name: "Buscar predecessora" }).fill("Entrega 12");
  await drawer.getByRole("combobox", { name: "Predecessora", exact: true }).click();
  await page.getByRole("listbox", { name: "Opções: Predecessora", exact: true }).getByRole("option", { name: /Entrega 12/ }).click();
  await drawer.getByRole("button", { name: "Vincular predecessora" }).click();
  await expect(drawer.getByRole("listitem").filter({ hasText: "Entrega 12" })).toBeVisible();
  await drawer.getByRole("button", { name: "Fechar", exact: true }).click();
  await search.fill("Entrega 12");
  await shell(page).getByRole("row", { name: /Entrega 12/ }).click();
  await expect(drawer.getByRole("listitem").filter({ hasText: "Entrega 01" })).toBeVisible();
  await drawer.getByRole("button", { name: "Fechar", exact: true }).click();
  await search.fill("Entrega 01");
  await shell(page).getByRole("row", { name: /Entrega 01/ }).click();
  page.once("dialog", dialog => dialog.accept());
  await drawer.getByRole("button", { name: "Remover vínculo" }).click();
  await expect(drawer.getByText("Nenhuma predecessora.")).toBeVisible();
  expect(requests.filter(r => r.method !== "GET").map(r => r.method)).toEqual(["POST", "DELETE"]);
});

const historicalLinks = [
  { id: 41, predecessorTaskId: 7, successorTaskId: 1 },
  { id: 42, predecessorTaskId: 1, successorTaskId: 8 },
];

test("details remove archived successors and predecessors while preserving the open draft", async ({ page }) => {
  const { state, requests } = await setup(page, { dataset: [tasks[0]], links: historicalLinks });
  const originalTasks = structuredClone(state);
  await shell(page).locator(".roadmap-gantt-row").click();
  const drawer = page.getByRole("dialog");
  const title = drawer.getByLabel("Título", { exact: true });
  const phase = drawer.getByRole("combobox", { name: "Fase", exact: true });
  const comment = drawer.getByPlaceholder("Adicione um comentário...");
  const panel = drawer.getByRole("region", { name: "Dependências" });
  await title.fill("Título em edição");
  await phase.selectOption("2");
  await comment.fill("Comentário em edição");
  for (const [archivedId, emptyLabel] of [[8, "Nenhuma sucessora."], [7, "Nenhuma predecessora."]] as const) {
    const link = panel.getByRole("listitem").filter({ hasText: `Tarefa arquivada (#${archivedId})` });
    await expect(link).toBeVisible();
    page.once("dialog", dialog => dialog.accept());
    await link.getByRole("button", { name: "Remover vínculo" }).click();
    await expect(panel.getByText(emptyLabel)).toBeVisible();
  }
  await expect(title).toHaveValue("Título em edição");
  await expect(phase).toHaveValue("2");
  await expect(comment).toHaveValue("Comentário em edição");
  expect(requests.filter(r => r.method !== "GET").map(r => [r.method, r.path])).toEqual([
    ["DELETE", "/api/organizations/1/roadmaps/1/tasks/1/dependencies/42"],
    ["DELETE", "/api/organizations/1/roadmaps/1/tasks/1/dependencies/41"],
  ]);
  expect(state).toEqual(originalTasks);
});

test("editing a task toggles its milestone and moves phase without resetting schedule or progress", async ({ page }) => {
  const task = tasks[1];
  const { requests } = await setup(page, { dataset: [task] });
  const row = shell(page).locator(".roadmap-gantt-row").first();
  const drawer = page.getByRole("dialog");
  const milestone = drawer.getByRole("checkbox", { name: "Esta entrega é um marco" });
  await row.click();
  await drawer.getByRole("combobox", { name: "Fase", exact: true }).click();
  await page.getByRole("listbox", { name: "Opções: Fase", exact: true })
    .getByRole("option", { name: "Planejamento", exact: true }).click();
  await milestone.check();
  await drawer.getByRole("button", { name: "Salvar tarefa" }).click();
  await expect(drawer).toHaveCount(0);
  await expect(row.locator(".roadmap-milestone")).toBeVisible();
  await row.click();
  await expect(milestone).toBeChecked();
  await expect(drawer.getByRole("combobox", { name: "Fase", exact: true })).toHaveValue("1");
  await milestone.uncheck();
  await drawer.getByRole("button", { name: "Salvar tarefa" }).click();
  await expect(drawer).toHaveCount(0);
  await expect(row.locator(".roadmap-task-bar")).toBeVisible();
  const patches = requests.filter(item => item.method === "PATCH").map(item => item.body);
  expect(patches).toHaveLength(2);
  for (const [index, patch] of patches.entries()) {
    expect(patch).toMatchObject({ phaseId: 1, isMilestone: index === 0, startDate: task.startDate,
      endDate: task.endDate, progress: task.progress });
  }
});

test("read-only task details keep management controls disabled", async ({ page }) => {
  await setup(page, { dataset: tasks.slice(0, 1), role: "viewer", links: historicalLinks });
  await expect(shell(page).getByRole("button", { name: "Fases", exact: true })).toHaveCount(0);
  await expect(shell(page).getByRole("button", { name: "Nova tarefa", exact: true })).toHaveCount(0);
  await shell(page).locator(".roadmap-gantt-row").first().click();
  const drawer = page.getByRole("dialog");
  await expect(drawer.getByLabel("Título", { exact: true })).toBeDisabled();
  await expect(drawer.getByRole("checkbox", { name: "Esta entrega é um marco" })).toBeDisabled();
  await expect(drawer.getByRole("combobox", { name: "Status", exact: true })).toBeDisabled();
  await expect(drawer.getByRole("button", { name: "Salvar tarefa", exact: true })).toHaveCount(0);
  await expect(drawer.getByRole("button", { name: "Arquivar", exact: true })).toHaveCount(0);
  await expect(drawer.getByRole("heading", { name: "É predecessora de" })).toBeVisible();
  await expect(drawer.getByRole("listitem").filter({ hasText: "Tarefa arquivada" })).toHaveCount(2);
  await expect(drawer.getByRole("button", { name: "Remover vínculo" })).toHaveCount(0);
  await expect(drawer.getByRole("button", { name: "Vincular predecessora" })).toHaveCount(0);
  await expect(drawer.getByRole("button", { name: "Comentar", exact: true })).toBeVisible();
  await drawer.getByRole("button", { name: "Fechar", exact: true }).click();
});

async function expectPage(page: Page, visible: number, total: number, number: number) {
  await expect(pagination(page).getByRole("status")).toHaveText(`Exibindo ${visible}/${total}.`);
  await expect(pagination(page).locator(".mm-docs-page-number")).toHaveText(String(number));
}
const nextPage = (page: Page) => pagination(page).getByRole("button", { name: "Próxima página", exact: true });
const previousPage = (page: Page) => pagination(page).getByRole("button", { name: "Página anterior", exact: true });

test("real paging in both views preserves full metrics, timeline and every filtered task", async ({ page }) => {
  const fixture = await setup(page); await expectPage(page, 10, 36, 1);
  const metrics = await shell(page).locator(".roadmap-metrics").innerText();
  const timeline = await shell(page).locator(".roadmap-gantt-head > div > span").evaluateAll(elements => elements.map(element => element.getAttribute("title")));
  const reads = () => fixture.requests.filter(request => request.path === "/api/organizations/1/roadmaps/1").length;
  const initialReads = reads();
  await nextPage(page).click(); await expectPage(page, 10, 36, 2);
  await expect(shell(page).locator(".roadmap-gantt-row").first()).toContainText("Entrega 11");
  await shell(page).getByRole("button", { name: "Lista", exact: true }).click();
  await expectPage(page, 10, 36, 2);
  await expect(shell(page).locator(".roadmap-list tbody tr").first()).toContainText("Entrega 11");
  await nextPage(page).click(); await expectPage(page, 10, 36, 3);
  await nextPage(page).click(); await expectPage(page, 6, 36, 4);
  await expect(shell(page).locator(".roadmap-list tbody tr")).toHaveCount(6);
  await expect(shell(page).locator(".roadmap-list tbody tr").first()).toContainText("Entrega 31");
  await expect(nextPage(page)).toBeDisabled();
  await shell(page).getByRole("button", { name: "Gantt", exact: true }).click();
  await expectPage(page, 6, 36, 4);
  await expect(shell(page).locator(".roadmap-milestone")).toHaveCount(1);
  expect(await shell(page).locator(".roadmap-metrics").innerText()).toBe(metrics);
  expect(await shell(page).locator(".roadmap-gantt-head > div > span").evaluateAll(elements => elements.map(element => element.getAttribute("title")))).toEqual(timeline);
  await previousPage(page).focus(); await page.keyboard.press("Enter");
  await expectPage(page, 10, 36, 3); await expect(previousPage(page)).toBeFocused();
  await choose(page, "Itens por página", "25"); await expectPage(page, 25, 36, 1);
  await expect(shell(page).locator(".roadmap-gantt-row")).toHaveCount(25);
  await nextPage(page).click(); await expectPage(page, 11, 36, 2);
  await choose(page, "Itens por página", "50"); await expectPage(page, 36, 36, 1);
  await expect(shell(page).locator(".roadmap-gantt-row")).toHaveCount(36);
  await expect(previousPage(page)).toBeDisabled(); await expect(nextPage(page)).toBeDisabled();
  expect(reads(), "Client pagination does not invent backend pages or truncate the loaded bundle").toBe(initialReads);
  expect(await shell(page).locator(".roadmap-metrics").innerText()).toBe(metrics);
});

test("filters reset the page and pending results never expose stale actionable totals", async ({ page }) => {
  let release!: () => void; const delayed = new Promise<void>(resolve => { release = resolve; });
  await setup(page, { beforeBundle: async params => { if (params.get("search") === "Entrega 01") await delayed; } });
  await expectPage(page, 10, 36, 1); await nextPage(page).click(); await expectPage(page, 10, 36, 2);
  await shell(page).getByRole("searchbox", { name: "Buscar tarefa" }).fill("Entrega 01");
  await expect(pagination(page).getByRole("status")).toHaveText("Atualizando tarefas.");
  await expect(nextPage(page)).toBeDisabled(); await expect(previousPage(page)).toBeDisabled();
  await expect(pagination(page).getByRole("combobox", { name: "Itens por página" })).toBeDisabled();
  release(); await expectPage(page, 1, 1, 1);
  await shell(page).getByRole("button", { name: "Limpar filtros", exact: true }).click(); await expectPage(page, 10, 36, 1);
  await nextPage(page).click(); await expectPage(page, 10, 36, 2);
  await choose(page, "Status", "Planejado"); await expectPage(page, 10, 19, 1);
  await nextPage(page).click(); await expectPage(page, 9, 19, 2);
  await shell(page).getByRole("button", { name: "Limpar filtros", exact: true }).click(); await expectPage(page, 10, 36, 1);
  await shell(page).getByRole("searchbox", { name: "Buscar tarefa" }).fill("inexistente"); await expectPage(page, 0, 0, 1);
});

test("same-query refresh clamps a shortened dataset and later growth keeps the clamped page", async ({ page }) => {
  const fixture = await setup(page); await expectPage(page, 10, 36, 1);
  for (let number = 2; number <= 4; number += 1) { await nextPage(page).click(); await expectPage(page, number === 4 ? 6 : 10, 36, number); }
  await shell(page).locator(".roadmap-gantt-row").first().click();
  const drawer = page.getByRole("dialog"); await expect(drawer).toBeVisible();
  const selected = fixture.state.find(task => task.id === 31)!;
  fixture.state.splice(0, fixture.state.length, ...fixture.state.slice(0, 10), selected);
  await drawer.getByLabel("Título", { exact: true }).fill("Entrega atualizada");
  await drawer.getByRole("button", { name: "Salvar tarefa", exact: true }).click();
  await expect(drawer).toHaveCount(0); await expectPage(page, 1, 11, 2);
  await expect(shell(page).locator(".roadmap-gantt-row").first()).toContainText("Entrega atualizada");
  await expect(nextPage(page)).toBeDisabled();
  await shell(page).locator(".roadmap-gantt-row").first().click();
  fixture.state.push(...structuredClone(tasks.slice(10, 20))); fixture.state.sort((left, right) => left.sortOrder - right.sortOrder);
  await drawer.getByRole("button", { name: "Salvar tarefa", exact: true }).click();
  await expectPage(page, 10, 21, 2);
  await expect(shell(page).locator(".roadmap-gantt-row").first()).toContainText("Entrega 11");
});

test("roadmap and organization switches restart the correct dataset at page one", async ({ page }) => {
  const fixture = await setup(page, { multipleRoadmaps: true }); await expectPage(page, 10, 36, 1);
  await nextPage(page).click(); await expectPage(page, 10, 36, 2);
  await choose(page, "Roadmap ativo", "Outro planejamento"); await expectPage(page, 3, 3, 1);
  await expect(nextPage(page)).toBeDisabled();
  await choose(page, "Roadmap ativo", "Entregas do trimestre"); await expectPage(page, 10, 36, 1);
  await nextPage(page).click(); await expectPage(page, 10, 36, 2);
  await page.getByRole("button", { name: /Trocar organização ativa/ }).click();
  await page.getByRole("option", { name: /Organização secundária/ }).click();
  await expect(page.getByRole("heading", { name: "Todos os Projetos", exact: true })).toBeVisible();
  await page.locator(".mm-sidebar-item").filter({ hasText: "Roadmap" }).click();
  await expectPage(page, 4, 4, 1); await expect(nextPage(page)).toBeDisabled();
  expect(fixture.requests.some(request => request.path === "/api/organizations/2/roadmaps/1")).toBe(true);
});

test("an initially empty roadmap has zero-count shared pagination at every supported size", async ({ page }) => {
  await setup(page, { dataset: [] }); await expectPage(page, 0, 0, 1);
  for (const size of ["25", "50", "10"]) {
    await choose(page, "Itens por página", size); await expectPage(page, 0, 0, 1);
    await expect(previousPage(page)).toBeDisabled(); await expect(nextPage(page)).toBeDisabled();
  }
  await expect(shell(page).getByText("Nenhuma tarefa no período", { exact: true })).toBeVisible();
  await expect(shell(page).locator(".roadmap-pagination")).not.toContainText("Dias úteis");
  await expect(shell(page).locator(".roadmap-footer")).toHaveCount(0);
});


for (const viewport of [{ name: "desktop", width: 1440, height: 1100, view: "gantt" }, { name: "mobile", width: 390, height: 844, view: "list" }]) {
  test(`shared shimmer covers index and bundle without empty flashes on ${viewport.name}`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.addInitScript(() => {
      const state = window as Window & { __roadmapEmptyFlashes?: string[] };
      state.__roadmapEmptyFlashes = [];
      new MutationObserver(() => {
        const text = document.querySelector(".roadmap-workspace .roadmap-empty")?.textContent;
        if (text?.includes("Nenhum roadmap ativo")) state.__roadmapEmptyFlashes!.push(text);
      }).observe(document, { childList: true, subtree: true });
    });
    let releaseIndex!: () => void, releaseBundle!: () => void;
    const indexDelay = new Promise<void>(resolve => { releaseIndex = resolve; });
    const delay = new Promise<void>(resolve => { releaseBundle = resolve; });
    const fixture = await setup(page, { indexDelay, delay });
    const loading = shell(page).locator(".roadmap-loading");
    try {
      await expect(region(page)).toHaveAttribute("aria-busy", "true");
      await expect(shell(page).getByRole("status")).toHaveCount(1);
      expect(await shell(page).getByRole("status").evaluate(element => element.closest('[aria-busy="true"]') === null)).toBe(true);
      await expect(pagination(page).getByRole("status")).toHaveText("Carregando roadmap.");
      await expect(loading).toHaveAttribute("aria-hidden", "true");
      await expect(shell(page).locator(`.roadmap-loading-${viewport.view}`)).toBeVisible();
      await expect(shell(page).locator(".roadmap-metrics article")).toHaveCount(5);
      await expect(shell(page).locator(".roadmap-metrics small").first()).toHaveText("Progresso geral");
      await expect(shell(page).locator(".roadmap-filters > label")).toHaveCount(4);
      await expect(shell(page).getByRole("searchbox", { name: "Buscar tarefa" })).toBeEnabled();
      await expect(shell(page).getByRole("combobox", { name: "Status", exact: true })).toBeEnabled();
      await expect(shell(page).getByRole("combobox", { name: "Fase", exact: true })).toBeDisabled();
      await expect(shell(page).getByRole("combobox", { name: "Responsável", exact: true })).toBeDisabled();
      await expect(shell(page).getByRole("button", { name: "Lista", exact: true })).toBeEnabled();
      await expect(shell(page).getByRole("columnheader").first()).toContainText("Tarefa");
      await expect(shell(page).locator(".roadmap-pagination")).toBeVisible();
      await expect(loading.locator('button, input, select, a, [tabindex]:not([tabindex="-1"])')).toHaveCount(0);
      expect(await loading.locator(".roadmap-loading-row").count()).toBe(viewport.name === "desktop" ? 10 : 6);
      const stable = await shell(page).locator(".roadmap-tools, .roadmap-metrics, .roadmap-content-header, .roadmap-scroll, .roadmap-pagination").elementHandles();
      await expect(shell(page)).not.toContainText("Exibindo 0/0");
      const shimmer = loading.locator(".mm-skeleton").first();
      await expect(shimmer).toBeVisible();
      expect(await shimmer.evaluate(element => getComputedStyle(element, "::after").animationName)).toBe("mm-shimmer");
      expect(await overflow(page)).toBe(false);
      await page.screenshot({ path: testInfo.outputPath(`roadmap-shimmer-${viewport.name}.png`), fullPage: true });
      await page.emulateMedia({ reducedMotion: "reduce" });
      expect(await shimmer.evaluate(element => getComputedStyle(element, "::after").animationName)).toBe("none");
      releaseIndex();
      await expect.poll(() => fixture.requests.filter(request => request.path === "/api/organizations/1/roadmaps/1").length).toBeGreaterThan(0);
      await expect(loading).toBeVisible();
      await expect(shell(page).getByText("Nenhum roadmap ativo", { exact: true })).toHaveCount(0);
      releaseBundle();
      await expect(loading).toHaveCount(0);
      await expectPage(page, 10, 36, 1);
      for (const element of stable) expect(await element.evaluate(node => node.isConnected)).toBe(true);
      await expect(shell(page).getByRole("combobox", { name: "Fase", exact: true })).toBeEnabled();
      await expect(shell(page).getByRole("combobox", { name: "Responsável", exact: true })).toBeEnabled();
      expect(await page.evaluate(() => (window as Window & { __roadmapEmptyFlashes?: string[] }).__roadmapEmptyFlashes)).toEqual([]);
      expect(await overflow(page)).toBe(false);
    } finally { releaseIndex(); releaseBundle(); }
  });
}

test("index failures show a real retry and never leave a shimmering error state", async ({ page }) => {
  const fixture = await setup(page, { failIndex: true });
  await expect(shell(page).getByRole("alert")).toBeVisible();
  await expect(shell(page).locator(".roadmap-loading")).toHaveCount(0);
  await expect(shell(page).getByText("Nenhum roadmap ativo", { exact: true })).toHaveCount(0);
  fixture.recover();
  await shell(page).getByRole("button", { name: "Tentar novamente", exact: true }).click();
  await expectPage(page, 10, 36, 1);
  await expect(shell(page).getByRole("alert")).toHaveCount(0);
});

test("filter refresh keeps real content and ignores the superseded slow response", async ({ page }) => {
  let release!: () => void, entered = false, completed = false;
  const delayed = new Promise<void>(resolve => { release = resolve; });
  await setup(page, { beforeBundle: async params => { if (params.get("search") === "Entrega 01") { entered = true; await delayed; completed = true; } } });
  await expectPage(page, 10, 36, 1);
  const metrics = await shell(page).locator(".roadmap-metrics").innerText();
  await shell(page).getByRole("searchbox", { name: "Buscar tarefa" }).fill("Entrega 01");
  try {
    await expect.poll(() => entered).toBe(true);
    await expect(shell(page).locator(".roadmap-scroll")).toHaveAttribute("aria-busy", "true");
    await expect(shell(page).locator(".roadmap-loading")).toHaveCount(0);
    await expect(shell(page).locator(".roadmap-gantt-row")).toHaveCount(10);
    expect(await shell(page).locator(".roadmap-metrics").innerText()).toBe(metrics);
    await expect(pagination(page).getByRole("status")).toHaveText("Atualizando tarefas.");
    await shell(page).getByRole("searchbox", { name: "Buscar tarefa" }).fill("Entrega 02");
    await expectPage(page, 1, 1, 1);
    await expect(shell(page).locator(".roadmap-gantt-row")).toContainText("Entrega 02");
    release(); await expect.poll(() => completed).toBe(true);
    await expect(shell(page).locator(".roadmap-gantt-row")).toContainText("Entrega 02");
    await expect(shell(page).locator(".roadmap-scroll")).toHaveAttribute("aria-busy", "false");
    await expect(shell(page).getByRole("alert")).toHaveCount(0);
  } finally { release(); }
});

test("late organization bundle and unmounted index responses cannot replace the active roadmap", async ({ page }) => {
  let release!: () => void, entered = false, completed = false;
  const delayed = new Promise<void>(resolve => { release = resolve; });
  await setup(page, { beforeBundle: async (params, context) => {
    if (context.organizationId === 1 && params.get("search") === "Entrega 01") { entered = true; await delayed; completed = true; }
  } });
  await expectPage(page, 10, 36, 1);
  await shell(page).getByRole("searchbox", { name: "Buscar tarefa" }).fill("Entrega 01");
  try {
    await expect.poll(() => entered).toBe(true);
    await page.getByRole("button", { name: /Trocar organização ativa/ }).click();
    await page.getByRole("option", { name: /Organização secundária/ }).click();
    await expect(page.getByRole("heading", { name: "Todos os Projetos", exact: true })).toBeVisible();
    await page.locator(".mm-sidebar-item").filter({ hasText: "Roadmap" }).click();
    await expectPage(page, 4, 4, 1);
    release(); await expect.poll(() => completed).toBe(true);
    await expectPage(page, 4, 4, 1);
    await expect(shell(page).getByRole("alert")).toHaveCount(0);
  } finally { release(); }
});

test("Roadmap session restores the selected page, view, comments and dependencies without new reads", async ({ page }) => {
  const { requests } = await setup(page);
  await expectPage(page, 10, 36, 1);
  await nextPage(page).click();
  await expectPage(page, 10, 36, 2);
  await shell(page).getByRole("button", { name: "Lista", exact: true }).click();
  const firstRow = shell(page).locator(".roadmap-list tbody tr").first();
  const drawer = page.getByRole("dialog");
  const reads = () => requests.filter(item => item.method === "GET" && item.path.includes("/roadmaps")).map(item => item.path);
  await expect(firstRow).toContainText("Entrega 11");
  await firstRow.click();
  await expect(drawer.getByText("Nenhuma predecessora.")).toBeVisible();
  await drawer.getByPlaceholder("Adicione um comentário...").fill("Comentário nesta sessão");
  await drawer.getByRole("button", { name: "Comentar", exact: true }).click();
  await expect(drawer.locator(".roadmap-comments")).toContainText("Comentário nesta sessão");
  await drawer.getByRole("button", { name: "Fechar", exact: true }).click();
  const initialReads = reads();
  expect(initialReads).toHaveLength(4);
  await shell(page).getByRole("navigation").getByRole("link", { name: "Início" }).click();
  await expect(page.getByRole("heading", { name: "Todos os Projetos", exact: true })).toBeVisible();
  await page.locator(".mm-sidebar-item").filter({ hasText: "Roadmap" }).click();
  await expectPage(page, 10, 36, 2);
  await expect(firstRow).toContainText("Entrega 11");
  await expect(shell(page).locator(".roadmap-loading")).toHaveCount(0);
  await firstRow.click();
  await expect(drawer.locator(".roadmap-comments")).toContainText("Comentário nesta sessão");
  await expect(drawer.getByText("Nenhuma predecessora.")).toBeVisible();
  expect(reads()).toEqual(initialReads);
});

test("leaving a delayed index and returning shares a single pending request", async ({ page }) => {
  let release!: () => void, entered = false, completed = false, indexReads = 0;
  const delayed = new Promise<void>(resolve => { release = resolve; });
  await setup(page, { beforeIndex: async () => { indexReads += 1; if (indexReads === 1) { entered = true; await delayed; completed = true; } } });
  try {
    await expect.poll(() => entered).toBe(true);
    await expect(shell(page).locator(".roadmap-loading")).toBeVisible();
    await shell(page).getByRole("navigation").getByRole("link", { name: "Início" }).click();
    await expect(page.getByRole("heading", { name: "Todos os Projetos", exact: true })).toBeVisible();
    await page.locator(".mm-sidebar-item").filter({ hasText: "Roadmap" }).click();
    await expect(shell(page).locator(".roadmap-loading")).toBeVisible();
    release(); await expect.poll(() => completed).toBe(true);
    await expectPage(page, 10, 36, 1);
    await expect(shell(page).locator(".roadmap-loading")).toHaveCount(0);
    await expect(shell(page).getByRole("alert")).toHaveCount(0);
    expect(indexReads).toBe(1);
  } finally { release(); }
});

test("same-query refresh after saving retains loaded rows until the replacement arrives", async ({ page }) => {
  let release!: () => void, bundleReads = 0, refreshing = false;
  const delayed = new Promise<void>(resolve => { release = resolve; });
  await setup(page, { beforeBundle: async () => { bundleReads += 1; if (bundleReads > 1) { refreshing = true; await delayed; } } });
  await expectPage(page, 10, 36, 1);
  await shell(page).locator(".roadmap-gantt-row").first().click();
  const drawer = page.getByRole("dialog");
  await drawer.getByLabel("Título", { exact: true }).fill("Entrega revisada no mesmo roadmap");
  await drawer.getByRole("button", { name: "Salvar tarefa", exact: true }).click();
  try {
    await expect(drawer).toHaveCount(0);
    await expect.poll(() => refreshing).toBe(true);
    await expect(shell(page).locator(".roadmap-scroll")).toHaveAttribute("aria-busy", "true");
    await expect(shell(page).locator(".roadmap-loading")).toHaveCount(0);
    await expect(shell(page).locator(".roadmap-gantt-row")).toHaveCount(10);
    await expect(shell(page).locator(".roadmap-gantt-row").first()).toContainText("Entrega 01");
    await expect(pagination(page).getByRole("status")).toHaveText("Atualizando tarefas.");
    release();
    await expect(shell(page).locator(".roadmap-gantt-row").first()).toContainText("Entrega revisada no mesmo roadmap");
    await expectPage(page, 10, 36, 1);
    await expect(shell(page).locator(".roadmap-scroll")).toHaveAttribute("aria-busy", "false");
  } finally { release(); }
});
