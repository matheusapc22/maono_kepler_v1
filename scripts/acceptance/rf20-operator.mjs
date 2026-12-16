import { createExecutionBudget } from "./execution-budget.mjs";
import {
  appRequest, assertProduction, buildProfiles, initialReport, parseCredentials, safeError, suiteContext, writeReport,
} from "./production-acceptance-lib.mjs";
import { authorize, check, hash, json, ORIGIN, privateStore, verifyPreparation } from "./rf20-window.mjs";
import { exercise, projectAccess } from "./rf20-project.mjs";
import { verifyRelease, verifyControl } from "./rf20-release.mjs";
import { readProjectRow } from "./rf20-evidence.mjs";
import { editInBrowser } from "./rf20-browser.mjs";

function projectProof(project, options, manifest) {
  assertProduction(project, options.expectedCommit, manifest);
  const { name, productionBranch, databaseId, canonical: d } = project;
  check(project.customOrigin === ORIGIN && d.isSkipped === false, "DEPLOYMENT");
  return {
    name, productionBranch, databaseId, baseUrl: ORIGIN, pendingProductionDeployments: [],
    canonical: { id: d.id, commit: d.commit, environment: d.environment, stage: d.stage,
      status: d.status, commitDirty: d.commitDirty, isSkipped: d.isSkipped },
  };
}

// Never expose provider responses, QA identifiers, content or exception text in
// the workflow's public report. The full report stays in the private store.
function publicReport(report) {
  const { reportVersion, suite, suiteVersion, mode, expectedCommit, generatedAt, finishedAt, ok,
    complete, cleanupComplete, configurationRestored, operationalTestsPassed, acceptanceExecuted,
    acceptanceIncomplete, writesPerformed, cases, error } = report;
  return { reportVersion, suite, suiteVersion, mode, expectedCommit, generatedAt, finishedAt, ok,
    complete, cleanupComplete, configurationRestored, operationalTestsPassed, acceptanceExecuted,
    acceptanceIncomplete, writesPerformed, cases, ...(error && { error }) };
}

async function authenticate(env, scope, manifest, deps, session) {
  const raw = env.MAONO_ACCEPTANCE_RF20_QA_CREDENTIALS_JSON;
  const credentials = parseCredentials(raw, manifest.requiredProfiles);
  check(Object.keys(JSON.parse(raw)).length === 1, "PROFILE_COUNT");
  const profiles = await buildProfiles(ORIGIN, credentials, manifest, scope.organizationId, {
    ...deps,
    async fetchImpl(url, init) {
      // A dedicated account must already belong to the reserved organization.
      // Suppress the generic login helper's optional organization switch.
      check(init.method === "GET" || (url.pathname === "/api/auth/login" && init.method === "POST"), "LOGIN_SCOPE");
      const response = await deps.fetchImpl(url, init);
      if (init.method === "POST" && response.status === 200) {
        const match = response.headers.get("set-cookie")?.match(/(?:^|,\s*)(maono_session=[a-zA-Z0-9._~+=/-]+)(?:;|$)/);
        session.cookie = match?.[1];
        check(session.cookie, "LOGIN_COOKIE");
        const login = await response.clone().json();
        check(login?.ok === true && login.authenticated === true &&
          login.user?.id === scope.editorId && login.user.role === "editor", "LOGIN_IDENTITY");
      }
      return response;
    },
  });
  const { user, organization } = profiles.editor;
  check(profiles.editor.cookie === session.cookie && user.id === scope.editorId && organization.id === scope.organizationId &&
    organization.slug === scope.organizationSlug, "LOGIN_SCOPE");
  return profiles;
}

async function logout(cookie, deps) {
  const result = await appRequest(ORIGIN, "/api/auth/logout", { ...deps, cookie, method: "POST" });
  check(result.status === 200 && result.body?.ok === true && result.body.authenticated === false, "LOGOUT");
  const after = await appRequest(ORIGIN, "/api/session", { ...deps, cookie });
  check(after.status === 200 && after.body?.authenticated === false && after.body.user === null, "SESSION_OPEN");
}

