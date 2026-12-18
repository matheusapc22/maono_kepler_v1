import { createHash } from 'node:crypto';
import {
  CF_ACCOUNT_ID, CF_API_ORIGIN, CF_PROJECT_NAME, PRODUCT_BRANCH, PRODUCTION_D1_ID,
} from '../production-acceptance-lib.mjs';

export const manifest = Object.freeze({
  id: 'central-337-diagnostic', version: 1, mutationMode: 'read_only', preflightOnly: true,
  description: 'Inventário da Central #337 para uma organização fictícia aprovada',
  requiresBrowser: false, requiredProfiles: [], managedFlags: {},
  cases: ['PAGES_INVENTORY', 'WORKER_STATE', 'D1_PRIMARY_COUNTS'],
  cleanup: { policy: 'Sem mutações. Parar após a leitura, inclusive se houver pendências.' },
});

const root = `${CF_API_ORIGIN}/client/v4/accounts/${CF_ACCOUNT_ID}`;
const pages = '/pages/projects/' + CF_PROJECT_NAME;
const workerName = 'maono-ticket-notifications';
const worker = '/workers/scripts/' + workerName;
const versionList = '/workers/workers/' + workerName + '/versions';
const versionPage = new RegExp('^' + versionList + '\\?page=[1-9][0-9]*&per_page=25$');
const versionId = s => typeof s === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(s);
const database = '/d1/database/' + PRODUCTION_D1_ID;
const pilot = 'MAONO_CENTRAL_337_PILOT_JSON';
const consumer = 'MAONO_TICKET_NOTIFICATION_CONSUMER_ENABLED';
const epoch = 'MAONO_TICKET_NOTIFICATION_EPOCH_FENCE_ENABLED';
const cc07 = 'MAONO_TICKET_NOTIFICATION_ACCEPTANCE_JSON';
const sha = s => typeof s === 'string' && /^[a-f0-9]{40}$/.test(s);
const count = n => Number.isSafeInteger(n) && n >= 0;
const id = s => typeof s === 'string' && /^[a-z0-9_-]{1,128}$/i.test(s);

// Only local codes cross the reporting boundary. No API messages, URLs or bindings.
class Blocked extends Error {}
function check(ok, code) {
  if (!ok) throw new Blocked(code);
}

function scope(e) {
  check(e.GITHUB_ACTIONS === 'true' && e.GITHUB_EVENT_NAME === 'workflow_dispatch' &&
    e.GITHUB_REPOSITORY === 'matheusapc22/maono_kepler_v1' && e.GITHUB_REF === 'refs/heads/main' &&
    e.GITHUB_ACTOR === 'matheusapc22' && e.GITHUB_REPOSITORY_OWNER === e.GITHUB_ACTOR &&
    e.GITHUB_RUN_ATTEMPT === '1' && e.RUNNER_DEBUG !== '1' && !e.MAONO_PAGES_WINDOW_OWNER &&
    e.SUITE === manifest.id && e.MODE === 'preflight' && e.CONFIRMATION === 'PREPARE_PRODUCTION_ACCEPTANCE' &&
    sha(e.GITHUB_SHA) && e.GITHUB_SHA === e.GITHUB_WORKFLOW_SHA && sha(e.EXPECTED_PRODUCT_SHA) &&
    e.EXPECTED_PRODUCT_SHA === e.VALIDATED_RELEASE_SHA, 'DISPATCH');
  check(/^[1-9][0-9]{0,14}$/.test(e.ORG_ID) && ![6,9,10,19,20].includes(Number(e.ORG_ID)), 'SCOPE');
  const tokens = [e.MAONO_337_PAGES_READ_TOKEN, e.MAONO_337_WORKER_READ_TOKEN, e.MAONO_337_D1_READ_TOKEN];
  check(tokens.every(t => typeof t === 'string' && /^\S+$/.test(t)) && new Set(tokens).size === 3 &&
    !e.CLOUDFLARE_API_TOKEN && !e.MAONO_ACCEPTANCE_CC07_WORKER_TOKEN && !e.MAONO_337_BINDING_TOKEN &&
    !e.MAONO_ACCEPTANCE_CLOUDFLARE_API_TOKEN && !e.MAONO_337_READ_TOKEN, 'CREDENTIALS');
}

