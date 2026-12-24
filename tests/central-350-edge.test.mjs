import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {CF_ACCOUNT_ID, CF_API_ORIGIN, PRODUCTION_D1_ID} from '../scripts/acceptance/production-acceptance-lib.mjs';
import {edgeRule350,edgeItem350,planEdge350,verifyEdge350,createEdge350,probeEdge350} from '../scripts/acceptance/central-350-edge.mjs';

const root='maono-kepler-v1.pages.dev',main='maps.maonotecnologia.com.br';
const prev='4ebc6a71.'+root, active='97d644d8.'+root, next='abcde123.'+root, alias='old-build.'+root;
const sink='https://maono-recusa-cadastro-337.matheusapc22.workers.dev/__337/recusa';
const listId='41bd8a18d418461abde39bc7678ac775',rid='8a3b37a0316e4c5688babb58e68473cd';
const setId='c1b28e6a194a47c7bbb5b2ed7b9cc7a0';
const stamp='2026-12-24T08:18:51.544647Z';

// Interpret ONLY the small subset in the generated expression. Tests exercise
// the actual PATCH body including grouping, rather than a second routing table.
function decision(expression,hostname,method,url) {
  const t=expression.match(/"[^"]*"|[(),{}]|[^\s(),{}"]+/g);
  const fields={'http.request.method':method,'http.host':hostname,'http.request.uri.path':url.split('?')[0],
    'http.request.full_uri':hostname.toLowerCase(),'$maono_337_cadastros_legados':[hostname.toLowerCase()]};
  const functions={lower:s=>s.toLowerCase(),url_decode:s=>decodeURIComponent(s.replaceAll('+',' ')),
    trim:(s,chars)=>{while(s && chars.includes(s[0])) s=s.slice(1);return functions.trim_end(s,chars);},
    trim_start:(s,chars)=>{while(s && chars.includes(s[0])) s=s.slice(1);return s;},
    trim_end:(s,chars)=>{while(s && chars.includes(s.at(-1))) s=s.slice(0,-1);return s;},
    strip_prefix:(s,p)=>s.startsWith(p)?s.slice(p.length):s,strip_suffix:(s,p)=>s.endsWith(p)?s.slice(0,-p.length):s,
    starts_with:(s,p)=>s.startsWith(p),ends_with:(s,p)=>s.endsWith(p)};
  let i=0;
  const take=x=>t[i]===x && ++i;
  const need=x=>assert.ok(take(x),'Expected '+x+' before '+t[i]);
  function term() {
    if(take('not')) return !term();
    if(take('(')) { const result=or(); need(')'); return result; }
    if(take('{')) { const values=[]; while(!take('}')) values.push(term()); return values; }
    const k=t[i++];
    if(k.startsWith('"')) return JSON.parse(k);
    if(take('(')) {
      const args=[term()]; while(take(',')) args.push(term()); need(')');
      return functions[k](...args);
    }
    assert.ok(Object.hasOwn(fields,k),k); return fields[k];
  }
  function comparison() {
    const a=term();
    if(take('eq')) return a===term();
    if(take('in')) return term().includes(a);
    return a;
  }
  function and() { let v=comparison(); while(take('and')) v=comparison() && v; return v; }
  function or() { let v=and(); while(take('or')) v=and() || v; return v; }
  const result=or(); assert.equal(i,t.length); return result;
}

