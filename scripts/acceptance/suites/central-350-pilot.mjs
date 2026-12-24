import { createHash } from 'node:crypto';
import { createExecutionBudget } from '../execution-budget.mjs';
import { initialReport, writeReport, fail } from '../production-acceptance-lib.mjs';
import { createCentral350Control } from '../central-350-control.mjs';
import { createPages350 } from '../central-350-pages.mjs';
import { createEvidence350 } from '../central-350-evidence.mjs';

const id='central-350-pilot';
const flags=['ONBOARDING_ENABLED','NOTIFICATION_AUTO_ACTIVATE_ENABLED','NOTIFICATION_EPOCH_FENCE_ENABLED','NOTIFICATIONS_ENABLED'];
export const manifest={
  id, version:1, description:'Uma organização Cliente nova, um chamado e um aviso no aplicativo.',
  mutationMode:'controlled_mutation', mutationBudgetMs:30*60_000, manualAdministration:true,
  requiresBrowser:false, requiresApprovedIdentities:true, requiresGlobalWindow:true,
  requiredProfiles:['recipient'], requiredPermissions:{recipient:['ticket.view']},
  managedFlags:Object.fromEntries(flags.map(k=>['MAONO_TICKET_'+k,{requiredBefore:false,activeValue:true,safeValue:false}])),
  prerequisites:['MAONO_CENTRAL_337_PILOT_JSON ausente antes e depois da janela',
    'D1 fechado, Worker desligado sem cron, versões imutáveis revisadas e gerente QA em sessão própria'],
  cases:['legacy-routes','scheduled-off','new-customer','one-in-app','recipient-pause'],
  cleanup:{organization:'pause-exact-qa',worker:'restore-off-no-cron',gate:'close-by-generation',
    pages:'restore-absent-bindings-and-off',edge:'retain-protection-move-exception'},
};
const check=(ok,code)=>{if(!ok) fail('CENTRAL_350_'+code,'Janela protegida da Central recusada.');};
const keys=(obj,list)=>obj && typeof obj==='object' && !Array.isArray(obj) &&
  Object.keys(obj).length===list.length && list.every(k=>Object.hasOwn(obj,k));
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const codes={preflight:'PREPARE_PRODUCTION_ACCEPTANCE',run:'RUN_PRODUCTION_ACCEPTANCE',closure:'RESTORE_PRODUCTION_ACCEPTANCE_SAFE_STATE'};

function protectedPlan(options,env) {
  const mode=options.mode;
  check(options.suite===id && env.SUITE===id && mode===env.MODE && Object.hasOwn(codes,mode) &&
    env.CONFIRMATION===codes[mode] && options.organizationId==='new' && env.ORG_ID==='new' &&
    env.GITHUB_JOB==='central-350' && env.GITHUB_WORKFLOW_SHA===env.GITHUB_SHA &&
    env.GITHUB_WORKFLOW_REF===env.GITHUB_REPOSITORY+'/.github/workflows/production-acceptance-operator.yml@refs/heads/main' &&
    /^[a-f0-9]{40}$/.test(env.GITHUB_SHA) && env.GITHUB_TRIGGERING_ACTOR===env.GITHUB_ACTOR &&
    !env.MAONO_PAGES_WINDOW_OWNER && env.RUNNER_DEBUG!=='1','CONTEXT');
  const secrets=[env.MAONO_350_PAGES_TOKEN,env.MAONO_350_EDGE_TOKEN,env.MAONO_350_WORKER_TOKEN,env.MAONO_350_D1_READ_TOKEN];
  if(mode!=='preflight') secrets.push(env.MAONO_350_D1_CONTROL_TOKEN);
  check(secrets.every(v=>v && v.trim()===v) && new Set(secrets).size===secrets.length &&
    !env.MAONO_ACCEPTANCE_QA_CREDENTIALS_JSON && (mode==='run' ? Boolean(env.MAONO_350_RECIPIENT_JSON) :
    !env.MAONO_350_RECIPIENT_JSON && !env.CENTRAL350_RECEIPT),'SECRETS');
  const plan=JSON.parse(env.MAONO_350_PLAN_JSON);
  check(keys(plan,['productSha','pagesDeployment','generation','policy','worker']) &&
    keys(plan.worker,['offVersion','onVersion','offDeployment','offEtag','onEtag','codeSha256']) &&
    /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(plan.pagesDeployment) &&
    plan.productSha===options.expectedCommit && plan.productSha===env.VALIDATED_RELEASE_SHA,'PLAN');
  return plan;
}

