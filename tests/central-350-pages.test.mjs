import test from 'node:test';
import assert from 'node:assert/strict';
import { createPages350 } from '../scripts/acceptance/central-350-pages.mjs';
import {
  CF_ACCOUNT_ID, CF_API_ORIGIN, CF_PROJECT_NAME, PRODUCT_BRANCH, PRODUCTION_D1_ID,
} from '../scripts/acceptance/production-acceptance-lib.mjs';

const pilot='MAONO_CENTRAL_337_PILOT_JSON';
const inbox='MAONO_TICKET_NOTIFICATIONS_ENABLED';
const flags=[inbox,'MAONO_TICKET_ONBOARDING_ENABLED','MAONO_TICKET_NOTIFICATION_AUTO_ACTIVATE_ENABLED',
  'MAONO_TICKET_NOTIFICATION_EPOCH_FENCE_ENABLED'];
const manifest={id:'central-350-pilot',managedFlags:Object.fromEntries(flags.map(k=>[k,{}]))};
const text=value=>({type:'plain_text',value:String(value)});
const sha='a'.repeat(40);
const id=n=>String(n).padStart(8,'0')+'-1111-4222-8333-444444444444';
const root=CF_PROJECT_NAME+'.pages.dev';
const host=n=>id(n).slice(0,8)+'.'+root;
const refusal='fe2a1f26-5ad9-4300-b023-02f16f5811b2';

function fixture(t) {
  t.mock.method(globalThis,'fetch',()=>assert.fail('No network'));
  const policy={managerId:1,recipientId:2,createKey:id(21),ticketKey:id(22),
    createHash:'b'.repeat(64),ticketHash:'c'.repeat(64),start:101,end:1701,acceptNew:false};
  const plan={policy,pagesDeployment:id(1)};
  const initial={MAONO_RUNTIME_ENV:text('production'),ORGANIZATION_MANAGEMENT_V1:text(true),
    PROJECT_QUOTA_RESERVATION_V1:text(true), MAONO_TICKET_COMMANDS_ENABLED:text(true),
    MAONO_TICKET_TRIAGE_ENABLED:text(true), MAONO_TICKET_SELECTIVE_ACCESS_ENABLED:text(true),
    MAONO_TICKET_NOTIFICATION_CONSUMER_ENABLED:text(false), [inbox]:text(false),
    MAONO_TICKET_REQUEST_INTAKE_ENABLED:text(true),UNRELATED:{type:'secret_text'}};
  const bindings={DB:{id:PRODUCTION_D1_ID}};
  const configured=structuredClone(initial);
  const deploy=n=>({id:id(n),url:'https://'+host(n),environment:'production',
    deployment_trigger:{metadata:{commit_hash:sha,commit_dirty:false,branch:PRODUCT_BRANCH}},
    latest_stage:{name:'deploy',status:'success'},env_vars:structuredClone(configured),
    d1_databases:structuredClone(bindings),is_skipped:false});
  const state={live:deploy(1),configured,initial,policy,bindings,deployments:1,active:host(1),
    version:3,writes:[],moves:[],probes:[],ready:true,resources:[],traffic:100};
  const json=result=>Response.json({success:true,result});
  const prefix='/client/v4/accounts/'+CF_ACCOUNT_ID;
  const pages=prefix+'/pages/projects/'+CF_PROJECT_NAME;
  const sink=prefix+'/workers/scripts/maono-recusa-cadastro-337';
  const fetchImpl=async(url,req)=>{
    assert.equal(url.origin,CF_API_ORIGIN);
    assert.equal(req.redirect,'error');
    const path=url.pathname;
    if(path.startsWith(sink+'/')) {
      assert.equal(req.headers.Authorization,'Bearer mock-worker');
      assert.equal(req.method,'GET');
      if(path===sink+'/subdomain')return json({enabled:true,previews_enabled:false});
      if(path===sink+'/deployments')return json({deployments:[{versions:[{version_id:refusal,percentage:state.traffic}]}]});
      assert.equal(path,sink+'/versions/'+refusal);
      return json({id:refusal,resources:{bindings:state.resources}});
    }
    assert.equal(req.headers.Authorization,'Bearer mock-pages');
    if(req.method==='PATCH') {
      assert.equal(path,pages);
      const body=JSON.parse(req.body);
      const patch=body.deployment_configs.production.env_vars;
      assert.deepEqual(body,{deployment_configs:{production:{env_vars:patch}}});
      assert.deepEqual(Object.keys(patch).sort(),[pilot,...flags].sort());
      state.writes.push(patch);
      for(const [name,value] of Object.entries(patch)) {
        if(value===null)delete configured[name]; else configured[name]=value;
      }
      if(state.lost==='patch'){state.lost=null;throw Error('lost patch');}
      return json({});
    }
    if(req.method==='POST') {
      assert.equal(path,pages+'/deployments/'+state.live.id+'/retry');
      assert.equal(req.body,undefined);
      state.writes.push(state.live.id);
      state.live=deploy(++state.deployments);
      if(state.lost==='retry'){state.lost=null;throw Error('lost retry');}
      return json(state.live);
    }
    assert.equal(req.method,'GET');
    if(path===pages)return json({name:CF_PROJECT_NAME,subdomain:root,production_branch:PRODUCT_BRANCH,
      deployment_configs:{production:{env_vars:configured,d1_databases:bindings}},canonical_deployment:state.live});
    if(path===pages+'/deployments'){
      assert.equal(url.searchParams.get('env'),'production');
      return json(state.pending ? [state.live,{latest_stage:{status:'active'}}] : [state.live]);
    }
    assert.equal(path,pages+'/deployments/'+state.live.id);
    return json(state.live);
  };
  const edge={
    async inspectCurrent(active){
      assert.equal(active,host(state.deployments));
      if(state.unavailable)throw Error('edge unknown');
      return {active:state.active,ruleVersion:state.version,digest:'d'.repeat(64),count:1675,initial:false};
    },
    async verify(active){assert.equal(active,state.active);state.afterVerify?.();},
    async protect(previous,active){
      assert.equal(previous,state.active);
      assert.equal(active,host(state.deployments));
      state.moves.push([previous,active]);state.active=active;
      return {ruleVersion:++state.version,count:1675+state.moves.length};
    },
  };
  const probe=async({legacy,active})=>{
    assert.equal(active,state.active);
    assert.notEqual(active,legacy);
    state.probes.push([legacy,active]);
    return {propagated:state.ready};
  };
  const make=MODE=>createPages350(plan,{MODE,VALIDATED_RELEASE_SHA:sha,
    MAONO_350_PAGES_TOKEN:'mock-pages',MAONO_350_WORKER_TOKEN:'mock-worker'},
    manifest,{edge,probe,fetchImpl,sleep:()=>assert.fail('unexpected polling')});
  return {state,run:make('run'),read:make('preflight'),close:make('closure')};
}