// One static SELECT. No claim, recipient, event, body or individual ticket leaves D1.
// A missing organization must never look like an empty queue.
const inventory = `SELECT
  EXISTS(SELECT 1 FROM organizations WHERE id=?1) AS org_found,
  count(*) AS outstanding,
  count(*) FILTER (WHERE q.status='processing') AS processing,
  count(*) FILTER (WHERE q.status='processing' AND julianday(q.notification_lease_until)>julianday('now')) AS live,
  count(*) FILTER (WHERE q.status='processing' AND julianday(q.notification_lease_until)<=julianday('now')) AS expired,
  count(*) FILTER (WHERE q.status='processing' AND (
    nullif(q.notification_token,'') IS NULL OR julianday(q.notification_lease_until) IS NULL
    OR q.notification_completed_at IS NOT NULL OR q.notification_attempts NOT BETWEEN 1 AND 5)) AS inconsistent,
  count(*) FILTER (WHERE EXISTS (SELECT 1 FROM ticket_notification_candidates c
    WHERE c.outbox_id=q.id AND c.state='pending')) AS pending_candidate,
  count(*) FILTER (WHERE EXISTS (SELECT 1 FROM ticket_notifications n
    WHERE n.organization_id=q.organization_id AND (n.outbox_id=q.id OR n.event_id=q.event_id))) AS with_notice
FROM ticket_command_outbox q
WHERE q.organization_id=?1 AND q.organization_id NOT IN (6,9,10,19,20)
  AND (q.status='processing' OR q.notification_token IS NOT NULL OR q.notification_lease_until IS NOT NULL
    OR (q.status IN ('pending','failed') AND EXISTS (
      SELECT 1 FROM ticket_notification_candidates c WHERE c.outbox_id=q.id)))`;

// Each path selects its own credential. No arbitrary URL, method, query or redirect.
function reader(e, fetchImpl) {
  return async path => {
    const query = path === database + '/query';
    let token;
    if (path === pages || /^\/pages\/projects\/maono-kepler-v1\/(domains|deployments)\?page=[1-9]\d*&per_page=25$/.test(path))
      token = e.MAONO_337_PAGES_READ_TOKEN;
    else if (path === worker + '/deployments' || path === worker + '/schedules' || versionPage.test(path))
      token = e.MAONO_337_WORKER_READ_TOKEN;
    else if (path === database || query) token = e.MAONO_337_D1_READ_TOKEN;
    else throw new Blocked('PATH');
    const headers = { Authorization: 'Bearer ' + token, Accept: 'application/json' };
    const options = { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(15000), headers };
    if (query) {
      options.method = 'POST';
      headers['Content-Type'] = 'application/json';
      options.body = JSON.stringify({ sql: inventory, params: [e.ORG_ID] });
    }
    const response = await fetchImpl(root + path, options);
    check(response.ok, [401,403].includes(response.status) ? 'ACCESS_DENIED' : 'HTTP_ERROR');
    const body = await response.json();
    check(body?.success === true && body.result != null, 'API_RESULT');
    return body;
  };
}

async function eachPage(api, kind, inspect, done) {
  const endpoint = kind === 'versions' ? versionList : `${pages}/${kind}`;
  const seen = new Set();
  let pagesExpected, total;
  for (let page = 1; ; page++) {
    const { result, result_info: info } = await api(`${endpoint}?page=${page}&per_page=25`);
    check(Array.isArray(result) && info?.page === page && count(info.total_pages) &&
      info.total_pages <= 10000 && count(info.total_count) && result.length <= 25 &&
      (info.count == null || info.count === result.length), 'PAGINATION');
    pagesExpected ??= info.total_pages;
    total ??= info.total_count;
    check(pagesExpected === info.total_pages && total === info.total_count &&
      (result.length || (page === 1 && total === 0 && pagesExpected <= 1)), 'UNSTABLE_LIST');
    for (const row of result) {
      const key = kind === 'domains' ? row.name : row.id;
      check(typeof key === 'string' && key && !seen.has(key), 'DUPLICATE_OR_MISSING');
      seen.add(key);
      inspect(row);
    }
    if (page >= pagesExpected) {
      check(seen.size === total, 'INCOMPLETE_LIST');
      return seen;
    }
    if (done?.()) {
      check(seen.size < total, 'UNSTABLE_LIST');
      return seen;
    }
  }
}

