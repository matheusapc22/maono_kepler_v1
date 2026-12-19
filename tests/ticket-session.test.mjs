import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const bundle = await build({
  stdin: {
    resolveDir: fileURLToPath(new URL("../src", import.meta.url)),
    contents: `
      export { SectionCache } from "./lib/section-cache";
      export { readTicketPage, rememberTicketResult, savedTicketResult } from "./pages/Projects/components/ticket-session";
      export { readSlaChoices, slaChoicesPrefix } from "./pages/Projects/components/ticket-sla-choices";
    `,
  },
  bundle: true, write: false, format: "esm",
});
const { SectionCache, readTicketPage, rememberTicketResult, savedTicketResult, readSlaChoices, slaChoicesPrefix } =
  await import("data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].contents).toString("base64"));

const filters = { q: "", status: "", sort: "updated_desc" };
const page = (snapshot, expiresAt = null) => ({
  ok: true, tickets: [], facets: { byStatus: {}, overdue: 0 }, assignees: [],
  pagination: { page: 1, limit: 50, snapshot, expiresAt, totalPages: 1, total: 0, hasMore: false },
});

test("Central reuses empty data and separates calendar accumulation from a list of the same size", async t => {
  const cache = new SectionCache("local");
  const api = t.mock.method(globalThis, "fetch", async () => Response.json(page("one")));
  const query = () => readTicketPage(cache, 1, filters, 1, { limit: 50 });
  const [first, duplicate] = await Promise.all([query(), query()]);
  assert.equal(first, duplicate);
  assert.equal(await query(), first);
  assert.equal(api.mock.callCount(), 1);
  const calendar = { ...first, tickets: [{ id: 42, organizationId: 1 }], pagination: { ...first.pagination, page: 2 } };
  rememberTicketResult(cache, filters, "calendar", calendar);
  assert.equal(savedTicketResult(cache, filters, "calendar", 10), calendar);
  assert.equal(savedTicketResult(cache, filters, "list", 50), first);
  assert.equal(savedTicketResult(cache, { ...filters, q: "other" }, "list", 50), undefined);
  assert.equal(savedTicketResult(cache, filters, "list", 25), undefined);
});

test("Central refreshes an expired snapshot and partitions queue pages by snapshot", async t => {
  const cache = new SectionCache("local");
  let response = page("old", "2000-01-01T00:00:00Z");
  const api = t.mock.method(globalThis, "fetch", async () => Response.json(response));
  const query = () => readTicketPage(cache, 1, filters, 1, { limit: 50 });
  await query();
  assert.equal(savedTicketResult(cache, filters, "list", 50), undefined);
  response = page("new");
  assert.equal((await query()).pagination.snapshot, "new");
  const column = (queue, snapshot) => readTicketPage(cache, 1, filters, 2, { queue, limit: 25, snapshot });
  await column("open", "new");
  await column("open", "new");
  await column("closed", "new");
  response = page("changed");
  assert.equal((await column("open", "changed")).pagination.snapshot, "changed");
  assert.equal(api.mock.callCount(), 5);
});

test("Central never replays a foreign ticket, a denied read or a response superseded by a mutation", async t => {
  const cache = new SectionCache("local");
  const query = () => readTicketPage(cache, 1, filters, 1, { limit: 50 });
  let respond = () => Response.json({ ...page("foreign"), tickets: [{ id: 1, organizationId: 2 }] });
  const api = t.mock.method(globalThis, "fetch", async () => respond());
  await assert.rejects(query(), /inválida/);
  respond = () => Response.json({ ok: false }, { status: 403 });
  await assert.rejects(query(), { status: 403 });
  let release;
  respond = () => new Promise(resolve => { release = resolve; });
  const pending = query();
  await Promise.resolve();
  cache.clear("ticket:");
  release(Response.json(page("stale")));
  await assert.rejects(pending, { name: "AbortError" });
  assert.equal(savedTicketResult(cache, filters, "list", 50), undefined);
  respond = () => Response.json(page("fresh"));
  assert.equal((await query()).pagination.snapshot, "fresh");
  assert.equal(api.mock.callCount(), 4);
});

test("SLA reuses only the minimum manager choices and refreshes on mutation, external revision and access change", async t => {
  const cache = new SectionCache("local");
  const signal = new AbortController().signal;
  const api = t.mock.method(globalThis, "fetch", async path => Response.json(path.endsWith("/users")
    ? { users: [{ id: 1, name: "Ana", email: "private@example.test", permissions: ["private"] }] }
    : { policies: [{ version: 4, name: "Padrão", calendar: { timeZone: "UTC", exceptions: {} }, responders: [1] }] }));
  const load = () => readSlaChoices(cache, 1, signal);
  const [policies, users] = await load();
  assert.deepEqual(policies.value, [{ version: 4, name: "Padrão", calendar: { timeZone: "UTC" } }]);
  assert.deepEqual(users.value, [{ id: 1, name: "Ana" }]);
  await load();
  assert.equal(api.mock.callCount(), 2);
  cache.clear(slaChoicesPrefix);
  await load();
  assert.equal(api.mock.callCount(), 4);
  cache.invalidate();
  await load();
  assert.equal(api.mock.callCount(), 6);
  cache.clear();
  await load();
  assert.equal(api.mock.callCount(), 8);
  await readSlaChoices(null, 1, signal);
  await readSlaChoices(null, 1, signal);
  assert.equal(api.mock.callCount(), 12);
});