test('v4 is byte-identical and the account rule protects only the legacy writers and command mutators',()=>{
  const old=edgeRule350(active,true).expression, current=edgeRule350(active).expression;
  assert.equal(createHash('sha256').update(old).digest('hex'),'5252bf277506c2c3fe56e5c103790f0a4be34e1ded70e46949e3e485f5631583');
  assert.ok(Buffer.byteLength(current)<=4096);
  const op='/api/admin/organization-management/operations', ticket='/api/organizations/11/tickets';
  const register=[op,'/api/admin/organizations','/api/admin/organizations/sync-dropbox','/API//admin//organizations/'];
  const notices='/api/organizations/11/ticket-notifications';
  const targets=[['PATCH',notices],['POST',notices+'/operations'],['POST',notices+'//operations/'],
    ['PATCH','/api/organizations//11//ticket-notific%61tions/'],...register.map(p=>['POST',p]),['POST',ticket],['POST',ticket+'//intake/'],
    ['POST','/API//ORGANIZATIONS/0011/%74ICKETS?reduce=true'],['PATCH',ticket+'/13'],
    ['PATCH',ticket+'//013/'],['PUT',ticket+'/13/access'],['PUT',ticket+'/13/%61ccess/'],
    ...['waits','reopen','transitions','events/7/corrections'].map(t=>['POST',ticket+'/13/'+t])];
  for(const [method,path] of targets){
    for(const h of [prev,alias]) {
      assert.equal(decision(current,h,method,path),true,path);
      assert.equal(decision(old,h,method,path),register.includes(path),path);
      assert.equal(decision(current,h,'GET',path),false,path);
    }
    for(const h of [active.toUpperCase(),main,root]) assert.equal(decision(current,h,method,path),false,h);
  }
  for(const [method,path] of [['POST',notices],['PATCH',notices+'/operations'],
    ['POST',notices+'/other/operations'],['PUT',notices],['POST',op+'/123/step'],['POST',op+'/123/consult'],['GET',op+'/by-key'],
    ['POST','/api/admin/organization-management/deletions'],['POST','/api/projects/1/tickets'],
    ['POST',ticket+'/13/messages'],['POST',ticket+'/13/attachments/uploads/reopen'],
    ['POST',ticket+'/13/attachments/uploads/tickets'],['POST','/api/organizations/11/projects/2/tickets'],['PATCH',ticket+'/13/messages/7'],['PATCH',ticket+'/13/attachments/uploads/75'],
    ['PUT',ticket+'/13/labels'],['POST',ticket+'/exports'],['POST',ticket+'/13/changes'],
    ['GET',ticket+'/13/access'],['PUT','/api/organizations/11/ticket-access/groups/13']]) {
    assert.equal(decision(current,prev,method,path),false,path);
  }
});

function fixture() {
  const inventory=[prev,alias,...Array.from({length:1673},(_,i)=>i.toString(16).padStart(8,'0')+'.'+root)];
  const items=inventory.map(h=>edgeItem350(h));
  const list={id:listId,kind:'redirect',name:'maono_337_cadastros_legados',num_items:items.length};
  const ruleset={id:setId,kind:'root',phase:'http_request_redirect',version:'5',
    rules:[{id:rid,ref:rid,version:'5',last_updated:stamp,...edgeRule350(active)}]};
  return {ruleset,list,items,inventory:[active,...inventory],active};
}

test('exact delta, stable recovery after list append, list drift and malformed hosts fail closed',()=>{
  const s=fixture();
  assert.equal(verifyEdge350(s).count,1675);
  s.inventory.unshift(next); s.next=next;
  const plan=planEdge350(s);
  assert.deepEqual(plan.add,[edgeItem350(active)]);assert.deepEqual(plan.patch,edgeRule350(next));
  assert.equal(plan.patch.expression,edgeRule350(active).expression.replace(active,next));
  s.items.push(...plan.add); s.list.num_items++;
  assert.deepEqual(planEdge350(s).add,[]); assert.equal(planEdge350(s).digest,plan.afterDigest);
  assert.throws(()=>planEdge350({...s,active:main}),/HOST/);
  assert.throws(()=>edgeItem350('evil.com/'+prev),/HOST/);
  assert.throws(()=>planEdge350({...s,inventory:[...s.inventory,'new.'+root]}),/UNCOVERED_HOST/);
  assert.throws(()=>planEdge350({...s,items:s.items.slice(1)}),/LIST/);
  s.items[0].redirect.preserve_query_string=true;assert.throws(()=>planEdge350(s),/ITEM/);
  s.items[0]=edgeItem350(alias);assert.throws(()=>planEdge350(s),/ITEM/);
  s.items[0]=edgeItem350(prev);
  s.ruleset.rules[0].enabled=false; assert.throws(()=>planEdge350(s),/RULE_DRIFT/);
  s.ruleset.rules[0].enabled=true;
  s.ruleset.version=s.ruleset.rules[0].version='4'; Object.assign(s.ruleset.rules[0],edgeRule350(active,true));
  assert.throws(()=>verifyEdge350(s),/RULE_DRIFT/);
  assert.throws(()=>planEdge350(s),/BASELINE/); // a lookalike list is not the approved v4
});

