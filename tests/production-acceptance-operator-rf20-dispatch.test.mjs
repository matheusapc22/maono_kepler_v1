import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { dispatch, verifyManifest } from "../.github/scripts/rf20/dispatch.mjs";
import { requestOnce } from "../.github/scripts/rf20/transport.mjs";

const workflow = (await readFile(new URL("../.github/workflows/production-acceptance-operator.yml", import.meta.url),
  "utf8")).replaceAll("\r\n", "\n");
const job = workflow.slice(workflow.indexOf("  rf20-protected:"), workflow.indexOf("  contracts:"));
const validation = workflow.slice(workflow.indexOf("  validate:"), workflow.indexOf("  protected:"));
const generic = workflow.slice(workflow.indexOf("  protected:"));
const suite = "rf20-project-metadata-time";
const sha = "a".repeat(40);
const control = "c".repeat(40);
const windowId = "11111111-2222-3333-4444-555555555555";
const confirmation = {
  preflight: "PREPARE_PRODUCTION_ACCEPTANCE", run: "RUN_PRODUCTION_ACCEPTANCE",
  closure: "RESTORE_PRODUCTION_ACCEPTANCE_SAFE_STATE",
};
const repository = "matheusapc22/maono_kepler_v1";
const digest = value => createHash("sha256").update(value).digest("hex");
function environment(mode) {
  return {
    GITHUB_ACTIONS: "true", GITHUB_EVENT_NAME: "workflow_dispatch", GITHUB_REPOSITORY: repository,
    GITHUB_REF: "refs/heads/main", GITHUB_ACTOR: "matheusapc22", GITHUB_SHA: control,
    GITHUB_WORKFLOW_REF: repository + "/.github/workflows/production-acceptance-operator.yml@refs/heads/main",
    GITHUB_RUN_ATTEMPT: "1", GITHUB_RUN_ID: "42", RUNNER_TEMP: tmpdir(),
    SUITE: suite, MODE: mode, CONFIRMATION: confirmation[mode], ORG_ID: "12", PROJECT_SLUG: "fixture-project",
    EXPECTED_PRODUCT_SHA: sha, VALIDATED_RELEASE_SHA: sha, MAONO_PAGES_WINDOW_OWNER: "rf20-" + windowId,
    MAONO_ACCEPTANCE_RF20_PAGES_READ_TOKEN: "pages-test", MAONO_ACCEPTANCE_RF20_STORAGE_JSON: "storage-test",
    MAONO_ACCEPTANCE_RF20_D1_READ_TOKEN: mode === "preflight" ? "" : "d1-test",
    MAONO_ACCEPTANCE_RF20_QA_CREDENTIALS_JSON: mode === "preflight" ? "" : "qa-test",
  };
}
const bytes = data => Buffer.from(JSON.stringify(data));
function storage(data) {
  return () => ({
    async read(name) { assert.ok(data.has(name)); return data.get(name); },
    async save(name, value) { assert.ok(!data.has(name)); data.set(name, value); },
  });
}
const grant = () => new Map([["window.json", bytes({ controlSha: control, storageSha256: digest("storage-test"),
  expectedCommit: sha, workflowRunId: "42" })]]);

