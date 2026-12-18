import assert from "node:assert/strict";
import test from "node:test";
import { persistenceFixture } from "./helpers/project-persistence-fixture.mjs";
import { localStorage } from "./helpers/project-save-operation-fixture.mjs";
import { config, create, request, update } from "./helpers/durable-project-http.mjs";
import { onRequest as projectStream } from "../functions/api/projects/[slug]/config-stream.js";
import { onRequest as review } from "../functions/api/projects/[slug]/change-requests/[id]/review.js";
import { createProjectConfigRevisionDirectDescriptor } from "../functions/_lib/project-config-revision-direct-delivery.js";
import { loadProjectConfigStream } from "../src/pages/Kepler/map-url-loader/project-config-stream-client.ts";
import { loadReviewBaseProjectConfig } from "../src/pages/Kepler/change-requests/review-base-config-client.ts";

const negotiate = { "X-Maono-Accept-Config-Transport": "assembled" };
const pin = { "X-Maono-Expected-Project-Id": "1", "X-Maono-Expected-Config-Revision": "1" };
const noPrivateData = /parts-v1|project-config:|\.maono-part-|\/offline\/a|[a-f0-9]{64}|downloadUrl/;

async function fixture(t, segmented = true, local = false) {
  const f = persistenceFixture(t);
  if (local) localStorage({ env: f.env, sqlite: f.db });
  f.env.PROJECT_CONFIG_PARTS_V1 = String(segmented);
  f.map = config("área 🗺️");
  // Use the same non-trivial table with either writer. Tiny JSON is allowed
  // to stay inline even when the segmented writer is enabled.
  const table = f.map.datasets[0].data;
  table.allData = Array.from({ length: 512 }, () => table.allData[0]);
  assert.ok(JSON.stringify(table).length > 4096);
  const saved = await create(f, f.map);
  assert.equal(saved.data.operation?.state, "PUBLISHED", JSON.stringify(saved.data));
  assert.equal(f.project().config_storage_ref.includes("/parts-v1/"), segmented);
  f.base = "/api/projects/" + f.project().slug;
  f.url = f.base + "/config-stream?delivery=direct";
  f.reviewUrl = f.base + "/change-requests/proposal/review";
  f.db.exec(`INSERT INTO project_change_requests(id,organization_id,project_id,requested_by_user_id,base_revision,reason,idempotency_key,submission_hash)
    VALUES('proposal',1,1,1,1,'Review test','change-request-0001','${"a".repeat(64)}')`);
  f.read = async (url, headers = {}, userId = 1) => {
    const tasks = [];
    const handler = url.startsWith(f.reviewUrl) ? review : projectStream;
    const response = await handler({
      env: f.env, request: request(f, url, { headers, userId }),
      params: { slug: f.project().slug, id: "proposal" }, waitUntil: p => tasks.push(p),
    });
    await Promise.all(tasks);
    return response;
  };
  return f;
}

test("assembled: project stream returns exact bytes to the same origin, including after disabling writes", async t => {
  const f = await fixture(t);
  f.env.PROJECT_CONFIG_PARTS_V1 = "false";
  const bytes = new TextEncoder().encode(JSON.stringify(f.map));
  for (const url of [f.url, f.base + "/config-stream"]) {
    const response = await f.read(url, negotiate);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("X-Maono-Config-Transport"), "assembled");
    assert.equal(response.headers.get("X-Maono-Config-Size"), String(bytes.length));
    assert.equal(response.headers.get("X-Maono-Config-Revision"), "1");
    assert.match(response.headers.get("Cache-Control"), /private, no-store/);
    assert.equal(response.headers.get("Cross-Origin-Resource-Policy"), "same-origin");
    assert.doesNotMatch(JSON.stringify([...response.headers]), noPrivateData);
    assert.deepEqual(new Uint8Array(await response.arrayBuffer()), bytes);
  }
  const calls = [];
  const result = await loadProjectConfigStream(f.project().slug, new AbortController().signal, {
    fetchImpl: (url, init) => {
      calls.push({ url, init });
      return f.read(url, init.headers);
    },
  });
  assert.deepEqual(result.config, f.map);
  assert.equal(result.projectId, 1);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].init.mode, "same-origin");
  assert.equal(calls[0].init.redirect, "error");
  assert.ok(!f.calls.some(c => c.op === "get_temporary_link"));
});

