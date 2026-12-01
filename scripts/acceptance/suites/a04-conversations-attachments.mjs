import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolve } from "node:path";

export const manifest = Object.freeze({
  id: "a04-conversations-attachments",
  version: 1,
  description: "A-04 authenticated rehearsal with disposable SQLite and simulated Dropbox",
  executionStage: "disposable-only",
  mutationMode: "controlled_mutation",
  requiresApprovedIdentities: true,
  manualAdministration: true,
  requiredOrganization: { id: 9, slug: "maono-preview-qa" },
  requiredProfiles: ["requester", "operator"],
  requiredRoles: { requester: "viewer", operator: "super_admin" },
  requiredPermissions: { requester: ["ticket.create", "ticket.view"], operator: ["ticket.view", "ticket.comment", "ticket.note.view", "ticket.note.create"] },
  managedFlags: {},
  prerequisites: ["Human Super Admin session on the PC for the future real window; never supply it to CI", "Reviewed cohort and restoration support in the protected operator before any real run"],
  cleanup: { policy: "Cancel unfinished uploads, discard active drafts, delete completed synthetic files, close synthetic tickets, preserve audit records" },
  cases: ["A04-CREATE", "A04-RELOGIN", "A04-REPLY", "A04-INTERNAL", "A04-RESUME", "A04-LIMITS", "A04-LEGACY", "A04-CLEANUP"],
});

// Fixed input and transport. The rehearsal never reads deployment configuration or QA credentials.
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  if (process.argv.length !== 2) throw new Error("This rehearsal accepts no arguments.");
  const tests = ["a04-protected-acceptance.test.mjs", "ticket-conversation-rollout.test.mjs", "a04-flag-window.test.mjs"];
  const result = spawnSync(process.execPath, ["--test", "--test-reporter=tap", ...tests.map(name =>
    fileURLToPath(new URL("../../../tests/" + name, import.meta.url)))], { stdio: "inherit" });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}