function cloud() {
  const {ruleset,list,items,inventory}=fixture();
  const writes=[], operation='d'.repeat(32);
  const production={DB:{id:PRODUCTION_D1_ID}};
  const deploy=(h,i)=>({
    environment:'production',id:h.slice(0,8)+'-2222-4444-aaaa-0123456789ab',url:'https://'+h,
    aliases:i===0?[main]:null,latest_stage:{status:'success',name:'deploy'},uses_functions:true,is_skipped:false,
    d1_databases:production,deployment_trigger:{metadata:{commit_hash:'a'.repeat(40),commit_dirty:false,branch:'mano_kepler_v1'}}
  });
  const deployments=[next,...inventory.filter(x=>x!==alias)].map(deploy);
  deployments[2].aliases=[alias]; delete deployments[2].d1_databases;
  const p={name:'maono-kepler-v1',id:'2983d51c-bb48-46a7-9b23-f30e0433bfd9',production_branch:'mano_kepler_v1',
    canonical_deployment:deployments[0],subdomain:root,domains:[root,main],deployment_configs:{production:{d1_databases:production}}};
  const prefix=CF_API_ORIGIN+'/client/v4/accounts/'+CF_ACCOUNT_ID;
  const lists='/rules/lists/'+listId,project='/pages/projects/maono-kepler-v1';
  const fetchImpl=async(url,o)=>{
    assert.ok(url.startsWith(prefix+'/'));assert.equal(o.redirect,'error');assert.equal(o.credentials,'omit');
    assert.ok(o.signal); const u=new URL(url),path=url.slice(prefix.length).split('?')[0];
    assert.equal(o.headers.Authorization,path.startsWith(project)?'Bearer pages-fixture':'Bearer rules-fixture');
    const ok=(result,result_info)=>Response.json({success:true,result,result_info});
    if(o.method!=='GET') writes.push([o.method,path,JSON.parse(o.body)]);
    if(path===project) return ok(p);
    if(path===project+'/domains/'+main) return ok({name:main,status:'active'});
    if(path===project+'/deployments') {
      const page=Number(u.searchParams.get('page')),size=Number(u.searchParams.get('per_page'));
      return ok(deployments.slice((page-1)*size,page*size),{page,total_count:deployments.length,total_pages:Math.ceil(deployments.length/size)});
    }
    if(path==='/rulesets/phases/http_request_redirect/entrypoint') return ok(ruleset);
    if(path===lists) return ok(list);
    if(path===lists+'/items' && o.method==='GET') {
      const i=Number(u.searchParams.get('cursor')||0);
      return ok(items.slice(i,i+500),{cursors:{after:items.length>i+500?String(i+500):null}});
    }
    if(path===lists+'/items' && o.method==='POST') {
      const add=JSON.parse(o.body); items.push(...add); list.num_items+=add.length;
      return ok({operation_id:operation});
    }
    if(path==='/rules/lists/bulk_operations/'+operation) return ok({id:operation,status:'completed'});
    if(path==='/rulesets/'+setId+'/rules/'+rid && o.method==='PATCH') {
      ruleset.version='6';Object.assign(ruleset.rules[0],JSON.parse(o.body),{version:'6'});return ok(ruleset);
    }
    assert.fail('Unexpected URL');
  };
  return {list,ruleset,deployments,items,writes,fetchImpl,client:(options={})=>createEdge350({
    token:'rules-fixture',pagesToken:'pages-fixture',fetchImpl,...options})};
}

