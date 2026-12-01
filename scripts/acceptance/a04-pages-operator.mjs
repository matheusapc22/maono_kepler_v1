import { isDeepStrictEqual } from "node:util";
import { a04FlagNames, captureA04Baseline, createA04FlagWindow } from "./a04-flag-window.mjs";
import { createExecutionBudget, MINUTE_MS } from "./execution-budget.mjs";
import { assertProduction, CF_ACCOUNT_ID, CF_PROJECT_NAME, cfRequest, fail, initialReport, PRODUCTION_APP_ORIGIN,
  retryDeployment, safeError, waitCanonical, waitDeployment, waitProductionQuiescent, writeReport } from "./production-acceptance-lib.mjs";

const path = `/client/v4/accounts/${CF_ACCOUNT_ID}/pages/projects/${CF_PROJECT_NAME}`;
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const sha = /^[a-f0-9]{40}$/;
const id = "a04-conversations-attachments";
const verify = (value, code) => { if (!value) fail(code, code); };

function readPlan(env, options, now) {
  let p;
  try { p = JSON.parse(env.MAONO_ACCEPTANCE_A04_WINDOW_JSON); } catch { fail("A04_WINDOW_REQUIRED", "Falta o plano privado da janela."); }
  verify(p && typeof p.windowId === "string" && /^[a-z0-9-]{1,64}$/.test(p.windowId) &&
    env.MAONO_PAGES_WINDOW_OWNER === "central-a04:" + p.windowId, "A04_NO_EXCLUSIVE_RESERVATION");
  verify(p.productSha === options.expectedCommit && p.pilot === 9 && p.control === 19 &&
    uuid.test(p.baselineId) && uuid.test(p.returnId) && sha.test(p.returnSha), "A04_PLAN_SCOPE");
  verify(Number.isSafeInteger(p.startsAt) && Number.isSafeInteger(p.endsAt) && p.startsAt < p.endsAt &&
    p.endsAt - p.startsAt <= 4 * 60 * MINUTE_MS, "A04_WINDOW_TIMES");
  if (options.mode === "run") {
    verify(now >= p.startsAt && now < p.endsAt, "A04_OUTSIDE_WINDOW");
    verify(typeof p.openRunId === "string" && /^[1-9]\d*$/.test(p.openRunId) &&
      p.openRunId === env.GITHUB_RUN_ID && env.GITHUB_RUN_ATTEMPT === "1", "A04_OPEN_RUN_MISMATCH");
    // Admission evidence from the human profiles is kept in the protected Environment.
    // It admits the operator; it cannot mark the functional or storage cases passed.
    const h = p.handoff;
    verify(h && h.productSha === p.productSha && h.windowId === p.windowId &&
      Number.isSafeInteger(h.observedAt) && h.observedAt >= p.startsAt && h.observedAt <= now &&
      now - h.observedAt <= 15 * MINUTE_MS && h.requesterOrganization === 9 && h.operatorOrganization === 9 &&
      h.requesterRole === "viewer" && h.operatorRole === "super_admin" && h.controlOrganization === 19 &&
      h.controlLegacyReady === true && h.requesterCanReadNotes === false && h.operatorCanManageNotes === true &&
      h.requesterCanCreate === true && h.privateEvidenceSha256?.length === 64 &&
      /^[a-f0-9]{64}$/.test(h.privateEvidenceSha256), "A04_HUMAN_PREFLIGHT_REQUIRED");
  }
  return p;
}

function scopeEntries(entries) {
  verify(entries && typeof entries === "object" && !Array.isArray(entries), "A04_ENV_UNOBSERVED");
  return Object.fromEntries(a04FlagNames.filter(key => Object.hasOwn(entries, key)).map(key => [key, entries[key]]));
}

function checkDeployment(value, deploymentId, productSha) {
  const meta = value?.deployment_trigger?.metadata;
  verify(value?.id === deploymentId && value.project_name === CF_PROJECT_NAME && value.environment === "production" &&
    value.latest_stage?.name === "deploy" && value.latest_stage.status === "success" && value.is_skipped === false &&
    meta?.commit_hash === productSha && meta.commit_dirty === false, "A04_DEPLOYMENT_IDENTITY");
  return value;
}

