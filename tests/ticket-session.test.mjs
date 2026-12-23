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

test("a missing offset page evicts this query's pages and saved views without clearing other filters or UI", async t => {
  const cache = new SectionCache("local");
  const other = { ...filters, q: "outro" };
  const response = (number, total) => ({
    ...page(null),
    pagination: { ...page(null).pagination, page: number, limit: 10, total, totalPages: Math.ceil(total / 10) },
  });
  const responses = [response(1, 21), response(2, 21), response(1, 2), response(3, 9), response(1, 9)];
  const api = t.mock.method(globalThis, "fetch", async () => Response.json(responses.shift()));
  const read = (number, query = filters) => readTicketPage(cache, 1, query, number, { limit: 10 });
  const first = await read(1);
  rememberTicketResult(cache, filters, "list", first);
  const second = await read(2);
  const otherFirst = await read(1, other);
  cache.put("ui:ticket-size", 10);
  assert.equal(await read(2), second);
  assert.equal((await read(3)).pagination.totalPages, 1);
  assert.equal(savedTicketResult(cache, filters, "list", 10), undefined);
  assert.equal(await read(1, other), otherFirst);
  assert.equal(cache.peek("ui:ticket-size"), 10);
  const fresh = await read(1);
  assert.equal(fresh.pagination.total, 9);
  assert.equal(await read(1), fresh);
  assert.equal(api.mock.callCount(), 5);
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

for (const target of ["new list size", "queue with snapshot", "access denied"]) {
  test(`late offset recovery does not cancel the active request: ${target}`, async t => {
    const cache = new SectionCache("local");
    const pending = [];
    const api = t.mock.method(globalThis, "fetch", (_url, init) =>
      new Promise(resolve => pending.push({ resolve, signal: init.signal })));
    const stale = readTicketPage(cache, 1, filters, 3, { limit: 10 });
    await new Promise(resolve => setImmediate(resolve));
    const options = target === "queue with snapshot"
      ? { limit: 25, queue: "open", snapshot: "frozen" } : { limit: 25 };
    const active = readTicketPage(cache, 1, filters, 1, options);
    const outcome = active.then(result => ({result}), error => ({error}));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(pending.length, 2);
    assert.equal(pending[1].signal.aborted, false);
    const old = page(null);
    pending[0].resolve(Response.json({
      ...old, pagination: { ...old.pagination, page: 3, limit: 10, total: 9 },
    }));
    assert.equal((await stale).pagination.totalPages, 1);
    const current = page(options.snapshot ?? null);
    current.pagination.limit = 25;
    pending[1].resolve(target === "access denied"
      ? Response.json({ ok: false }, { status: 403 }) : Response.json(current));
    const observed = await outcome;
    assert.equal(pending[1].signal.aborted, false);
    if (target === "access denied") {
      assert.equal(observed.error?.status, 403);
      assert.equal(savedTicketResult(cache, filters, "list", 25), undefined);
    } else {
      assert.deepEqual(observed.result, current);
      assert.equal(await readTicketPage(cache, 1, filters, 1, options), observed.result);
    }
    assert.equal(api.mock.callCount(), 2);
  });
}

test("a missing offset preserves a frozen queue and saved snapshot but clears stale ordinary pages", async t => {
  const cache = new SectionCache("local");
  const frozen = page("frozen");
  const offset = page(null);
  const missing = { ...offset, pagination: { ...offset.pagination, page: 3, limit: 10, total: 9 } };
  const responses = [frozen, offset, missing, offset];
  const api = t.mock.method(globalThis, "fetch", async () => Response.json(responses.shift()));
  const queue = () => readTicketPage(cache, 1, filters, 1, { limit: 50, queue: "open", snapshot: "frozen" });
  const first = await queue();
  rememberTicketResult(cache, filters, "calendar", first);
  const ordinary = await readTicketPage(cache, 1, filters, 1, { limit: 10 });
  assert.equal((await readTicketPage(cache, 1, filters, 3, { limit: 10 })).pagination.page, 3);
  assert.equal(savedTicketResult(cache, filters, "calendar", 50), first);
  assert.equal(await queue(), first);
  assert.notEqual(await readTicketPage(cache, 1, filters, 1, { limit: 10 }), ordinary);
  assert.equal(api.mock.callCount(), 4);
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
