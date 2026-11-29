import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync, existsSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createHmac, generateKeyPairSync, randomBytes, randomUUID} from 'node:crypto';
import {persistenceFixture} from './helpers/project-persistence-fixture.mjs';
import {canonicalOrganizationName} from '../functions/_lib/organization-name.js';
import {createB2Collector, openCollectedB2, privateB2Key, productSha, sqlSha} from '../scripts/acceptance/organization-b2-collector.mjs';
import {digest, management, reason} from '../scripts/acceptance/organization-b2-rehearsal.mjs';
import {b2AuthorityId, b2Flags, createDisposableB2Store, issueLocalB2Preflight, withB2ReadView} from '../scripts/acceptance/organization-b2-read-adapter.mjs';

const age = 900_000;
function setup(t, description = 'Gráfico 🌍', preflightOffset = 0) {
  const dir = mkdtempSync(join(tmpdir(),'b2-proof-'));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  const store = createDisposableB2Store();
  t.after(store.close);
  const {env,db} = persistenceFixture(t,{database:store.writer});
  Object.assign(env,{ORGANIZATION_MANAGEMENT_V1:'true',ADMIN_AUDIT_OPERATIONS_V1:'true'});
  db.exec("UPDATE users SET role='super_admin' WHERE id=1");
  const ins = db.prepare("INSERT INTO organizations(id,name,slug,description,storage_status,dropbox_root_path) VALUES(?,?,?,?,'READY',?)");
  ins.run(941,'Org 941','fixture-b2-target',description,'/fixture/alvo');
  db.prepare('UPDATE organizations SET canonical_name=? WHERE id=941').run(canonicalOrganizationName('Org 941'));
  ins.run(942,'Org 942','fixture-b2-control','Controle privado','/fixture/controle');
  db.exec("INSERT INTO organization_users(organization_id,user_id,access_level) VALUES(941,1,'owner'),(942,2,'owner')");
  db.exec("INSERT INTO projects(id,organization_id,name,slug,dropbox_root_path,active) VALUES(70,941,'P','inativo','/fixture/p',0),(80,942,'C','controle','/fixture/c',1)");
  const token='offline-session-1';
  let clock=Date.now();
  const active={active:true,pending:0,productSha,deploymentId:randomUUID(),database:'synthetic-sqlite-b2',origin:'http://127.0.0.1:31999',
    flags:Object.fromEntries(b2Flags.map(flag=>[flag,true]))};
  active.configuredFlags = {...active.flags};
  const preflight={kind:'local-disposable-preflight',ok:true,complete:true,writesPerformed:false,
    workflowRun:91,workflowAttempt:2,finishedAt:clock+preflightOffset,deployment:structuredClone(active)};
  const runId=randomUUID();
  const manifest={...Object.fromEntries(['origin','database','deploymentId','productSha'].map(k=>[k,active[k]])),
    environment:'loopback',run:41,attempt:2,runId,caseId:'B2-description',actor:1,sessionRef:digest([runId,token]),
    operatorDigest:digest('fixture-operator'),assetDigest:digest('fixture-assets'),openedAt:clock,preflightAt:preflight.finishedAt,
    preflightDigest:digest(preflight),editUntil:clock+600_000,closeAt:clock+1_200_000};
  const {publicKey:authority, privateKey} = generateKeyPairSync('ed25519');
  manifest.preflightAuthority = b2AuthorityId(authority);
  const preflightArtifact = issueLocalB2Preflight(preflight,manifest,privateKey);
  const key=randomBytes(32);
  const now=()=>clock;
  const make=(options={})=>createB2Collector({store,env,preflight,preflightArtifact,authority,key,manifest,sessionToken:()=>token,observeDeployment:()=>active,now,...options});
  const collector=make();
  const path=join(dir,'journal.sqlite');
  const open=(options={})=>openCollectedB2({collector,manifest,path,now,...options});
  const req={url:active.origin+management+'/operations',method:'POST',headers:{
    cookie:'maono_session='+token,'idempotency-key':randomUUID()},body:{kind:'change',items:[{
      id:941,version:0,name:'Org 941',reason,description:'Ensaio local B2 '+runId}]}};
  return {db,env,store,manifest,preflight,preflightArtifact,authority,active,make,collector,key,path,open,req,advance:n=>{clock+=n;}};
}

