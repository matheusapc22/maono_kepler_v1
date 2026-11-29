import test, {before, after} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtempSync,readFileSync,rmSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {dispatchContext, execute} from '../scripts/acceptance/organization-b2-protected.mjs';
import {manifest} from '../scripts/acceptance/suites/organization-b2-preflight.mjs';
import {CF_ACCOUNT_ID, CF_PROJECT_NAME, PRODUCTION_D1_ID} from '../scripts/acceptance/production-acceptance-lib.mjs';
import {readFixtureScope,syntheticIds,pagesFixture,productSha,seed,productSchema,query,artifactFixture} from './helpers/organization-b2-source-fixture.mjs';

const root = mkdtempSync(join(tmpdir(),'b2-workflow-'));
const repo='matheusapc22/maono_kepler_v1';
const server=createServer();
const pages=pagesFixture();
const ref={deploymentId:pages.deployment.id,actor:1,caseId:'B2-protected-read',sessionRef:'e'.repeat(64),challenge:randomUUID()};
const baseEnv={GITHUB_REPOSITORY:repo,GITHUB_REF:'refs/heads/main',GITHUB_EVENT_NAME:'workflow_dispatch',
  GITHUB_WORKFLOW_REF:repo+'/.github/workflows/production-acceptance-operator.yml@refs/heads/main',
  GITHUB_ACTOR:'matheusapc22',GITHUB_TRIGGERING_ACTOR:'matheusapc22',GITHUB_SHA:'b'.repeat(40),GITHUB_WORKFLOW_SHA:'b'.repeat(40),
  GITHUB_RUN_ID:'90000001',GITHUB_RUN_ATTEMPT:'2',B2_OPERATOR_SHA:'a'.repeat(40),SUITE:manifest.id,MODE:'preflight',ORG_ID:'private',
  EXPECTED_PRODUCT_SHA:productSha,VALIDATED_RELEASE_SHA:productSha,CONFIRMATION:'PREPARE_PRODUCTION_ACCEPTANCE'};
const issueEnv={...baseEnv,B2_CONTEXT:JSON.stringify({...ref,phase:'issue'}),MAONO_ACCEPTANCE_CLOUDFLARE_PAGES_READ_TOKEN:'fake-pages'};
const collection={...ref,phase:'collect',run:90000001,attempt:2,artifactId:990001};
const collectEnv={...issueEnv,B2_CONTEXT:JSON.stringify(collection),GITHUB_RUN_ID:'90000002',GITHUB_RUN_ATTEMPT:'1',
  MAONO_ACCEPTANCE_B2_D1_READ_TOKEN:'fake-d1',B2_ACTIONS_READ_TOKEN:'fake-github'};
