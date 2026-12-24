import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {main} from '../scripts/acceptance/operator.mjs';
import {publicManifest} from '../scripts/acceptance/registry.mjs';
import {parseArgs} from '../scripts/acceptance/production-acceptance-lib.mjs';

const suite='central-350-pilot';
const uuid=n=>'00000000-0000-4000-a000-'+String(n).padStart(12,'0');
const product='a'.repeat(40);
const control='b'.repeat(40);
const start=2_000_000_000;
const plan={productSha:product,pagesDeployment:uuid(1),generation:4,
  policy:{managerId:1,recipientId:2,start,end:start+1800,acceptNew:false,createKey:uuid(2),ticketKey:uuid(3),
    createHash:'a'.repeat(64),ticketHash:'b'.repeat(64)},
  worker:{offVersion:uuid(4),onVersion:uuid(5),offDeployment:uuid(6),offEtag:'c'.repeat(64),
    onEtag:'d'.repeat(64),codeSha256:'e'.repeat(64)}};
const confirmations={preflight:'PREPARE_PRODUCTION_ACCEPTANCE',run:'RUN_PRODUCTION_ACCEPTANCE',
  closure:'RESTORE_PRODUCTION_ACCEPTANCE_SAFE_STATE'};
const args=(mode,path='report.json')=>['--suite',suite,'--mode',mode,'--organization-id','new',
  '--expected-commit',product,'--report',path];
