import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { verifyControl, verifyRelease } from "../scripts/acceptance/rf20-release.mjs";
import {
  CF_ACCOUNT_ID, CF_API_ORIGIN, CF_PROJECT_NAME, PRODUCT_BRANCH, PRODUCTION_APP_ORIGIN, PRODUCTION_D1_ID,
} from "../scripts/acceptance/production-acceptance-lib.mjs";

const sha = "c".repeat(40);
const id = "0123abcf-7777-4567-8888-111111111111";
const custom = "https://maps.maonotecnologia.com.br";
const deployment = "https://0123abcf.maono-kepler-v1.pages.dev";
const projectPath = "/client/v4/accounts/" + CF_ACCOUNT_ID + "/pages/projects/" + CF_PROJECT_NAME;
const entryPath = "/assets/index-aBc_d3-5.js";
const projectsPath = "/assets/Projects-Q6_wx-32.js";
const html = '<script type="module" crossorigin src="' + entryPath + '"></script>';
const script = 'const deps=["assets/Projects-Q6_wx-32.js"];const load=()=>import("./Projects-Q6_wx-32.js");';
const projects = 'export const locale = "Horário de Brasília";';
const hash = content => createHash("sha256").update(content).digest("hex");

function fixture() {
  const canonical = {
    environment: "production", url: deployment, id, is_skipped: false,
    latest_stage: { name: "deploy", status: "success" },
    deployment_trigger: { metadata: { branch: PRODUCT_BRANCH, commit_hash: sha, commit_dirty: false } },
  };
  const project = {
    name: CF_PROJECT_NAME, subdomain: new URL(PRODUCTION_APP_ORIGIN).hostname, production_branch: PRODUCT_BRANCH,
    deployment_configs: { production: { d1_databases: { DB: { id: PRODUCTION_D1_ID } } } },
    canonical_deployment: canonical,
  };
  const domain = { name: new URL(custom).hostname, status: "active" };
  const queue = [structuredClone(canonical)];
  const calls = [];
  const f = {
    project, domain, canonical, queue, calls,
    publicFiles: new Map([["/", html], [entryPath, script], [projectsPath, projects]]),
    fillQueue() {
      for (let i = 1; i <= 25; i++) {
        queue.push({ environment: "production", id: id.slice(0, -12) + String(i).padStart(12, "0"),
          latest_stage: { name: "build", status: "failure" } });
      }
    },
    async fetchImpl(url, init) {
      assert.equal(init.method, "GET");
      assert.equal(init.redirect, "error");
      assert.equal(init.body, undefined);
      assert.ok(init.signal instanceof AbortSignal);
      init.signal.throwIfAborted();
      calls.push(url);
      if (url.origin === CF_API_ORIGIN) {
        assert.equal(init.headers.Authorization, "Bearer synthetic-only");
        if (url.pathname === projectPath) return Response.json({ success: true, result: project });
        if (url.pathname === projectPath + "/domains/maps.maonotecnologia.com.br") {
          return Response.json({ success: true, result: domain });
        }
        assert.equal(url.pathname, projectPath + "/deployments");
        assert.equal(url.searchParams.get("env"), "production");
        assert.equal(url.searchParams.get("per_page"), "25");
        const page = Number(url.searchParams.get("page") ?? 1);
        const result = queue.slice((page - 1) * 25, page * 25);
        const envelope = {
          success: true, result,
          result_info: { page, per_page: 25, total_count: queue.length, total_pages: Math.ceil(queue.length / 25), count: result.length },
        };
        f.changeQueue?.(envelope, page);
        return Response.json(envelope);
      }
      assert.ok([custom, deployment].includes(url.origin));
      assert.equal(url.search, "");
      assert.equal(url.hash, "");
      assert.equal(init.credentials, "omit");
      assert.equal(init.cache, "no-store");
      assert.deepEqual([...new Headers(init.headers)], []);
      assert.ok(f.publicFiles.has(url.pathname));
      const response = f.serve?.(url);
      if (response) return response;
      return new Response(f.publicFiles.get(url.pathname), {
        headers: { "content-type": url.pathname === "/" ? "text/html; charset=utf-8" : "application/javascript" },
      });
    },
    verify(overrides = {}, verify = verifyRelease) {
      return verify({
        token: "synthetic-only", manifest: { id: "rf20-project-metadata-time", managedFlags: {} },
        expectedCommit: sha, deploymentId: id, fetchImpl: f.fetchImpl, ...overrides,
      });
    },
  };
  return f;
}

