import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { serializePublicProjectMetadata } from "../functions/_lib/project-service.js";
import { listProjectsForActiveOrganization } from "../functions/_lib/project-list.js";
import { projectEventTimes } from "../functions/_lib/project-instant.js";
import { CF_ACCOUNT_ID, PRODUCTION_D1_ID, safeError } from "../scripts/acceptance/production-acceptance-lib.mjs";
import { readProjectRow, compareObservation } from "../scripts/acceptance/rf20-evidence.mjs";

const scope = { organizationId: 31, projectId: 42, editorId: 53, slug: "qa-synthetic", organizationSlug: "qa-org" };
const token = "synthetic-reader";
const before = {
  id: 42, organization_id: 31, metadata_version: 6, updated_by: null,
  created_at: "2018-12-25 02:15:00", updated_at: "2026-12-14 20:29:00",
};
const after = { ...before, metadata_version: 7, updated_by: 53, updated_at: "2027-01-01 01:15:12" };
const projected = {
  id: 42, organizationId: 31, metadataVersion: 7,
  createdAt: "2018-12-25T02:15:00Z", updatedAt: "2027-01-01T01:15:12Z",
};
const tela = { criadoEm: "25 de dez. de 2018, 00:15", alteradoEm: "31 de dez. de 2026, 22:15" };
function observation() {
  const dto = {
    ...projected, active: true, organization_id: 31, slug: scope.slug,
    organization: { id: 31, slug: scope.organizationSlug }, updatedBy: { id: 53, name: "Synthetic" },
    description: "not-for-export", permissions: ["project.edit"],
  };
  return {
    scope: { ...scope }, antes: { ...before }, depois: { ...after }, tela: { ...tela },
    patch: structuredClone(dto), get: structuredClone(dto), lista: structuredClone(dto),
    startedAt: "2027-01-01T01:15:12.999Z", finishedAt: "2027-01-01T01:15:13Z",
  };
}

const reply = (results = [before], meta = { changed_db: false, rows_written: 0 }) =>
  ({ success: true, result: [{ success: true, results, meta }] });
const read = (data, options = {}) => readProjectRow({
  scope, token, fetchImpl: async () => Response.json(data), ...options,
});

test("RF20 D1 executes one scoped, parameterized SELECT against read-only SQLite", async t => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(`CREATE TABLE projects (id INTEGER, organization_id INTEGER, metadata_version INTEGER,
    created_at TEXT, updated_at TEXT, updated_by INTEGER, description TEXT);
    INSERT INTO projects VALUES (42,32,1,NULL,NULL,NULL,'other org'),(43,31,1,NULL,NULL,NULL,'other project'),
    (42,31,6,'2018-12-25 02:15:00','2026-12-14 20:29:00',NULL,'private');
    PRAGMA query_only = ON;`);
  let calls = 0, checked = 0;
  const budget = { requestTimeoutMs: () => 1500, assertActive() { checked++; } };
  const result = await readProjectRow({
    scope, token, budget, sql: "SELECT 1", url: "https://invalid.example",
    fetchImpl: async (url, options) => {
      calls++;
      assert.equal(String(url), `https://api.cloudflare.com/client/v4/accounts/${CF_ACCOUNT_ID}/d1/database/${PRODUCTION_D1_ID}/query`);
      assert.equal(options.method, "POST");
      assert.equal(options.redirect, "error");
      assert.equal(options.headers.Authorization, `Bearer ${token}`);
      assert.ok(options.signal instanceof AbortSignal);
      const body = JSON.parse(options.body);
      assert.deepEqual(body, {
        sql: "SELECT id, organization_id, metadata_version, created_at, updated_at, updated_by FROM projects WHERE organization_id = ? AND id = ?",
        params: ["31", "42"],
      });
      return Response.json(reply(db.prepare(body.sql).all(...body.params)));
    },
  });
  assert.deepEqual(result, before);
  assert.equal(calls, 1);
  assert.equal(checked, 1);
});

