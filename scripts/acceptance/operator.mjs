import {readApprovedB2Scope} from './organization-b2-scope.mjs';
import { parseManualBundle, createManualAdministration, manualFunctionalCases, validateBeforeEvidence } from "./manual-evidence.mjs";
import { createExecutionBudget } from "./execution-budget.mjs";
import { validateCc03Window } from './cc03-window.mjs';
import {runCc07Operator} from './cc07-operator.mjs';
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  activeFlags,
  assertProduction,
  buildProfiles,
  fail,
  initialReport,
  ORGANIZATION_READINESS_SUITE, B2_PREFLIGHT_SUITE,
  parseArgs,
  parseCredentials,
  readProduction,
  safeError,
  safeFlags,
  suiteContext,
  transitionFlags,
  writeReport,
} from "./production-acceptance-lib.mjs";
import { getSuite, publicManifest } from "./registry.mjs";

function publicProject(project) {
  return {
    name: project.name,
    productionBranch: project.productionBranch,
    baseUrl: project.baseUrl,
    databaseId: project.databaseId,
    configuredFlags: project.configuredFlags,
    canonical: project.canonical,
    pendingProductionDeployments: (project.pendingProductionDeployments || []).map((deployment) => ({
      id: deployment.id,
      stage: deployment.stage,
      status: deployment.status,
      commit: deployment.commit,
    })),
  };
}