test('350 Pages preflight reads only, checks both D1 bindings and requires an isolated refusal service',async t=>{
  const {read,state}=fixture(t);
  const baseline=await read.checkBaseline();
  assert.equal(baseline.deployment,id(1));
  await assert.rejects(read.restore(),{code:'CENTRAL_350_MODE'});
  await assert.rejects(read.prepare(baseline),{code:'CENTRAL_350_EDGE_DRIFT'});
  state.resources=[{name:'DB',type:'d1',id:PRODUCTION_D1_ID}];
  await assert.rejects(read.checkBaseline(),{code:'CENTRAL_350_REFUSAL'});
  state.resources=[];state.traffic=99;
  await assert.rejects(read.checkBaseline(),{code:'CENTRAL_350_REFUSAL'});
  state.traffic=100;delete state.live.d1_databases.DB;
  await assert.rejects(read.checkBaseline(),{code:'CENTRAL_350_PAGES_ORIGIN'});
  state.live.d1_databases.DB={id:PRODUCTION_D1_ID};delete state.bindings.DB;
  await assert.rejects(read.checkBaseline(),{code:'PRODUCTION_D1_MISMATCH'});
  assert.deepEqual([state.writes,state.moves,state.probes],[[],[],[]]);
});

test('350 Pages accepts one enrollment, seals it, then restores the exact original flags and shifts each hash',async t=>{
  const {run,state,close}=fixture(t);
  const proof=await run.checkBaseline();
  await run.prepare(proof);
  await assert.rejects(run.transition('sealed'),{code:'CENTRAL_350_ORDER'});
  for(const [phase,n] of [['accept',2],['sealed',3]]) {
    const result=await run.transition(phase);
    assert.equal(result.deployment,id(n));
    assert.equal(result.propagated,true);
    const expected={...state.initial,...Object.fromEntries(flags.map(k=>[k,text(true)])),
      [pilot]:text(JSON.stringify({...state.policy,acceptNew:phase==='accept'}))};
    assert.deepEqual(state.configured,expected);
    assert.deepEqual(state.live.env_vars,expected);
  }
  await assert.rejects(close.transition('accept'),{code:'CENTRAL_350_ORDER'});
  assert.equal((await close.restore()).deployment,id(4));
  assert.deepEqual(state.writes.filter(v=>typeof v==='string'),[id(1),id(2),id(3)]);
  assert.equal(state.writes.length,6);
  assert.deepEqual(state.configured,state.initial);
  assert.deepEqual(state.live.env_vars,state.initial);
  assert.deepEqual(state.moves,[[host(1),host(1)],[host(1),host(2)],[host(2),host(3)],[host(3),host(4)]]);
  assert.deepEqual(state.probes,[['4ebc6a71.'+root,host(1)],...state.moves.slice(1)]);
  assert.equal((await close.restore()).deployment,id(4));
  assert.equal(state.writes.length,6);
});