// Closure never sends an application PATCH. Only V+2 with the approved
// baseline, author and immutable creation instant can certify restoration.
async function reconcile(context, scope, store, readRow, report, prior) {
  const receipt = JSON.parse(await store.read("armed.json"));
  const restoring = JSON.parse(await store.read("restoring.json"));
  check(receipt.runId === context.runId && receipt.scopeHash === report.scopeHash &&
    receipt.workflowRunId === prior.priorWorkflowRunId &&
    receipt.recoveryRef === scope.recoveryRef && receipt.before?.metadata_version === scope.metadataVersion &&
    receipt.before.id === scope.projectId && receipt.before.organization_id === scope.organizationId, "RECEIPT");
  const changed = restoring.observed;
  check(restoring.runId === receipt.runId && restoring.scopeHash === receipt.scopeHash &&
    restoring.workflowRunId === receipt.workflowRunId &&
    Date.parse(restoring.restoringAt) <= Date.parse(prior.checkedAt) &&
    /^[a-f0-9]{64}$/.test(receipt.markerHash) && restoring.markerHash === receipt.markerHash &&
    Date.parse(restoring.restoringAt) >= Date.parse(receipt.startedAt) &&
    changed?.id === scope.projectId && changed.organization_id === scope.organizationId &&
    changed.metadata_version === scope.metadataVersion + 1 && changed.updated_by === scope.editorId &&
    changed.created_at === receipt.before.created_at && changed.updated_at >= receipt.before.updated_at, "RESTORE_RECEIPT");
  const { row } = await projectAccess(context, scope, readRow).state(scope.metadataVersion + 2, scope.descriptionSha256);
  check(row.created_at === receipt.before.created_at && row.updated_at >= changed.updated_at, "CLOSURE");
  report.priorSessionClearance = prior;
  report.reconciled = row;
}

function errorCode(error) {
  const code = safeError(error).code;
  return /^[A-Z][A-Z0-9_]{2,64}$/.test(code) ? code : "RF20_FAILURE";
}

