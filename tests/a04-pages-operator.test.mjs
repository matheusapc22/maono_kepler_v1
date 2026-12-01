import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { a04FlagNames } from "../scripts/acceptance/a04-flag-window.mjs";

const [cohort, talk, uploads] = a04FlagNames;
const plain = value => ({ type: "plain_text", value });
const base = "00000000-0000-4000-8000-000000000001";
const back = "00000000-0000-4000-8000-000000000002";
const commit = "a".repeat(40);
const suite = "a04-conversations-attachments";
const original = { [talk]: plain(" FaLsE "), ADMIN_AUDIT_OPERATIONS_V1: plain("fixture-admin"), MAONO_RUNTIME_ENV: plain("production") };
const operator = fileURLToPath(new URL("../scripts/acceptance/operator.mjs", import.meta.url));
const preload = new URL("./helpers/a04-pages-service.mjs", import.meta.url).href;

function rehearsal(t) {
  const dir = mkdtempSync(join(tmpdir(), "a04-pages-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = join(dir, "pages.json");
  const deployment = (id, sha) => ({ id, project_name: "maono-kepler-v1", environment: "production", is_skipped: false,
    latest_stage: { name: "deploy", status: "success" }, deployment_trigger: { metadata: { commit_hash: sha, commit_dirty: false } },
    env_vars: original });
  writeFileSync(store, JSON.stringify({ configured: original, active: base, writes: [],
    deployments: { [base]: deployment(base, commit), [back]: deployment(back, "b".repeat(40)) } }));
  const now = Date.now();
  const plan = { windowId: "fixture", baselineId: base, productSha: commit, returnId: back, returnSha: "b".repeat(40),
    pilot: 9, control: 19, startsAt: now - 60000, endsAt: now + 205 * 60000, openRunId: "111",
    handoff: { windowId: "fixture", productSha: commit, observedAt: now, requesterRole: "viewer", operatorRole: "super_admin",
      requesterOrganization: 9, operatorOrganization: 9, controlOrganization: 19, controlLegacyReady: true,
      requesterCanReadNotes: false, operatorCanManageNotes: true, requesterCanCreate: true, privateEvidenceSha256: "c".repeat(64) } };
  let sequence = 0;
  function cli(mode, crash = "", env = {}, organization = "9") {
    const report = join(dir, ++sequence + ".json");
    const run = spawnSync(process.execPath, ["--import", preload, operator, "--suite", suite, "--mode", mode,
      "--organization-id", organization, "--expected-commit", commit, "--report", report], { timeout: 12000, encoding: "utf8",
      env: { SystemRoot: process.env.SystemRoot || "", A04_FIXTURE: store, A04_CRASH: crash,
        GITHUB_EVENT_NAME: "workflow_dispatch", GITHUB_REF: "refs/heads/main", VALIDATED_RELEASE_SHA: commit,
        GITHUB_WORKFLOW_REF: "matheusapc22/maono_kepler_v1/.github/workflows/production-acceptance-operator.yml@refs/heads/main",
        GITHUB_RUN_ID: mode === "closure" ? "222" : "111", GITHUB_RUN_ATTEMPT: "1", MAONO_PAGES_WINDOW_OWNER: "central-a04:fixture",
        MAONO_ACCEPTANCE_A04_WINDOW_JSON: JSON.stringify(plan), MAONO_ACCEPTANCE_CLOUDFLARE_API_TOKEN: "fixture", ...env } });
    assert.ifError(run.error);
    const result = run.status === 86 ? null : JSON.parse(readFileSync(report, "utf8"));
    return { status: run.status, result };
  }
  return { cli, plan, state: () => JSON.parse(readFileSync(store, "utf8")), store };
}

test("A04 Pages CLI restores on normal completion and keeps human acceptance open", t => {
  const f = rehearsal(t);
  const done = f.cli("run", "", { A04_FAST_HUMAN_WINDOW: "fixture" });
  assert.equal(done.status, 0, JSON.stringify(done.result));
  assert.equal(done.result.configurationRestored, true);
  assert.equal(done.result.acceptanceExecuted, false);
  assert.equal(done.result.complete, false);
  assert.deepEqual(f.state().deployments[f.state().active].env_vars, original);
  assert.deepEqual(f.state().writes.map(w => w.method), ["PATCH", "POST", "PATCH", "POST"]);
});

for (const fault of ["partial-patch", "published-no-ack"]) {
  test("A04 Pages CLI recovers in a new process after " + fault, t => {
    const f = rehearsal(t);
    const preflight = f.cli("preflight");
    assert.equal(preflight.status, 0, JSON.stringify(preflight.result));
    assert.equal(f.state().writes.length, 0);
    assert.equal(f.cli("run", fault).status, 86);
    if (fault === "published-no-ack") {
      const open = f.state();
      assert.deepEqual(open.deployments[open.active].env_vars, { ...original, [talk]: plain("true"), [uploads]: plain("true"), [cohort]: plain("9") });
      assert.equal(f.cli("closure", "partial-patch").status, 86);
    }
    const closed = f.cli("closure");
    assert.equal(closed.status, 0, JSON.stringify(closed.result));
    assert.equal(closed.result.configurationRestored, true);
    assert.equal(closed.result.acceptanceExecuted, false);
    const after = f.state();
    assert.deepEqual(after.configured, original);
    assert.deepEqual(after.deployments[after.active].env_vars, original);
    assert.ok(after.writes.some(w => w.entries?.some(([k,v]) => k === cohort && v === null)));
    if (fault === "published-no-ack") assert.ok(after.writes.some(w => w.entries?.some(([k,v]) => k === uploads && v === null)));
    assert.equal(f.cli("closure").status, 0);
    assert.deepEqual(f.state().writes, after.writes);
    for (const raw of ["fixture-admin", "privateEvidenceSha256", base, "handoff", "Bearer"]) {
      assert.ok(!JSON.stringify(closed.result).includes(raw));
    }
  });
}

test("A04 Pages CLI refuses wrong scope, reservation, run, handoff, SHA and stale canonical before a write", t => {
  const f = rehearsal(t);
  for (const org of ["19", "10", "6"]) assert.equal(f.cli("run", "", {}, org).result.error.code, "A04_ORGANIZATION_SCOPE");
  for (const [env, code] of [
    [{ MAONO_PAGES_WINDOW_OWNER: "admin" }, "A04_NO_EXCLUSIVE_RESERVATION"],
    [{ MAONO_ACCEPTANCE_A04_WINDOW_JSON: "" }, "A04_WINDOW_REQUIRED"],
    [{ GITHUB_RUN_ID: "222" }, "A04_OPEN_RUN_MISMATCH"],
    [{ GITHUB_REF: "refs/heads/test" }, "A04_PROTECTED_WORKFLOW_REQUIRED"],
    [{ MAONO_ACCEPTANCE_A04_WINDOW_JSON: JSON.stringify({ ...f.plan, handoff: {} }) }, "A04_HUMAN_PREFLIGHT_REQUIRED"],
    [{ MAONO_ACCEPTANCE_A04_WINDOW_JSON: JSON.stringify({ ...f.plan, returnSha: commit }) }, "A04_DEPLOYMENT_IDENTITY"],
  ]) assert.equal(f.cli("run", "", env).result.error.code, code);
  const drift = f.state();
  drift.configured[cohort] = plain("19");
  writeFileSync(f.store, JSON.stringify(drift));
  assert.equal(f.cli("run").result.error.code, "A04_BASELINE_DRIFT");
  assert.equal(f.cli("closure").status, 1);
  assert.deepEqual(f.state().writes, []);
  drift.configured = { ...original, ADMIN_AUDIT_OPERATIONS_V1: plain("different") };
  writeFileSync(f.store, JSON.stringify(drift));
  assert.equal(f.cli("closure").result.error.code, "A04_UNRELATED_CONFIG_DRIFT");
  assert.deepEqual(f.state().writes, []);
});