test("RF-20 rechecks only the control plane at write admission, including later queue pages", async () => {
  const f = fixture();
  f.fillQueue();
  assert.equal(await f.verify({}, verifyControl), undefined);
  assert.equal(f.calls.length, 4);
  assert.ok(f.calls.every(url => url.origin === CF_API_ORIGIN));
  f.queue[25].latest_stage.status = "active";
  await assert.rejects(f.verify({}, verifyControl), { code: "RF20_DEPLOYMENT_PENDING" });
  assert.ok(f.calls.every(url => url.origin === CF_API_ORIGIN));
});

test("RF-20 verifies both bundles byte for byte and keeps Pages and application origins separate", async () => {
  const f = fixture();
  f.fillQueue();
  f.queue[3].is_skipped = true;
  f.queue[3].latest_stage = null;
  f.queue[4].latest_stage.status = "canceled";
  const { project, assets } = await f.verify();
  assert.equal(project.baseUrl, PRODUCTION_APP_ORIGIN);
  assert.equal(project.customOrigin, custom);
  assert.equal(project.canonical.id, id);
  assert.deepEqual(assets, { entryPath, projectsPath, entrySha256: hash(script), projectsSha256: hash(projects) });
  assert.equal(f.calls.filter(url => url.searchParams.get("page") === "2").length, 1);
  for (const origin of [custom, deployment]) {
    assert.deepEqual(f.calls.filter(url => url.origin === origin).map(url => url.pathname), ["/", entryPath, projectsPath]);
  }
});

test("RF-20 rejects an absent or untrusted deployment pin before any fetch", async () => {
  const f = fixture();
  for (const deploymentId of [undefined, id + "\n", custom, id + ".example.org", "0123abcf"]) {
    await assert.rejects(f.verify({ deploymentId }), { code: "RF20_DEPLOYMENT_ID_INVALID" });
  }
  await assert.rejects(f.verify({ expectedCommit: "wrong" }), { code: "EXPECTED_COMMIT_INVALID" });
  assert.deepEqual(f.calls, []);
});

for (const [label, change, code] of [
  ["wrong branch", f => { f.project.production_branch = "main"; }, "PRODUCTION_BRANCH_MISMATCH"],
  ["other D1", f => { f.project.deployment_configs.production.d1_databases.DB.id = "other"; }, "PRODUCTION_D1_MISMATCH"],
  ["other SHA", f => { f.canonical.deployment_trigger.metadata.commit_hash = "d".repeat(40); }, "PRODUCTION_DEPLOYMENT_MISMATCH"],
  ["dirty SHA", f => { f.canonical.deployment_trigger.metadata.commit_dirty = true; }, "PRODUCTION_DEPLOYMENT_MISMATCH"],
  ["skipped", f => { f.canonical.is_skipped = true; }, "RF20_CANONICAL_MISMATCH"],
  ["different deployment", f => { f.canonical.id = id.replace("0", "9"); }, "RF20_CANONICAL_MISMATCH"],
  ["other trigger", f => { f.canonical.deployment_trigger.metadata.branch = "main"; }, "RF20_CANONICAL_MISMATCH"],
  ["wrong subdomain", f => { f.project.subdomain += ".invalid"; }, "RF20_CANONICAL_MISMATCH"],
  ["other hash host", f => { f.canonical.url = deployment.replace("0123abcf", "aaaaaaaa"); }, "RF20_CANONICAL_MISMATCH"],
  ["untrusted host suffix", f => { f.canonical.url += ".invalid"; }, "RF20_CANONICAL_MISMATCH"],
  ["pending domain", f => { f.domain.status = "pending"; }, "RF20_DOMAIN_INACTIVE"],
  ["other domain", f => { f.domain.name = "alternate.invalid"; }, "RF20_DOMAIN_INACTIVE"],
  ["queue lacks canonical", f => { f.queue[0].id = id.replace("0", "9"); }, "RF20_CANONICAL_NOT_LISTED"],
  ["queue canonical differs", f => { f.queue[0].url = custom; }, "RF20_QUEUE_CANONICAL_MISMATCH"],
  ["pending page two", f => { f.fillQueue(); f.queue[25].latest_stage.status = "active"; }, "RF20_DEPLOYMENT_PENDING"],
  ["build succeeded without deploy", f => { f.fillQueue(); f.queue[25].latest_stage.status = "success"; }, "RF20_DEPLOYMENT_PENDING"],
  ["duplicate across pages", f => { f.fillQueue(); f.queue[25].id = id; }, "RF20_QUEUE_INVALID"],
  ["preview in production", f => { f.queue[0].environment = "preview"; }, "RF20_QUEUE_INVALID"],
  ["no pagination", f => { f.changeQueue = body => { delete body.result_info; }; }, "RF20_PAGINATION_INVALID"],
  ["unbounded queue", f => { f.changeQueue = body => { body.result_info.total_count = 2 ** 31; }; }, "RF20_PAGINATION_INVALID"],
  ["missing rows", f => { f.changeQueue = body => { body.result_info.total_count = 2; }; }, "RF20_PAGINATION_INVALID"],
  ["stale page", f => { f.fillQueue(); f.changeQueue = body => { body.result_info.page = 1; }; }, "RF20_PAGINATION_INVALID"],
  ["total changes", f => {
    f.fillQueue();
    f.changeQueue = (body, page) => { if (page === 2) body.result_info.total_count++; };
  }, "RF20_PAGINATION_INVALID"],
]) {
  test("RF-20 blocks static probes on " + label, async () => {
    const f = fixture();
    change(f);
    await assert.rejects(f.verify(), { code });
    assert.ok(f.calls.every(url => url.origin === CF_API_ORIGIN));
  });
}

