// Account-level Bulk Redirects. No CLI entry point and no credentials in reports.
// The protected operator owns approval, release identity and the exclusive window.
import { createHash } from 'node:crypto';
import { isDeepStrictEqual as equal } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { CF_ACCOUNT_ID, CF_API_ORIGIN, CF_PROJECT_NAME, PRODUCT_BRANCH, PRODUCTION_D1_ID } from './production-acceptance-lib.mjs';

const root = CF_PROJECT_NAME + '.pages.dev';
const main = 'maps.maonotecnologia.com.br';
const projectId = '2983d51c-bb48-46a7-9b23-f30e0433bfd9';
const sink = 'https://maono-recusa-cadastro-337.matheusapc22.workers.dev/__337/recusa';
const listName = 'maono_337_cadastros_legados';
const listId = '41bd8a18d418461abde39bc7678ac775';
const rulesetId = 'c1b28e6a194a47c7bbb5b2ed7b9cc7a0';
const ruleId = '8a3b37a0316e4c5688babb58e68473cd';
const projectPath = '/pages/projects/' + CF_PROJECT_NAME;
const phase = '/rulesets/phases/http_request_redirect/entrypoint';
const listPath = '/rules/lists/' + listId;
const paths = Object.freeze({add:listPath+'/items',patch:'/rulesets/'+rulesetId+'/rules/'+ruleId});
const original = '97d644d8.' + root;
const baseline = '21516962a9ca341c76c1dd84be959ba035db5b5520826e5d163f7a9a3fb0c638';
function check(ok, reason) {
  if(!ok) {
    const code='CENTRAL_350_EDGE_'+reason;
    throw Object.assign(new Error(code),{code});
  }
}
const stable = v => Array.isArray(v) ? v.map(stable) : v && typeof v === 'object'
  ? Object.fromEntries(Object.keys(v).sort().map(k=>[k,stable(v[k])])) : v;
const digest = v => createHash('sha256').update(JSON.stringify(stable(v))).digest('hex');
function host(h, hashOnly=false) {
  const suffix='.'+root;
  check(typeof h==='string' && h.endsWith(suffix) &&
    (hashOnly ? /^[a-f0-9]{8}$/ : /^[a-z0-9][a-z0-9-]{0,62}$/).test(h.slice(0,-suffix.length)), 'HOST');
  return h;
}

export function edgeItem350(h) {
  return {redirect:{source_url:host(h)+'/',target_url:sink,status_code:302,preserve_query_string:false,
    include_subdomains:false,subpath_matching:true,preserve_path_suffix:false}};
}

// Keep the exact deployed v4 predicate for the three reservation routes. Neither
// /step nor /consult is a reservation. A GET must not be sent to the refusal service.
const path = 'trim(lower(url_decode(http.request.uri.path)), "/")';
const drop = (p,part) => 'trim(strip_prefix('+p+', "'+part+'/"), "/")';
const api = drop(path,'api');
const admin = drop(api,'admin');
const isApi = 'starts_with('+path+', "api/")';
const registrations = 'starts_with('+api+', "admin/") and ('+
  admin+' eq "organizations" or (starts_with('+admin+', "organizations/") and '+drop(admin,'organizations')+' eq "sync-dropbox") or '+
  '(starts_with('+admin+', "organization-management/") and '+drop(admin,'organization-management')+' eq "operations"))';

// Both opening routes, ACL replacement and every command going through mutate().
// Match segments, including noncanonical numeric IDs, without paid regex operators.
// A previous Pages deployment can still change notice preferences or retry a
// delivery. Preserve both GET routes and all unrelated ticket subresources.
// A wildcard can span "/" and would also match e.g. an attachment upload
// named "reopen". Peel complete numeric segments around the anchored suffix.
const numbers = '"/0123456789abcdefxo+-. "';
const resource = 'trim_start('+drop(api,'organizations')+', '+numbers+')';
const beforeId = p => 'trim_end('+p+', '+numbers+')';
const beforeAction = (p,s) => beforeId('strip_suffix('+p+', "/'+s+'")');
const action = s => '(ends_with('+path+', "/'+s+'") and ends_with('+beforeAction(path,s)+', "/tickets"))';
const events = beforeAction(path,'corrections');
const correction = '(ends_with('+path+', "/corrections") and ends_with('+events+', "/events") and ends_with('+
  beforeAction(events,'events')+', "/tickets"))';
