import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";

const suite = "a04-conversations-attachments";
test("the shared workflow serializes publishers and preserves the owner's reservation for closure", () => {
  const workflow = readFileSync(new URL("../.github/workflows/production-acceptance-operator.yml", import.meta.url), "utf8");
  const group = workflow.match(/^concurrency:\s*\n +group: (.+)\r?\n +cancel-in-progress: false/m)?.[1]?.trim();
  // The two Admin revisions only split PR CI or the explicitly disposable B1 suites.
  assert.ok([
    "maono-production-acceptance",
    "maono-production-acceptance${{ github.event_name == 'pull_request' && format('-pr-{0}', github.event.pull_request.number) || '' }}",
    "maono-production-acceptance${{ (inputs.suite == 'organization-b1-cloudflare-test' || inputs.suite == 'organization-b1-evidence-test') && '-b1-sandbox' || '' }}",
  ].includes(group));
  const guard = workflow.match(/node - <<'PAGES_RESERVATION'\r?\n([\s\S]+?)\r?\n +PAGES_RESERVATION/);
  assert.ok(guard);
  for (const [owner, target, mode, allowed] of [
    ["central-a04:fixture", "organization-management-readiness", "run", false],
    ["central-a04:fixture", "organization-management-readiness", "closure", false],
    ["central-a04:fixture", suite, "closure", true], ["admin", suite, "run", false],
    ["admin", "organization-management-readiness", "closure", true],
    ["", "cc07-notifications", "run", true], ["invalid", suite, "run", false],
  ]) {
    const result = spawnSync(process.execPath, ["-e", guard[1]], { env: { SystemRoot: process.env.SystemRoot || "",
      MODE: mode, SUITE: target, MAONO_PAGES_WINDOW_OWNER: owner } });
    assert.ifError(result.error);
    assert.equal(result.status === 0, allowed);
  }
});