for (const [label,original] of [['NULL',null],['Unicode','Gráfico 🌍']]) test('aceita coleta e reserva local: '+label,async t=>{
  const f=setup(t,original), reports=[];
  f.db.exec('PRAGMA query_only=ON');
  const changes=()=>f.db.prepare('SELECT total_changes() n').get().n;
  const before=changes();
  const journal=await f.open({onReport:r=>reports.push(r)});
  try {
    assert.equal(await journal.authorize('edit',f.req),'create');
    assert.equal(changes(),before);
    assert.equal(f.db.prepare('PRAGMA query_only').get().query_only,1);
    assert.deepEqual(reports.map(e=>e.report.phase),['baseline','edit-send']);
    const {report}=reports[0];
    assert.equal(report.sqlSha,sqlSha);
    assert.equal(report.sqlSha,'1093a236bd376a32573f865ea2205d881667342ceac4cfe2935c8d307901668a');
    assert.deepEqual(report.organizations.map(o=>[o.id,o.members,o.projects,o.type]),[[941,1,1,original===null?'null':'text'],[942,1,1,'text']]);
    assert.equal(report.sources.length,10);
    assert.equal(report.sources.includes('/api/session'),false);
    assert.equal(report.databaseChanges,0);
    assert.doesNotMatch(JSON.stringify(reports),/Gráfico|fixture\/alvo|Controle privado|offline-session-1|@offline/);
  } finally { journal.close(); }
});
for(const [label,value] of [['vazio SQL',''],['espaço externo',' x '],['CRLF','a\r\nb']]) {
  test('recusa antes de abrir o diário: '+label,async t=>{
    const f=setup(t,value);
    await assert.rejects(f.open(),/ORIGINAL_NOT_RESTORABLE/);
    assert.equal(existsSync(f.path),false);
    assert.equal(f.db.prepare('SELECT description FROM organizations WHERE id=941').get().description,value);
  });
}
for (const [label,change] of [['nome canônico ausente','canonical_name=NULL'],
  ['caminho que seria normalizado',"dropbox_root_path='/fixture/alvo/'"]]) {
  test('recusa regravação implícita antes da edição: '+label,async t=>{
    const f=setup(t);f.db.exec('UPDATE organizations SET '+change+' WHERE id=941');
    await assert.rejects(f.open(),/IMPLICIT_REWRITE/);assert.equal(existsSync(f.path),false);
  });
}
const drift=[
  ['vínculo do alvo, contagem igual',"UPDATE organization_users SET access_level='editor' WHERE organization_id=941"],
  ['vínculo do controle, contagem igual',"UPDATE organization_users SET access_level='editor' WHERE organization_id=942"],
  ['projeto inativo, metadado diferente',"UPDATE projects SET config_revision=3 WHERE id=70"],
  ['projeto substituído, contagem igual','UPDATE projects SET id=99 WHERE id=70'],
  ['armazenamento READY, caminho diferente',"UPDATE organizations SET dropbox_root_path='/outro' WHERE id=941"],
  ['armazenamento do controle ainda READY',"UPDATE organizations SET storage_error='outro' WHERE id=942"],
  ['descrição do controle',"UPDATE organizations SET description='concorrente' WHERE id=942"],
  ['byte da descrição do alvo',"UPDATE organizations SET description='Outro' WHERE id=941"],
  ['identidade trocada',"UPDATE organizations SET slug='trocado' WHERE id=941"]
];
for(const [label,sql] of drift) test('recusa na reserva após '+label,async t=>{
  const f=setup(t), j=await f.open();
  try {
    f.db.exec(sql);
    await assert.rejects(j.authorize('edit',f.req),/B2_/);
    assert.equal(f.db.prepare('SELECT count(*) n FROM organization_management_operations').get().n,0);
  } finally {j.close();}
});
test('preflight aceita o limite inclusivo de 15 minutos',async t=>{
  const f=setup(t,null,-age);const j=await f.open();j.close();
});
for(const [label,offset] of [['vencido',-age-1],['futuro',1]]) test('recusa preflight '+label,async t=>{
  const f=setup(t,null,offset);await assert.rejects(f.open(),/PREFLIGHT_AGE/);
});
for(const [label,change] of [
  ['outro deployment no mesmo SHA',a=>a.deploymentId=randomUUID()],
  ['flag de UI desligada',a=>a.flags.VITE_ADMIN_AUDIT_OPERATIONS_V1=false],
  ['flag de API ausente',a=>delete a.flags.ADMIN_AUDIT_OPERATIONS_V1],
  ['deployment pendente',a=>a.pending=1],
  ['deployment inativo',a=>a.active=false]
]) test('recusa '+label,async t=>{
  const f=setup(t);change(f.active);await assert.rejects(f.open(),/ACTIVE_DEPLOYMENT/);
});
test('recusa preflight de outra implantação mesmo com o SHA correto',async t=>{
  const f=setup(t), report={mode:'preflight',ok:true,complete:true,workflowRunId:'700001',workflowRunAttempt:1,
    expectedCommit:productSha,preflight:{canonical:{id:randomUUID(),commit:productSha}}};
  const c=f.make({preflight:report});
  await assert.rejects(c.collect('baseline',randomUUID()),/PREFLIGHT/);
});
test('recusa relatório de preflight de outra tentativa',async t=>{
  const f=setup(t), other=structuredClone(f.preflight);other.workflowAttempt++;
  await assert.rejects(f.make({preflight:other}).collect('baseline',randomUUID()),/PREFLIGHT/);
});
test('recusa troca de implantação durante a própria coleta',async t=>{
  const f=setup(t);let calls=0;
  const c=f.make({observeDeployment:()=>++calls===1?f.active:{...f.active,deploymentId:randomUUID()}});
  await assert.rejects(c.collect('baseline',randomUUID()),/ACTIVE_DEPLOYMENT/);
});
test('recusa ator ou cookie divergente antes de consultar detalhes',async t=>{
  const f=setup(t);
  for(const [options,code] of [[{sessionToken:()=>'other'},/SESSION/],[{manifest:{...f.manifest,actor:2}},/ACTOR/]]){
    await assert.rejects(f.make(options).collect('baseline',randomUUID()),options.manifest ? /PREFLIGHT_RECEIPT/ : code);
  }
});
for(const field of ['productSha','deploymentId','run','attempt','runId','actor','sessionRef','caseId']) {
  test('recusa evidência autêntica de outro contexto: '+field,async t=>{
    const f=setup(t), challenge=randomUUID();
    const evidence=await f.collector.collect('baseline',challenge);
    const m={...f.manifest};
    if(field==='productSha') {m.productSha='f'.repeat(40);assert.throws(()=>f.make({manifest:m}),/SCOPE/);return;}
    if(['run','attempt','actor'].includes(field))m[field]++;
    else m[field]=field==='sessionRef'?digest('outra'):field==='caseId'?'outro-caso':randomUUID();
    assert.throws(()=>f.make({manifest:m}).verify(evidence,'baseline',challenge),/BINDING/);
  });
}
test('recusa prova íntegra de outro caso no ponto de consumo do operador',async t=>{
  const f=setup(t);
  await assert.rejects(f.open({manifest:{...f.manifest,caseId:'outro-caso'}}),/JOURNAL_MANIFEST/);
});
test('recusa prova vencida, reapresentada ou lida com outra chave',async t=>{
  const f=setup(t), n=randomUUID(), e=await f.collector.collect('baseline',n);
  assert.throws(()=>f.collector.verify(e,'baseline',randomUUID()),/BINDING/);
  assert.throws(()=>f.collector.verify(e,'edit-send',n),/BINDING/);
  assert.throws(()=>f.make({key:randomBytes(32)}).verify(e,'baseline',n),/SEAL/);
  f.advance(60_001);assert.throws(()=>f.collector.verify(e,'baseline',n),/STALE/);
});
for(const [label,mutate] of [
  ['membros omitidos',e=>delete e.report.organizations[0].members],
  ['projeto omitido',e=>delete e.report.organizations[0].projects],
  ['origem de leitura omitida',e=>e.report.sources.pop()],
  ['controle omitido',e=>delete e.state.control],
  ['descrição adulterada',e=>e.state.target.description='forjado'],
  ['deployment adulterado',e=>e.report.deployment=randomUUID()]
]) test('recusa evidência incompleta ou adulterada: '+label,async t=>{
  const f=setup(t), n=randomUUID(), e=await f.collector.collect('baseline',n);
  mutate(e);assert.throws(()=>f.collector.verify(e,'baseline',n),/SEAL|BINDING/);
});
test('recusa conjunto incompleto até com MAC válido do emissor local',async t=>{
  const f=setup(t), n=randomUUID(), e=await f.collector.collect('baseline',n);
  e.report.sources.pop();
  e.seal=createHmac('sha256',f.key).update(JSON.stringify(e.report)).digest('hex');
  assert.throws(()=>f.collector.verify(e,'baseline',n),/INCOMPLETE/);
});
test('retomada exige a mesma chave privada e recusa chave ausente',async t=>{
  const f=setup(t), file=f.path+'.key', n=randomUUID();
  assert.throws(()=>privateB2Key(file,true),/ENOENT/);
  const c=f.make({key:privateB2Key(file)}), e=await c.collect('baseline',n);
  assert.throws(()=>privateB2Key(file),/EEXIST/);
  assert.equal(f.make({key:privateB2Key(file,true)}).verify(e,'baseline',n).target.id,941);
});