test("assembled: require authorization, scope, protocol and expected revision before storage", async t => {
  const f = await fixture(t);
  const count = f.calls.length;
  assert.equal((await f.read(f.url)).status, 412);
  assert.equal((await f.read(f.url, negotiate, 2)).status, 404);
  assert.equal((await f.read(f.url, { ...negotiate, "X-Maono-Expected-Config-Revision": "8" })).status, 409);
  assert.equal((await f.read(f.url, { ...negotiate, "X-Maono-Expected-Project-Id": "8" })).status, 409);
  const base = f.reviewUrl + "?delivery=assembled";
  assert.equal((await f.read(base)).status, 409);
  assert.equal((await f.read(base, pin, 2)).status, 404);
  assert.equal((await f.read(base, { ...pin, "X-Maono-Expected-Config-Revision": "2" })).status, 409);
  assert.equal((await f.read(base, { ...pin, "X-Maono-Expected-Project-Id": "2" })).status, 409);
  await assert.rejects(createProjectConfigRevisionDirectDescriptor(f.env, {
    project: { ...f.project(), organization_id: 2 }, ledger: f.ledger(), revision: 1,
  }), { code: "MAP_CONFIG_STORAGE_REF_MISMATCH" });
  assert.equal(f.calls.length, count);
});

test("assembled: a project pointer with a different revision cannot expose the original document", async t => {
  const f = await fixture(t);
  f.db.exec("UPDATE projects SET config_revision=config_revision+1 WHERE id=1");
  const before = f.calls.length;
  assert.equal((await f.read(f.url, negotiate)).status, 409);
  assert.equal(f.calls.length, before);
});

test("assembled: local-d1 review reads a historical base and rejects a different provider before any download", async t => {
  const f = await fixture(t, true, true);
  f.env.PROJECT_CONFIG_PARTS_V1 = "false";
  assert.equal((await update(f, config("second"))).data.operation.state, "PUBLISHED");
  const workspace = await f.read(f.reviewUrl);
  assert.equal(workspace.status, 200);
  const { review } = await workspace.json();
  assert.equal(review.base.delivery.transport, "assembled");
  assert.equal(review.base.delivery.revision, 1);
  assert.equal(review.project.currentRevision, 2);
  const url = f.reviewUrl + "?delivery=assembled";
  const response = await f.read(url, pin);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), f.map);
  f.env.STORAGE_DRIVER = "dropbox";
  assert.equal((await f.read(f.reviewUrl)).status, 409);
  assert.equal((await f.read(url, pin)).status, 409);
  assert.equal(f.calls.length, 0);
});

test("assembled: a damaged part cannot become a successful map or an external URL", async t => {
  const f = await fixture(t);
  const part = [...f.objects].find(([name]) => name.includes(".maono-part-"))[1];
  part.bytes[0] ^= 1;
  const attempts = [];
  await assert.rejects(loadProjectConfigStream(f.project().slug, new AbortController().signal, {
    fetchImpl: (url, init) => {
      attempts.push(init.headers);
      return f.read(url, init.headers);
    }, sleep: async () => {},
  }), { code: "MAP_CONFIG_STREAM_INTERRUPTED" });
  assert.equal(attempts.length, 2);
  assert.deepEqual(attempts[1], { ...attempts[0], ...pin });
  assert.ok(!f.calls.some(c => c.op === "get_temporary_link"));
});

test("assembled: review reads the authorized historical base, rejects a revoked session and keeps metadata private", async t => {
  const f = await fixture(t);
  const saved = await update(f, { ...f.map, offlineSequence: "later revision" });
  assert.equal(saved.data.operation.state, "PUBLISHED");
  const workspace = await f.read(f.reviewUrl);
  const text = await workspace.text();
  assert.equal(workspace.status, 200, text);
  assert.doesNotMatch(text, noPrivateData);
  const result = JSON.parse(text).review;
  assert.equal(result.project.currentRevision, 2);
  assert.equal(result.base.delivery.transport, "assembled");
  assert.equal(result.base.delivery.revision, 1);
  const calls = [];
  const provider = globalThis.fetch;
  t.mock.method(globalThis, "fetch", (url, init) => {
    if (!String(url).startsWith("/")) return provider(url, init);
    calls.push({ url, init });
    return f.read(url, init.headers);
  });
  const loaded = await loadReviewBaseProjectConfig(f.project().slug, "proposal", new AbortController().signal);
  assert.deepEqual(loaded.config, f.map);
  assert.deepEqual(calls.map(c => c.url), [f.reviewUrl, f.reviewUrl + "?delivery=assembled"]);
  assert.deepEqual(calls[1].init.headers, pin);
  assert.equal(calls[1].init.credentials, "same-origin");
  assert.equal(calls[1].init.mode, "same-origin");
  assert.equal(calls[1].init.redirect, "error");
  assert.ok(!f.calls.some(c => c.op === "get_temporary_link"));
  const count = f.calls.length;
  f.db.exec("UPDATE user_projects SET access_level='viewer' WHERE user_id=1 AND project_id=1");
  assert.equal((await f.read(f.reviewUrl + "?delivery=assembled", pin)).status, 403);
  f.db.exec("DELETE FROM sessions WHERE user_id = 1");
  assert.equal((await f.read(f.reviewUrl + "?delivery=assembled", pin)).status, 401);
  assert.equal(f.calls.length, count);
});

