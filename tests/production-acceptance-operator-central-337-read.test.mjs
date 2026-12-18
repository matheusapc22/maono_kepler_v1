import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { CF_ACCOUNT_ID, PRODUCTION_D1_ID } from '../scripts/acceptance/production-acceptance-lib.mjs';
import { run } from '../scripts/acceptance/suites/central-337-diagnostic.mjs';

const product = 'a'.repeat(40), control = 'b'.repeat(40);
const env = {
  GITHUB_ACTIONS: 'true', GITHUB_REPOSITORY: 'matheusapc22/maono_kepler_v1',
  GITHUB_REF: 'refs/heads/main', GITHUB_RUN_ATTEMPT: '1', GITHUB_EVENT_NAME: 'workflow_dispatch',
  GITHUB_ACTOR: 'matheusapc22', GITHUB_REPOSITORY_OWNER: 'matheusapc22',
  GITHUB_SHA: control, GITHUB_WORKFLOW_SHA: control,
  EXPECTED_PRODUCT_SHA: product, VALIDATED_RELEASE_SHA: product,
  SUITE: 'central-337-diagnostic', MODE: 'preflight', CONFIRMATION: 'PREPARE_PRODUCTION_ACCEPTANCE',
  ORG_ID: '7401', MAONO_337_PAGES_READ_TOKEN: 'fake-pages', MAONO_337_D1_READ_TOKEN: 'fake-d1',
  MAONO_337_WORKER_READ_TOKEN: 'fake-worker',
};
const base = 'https://api.cloudflare.com/client/v4/accounts/' + CF_ACCOUNT_ID;
const P = '/pages/projects/maono-kepler-v1';
const W = '/workers/scripts/maono-ticket-notifications';
const D = '/d1/database/' + PRODUCTION_D1_ID;
const meta = { served_by_primary: true, changed_db: false, rows_written: 0, changes: 0 };
const canonical = {
  id: 'deployment-1', environment: 'production', aliases: null, is_skipped: false,
  latest_stage: { name: 'deploy', status: 'success' },
  deployment_trigger: { metadata: { commit_hash: product, commit_dirty: false } },
  env_vars: { MAONO_CENTRAL_337_PILOT_JSON: { type: 'secret_text', value: 'private-policy' } },
};
const project = {
  name: 'maono-kepler-v1', subdomain: 'maono-kepler-v1.pages.dev', production_branch: 'mano_kepler_v1',
  canonical_deployment: canonical, deployment_configs: { production: { d1_databases: { DB: { id: PRODUCTION_D1_ID } } } },
};
const page = (result, number, total) => ({ result, result_info: {
  total_pages: Math.ceil(total / 25), total_count: total, count: result.length, page: number,
} });
const routes = {
  [P]: { result: project },
  [P + '/domains?page=1&per_page=25']: page([{ name: 'private.invalid', status: 'active' }], 1, 1),
  [P + '/deployments?page=1&per_page=25']: page([canonical, ...Array.from({length:24}, (_,i) =>
    ({ ...canonical, id: 'old-' + i, aliases: ['private.invalid'] }))], 1, 26),
  [P + '/deployments?page=2&per_page=25']: page([{ ...canonical, id: 'preview', environment: 'preview' }], 2, 26),
  [W + '/deployments']: { result: { deployments: [{ id: 'current', versions: [{ version_id: 'v1', percentage: 100 }] }] } },
  [W + '/versions/v1']: { result: { id: 'v1', resources: { script: { handlers: ['scheduled'] }, bindings: [
    { name: 'DB', type: 'd1', id: PRODUCTION_D1_ID },
    { name: 'MAONO_TICKET_NOTIFICATION_CONSUMER_ENABLED', type: 'plain_text', text: 'false' },
    { name: 'MAONO_CENTRAL_337_PILOT_JSON', type: 'secret_text', text: 'private-policy' },
  ] } } },
  [W + '/schedules']: { result: { schedules: [] } },
  [D]: { result: { name: 'maono_maps', uuid: PRODUCTION_D1_ID } },
};

routes[W + '/versions/v2'] = structuredClone(routes[W + '/versions/v1']);
routes[W + '/versions/v2'].result.id = 'v2';
routes[W + '/versions/v2'].result.resources.bindings[1].text = 'true';

