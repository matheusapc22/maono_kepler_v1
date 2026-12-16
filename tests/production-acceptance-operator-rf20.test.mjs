import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "../scripts/acceptance/operator.mjs";
import { listSuites, publicManifest, getSuite } from "../scripts/acceptance/registry.mjs";
import { PRODUCTION_D1_ID } from "../scripts/acceptance/production-acceptance-lib.mjs";
import { hash, json, ORIGIN, privateStore } from "../scripts/acceptance/rf20-window.mjs";

const suite = "rf20-project-metadata-time";
const sha = "b".repeat(40);
const timestamp = "2027-01-01T01:15:00.345Z";
const uuid = n => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
const original = "Private synthetic description";
const name = "Private synthetic title";
const scope = {
  organizationId: 44, organizationSlug: "example-qa", projectId: 800, slug: "test-approved-project",
  editorId: 51, metadataVersion: 7, nameSha256: hash(name), descriptionSha256: hash(original), recoveryRef: uuid(4),
};
const confirmation = {
  preflight: "PREPARE_PRODUCTION_ACCEPTANCE", run: "RUN_PRODUCTION_ACCEPTANCE", closure: "RESTORE_PRODUCTION_ACCEPTANCE_SAFE_STATE",
};
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAAAAABX3VL4AAAADklEQVR4nGNg+M/wnwEABgAB/4/x/JoAAAAASUVORK5CYII=", "base64");
const timeText = new Intl.DateTimeFormat("pt-BR", {
  dateStyle: "medium", timeStyle: "short", timeZone: "America/Sao_Paulo",
}).format(new Date(timestamp));

