import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { join } from "node:path";
import { fail } from "./production-acceptance-lib.mjs";

export const ORIGIN = "https://maps.maonotecnologia.com.br";
export const hash = value => createHash("sha256").update(value).digest("hex");
export const json = value => Buffer.from(JSON.stringify(value, null, 2) + "\n");
export function check(ok, code) {
  if (!ok) fail("RF20_" + code, "A condição obrigatória da TZ-09 não foi confirmada.");
}

const confirmation = Object.freeze({
  preflight: "PREPARE_PRODUCTION_ACCEPTANCE",
  run: "RUN_PRODUCTION_ACCEPTANCE",
  closure: "RESTORE_PRODUCTION_ACCEPTANCE_SAFE_STATE",
});
const id = v => Number.isSafeInteger(v) && v > 0;
const slug = v => typeof v === "string" && v.length <= 255 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(v);
const digest = v => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
const uuid = v => typeof v === "string" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);

// POSIX adapter for a trusted private mount. The production dispatcher injects
// its own durable store. Never accept storage paths from workflow inputs.
const files = new Set(["window.json", "preflight.json", "armed.json", "recarga.png",
  "restoring.json", "restored.json", "session.json", "report.json", "observacao.json", "closure.json"]);
export function privateStore(root = "/run/maono-acceptance/rf20") {
  async function access(name, flags, operation) {
    check(files.has(name), "FILE");
    const dir = await lstat(root);
    check(dir.isDirectory() && (dir.mode & 0o077) === 0 && dir.uid === process.getuid(), "VOLUME");
    const file = await open(join(root, name), flags | constants.O_NOFOLLOW, 0o600);
    try {
      const stat = await file.stat();
      check(stat.isFile() && stat.uid === dir.uid && stat.nlink === 1 && (stat.mode & 0o077) === 0 &&
        stat.size <= (name === "recarga.png" ? 8_000_000 : 2_000_000), "PRIVATE_FILE");
      return await operation(file);
    } finally { await file.close(); }
  }
  return {
    read: name => access(name, constants.O_RDONLY | constants.O_NONBLOCK, file => file.readFile()),
    async save(name, bytes) {
      check(name !== "window.json" && Buffer.isBuffer(bytes) && bytes.length > 0 && bytes.length <=
        (name === "recarga.png" ? 8_000_000 : 2_000_000), "ARTIFACT");
      await access(name, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, async file => {
        await file.writeFile(bytes);
        await file.sync();
      });
      const dir = await open(root, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
      try { await dir.sync(); } finally { await dir.close(); }
    },
  };
}

// The protected control plane owns this read-only grant, the exclusive lease,
// synthetic inventory and recovery vault. Re-read it before every admission.
export function authorize(grant, options, env, manifest, now) {
  const { mode, expectedCommit, organizationId, projectSlug } = options;
  check(env.GITHUB_ACTIONS === "true" && env.GITHUB_EVENT_NAME === "workflow_dispatch" &&
    env.GITHUB_REPOSITORY === "matheusapc22/maono_kepler_v1" && env.GITHUB_REF === "refs/heads/main" &&
    env.GITHUB_WORKFLOW_REF === env.GITHUB_REPOSITORY + "/.github/workflows/production-acceptance-operator.yml@refs/heads/main" &&
    env.GITHUB_ACTOR === "matheusapc22" && env.GITHUB_RUN_ATTEMPT === "1" &&
    /^[1-9]\d*$/.test(env.GITHUB_RUN_ID) && !options.qaUserIds, "DISPATCH");
  check(grant?.mode === mode && Object.hasOwn(confirmation, mode) && grant.confirmation === confirmation[mode] &&
    grant.suite === manifest.id && grant.version === manifest.version && grant.expectedCommit === expectedCommit &&
    grant.workflowRunId === env.GITHUB_RUN_ID && grant.approvedBy === env.GITHUB_ACTOR &&
    grant.environment === "production-acceptance" && grant.exclusive === true &&
    grant.identityAndAccessFrozen === true &&
    grant.noPendingRecovery === (mode !== "closure") && grant.synthetic === true &&
    uuid(grant.windowId) && uuid(grant.deploymentId) && grant.reservation === env.MAONO_PAGES_WINDOW_OWNER &&
    grant.reservation === "rf20-" + grant.windowId, "DECISION");
  const start = Date.parse(grant.startsAt), end = Date.parse(grant.expiresAt);
  check(start <= now && now < end && end - start <= 4 * 60 * 60_000 &&
    new Date(start).toISOString() === grant.startsAt && new Date(end).toISOString() === grant.expiresAt, "EXPIRED");
  const s = grant.scope;
  check(id(s?.organizationId) && s.organizationId === organizationId && slug(s.organizationSlug) &&
    slug(s.slug) && s.slug === projectSlug && id(s.editorId) && id(s.projectId) &&
    id(s.metadataVersion) && Number.isSafeInteger(s.metadataVersion + 2) &&
    digest(s.nameSha256) && digest(s.descriptionSha256) && uuid(s.recoveryRef), "SCOPE");
  // Membership and role_permissions alone do not authorize project.edit.
  // The trusted inventory must attest an effective grant for this editor and
  // target through the end of the lease. This suite cannot grant permissions.
  const edit = grant.projectEdit;
  check(edit?.effective === true && edit.userId === s.editorId && edit.organizationId === organizationId &&
    edit.projectId === s.projectId && ["project", "organization"].includes(edit.source) &&
    (edit.expiresAt === null || (Date.parse(edit.expiresAt) > end &&
      new Date(edit.expiresAt).toISOString() === edit.expiresAt)), "PROJECT_EDIT");
  check(mode === "preflight" || digest(grant.preflightSha256), "PREFLIGHT_REQUIRED");
  if (mode === "closure") {
    // A successful logout in this new job says nothing about the interrupted
    // session. Require a separate, dated clearance from the protected inventory.
    const prior = grant.priorSessionClearance;
    const checked = Date.parse(prior?.checkedAt);
    check(prior?.windowId === grant.windowId && prior.editorId === s.editorId &&
      typeof prior.priorWorkflowRunId === "string" && /^[1-9]\d*$/.test(prior.priorWorkflowRunId) &&
      prior.priorWorkflowRunId !== grant.workflowRunId && prior.noActiveSessions === true &&
      start <= checked && checked <= now && new Date(checked).toISOString() === prior.checkedAt &&
      digest(prior.evidenceSha256), "PRIOR_SESSION");
  }
  return Object.freeze({
    organizationId, organizationSlug: s.organizationSlug, slug: s.slug, editorId: s.editorId,
    projectId: s.projectId, metadataVersion: s.metadataVersion, nameSha256: s.nameSha256,
    descriptionSha256: s.descriptionSha256, recoveryRef: s.recoveryRef,
    editSource: edit.source, editExpiresAt: edit.expiresAt,
  });
}

export function verifyPreparation(bytes, grant, scope, release, now) {
  check(hash(bytes) === grant.preflightSha256, "PREFLIGHT_HASH");
  const p = JSON.parse(bytes);
  check(p.reportVersion === 1 && p.mode === "preflight" && p.suite === grant.suite &&
    p.suiteVersion === grant.version && p.expectedCommit === grant.expectedCommit &&
    p.organizationId === scope.organizationId && p.scopeHash === hash(json(scope)) &&
    p.runId === grant.windowId && /^[1-9]\d*$/.test(p.workflowRunId) && p.workflowRunId !== grant.workflowRunId &&
    (grant.mode !== "closure" || p.workflowRunId !== grant.priorSessionClearance.priorWorkflowRunId) &&
    JSON.stringify(p.preflight) === JSON.stringify(release.project) &&
    p.ok === true && p.complete === true && p.cleanupComplete === true && p.configurationRestored === true &&
    p.acceptanceExecuted === false && p.writesPerformed === false && p.acceptanceIncomplete === false &&
    !p.error && Date.parse(p.generatedAt) <= Date.parse(p.finishedAt) && Date.parse(p.finishedAt) <= now &&
    (grant.mode === "closure" || now - Date.parse(p.finishedAt) <= 4 * 60 * 60_000) &&
    new Date(p.generatedAt).toISOString() === p.generatedAt && new Date(p.finishedAt).toISOString() === p.finishedAt &&
    JSON.stringify(p.assets) === JSON.stringify(release.assets), "PREFLIGHT_DRIFT");
}