test('account transport reads all pages, rotates only one canonical and confirms the exact live definition',async()=>{
  const c=cloud(); const client=c.client();
  const initial=await client.inspectCurrent(next,{allowInitial:true});
  assert.equal(initial.active,active); assert.equal(initial.count,1675);assert.equal(initial.initial,false);
  await assert.rejects(client.verify(next),/RULE_DRIFT/);
  await assert.rejects(client.protect(next,active),/CANONICAL/);
  assert.deepEqual(c.writes,[]);
  const proof=await client.protect(active,next);
  assert.equal(proof.active,next);assert.equal(proof.previous,active);assert.equal(proof.propagated,false);
  assert.equal(proof.count,1676);assert.equal(proof.ruleVersion,'6');
  assert.equal((await client.verify(next)).digest,proof.digest);
  assert.equal((await client.inspectCurrent(next)).active,next);
  await client.protect(next,next);
  assert.deepEqual(c.writes,[['POST','/rules/lists/'+listId+'/items',[edgeItem350(active)]],
    ['PATCH','/rulesets/'+setId+'/rules/'+rid,edgeRule350(next)]]);
});

test('unknown binding, concurrent deployment, unrelated rule and tampered projection cannot trigger a write',async()=>{
  for (const [change,reason] of [
    [c=>{c.deployments.at(-1).aliases=['unexpected.'+root];},/UNCOVERED_HOST/],
    [c=>{c.deployments.at(-1).latest_stage.status='running';},/CONCURRENT_DEPLOYMENT/],
    [c=>{c.ruleset.rules.push({...c.ruleset.rules[0]});},/RULESET/],
    [c=>{c.ruleset.rules[0].expression+=' or true';},/RULE_DRIFT/],
    [c=>{c.items.at(-1).redirect.target_url='https://foreign.invalid';},/ITEM/],
    [c=>{c.deployments[2].d1_databases={DB:{id:'00000000-0000-0000-0000-000000000000'}};},/REASSIGNED_HOST/]
  ]) {
    const c=cloud(); change(c);
    await assert.rejects(c.client().protect(active,next),reason);assert.deepEqual(c.writes,[]);
  }
});

test('lost append confirmation is not retried, and a fresh approved transition resumes without duplicating it',async()=>{
  const c=cloud();
  const first=c.client({fetchImpl:async(url,opts)=>{
    const res=await c.fetchImpl(url,opts);
    if(opts.method==='POST') throw new Error('sensitive API response');
    return res;
  }});
  await assert.rejects(first.protect(active,next),/^Error: CENTRAL_350_EDGE_WRITE_UNCONFIRMED$/);
  assert.equal(c.writes.length,1);
  const state=await c.client().inspectCurrent(next);
  assert.equal(state.active,active);assert.equal(state.count,1676);
  await c.client().protect(active,next);
  assert.deepEqual(c.writes.map(w=>w[0]),['POST','PATCH']);
});

test('safe edge probes are separate from the account token and never follow redirects',async()=>{
  const waits=[],seen=[];
  const run=(target)=>probeEdge350({legacy:prev,active,sleep:async ms=>waits.push(ms),fetchImpl:async(url,opts)=>{
    assert.equal(opts.credentials,'omit');assert.equal(opts.redirect,'manual');assert.equal(opts.body,undefined);
    assert.ok(!('Authorization' in opts.headers || 'Cookie' in opts.headers));
    const {hostname,pathname}=new URL(url);seen.push(hostname);
    assert.ok(pathname.startsWith('/api/organizations/0/ticket-notifications') || pathname.startsWith('/api/organizations/0/tickets') || pathname.startsWith('/api/admin/organization-management/operations'));
    assert.doesNotMatch(pathname,/step|consult|sync-dropbox/);
    const block=hostname===prev && opts.method!=='GET';
    const headers={'cf-ray':'1111111111111111-GRU'}; if(block && target) headers.location=target;
    return new Response(null,{status:block && target?302:pathname.startsWith('/api/organizations/0/')?400:401,headers});
  }});
  const proof=await run(sink);assert.equal(proof.propagated,true);assert.equal(proof.rounds.length,2);
  for(const round of proof.rounds) {
    const requests=round.filter(r=>r.host===prev && r.path.includes('/ticket-notifications'));
    assert.deepEqual(requests.map(r=>[r.method,r.status]),[['PATCH',302],['POST',302],['GET',400],['GET',400]]);
  }
  assert.deepEqual(waits,[15000]);assert.deepEqual(new Set(seen),new Set([prev,root,main,active]));
  await assert.rejects(run(sink+'?leak=1'),/REDIRECT/);
  await assert.rejects(run(null),/PROPAGATION_INCONCLUSIVE/);
});