test("RF20 OP-01 registered independently, immutable and flag-free", () => {
  assert.equal(listSuites().filter(s => s.id === suite).length, 1);
  const manifest = publicManifest(suite);
  assert.equal(manifest.requiresBrowser, true);
  assert.equal(manifest.mutationMode, "controlled_mutation");
  assert.deepEqual(manifest.managedFlags, {});
  assert.deepEqual(manifest.cases, ["TZ-09"]);
  assert.deepEqual(manifest.requiredPermissions.editor, ["project.view", "project.edit"]);
  assert.throws(() => getSuite(suite).manifest.cases.push("other"));
  assert.throws(() => getSuite("rf20-unknown"), { code: "SUITE_NOT_REGISTERED" });
});

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "rf20-operator-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const files = new Map();
  const db = {
    id: scope.projectId, organization_id: scope.organizationId, metadata_version: scope.metadataVersion,
    created_at: "2027-01-01 01:15:00", updated_at: "2027-01-01 01:15:00", updated_by: null,
  };
  const session = {
    authenticated: true, user: { id: scope.editorId, role: "editor", activeOrganizationId: scope.organizationId },
    activeOrganization: { id: scope.organizationId, slug: scope.organizationSlug },
    projects: [{ id: scope.projectId, organizationId: scope.organizationId, slug: scope.slug, active: true, accessLevel: "editor" }],
    permissions: ["project.view", "project.edit"], deniedPermissions: [],
  };
  const calls = [];
  const state = {
    files, calls, db, session, description: original, grant: () => {}, configure: () => {},
    now: Date.parse(timestamp), activeSessions: new Set(),
  };
  let loginSequence = 0;
  const dto = () => ({
    id: db.id, name, slug: scope.slug, description: state.description, metadataVersion: db.metadata_version,
    organizationId: scope.organizationId, organization_id: scope.organizationId, organization: { ...session.activeOrganization }, active: true, accessLevel: "editor",
    createdAt: "2027-01-01T01:15:00Z", updatedAt: "2027-01-01T01:15:00Z",
    updatedBy: db.updated_by ? { id: db.updated_by } : null, createdBy: { id: 27 },
  });
  const apply = description => {
    db.metadata_version++;
    db.updated_by = scope.editorId;
    state.description = description;
  };
  const release = {
    project: {
      name: "maono-kepler-v1", productionBranch: "mano_kepler_v1", databaseId: PRODUCTION_D1_ID,
      baseUrl: "https://maono-kepler-v1.pages.dev", customOrigin: ORIGIN, pendingProductionDeployments: [],
      canonical: { id: uuid(1), environment: "production", stage: "deploy", status: "success", commit: sha,
        commitDirty: false, isSkipped: false },
    },
    assets: { entrySha256: hash("entry"), projectsSha256: hash("projects"),
      entryPath: "/assets/index-test.js", projectsPath: "/assets/Projects-test.js" },
  };
  state.release = release;
  const runtime = {
    now: () => state.now,
    store: {
      async read(key) { assert.ok(files.has(key)); return files.get(key); },
      async save(key, bytes) {
        if (files.has(key) || state.failFile === key) throw new Error("Private storage failure");
        files.set(key, bytes);
        if (key === "armed.json") state.afterArmed?.();
      },
    },
    async verifyRelease() { calls.push("release"); state.onRelease?.(); return structuredClone(release); },
    async verifyControl() { calls.push("control"); },
    async readProjectRow() { calls.push("D1"); return { ...db }; },
    async fetchImpl(url, init) {
      assert.equal(url.origin, ORIGIN);
      assert.equal(init.redirect, "error");
      if (url.pathname === "/api/auth/login") {
        calls.push("login");
        const cookie = "maono_session=synthetic-only-" + ++loginSequence;
        state.activeSessions.add(cookie);
        state.loggedOut = false;
        if (state.lostLogin) throw new Error("Lost response after issuing a synthetic session");
        return Response.json({ ok: true, authenticated: true, user: { id: scope.editorId, role: state.role || "editor" } },
          { headers: { "set-cookie": cookie + "; HttpOnly" } });
      }
      assert.equal(init.headers.Cookie, "maono_session=synthetic-only-" + loginSequence);
      if (url.pathname === "/api/auth/logout") {
        assert.equal(init.method, "POST");
        calls.push("logout");
        state.loggedOut = !state.stillActive;
        if (state.loggedOut) state.activeSessions.delete(init.headers.Cookie);
        return Response.json({ ok: true, authenticated: false, user: null });
      }
      if (url.pathname === "/api/session") {
        calls.push("session");
        if (!state.activeSessions.has(init.headers.Cookie)) return Response.json({ authenticated: false, user: null });
        return Response.json(session);
      }
      assert.equal(url.pathname, "/api/projects/" + scope.slug + "/metadata");
      if (init.method === "PATCH") {
        calls.push("restore");
        assert.deepEqual(JSON.parse(init.body), { description: original, metadataVersion: scope.metadataVersion + 1 });
        if (state.conflict) return Response.json({}, { status: 409 });
        apply(original);
        if (state.restoreLost) throw Error("lost restore");
      } else {
        assert.equal(init.method, "GET");
      }
      return Response.json({ ok: true, project: dto() });
    },
    async editInBrowser(input) {
      await state.beforeAdmission?.();
      await input.assertAdmission();
      calls.push("edit");
      assert.ok(files.has("armed.json"));
      if (state.beforeCommit) throw Error("unknown");
      apply(input.marker);
      const after = dto();
      await state.afterCommit?.(input);
      return { patch: after, get: after, lista: after, png, tela: { criadoEm: timeText, alteradoEm: timeText } };
    },
  };
  let sequence = 0;
  state.invoke = async (mode, extra = []) => {
    const workflowRunId = String(++sequence);
    const report = join(dir, sequence + ".json");
    const grant = {
      mode, confirmation: confirmation[mode], suite, version: 1, expectedCommit: sha, workflowRunId,
      approvedBy: "matheusapc22", environment: "production-acceptance", exclusive: true,
      identityAndAccessFrozen: true,
      projectEdit: { effective: true, userId: scope.editorId, organizationId: scope.organizationId,
        projectId: scope.projectId, source: "project", expiresAt: null },
      noPendingRecovery: mode !== "closure", synthetic: true, windowId: uuid(2), deploymentId: uuid(1),
      reservation: "rf20-" + uuid(2), scope: { ...scope }, startsAt: "2027-01-01T01:00:00.000Z",
      expiresAt: "2027-01-01T04:00:00.000Z",
      preflightSha256: files.has("preflight.json") ? hash(files.get("preflight.json")) : undefined,
    };
    if (mode === "closure") grant.priorSessionClearance = {
      windowId: grant.windowId, editorId: scope.editorId, priorWorkflowRunId: "2",
      noActiveSessions: true, checkedAt: timestamp, evidenceSha256: hash("evidence"),
    };
    state.grant(grant);
    files.set("window.json", json(grant));
    const env = {
      GITHUB_RUN_ID: workflowRunId, GITHUB_RUN_ATTEMPT: "1", GITHUB_ACTIONS: "true", GITHUB_ACTOR: "matheusapc22",
      GITHUB_EVENT_NAME: "workflow_dispatch", GITHUB_REF: "refs/heads/main", GITHUB_REPOSITORY: "matheusapc22/maono_kepler_v1",
      GITHUB_WORKFLOW_REF: "matheusapc22/maono_kepler_v1/.github/workflows/production-acceptance-operator.yml@refs/heads/main",
      MAONO_PAGES_WINDOW_OWNER: "rf20-" + uuid(2), MAONO_ACCEPTANCE_CLOUDFLARE_API_TOKEN: "mock-pages",
      ...(mode === "preflight" ? {} : {
        MAONO_ACCEPTANCE_RF20_D1_READ_TOKEN: "mock-reader",
        MAONO_ACCEPTANCE_RF20_QA_CREDENTIALS_JSON: JSON.stringify({ editor: { email: "test@example.invalid", password: "mock-password" } }),
      }),
    };
    state.configure(env);
    const code = await main(["--mode", mode, "--suite", suite, "--expected-commit", sha, "--organization-id",
      String(scope.organizationId), "--project-slug", scope.slug, "--report", report, ...extra], env, runtime);
    const raw = await readFile(report, "utf8");
    assert.doesNotMatch(raw, /Private|mock-|synthetic-only|editorId|userId|organizationId|projectId|test-approved-project|RF20-TZ09-/);
    const result = JSON.parse(raw);
    assert.equal(code, result.ok ? 0 : 1);
    return result;
  };
  return state;
}