test("RF20 never issues a query with a missing reader, invalid numeric scope or expired budget", async () => {
  let calls = 0;
  for (const options of [
    { token: undefined }, { token: "" }, { token: "  " }, { token: "bad\nheader" },
    { scope: null }, { scope: { ...scope, projectId: "42 OR 1" } }, { scope: { ...scope, organizationId: 0 } },
    { scope: { ...scope, editorId: Number.MAX_SAFE_INTEGER + 1 } },
    { budget: { requestTimeoutMs() { throw new Error("expired"); } } },
  ]) {
    await assert.rejects(read(null, { ...options, fetchImpl: async () => { calls++; } }), { name: "AcceptanceError" });
  }
  assert.equal(calls, 0);
});

test("RF20 refuses redirects, malformed responses and transport failures without exposing private data or retrying", async () => {
  for (const response of [
    () => Response.redirect("https://invalid.example/"),
    () => ({ status: 200, ok: true, redirected: true, json: () => reply() }),
    () => ({ status: 200, ok: true, url: "https://invalid.example/", json: () => reply() }),
    () => Response.json({ success: false, errors: [{ message: token }] }, { status: 403 }),
    () => new Response(token),
    () => { throw new Error(token); },
  ]) {
    let calls = 0;
    await assert.rejects(read(null, { fetchImpl: async () => { calls++; return response(); } }), error => {
      assert.equal(error.code, "RF20_D1_READ_FAILED");
      assert.doesNotMatch(JSON.stringify(safeError(error)) + error.stack, /synthetic-reader|invalid\.example/);
      assert.equal(error.cause, undefined);
      return true;
    });
    assert.equal(calls, 1);
  }
});

test("RF20 checks provider read evidence and rejects contradictions, extra statements, rows and columns", async () => {
  for (const meta of [{ changed_db: false }, { rows_written: 0 }]) {
    assert.deepEqual(await read(reply([before], meta)), before);
  }
  for (const data of [
    { ...reply(), success: false }, { success: true, result: [] },
    { success: true, result: [...reply().result, ...reply().result] },
    { success: true, result: [{ ...reply().result[0], success: false }] },
    reply([before], {}), reply([before], { changed_db: false, rows_written: 1 }),
    reply([before], { changed_db: true, rows_written: 0 }), reply([before], { rows_written: 0, changes: 1 }),
    reply([]), reply([before, before]), reply([null]), reply([{ ...before, description: token }]),
    reply([{ ...before, updated_by: undefined }]), reply([{ ...before, id: "42" }]),
    reply([{ ...before, organization_id: 32 }]), reply([{ ...before, metadata_version: 0 }]),
    reply([{ ...before, updated_by: -1 }]), reply([{ ...before, updated_at: "2018-12-25 02:14:59" }]),
  ]) {
    await assert.rejects(read(data), { name: "AcceptanceError" });
  }
});

test("RF20 accepts actual metadata and list serialization, Brasília summer time and year rollover", async () => {
  const observed = observation();
  const row = {
    ...after, active: 1, lifecycle_state: "ACTIVE", slug: scope.slug, organization_slug: scope.organizationSlug,
    name: "Synthetic", description: "not-for-export", updated_by_name_snapshot: "Synthetic editor",
  };
  const metadata = serializePublicProjectMetadata(row);
  observed.get = { ...metadata, ...projectEventTimes(metadata) };
  const DB = {
    prepare(sql) {
      return {
        first: () => null,
        bind: () => ({ all: () => ({ results: sql.includes("FROM user_projects") ? [row] : [] }) }),
      };
    },
  };
  [observed.lista] = await listProjectsForActiveOrganization({ DB }, {
    id: scope.editorId, role: "editor", activeOrganizationId: scope.organizationId,
  });
  observed.tela.extra = "not-for-export";
  const result = compareObservation(observed);
  assert.deepEqual(result, { antes: before, depois: after, patch: projected, get: projected, lista: projected, tela });
  for (const key of Object.keys(result)) assert.notEqual(result[key], observed[key]);
});