function pagesTransport(token, manifest, p, deps, markWrite) {
  let unrelatedBaseline;
  function unrelated(entries) {
    scopeEntries(entries);
    return Object.fromEntries(Object.entries(entries).filter(([name]) => !a04FlagNames.includes(name)));
  }
  async function read() {
    const project = await waitProductionQuiescent(token, manifest, deps);
    assertProduction(project, p.productSha, manifest, { requireBaseline: false });
    verify(project.baseUrl === PRODUCTION_APP_ORIGIN && uuid.test(project.canonical.id) && !project.canonical.isSkipped,
      "A04_PROJECT_ORIGIN");
    const canonical = checkDeployment(project.raw.canonical_deployment, project.canonical.id, p.productSha);
    const configured = project.raw.deployment_configs.production.env_vars;
    verify(unrelatedBaseline?.MAONO_RUNTIME_ENV?.value === "production" &&
      isDeepStrictEqual(unrelated(configured), unrelatedBaseline) && isDeepStrictEqual(unrelated(canonical.env_vars), unrelatedBaseline),
      "A04_UNRELATED_CONFIG_DRIFT");
    return { productSha: p.productSha, windowId: p.windowId, deploymentId: canonical.id,
      configured: scopeEntries(configured), deployed: scopeEntries(canonical.env_vars) };
  }
  async function checkCurrent(previous) {
    verify(isDeepStrictEqual(await read(), previous), "A04_PAGES_DRIFT");
  }
  return {
    read,
    async immutable(deploymentId, productSha) {
      const result = await cfRequest(token, path + "/deployments/" + deploymentId, deps);
      checkDeployment(result, deploymentId, productSha);
      if (deploymentId === p.baselineId) unrelatedBaseline = unrelated(result.env_vars);
      return result;
    },
    async write(changes, previous) {
      await checkCurrent(previous);
      const env_vars = {};
      for (const change of changes) {
        verify(a04FlagNames.includes(change.name) && !Object.hasOwn(env_vars, change.name), "A04_PATCH_SCOPE");
        verify(change.operation === "remove" || (change.operation === "set" && change.entry?.type === "plain_text" &&
          typeof change.entry.value === "string"), "A04_PATCH_TYPE");
        env_vars[change.name] = change.operation === "remove" ? null : change.entry;
      }
      markWrite();
      await cfRequest(token, path, { ...deps, method: "PATCH", body: { deployment_configs: { production: { env_vars } } } });
    },
    async publish(previous) {
      await checkCurrent(previous);
      markWrite();
      const next = await retryDeployment(token, previous.deploymentId, deps);
      verify(uuid.test(next?.id) && next.id !== previous.deploymentId, "A04_RETRY_ID");
      await waitDeployment(token, next.id, manifest, deps);
      await waitCanonical(token, next.id, p.productSha, manifest, {}, deps);
    },
  };
}

export async function runA04Pages(options, env, runtime, manifest) {
  const now = runtime.now || Date.now;
  const budget = createExecutionBudget(manifest, { now });
  const report = initialReport({ mode: options.mode, suite: id, expectedCommit: options.expectedCommit });
  try {
    verify(options.organizationId === 9 && !options.projectSlug && !options.qaUserIds, "A04_ORGANIZATION_SCOPE");
    verify(isDeepStrictEqual(manifest.pagesFlagNames, a04FlagNames), "A04_MANIFEST_SCOPE");
    verify(env.GITHUB_EVENT_NAME === "workflow_dispatch" && env.GITHUB_REF === "refs/heads/main" &&
      env.GITHUB_WORKFLOW_REF === "matheusapc22/maono_kepler_v1/.github/workflows/production-acceptance-operator.yml@refs/heads/main" &&
      env.VALIDATED_RELEASE_SHA === options.expectedCommit, "A04_PROTECTED_WORKFLOW_REQUIRED");
    const plan = readPlan(env, options, now());
    budget.enter("preflight");
    if (options.mode === "run") budget.constrainDeadline(plan.endsAt);
    if (options.mode === "closure") budget.enter("restoration");
    const pages = pagesTransport(env.MAONO_ACCEPTANCE_CLOUDFLARE_API_TOKEN, manifest, plan, { ...runtime, budget },
      () => { report.writesPerformed = true; });
    const before = await pages.immutable(plan.baselineId, plan.productSha);
    const previous = scopeEntries(before.env_vars);
    const baseline = captureA04Baseline({ configured: previous, deployed: previous, windowId: plan.windowId, productSha: plan.productSha });
    const window = createA04FlagWindow(baseline, pages);
    if (options.mode === "closure") {
      await window.restore();
      report.configurationRestored = true;
    } else {
      await pages.immutable(plan.returnId, plan.returnSha);
      const current = await pages.read();
      verify(current.deploymentId === plan.baselineId && isDeepStrictEqual(current.configured, previous) &&
        isDeepStrictEqual(current.deployed, previous), "A04_BASELINE_DRIFT");
      if (options.mode === "run") {
        budget.enter("activation");
        try {
          await window.open();
          budget.enter("suite");
          // Human QA uses the existing PC sessions; neither session enters the runner.
          process.stdout.write("A04_WINDOW_OPEN: 15 minutes for the human cases, followed by 8 minutes for cleanup.\n");
          await budget.pause(15 * MINUTE_MS, runtime.sleep);
          budget.enter("cleanup");
          await budget.pause(8 * MINUTE_MS, runtime.sleep);
        } finally {
          if (report.writesPerformed) {
            budget.enter("restoration");
            await window.restore();
            report.configurationRestored = true;
          }
        }
      }
    }
    report.ok = true;
  } catch (error) {
    report.error = safeError(error);
  }
  // This report covers Pages only. Human cases and Dropbox cleanup are signed off separately.
  report.complete = report.ok && options.mode === "preflight";
  report.acceptanceStatus = report.ok && options.mode !== "preflight" ? "HUMAN_EVIDENCE_PENDING" : "NOT_EXECUTED";
  await writeReport(options.reportPath, report);
  return report.ok ? 0 : 1;
}