const baseline={generation:4,baseline:9};
const reads=['preflight','checkBaseline','check'];
const closing=['close','logout','cleanup','restore'];
async function lab(t) {
  const dir=await mkdtemp(join(tmpdir(),'qa-350-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  let receipt='',n=0;
  return async(mode,override={},faults=[])=>{
    const path=join(dir,++n+'.json');
    const env={GITHUB_ACTIONS:'true',GITHUB_REPOSITORY:'matheusapc22/maono_kepler_v1',GITHUB_REF:'refs/heads/main',
      GITHUB_EVENT_NAME:'workflow_dispatch',GITHUB_ACTOR:'matheusapc22',GITHUB_TRIGGERING_ACTOR:'matheusapc22',
      GITHUB_WORKFLOW_REF:'matheusapc22/maono_kepler_v1/.github/workflows/production-acceptance-operator.yml@refs/heads/main',
      GITHUB_JOB:'central-350',GITHUB_SHA:control,GITHUB_WORKFLOW_SHA:control,GITHUB_RUN_ATTEMPT:'1',MODE:mode,
      CONFIRMATION:confirmations[mode],SUITE:suite,VALIDATED_RELEASE_SHA:product,ORG_ID:'new',
      MAONO_350_PLAN_JSON:JSON.stringify(plan),MAONO_350_PAGES_TOKEN:'token-pages',MAONO_350_EDGE_TOKEN:'token-edge',
      MAONO_350_WORKER_TOKEN:'token-worker',MAONO_350_D1_READ_TOKEN:'token-reader',
      MAONO_350_D1_CONTROL_TOKEN:mode==='preflight'?'':'token-gate',
      ...(mode==='run'?{CENTRAL350_RECEIPT:receipt,MAONO_350_RECIPIENT_JSON:'private-recipient'}:{}),...override};
    const calls=[];
    const steps=map=>Object.fromEntries(Object.entries(map).map(([name,result])=>[name,async value=>{
      calls.push(name==='transition'?value:name);
      if(name==='prepare')assert.equal(JSON.parse(await readFile(path+'.armed.json')).closureRequired,true);
      if(faults.includes(name))throw new Error('token-worker private-recipient');
      return result;
    }]));
    const testAdapters={
      control:steps({preflight:{enabled:0},arm:{scheduledTime:10},open:{},enable:{},
        observe:[{scheduledTime:11,claimed:1,delivered:1},{scheduledTime:12,claimed:0,delivered:0}],close:{enabled:0}}),
      pages:steps({checkBaseline:{deployment:uuid(1),count:1675},prepare:{},transition:{},restore:{propagated:true}}),
      qa:steps({check:baseline,login:{},accepted:{},ready:{organizationId:101},ticket:{ticketId:8},delivered:{},
        pause:{},cleanup:{organizationId:101,paused:true,unresolved:0},logout:{}}),
    };
    const code=await main(args(mode,path),env,{now:()=>start*1000,testAdapters,log:()=>{},
      fetchImpl:async()=>assert.fail('unexpected network')});
    const raw=await readFile(path,'utf8');
    assert.doesNotMatch(raw,/token-|private-recipient|00000000-0000-4000-a000-000000000002/);
    const report=JSON.parse(raw);
    if(report.receipt)receipt=report.receipt;
    return {code,calls,report};
  };
}

test('only the registered Central pilot accepts new without an existing organization',()=>{
  const m=publicManifest(suite);
  assert.equal(m.manualAdministration,true);
  assert.deepEqual(m.requiredProfiles,['recipient']);
  assert.equal(parseArgs(args('preflight')).organizationId,'new');
  assert.throws(()=>parseArgs(args('run').map(k=>k==='new'?'9':k)));
  assert.throws(()=>parseArgs([...args('run'),'--project-slug','other']));
  assert.throws(()=>parseArgs(args('run').map(k=>k===suite?'cc07-notifications':k)));
});

test('dispatcher isolates just this suite from generic secrets and pins both revisions before access',async()=>{
  const wf=await readFile(new URL('../.github/workflows/production-acceptance-operator.yml',import.meta.url),'utf8');
  const jobs=wf.slice(wf.indexOf('  central-350-check:'),wf.indexOf('  browser-setup-smoke:'));
  assert.match(wf,/validate:\n +if: github.event_name == 'workflow_dispatch' && inputs.suite != 'central-350-pilot'/);
  assert.match(jobs,/needs: central-350-check/);
  assert.match(jobs,/environment: production-acceptance/);
  assert.doesNotMatch(jobs.slice(0,jobs.indexOf('Execute only the approved phase')),/secrets[.[]/);
  for(const s of ['refs/heads/main','branches/main','branches/$PRODUCT_BRANCH','review','central350_receipt',
    "secrets[inputs.mode == 'preflight' && 'MAONO_350_PAGES_READ_TOKEN' || 'MAONO_350_PAGES_TOKEN']",
    'RUN_PRODUCTION_ACCEPTANCE','RESTORE_PRODUCTION_ACCEPTANCE_SAFE_STATE','MAONO_350_D1_READ_TOKEN',
    "inputs.mode != 'preflight' && secrets.MAONO_350_D1_CONTROL_TOKEN","inputs.mode == 'run' && secrets.MAONO_350_RECIPIENT_JSON"])
    assert.ok(jobs.includes(s),s);
  assert.doesNotMatch(jobs,/MAONO_ACCEPTANCE_CLOUDFLARE|MIGRATION|CC07_WORKER|QA_CREDENTIALS_JSON|MAONO_337_WORKER_READ_TOKEN/);
});

test('read-only preflight, explicit decision, one reservation sealed before completion, closure in order',async t=>{
  const execute=await lab(t);
  const pre=await execute('preflight');
  assert.deepEqual(pre.calls,reads);
  assert.match(pre.report.receipt,/^[0-9a-f]{64}$/);
  assert.equal(pre.report.complete,false);
  assert.equal(pre.report.writesPerformed,false);
  const result=await execute('run');
  assert.deepEqual(result.calls,[...reads,'login','prepare','arm','accept','open','accepted','sealed','ready','ticket',
    'enable','observe','delivered','pause',...closing]);
  assert.equal(result.code,0);
  assert.equal(result.report.complete,true);
  assert.deepEqual(result.report.cycles.map(r=>r.delivered),[1,0]);
});

test('refuse a stale receipt, extra credentials, another approver, plan drift or Pages reservation',async t=>{
  const execute=await lab(t);
  await execute('preflight');
  for(const overrides of [{CENTRAL350_RECEIPT:''},{MAONO_ACCEPTANCE_QA_CREDENTIALS_JSON:'forbidden'},
    {GITHUB_WORKFLOW_REF:'different-workflow'}, {GITHUB_ACTOR:'x',GITHUB_TRIGGERING_ACTOR:'x'},{MAONO_PAGES_WINDOW_OWNER:'admin'},
    {MAONO_350_PLAN_JSON:JSON.stringify({...plan,worker:{...plan.worker,onVersion:uuid(7)}})},
    {MAONO_350_PLAN_JSON:JSON.stringify({...plan,policy:{...plan.policy,acceptNew:true}})}]){
    const result=await execute('run',overrides);
    assert.equal(result.code,1);
    assert.ok(result.calls.every(k=>reads.includes(k)));
  }
  assert.equal((await execute('preflight',{MAONO_350_D1_CONTROL_TOKEN:'editor'})).code,1);
});

test('failures during mutation still attempt every independent closure and never pass as acceptance',async t=>{
  const execute=await lab(t);
  await execute('preflight');
  for(const fault of ['prepare','transition','accepted','observe','pause','close','logout','cleanup','restore']){
    const result=await execute('run',{},[fault]);
    assert.equal(result.code,1);
    assert.deepEqual(result.calls.slice(-4),closing);
    assert.equal(result.report.complete,false);
    if(fault==='transition')assert.ok(!result.calls.includes('open'));
    if(fault==='close' || fault==='restore')assert.equal(result.report.configurationRestored,false);
  }
});

test('independent closure does not log in, open, re-enroll or claim a successful pilot',async t=>{
  const execute=await lab(t);
  const result=await execute('closure');
  assert.equal(result.code,0);
  assert.deepEqual(result.calls,['close','cleanup','restore']);
  assert.equal(result.report.complete,false);
  assert.equal(result.report.configurationRestored,true);
  assert.equal(result.report.priorSessions,'unconfirmed');
});