function counters(db) {
  return {...db.prepare(`SELECT total_changes() AS changes,
    (SELECT count(*) FROM audit_logs) AS audits,
    (SELECT count(*) FROM organization_management_operations) AS operations`).get()};
}
for (const [label, change] of [
  ['perfil cliente', "UPDATE users SET role='client' WHERE id=1"],
  ['sessão revogada', 'DELETE FROM sessions WHERE user_id=1'],
  ['sessão expirada', "UPDATE sessions SET expires_at='2000-01-01T00:00:00Z' WHERE user_id=1"]
]) test('adaptador recusa '+label+' antes dos handlers, com zero escrita',async t=>{
  const f=setup(t);
  f.db.exec(change);
  const before=counters(f.db);
  await assert.rejects(f.open(), /B2_READ_ACTOR/);
  assert.deepEqual(counters(f.db),before);
  assert.equal(existsSync(f.path),false);
});

test('adaptador preserva a visão do leitor e detecta dois commits mesmo após reverter o valor',async t=>{
  const f=setup(t);
  await assert.rejects(withB2ReadView(f.store,async reader=>{
    const query=reader.prepare('SELECT config_revision AS revision FROM projects WHERE id=70');
    const first=query.get().revision;
    f.db.prepare('UPDATE projects SET config_revision=? WHERE id=70').run(first+1);
    assert.equal(query.get().revision,first);
    f.db.prepare('UPDATE projects SET config_revision=? WHERE id=70').run(first);
    assert.equal(query.get().revision,first);
  }),/B2_READ_CONCURRENT_COMMIT/);
});