async function simulate({ extra = {}, seed = '', alter = () => {}, deny = '', credentials = {} } = {}) {
  const db = new DatabaseSync(':memory:');
  const calls = [];
  try {
    db.exec(`CREATE TABLE organizations(id INTEGER PRIMARY KEY);
      INSERT INTO organizations VALUES(7401),(7402),(9);
      CREATE TABLE ticket_command_outbox(id TEXT, organization_id INTEGER, event_id INTEGER,
        status TEXT, notification_token TEXT, notification_lease_until TEXT,
        notification_completed_at TEXT, notification_attempts INTEGER);
      CREATE TABLE ticket_notification_candidates(outbox_id TEXT,state TEXT);
      CREATE TABLE ticket_notifications(organization_id INTEGER,outbox_id TEXT,event_id INTEGER);
      INSERT INTO ticket_command_outbox VALUES
        ('control',9,9,'processing','private-claim',datetime('now','-1 minute'),NULL,1),
        ('other',7402,45,'processing','private-claim',datetime('now','-1 minute'),NULL,2);
      ${seed}
      PRAGMA query_only=ON;`);
    const fake = async (url, opts) => {
      const path = url.slice(base.length);
      calls.push({ url, path, opts });
      const service = path.startsWith(P) ? 'pages' : path.startsWith(W) ? 'worker' : 'd1';
      if (path === deny || opts.headers.Authorization !== 'Bearer fake-' + service)
        return new Response('private-denied', { status: 403 });
      let body;
      if (path === D + '/query') {
        const { sql, params } = JSON.parse(opts.body);
        const row = db.prepare(sql).get({ '?1': params[0] });
        body = { result: [{ success: true, meta: { ...meta, ...extra }, results: [{ ...row, ignored: 'private-field' }] }] };
      } else {
        body = structuredClone(routes[path]);
      }
      alter(path, body, calls);
      return Response.json({ success: true, ...body });
    };
    const report = await run({ ...env, ...credentials }, fake);
    for (const {url, path, opts} of calls) {
      assert.equal(url, base + path);
      assert.ok(Object.hasOwn(routes, path) || path === D + '/query', path);
      assert.equal(opts.redirect, 'error');
      if (path !== D + '/query') {
        assert.equal(opts.method, 'GET');
        assert.equal(opts.body, undefined);
      } else {
        assert.equal(opts.method, 'POST');
        const {sql,params} = JSON.parse(opts.body);
        assert.match(sql, /^SELECT\s/);
        assert.doesNotMatch(sql, /;|\b(INSERT|UPDATE|DELETE|REPLACE|DROP|ALTER|CREATE|PRAGMA|ATTACH)\b/i);
        assert.deepEqual(params, ['7401']);
      }
    }
    assert.doesNotMatch(JSON.stringify(report), /private|fake-|approval|receipt|token|https?:|740[12]/i);
    return { report, paths: calls.map(c => c.path) };
  } finally { db.close(); }
}

test('#337 empty organization still inventories both Pages pages, Worker and primary with three readers', async () => {
  const {report, paths} = await simulate();
  assert.equal(report.status, 'NO_PENDING', JSON.stringify(report));
  assert.equal(report.complete, true);
  assert.equal(report.pages.previous, 24);
  assert.equal(report.pages.previews, 1);
  assert.equal(report.pages.aliases, 24);
  assert.equal(report.pages.routingProofRequired, true);
  assert.equal(report.worker.drainProofRequired, true);
  assert.equal(report.worker.versions[0].consumer, 'off');
  assert.equal(report.worker.versions[0].admission, 'unknown');
  assert.equal(report.worker.schedules, 0);
  assert.equal(report.d1.outstanding, 0);
  assert.equal(paths.filter(p => p === D + '/query').length, 1);
});

test('#337 SQLite aggregates expired, live, inconsistent and queued records without claiming any', async () => {
  const {report,paths} = await simulate({ seed: `
    INSERT INTO ticket_command_outbox VALUES
      ('a',7401,51,'processing','private-claim',datetime('now','-1 minute'),NULL,1),
      ('b',7401,52,'processing','private-claim',datetime('now','+1 hour'),NULL,1),
      ('c',7401,53,'processing',NULL,NULL,NULL,0),('d',7401,54,'failed',NULL,NULL,NULL,1),
      ('e',7401,55,'delivered',NULL,NULL,datetime('now'),1);
    INSERT INTO ticket_notification_candidates VALUES('a','pending'),('d','pending');
    INSERT INTO ticket_notifications VALUES(7401,'b',52);` });
  assert.equal(report.status, 'PENDING_REVIEW_ONLY', JSON.stringify(report));
  assert.deepEqual(report.d1, { primary:true, rowsWritten:0, outstanding:4, processing:3, live:1,
    expired:1, inconsistent:1, pending_candidate:2, with_notice:1 });
  assert.equal(paths.at(-1), D + '/query');
  assert.equal(paths.filter(p => p === D + '/query').length, 1);
});