const prefix='/client/v4/accounts/'+CF_ACCOUNT_ID;
const api='/repos/'+repo+'/actions/';
let source, db, port, calls=[], overrides={}, handlerErrors=[];
const blobHost='localfixture.blob.core.windows.net';
const download='https://'+blobHost+'/file?sig=fixture';
function reply(res,status,body,headers={}) {
  res.writeHead(status,headers);
  res.end(Buffer.isBuffer(body)?body:JSON.stringify(body));
}
async function handle(req,res) {
  const url=new URL(req.url,'http://localhost');
  const host=url.pathname.split('/')[1];
  const path=url.pathname.slice(host.length+1);
  let raw='';
  for await(const chunk of req) raw+=chunk;
  const token=req.headers.authorization;
  calls.push({host,path,method:req.method,token});
  if(host==='api.github.com'){
    assert.equal(token,'Bearer fake-github');assert.equal(req.method,'GET');assert.equal(raw,'');
    if(path===api+'runs/90000001') return reply(res,200,(countD1() && overrides.closingRun) || overrides.run || source.run);
    if(path===api+'artifacts/990001') {
      if(countD1() && overrides.removed) return reply(res,404,{});
      return reply(res,200,(countD1() && overrides.closingArtifact) || overrides.artifact || source.artifact);
    }
    assert.equal(path,api+'artifacts/990001/zip');
    return reply(res,overrides.redirectStatus??302,{}, {location:overrides.redirect??download});
  }
  if(host===blobHost) {
    assert.equal(token,undefined);assert.equal(req.headers.cookie,undefined);assert.equal(url.search,'?sig=fixture');
    if(overrides.secondHop) return reply(res,302,{}, {location:download});
    return reply(res,200,overrides.archive??source.archive);
  }
  assert.equal(host,'api.cloudflare.com');
  if(path.startsWith(prefix+'/pages/projects/'+CF_PROJECT_NAME)){
    assert.equal(req.method,'GET');assert.equal(token,'Bearer fake-pages');assert.equal(raw,'');
    const p=await pages.fetchImpl(new URL('https://'+host+path+url.search),{method:'GET',redirect:'error'});
    return reply(res,p.status,await p.json());
  }
  assert.equal(path,prefix+'/d1/database/'+PRODUCTION_D1_ID+'/query');
  assert.equal(req.method,'POST');assert.equal(token,'Bearer fake-d1');
  assert.deepEqual(JSON.parse(raw),{sql:query,params:syntheticIds.map(String)});
  if(overrides.d1Denied) return reply(res,403,{success:false});
  const results=db.prepare(query).all(...JSON.parse(raw).params);
  return reply(res,200,{success:true,errors:[],result:[{success:true,results,
    meta:{changes:0,rows_written:0,changed_db:false,served_by_primary:!overrides.secondary}}]});
}
async function localFetch(address,options) {
  const u=new URL(address);
  assert.ok(['api.github.com','api.cloudflare.com',blobHost].includes(u.hostname));
  assert.equal(u.protocol,'https:');
  if(u.hostname===blobHost) assert.equal(options.credentials,'omit');
  return fetch('http://127.0.0.1:'+port+'/'+u.hostname+u.pathname+u.search,options);
}
const dst=()=>join(root,randomUUID()+'.json');
const countD1=()=>calls.filter(c=>c.path.endsWith('/query')).length;
before(async()=>{
  db=productSchema(); for(const s of seed) db.exec(s);
  db.exec('PRAGMA query_only=ON');
  server.on('request',(req,res)=>handle(req,res).catch(e=>{handlerErrors.push(e); reply(res,500,{});}));
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));port=server.address().port;
  const file=dst();
  await execute('issue',issueEnv,file,{readScope:readFixtureScope,fetchImpl:localFetch});
  const report=JSON.parse(readFileSync(file,'utf8'));
  assert.deepEqual(report.b2ProtectedRequest,dispatchContext(issueEnv).protectedRequest);
  assert.equal(report.writesPerformed,false);assert.equal(calls.length,2);assert.equal(countD1(),0);
  source=artifactFixture(report);source.artifact.name+='-'+collection.attempt;
});
after(async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));db?.close();
  rmSync(root,{recursive:true,force:true});assert.deepEqual(handlerErrors,[]);});