test("RF20 OP-05 protected preparation, V+1 and V+2 in one UTC second, private evidence", async t => {
  const f = await fixture(t);
  const pre = await f.invoke("preflight");
  assert.equal(pre.ok, true);
  assert.equal(pre.writesPerformed, false);
  assert.deepEqual(f.calls, ["release"]);
  const run = await f.invoke("run");
  assert.equal(run.ok, true);
  assert.deepEqual(run.cases, [{ id: "TZ-09", status: "PASS" }]);
  assert.equal(run.cleanupComplete, true);
  assert.equal(run.configurationRestored, true);
  assert.deepEqual(f.calls.slice(-3), ["logout", "session", "release"]);
  assert.equal(f.activeSessions.size, 0);
  const closed = JSON.parse(f.files.get("session.json"));
  assert.equal(closed.closed, true);
  assert.equal(closed.workflowRunId, "2");
  assert.equal(f.description, original);
  assert.equal(f.db.metadata_version, 9);
  assert.deepEqual(f.calls.filter(c => ["edit", "restore"].includes(c)), ["edit", "restore"]);
  const o = JSON.parse(f.files.get("observacao.json"));
  assert.equal(o.reportSha256, hash(f.files.get("report.json")));
  assert.equal(o.preflightSha256, hash(f.files.get("preflight.json")));
  assert.equal(o.capturaSha256, hash(f.files.get("recarga.png")));
  assert.equal(o.depois.metadata_version, 8);
  assert.equal(JSON.parse(f.files.get("restored.json")).restored.metadata_version, 9);
  for (const [file, bytes] of f.files) if (file !== "recarga.png") {
    assert.doesNotMatch(String(bytes), /Private synthetic|mock-password|synthetic-only|RF20-TZ09-/);
  }
});

