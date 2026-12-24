import { isDeepStrictEqual as equal } from 'node:util';
import {
  assertProduction, cfRequest, CF_ACCOUNT_ID, CF_PROJECT_NAME, fail, PRODUCTION_APP_ORIGIN,
  PRODUCTION_D1_ID, readProduction, retryDeployment, waitCanonical, waitDeployment, waitProductionQuiescent,
} from './production-acceptance-lib.mjs';
import { createEdge350, probeEdge350 } from './central-350-edge.mjs';

const pilot = 'MAONO_CENTRAL_337_PILOT_JSON';
const inbox = 'MAONO_TICKET_NOTIFICATIONS_ENABLED';
const required = {
  MAONO_RUNTIME_ENV:'production', ORGANIZATION_MANAGEMENT_V1:'true', PROJECT_QUOTA_RESERVATION_V1:'true',
  MAONO_TICKET_TRIAGE_ENABLED:'true', MAONO_TICKET_COMMANDS_ENABLED:'true', MAONO_TICKET_SELECTIVE_ACCESS_ENABLED:'true',
  MAONO_TICKET_NOTIFICATION_CONSUMER_ENABLED:'false',
};
const refusal = 'fe2a1f26-5ad9-4300-b023-02f16f5811b2';
const root = '/client/v4/accounts/'+CF_ACCOUNT_ID;
const pages = root+'/pages/projects/'+CF_PROJECT_NAME;
const originalLegacy = '4ebc6a71.'+CF_PROJECT_NAME+'.pages.dev';
const check = (ok, code) => {
  if (!ok) fail('CENTRAL_350_'+code,'Configuração ou publicação da Central não confirmada.');
};
const variable = value => ({type:'plain_text',value:String(value)});

// No dispatch input can select a service or a route. A 302 can forward a PUT
// body to the sink, so validate its immutable version independently of probes.
async function verifyRefusal(token,deps) {
  const get = path => cfRequest(token,root+'/workers/scripts/maono-recusa-cadastro-337'+path,deps);
  const [history,version,domain] = await Promise.all([get('/deployments'),get('/versions/'+refusal),get('/subdomain')]);
  const live = history.deployments?.[0]?.versions;
  check(live?.length===1 && live[0].version_id===refusal && live[0].percentage===100 &&
    version.id===refusal && equal(version.resources?.bindings,[]) &&
    domain.enabled===true && domain.previews_enabled===false,'REFUSAL');
}

