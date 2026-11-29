import * as durablePreview from "./suites/durable-project-preview.mjs";
import * as durableSave from "./suites/durable-project-save.mjs";
import * as cc04 from "./suites/cc04-selective-access.mjs";
import { manifest as a04Rehearsal } from "./suites/a04-conversations-attachments.mjs";
import * as cc03 from "./suites/cc03-command-lifecycle.mjs";
import * as cc03Recovery from "./suites/cc03-recover-ticket-5.mjs";
import * as cc07 from "./suites/cc07-notifications.mjs";
import * as organizationReadiness from "./suites/organization-management-readiness.mjs";
import { fail, validateManifest } from "./production-acceptance-lib.mjs";

const suites = new Map([
  [organizationReadiness.manifest.id, organizationReadiness],
  [cc07.manifest.id, cc07],
  [cc03.manifest.id, cc03],
  [cc03Recovery.manifest.id, cc03Recovery],
  [cc04.manifest.id, cc04],
  [durableSave.manifest.id, durableSave],
  [durablePreview.manifest.id, durablePreview],
]);

export function listSuites() {
  return [...suites.values()].map((suite) => validateManifest(suite.manifest)).concat(validateManifest(a04Rehearsal));
}

export function getSuite(id) {
  if (id === a04Rehearsal.id) fail("A04_DISPOSABLE_ONLY", "A-04 está disponível apenas no ensaio com SQLite e Dropbox simulado.");
  const suite = suites.get(String(id || ""));
  if (!suite) fail("SUITE_NOT_REGISTERED", "A suite solicitada não está registrada no operador.");
  validateManifest(suite.manifest);
  if (typeof suite.run !== "function") fail("SUITE_NOT_RUNNABLE", "A suite registrada não possui executor.");
  return suite;
}

export function publicManifest(id) {
  const manifest = id === a04Rehearsal.id ? validateManifest(a04Rehearsal) : getSuite(id).manifest;
  return {
    id: manifest.id,
    version: manifest.version,
    description: manifest.description,
    mutationMode: manifest.mutationMode,
    ...(manifest.executionStage ? { executionStage: manifest.executionStage } : {}),
    mutationBudgetMs: manifest.mutationBudgetMs,
    requiresBrowser: manifest.requiresBrowser === true,
    requiresApprovedIdentities: manifest.requiresApprovedIdentities === true,
    requiresGlobalWindow: manifest.requiresGlobalWindow === true,
    manualAdministration: manifest.manualAdministration === true,
    requiredProfiles: [...manifest.requiredProfiles],
    requiredPermissions: manifest.requiredPermissions || {},
    requiredRoles: manifest.requiredRoles || {},
    requiredOrganization: manifest.requiredOrganization || null,
    prerequisites: manifest.prerequisites || [],
    cleanup: manifest.cleanup || null,
    managedFlags: manifest.managedFlags,
    ...(manifest.preflightOnly ? { preflightOnly: true, observedFlags: [...manifest.observedFlags] } : {}),
    cases: [...manifest.cases],
  };
}