for (const [reason, change] of [
  ["absent preflight", f => f.files.delete("preflight.json")],
  ["contradictory preflight", f => {
    const proof = JSON.parse(f.files.get("preflight.json"));
    proof.preflight.canonical.status = "failure";
    f.files.set("preflight.json", json(proof));
  }],
  ["expired scoped permission", f => { f.grant = g => { g.projectEdit.expiresAt = timestamp; }; }],
  ["different grant source", f => { f.grant = g => { g.projectEdit.source = "organization"; }; }],
  ["no scoped permission", f => { f.grant = g => { delete g.projectEdit; }; }],
  ["mutable membership", f => { f.grant = g => { g.identityAndAccessFrozen = false; }; }],
  ["second project", f => { f.session.projects.push({ id: 4500 }); }],
  ["wrong confirmation", f => { f.grant = g => { g.confirmation = confirmation.preflight; }; }],
  ["different release", f => { f.release.assets.entrySha256 = hash("other"); }],
  ["wrong approver", f => { f.grant = g => { g.approvedBy = "other"; }; }],
  ["no lease", f => { f.configure = env => { delete env.MAONO_PAGES_WINDOW_OWNER; }; }],
  ["retry", f => { f.configure = env => { env.GITHUB_RUN_ATTEMPT = "2"; }; }],
  ["read token not isolated", f => { f.configure = env => { env.MAONO_ACCEPTANCE_RF20_D1_READ_TOKEN = "mock-pages"; }; }],
  ["insufficient cleanup time", f => { f.grant = g => { g.expiresAt = "2027-01-01T01:20:00.000Z"; }; }],
  ["scope hash changed", f => { f.grant = g => { g.scope.editorId++; }; }],
  ["lease revoked", f => { f.beforeAdmission = () => f.files.set("window.json", json({})); }],
  ["denied permission", f => { f.session.deniedPermissions.push("project.edit"); }],
  ["missing denials", f => { delete f.session.deniedPermissions; }],
  ["disabled organization", f => { f.session.activeOrganization.active = false; }],
  ["user denial", f => { f.session.user.deniedPermissions = ["project.edit"]; }],
  ["wrong organization", f => { f.session.activeOrganization.id++; }],
  ["admin profile", f => { f.session.user.role = "admin"; }],
  ["admin account with editor session", f => { f.role = "admin"; }],
  ["wrong user", f => { f.session.user.id++; }],
  ["changed description", f => { f.description = "unapproved"; }],
  ["uncertain previous reservation", f => { f.files.set("armed.json", json({})); }],
  ["receipt store unavailable", f => { f.failFile = "armed.json"; }],
]) test("RF20 OP-02/03/04/06 refuses before edit: " + reason, async t => {
  const f = await fixture(t);
  assert.equal((await f.invoke("preflight")).ok, true);
  change(f);
  const report = await f.invoke("run");
  assert.equal(report.complete, false);
  assert.equal(f.calls.includes("edit"), false);
  assert.equal(f.calls.includes("restore"), false);
  if (f.calls.includes("login")) assert.equal(f.loggedOut, true);
});

test("RF20 rejects the ticket identity triple before network", async t => {
  const f = await fixture(t);
  assert.equal((await f.invoke("preflight", ["--qa-user-ids", "1,2,3"])).ok, false);
  assert.deepEqual(f.calls, []);
});

// Start the run 3h59 after preparation, with a fresh and independently valid
// run lease. Only preflight freshness expires when the clock advances by 2 min.
async function nearExpiry(t) {
  const f = await fixture(t);
  const start = f.now;
  f.now -= 239 * 60_000;
  f.grant = grant => {
    grant.startsAt = new Date(f.now - 60_000).toISOString();
    grant.expiresAt = new Date(f.now + 120 * 60_000).toISOString();
  };
  assert.equal((await f.invoke("preflight")).ok, true);
  f.grant = () => {};
  f.now = start;
  f.expire = () => { f.now = start + 120_000; };
  return f;
}