function admission(entry) {
  if (entry?.type !== 'plain_text') return 'unknown';
  try {
    const value = JSON.parse(entry.value ?? entry.text).acceptNew;
    if (typeof value === 'boolean') return value ? 'open' : 'closed';
  } catch { /* opaque or invalid */ }
  return 'unknown';
}

async function readPages(api, expected) {
  const { result: p } = await api(pages);
  const canonical = p.canonical_deployment;
  const config = p.deployment_configs?.production;
  check(p.name === CF_PROJECT_NAME && p.production_branch === PRODUCT_BRANCH &&
    p.subdomain === CF_PROJECT_NAME + '.pages.dev' && config?.d1_databases?.DB?.id === PRODUCTION_D1_ID &&
    (!canonical?.d1_databases || canonical.d1_databases.DB?.id === PRODUCTION_D1_ID), 'PAGES_IDENTITY');
  const matches = d => d.environment === 'production' && d.latest_stage?.name === 'deploy' &&
    d.latest_stage.status === 'success' && d.is_skipped !== true &&
    d.deployment_trigger?.metadata?.commit_hash === expected && d.deployment_trigger.metadata.commit_dirty === false;
  check(id(canonical?.id) && matches(canonical), 'CANONICAL_DRIFT');
  let activeDomains = 0, previous = 0, previews = 0, aliases = 0, nonTerminal = 0;
  let otherFunctions = 0, unknownFunctions = 0;
  const domains = await eachPage(api, 'domains', d => { if (d.status === 'active') activeDomains++; });
  const deployments = await eachPage(api, 'deployments', d => {
    check(id(d.id) && ['preview','production'].includes(d.environment) &&
      (d.aliases === null || Array.isArray(d.aliases)), 'DEPLOYMENT_METADATA');
    if (d.id === canonical.id) check(matches(d), 'CANONICAL_DRIFT');
    if (d.environment === 'production' && !d.is_skipped &&
      !['success','failure','canceled'].includes(d.latest_stage?.status)) nonTerminal++;
    if (d.id === canonical.id || d.is_skipped || d.latest_stage?.status !== 'success') return;
    if (d.environment === 'preview') previews++;
    else previous++;
    aliases += d.aliases?.length ?? 0;
    if (d.uses_functions === true) otherFunctions++;
    else if (d.uses_functions !== false) unknownFunctions++;
  });
  check(deployments.has(canonical.id) && nonTerminal === 0, 'PAGES_UNSTABLE');
  const { result: after } = await api(pages);
  check(after.canonical_deployment?.id === canonical.id && matches(after.canonical_deployment) &&
    after.deployment_configs?.production?.d1_databases?.DB?.id === PRODUCTION_D1_ID, 'CANONICAL_DRIFT');
  const previewId = p.deployment_configs?.preview?.d1_databases?.DB?.id;
  return { canonicalMatches: true, domains: domains.size, activeDomains, previous, previews, aliases,
    otherFunctions, unknownFunctions, previewSharesD1: previewId ? previewId === PRODUCTION_D1_ID : null,
    production: canonical.env_vars?.MAONO_RUNTIME_ENV?.value === 'production',
    cc07Present: Boolean(canonical.env_vars?.[cc07] || config.env_vars?.[cc07]),
    configuredAdmission: admission(config.env_vars?.[pilot]), deployedAdmission: admission(canonical.env_vars?.[pilot]),
    epochFence: canonical.env_vars?.[epoch]?.value === 'true', routingProofRequired: true };
}