const tickets = [
  'starts_with('+api+', "organizations/")',
  'and ((http.request.method eq "POST" and ('+resource+' eq "tickets" or (ends_with('+path+', "/operations") and '+
    'trim(strip_suffix('+resource+', "/operations"), "/") eq "ticket-notifications")))',
  'or (http.request.method eq "PATCH" and '+resource+' eq "ticket-notifications")',
  'or (starts_with('+resource+', "tickets/") and (',
  '(http.request.method eq "POST" and ('+drop(resource,'tickets')+' eq "intake" or '+
    ['reopen','transitions','waits'].map(action).join(' or ')+' or '+correction+'))',
  'or (http.request.method eq "PUT" and '+action('access')+')',
  'or (http.request.method eq "PATCH" and ends_with('+beforeId(path)+', "/tickets")))))',
].join(' ');

export function edgeRule350(active, legacy=false) {
  host(active,true);
  const scope = 'not (lower(http.host) in {"'+main+'" "'+root+'" "'+active+'"}) and http.request.full_uri in $'+listName;
  const post = 'http.request.method eq "POST"';
  const expression = legacy ? post+' and '+scope+' and ('+isApi+' and '+registrations+')'
    : (scope+' and '+isApi+' and (('+post+' and ('+registrations+')) or ('+tickets+'))').replaceAll(', ', ',');
  check(Buffer.byteLength(expression)<=4096,'EXPRESSION_LIMIT');
  return {description:'Maono 337 - suspender cadastros legados',action:'redirect',
    action_parameters:{from_list:{key:'http.request.full_uri',name:listName}},expression,enabled:true};
}

function inspect({ruleset, list, items, inventory, active, next=active}, allowInitial) {
  host(active,true); host(next,true);
  check(ruleset?.id===rulesetId && ruleset.kind==='root' && ruleset.phase==='http_request_redirect' &&
    ruleset.rules?.length===1, 'RULESET');
  const {id,ref,last_updated,version,...definition}=ruleset.rules[0];
  const initial=version==='4';
  check(id===ruleId && ref===ruleId && Number.isFinite(Date.parse(last_updated)) && version===ruleset.version && /^[1-9][0-9]*$/.test(version) &&
    (initial ? allowInitial && active===original : Number(version)>=5) &&
    equal(definition,edgeRule350(active,initial)), 'RULE_DRIFT');
  check(list?.id===listId && list.name===listName && list.kind==='redirect' &&
    [undefined,null,0,1].includes(list.num_referencing_filters) && Array.isArray(items) &&
    list.num_items===items.length && items.length>=1675 && items.length<=10000,'LIST');
  const entries=new Map();
  for (const item of items) {
    const r=item?.redirect;
    const name=host(r?.source_url?.slice(0,-1));
    check(!entries.has(name) && equal(r,edgeItem350(name).redirect),'ITEM');
    entries.set(name,r);
  }
  check(Array.isArray(inventory) && inventory.includes(active) && inventory.includes(next) &&
    new Set(inventory).size===inventory.length,'INVENTORY');
  for (const h of inventory) check([active,next].includes(host(h)) || entries.has(h),'UNCOVERED_HOST');
  const hash = () => digest(Object.fromEntries([...entries.values()].map(r=>[r.source_url,r])));
  // An interrupted POST may have appended the outgoing hash under its still-live
  // exception. Never remove a list item, never retry an uncertain write blindly.
  const existing=entries.get(active);
  if(initial) {
    entries.delete(active);
    check(entries.size===1675 && hash()===baseline,'BASELINE');
    if(existing) entries.set(active,existing);
  }
  const before=hash();
  const add=[];
  if (active!==next && !existing) {
    check(entries.size<10000,'LIST_LIMIT');
    const item=edgeItem350(active);
    add.push(item);
    entries.set(active,item.redirect);
  }
  return {initial,active,previous:active,count:items.length,digest:before,ruleVersion:version,propagated:false,
    paths,add,patch:initial || active!==next ? edgeRule350(next) : null,afterDigest:hash()};
}

export function planEdge350(input) { return inspect(input,true); }
export function verifyEdge350(input,{allowInitial=false}={}) {
  const {initial,active,previous,count,digest,ruleVersion,propagated}=inspect({...input,next:input.active},allowInitial);
  return {initial,active,previous,count,digest,ruleVersion,propagated};
}