export async function runProtected(options,env,runtime={}) {
  const {mode,reportPath}=options;
  const report=initialReport({suite:id,mode,product:options.expectedCommit,control:env.GITHUB_SHA});
  const now=runtime.now||Date.now;
  const budget=createExecutionBudget(manifest,{now});
  let armed=false,loginStarted=false,interrupted=false,stage='context';
  let control,pages,qa;
  const stop=()=>{interrupted=true;};
  const mark=name=>{stage=name; (runtime.log||console.log)('Central 350 · '+name);};
  const admit=()=>{
    check(!interrupted,'INTERRUPTED');
    budget.assertAdmission();
  };
  const deps={...runtime,budget:Object.assign(Object.create(budget),{assertAdmission:admit})};
  // No network adapter can be selected via the dispatch or a secret.
  const errorCode=e=>/^CENTRAL_350_[A-Z_]{1,48}$/.test(e?.code) ? e.code : 'CENTRAL_350_INCOMPLETE';
  const errors=[];
  async function settle(name,work) {
    try {return await work();}
    catch(e) {errors.push({stage:name,code:errorCode(e)});}
  }
  process.on('SIGINT',stop);
  process.on('SIGTERM',stop);
  try {
    budget.enter('preflight');
    const plan=protectedPlan(options,env);
    control=createCentral350Control(plan,env,deps);
    pages=createPages350(plan,env,manifest,deps);
    qa=createEvidence350(plan,env,deps);
    if(runtime.testAdapters) ({control,pages,qa}=runtime.testAdapters);
    if(mode==='closure') {
      // Another process cannot attest logout or termination of the prior Tail.
      report.priorSessions='unconfirmed';
      armed=true;
    } else {
      mark('baseline');
      const worker=await control.preflight();
      const canonical=await pages.checkBaseline();
      const {generation,baseline}=await qa.check();
      check(generation===plan.generation && now()+180000<plan.policy.end*1000,'BASELINE');
      const receipt=digest([id,manifest.version,env.GITHUB_SHA,plan,worker,canonical,generation,baseline]);
      report.baseline={...canonical,generation,workerOff:worker.enabled===0};
      if(mode==='preflight') {
        report.receipt=receipt;
        report.ok=true;
      } else {
        check(receipt===env.CENTRAL350_RECEIPT,'RECEIPT_CHANGED');
        mark('authenticate-recipient');
        loginStarted=true;
        report.writesPerformed=true; // Login may create a QA session.
        await qa.login();
        budget.enter('activation');
        admit();
        await writeReport(reportPath+'.armed.json',{suite:id,receipt,product:plan.productSha,
          control:env.GITHUB_SHA,configurationRestored:false,closureRequired:true},{budget});
        armed=true;
        mark('protect-legacy');
        report.edge=await pages.prepare(canonical);
        report.cases.push('legacy-routes');
        admit();
        mark('scheduled-off');
        const off=await control.arm();
        report.offCycle=off.scheduledTime;
        report.cases.push('scheduled-off');
        admit();
        mark('publish-admission');
        report.admission=await pages.transition('accept');
        const wait=plan.policy.start*1000-now();
        if(wait>0) await budget.pause(wait,runtime.sleep);
        budget.enter('suite');
        admit();
        await control.open();
        mark('manager-reserve-one-client');
        await qa.accepted();
        admit();
        mark('seal-admission');
        report.sealed=await pages.transition('sealed');
        mark('manager-complete-reservation');
        const {organizationId}=await qa.ready();
        report.organizationId=organizationId;
        report.cases.push('new-customer');
        mark('manager-open-one-ticket');
        const {ticketId}=await qa.ticket();
        report.ticketId=ticketId;
        admit();
        mark('observe-two-cycles');
        await control.enable();
        report.cycles=(await control.observe()).map(({scheduledTime,claimed,delivered})=>({scheduledTime,claimed,delivered}));
        await qa.delivered();
        report.cases.push('one-in-app');
        admit();
        mark('recipient-pause');
        await qa.pause();
        report.cases.push('recipient-pause');
        report.operationalTestsPassed=true;
      }
    }
  } catch(e) {
    errors.push({stage,code:errorCode(e)});
  } finally {
    if(armed || loginStarted) {
      await settle('cleanup-budget',async()=>budget.enter('cleanup'));
      if(armed) {
        report.writesPerformed=true; // May have begun, even if a response was lost.
        mark('close-gate-and-worker');
        report.closed=await settle(stage,()=>control.close());
      }
      if(loginStarted) await settle('logout',()=>qa.logout());
      if(armed) {
        mark('manager-pause-exact-organization');
        report.cleanup=await settle(stage,()=>qa.cleanup());
        report.cleanupComplete=Boolean(report.cleanup && report.cleanup.unresolved===0 &&
          (report.cleanup.organizationId===null || report.cleanup.paused===true) && !errors.some(e=>e.stage==='logout'));
        await settle('restoration-budget',async()=>budget.enter('restoration'));
        mark('restore-pages-and-verify-edge');
        report.restored=await settle(stage,()=>pages.restore());
        report.configurationRestored=Boolean(report.closed && report.restored);
      }
    }
    process.off('SIGINT',stop);
    process.off('SIGTERM',stop);
  }
  if(interrupted) errors.push({stage,code:'CENTRAL_350_INTERRUPTED'});
  report.errors=errors;
  if(mode!=='preflight') {
    report.acceptanceExecuted=mode==='run' && Boolean(report.cycles);
    report.ok=!errors.length && report.configurationRestored===true && report.cleanupComplete===true &&
      (mode==='closure' || report.operationalTestsPassed===true);
    report.complete=mode==='run' && report.ok;
    report.acceptanceIncomplete=!report.complete;
  }
  try {
    budget.enter('report');
    await writeReport(reportPath,report,{budget});
  } catch {return 1;}
  return report.ok ? 0 : 1;
}
