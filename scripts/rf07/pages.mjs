import { isDeepStrictEqual as equal } from 'node:util';
import {
  assertProduction, cfRequest, CF_ACCOUNT_ID, CF_PROJECT_NAME, PRODUCT_BRANCH,
  PRODUCTION_D1_ID, patchFlags, readProduction, retryDeployment, waitCanonical, waitDeployment,
} from '../../.tmp/product/scripts/acceptance/production-acceptance-lib.mjs';
import { createEdge350 } from '../../.tmp/product/scripts/acceptance/central-350-edge.mjs';
import { product, verifyRefs } from './refs.mjs';

const prior = '2e1f0aba5d6d9557f35b4234b88d748f1345d155';
const account = '/client/v4/accounts/' + CF_ACCOUNT_ID;
const deployments = account + '/pages/projects/' + CF_PROJECT_NAME + '/deployments';
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const keys = {
  guard: 'PROJECT_TRASH_WRITE_GUARD_V1', restore: 'PROJECT_TRASH_RESTORE_V1',
  ui: 'VITE_PROJECT_TRASH_V1', move: 'PROJECT_TRASH_MOVE_V1',
};
const names = Object.values(keys);
const observation = { managedFlags: Object.fromEntries(names.map(name => [name, {}])) };
const check = (ok, code) => { if (!ok) throw new Error('RF07_PAGES_' + code); };

function flags(vars) {
  return Object.fromEntries(Object.entries(keys).map(([key, name]) => {
    const entry = vars[name];
    check(entry === undefined || (entry?.type === 'plain_text' && ['true', 'false'].includes(entry.value)), 'FLAG_TYPE');
    return [key, entry?.value === 'true'];
  }));
}

// Compare every unrelated variable, including the Central and Roadmap switches.
// Keep the original configuration in memory only. Never send it back in a PATCH.
function unrelated(vars) {
  return Object.fromEntries(Object.entries(vars).filter(([key]) => !names.includes(key))
    .map(([key, entry]) => [key, entry?.type === 'secret_text' ? { type: entry.type } : entry]));
}

function snapshot(project) {
  const { raw, canonical, productionDeployments } = project;
  const { source, deployment_configs: configs, canonical_deployment: live } = raw;
  const { id, commit: sha } = canonical;
  check(uuid.test(id) && [prior, product].includes(sha), 'RELEASE');
  assertProduction(project, sha, observation, { requireBaseline: false });
  const host = id.slice(0, 8) + '.' + CF_PROJECT_NAME + '.pages.dev';
  check(source?.type === 'github' && source.config?.owner === 'matheusapc22' &&
    source.config.repo_name === 'maono_kepler_v1' &&
    (source.config.production_branch == null || source.config.production_branch === PRODUCT_BRANCH), 'SOURCE');
  check(!canonical.isSkipped && canonical.url === 'https://' + host && live.uses_functions === true &&
    live.deployment_trigger.metadata.branch === PRODUCT_BRANCH && live.d1_databases?.DB?.id === PRODUCTION_D1_ID, 'CANONICAL');
  const finished = Date.parse(live.latest_stage?.ended_on ?? live.modified_on);
  check(Number.isFinite(finished), 'COMPLETION_TIME');
  const { env_vars: vars, ...bindings } = configs.production;
  const others = unrelated(vars);
  check(vars.MAONO_RUNTIME_ENV?.value === 'production' && equal(others, unrelated(live.env_vars)), 'ENV_DRIFT');
  check(vars.MAONO_CENTRAL_RELEASE?.value === 'customers-v1' &&
    !Object.hasOwn(vars, 'MAONO_CENTRAL_337_PILOT_JSON') &&
    !Object.hasOwn(vars, 'MAONO_TICKET_NOTIFICATION_ACCEPTANCE_JSON'), 'CENTRAL_WINDOW');
  for (const name of ['PROJECT_DELETION_PREVIEW_V1', 'PROJECT_PERMANENT_DELETION_V1']) {
    check(!Object.hasOwn(vars, name) || (vars[name]?.type === 'plain_text' && vars[name].value === 'false'), 'DELETION_ENABLED');
  }
  const state = { id, sha, host, createdAt: new Date(finished).toISOString(), ...flags(live.env_vars) };
  const stable = { others, bindings, source, preview: configs.preview, build: raw.build_config };
  const candidate = sha === product ? canonical : productionDeployments.find(d => d.commit === product);
  return { state, configured: flags(vars), stable, candidate, explicit: names.every(key => Object.hasOwn(vars, key)) };
}

// A previous Central release installed a refusal endpoint. Never change it or
// start a pilot. Only transfer the existing rule's hash exception.
async function checkRefusal(token) {
  const versionId = 'fe2a1f26-5ad9-4300-b023-02f16f5811b2';
  const get = suffix => cfRequest(token, account + '/workers/scripts/maono-recusa-cadastro-337/' + suffix);
  const [history, version, domain] = await Promise.all([get('deployments'), get('versions/' + versionId), get('subdomain')]);
  const live = history.deployments?.[0]?.versions;
  check(live?.length === 1 && live[0].version_id === versionId && live[0].percentage === 100 &&
    version.id === versionId && equal(version.resources?.bindings, []) &&
    domain.enabled === true && domain.previews_enabled === false, 'REFUSAL');
}