const id32 = /^[0-9a-f]{32}$/;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
function pagesHost(url) {
  check(typeof url==='string' && /^(?:https:\/\/)?[a-z0-9.-]+\/?$/.test(url),'URL');
  return url.replace(/^https:\/\//,'').replace(/\/$/,'');
}
function assertCanonical(p,next) {
  const d=p?.canonical_deployment;
  const meta=d?.deployment_trigger?.metadata;
  check(p?.name===CF_PROJECT_NAME && p.id===projectId && p.subdomain===root &&
    p.production_branch===PRODUCT_BRANCH && p.deployment_configs?.production?.d1_databases?.DB?.id===PRODUCTION_D1_ID &&
    Array.isArray(p.domains) && equal([...p.domains].sort(),[main,root].sort()) &&
    uuid.test(d?.id) && d.id.slice(0,8)+'.'+root===next && pagesHost(d.url)===next &&
    d.environment==='production' && d.is_skipped===false && d.latest_stage?.name==='deploy' &&
    d.latest_stage.status==='success' && d.uses_functions===true && d.d1_databases?.DB?.id===PRODUCTION_D1_ID &&
    meta?.branch===PRODUCT_BRANCH && meta.commit_dirty===false && /^[a-f0-9]{40}$/.test(meta.commit_hash),
  'CANONICAL');
  return {id:d.id,commit:meta.commit_hash};
}

function inventoryFor(deployments,canonical,active,next,items) {
  const seen=new Set(), ids=new Set(), live=new Set();
  const prod=[];
  const listed=new Set(items.map(i=>i.redirect?.source_url));
  for(const d of deployments) {
    check(uuid.test(d?.id) && !ids.has(d.id) && ['production','preview'].includes(d.environment),'DEPLOYMENT');
    ids.add(d.id);
    if(d.is_skipped===true || ['failure','canceled'].includes(d.latest_stage?.status)) continue;
    check(d.latest_stage?.name==='deploy' && d.latest_stage.status==='success','CONCURRENT_DEPLOYMENT');
    const h=host(pagesHost(d.url),true);
    check(h===d.id.slice(0,8)+'.'+root && (d.aliases==null || Array.isArray(d.aliases)),'ALIASES');
    if(d.environment==='production') prod.push(h);
    if(h===next) check(d.id===canonical.id && d.deployment_trigger?.metadata?.commit_hash===canonical.commit &&
      d.d1_databases?.DB?.id===PRODUCTION_D1_ID && d.uses_functions===true,'PAGES_DRIFT');
    // Missing or unclassified bindings stay in scope, including preview aliases.
    const bindings=['DB','D1','MAONO_DB'].map(k=>d.d1_databases?.[k]).filter(Boolean);
    const other=bindings.length>0 && bindings.every(b=>uuid.test(b.id??b.database_id) &&
      (b.id??b.database_id)!==PRODUCTION_D1_ID);
    for(const value of [h,...(d.aliases??[]).map(pagesHost)]) {
      if(value===main || value===root) { check(h===next,'DOMAIN'); continue; }
      check(!seen.has(host(value)),'DUPLICATE_HOST');
      seen.add(value);
      if(d.uses_functions!==false && !other) live.add(value);
      else check(!listed.has(value+'/'),'REASSIGNED_HOST');
    }
  }
  check(prod[0]===next && (active===next || prod[1]===active),'DEPLOYMENT_ORDER');
  return [...live].sort();
}

// Only a list append followed by a PATCH of our existing individual rule is
// permitted. The account ruleset is never replaced. An ambiguous response is
// terminal; the operator must read back the actual state before another decision.
export function createEdge350({token,pagesToken=token,fetchImpl=fetch,sleep=delay,budget}) {
  check([token,pagesToken].every(t=>typeof t==='string' && t.trim()),'AUTH');
  function reader() {
    const deadline = AbortSignal.timeout(180000);
    async function request(route,method='GET',body) {
      const pages=route.startsWith(projectPath);
      check(method==='GET' || (method==='POST' && route===paths.add) ||
        (method==='PATCH' && route===paths.patch),'METHOD');
      const url=CF_API_ORIGIN+'/client/v4/accounts/'+CF_ACCOUNT_ID+route;
      try {
        const response=await fetchImpl(url,{method,redirect:'error',credentials:'omit',
          signal:AbortSignal.any([deadline,AbortSignal.timeout(budget?.requestTimeoutMs(15000)??15000)]),
          headers:{Authorization:'Bearer '+(pages?pagesToken:token),Accept:'application/json',
            ...(body?{'Content-Type':'application/json'}:{})},
          ...(body?{body:JSON.stringify(body)}:{})});
        const data=await response.json();
        budget?.assertActive?.();
        check(response.ok && data?.success===true && !data.errors?.length && data.result!=null,'RESPONSE');
        return data;
      } catch { throw new Error(method==='GET'?'CENTRAL_350_EDGE_READ':'CENTRAL_350_EDGE_WRITE_UNCONFIRMED'); }
    }
    const get=async route=>(await request(route)).result;
    async function pages() {
      const page=async n=>request(projectPath+'/deployments?page='+n+'&per_page=100');
      const first=await page(1);
      const {total_pages:total,total_count:count}=first.result_info??{};
      check(Number.isSafeInteger(total) && total>=1 && total<=400,'PAGE_COUNT');
      const rows=[];
      for(let i=1;i<=total;i+=4) {
        const batch=await Promise.all(Array.from({length:Math.min(4,total-i+1)},(_,k)=>i+k===1?first:page(i+k)));
        for(const [k,{result,result_info:info}] of batch.entries()) {
          check(info?.page===i+k && info.total_pages===total && info.total_count===count &&
            Array.isArray(result) && result.length>0,'PAGINATION');
          rows.push(...result);
        }
      }
      check(count==null || rows.length===count,'INCOMPLETE');
      return rows;
    }
    async function listItems() {
      const seen=new Set(),items=[];
      let cursor='';
      for(;;) {
        const response=await request(paths.add+'?per_page=500'+(cursor?'&cursor='+encodeURIComponent(cursor):''));
        check(Array.isArray(response.result),'ITEMS');
        items.push(...response.result);
        cursor=response.result_info?.cursors?.after;
        if(!cursor) return items;
        check(typeof cursor==='string' && !seen.has(cursor) && seen.size<50 && response.result.length,'CURSOR');
        seen.add(cursor);
      }
    }
    async function snapshot(active,next) {
      host(active,true); host(next,true);
      const canonical=assertCanonical(await get(projectPath),next);
      const [deployments,ruleset,list,items,domain]=await Promise.all([
        pages(),get(phase),get(listPath),listItems(),get(projectPath+'/domains/'+main)]);
      check(domain?.name===main && domain.status==='active','DOMAIN');
      const inventory=inventoryFor(deployments,canonical,active,next,items);
      const state={ruleset,list,items,inventory,active,next,canonical};
      await unchanged(state);
      return state;
    }
    async function unchanged({next,canonical,ruleset,list}) {
      const [p,r,l]=await Promise.all([get(projectPath),get(phase),get(listPath)]);
      check(equal(assertCanonical(p,next),canonical) && equal(r,ruleset) && equal(l,list),'SNAPSHOT_DRIFT');
    }
    async function append(add) {
      const {operation_id:id}=(await request(paths.add,'POST',add)).result;
      check(id32.test(id),'OPERATION');
      for(let n=0;n<30;n++) {
        const op=await get('/rules/lists/bulk_operations/'+id);
        check(op.id===id && ['pending','running','completed'].includes(op.status),'OPERATION');
        if(op.status==='completed') return;
        if(budget?.pause) await budget.pause(1000,sleep); else await sleep(1000);
      }
      throw new Error('CENTRAL_350_EDGE_LIST_UNCONFIRMED');
    }
    return {snapshot,unchanged,append,request,get};
  }
  return {
    async inspectCurrent(next,{allowInitial=false}={}) {
      host(next,true);
      const api=reader();
      const ruleset=await api.get(phase);
      const candidate=ruleset?.rules?.[0]?.expression?.match(/"([a-f0-9]{8}\.maono-kepler-v1\.pages\.dev)"\}/)?.[1];
      // Only use the extracted host after validating the entire live rule and
      // the complete inventory against the canonical publication.
      const state=await api.snapshot(host(candidate,true),next);
      check(equal(ruleset,state.ruleset),'RULE_DRIFT');
      const {active,digest,ruleVersion,count,initial}=inspect(state,allowInitial);
      return {active,digest,ruleVersion,count,initial};
    },
    async verify(active,options) {
      return verifyEdge350(await reader().snapshot(active,active),options);
    },
    async protect(active,next) {
      const api=reader();
      let state=await api.snapshot(active,next);
      const plan=planEdge350(state);
      if(!plan.patch) return verifyEdge350(state);
      if(plan.add.length) {
        await api.unchanged(state);
        await api.append(plan.add);
        const updated=await api.snapshot(active,next);
        check(equal(state.ruleset,updated.ruleset) && equal(state.inventory,updated.inventory) &&
          equal(state.canonical,updated.canonical) && planEdge350(updated).digest===plan.afterDigest,'APPEND_DRIFT');
        state=updated;
      }
      await api.unchanged(state);
      const result=(await api.request(paths.patch,'PATCH',plan.patch)).result;
      check(result.id===rulesetId,'PATCH_UNCONFIRMED');
      const after=await api.snapshot(next,next);
      const proof=verifyEdge350(after);
      check(equal(state.canonical,after.canonical) && equal(state.inventory,after.inventory) &&
        proof.digest===plan.afterDigest && Number(proof.ruleVersion)===Number(plan.ruleVersion)+1,'FINAL_DRIFT');
      return {...proof,previous:active};
    }
  };
}