test("assembled: a corrupted manifest fails before sending bytes without revealing storage details", async t => {
  const f = await fixture(t);
  const manifest = [...f.objects].find(([name]) => name.endsWith(".parts-v1"))[1];
  manifest.bytes[0] ^= 1;
  for (const [url, headers] of [[f.url, negotiate], [f.reviewUrl + "?delivery=assembled", pin]]) {
    const response = await f.read(url, headers);
    assert.equal(response.status, 409);
    assert.doesNotMatch(await response.text(), noPrivateData);
  }
  assert.ok(!f.calls.some(c => c.op === "get_temporary_link"));
});

test("assembled: a workspace cannot inject a credentialed URL or substitute another project", async t => {
  for (const extra of [{ downloadUrl: "https://untrusted.invalid/" }, { projectId: 4 }]) {
    const id = "proposal-" + Object.keys(extra)[0];
    const calls = [];
    const mocked = t.mock.method(globalThis, "fetch", async url => {
      calls.push(url);
      return Response.json({ ok: true, review: {
        contractVersion: 2, project: { id: 1, slug: "offline-map" },
        changeRequest: { id, projectId: 1, baseRevision: 1 },
        base: { revision: 1, sizeBytes: 20, delivery: {
          transport: "assembled", projectId: 1, revision: 1, sizeBytes: 20, ...extra,
        } },
      } });
    });
    await assert.rejects(loadReviewBaseProjectConfig("offline-map", id, new AbortController().signal),
      { code: "CHANGE_REQUEST_BASE_DESCRIPTOR_INVALID" });
    assert.equal(calls.length, 1);
    mocked.mock.restore();
  }
});

test("legacy: direct descriptor still points to the complete immutable JSON for editor and review", async t => {
  const f = await fixture(t, false);
  f.env.PROJECT_CONFIG_PARTS_V1 = "true";
  const direct = await (await f.read(f.url, negotiate)).json();
  const workspace = await (await f.read(f.reviewUrl)).json();
  for (const descriptor of [direct, workspace.review.base.delivery]) {
    assert.equal(descriptor.transport, "direct");
    assert.equal(descriptor.downloadUrl, "https://offline.invalid/temporary-config");
  }
  assert.equal((await f.read(f.reviewUrl + "?delivery=assembled", pin)).status, 409);
});

test("assembled: clients reject mismatched stream headers before parsing or retrying", async t => {
  const headers = {
    "X-Maono-Config-Transport": "assembled", "X-Maono-Project-Id": "1",
    "X-Maono-Config-Revision": "2", "X-Maono-Config-Size": "2",
  };
  const signal = new AbortController().signal;
  await assert.rejects(loadProjectConfigStream("offline-map", signal, {
    fetchImpl: async () => new Response("{}", { headers }),
  }), { code: "MAP_CONFIG_STREAM_HEADERS_INVALID" });
  const id = "header-mismatch";
  const calls = [];
  t.mock.method(globalThis, "fetch", async url => {
    calls.push(url);
    if (calls.length > 1) return new Response("{}", { headers: {
      ...headers, "X-Maono-Stream-Integrity-Mode": "verified-parts",
    } });
    return Response.json({ ok: true, review: {
      contractVersion: 2, project: { id: 1, slug: "offline-map" },
      changeRequest: { id, projectId: 1, baseRevision: 1 },
      base: { revision: 1, sizeBytes: 2, delivery: {
        transport: "assembled", projectId: 1, revision: 1, sizeBytes: 2,
      } },
    } });
  });
  await assert.rejects(loadReviewBaseProjectConfig("offline-map", id, signal),
    { code: "CHANGE_REQUEST_BASE_DESCRIPTOR_INVALID" });
  assert.equal(calls.length, 2);
});
