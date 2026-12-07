import test from 'node:test';
import assert from 'node:assert/strict';
import { policyFor, storeVersions, inspectWorker } from '../scripts/acceptance/cc07-store-worker-versions.mjs';

const now = Date.parse('2030-01-01T10:00:00.000Z');
const env = {GITHUB_REPOSITORY:'matheusapc22/maono_kepler_v1',GITHUB_ACTOR:'matheusapc22',
  GITHUB_TRIGGERING_ACTOR:'matheusapc22',GITHUB_EVENT_NAME:'workflow_dispatch',GITHUB_RUN_ATTEMPT:'1',
  GITHUB_REF:'refs/heads/main',CC07_CONFIRMATION:'STORE_CC07_VERSIONS_ONLY',CC07_STORE_TOKEN:'fixture',
  CC07_RUN_ID:'11111111-2222-4111-8111-111111111111',CC07_START_AT:'2030-01-01T10:20:00.000Z'};
const baseline = '8c6dbdf0-bf92-4670-a0f9-d128ebf607ad';
const newest = 'ec823160-532f-457c-8e57-fcece9646aaa';
const deployment = 'abababab-0000-4000-8000-222222222222';
const newIds = ['bcbcbcbc-0000-4000-8000-222222222222','cdcdcdcd-0000-4000-8000-222222222222'];
const consumer = 'MAONO_TICKET_NOTIFICATION_CONSUMER_ENABLED';
const optional = (v, f) => f ? f(v) : v;
function provider(opts={}) {
  const reqs = [], bodies = [], versions = new Map(), reports = [];
  let last = opts.latest || newest;
  const fetcher = async (url,init) => {
    const parsed = new URL(url);
    assert.equal(parsed.origin,'https://api.cloudflare.com');
    const p = parsed.pathname.split('/maono-ticket-notifications')[1] + parsed.search;
    reqs.push([init.method,p]);
    let result;
    if (p === '/deployments') result = {deployments:[{id: deployment,
      versions:[{version_id:baseline, percentage:100}]}]};
    if (p === '/schedules') result = {schedules:opts.cron || []};
    if (p === '/subdomain') result = {enabled:false,previews_enabled:!!opts.preview};
    if (p === '/versions?page=1&per_page=1') result = {items:[{id:last}]};
    if (p === '/versions/' + baseline) result = {id:baseline,resources:{bindings:[
      {name:consumer,type:'plain_text',text: opts.alreadyOn ? 'true' : 'false'}]}};
    if (p === '/versions' && init.method === 'POST') {
      assert.equal(init.redirect,'error');
      const metadata = JSON.parse(init.body.get('metadata'));
      assert.equal(metadata.main_module,'ticket-notifications.js');
      const module = await init.body.get(metadata.main_module).text();
      bodies.push({metadata,module});
      if (opts.lost) throw new Error('response not observed');
      const id = newIds[bodies.length - 1];
      last = id;
      const r = {id,resources:{bindings:metadata.bindings,script:{handlers:['scheduled'],etag:'a'.repeat(64)},
        script_runtime:{compatibility_date:metadata.compatibility_date}}};
      versions.set(id,optional(r,opts.version));
      result = {id};
    }
    if (p.startsWith('/versions/') && versions.has(p.slice(10))) result = versions.get(p.slice(10));
    assert.ok(result, `unexpected API route: ${p}`);
    return {ok:true,json:async()=>({success:true,result})};
  };
  return {reqs,bodies,reports,run: (override={}) => storeVersions({env:{...env,...override},bundle:Buffer.from('test fixture'),
    fetcher,now:()=>now,report:x=>reports.push(x)})};
}
test('produces a bounded, canonical #20 policy', () => {
  const p=policyFor(env,now);
  assert.deepEqual([p.organizationId,p.managerId,p.maxEvents,p.maxAttempts,p.batchSize],[20,14,3,15,3]);
  assert.equal(Date.parse(p.endAt)-Date.parse(p.startAt),210*60_000);
});
for(const bad of [{GITHUB_RUN_ATTEMPT:'2'},{GITHUB_TRIGGERING_ACTOR:'other'},{GITHUB_EVENT_NAME:'pull_request'},
  {GITHUB_REF:'refs/heads/feature'},{CC07_CONFIRMATION:'RUN_PRODUCTION_ACCEPTANCE'},{CC07_RUN_ID:'../../other'},
  {CC07_START_AT:'2030-01-01T10:00:00.000Z'}, {CC07_START_AT:'2030-01-03T10:30:00.000Z'}]){
  test('rejects changed input '+Object.keys(bad)[0],async()=>{
    const p=provider();await assert.rejects(p.run(bad));assert.equal(p.reqs.length,0);
  });
}
test('only POSTs versions, reuses bundle and preserves deployment/cron',async()=>{
  const p=provider(), result=await p.run();
  assert.equal(result.offVersion,newIds[0]);assert.equal(result.onVersion,newIds[1]);assert.equal(result.activated,false);
  assert.equal(result.activeDeployment,deployment);assert.equal(result.cronCount,0);
  assert.deepEqual(p.reqs.filter(([m])=>m!=='GET'),[['POST','/versions'],['POST','/versions']]);
  assert.equal(p.bodies[0].module,p.bodies[1].module);
  const maps=p.bodies.map(x=>Object.fromEntries(x.metadata.bindings.map(y=>[y.name,y])));
  assert.deepEqual(maps.map(x=>x[consumer].text),['false','true']);
  delete maps[0][consumer];delete maps[1][consumer];assert.deepEqual(maps[0],maps[1]);
  assert.equal(p.reports.length,2);
});
for(const opts of [{cron:[{cron:'* * * * *'}]},{preview:true},{latest:newIds[0]},{alreadyOn:true}]){
  test('leaves Worker unchanged if '+Object.keys(opts)[0],async()=>{
    const p=provider(opts);await assert.rejects(p.run(),/CC07_STORE_BASELINE/);assert.equal(p.bodies.length,0);
  });
}
test('does not retry uncertain upload',async()=>{
  const p=provider({lost:true});await assert.rejects(p.run(),/OUTCOME_UNKNOWN/);assert.equal(p.bodies.length,1);
});
test('does not upload ON when OFF readback is not schedule-only',async()=>{
  const p=provider({version:v=>{v.resources.script.handlers=['fetch'];return v;}});
  await assert.rejects(p.run(),/READBACK_INVALID/);assert.equal(p.bodies.length,1);
});
test('never falls back to another credential',async()=>{
  const p=provider();await assert.rejects(p.run({CC07_STORE_TOKEN:''}),/CREDENTIAL/);assert.equal(p.reqs.length,0);
});

