import {execFileSync} from 'node:child_process';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import assert from 'node:assert/strict';
import {main} from '../../scripts/acceptance/operator.mjs';
import {B2_OBSERVED_FLAGS,CF_ACCOUNT_ID,CF_API_ORIGIN,CF_PROJECT_NAME,PRODUCT_BRANCH,
  PRODUCTION_D1_ID,readProduction} from '../../scripts/acceptance/production-acceptance-lib.mjs';
import {manifest} from '../../scripts/acceptance/suites/organization-b2-preflight.mjs';

export const sha = data=>createHash('sha256').update(data).digest('hex');
export const query = readFileSync(new URL('../../scripts/acceptance/organization-b2-state.sql',import.meta.url),'utf8').replaceAll('\r\n','\n');
export const productSha = 'c506db8aae71885016773fac970a36e2b5055369';
export const syntheticOrganizations = [[941,'fixture-b2-target'],[942,'fixture-b2-control']];
export const syntheticIds = syntheticOrganizations.map(([id]) => id);
export const readFixtureScope = () => structuredClone(syntheticOrganizations);
export const seed = [
  "INSERT INTO users(id,name,email,role,password_hash) VALUES(1,'QA','qa@example.invalid','super_admin','fixture'),(2,'Controle','control@example.invalid','client','fixture')",
  "INSERT INTO organizations(id,name,slug,canonical_name,description,storage_status,dropbox_root_path,created_at,updated_at) VALUES(941,'QA local','fixture-b2-target','qa local',NULL,'READY','/local/alvo','2026-01-01','2026-01-01'),(942,'Controle','fixture-b2-control','controle','Controle','READY','/local/controle','2026-01-01','2026-01-01')",
  "INSERT INTO organization_users(organization_id,user_id,access_level,created_at) VALUES(941,1,'owner','2026-01-01'),(942,2,'owner','2026-01-01')",
  "INSERT INTO projects(id,organization_id,name,slug,active,dropbox_root_path,created_at,updated_at) VALUES(70,941,'Projeto inativo','inativo',0,'/local/inativo','2026-01-01','2026-01-01'),(80,942,'Projeto controle','controle',1,'/local/controle/p','2026-01-01','2026-01-01')"
];
export function productSchema() {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../../schema.sql',import.meta.url),'utf8'));
  return db;
}
export function pagesFixture() {
  const flags=Object.fromEntries(B2_OBSERVED_FLAGS.map(name=>[name,{type:'plain_text',value:'true'}]));
  const deployment={id:randomUUID(),url:'https://f00dcafe.maono-kepler-v1.pages.dev',environment:'production',is_skipped:false,
    deployment_trigger:{metadata:{commit_hash:productSha,commit_dirty:false}},latest_stage:{name:'deploy',status:'success'},env_vars:structuredClone(flags)};
  const project={name:CF_PROJECT_NAME,subdomain:'maono-kepler-v1.pages.dev',production_branch:PRODUCT_BRANCH,
    deployment_configs:{production:{d1_databases:{DB:{id:PRODUCTION_D1_ID}},env_vars:flags}},canonical_deployment:deployment};
  const pages=[[deployment]], calls=[];
  const fetchImpl=async (url,options)=>{
    const base='/client/v4/accounts/'+CF_ACCOUNT_ID+'/pages/projects/'+CF_PROJECT_NAME;
    assert.equal(url.origin,CF_API_ORIGIN);assert.equal(options.method,'GET');assert.equal(options.redirect,'error');
    assert.equal(options.body,undefined);
    assert.ok(url.pathname===base || url.pathname===base+'/deployments');
    calls.push(url.pathname+url.search);
    if(url.pathname===base)return Response.json({success:true,errors:[],result:project});
    const page=Number(url.searchParams.get('page')||1), items=pages[page-1]??[];
    return Response.json({success:true,errors:[],result:items,result_info:{page,count:items.length,per_page:25,
      total_pages:pages.length,total_count:pages.reduce((n,p)=>n+p.length,0)}});
  };
  return {project,deployment,pages,calls,fetchImpl,observe:()=>readProduction('offline',manifest,{fetchImpl})};
}
export async function runFixture(pages,mode='preflight',extra={}) {
  const dir=mkdtempSync(join(tmpdir(),'b2-pages-'));
  try {
    const path=join(dir,'report.json');
    const code=await main(['--mode',mode,'--suite',manifest.id,'--organization-id','941','--expected-commit',productSha,'--report',path],
      {GITHUB_RUN_ID:'90000001',GITHUB_RUN_ATTEMPT:'2',MAONO_ACCEPTANCE_CLOUDFLARE_PAGES_READ_TOKEN:'offline-pages',...extra},
      {fetchImpl:pages.fetchImpl, readScope:readFixtureScope});
    return {code,report:JSON.parse(readFileSync(path,'utf8'))};
  } finally {rmSync(dir,{force:true,recursive:true});}
}
export function packReport(report, member='report.json') {
  const code="import io,sys,zipfile; b=io.BytesIO(); z=zipfile.ZipFile(b,'w',compression=zipfile.ZIP_DEFLATED); z.writestr(sys.argv[1],sys.stdin.buffer.read()); z.close(); sys.stdout.buffer.write(b.getvalue())";
  return execFileSync(process.platform==='win32'?'python':'python3',['-c',code,member],{input:JSON.stringify(report)});
}
export function artifactFixture(report, archive=packReport(report)) {
  const repository={id:1051393010,full_name:'matheusapc22/maono_kepler_v1'};
  const run={id:90000001,run_attempt:2,head_sha:'b'.repeat(40),head_branch:'main',status:'completed',conclusion:'success',
    path:'.github/workflows/production-acceptance-operator.yml',event:'workflow_dispatch',repository,head_repository:repository,
    run_started_at:report.generatedAt,updated_at:report.finishedAt};
  const artifact={id:990001,name:'production-acceptance-preflight-'+manifest.id+'-'+run.id,expired:false,
    created_at:report.finishedAt,expires_at:new Date(Date.parse(report.finishedAt)+86_400_000).toISOString(),
    workflow_run:{id:run.id,head_branch:'main',head_sha:run.head_sha,repository_id:repository.id,head_repository_id:repository.id},
    digest:'sha256:'+sha(archive),size_in_bytes:archive.length};
  const pin={productSha,workflowSha:run.head_sha,deploymentId:report.preflight.canonical.id,run:run.id,attempt:2,
    artifactId:artifact.id,actor:1,sessionRef:sha(randomBytes(32)),caseId:'B2-local-sources',challenge:randomUUID()};
  return {archive,artifact,pin,run,organizations:readFixtureScope(),key:randomBytes(32),now:()=>Date.parse(report.finishedAt)+1000};
}
export function localTransport(execute) {
  return async (url,options)=>{
    assert.equal(url,CF_API_ORIGIN+'/client/v4/accounts/'+CF_ACCOUNT_ID+'/d1/database/'+PRODUCTION_D1_ID+'/query');
    assert.equal(options.method,'POST');assert.equal(options.redirect,'error');
    assert.deepEqual(JSON.parse(options.body),{sql:query,params:syntheticIds.map(String)});
    return Response.json({success:true,errors:[],result:[await execute()]});
  };
}