test('350 Pages blocks drift before any write, including unknown policy, unrelated commit and pending build',async t=>{
  const {run,state,close}=fixture(t);
  const baseline=await run.checkBaseline();
  state.version++;
  await assert.rejects(run.prepare(baseline),{code:'CENTRAL_350_EDGE_DRIFT'});
  state.live.deployment_trigger.metadata.commit_hash='b'.repeat(40);
  await assert.rejects(run.transition('accept'),{code:'PRODUCTION_DEPLOYMENT_MISMATCH'});
  state.live.deployment_trigger.metadata.commit_hash=sha;
  state.pending=true;
  await assert.rejects(run.transition('accept'),{code:'PRODUCTION_DEPLOYMENT_IN_PROGRESS'});
  state.pending=false;
  state.configured[pilot]=text('foreign');
  await assert.rejects(close.restore(),{code:'CENTRAL_350_UNOWNED_FLAGS'});
  delete state.configured[pilot];
  state.afterVerify=()=>{state.live.id=id(9);state.live.url='https://'+host(9);};
  await assert.rejects(run.transition('accept'),{code:'CENTRAL_350_PAGES_DRIFT'});
  assert.deepEqual([state.writes,state.moves],[[],[]]);
});

test('350 Pages requires triage enabled for the authorized opening',async t=>{
  const {read,state}=fixture(t);
  state.configured.MAONO_TICKET_TRIAGE_ENABLED=text(false);
  await assert.rejects(read.checkBaseline(),{code:'CENTRAL_350_PREREQUISITES'});
  assert.deepEqual(state.writes,[]);
});

for (const lost of ['patch','retry']) test('350 Pages restores a lost '+lost+' response from the observed deployment',async t=>{
  const {run,state,close}=fixture(t);
  state.lost=lost;
  await assert.rejects(run.transition('accept'),new RegExp('lost '+lost));
  const result=await close.restore();
  assert.equal(result.propagated,true);
  assert.deepEqual(state.configured,state.initial);
  assert.deepEqual(state.live.env_vars,state.initial);
  assert.equal(state.deployments,lost==='patch'?1:3);
  assert.equal(state.active,host(state.deployments));
});

test('350 Pages rejects failed propagation and closes even when edge evidence is unavailable',async t=>{
  const {run,state,close}=fixture(t);
  state.ready=false;
  await assert.rejects(run.transition('accept'),{code:'CENTRAL_350_EDGE_PROPAGATION'});
  state.unavailable=true;
  await assert.rejects(close.restore(),{code:'CENTRAL_350_EDGE_RESTORE'});
  assert.deepEqual(state.live.env_vars,state.initial);
  assert.deepEqual(state.configured,state.initial);
});