for (const [phase, hook, login, armed] of [
  ["while attesting the release", "onRelease", false, false],
  ["before arming", "beforeAdmission", true, false],
  ["during durable receipt persistence", "afterArmed", true, true],
]) test("RF20 OP-03 expired preparation " + phase + " prevents the browser PATCH", async t => {
  const f = await nearExpiry(t);
  f[hook] = f.expire;
  const run = await f.invoke("run");
  assert.equal(run.ok, false);
  assert.equal(run.acceptanceIncomplete, true);
  assert.equal(run.error.code, "RF20_PREFLIGHT_DRIFT");
  assert.equal(f.calls.includes("login"), login);
  assert.equal(f.files.has("armed.json"), armed);
  assert.equal(f.calls.includes("edit"), false);
  assert.equal(f.calls.includes("restore"), false);
  assert.equal(f.db.metadata_version, scope.metadataVersion);
  assert.equal(f.activeSessions.size, 0);
});

test("RF20 OP-09 preflight expiry after the authorized PATCH does not block cleanup", async t => {
  const f = await nearExpiry(t);
  f.afterCommit = f.expire;
  const run = await f.invoke("run");
  assert.deepEqual(f.calls.filter(c => ["edit", "restore"].includes(c)), ["edit", "restore"]);
  assert.equal(run.cleanupComplete, true);
  assert.equal(f.description, original);
  assert.equal(f.db.metadata_version, scope.metadataVersion + 2);
  assert.equal(f.activeSessions.size, 0);
  assert.equal(JSON.parse(f.files.get("session.json")).closed, true);
});

test("RF20 OP-09 lost login response leaves session cleanup unconfirmed", async t => {
  const f = await fixture(t);
  assert.equal((await f.invoke("preflight")).ok, true);
  f.lostLogin = true;
  const run = await f.invoke("run");
  assert.equal(run.ok, false);
  assert.equal(run.cleanupComplete, false);
  assert.equal(f.activeSessions.size, 1);
  assert.equal(f.calls.filter(c => c === "login").length, 1);
  assert.equal(f.calls.includes("edit"), false);
  assert.equal(f.calls.includes("logout"), false);
  assert.equal(f.files.has("session.json"), false);
  assert.equal(f.files.has("report.json"), false);
});

test("RF20 OP-09 missing durable logout evidence prevents a clean result", async t => {
  const f = await fixture(t);
  assert.equal((await f.invoke("preflight")).ok, true);
  f.failFile = "session.json";
  const run = await f.invoke("run");
  assert.equal(run.ok, false);
  assert.equal(run.cleanupComplete, false);
  assert.equal(f.activeSessions.size, 0);
  assert.equal(f.calls.filter(c => c === "logout").length, 1);
  assert.equal(f.db.metadata_version, scope.metadataVersion + 2);
  assert.equal(f.files.has("session.json"), false);
  assert.equal(f.files.has("report.json"), false);
});

for (const [reason, change, restores, cleaned] of [
  ["lost response after commit", f => { f.afterCommit = () => { throw Error("lost"); }; }, 1, true],
  ["uncertain request at V", f => { f.beforeCommit = true; }, 0, false],
  ["second admission", f => { f.afterCommit = input => input.assertAdmission(); }, 1, true],
  ["409 on cleanup", f => { f.conflict = true; }, 1, false],
  ["lost cleanup response", f => { f.restoreLost = true; }, 1, false],
  ["logout not confirmed", f => { f.stillActive = true; }, 1, false],
  ["concurrent writer", f => { f.afterCommit = () => { f.db.metadata_version++; }; }, 0, false],
  ["foreign marker", f => { f.afterCommit = () => { f.description = "another edit"; }; }, 0, false],
  ["different editor", f => { f.afterCommit = () => { f.db.updated_by++; }; }, 0, false],
  ["session revoked", f => { f.afterCommit = () => { f.session.authenticated = false; }; }, 0, false],
  ["screenshot persistence failure", f => { f.failFile = "recarga.png"; }, 1, true],
  ["evidence incomplete", f => { f.failFile = "observacao.json"; }, 1, true],
  ["asset drift after edit", f => { f.afterCommit = () => { f.release.assets.projectsSha256 = hash("changed"); }; }, 1, true],
]) test("RF20 OP-07/08/09/10 recovery: " + reason, async t => {
  const f = await fixture(t);
  assert.equal((await f.invoke("preflight")).ok, true);
  change(f);
  const run = await f.invoke("run");
  assert.equal(run.ok, false);
  assert.equal(run.cleanupComplete, cleaned);
  assert.equal(run.acceptanceIncomplete, true);
  assert.equal(f.calls.filter(c => c === "edit").length, 1);
  assert.equal(f.calls.filter(c => c === "restore").length, restores);
  assert.equal(f.files.has("report.json"), false);
});