test("RF20 preserves observed whitespace, accepts equal SQL seconds and an event in the truncated first second", () => {
  const observed = observation();
  observed.antes.updated_at = observed.depois.updated_at;
  observed.tela.alteradoEm = " 31  de dez. de 2026,\u00a022:15 ";
  assert.deepEqual(compareObservation(observed).tela, observed.tela);
});

test("RF20 rejects missing, unzoned, civil and impossible times without normalizing bad calendar values", () => {
  for (const value of [null, "", "2026-12-01", "2026-02-29 12:00:00", "2026-12-31 24:00:00",
    "2026-12-14T20:29:00Z", "2026-12-14 20:29:00.001", "2026-12-14 20:29:00\n"]) {
    for (const name of ["created_at", "updated_at"]) {
      const observed = observation();
      observed.antes[name] = value;
      assert.throws(() => compareObservation(observed), { name: "AcceptanceError" });
    }
  }
  for (const value of [null, "2027-01-01 01:15:12", "2027-01-01T01:15:12+00:00", "2026-02-29T12:00:00Z"]) {
    assert.throws(() => compareObservation({ ...observation(), startedAt: value }), { code: "RF20_UTC_INVALID" });
  }
});

test("RF20 rejects changed creation, time regression, unsolicited author, missed version and out-of-window events", () => {
  for (const delta of [
    { scope: { ...scope, metadataVersion: 5 } },
    { antes: { ...before, created_at: "2018-12-25 02:15:01" } },
    { antes: { ...before, updated_at: "2027-01-01 01:15:13" } },
    { depois: { ...after, updated_by: null } }, { depois: { ...after, updated_by: 54 } },
    { depois: { ...after, metadata_version: 8 } }, { depois: { ...after, metadata_version: 6 } },
    { startedAt: "2027-01-01T01:15:13Z" }, { finishedAt: "2027-01-01T01:15:12.998Z" },
    { startedAt: "2027-01-01T01:15:10Z", finishedAt: "2027-01-01T01:15:11.999Z" },
  ]) assert.throws(() => compareObservation({ ...observation(), ...delta }), { name: "AcceptanceError" });
});

for (const key of ["patch", "get", "lista"]) {
  test(`RF20 ${key} rejects stale or foreign objects, wrong actor and noncanonical API seconds`, () => {
    for (const delta of [
      { id: 43 }, { slug: "other" }, { active: false }, { organizationId: 32 }, { organization_id: 32 },
      { organization: { id: 31, slug: "other" } }, { updatedBy: null }, { updatedBy: { id: 54 } },
      { metadataVersion: 6 }, { createdAt: null }, { createdAt: "2018-12-25T02:15:01Z" },
      { updatedAt: "2027-01-01T01:15:12.000Z" }, { updatedAt: "2027-01-01T01:15:12" },
      { updatedAt: "2026-12-31T22:15:12-03:00" },
    ]) {
      const observed = observation();
      Object.assign(observed[key], delta);
      assert.throws(() => compareObservation(observed), { name: "AcceptanceError" });
    }
  });
}

test("RF20 compares both DOM values, refusing UTC, a fixed three-hour offset, a stale minute or missing text", () => {
  for (const invalid of [
    null, {}, { ...tela, criadoEm: "24 de dez. de 2018, 23:15" }, { ...tela, alteradoEm: "1 de jan. de 2027, 01:15" },
    { ...tela, alteradoEm: "31 de dez. de 2026, 22:14" }, { ...tela, criadoEm: null },
  ]) assert.throws(() => compareObservation({ ...observation(), tela: invalid }), { code: "RF20_DISPLAY_INVALID" });
});