test('#337 refuses reruns, drift, other modes, control organizations and improper credentials before HTTP', async () => {
  for (const change of [{GITHUB_RUN_ATTEMPT:'2'}, {GITHUB_WORKFLOW_SHA:product}, {VALIDATED_RELEASE_SHA:control},
    {MODE:'run'}, {MODE:'closure'}, {GITHUB_ACTOR:'other'}, {GITHUB_REF:'refs/heads/feature'}, {RUNNER_DEBUG:'1'},
    {MAONO_PAGES_WINDOW_OWNER:'other'}, {CONFIRMATION:''}, {MAONO_337_WORKER_READ_TOKEN:''},
    {MAONO_337_D1_READ_TOKEN:'fake-pages'}, {CLOUDFLARE_API_TOKEN:'fake-write'}, {MAONO_ACCEPTANCE_CC07_WORKER_TOKEN:'fake-editor'},
    ...['6','9','10','19','20','0','7401 OR 1=1'].map(ORG_ID => ({ORG_ID}))]) {
    const requests = [];
    const report = await run({...env,...change}, (...args) => requests.push(args));
    assert.equal(report.complete, false);
    assert.equal(requests.length, 0);
  }
});

test('#337 no fallback to Editor or a second credential after 403', async () => {
  for (const deny of [P, W + '/versions/v1', D + '/query']) {
    const {report,paths} = await simulate({deny});
    assert.equal(report.reason, 'ACCESS_DENIED');
    assert.equal(paths.at(-1), deny);
    assert.equal(paths.filter(p => p === deny).length, 1);
  }
  const {report} = await simulate({credentials:{MAONO_337_WORKER_READ_TOKEN:'fake-d1',MAONO_337_D1_READ_TOKEN:'fake-worker'}});
  assert.equal(report.reason, 'ACCESS_DENIED');
  assert.equal(report.stage, 'worker');
});

test('#337 rejects replicas, unknown metadata, SQL errors, missing organization and database mismatch', async () => {
  for (const extra of [{served_by_primary:false},{served_by_primary:undefined},{changed_db:true},{rows_written:1},{changes:1}]) {
    const {report} = await simulate({extra});
    assert.equal(report.reason, 'PRIMARY_READ_UNCONFIRMED');
    assert.equal(report.d1, undefined);
  }
  const {report} = await simulate({alter(path,body) { if (path === D + '/query') body.result[0].success = false; }});
  assert.equal(report.reason, 'D1_RESULT');
  assert.equal((await simulate({seed:'DELETE FROM organizations WHERE id=7401;'})).report.reason, 'ORG_UNCONFIRMED');
  const mismatch = await simulate({alter(path,body) { if (path === D) body.result.uuid = 'wrong'; }});
  assert.equal(mismatch.report.reason, 'D1_IDENTITY');
  assert.ok(!mismatch.paths.includes(D + '/query'));
});

test('#337 does not follow Pages addresses or trust unstable inventories, split changes or arbitrary version paths', async () => {
  for (const alter of [
    (p,b) => { if (p === P) b.result.canonical_deployment.deployment_trigger.metadata.commit_hash = control; },
    (p,b) => { if (p.includes('/deployments?page=2')) b.result[0].id = canonical.id; },
    (p,b) => { if (p.includes('/domains?')) delete b.result_info; },
    (p,b) => { if (p === W + '/deployments') b.result.deployments[0].versions[0].version_id = '../settings'; },
    (p,b,calls) => { if (p === W + '/deployments' && calls.some(c => c.path.endsWith('/schedules'))) b.result.deployments[0].id = 'changed'; },
    p => { if (p === W + '/schedules') throw new Error('private-error'); },
  ]) {
    const {report,paths} = await simulate({alter});
    assert.equal(report.complete, false);
    assert.equal(report.status, 'INCONCLUSIVE');
    assert.ok(!paths.includes(D + '/query'));
  }
});

test('#337 empty counts cannot certify suspension with aliases, opaque configuration, a split or an active schedule', async () => {
  const {report} = await simulate({alter(path, body) {
    if (path === W + '/deployments') body.result.deployments[0].versions = [
      {version_id:'v1', percentage:95}, {version_id:'v2', percentage:5},
    ];
    if (path === W + '/schedules') body.result.schedules = [{cron:'* * * * *'}];
    if (path === P + '/deployments?page=2&per_page=25') body.result[0].uses_functions = true;
  }});
  assert.equal(report.status,'NO_PENDING');
  assert.equal(report.reviewRequired,true);
  assert.equal(report.pages.previewSharesD1,null);
  assert.equal(report.pages.otherFunctions,1);
  assert.equal(report.pages.unknownFunctions,24);
  assert.equal(report.worker.schedules,1);
  assert.deepEqual(report.worker.versions.map(v=>v.consumer),['off','on']);
});