function inspectVersion(entries, percentage) {
  check(Array.isArray(entries) && entries.every(e => id(e?.name) && id(e.type)) &&
    new Set(entries.map(e => e.name)).size === entries.length, 'WORKER_BINDINGS');
  const binding = name => entries.find(e => e.name === name);
  const db = binding('DB');
  check(db && (db.type !== 'd1' || db.database_id != null || db.id != null), 'WORKER_DB_UNCONFIRMED');
  check(db?.type === 'd1' && (db.database_id ?? db.id) === PRODUCTION_D1_ID &&
    (db.id === undefined || db.id === PRODUCTION_D1_ID), 'WORKER_DATABASE');
  const plain = name => binding(name)?.type === 'plain_text' ? binding(name).text : null;
  const enabled = plain(consumer), fence = plain(epoch), runtime = plain('MAONO_RUNTIME_ENV');
  return {
    percentage, consumer: enabled === 'false' ? 'off' : enabled === 'true' ? 'on' : 'unknown',
    // listWorkerVersions exposes bindings but no per-version handler list.
    // Neither declarative exports nor Cron Triggers prove a scheduled-only script.
    onlyScheduled: null,
    production: typeof runtime === 'string' && runtime ? runtime === 'production' : null,
    epochFence: fence === 'true' ? true : fence === 'false' ? false : null,
    versionMetadata: binding('CF_VERSION_METADATA') ? binding('CF_VERSION_METADATA').type === 'version_metadata' : null,
    admission: admission(binding(pilot)), cc07Present: Boolean(binding(cc07)),
  };
}

// A failed read contributes a fixed local code. Other sections retain their
// own evidence. Neither a provider message nor a credential enters the report.
async function observe(errors, section, read) {
  try { return await read(); }
  catch (error) { errors[section] = error instanceof Blocked ? error.message : 'READ_UNCONFIRMED'; }
}

const fingerprint = value => createHash('sha256').update(value, 'utf8').digest('hex');

async function activeDeployment(api) {
  const current = (await api(worker + '/deployments')).result.deployments?.[0];
  check(id(current?.id) && Array.isArray(current.versions) && current.versions.length > 0, 'WORKER_DEPLOYMENT');
  const traffic = new Map();
  for (const { version_id: key, percentage } of current.versions) {
    check(versionId(key) && !traffic.has(key) && Number.isFinite(percentage) &&
      percentage > 0 && percentage <= 100, 'WORKER_SPLIT');
    traffic.set(key, percentage);
  }
  check(Math.abs([...traffic.values()].reduce((sum, n) => sum + n, 0) - 100) < 1e-6, 'WORKER_SPLIT');
  return { id: current.id, traffic };
}

async function readWorker(api, errors) {
  const result = { startedAt: new Date().toISOString(), stable: null, schedules: null, versions: [], drainProofRequired: true };
  const first = await observe(errors, 'deployment', () => activeDeployment(api));
  if (first) {
    result.deploymentIdSha256 = fingerprint(first.id);
    // Retain validated traffic even if a later bindings page is unavailable.
    const matched = new Map();
    await observe(errors, 'versions', async () => {
      await eachPage(api, 'versions', v => {
        if (first.traffic.has(v.id)) matched.set(v.id, inspectVersion(v.bindings, first.traffic.get(v.id)));
      }, () => matched.size === first.traffic.size);
      check(matched.size === first.traffic.size, 'WORKER_VERSION_UNCONFIRMED');
    });
    for (const [key, percentage] of first.traffic) {
      result.versions.push({ versionIdSha256: fingerprint(key), percentage, ...matched.get(key) });
    }
  }
  // Schedules do not need a version ID. Never retry a denied endpoint.
  await observe(errors, 'schedules', async () => {
    const { result: triggers } = await api(worker + '/schedules');
    check(Array.isArray(triggers.schedules) && triggers.schedules.every(s =>
      typeof s?.cron === 'string' && s.cron.trim()), 'WORKER_SCHEDULES');
    result.schedules = triggers.schedules.length;
  });
  if (first) {
    await observe(errors, 'recheck', async () => {
      const after = await activeDeployment(api);
      result.stable = after.id === first.id && after.traffic.size === first.traffic.size &&
        [...first.traffic].every(([key, pct]) => after.traffic.get(key) === pct);
      check(result.stable, 'WORKER_UNSTABLE');
    });
  }
  result.unverified = ['onlyScheduled','consumer','production','epochFence','admission','versionMetadata'].filter(
    field => !result.versions.length || result.versions.some(v => v[field] == null || v[field] === 'unknown'));
  result.finishedAt = new Date().toISOString();
  return result;
}