function reset(){calls=[];overrides={};}
for(const [field,bad] of Object.entries({GITHUB_REPOSITORY:'another/repo',GITHUB_REF:'refs/tags/main',
  GITHUB_TRIGGERING_ACTOR:'other',GITHUB_ACTOR:'other',GITHUB_EVENT_NAME:'pull_request',GITHUB_WORKFLOW_REF:'other/workflow',
  GITHUB_WORKFLOW_SHA:productSha,B2_OPERATOR_SHA:'branch',EXPECTED_PRODUCT_SHA:'',ORG_ID:'942',SUITE:'other',MODE:'run',CONFIRMATION:'other',
  QA_USER_IDS:'1',PROJECT_SLUG:'scope',CC03_WINDOW:'{}',CC07_PLAN:'{}',GITHUB_RUN_ID:'2e3',GITHUB_RUN_ATTEMPT:'0'})){
  test('dispatch rejeita '+field+' divergente sem rede',()=>{
    assert.throws(()=>dispatchContext({...issueEnv,[field]:bad}),/B2_GATE_/);
  });
}
test('recusa closure e JSON com campo adicional ou tentativa da própria execução',()=>{
  assert.throws(()=>dispatchContext({...issueEnv,MODE:'closure'}),/SCOPE/);
  for(const context of [{...collection,token:'extraneous'},{...collection,run:90000002},{...collection,attempt:0},
    {...collection,actor:0},{...collection,sessionRef:'raw-cookie'},{...collection,caseId:'other'}])
    assert.throws(()=>dispatchContext({...collectEnv,B2_CONTEXT:JSON.stringify(context)}),/B2_GATE_/);
});
test('fase informada pelo job deve corresponder à fase validada',async()=>{
  reset();await assert.rejects(execute('collect',issueEnv,dst(),{readScope:readFixtureScope,fetchImpl:localFetch}),/PHASE/);assert.equal(calls.length,0);
});
test('preflight recusa outro deployment com o mesmo produto',async()=>{
  reset();const file=dst();await assert.rejects(execute('issue',{...issueEnv,B2_CONTEXT:JSON.stringify({...ref,phase:'issue',deploymentId:randomUUID()})},
    file,{readScope:readFixtureScope,fetchImpl:localFetch}),/DEPLOYMENT/);assert.equal(countD1(),0);assert.equal(existsSync(file),false);
});
test('HTTP em loopback: artefato autenticado, download sem credencial, Pages e D1 isolados, consulta única',async()=>{
  reset();const file=dst();
  await execute('collect',collectEnv,file,{readScope:readFixtureScope,fetchImpl:localFetch,now:source.now});
  const receipt=JSON.parse(readFileSync(file,'utf8'));
  assert.equal(receipt.collectionRun,90000002);assert.equal(receipt.collectionAttempt,1);
  assert.equal(receipt.source.run,90000001);assert.equal(receipt.source.attempt,2);assert.equal(receipt.source.caseId,ref.caseId);
  assert.equal(receipt.functionalAcceptance,false);assert.equal(receipt.source.rowsWritten,0);
  assert.equal(calls.length,11);assert.equal(countD1(),1);
  assert.deepEqual(calls.slice(-2).map(c=>c.path),[api+'runs/90000001',api+'artifacts/990001']);
  assert.equal(receipt.provenanceCheckedAt,source.now());
  assert.doesNotMatch(JSON.stringify(receipt),/fake-|sig=|@example|\/local\/|fixture-b2-control/);
});
for(const [name,change,error,queries] of [
  ['nova tentativa do preflight',()=>overrides.run={...source.run,run_attempt:3},/PREVIOUS_RUN/,0],
  ['artefato da coleta ou de outra execução',()=>overrides.artifact={...source.artifact,workflow_run:{id:42}},/PREVIOUS_ARTIFACT/,0],
  ['nome do artefato de outra tentativa',()=>overrides.artifact={...source.artifact,name:source.artifact.name+'3'},/REPORT_SCOPE/,0],
  ['retorno sem redirecionamento',()=>overrides.redirectStatus=200,/REDIRECT/,0],
  ['redirecionamento para terceiro',()=>overrides.redirect='https://example.invalid/file',/REDIRECT/,0],
  ['redirecionamento HTTP',()=>overrides.redirect=download.replace('https:','http:'),/REDIRECT/,0],
  ['segundo redirecionamento',()=>overrides.secondHop=true,/fetch failed/,0],
  ['ZIP adulterado',()=>overrides.archive=Buffer.from('outro'),/ARCHIVE_DIGEST/,0],
  ['ZIP acima do limite',()=>overrides.archive=Buffer.alloc(512*1024+1),/SIZE/,0],
  ['D1 sem permissão',()=>overrides.d1Denied=true,/HTTP/,1],
  ['metadado D1 secundário',()=>overrides.secondary=true,/PRIMARY/,1],
]){
  test('recusa '+name+' e não gera recibo',async()=>{
    reset();change();const file=dst();
    await assert.rejects(execute('collect',collectEnv,file,{readScope:readFixtureScope,fetchImpl:localFetch,now:source.now}),error);
    assert.equal(countD1(),queries);assert.equal(existsSync(file),false);
  });
}
for(const [field,value] of Object.entries({actor:2,sessionRef:'a'.repeat(64),challenge:randomUUID(),caseId:'B2-other',deploymentId:randomUUID()})){
  test('preflight de outro contexto recusado antes do SQL: '+field,async()=>{
    reset();const file=dst();
    await assert.rejects(execute('collect',{...collectEnv,B2_CONTEXT:JSON.stringify({...collection,[field]:value})},
      file,{readScope:readFixtureScope,fetchImpl:localFetch,now:source.now}),/REQUEST_BINDING/);
    assert.equal(countD1(),0);assert.equal(existsSync(file),false);
  });
}
for(const [key,value] of [['MAONO_ACCEPTANCE_B2_D1_READ_TOKEN',''],['MAONO_ACCEPTANCE_CLOUDFLARE_PAGES_READ_TOKEN',''],
  ['B2_ACTIONS_READ_TOKEN',''],['MAONO_ACCEPTANCE_B2_D1_READ_TOKEN','fake-pages']]){
  test('sem fallback em '+key+' '+(value?'reutilizada':'ausente'),async()=>{
    reset();await assert.rejects(execute('collect',{...collectEnv,[key]:value,MAONO_ACCEPTANCE_CLOUDFLARE_API_TOKEN:'fake-other'},
      dst(),{readScope:readFixtureScope,fetchImpl:localFetch}),/TOKEN/);assert.equal(calls.length,0);
  });
}
test('preflight vencido não consulta o D1',async()=>{
  reset();await assert.rejects(execute('collect',collectEnv,dst(),{readScope:readFixtureScope,fetchImpl:localFetch,now:()=>source.now()+900001}),/TIME/);
  assert.equal(countD1(),0);
});

