import {assertProduction, B2_OBSERVED_FLAGS, B2_PREFLIGHT_SUITE, fail, PRODUCTION_APP_ORIGIN} from '../production-acceptance-lib.mjs';

export const manifest = Object.freeze({
  id:B2_PREFLIGHT_SUITE, version:1, description:'B2 · implantação canônica e cinco flags observadas',
  mutationMode:'read_only', preflightOnly:true, requiresBrowser:false, requiredProfiles:[], managedFlags:{},
  observedFlags:B2_OBSERVED_FLAGS,
  cleanup:{policy:'no-mutations'}, cases:['B2-PAGES-PREFLIGHT']
});

export function verifyPreflight(project, options) {
  if (options.projectSlug != null) fail('B2_TARGET','Escopo da B2 divergente.');
  assertProduction(project, options.expectedCommit, manifest);
  if (project.baseUrl !== PRODUCTION_APP_ORIGIN || !Array.isArray(project.pendingProductionDeployments) ||
      !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(project.canonical.id) || project.canonical.isSkipped !== false ||
      !/^https:\/\/[a-z0-9-]+\.maono-kepler-v1\.pages\.dev$/.test(project.canonical.url)) {
    fail('B2_CANONICAL','Identidade da implantação B2 incompleta.');
  }
  for (const flags of [project.configuredFlags, project.canonical.flags]) {
    if (!B2_OBSERVED_FLAGS.every(k => flags?.[k]?.state === 'observed' && flags[k].value === true)) {
      fail('B2_FLAGS','Uma das cinco flags obrigatórias não foi observada como ligada.');
    }
  }
  return {scope:'pages_control_plane_only', deploymentId:project.canonical.id, observedFlagNames:[...B2_OBSERVED_FLAGS],
    databaseSchemaVerified:false, applicationRuntimeVerified:false, compiledUiFlagVerified:false,
    qaIdentitiesVerified:false, functionalAcceptanceExecuted:false, rolloutAuthorized:false};
}
export async function run() { fail('SUITE_PREFLIGHT_ONLY','Esta suíte executa apenas preflight.'); }