test("RF20 closure attests V+2 without replaying a lost restoration", async t => {
  const f = await fixture(t);
  await f.invoke("preflight");
  f.restoreLost = true;
  assert.equal((await f.invoke("run")).ok, false);
  const closure = await f.invoke("closure");
  assert.equal(closure.ok, true);
  assert.equal(closure.acceptanceExecuted, false);
  assert.equal(f.calls.filter(c => c === "restore").length, 1);
});

test("RF20 closure cannot clear a prior active session by logging out a new one", async t => {
  const f = await fixture(t);
  await f.invoke("preflight");
  f.stillActive = true;
  assert.equal((await f.invoke("run")).cleanupComplete, false);
  assert.equal(f.activeSessions.size, 1);
  assert.equal(f.files.has("session.json"), false);
  assert.equal(f.db.metadata_version, scope.metadataVersion + 2);
  f.stillActive = false;
  f.grant = grant => { delete grant.priorSessionClearance; };
  const closure = await f.invoke("closure");
  assert.equal(closure.ok, false);
  assert.equal(closure.cleanupComplete, false);
  assert.equal(closure.error.code, "RF20_PRIOR_SESSION");
  assert.equal(f.calls.filter(c => c === "login").length, 1);
  assert.equal(f.activeSessions.size, 1);
  assert.equal(f.files.has("closure.json"), false);
});

for (const [reason, change] of [
  ["another window", { windowId: uuid(8) }],
  ["another account", { editorId: scope.editorId + 1 }],
  ["another run", { priorWorkflowRunId: "99" }],
  ["active sessions", { noActiveSessions: false }],
  ["check before restoration", { checkedAt: "2027-01-01T01:14:59.999Z" }],
  ["future check", { checkedAt: "2027-01-01T01:16:00.000Z" }],
  ["missing evidence", { evidenceSha256: "" }],
]) test("RF20 closure rejects prior session clearance for " + reason, async t => {
  const f = await fixture(t);
  await f.invoke("preflight");
  f.restoreLost = true;
  assert.equal((await f.invoke("run")).ok, false);
  f.grant = grant => Object.assign(grant.priorSessionClearance, change);
  const closure = await f.invoke("closure");
  assert.equal(closure.ok, false);
  assert.equal(closure.cleanupComplete, false);
  assert.equal(f.files.has("closure.json"), false);
  assert.equal(f.calls.filter(c => c === "restore").length, 1);
});

test("RF20 closure refuses an unresolved marker", async t => {
  const f = await fixture(t);
  await f.invoke("preflight");
  f.conflict = true;
  assert.equal((await f.invoke("run")).ok, false);
  assert.equal((await f.invoke("closure")).ok, false);
  assert.equal(f.calls.filter(c => c === "restore").length, 1);
});

test("RF20 closure requires the V+1 receipt even when V+2 looks restored", async t => {
  const f = await fixture(t);
  await f.invoke("preflight");
  f.restoreLost = true;
  await f.invoke("run");
  f.files.delete("restoring.json");
  assert.equal((await f.invoke("closure")).ok, false);
  assert.equal(f.calls.filter(c => c === "restore").length, 1);
});

test("RF20 receipt storage is private and write-once", { skip: process.platform === "win32" }, async t => {
  const dir = await mkdtemp(join(tmpdir(), "rf20-vault-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const vault = privateStore(dir);
  await vault.save("armed.json", json({ reserved: true }));
  assert.equal(JSON.parse(await vault.read("armed.json")).reserved, true);
  await assert.rejects(vault.save("armed.json", json({})), { code: "EEXIST" });
  await assert.rejects(vault.save("window.json", json({})));
  await assert.rejects(vault.read("../other.json"));
});