async function main(argv = process.argv.slice(2), env = process.env, runtime = {}) {
  let options;
  try {
    options = parseArgs(argv);
    if (options.mode === "describe") {
      process.stdout.write(`${JSON.stringify(publicManifest(options.suite), null, 2)}\n`);
      return 0;
    }
  } catch (error) {
    process.stderr.write(`${JSON.stringify({ ok: false, error: safeError(error) }, null, 2)}\n`);
    return 1;
  }

  if(options.suite==='cc07-notifications')return runCc07Operator(options,env,runtime);
  const suite = getSuite(options.suite);
  const manifest = suite.manifest;
  const budget = createExecutionBudget(manifest, { now: runtime.now || Date.now });
  const deps = { ...runtime, budget };
  const report = initialReport({
    mode: options.mode,
    suite: manifest.id,
    suiteVersion: manifest.version,
    organizationId: manifest.id === B2_PREFLIGHT_SUITE ? null : options.organizationId,
    projectSlug: options.projectSlug,
    expectedCommit: options.expectedCommit,
  });
  let context = null;
  let initialProject = null;
  let operationError = null;
  let cleanupErrors = [];

  try {
    if (manifest.preflightOnly && options.mode !== "preflight") {
      fail("SUITE_PREFLIGHT_ONLY", "Esta suíte apenas observa readiness; run e closure exigem outro contrato registrado.");
    }
    if (manifest.id === B2_PREFLIGHT_SUITE) {
      const organizations = (runtime.readScope ?? readApprovedB2Scope)(env.MAONO_ACCEPTANCE_B2_SCOPE);
      if (options.organizationId !== organizations[0][0]) fail("B2_TARGET", "Alvo fora do escopo protegido.");
    }
    budget.enter("preflight");
    if (options.mode === "run" && manifest.requiresApprovedIdentities && !options.qaUserIds) {
      fail("QA_IDENTITIES_REQUIRED", "Defina os IDs QA dedicados aprovados antes de executar a janela.");
    }
    if (options.qaUserIds) report.approvedQaUserIds = options.qaUserIds;
    const token = String((manifest.id === B2_PREFLIGHT_SUITE
      ? env.MAONO_ACCEPTANCE_CLOUDFLARE_PAGES_READ_TOKEN : env.MAONO_ACCEPTANCE_CLOUDFLARE_API_TOKEN) || "");
    initialProject = await readProduction(token, manifest, deps);
    report.preflight = publicProject(initialProject);

    if (options.mode === "preflight") {
      assertProduction(initialProject, options.expectedCommit, manifest, { requireBaseline: true });
      if (suite.verifyPreflight) {
        const evidence = suite.verifyPreflight(initialProject, options);
        if (evidence !== undefined) report.suitePreflight = evidence;
      }
      if (manifest.requiresGlobalWindow) report.pendingGates = ['EXPLICIT_GLOBAL_WINDOW_APPROVAL', 'FRESH_ALL_ORGANIZATIONS_SQL_EVIDENCE',
        'WRITERS_PAUSED', 'QA_IDENTITIES_AUTHENTICATED', 'ENVIRONMENT_RUN_APPROVAL'];
      report.ok = true;
      report.complete = true;
      report.acceptanceExecuted = false;
      report.writesPerformed = false;
      report.configurationRestored = true;
      report.cleanupComplete = true;
      // Identify a fresh, read-only Organization preflight without granting any
      // functional capability. Older/local reports with no valid runner context
      // remain unbound; never infer a workflow identity from caller arguments.
      if (manifest.id === ORGANIZATION_READINESS_SUITE || manifest.id === B2_PREFLIGHT_SUITE) {
        const runId = env.GITHUB_RUN_ID;
        const attempt = env.GITHUB_RUN_ATTEMPT;
        if (typeof runId === "string" && /^[1-9][0-9]{0,19}$/.exec(runId)?.[0] === runId &&
            typeof attempt === "string" && /^[1-9][0-9]{0,5}$/.exec(attempt)?.[0] === attempt) {
          report.workflowRunId = runId;
          report.workflowRunAttempt = Number(attempt);
        } else if (manifest.id === B2_PREFLIGHT_SUITE) {
          report.ok = false;
          report.complete = false;
          fail("B2_RUN_IDENTITY", "Execução e tentativa do preflight B2 ausentes ou inválidas.");
        }
      }
      return 0;
    }

    if (options.mode === "closure") {
      assertProduction(initialProject, options.expectedCommit, manifest, { requireBaseline: false });
      if (initialProject.name !== "maono-kepler-v1" ||
          initialProject.productionBranch !== "mano_kepler_v1" ||
          initialProject.databaseId !== "5bc4dc32-f3bd-4c92-bbd1-cbda63e467db" ||
          !initialProject.canonical.id ||
          initialProject.canonical.environment !== "production" ||
          initialProject.canonical.stage !== "deploy" ||
          initialProject.canonical.status !== "success" ||
          !initialProject.canonical.commit) {
        throw new Error("Estado canônico insuficiente para closure segura.");
      }
      budget.enter("restoration");
      report.configurationRestored = false;
      const desired = safeFlags(manifest);
      const restored = await transitionFlags({
        token,
        sourceDeploymentId: initialProject.canonical.id,
        commit: initialProject.canonical.commit,
        manifest,
        deps,
        values: desired,
        expectedOrigin: initialProject.baseUrl,
        onRuntimeObservation: value => { report.restorationRuntime = value; },
        onMutationStart: () => { report.writesPerformed = true; },
      });
      report.restoredDeployment = restored.deployment;
      report.restorationChanged = restored.changed;
      report.final = publicProject(restored.project);
      report.configurationRestored = true;
      // A separate process has no resource inventory from an interrupted run.
      // Restoring flags cannot prove that synthetic resources were cleaned up.
      report.cleanupComplete = manifest.mutationMode === "read_only";
      report.ok = report.cleanupComplete;
      report.complete = report.cleanupComplete;
      if (!report.cleanupComplete) report.error = { code: "RESOURCE_CLEANUP_UNVERIFIED", message: "Flags restauradas; conferir recursos sintéticos do run interrompido antes de outra janela." };
      return report.complete ? 0 : 1;
    }

    assertProduction(initialProject, options.expectedCommit, manifest, { requireBaseline: true });
    if (suite.verifyPreflight) suite.verifyPreflight(initialProject, options);
    const verifyWindow = () => validateCc03Window(env.MAONO_ACCEPTANCE_CC03_WINDOW_JSON, {
      expectedCommit: options.expectedCommit, organizationId: options.organizationId, qaUserIds: options.qaUserIds,
      now: (runtime.now || Date.now)(), actor: env.GITHUB_ACTOR, workflowAttempt: env.GITHUB_RUN_ATTEMPT,
    });
    if (manifest.requiresGlobalWindow) {
      report.globalWindow = verifyWindow(); // Before any QA login or mutation.
      budget.constrainDeadline(report.globalWindow.deadline);
    }
    const manualInventory = manifest.manualAdministration === true ? parseManualBundle(env.MAONO_ACCEPTANCE_QA_CREDENTIALS_JSON, {
      suite: manifest.id, expectedCommit: options.expectedCommit, organizationId: options.organizationId, baseUrl: initialProject.baseUrl,
      workflowRunId: env.GITHUB_RUN_ID, workflowRunAttempt: env.GITHUB_RUN_ATTEMPT === '1' ? 1 : null,
      now: (runtime.now || Date.now)(),
    }) : null;
    if (manualInventory) { report.workflowRunId = manualInventory.workflowRunId; report.workflowRunAttempt = 1; }
    const credentialProfiles = parseCredentials(
      env.MAONO_ACCEPTANCE_QA_CREDENTIALS_JSON,
      manifest.requiredProfiles,
    );
    const profiles = await buildProfiles(
      initialProject.baseUrl,
      credentialProfiles,
      manifest,
      options.organizationId,
      deps,
    );
    if (manifest.requiresApprovedIdentities) {
      for (const [name, userId] of Object.entries(options.qaUserIds)) {
        if (Number(profiles[name]?.user?.id) !== userId) fail("QA_IDENTITY_MISMATCH", "A identidade autenticada diverge do ID aprovado para o perfil QA.");
      }
    }
    report.qa = Object.fromEntries(Object.entries(profiles).map(([name, profile]) => [
      name,
      {
        userId: profile.user.id,
        role: profile.user.role,
        permissionsChecked: manifest.requiredPermissions?.[name] || [],
      },
    ]));

    const manualAdministration = manualInventory ? createManualAdministration(manualInventory, profiles.creator.user.id) : null;
    let journalSequence = 0;
    const contextDeps = { ...deps, onResourceJournal: async value => {
      report.resourceJournal = value;
      await writeReport(`${options.reportPath}.resources-${String(++journalSequence).padStart(3, "0")}.json`, {
        event: "ACCEPTANCE_SYNTHETIC_RESOURCE_JOURNAL", suite: manifest.id,
        expectedCommit: options.expectedCommit, organizationId: options.organizationId,
        runId: context.runId, resources: value, generatedAt: new Date().toISOString(),
      }, deps);
    }, ...(manualAdministration ? { onManualJournal: async value => {
      report.manualAdministration = value;
      await writeReport(`${options.reportPath}.journal-${String(++journalSequence).padStart(3, "0")}.json`, {
        event: "ACCEPTANCE_MANUAL_RESOURCE_JOURNAL", expectedCommit: options.expectedCommit, suite: manifest.id,
        runId: value.runId, organizationId: options.organizationId, manualAdministration: value, generatedAt: new Date().toISOString(),
      }, deps);
    } } : {}) };
    context = suiteContext({
      baseUrl: initialProject.baseUrl,
      organizationId: options.organizationId,
      projectSlug: options.projectSlug,
      profiles,
      mutationMode: manifest.mutationMode,
      expectedCommit: options.expectedCommit,
      ...(manualInventory ? { runId: manualInventory.runId, manualInventory, manualAdministration } : {}),
      deps: contextDeps,
    });

    // Keep the run identity in the terminal report and a pre-mutation checkpoint.
    report.runId = context.runId;
    if (manualAdministration) report.manualAdministration = manualAdministration;

    // Registered read-only preparation must finish before a flag window opens.
    if (suite.prepare) await suite.prepare(context);
    const checkpoint = {
      event: "ACCEPTANCE_RUN_PREPARED", runId: context.runId,
      suite: manifest.id, organizationId: options.organizationId,
      expectedCommit: options.expectedCommit, safeFlags: safeFlags(manifest),
      cleanupContract: manifest.cleanup || null,
      ...(manualAdministration ? { manualAdministration } : {}),
      executionDeadline: new Date(budget.endAt).toISOString(),
      message: "Prepared only; interrupted runs require independent closure and resource verification.",
    };
    await writeReport(`${options.reportPath}.checkpoint.json`, checkpoint, deps);
    process.stdout.write(`${JSON.stringify(checkpoint)}\n`);

    let restorationRequired = false;
    const hasManagedFlags = Object.keys(manifest.managedFlags).length > 0;
    try {
      if (hasManagedFlags) {
        budget.enter("activation");
        const activated = await transitionFlags({
          token,
          sourceDeploymentId: initialProject.canonical.id,
          commit: options.expectedCommit,
          manifest,
          deps,
          values: activeFlags(manifest),
          expectedOrigin: initialProject.baseUrl,
          onRuntimeObservation: value => { report.activationRuntime = value; },
          validateCurrent: (current) => {
            if (suite.verifyPreflight) suite.verifyPreflight(current, options);
            if (manifest.requiresGlobalWindow) verifyWindow();
            // A queue wait must not turn a fresh preflight into stale admission.
            if (manualInventory) validateBeforeEvidence(manualInventory, {
              suite: manifest.id, expectedCommit: options.expectedCommit, organizationId: options.organizationId,
              baseUrl: current.baseUrl, runId: context.runId, workflowRunId: env.GITHUB_RUN_ID,
              now: (runtime.now || Date.now)(),
            });
          },
          onMutationStart: () => {
            budget.assertAdmission();
            restorationRequired = true;
            report.writesPerformed = true;
          },
        });
        report.activation = {
          changed: activated.changed,
          deployment: activated.deployment,
          flags: activated.project.canonical.flags,
        };
      } else {
        report.activation = { skipped: true, reason: "SUITE_HAS_NO_MANAGED_FLAGS" };
      }

      budget.enter("suite");
      budget.assertAdmission();
      report.acceptanceExecuted = true;
      if (manifest.mutationMode === "controlled_mutation") report.writesPerformed = true;
      report.resources = await suite.run(context);
      report.cases = context.cases;
      if (manifest.manualAdministration) report.operationalTestsPassed = manualFunctionalCases(manifest.id)
        .every(id => context.cases.some(row => row.id === id && row.status === "PASS"));
    } catch (error) {
      operationError = error;
      if (manifest.manualAdministration) report.operationalTestsPassed = false;
      report.cases = context.cases;
    } finally {
      try {
        budget.enter("cleanup");
        cleanupErrors = await context.cleanup();
      } catch (cleanupError) {
        cleanupErrors = [safeError(cleanupError)];
      }
      report.cleanupErrors = cleanupErrors;
      report.cleanupComplete = cleanupErrors.length === 0 && !manifest.manualAdministration;
      if (report.resourceJournal) {
        report.cleanupPolicy = report.resourceJournal.policy;
        report.preservedResourceCount = report.resourceJournal.resources.filter(row => row.state.startsWith("preserved_")).length;
      }
      if (manifest.manualAdministration) report.manualAdministration = context.manualAdministration;

      if (hasManagedFlags) {
        try {
          budget.enter("restoration");
          const restored = await transitionFlags({
            token,
            sourceDeploymentId: initialProject.canonical.id,
            commit: options.expectedCommit,
            manifest,
            deps,
            values: safeFlags(manifest),
            // If activation was a no-op, verify closure but do not overwrite
            // another operator's later change under a new mutation window.
            allowMutation: restorationRequired,
            validateCurrent: current => {
              if (!restorationRequired && suite.verifyPreflight) suite.verifyPreflight(current, options);
            },
            expectedOrigin: initialProject.baseUrl,
            onRuntimeObservation: value => { report.restorationRuntime = value; },
          });
          report.restoredDeployment = restored.deployment;
          report.restorationChanged = restored.changed;
          report.final = publicProject(restored.project);
          report.configurationRestored = true;
        } catch (restoreError) {
          report.configurationRestored = false;
          report.restoreError = safeError(restoreError);
          if (!operationError) operationError = restoreError;
        }
      } else {
        report.configurationRestored = true;
      }
    }

    const requiredCases = new Set(manifest.cases);
    const passed = new Set(report.cases.filter((item) => item.status === "PASS").map((item) => item.id));
    const allCasesPassed = [...requiredCases].every((id) => passed.has(id));
    if (operationError) throw operationError;
    if (manifest.manualAdministration && cleanupErrors.every(error => error.code === "MANUAL_CLEANUP_REQUIRED")) {
      report.acceptanceStatus = "PENDING_MANUAL_CLEANUP";
      throw Object.assign(new Error("Testes concluídos; inventário e limpeza humanos ainda exigem artifacts verificados. Não repetir a janela para tentar torná-la verde."),
        { name: "AcceptanceBudgetError", code: "MANUAL_CLEANUP_REQUIRED" });
    }
    if (cleanupErrors.length) throw new Error("Cleanup da suite ficou incompleto.");
    if (!allCasesPassed) throw new Error("Nem todos os casos obrigatórios terminaram em PASS.");
    if (report.configurationRestored !== true) throw new Error("Configuração de Produção não foi restaurada.");

    report.ok = true;
    report.complete = true;
    report.acceptanceIncomplete = false;
    return 0;
  } catch (error) {
    report.error = safeError(error);
    report.ok = false;
    report.complete = false;
    if (context) report.cases = context.cases;
    return 1;
  } finally {
    // Hard termination can still bypass finally; checkpoint/logs identify the
    // run for the separately authorized closure workflow.
    let reportFailed = false;
    try { budget.enter("report"); } catch (error) {
      report.budgetError = safeError(error);
      report.ok = false; report.complete = false; reportFailed = true;
    }
    report.acceptanceIncomplete = report.complete !== true;
    report.finishedAt = new Date().toISOString();
    try {
      await writeReport(options.reportPath, report, deps);
    } catch (writeError) {
      process.stderr.write(`${JSON.stringify({ ok: false, error: safeError(writeError), report }, null, 2)}\n`);
      reportFailed = true;
    }
    const summary = {
      ok: report.ok,
      complete: report.complete,
      mode: report.mode,
      suite: report.suite,
      expectedCommit: report.expectedCommit,
      acceptanceExecuted: report.acceptanceExecuted,
      configurationRestored: report.configurationRestored,
      cleanupComplete: report.cleanupComplete,
      cleanupPolicy: report.cleanupPolicy || null,
      preservedResourceCount: report.preservedResourceCount ?? null,
      operationalTestsPassed: report.operationalTestsPassed,
      acceptanceIncomplete: report.complete !== true,
      acceptanceStatus: report.acceptanceStatus || null,
      cases: report.cases,
      error: report.error || null,
    };
    process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
    if (reportFailed) return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = await main();
}

export { main };
