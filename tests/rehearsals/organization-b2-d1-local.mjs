// Standalone opt-in integration. Miniflare is supplied by the local Wrangler
// installation. The only binding belongs to a new disposable directory.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {assessB2Sources,readB2D1,verifyB2SourceEvidence} from '../../scripts/acceptance/organization-b2-source-check.mjs';
import {syntheticIds,syntheticOrganizations,artifactFixture,localTransport,pagesFixture,productSchema,query,runFixture,seed,sha} from '../helpers/organization-b2-source-fixture.mjs';

const require=createRequire(import.meta.url);
const pkg=process.env.B2_MINIFLARE_MODULE || 'miniflare';
const {Miniflare,convertV4MiniflareOptions}=require(pkg);
const version=JSON.parse(readFileSync(require.resolve(pkg+'/package.json'),'utf8')).version;
const state=mkdtempSync(join(resolve(process.argv[2] || '.'),'fixture-d1-'));
const fixtureId='00000000-0000-4000-8000-000000000010';
const worker={name:'b2-offline',modules:true,script:"export default {fetch(){return new Response(null,{status:403})}}",
  compatibilityDate:'2026-07-01',d1Databases:{DB:fixtureId},outboundService:()=>{throw Error('B2_LOCAL_OUTBOUND_DENIED')}};
let mf,oracle;
try {
  const config={host:'127.0.0.1',port:0,cf:false,d1Persist:state,workers:[worker]};
  mf=new Miniflare(convertV4MiniflareOptions
    ? {...convertV4MiniflareOptions(config),resourcePersistencePath:state} : config);
  const db=await mf.getD1Database('DB','b2-offline');
  oracle=productSchema();
  // Copy the complete catalog, including the product's version/audit triggers.
  // Populate bootstrap rows before installing triggers, as in a SQLite dump.
  const catalog=oracle.prepare("SELECT type,name,sql FROM sqlite_schema WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY rowid").all();
  async function batch(statements) {
    for(let i=0;i<statements.length;i+=20) await db.batch(statements.slice(i,i+20));
  }
  const tables=catalog.filter(x=>x.type==='table');
  await batch(tables.map(x=>db.prepare(x.sql)));
  for(const {name} of tables) {
    assert.match(name,/^\w+$/);
    const initial=oracle.prepare('SELECT * FROM "'+name+'"').all();
    if (!initial.length) continue;
    const cols=Object.keys(initial[0]);
    const insert=db.prepare('INSERT INTO "'+name+'" ('+cols.map(k=>'"'+k+'"').join(',')+') VALUES ('+cols.map(()=>'?').join(',')+')');
    await batch(initial.map(row=>insert.bind(...cols.map(k=>row[k]))));
  }
  await batch(catalog.filter(x=>x.type!=='table').map(x=>db.prepare(x.sql)));
  for(const statement of seed){oracle.exec(statement);await db.prepare(statement).run();}
  const canonical=rows=>JSON.parse(JSON.stringify(rows));
  const cases=[];
  const runRead=()=>db.withSession('first-primary').prepare(query).bind(...syntheticIds).all();
  const before=await runRead();
  assert.deepEqual(canonical(before.results),canonical(oracle.prepare(query).all(...syntheticIds)));
  assert.equal(before.meta.rows_written,0);assert.equal(before.meta.changes,0);assert.equal(before.meta.changed_db,false);
  cases.push('Uma consulta no binding D1 devolve todas as projeções da referência SQLite, com zero escrita.');
  for(const [sql,label] of [
    ["UPDATE organization_users SET access_level='editor' WHERE organization_id=941",'vínculo'],
    ["UPDATE projects SET config_revision=config_revision+1 WHERE id=70",'projeto inativo'],
    ["UPDATE organizations SET dropbox_root_path='/local/novo' WHERE id=941",'armazenamento READY'],
    ["UPDATE organizations SET description='' WHERE id=941",'descrição vazia']
  ]) {
    const prior=await runRead();
    const calibrated=await db.prepare(sql).run();oracle.exec(sql);
    assert.ok(calibrated.meta.changes>0 && calibrated.meta.changed_db);
    const next=await runRead();
    assert.deepEqual(canonical(next.results),canonical(oracle.prepare(query).all(...syntheticIds)));
    assert.notDeepEqual(next.results,prior.results);
    assert.equal(next.results.length,prior.results.length);
    assert.equal(next.meta.rows_written,0);assert.equal(next.meta.changes,0);assert.equal(next.meta.changed_db,false);
    if (label==='descrição vazia') {
      const physical=r=>JSON.parse(r.results.find(x=>x.org===941&&x.section==='description').detail);
      assert.deepEqual(physical(before),{storage_type:'null',utf8_hex:null});
      assert.deepEqual(physical(next),{storage_type:'text',utf8_hex:''});
    }
    cases.push('D1 diferencia '+label+' com a mesma contagem de linhas e confirma o resultado em SQLite.');
  }
  await db.prepare('UPDATE organizations SET description=NULL WHERE id=941').run();
  const pages=pagesFixture(), {code,report}=await runFixture(pages);assert.equal(code,0);
  const source=artifactFixture(report);
  let calls=0,actual;
  const transport=localTransport(async()=>{calls++;actual=await runRead();return actual;});
  const local=await runRead();
  let decision, sealed=null;
  if(local.meta.served_by_primary===true) {
    sealed=await assessB2Sources({...source,observePages:pages.observe,queryTransport:transport});
    assert.equal(verifyB2SourceEvidence(sealed,source.pin,source.key,source.now()).functionalAcceptance,false);
    decision='ACEITA NO ENSAIO LOCAL';
  } else {
    await assert.rejects(assessB2Sources({...source,observePages:pages.observe,queryTransport:transport}),/B2_SOURCE_PRIMARY/);
    decision='RECUSADA · B2_SOURCE_PRIMARY';
  }
  assert.equal(calls,1);assert.equal(actual.meta.rows_written,0);
  assert.deepEqual(canonical((await runRead()).results),canonical(local.results));
  cases.push('O consumidor do preflight e do SQL usa a telemetria real do emulador e respeita o contrato de origem primária.');
  // A blank result must never turn a provider failure into evidence.
  await assert.rejects(readB2D1(async()=>new Response(null,{status:403}),syntheticOrganizations),/B2_SOURCE_HTTP/);
  cases.push('Erro de autorização no transporte é recusado sem repetição ou rota alternativa.');
  const outcome={kind:'b2-local-d1-result',miniflare:version,engine:actual.meta.served_by,
    sha256Sql:sha(query),rows:actual.results.length,requestedSession:'first-primary',queryCalls:calls,
    meta:actual.meta,hasPrimaryField:Object.hasOwn(actual.meta,'served_by_primary'),decision,
    pagesAndGitHub:'simulados',restEnvelope:'local, montado com o resultado intacto do binding',
    productionAcceptance:false,pin:source.pin,sealed,cases};
  if (process.argv[2]) {
    const evidence=join(resolve(process.argv[2]),'d1-'+version);
    mkdirSync(evidence,{recursive:true});
    writeFileSync(join(evidence,'result.json'),JSON.stringify(outcome,null,2));
    writeFileSync(join(evidence,'report-fixture.zip'),source.archive);
    writeFileSync(join(evidence,'github-fixture.json'),JSON.stringify({run:source.run,artifact:source.artifact},null,2));
  }
  console.log(JSON.stringify(outcome));
} finally {
  try {oracle?.close();await mf?.dispose();} finally {rmSync(state,{recursive:true,force:true});}
}
