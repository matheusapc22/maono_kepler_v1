import { createHash } from 'node:crypto';
import { readFileSync, appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const ACCOUNT = '09d455fa1cf988b0d9db89987b73eaff';
const ROOT = 'https://api.cloudflare.com/client/v4/accounts/' + ACCOUNT + '/workers/scripts/maono-ticket-notifications';
export const SHA = 'ccb05d3cc3acc7e94a1fccca26b11c5e19719fd9';
const D1 = '5bc4dc32-f3bd-4c92-bbd1-cbda63e467db';
const OFF_BASE = '8c6dbdf0-bf92-4670-a0f9-d128ebf607ad';
const LAST_BASE = 'ec823160-532f-457c-8e57-fcece9646aaa';
const DATE = '2026-09-27';
const ENTRY = 'ticket-notifications.js';
const CONSUMER = 'MAONO_TICKET_NOTIFICATION_CONSUMER_ENABLED';
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const stable = v => Array.isArray(v) ? v.map(stable) : v && typeof v === 'object'
  ? Object.fromEntries(Object.keys(v).sort().map(k => [k, stable(v[k])])) : v;
const equal = (a, b) => JSON.stringify(stable(a)) === JSON.stringify(stable(b));
const require = (ok, code) => { if (!ok) throw new Error(code); };

function assertDispatch(env, confirmation) {
  require(env.GITHUB_REPOSITORY === 'matheusapc22/maono_kepler_v1' &&
    env.GITHUB_ACTOR === 'matheusapc22' && env.GITHUB_TRIGGERING_ACTOR === 'matheusapc22' &&
    env.GITHUB_EVENT_NAME === 'workflow_dispatch' && env.GITHUB_RUN_ATTEMPT === '1' &&
    env.GITHUB_REF === 'refs/heads/main' && env.CC07_CONFIRMATION === confirmation,
  'CC07_STORE_CONTEXT_DENIED');
}

export function policyFor(env, now = Date.now()) {
  assertDispatch(env, 'STORE_CC07_VERSIONS_ONLY');
  require(uuid.test(env.CC07_RUN_ID ?? '') &&
    /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(env.CC07_START_AT ?? ''), 'CC07_STORE_INPUT_INVALID');
  const start = Date.parse(env.CC07_START_AT);
  require(Number.isFinite(start) && new Date(start).toISOString() === env.CC07_START_AT &&
    start >= now + 15 * 60_000 && start <= now + 24 * 60 * 60_000, 'CC07_STORE_WINDOW_INVALID');
  return {runId: env.CC07_RUN_ID, organizationId: 20, managerId: 14, startAt: env.CC07_START_AT,
    endAt: new Date(start + 210 * 60_000).toISOString(), maxEvents: 3, maxAttempts: 15, batchSize: 3};
}

function bindingsFor(p, on) {
  const vars = { MAONO_RUNTIME_ENV: 'production', [CONSUMER]: String(on),
    MAONO_TICKET_SELECTIVE_ACCESS_ENABLED: 'true', MAONO_TICKET_NOTIFICATION_ORGANIZATION_IDS: '20',
    MAONO_TICKET_NOTIFICATION_START_AT: p.startAt, MAONO_TICKET_NOTIFICATION_ACCEPTANCE_JSON: JSON.stringify(p) };
  return [{name:'DB',type:'d1',id:D1},{name:'CF_VERSION_METADATA',type:'version_metadata'},
    ...Object.entries(vars).map(([name,text]) => ({name,type:'plain_text',text}))];
}

function checkVersion(v, id, p, on) {
  const r = v?.resources;
  require(v?.id === id && /^[a-f0-9]{32,64}$/.test(r?.script?.etag ?? '') &&
    equal(r.script.handlers, ['scheduled']) && !r.script.named_handlers?.length &&
    r.script_runtime?.compatibility_date === DATE &&
    equal(r.bindings?.map(({name,type,id,text}) => ({name,type,id,text})).sort((a,b) => a.name.localeCompare(b.name)),
      bindingsFor(p,on).sort((a,b) => a.name.localeCompare(b.name))), 'CC07_STORE_VERSION_READBACK_INVALID');
  return r;
}

const diagnosticPaths = Object.freeze({
  deployments:'/deployments', schedules:'/schedules', subdomain:'/subdomain',
  versions:'/versions?page=1&per_page=1', activeOff:'/versions/' + OFF_BASE
});

function api(fetcher, token, report) {
  return async (path, body) => {
    require(/^\/(?:deployments|schedules|subdomain|versions(?:\?page=1&per_page=1|\/[a-f0-9-]{36})?)$/.test(path) &&
      (body === undefined || path === '/versions'), 'CC07_STORE_ENDPOINT_DENIED');
    const endpoint = Object.keys(diagnosticPaths).find(k => diagnosticPaths[k] === path) ??
      (body ? 'upload' : 'versionReadback');
    const code = body ? 'CC07_STORE_UPLOAD_OUTCOME_UNKNOWN_REVIEW_HISTORY' : 'CC07_STORE_READ_FAILED';
    const fail = (reason, status) => {
      report({endpoint,reason,...(Number.isInteger(status) && status >= 100 && status <= 599 ? {status} : {})});
      throw new Error(code);
    };
    let res, payload;
    try {
      res = await fetcher(ROOT + path,{method:body?'POST':'GET',body,
        headers:{Authorization:'Bearer ' + token},redirect:'error',signal:AbortSignal.timeout(30_000)});
    } catch { fail('transport'); }
    if (!res.ok) fail('http',res.status);
    try { payload = await res.json(); } catch { fail('nonJson',res.status); }
    if (payload?.success !== true || !payload.result || typeof payload.result !== 'object') fail('unexpectedEnvelope',res.status);
    return payload.result;
  };
}

export async function inspectWorker({env, fetcher=fetch, report=()=>{}}) {
  assertDispatch(env,'INSPECT_CC07_WORKER_ONLY');
  require(typeof env.CC07_STORE_TOKEN === 'string' && env.CC07_STORE_TOKEN.length > 0,'CC07_STORE_CREDENTIAL_OR_BUNDLE_MISSING');
  const get = api(fetcher,env.CC07_STORE_TOKEN,report);
  const tests = {
    deployments: d => d.deployments?.[0]?.versions?.length === 1 &&
      d.deployments[0].versions[0].version_id === OFF_BASE && d.deployments[0].versions[0].percentage === 100,
    schedules: d => Array.isArray(d.schedules) && d.schedules.length === 0,
    subdomain: d => d.enabled === false && d.previews_enabled === false,
    versions: d => d.items?.[0]?.id === LAST_BASE,
    activeOff: d => Array.isArray(d.resources?.bindings) &&
      d.resources.bindings.filter(b => b.name === CONSUMER).length === 1 &&
      d.resources.bindings.some(b => b.name === CONSUMER && b.type === 'plain_text' && b.text === 'false'),
  };
  const records = await Promise.all(Object.entries(diagnosticPaths).map(async ([endpoint,path])=>{
    try {
      const result=await get(path);
      const matches=tests[endpoint](result) === true;
      report({endpoint,reason:matches?'verified':'baselineMismatch'});
      return matches;
    } catch {
      return false;
    }
  }));
  require(records.every(Boolean),'CC07_STORE_DIAGNOSTIC_FAILED');
}

export async function storeVersions({env, bundle, fetcher = fetch, now = Date.now, report = () => {}}) {
  const p = policyFor(env, now());
  require(typeof env.CC07_STORE_TOKEN === 'string' && env.CC07_STORE_TOKEN.length > 0 &&
    bundle?.length > 0 && bundle.length <= 256 * 1024, 'CC07_STORE_CREDENTIAL_OR_BUNDLE_MISSING');
  const send = api(fetcher,env.CC07_STORE_TOKEN,report);
  const snapshot = async expectedNewest => {
    const [deployments, schedules, subdomain, versions] = await Promise.all([
      send('/deployments'), send('/schedules'), send('/subdomain'), send('/versions?page=1&per_page=1')
    ]);
    const active = deployments.deployments?.[0];
    require(uuid.test(active?.id ?? '') && active.versions?.length === 1 &&
      active.versions[0].version_id === OFF_BASE && active.versions[0].percentage === 100 &&
      Array.isArray(schedules.schedules) && schedules.schedules.length === 0 &&
      subdomain.enabled === false && subdomain.previews_enabled === false &&
      versions.items?.[0]?.id === expectedNewest, 'CC07_STORE_BASELINE_CHANGED');
    return active.id;
  };
  const first = await snapshot(LAST_BASE);
  const previous = await send('/versions/' + OFF_BASE);
  require(previous.resources?.bindings?.filter(x => x.name === CONSUMER).length === 1 &&
    previous.resources.bindings.some(x => x.name === CONSUMER && x.type === 'plain_text' && x.text === 'false'),
    'CC07_STORE_BASELINE_NOT_OFF');
  const upload = async on => {
    policyFor(env, now()); // Recheck window before each non-retryable mutation.
    const form = new FormData();
    form.set('metadata', JSON.stringify({main_module:ENTRY, compatibility_date:DATE,
      compatibility_flags:[], bindings:bindingsFor(p,on),
      annotations:{'workers/tag':'cc07-' + p.runId + (on ? '-on' : '-off'),
        'workers/commit_sha':SHA,'workers/message':'CC07 #20: upload only, not deployed'}}));
    form.set(ENTRY,new Blob([bundle],{type:'application/javascript+module'}),ENTRY);
    const result = await send('/versions',form);
    require(uuid.test(result.id ?? ''), 'CC07_STORE_UPLOAD_OUTCOME_UNKNOWN_REVIEW_HISTORY');
    report({stored: on ? 'ON' : 'OFF', versionId: result.id});
    const info = checkVersion(await send('/versions/' + result.id),result.id,p,on);
    require(await snapshot(result.id) === first,'CC07_STORE_ACTIVE_DEPLOYMENT_CHANGED');
    return {id:result.id, info};
  };
  const off = await upload(false);
  const on = await upload(true);
  require(off.id !== on.id && off.info.script.etag === on.info.script.etag &&
    equal(off.info.script_runtime,on.info.script_runtime), 'CC07_STORE_PAIR_DRIFT');
  return {policy:p,productSha:SHA,offVersion:off.id,onVersion:on.id,codeEtag:off.info.script.etag,
    bundleSha256:createHash('sha256').update(bundle).digest('hex'),activeDeployment:first,activeVersion:OFF_BASE,
    cronCount:0,activated:false};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv[2] === 'validate') {
      console.log(JSON.stringify(policyFor(process.env)));
    } else if (process.argv[2] === 'inspect') {
      await inspectWorker({env:process.env,report:x=>console.log(JSON.stringify(x))});
    } else if (process.argv[2] === 'store') {
      const out = await storeVersions({env:process.env,bundle:readFileSync(process.argv[3]),
        report: x => console.log(JSON.stringify(x))});
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, '## CC07: versões armazenadas (sem ativação)\n\n```json\n' +
        JSON.stringify(out,null,2) + '\n```\n');
    } else throw new Error('CC07_STORE_MODE_DENIED');
  } catch (err) {
    console.error(/^CC07_STORE_[A-Z_]+$/.test(err?.message ?? '') ? err.message : 'CC07_STORE_INTERNAL_REVIEW_REQUIRED');
    process.exitCode = 1;
  }
}