// The registry's runProtected hook owns all three modes. No changes to flags,
// generic CC03/CC07 controls, or public workflow inputs are necessary.
export async function runProtected(options, env, runtime, manifest) {
  const { mode, expectedCommit, organizationId } = options;
  const now = runtime.now || Date.now;
  const time = () => new Date(now()).toISOString();
  const budget = createExecutionBudget(manifest, { now });
  const deps = { budget, fetchImpl: runtime.fetchImpl || fetch };
  const store = runtime.store || privateStore();
  const session = {};
  const report = initialReport({
    mode, suite: manifest.id, suiteVersion: manifest.version, organizationId, expectedCommit,
    generatedAt: time(),
  });
  let context, grant, scope, release, observation, releaseArgs, approval;
  if (mode !== "preflight") report.cleanupComplete = false;
  const failReport = code => {
    report.error ??= { code, message: "TZ-09 incompleta. Conferir o canal protegido antes de prosseguir." };
    report.ok = report.complete = false;
    report.acceptanceIncomplete = true;
  };

  async function validateGrant() {
    const raw = await store.read("window.json");
    check(hash(raw) === approval, "LEASE_CHANGED");
    authorize(JSON.parse(raw), options, env, manifest, now());
    budget.assertActive();
  }
  async function recheck() {
    await validateGrant();
    await (runtime.verifyControl || verifyControl)(releaseArgs);
    await validateGrant();
  }
  async function attest() {
    await validateGrant();
    const verified = await (runtime.verifyRelease || verifyRelease)(releaseArgs);
    const proof = projectProof(verified.project, options, manifest);
    check(proof.canonical.id === grant.deploymentId &&
      (!release || JSON.stringify(release.assets) === JSON.stringify(verified.assets)), "RELEASE_DRIFT");
    await validateGrant();
    return { project: proof, assets: verified.assets };
  }
  try {
    budget.enter("preflight");
    const raw = await store.read("window.json");
    approval = hash(raw);
    grant = JSON.parse(raw);
    scope = authorize(grant, options, env, manifest, now());
    Object.assign(report, { workflowRunId: grant.workflowRunId, scopeHash: hash(json(scope)), runId: grant.windowId });
    releaseArgs = { ...deps, token: env.MAONO_ACCEPTANCE_CLOUDFLARE_API_TOKEN, manifest,
      expectedCommit, deploymentId: grant.deploymentId };
    check(releaseArgs.token, "PAGES_ACCESS");
    release = await attest();
    report.preflight = release.project;
    report.assets = release.assets;
    if (mode === "preflight") {
      report.cleanupComplete = report.configurationRestored = true;
    } else {
      const preparation = await store.read("preflight.json");
      const checkPreparation = () => verifyPreparation(preparation, grant, scope, release, now());
      checkPreparation();
      const token = env.MAONO_ACCEPTANCE_RF20_D1_READ_TOKEN;
      check(typeof token === "string" && token.trim() && token !== releaseArgs.token, "READER");
      if (mode === "run") {
        budget.constrainDeadline(Date.parse(grant.expiresAt));
        budget.enter("suite");
      }
      const profiles = await authenticate(env, scope, manifest, deps, session);
      report.qa = { editor: { userId: profiles.editor.user.id, role: "editor" } };
      context = suiteContext({ baseUrl: ORIGIN, organizationId, projectSlug: scope.slug,
        profiles, runId: grant.windowId, expectedCommit, mutationMode: mode === "closure" ? "read_only" : manifest.mutationMode, deps });
      const readRow = () => (runtime.readProjectRow || readProjectRow)({ ...deps, scope, token });
      if (mode === "closure") {
        await reconcile(context, scope, store, readRow, report, grant.priorSessionClearance);
      } else {
        report.acceptanceExecuted = true;
        observation = await exercise({
          context, scope, store, release, recheck, validateGrant, checkPreparation, readRow, now, report,
          browser: runtime.editInBrowser || editInBrowser, signal: AbortSignal.timeout(budget.remainingMs()),
        });
        report.operationalTestsPassed = true;
      }
    }
  } catch (error) {
    failReport(errorCode(error));
  } finally {
    if (session.cookie) {
      try {
        budget.enter("cleanup");
        const errors = context ? await context.cleanup() : [];
        await logout(session.cookie, deps);
        report.sessionClosed = true;
        if (mode === "run") {
          await store.save("session.json", json({
            runId: grant.windowId, workflowRunId: grant.workflowRunId,
            scopeHash: report.scopeHash, closedAt: time(), closed: true,
          }));
        }
        check(errors.length === 0, "CLEANUP");
        report.cleanupComplete = mode === "run" || Boolean(report.reconciled);
      } catch (error) {
        report.cleanupComplete = false;
        failReport(errorCode(error));
      } finally { delete session.cookie; }
    }
    if (release && mode !== "preflight") {
      try {
        budget.enter("restoration");
        report.final = (await attest()).project;
        report.configurationRestored = true;
      } catch (error) {
        report.configurationRestored = false;
        failReport(errorCode(error));
      }
    }
    report.finishedAt = time();
    try {
      budget.enter("report");
      if (!report.error && report.cleanupComplete && report.configurationRestored) {
        report.ok = report.complete = true;
        report.acceptanceIncomplete = false;
        if (mode === "run") {
          check(observation && report.writesPerformed, "OBSERVATION");
          report.cases = [{ id: "TZ-09", status: "PASS" }];
          const proof = {
            origem: ORIGIN, pr: 336, sha: expectedCommit, implantacao: grant.deploymentId,
            runId: report.runId, fuso: "UTC", organizacaoId: organizationId, projetoId: scope.projectId,
            perfil: "editor", preflightSha256: grant.preflightSha256, reportSha256: hash(json(report)), ...observation,
          };
          await store.save("observacao.json", json(proof));
        }
        await store.save(mode === "run" ? "report.json" : mode + ".json", json(report));
      }
    } catch (error) { failReport(errorCode(error)); }
    if (!report.ok && report.acceptanceExecuted) report.cases = [{ id: "TZ-09", status: "FAIL" }];
  }
  const summary = publicReport(report);
  try {
    await writeReport(options.reportPath, summary, { budget });
  } catch {
    process.stderr.write("RF20_REPORT_FAILED\n");
    return 1;
  }
  process.stdout.write(JSON.stringify(summary) + "\n");
  return report.ok ? 0 : 1;
}