async function publish({ token, edgeToken, workerToken, mode = 'inspect', expectedId }) {
  check(['inspect', 'protect', 'move', 'pause'].includes(mode), 'MODE');
  check([token, edgeToken, workerToken].every(t => typeof t === 'string' && t.trim()), 'CREDENTIALS');
  const edge = createEdge350({ token: edgeToken, pagesToken: token });
  const read = async () => snapshot(await readProduction(token, observation));
  const before = await read();
  const { state, candidate, stable } = before;
  const { id, sha, host, guard, restore, ui, move } = state;
  if (mode === 'move' || expectedId !== undefined) check(id === expectedId, 'STALE_INSPECTION');
  await checkRefusal(workerToken);
  let rule = await edge.inspectCurrent(host, { allowInitial: true });
  const report = current => ({
    ...current.state, configured: current.configured, previousId: id,
    edgeVersion: rule.ruleVersion, edgePending: rule.active !== current.state.host, edgeInitial: rule.initial,
  });
  if (mode === 'inspect') return report(before);
  check(!rule.initial, 'EDGE_SCOPE');
  if (mode === 'protect') check(!move, 'ALREADY_MOVING');
  else check(sha === product && guard && restore && ui, 'PROTECTION_REQUIRED');
  if (mode === 'move') {
    check(process.env.MODE === 'move', 'MOVE_DISPATCH');
    check(move || Date.parse(state.createdAt) <= Date.parse(process.env.ISOLATED_AT), 'ISOLATION_DRIFT');
  }
  const desired = { guard: true, restore: true, ui: true, move: mode === 'move' };
  const values = Object.fromEntries(Object.entries(keys).map(([key, name]) => [name, desired[key]]));
  const needsDeploy = sha !== product || !equal({ guard, restore, ui, move }, desired);
  const unchanged = async configured => {
    const now = await read();
    check(equal(state, now.state) && equal(stable, now.stable) && equal(candidate, now.candidate) &&
      equal(configured, now.configured), 'CONCURRENT_CHANGE');
    return now;
  };
  if (needsDeploy && candidate) {
    check(uuid.test(candidate.id) && candidate.environment === 'production', 'RETRY_ID');
    const d = await cfRequest(token, deployments + '/' + candidate.id);
    const meta = d.deployment_trigger?.metadata;
    check(d.id === candidate.id && d.environment === 'production' && meta?.branch === PRODUCT_BRANCH &&
      meta.commit_hash === product && meta.commit_dirty === false, 'RETRY_SOURCE');
  }
  await verifyRefs();
  await unchanged(before.configured);
  // An interruption can leave the outgoing hash exempt. Reconcile only after
  // reading the actual inventory. Never retry an uncertain mutation blindly.
  if (rule.active !== host) {
    rule = await edge.protect(rule.active, host);
    await unchanged(before.configured);
  }
  if (!equal(before.configured, desired) || (needsDeploy && !before.explicit)) {
    await patchFlags(token, values);
    check((await unchanged(desired)).explicit, 'FLAGS_UNCONFIRMED');
  }
  if (!needsDeploy) return report(await unchanged(desired));

  // CF-Pages-Skip can omit the deployment entirely. In that case only a Git
  // branch build is available. Pages resolves HEAD, so require an exclusive
  // release window and verify HEAD immediately before submission.
  await verifyRefs();
  const form = new FormData();
  form.set('branch', PRODUCT_BRANCH);
  const next = candidate ? await retryDeployment(token, candidate.id) :
    await cfRequest(token, deployments, { method: 'POST', fetchImpl: (url, init) => fetch(url, { ...init, body: form }) });
  check(uuid.test(next.id) && next.id !== id && next.id !== candidate?.id &&
    next.environment === 'production' && next.is_skipped !== true, 'DEPLOYMENT_UNCONFIRMED');
  await waitDeployment(token, next.id, observation);
  const current = snapshot(await waitCanonical(token, next.id, product, observation, values));
  check(equal(stable, current.stable), 'CONFIG_CHANGED');
  rule = await edge.protect(host, current.state.host);
  const after = await read();
  check(equal(after.state, current.state) && equal(after.configured, desired) && equal(stable, after.stable) &&
    rule.active === after.state.host && !rule.initial, 'PUBLICATION_DRIFT');
  await verifyRefs();
  return report(after);
}

export async function pages(options) {
  try {
    return await publish(options);
  } catch (error) {
    const code = [error?.code, error?.message].find(s => typeof s === 'string' &&
      /^(?:RF07_|CENTRAL_350_EDGE_|PRODUCTION_|CLOUDFLARE_)[A-Z0-9_]{1,72}$/.test(s)) ?? 'RF07_PAGES_UNCONFIRMED';
    throw Object.assign(new Error(code), { code });
  }
}
