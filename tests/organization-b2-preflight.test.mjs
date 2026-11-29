import test,{before} from 'node:test';
import assert from 'node:assert/strict';
import {createHmac,randomUUID} from 'node:crypto';
import {assessB2Sources,checkB2Artifact,readB2D1,verifyB2SourceEvidence} from '../scripts/acceptance/organization-b2-source-check.mjs';
import {manifest} from '../scripts/acceptance/suites/organization-b2-preflight.mjs';
import {publicManifest} from '../scripts/acceptance/registry.mjs';
import {validateManifest} from '../scripts/acceptance/production-acceptance-lib.mjs';
import {syntheticOrganizations,syntheticIds,pagesFixture,runFixture,artifactFixture,localTransport,packReport,productSchema,seed,query} from './helpers/organization-b2-source-fixture.mjs';

let pages,valid,source,rows;
before(async()=>{
  pages=pagesFixture();
  const {code,report}=await runFixture(pages);
  assert.equal(code,0);assert.equal(pages.calls.length,2);valid=report;
  source=artifactFixture(report);
  const db=productSchema();
  try {for(const statement of seed)db.exec(statement);rows=db.prepare(query).all(...syntheticIds);}
  finally {db.close();}
});
function simulatedResult() {
  return {success:true,meta:{served_by_primary:true,changes:0,changed_db:false,rows_written:0},results:structuredClone(rows)};
}
function fixture() {
  return {...source,artifact:structuredClone(source.artifact),run:structuredClone(source.run),pin:structuredClone(source.pin),
    observePages:pages.observe,queryTransport:localTransport(simulatedResult)};
}
test('B2 registrada exclusivamente para preflight e cinco flags de leitura',()=>{
  const m=publicManifest(manifest.id);
  assert.equal(m.preflightOnly,true);assert.equal(m.observedFlags.length,5);assert.deepEqual(m.managedFlags,{});
  assert.throws(()=>validateManifest({...manifest,observedFlags:manifest.observedFlags.slice(1)}),{code:'MANIFEST_INVALID'});
});
for(const mode of ['run','closure'])test('recusa '+mode+' antes de qualquer GET',async()=>{
  const p=pagesFixture(),r=await runFixture(p,mode);
  assert.equal(r.code,1);assert.equal(r.report.error.code,'SUITE_PREFLIGHT_ONLY');assert.equal(p.calls.length,0);
});
test('credencial genérica não substitui a de leitura de Pages',async()=>{
  const p=pagesFixture(),r=await runFixture(p,'preflight',{MAONO_ACCEPTANCE_CLOUDFLARE_PAGES_READ_TOKEN:'',MAONO_ACCEPTANCE_CLOUDFLARE_API_TOKEN:'offline-other'});
  assert.equal(r.code,1);assert.equal(r.report.error.code,'CLOUDFLARE_TOKEN_MISSING');assert.equal(p.calls.length,0);
});
for(const [label,alter,expected] of [
  ['flag de API ausente no projeto',p=>delete p.project.deployment_configs.production.env_vars.ADMIN_AUDIT_OPERATIONS_V1,'B2_FLAGS'],
  ['flag da UI desligada na implantação',p=>p.deployment.env_vars.VITE_ADMIN_AUDIT_OPERATIONS_V1.value='false','B2_FLAGS'],
  ['flag não observável',p=>p.deployment.env_vars.ADMIN_AUDIT_OPERATIONS_V1.type='secret_text','B2_FLAGS'],
  ['binding diferente',p=>p.project.deployment_configs.production.d1_databases.DB.id=randomUUID(),'PRODUCTION_D1_MISMATCH'],
  ['canônico ausente na lista',p=>p.pages[0]=[],'B2_DEPLOYMENT_LIST'],
  ['operação pendente na segunda página',p=>{
    p.pages[0].push(...Array.from({length:24},()=>({...p.deployment,id:randomUUID()})));
    p.pages.push([{...p.deployment,id:randomUUID(),latest_stage:{name:'deploy',status:'active'}}]);
  },'PRODUCTION_DEPLOYMENT_IN_PROGRESS'],
  ['paginação repetida',p=>{
    p.pages[0].push(...Array.from({length:24},()=>({...p.deployment,id:randomUUID()})));p.pages.push([p.deployment]);
  },'B2_DEPLOYMENT_LIST']
])test('preflight recusa '+label,async()=>{
  const p=pagesFixture();alter(p);const r=await runFixture(p);assert.equal(r.code,1);assert.equal(r.report.error.code,expected);
});
test('recusa tentativa ausente no ambiente do executor',async()=>{
  const r=await runFixture(pagesFixture(),'preflight',{GITHUB_RUN_ATTEMPT:''});assert.equal(r.code,1);assert.equal(r.report.complete,false);
});
test('recusa página aparentemente terminal que omite os metadados da fila',async()=>{
  const p=pagesFixture(),transport=p.fetchImpl;
  p.fetchImpl=async(url,options)=>{
    const response=await transport(url,options);
    if(!url.pathname.endsWith('/deployments'))return response;
    const body=await response.json();delete body.result_info;return Response.json(body);
  };
  const r=await runFixture(p);assert.equal(r.code,1);assert.equal(r.report.error.code,'B2_DEPLOYMENT_LIST');
});
test('fluxo completo com metadados simulados completos, um SQL e observações independentes',async()=>{
  const f=fixture();let queries=0,observations=0;
  f.observePages=()=>{observations++;return pages.observe()};
  f.queryTransport=localTransport(()=>{queries++;return simulatedResult()});
  const {report,seal}=await assessB2Sources(f);
  assert.equal(report.functionalAcceptance,false);assert.equal(queries,1);assert.equal(observations,2);
  assert.equal(seal,createHmac('sha256',f.key).update(JSON.stringify(report)).digest('hex'));
  assert.equal(report.caseId,f.pin.caseId);assert.equal(report.sessionRef,f.pin.sessionRef);assert.equal(report.actor,f.pin.actor);
  assert.doesNotMatch(JSON.stringify(report),/inativo|\/local\/|@example/);
});
test('consumidor recusa evidência trocada, adulterada, incompleta ou vencida',async()=>{
  const f=fixture(),e=await assessB2Sources(f);
  assert.equal(verifyB2SourceEvidence(e,f.pin,f.key,f.now()).queryHash,e.report.queryHash);
  for(const change of [{caseId:'outro'},{attempt:8},{actor:6},{sessionRef:'c'.repeat(64)},{challenge:randomUUID()},{deploymentId:randomUUID()}]) {
    assert.throws(()=>verifyB2SourceEvidence(e,{...f.pin,...change},f.key,f.now()),/EVIDENCE/);
  }
  assert.throws(()=>verifyB2SourceEvidence(e,f.pin,f.key,f.now()+60001),/TIME/);
  assert.throws(()=>verifyB2SourceEvidence({...e,report:{...e.report,rowsWritten:1}},f.pin,f.key,f.now()),/SEAL/);
  const partial=structuredClone(e);delete partial.report.primary;
  partial.seal=createHmac('sha256',f.key).update(JSON.stringify(partial.report)).digest('hex');
  assert.throws(()=>verifyB2SourceEvidence(partial,f.pin,f.key,f.now()),/EVIDENCE/);
});
for (const [label,modify,code] of [
  ['workflow diferente',f=>f.run.path='elsewhere.yml','WORKFLOW'],
  ['SHA de workflow diferente',f=>f.run.head_sha=f.pin.productSha,'WORKFLOW'],
  ['tentativa trocada',f=>f.run.run_attempt++,'WORKFLOW'],
  ['fork',f=>f.run.head_repository={id:77},'WORKFLOW'],
  ['execução interrompida',f=>f.run.conclusion='cancelled','WORKFLOW'],
  ['artefato expirado',f=>f.artifact.expired=true,'ARTIFACT'],
  ['artefato de outra execução',f=>f.artifact.workflow_run.id++,'ARTIFACT'],
  ['ZIP trocado',f=>f.archive=Buffer.concat([f.archive,Buffer.from('!')]),'ARCHIVE_DIGEST'],
  ['digest trocado',f=>f.artifact.digest='sha256:'+'0'.repeat(64),'ARCHIVE_DIGEST'],
  ['SHA certo em outro deployment',f=>f.pin.deploymentId=randomUUID(),'DEPLOYMENT'],
  ['janela vencida',f=>f.now=()=>Date.parse(valid.finishedAt)+900001,'TIME'],
  ['preflight futuro',f=>f.now=()=>Date.parse(valid.finishedAt)-1,'TIME']
]) test('artefato recusado antes do transporte SQL: '+label,async()=>{
  const f=fixture();modify(f);let calls=0;f.queryTransport=()=>{calls++;throw Error('inesperado')};
  await assert.rejects(assessB2Sources(f),new RegExp('B2_SOURCE_'+code));assert.equal(calls,0);
});
test('arquivo renomeado dentro de ZIP íntegro é recusado',()=>{
  const a=artifactFixture(valid,packReport(valid,'extra/report.json'));
  assert.throws(()=>checkB2Artifact(a.pin,a.run,a.artifact,a.archive,a.now()),/ARCHIVE_REPORT/);
});
test('tentativa incorreta dentro do próprio report.json é recusada',()=>{
  const a=artifactFixture({...valid,workflowRunAttempt:1});
  assert.throws(()=>checkB2Artifact(a.pin,a.run,a.artifact,a.archive,a.now()),/REPORT_SCOPE/);
});
test('limite inclusivo de 15 minutos e vencimento durante a coleta',async()=>{
  const f=fixture(),edge=Date.parse(valid.finishedAt)+900000;
  assert.ok(await assessB2Sources({...f,now:()=>edge}));
  let reads=0;
  await assert.rejects(assessB2Sources({...f,now:()=>++reads<=2?edge:edge+1}),/B2_SOURCE_TIME/);
});
test('rollback observado ao final descarta a evidência',async()=>{
  const f=fixture();let n=0;
  f.observePages=async()=>{const p=await pages.observe();if(++n===2)p.canonical.id=randomUUID();return p};
  await assert.rejects(assessB2Sources(f),/B2_SOURCE_DEPLOYMENT/);assert.equal(n,2);
});
for(const [label,change,code] of [
  ['origem primária ausente',r=>delete r.meta.served_by_primary,'PRIMARY'],
  ['origem secundária',r=>r.meta.served_by_primary=false,'PRIMARY'],
  ['escrita informada',r=>r.meta.rows_written=1,'WRITES'],
  ['mudança informada',r=>r.meta.changed_db=true,'WRITES'],
  ['contagem de alterações ausente',r=>delete r.meta.changes,'WRITES'],
  ['linhas ausentes',r=>r.results=[],'RESULT'],
  ['metadado de projeto suprimido',r=>{const p=r.results.find(row=>row.section==='project');const d=JSON.parse(p.detail);delete d.config_revision;p.detail=JSON.stringify(d)},'PROJECTION'],
  ['controle ausente',r=>r.results=r.results.filter(row=>row.org!==942),'INCOMPLETE'],
  ['original físico vazio',r=>{for(const row of r.results.filter(x=>x.org===941)){const d=JSON.parse(row.detail);
    if(row.section==='organization')d.description='';if(row.section==='description'){d.storage_type='text';d.utf8_hex=''}row.detail=JSON.stringify(d)}},'EMPTY_ORIGINAL']
])test('D1 recusa '+label,async()=>{
  const f=fixture(),result=simulatedResult();change(result);f.queryTransport=localTransport(()=>result);
  await assert.rejects(assessB2Sources(f),new RegExp(code));
});
test('mesmas contagens e READY: vínculo, projeto inativo e caminho alteram o resumo',async()=>{
  const f=fixture(),base=(await assessB2Sources(f)).report.stateDigest;
  for(const [section,k,v] of [['project','config_revision',8],['membership','access_level','editor'],['organization','dropbox_root_path','/novo']]){
    const r=simulatedResult(),row=r.results.find(x=>x.org===941&&x.section===section);
    row.detail=JSON.stringify({...JSON.parse(row.detail),[k]:v});
    const other=await assessB2Sources({...f,queryTransport:localTransport(()=>r)});
    assert.notEqual(base,other.report.stateDigest);
  }
});
for(const [label,body] of [['erro HTTP lógico',{success:false,errors:[],result:[]}],
  ['duas respostas',{success:true,errors:[],result:[{},{}]}]])test('envelope D1 recusa '+label,async()=>{
  await assert.rejects(readB2D1(async()=>Response.json(body),syntheticOrganizations),/ENVELOPE/);
});