test('diagnóstico examina todas as leituras e nunca faz POST nem imprime corpo/segredo',async()=>{
  const calls=[], logs=[];
  const env2={...env,CC07_CONFIRMATION:'INSPECT_CC07_WORKER_ONLY',CC07_START_AT:''};
  await assert.rejects(inspectWorker({env:env2,report:x=>logs.push(x),fetcher:async(url,{method,redirect})=>{
    const p=new URL(url).pathname;calls.push(method);assert.equal(redirect,'error');
    if(p.endsWith('/deployments'))return {ok:false,status:403,json:()=>{throw Error('secreto externo')}};
    if(p.endsWith('/subdomain'))return {ok:true,status:200,json:async()=>({success:false,secret:'secreto externo'})};
    if(p.endsWith('/schedules'))return {ok:true,status:200,json:async()=>({success:true,result:{schedules:[]}})};
    return {ok:true,status:200,json:async()=>{throw Error('secreto externo')}};
  }}),/DIAGNOSTIC_FAILED/);
  assert.deepEqual(calls,Array(5).fill('GET'));
  assert.ok(logs.some(x=>x.endpoint==='deployments'&&x.status===403));
  assert.ok(logs.some(x=>x.endpoint==='subdomain'&&x.reason==='unexpectedEnvelope'));
  assert.ok(logs.some(x=>x.endpoint==='schedules'&&x.reason==='verified'));
  assert.ok(!JSON.stringify(logs).includes('secreto externo'));
});
test('modo diagnóstico exige autorização própria e mantém proteção',async()=>{
  for(const e of [env,{...env,CC07_CONFIRMATION:'INSPECT_CC07_WORKER_ONLY',GITHUB_RUN_ATTEMPT:'2'}]){
    await assert.rejects(inspectWorker({env:e,fetcher:()=>assert.fail('sem chamadas')}),/CONTEXT_DENIED/);
  }
});