export function createPages350(plan,env,manifest,deps={}) {
  const token=env.MAONO_350_PAGES_TOKEN, commit=env.VALIDATED_RELEASE_SHA;
  const edge=deps.edge ?? createEdge350({...deps,token:env.MAONO_350_EDGE_TOKEN,pagesToken:token});
  const names=Object.keys(manifest.managedFlags);
  const policy=plan.policy;
  const vars=phase=>({
    ...Object.fromEntries(names.map(k=>[k, phase==='off' ? (k===inbox ? variable(false) : null) : variable(true)])),
    [pilot]:phase==='off' ? null : variable(JSON.stringify({...policy,acceptNew:phase==='accept'})),
  });
  function phase(bag) {
    check(bag && !Object.hasOwn(bag,'MAONO_TICKET_NOTIFICATION_ACCEPTANCE_JSON') &&
      Object.entries(required).every(([k,v])=>bag[k]?.value===v && bag[k].type==='plain_text'),'PREREQUISITES');
    const state=['off','accept','sealed'].find(name=>Object.entries(vars(name)).every(([k,v])=>
      v===null ? !Object.hasOwn(bag,k) : equal(bag[k],v)));
    check(state,'UNOWNED_FLAGS');
    return state;
  }
  function read(project) {
    assertProduction(project,commit,manifest,{requireBaseline:false});
    const {canonical,raw}=project;
    const host=canonical.id?.slice(0,8)+'.'+CF_PROJECT_NAME+'.pages.dev';
    check(project.baseUrl===PRODUCTION_APP_ORIGIN && canonical.url==='https://'+host &&
      raw.canonical_deployment.d1_databases?.DB?.id===PRODUCTION_D1_ID,'PAGES_ORIGIN');
    return {host,id:canonical.id,configured:phase(raw.deployment_configs.production.env_vars),
      live:phase(raw.canonical_deployment.env_vars)};
  }
  const current=async()=>read(await readProduction(token,manifest,deps));
  const checkSink=()=>verifyRefusal(env.MAONO_350_WORKER_TOKEN,deps);
  const inspect=async host=>edge.inspectCurrent(host,{allowInitial:true});
  async function checkBaseline() {
    const state=await current();
    check(state.live==='off' && state.configured==='off' && state.id===plan.pagesDeployment,'BASELINE');
    await checkSink();
    const {active,digest,ruleVersion,count}=await inspect(state.host);
    return {deployment:state.id,active,digest,ruleVersion,count};
  }
  async function protect(state,previous) {
    await checkSink();
    const proof=await edge.protect(previous,state.host);
    const legacy=previous===state.host ? originalLegacy : previous;
    const probes=await (deps.probe ?? probeEdge350)({...deps,legacy,active:state.host});
    check(probes.propagated && equal(await current(),state),'EDGE_PROPAGATION');
    return {deployment:state.id,ruleVersion:proof.ruleVersion,count:proof.count,propagated:true};
  }
  async function prepare(baseline) {
    check(env.MODE==='run' && equal(baseline,await checkBaseline()),'EDGE_DRIFT');
    return protect(await current(),baseline.active);
  }
  // Move the exception after each successful publication. Never republish a
  // different SHA or mix a configuration from another window into a retry.
  async function publish(from,to) {
    check(to==='off' ? ['run','closure'].includes(env.MODE) : env.MODE==='run','MODE');
    if(to!=='off') deps.budget?.assertAdmission();
    check(equal(await current(),from),'PAGES_DRIFT');
    if(from.configured!==to) {
      await cfRequest(token,pages,{...deps,method:'PATCH',
        body:{deployment_configs:{production:{env_vars:vars(to)}}}});
      check(equal(await current(),{...from,configured:to}),'PAGES_PATCH');
    }
    if(from.live===to) return {...from,configured:to};
    if(to!=='off') deps.budget?.assertAdmission();
    const next=await retryDeployment(token,from.id,deps);
    check(next.id && next.id!==from.id,'RETRY');
    await waitDeployment(token,next.id,manifest,deps);
    const state=read(await waitCanonical(token,next.id,commit,manifest,{},deps));
    check(state.live===to && state.configured===to,'PAGES_PUBLICATION');
    return state;
  }
  let last;
  async function transition(to) {
    const from=await current();
    check(from.live===from.configured &&
      (to==='accept' && from.live==='off' && from.id===plan.pagesDeployment ||
       to==='sealed' && from.live==='accept' && from.id===last),'ORDER');
    await edge.verify(from.host);
    const next=await publish(from,to);
    last=next.id;
    return protect(next,from.host);
  }
  async function restore() {
    check(env.MODE!=='preflight','MODE');
    const from=read(await waitProductionQuiescent(token,manifest,deps));
    // Resolve a lost rule PATCH or retry response from live state first. If the
    // edge cannot be verified, still remove the pilot configuration.
    let prior, uncertain=false;
    try {
      prior=await inspect(from.host);
      if(prior.active!==from.host) await protect(from,prior.active);
    } catch { uncertain=true; }
    const next=await publish(from,'off');
    check(!uncertain && prior,'EDGE_RESTORE');
    // An interruption before the first rule write is not authority to extend it.
    check(!prior.initial,'EDGE_NOT_INSTALLED');
    return protect(next,from.host);
  }
  return {checkBaseline,prepare,transition,restore};
}