for (const observation of [2,3]) test('adaptador recusa o envio e libera a reserva após commit na observação '+observation,async t=>{
  const f=setup(t), reports=[];
  let observations=0, armed=false;
  const observer=()=>{
    if (armed && ++observations===observation) f.db.exec('UPDATE projects SET config_revision=config_revision+1 WHERE id=70');
    return f.active;
  };
  const j=await f.open({collector:f.make({observeDeployment:observer}),onReport:row=>reports.push(row)});
  try {
    armed=true;
    const before=counters(f.db);
    await assert.rejects(j.authorize('edit',f.req),/B2_READ_CONCURRENT_COMMIT/);
    assert.deepEqual(counters(f.db),{...before,changes:before.changes+1});
    assert.equal(reports.length,1);
    f.db.exec('UPDATE projects SET config_revision=config_revision-1 WHERE id=70');
    assert.equal(await j.authorize('edit',f.req),'create');
  } finally { j.close(); }
});
test('adaptador recusa revogação durante a captura e mantém zero escrita de auditoria',async t=>{
  const f=setup(t),before=counters(f.db);
  let calls=0;
  const c=f.make({observeDeployment:()=>{
    if (++calls===2) f.db.exec('DELETE FROM sessions WHERE user_id=1');
    return f.active;
  }});
  await assert.rejects(f.open({collector:c}),/B2_READ_CONCURRENT_COMMIT/);
  assert.deepEqual(counters(f.db),{...before,changes:before.changes+1});
  assert.equal(existsSync(f.path),false);
});

test('adaptador usa conexão SQLite fisicamente somente leitura',async t=>{
  const f=setup(t),before=counters(f.db);
  await withB2ReadView(f.store,async reader=>{
    reader.exec('PRAGMA query_only=OFF');
    assert.throws(()=>reader.exec("UPDATE organizations SET description='x' WHERE id=941"),/readonly/i);
    assert.equal(reader.prepare('SELECT total_changes() AS n').get().n,0);
  });
  assert.deepEqual(counters(f.db),before);
});