for(const [label,change,code] of [
  ['nova tentativa',()=>{overrides.closingRun={...source.run,run_attempt:3};},/PREVIOUS_RUN|SOURCE_WORKFLOW/],
  ['execução deixa de estar concluída',()=>{overrides.closingRun={...source.run,status:'queued'};},/PREVIOUS_RUN|SOURCE_WORKFLOW/],
  ['artefato removido',()=>{overrides.removed=true;},/GATE_DOWNLOAD/],
  ['artefato expirado',()=>{overrides.closingArtifact={...source.artifact,expired:true};},/PREVIOUS_ARTIFACT|SOURCE_ARTIFACT/],
  ['digest divergente',()=>{overrides.closingArtifact={...source.artifact,digest:'sha256:'+'0'.repeat(64)};},/SOURCE_ARCHIVE_DIGEST/],
]){
  test('recusa alteração entre consulta e recibo: '+label,async()=>{
    reset();change();const file=dst();
    await assert.rejects(execute('collect',collectEnv,file,{readScope:readFixtureScope,fetchImpl:localFetch,now:source.now}),code);
    assert.equal(countD1(),1);assert.equal(existsSync(file),false);
  });
}
for(const field of ['deploymentId','challenge']) {
  test('validação exige texto UUID em '+field,()=>{
    assert.throws(()=>dispatchContext({...issueEnv,B2_CONTEXT:JSON.stringify({...ref,phase:'issue',[field]:[ref[field]]})}),/CONTEXT/);
  });
}
test('descarta recibo quando a reconferência final ultrapassa 60 segundos',async()=>{
  reset();const file=dst();
  const now=()=>source.now()+(calls.filter(c=>c.path===api+'artifacts/990001').length===2?60001:0);
  await assert.rejects(execute('collect',collectEnv,file,{readScope:readFixtureScope,fetchImpl:localFetch,now}),/SOURCE_TIME/);
  assert.equal(countD1(),1);assert.equal(existsSync(file),false);
});
test('uma segunda emissão preserva o relatório já emitido',async()=>{
  reset();const file=dst();
  await execute('issue',issueEnv,file,{readScope:readFixtureScope,fetchImpl:localFetch});
  const original=readFileSync(file);
  await assert.rejects(execute('issue',issueEnv,file,{readScope:readFixtureScope,fetchImpl:localFetch}),{code:'EEXIST'});
  assert.deepEqual(readFileSync(file),original);assert.equal(countD1(),0);
});

for (const phase of ['issue', 'collect']) {
  for (const [label, opening] of [['ausente', undefined], ['sintético', JSON.stringify({organizations:readFixtureScope()})]]) {
    test('entrada protegida recusa escopo privado ' + label + ' antes do transporte em ' + phase, async () => {
      const file = dst();
      let requests = 0;
      const env = {...(phase === 'issue' ? issueEnv : collectEnv), MAONO_ACCEPTANCE_B2_SCOPE:opening};
      await assert.rejects(execute(phase, env, file, {fetchImpl:() => { requests++; }}), /B2_GATE_PRIVATE_SCOPE/);
      assert.equal(requests, 0);
      assert.equal(existsSync(file), false);
    });
  }
}