test("RF20 operates only behind validate and the protected environment on a hosted runner", () => {
  assert.match(workflow, /permissions:\n  contents: read\n\nconcurrency:\n  group: maono-production-acceptance/);
  assert.match(job, /if: github.event_name == 'workflow_dispatch' && inputs.suite == 'rf20-project-metadata-time'\n    needs: validate\n    runs-on: ubuntu-24.04/);
  assert.match(generic, /if: github.event_name == 'workflow_dispatch' && inputs.suite != 'rf20-project-metadata-time'/);
  assert.match(job, /environment: production-acceptance/);
  assert.deepEqual([...job.matchAll(/timeout-minutes: (\d+)/g)].map(m => Number(m[1])), [210, 3, 3, 2, 5, 1, 192]);
  assert.equal(job.match(/persist-credentials: false/g)?.length, 2);
  assert.match(job, /ref: \$\{\{ github.sha \}\}\n +path: control/);
  assert.match(job, /ref: \$\{\{ needs.validate.outputs.release_sha \}\}\n +path: product/);
  assert.match(job, /if: inputs.mode == 'run'[\s\S]*?working-directory: product/);
  assert.match(job, /GITHUB_WORKFLOW_SHA.*GITHUB_SHA/);
  assert.match(job, /ls-remote --exit-code origin refs\/heads\/main.*GITHUB_SHA/);
  assert.match(job, /ls-remote --exit-code origin "refs\/heads\/\$PRODUCT_BRANCH".*VALIDATED_RELEASE_SHA/);
  assert.match(validation, /merge-base --is-ancestor 29b806d267112f91960ee4600ccf234bedebaa2a "\$sha"/);
  assert.match(validation, /merge-base --is-ancestor 9f235a27379a3182ff478146c2373427de412ab4 "\$sha"/);
  assert.doesNotMatch(job, /upload-artifact|self-hosted|secrets\[|MAONO_ACCEPTANCE_(?!RF20_)/);
});

test("RF20 grants only scoped secrets to the final step, D1 and QA never to preflight", () => {
  const [before, execute] = job.split("name: Execute only the protected RF20 operator");
  assert.doesNotMatch(before + validation, /secrets\./);
  assert.doesNotMatch(workflow.replace(job, ""), /secrets\.MAONO_ACCEPTANCE_RF20_/);
  assert.match(execute, /MAONO_PAGES_WINDOW_OWNER: \$\{\{ vars.MAONO_PAGES_WINDOW_OWNER \}\}/);
  assert.deepEqual([...execute.matchAll(/secrets\.(\w+)/g)].map(m => m[1]), ["PAGES_READ_TOKEN", "STORAGE_JSON",
    "D1_READ_TOKEN", "QA_CREDENTIALS_JSON"].map(s => "MAONO_ACCEPTANCE_RF20_" + s));
  for (const name of ["D1_READ_TOKEN", "QA_CREDENTIALS_JSON"]) {
    assert.ok(execute.includes("(inputs.mode == 'run' || inputs.mode == 'closure') && secrets.MAONO_ACCEPTANCE_RF20_" + name + " || ''"));
  }
  assert.ok(execute.trimEnd().endsWith("run: node control/.github/scripts/rf20/dispatch.mjs"));
});

test("RF20 exercises the actual shell guard without provider access", { skip: process.platform === "win32" && !process.env.RF20_TEST_SHELL }, () => {
  const body = validation.match(/run: \|\n([\s\S]+?)\n\n      - name: Checkout canonical product branch/)[1];
  const base = { ...environment("run"), ACTOR: "matheusapc22", OWNER: "matheusapc22", DISPATCH_REF: "main",
    QA_USER_IDS: "", CC03_WINDOW: "", CC07_PLAN: "", SystemRoot: process.env.SystemRoot || "" };
  for (const item of [{}, { SUITE: "rf20-project-metadata-time " }, { SUITE: "RF20-PROJECT-METADATA-TIME" },
    { EXPECTED_PRODUCT_SHA: "" }, { QA_USER_IDS: "1,2,3" }, { CC03_WINDOW: "{}" }, { CC07_PLAN: "{}" },
    { GITHUB_REF: "refs/tags/main" }, { PROJECT_SLUG: "" }, { PROJECT_SLUG: "../x" }, { GITHUB_RUN_ATTEMPT: "2" },
    { GITHUB_REPOSITORY: "other/repo" }, { ACTOR: "someone" }, { RUNNER_DEBUG: "1" }, { CONFIRMATION: "continue" }]) {
    const result = spawnSync(process.env.RF20_TEST_SHELL || "bash", ["-c", body], { env: { ...base, ...item } });
    assert.ifError(result.error);
    assert.equal(result.status === 0, Object.keys(item).length === 0, JSON.stringify(item));
  }
});

test("RF20 manifest must declare a single controlled case, editor, browser and no flags", () => {
  const good = { id: suite, version: 1, mutationMode: "controlled_mutation", mutationBudgetMs: 600_000,
    requiresBrowser: true, requiresApprovedIdentities: true, cleanup: { policy: "rf20-description-cas-v1" },
    requiredProfiles: ["editor"], requiredRoles: { editor: "editor" },
    requiredPermissions: { editor: ["project.view", "project.edit"] }, managedFlags: {}, cases: ["TZ-09"] };
  verifyManifest(good);
  for (const key of Object.keys(good)) assert.throws(() => verifyManifest({ ...good, [key]: undefined }));
  for (const patch of [{ requiredProfiles: ["admin"] }, { managedFlags: { additional: true } },
    { version: 2 }, { cases: ["TZ-09", "other"] }]) assert.throws(() => verifyManifest({ ...good, ...patch }));
});

for (const mode of Object.keys(confirmation)) test("RF20 fixed operator contract and secret isolation in " + mode, async () => {
  const env = { ...environment(mode), GITHUB_TOKEN: "not-forwarded", MAONO_ACCEPTANCE_QA_CREDENTIALS_JSON: "not-forwarded" };
  const data = grant();
  const operations = [];
  await dispatch(env, async () => {
    assert.equal(Object.keys(env).some(k => k.startsWith("MAONO_ACCEPTANCE_RF20_")), false);
    return { async main(args, request, { store, fetchImpl }) {
      assert.equal(fetchImpl, requestOnce);
      operations.push("main");
      assert.deepEqual(args, ["--mode", mode, "--suite", suite, "--organization-id", "12",
        "--project-slug", "fixture-project", "--expected-commit", sha, "--report", join(tmpdir(), "rf20-summary.json")]);
      assert.equal(request.MAONO_ACCEPTANCE_CLOUDFLARE_API_TOKEN, "pages-test");
      assert.equal(request.MAONO_ACCEPTANCE_RF20_STORAGE_JSON, undefined);
      assert.equal(request.MAONO_ACCEPTANCE_RF20_QA_CREDENTIALS_JSON, mode === "preflight" ? undefined : "qa-test");
      assert.equal(request.MAONO_ACCEPTANCE_RF20_D1_READ_TOKEN, mode === "preflight" ? undefined : "d1-test");
      assert.equal(request.GITHUB_TOKEN, undefined);
      assert.equal(request.MAONO_ACCEPTANCE_QA_CREDENTIALS_JSON, undefined);
      if (mode === "preflight") {
        await store.save("preflight.json", bytes({ mode, ok: true }));
        assert.equal(JSON.parse(data.get("preflight.json")).controlSha, control);
      } else {
        data.set("preflight.json", bytes({ controlSha: "d".repeat(40) }));
        await assert.rejects(store.read("preflight.json"), /RF20_DISPATCH_REFUSED/);
        data.set("preflight.json", bytes({ controlSha: control }));
        assert.deepEqual(await store.read("preflight.json"), data.get("preflight.json"));
      }
      return 0;
    } };
  }, options => {
    assert.deepEqual(options, { mode, windowId, capabilities: "storage-test" });
    return storage(data)();
  });
  assert.deepEqual(operations, ["main"]);
});

test("RF20 denies missing grants, stale versions and invalid modes before loading the product", async () => {
  for (const patch of [{ GITHUB_ACTIONS: "false" }, { GITHUB_EVENT_NAME: "pull_request" }, { GITHUB_ACTOR: "other" },
    { GITHUB_REF: "refs/tags/main" }, { GITHUB_REPOSITORY: "other/repo" }, { GITHUB_WORKFLOW_REF: "another" },
    { GITHUB_RUN_ATTEMPT: "2" }, { GITHUB_RUN_ID: "" }, { GITHUB_RUN_ID: "43" },
    { EXPECTED_PRODUCT_SHA: control, VALIDATED_RELEASE_SHA: control },
    { RUNNER_DEBUG: "1" }, { GITHUB_SHA: "e".repeat(40) },
    { MODE: "describe" }, { SUITE: suite + " " }, { CONFIRMATION: "continue" }, { ORG_ID: "9007199254740992" },
    { PROJECT_SLUG: "other/test" }, { VALIDATED_RELEASE_SHA: "" }, { EXPECTED_PRODUCT_SHA: "b".repeat(40) },
    { MAONO_PAGES_WINDOW_OWNER: "admin" }, { MAONO_ACCEPTANCE_RF20_PAGES_READ_TOKEN: "" },
    { MAONO_ACCEPTANCE_RF20_D1_READ_TOKEN: "pages-test" }, { MAONO_ACCEPTANCE_RF20_QA_CREDENTIALS_JSON: "" },
    { MAONO_ACCEPTANCE_RF20_STORAGE_JSON: "altered" }, { MODE: "preflight", CONFIRMATION: confirmation.preflight }]) {
    let loaded = false;
    await assert.rejects(dispatch({ ...environment("run"), ...patch }, () => { loaded = true; }, storage(grant())),
      /RF20_DISPATCH_REFUSED/);
    assert.equal(loaded, false);
  }
  await assert.rejects(dispatch(environment("run"), async () => ({ main: async () => 1 }), storage(grant())),
    /RF20_DISPATCH_REFUSED/);
});

test("RF20 detects replacement of the decision between dispatch and operator", async () => {
  const data = grant();
  await assert.rejects(dispatch(environment("run"), async () => ({
    async main(args, env, { store }) {
      data.set("window.json", Buffer.concat([data.get("window.json"), Buffer.from("\n")]));
      await store.read("window.json");
      return 0;
    },
  }), storage(data)), /RF20_DISPATCH_REFUSED/);
});