async function readD1(api) {
  const { result: db } = await api(database);
  check(db.uuid === PRODUCTION_D1_ID && db.name === 'maono_maps', 'D1_IDENTITY');
  const { result } = await api(database + '/query');
  check(Array.isArray(result) && result.length === 1 && result[0]?.success === true, 'D1_RESULT');
  const { meta, results } = result[0];
  check(meta?.served_by_primary === true && meta.changed_db === false && meta.rows_written === 0 &&
    (meta.changes == null || meta.changes === 0), 'PRIMARY_READ_UNCONFIRMED');
  check(Array.isArray(results) && results.length === 1 && results[0]?.org_found === 1, 'ORG_UNCONFIRMED');
  const row = results[0], counts = {};
  for (const key of ['outstanding','processing','live','expired','inconsistent','pending_candidate','with_notice']) {
    check(count(row[key]) && row[key] <= row.outstanding, 'D1_COUNTS');
    counts[key] = row[key];
  }
  check(counts.live + counts.expired <= counts.processing && counts.inconsistent <= counts.processing, 'D1_COUNTS');
  return { primary: true, rowsWritten: 0, ...counts };
}

function assessShutdown({pages, worker, collection}) {
  // No metadata-only observation can establish routing, drain or all handlers.
  // Queue size is deliberately absent from this assessment.
  const unverified = ['oldRoutes', 'inFlightInvocations', ...Object.keys(collection.errors)];
  const conflicts = [];
  if (!pages) unverified.push('pages');
  else {
    const admissions = [pages.configuredAdmission, pages.deployedAdmission];
    if (admissions.includes('unknown')) unverified.push('pagesAdmission');
    if (admissions.includes('open')) conflicts.push('PAGES_ACCEPTING');
  }
  if (!worker) unverified.push('worker');
  else {
    unverified.push(...worker.unverified);
    if (worker.stable !== true) unverified.push('stableDeployment');
    if (worker.versions.length > 1) conflicts.push('SPLIT_TRAFFIC');
    if (worker.schedules > 0) conflicts.push('SCHEDULE_PRESENT');
    if (worker.versions.some(v => v.consumer === 'on')) conflicts.push('CONSUMER_ON');
    if (worker.versions.some(v => v.admission === 'open')) conflicts.push('WORKER_ACCEPTING');
  }
  if (collection.errors.versions === 'WORKER_DATABASE') conflicts.push('WORKER_DATABASE');
  if (collection.errors.recheck === 'WORKER_UNSTABLE') conflicts.push('WORKER_UNSTABLE');
  return { status: 'INCONCLUSIVE', unverified: [...new Set(unverified)], conflicts };
}

export async function run(env, fetchImpl) {
  const errors = {};
  const collection = { status:'FAILED', pages:'NOT_READ', worker:'NOT_READ', d1:'NOT_READ', errors };
  const report = { collection, reviewRequired: true };
  const finish = () => ({ ...report, shutdown: assessShutdown(report) });
  await observe(errors, 'dispatch', () => scope(env));
  if (errors.dispatch) return finish();

  const api = reader(env, fetchImpl);
  report.pages = await observe(errors, 'pages', () => readPages(api, env.EXPECTED_PRODUCT_SHA));
  collection.pages = report.pages ? 'COLLECTED' : 'FAILED';
  if (!report.pages) return finish();

  report.worker = await readWorker(api, errors);
  const hasWorkerEvidence = report.worker.versions.length > 0 || report.worker.schedules !== null;
  collection.worker = !Object.keys(errors).length ? 'COLLECTED' : (hasWorkerEvidence ? 'PARTIAL' : 'FAILED');

  // The approved organization, Pages binding and primary identity gates are
  // independent of Worker visibility. A conflicting DB binding still blocks SQL.
  if (errors.versions !== 'WORKER_DATABASE') {
    report.d1 = await observe(errors, 'd1', () => readD1(api));
    collection.d1 = report.d1 ? 'COLLECTED' : 'FAILED';
    if (report.d1) report.queueStatus = report.d1.outstanding === 0 ? 'NO_PENDING' : 'PENDING_REVIEW_ONLY';
  }
  collection.status = Object.keys(errors).length ? 'PARTIAL' : 'COMPLETE';
  return finish();
}