// Dedicated unauthenticated transport. Never probe a real ticket ID, follow a
// redirect, send a registration payload, invoke /step or trigger synchronization.
export async function probeEdge350({legacy,active,fetchImpl=fetch,sleep=delay,budget}) {
  host(legacy); host(active,true);
  check(legacy!==active,'PROBE_HOST');
  const operations='/api/admin/organization-management/operations';
  const ticket='/api/organizations/0/tickets';
  const notices='/api/organizations/0/ticket-notifications';
  const noticeWrites=[['PATCH',notices],['POST',notices+'/operations']];
  const writes=[['POST',operations],['POST',ticket],['POST',ticket+'/intake'],
    ['PATCH',ticket+'/0'],['PUT',ticket+'/0/access'],
    ...['transitions','reopen','waits','events/0/corrections'].map(s=>['POST',ticket+'/0/'+s])];
  const cases=[
    ...[...writes,...noticeWrites].map(([method,path])=>[legacy,method,path,true]),
    ...noticeWrites.map(([,path])=>[legacy,'GET',path,false]),
    ...[active,main,root].flatMap(h=>[writes[0],writes[1],writes[4],...noticeWrites].map(([m,p])=>[h,m,p,false])),
    [legacy,'GET',operations+'/by-key?key=central-350-invalid',false],
  ];
  const rounds=[];
  async function probe([h,method,path,blocked]) {
    let res;
    try {
      res=await fetchImpl('https://'+h+path,{method,credentials:'omit',redirect:'manual',
        signal:AbortSignal.timeout(budget?.requestTimeoutMs(8000)??8000),headers:{'Cache-Control':'no-cache',Accept:'application/json'}});
      await res.body?.cancel();
      budget?.assertActive?.();
    } catch { throw new Error('CENTRAL_350_EDGE_PROBE_INCONCLUSIVE'); }
    const ray=res.headers.get('cf-ray');
    const location=res.headers.get('location');
    check(/^[a-f0-9]{16}(?:-[A-Z]{3})?$/i.test(ray),'RAY');
    check(location===null || (blocked && res.status===302 && location===sink),'REDIRECT');
    const pass=blocked ? res.status===302 && location===sink
      : location===null && (res.status===401 || (path.startsWith('/api/organizations/0/') && res.status===400));
    return {host:h,method,path,status:res.status,ray,pass};
  }
  for(const wait of [0,15000,15000,15000]) {
    if(wait) { if(budget?.pause) await budget.pause(wait,sleep); else await sleep(wait); }
    const rows=[];
    for(let i=0;i<cases.length;i+=4) rows.push(...await Promise.all(cases.slice(i,i+4).map(probe)));
    if(rows.every(r=>r.pass)) rounds.push(rows);
    else rounds.length=0;
    if(rounds.length===2) return {legacy,active,propagated:true,rounds};
  }
  throw new Error('CENTRAL_350_EDGE_PROPAGATION_INCONCLUSIVE');
}