const js = value => new Response(value, { headers: { "content-type": "text/javascript" } });
for (const [label, path, response, code] of [
  ["old module name", "/", () => new Response(html.replace("aBc_d3-5", "old"), { headers: { "content-type": "text/html" } }), "RF20_ENTRY_MISMATCH"],
  ["entry content", entryPath, () => js(script + " "), "RF20_ENTRY_MISMATCH"],
  ["Projects content", projectsPath, () => js(projects + " "), "RF20_PROJECTS_MISMATCH"],
  ["HTML fallback", projectsPath, () => new Response(html, { headers: { "content-type": "text/html" } }), "RF20_ASSET_TYPE_INVALID"],
  ["redirect", "/", () => Response.redirect("https://invalid.example"), "RF20_HTTP_RESPONSE_INVALID"],
  ["partial content", entryPath, () => new Response(script, { status: 206 }), "RF20_HTTP_RESPONSE_INVALID"],
  ["empty module", projectsPath, () => js(""), "RF20_ASSET_EMPTY"],
  ["oversized body", "/", () => new Response("x".repeat(512 * 1024 + 1), { headers: { "content-type": "text/html" } }), "RF20_ASSET_TOO_LARGE"],
]) {
  test("RF-20 rejects " + label, async () => {
    const f = fixture();
    f.serve = url => url.origin === custom && url.pathname === path ? response() : null;
    await assert.rejects(f.verify(), { code });
  });
}

test("RF-20 refuses ambiguous paths before following any link", async () => {
  for (const page of [html + html, "<base href='/other/'>" + html, html.replace(entryPath, "//other.invalid/x"), "<!--" + html + "-->"]) {
    const f = fixture();
    f.publicFiles.set("/", page);
    await assert.rejects(f.verify(), { code: "RF20_ENTRY_INVALID" });
    assert.ok(f.calls.every(url => url.origin === CF_API_ORIGIN || url.pathname === "/"));
  }
  for (const entry of ['"assets/Projects-abc.js"', script + 'import("./Projects-second.js")']) {
    const f = fixture();
    f.publicFiles.set(entryPath, entry);
    await assert.rejects(f.verify(), { code: "RF20_PROJECTS_INVALID" });
  }
});

test("RF-20 observes a release or queue change during the probe", async () => {
  const f = fixture();
  f.serve = url => { if (url.origin === custom && url.pathname === projectsPath) f.domain.status = "blocked"; };
  await assert.rejects(f.verify(), { code: "RF20_DOMAIN_INACTIVE" });
  const g = fixture();
  g.serve = url => { if (url.origin === custom && url.pathname === projectsPath) g.fillQueue(); };
  await assert.rejects(g.verify(), { code: "RF20_QUEUE_CHANGED" });
});

test("RF-20 honors the phase deadline while reading public assets", async () => {
  const f = fixture();
  let expired = false;
  f.serve = url => { if (url.pathname === entryPath) expired = true; };
  const budget = {
    requestTimeoutMs: ms => Math.min(ms, 1000),
    assertActive() { if (expired) throw Object.assign(new Error("expired"), { code: "ACCEPTANCE_PHASE_TIMEOUT" }); },
  };
  await assert.rejects(f.verify({ budget }), { code: "ACCEPTANCE_PHASE_TIMEOUT" });
  assert.equal(f.calls.some(url => url.pathname === projectsPath), false);
});