for (const [label,change,code] of [
  ['assinatura incorreta',f=>({preflightArtifact:{...f.preflightArtifact,signature:Buffer.alloc(64)}}),/PREFLIGHT_RECEIPT/],
  ['bytes originais substituídos',f=>({preflightArtifact:{...f.preflightArtifact,bytes:Buffer.concat([f.preflightArtifact.bytes,Buffer.from(' ')])}}),/PREFLIGHT_RECEIPT/],
  ['autoridade trocada',()=>({authority:generateKeyPairSync('ed25519').publicKey}),/PREFLIGHT_RECEIPT/],
  ['caso diferente no recibo',f=>({manifest:{...f.manifest,caseId:'outro-caso'}}),/PREFLIGHT_RECEIPT/],
  ['tentativa diferente no recibo',f=>({manifest:{...f.manifest,attempt:3}}),/PREFLIGHT_RECEIPT/],
  ['flag configurada ausente',f=>{delete f.active.configuredFlags.ADMIN_AUDIT_OPERATIONS_V1;return {};},/ACTIVE_DEPLOYMENT/],
  ['flag básica divergente',f=>{f.active.flags.PROJECT_QUOTA_RESERVATION_V1=false;return {};},/ACTIVE_DEPLOYMENT/],
  ['capacidade de banco desconhecida',f=>({store:{writer:f.db}}),/B2_READ_DATABASE/]
]) test('adaptador recusa '+label+' com zero escrita',async t=>{
  const f=setup(t),before=counters(f.db);
  await assert.rejects(f.open({collector:f.make(change(f))}),code);
  assert.deepEqual(counters(f.db),before);
  assert.equal(existsSync(f.path),false);
});

test('adaptador recusa troca de cookie durante a captura',async t=>{
  const f=setup(t),before=counters(f.db);
  let reads=0;
  const c=f.make({sessionToken:()=>++reads===1?'offline-session-1':'offline-session-2'});
  await assert.rejects(f.open({collector:c}),/B2_READ_SESSION/);
  assert.deepEqual(counters(f.db),before);
});
test('adaptador mede o prazo depois da última observação assíncrona',async t=>{
  const f=setup(t),before=counters(f.db);
  let observations=0;
  const c=f.make({observeDeployment:async()=>{
    if (++observations===2) f.advance(60_001);
    return f.active;
  }});
  await assert.rejects(f.open({collector:c}),/B2_READ_STALE/);
  assert.deepEqual(counters(f.db),before);
});
test('adaptador recusa a leitura da retomada após perda da sessão e preserva a intenção',async t=>{
  const f=setup(t), j=await f.open();
  try {
    await j.authorize('edit',f.req);
    f.db.exec("UPDATE users SET role='client' WHERE id=1");
    const before=counters(f.db);
    await assert.rejects(j.recover('edit'),/B2_READ_ACTOR/);
    assert.deepEqual(counters(f.db),before);
    f.db.exec("UPDATE users SET role='super_admin' WHERE id=1");
    assert.deepEqual(await j.recover('edit'),{state:'unconfirmed'});
  } finally {j.close();}
});
test('adaptador recusa rotas fora do recibo e a consulta da sessão',async t=>{
  const f=setup(t),before=counters(f.db);
  for (const path of ['/api/session',management+'/operations/'+randomUUID(),
    '/api/admin/audit/frame%3A1',management+'/organizations/942','https://example.invalid']) {
    await assert.rejects(f.collector.inView(view=>view.read(path)), /B2_READ_RECEIPT_ROUTE/);
  }
  assert.deepEqual(counters(f.db),before);
});
test('adaptador recusa operação apontando para o controle antes de expor o recibo',async t=>{
  const f=setup(t), key=randomUUID();
  f.db.prepare(`INSERT INTO organization_management_operations(id,actor_id,idempotency_key,payload_hash,kind,payload_json)
    VALUES(?,1,?,'local','change','[{"id":942}]')`).run(randomUUID(),key);
  const before=counters(f.db);
  await assert.rejects(f.collector.inView(view=>view.read(management+'/operations/by-key?key='+key)), /B2_READ_OPERATION_SCOPE/);
  assert.deepEqual(counters(f.db),before);
});
