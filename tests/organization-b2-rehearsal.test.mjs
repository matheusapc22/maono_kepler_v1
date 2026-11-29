import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {authorizeBrowserWrite,digest,management,openRehearsal,reason} from '../scripts/acceptance/organization-b2-rehearsal.mjs';

function fixture(t) {
  const folder=mkdtempSync(join(tmpdir(),'b2-contract-'));
  const path=join(folder,'journal.sqlite'),runId=randomUUID(),session=randomUUID();
  let time=Date.now();
  const manifest={environment:'loopback',database:'synthetic-sqlite-b2',origin:'http://127.0.0.1:32001',
    productSha:'c'.repeat(40),assetDigest:'b'.repeat(64),operatorDigest:'d'.repeat(64),run:1,attempt:1,
    runId,actor:1,sessionRef:digest([runId,session]),openedAt:time,preflightAt:time,editUntil:time+600_000,closeAt:time+1_200_000};
  const base={...manifest,persistedDescriptionDigest:digest([runId,'Original']),role:'super_admin',audit:true,operationsAudit:true,links:digest(['membership']),storage:digest(['storage']),
    target:{id:941,slug:'fixture-b2-target',active:true,storageStatus:'READY',name:'QA B2',description:'Original',version:4},
    control:{id:942,slug:'fixture-b2-control',active:true,storageStatus:'READY',name:'Controle',description:'Estável',version:1}};
  const marker='Ensaio local B2 '+runId;
  const body={kind:'change',items:[{id:941,version:4,reason,name:'QA B2',description:marker}]};
  const journal=openRehearsal(path,manifest,base,()=>time),key=randomUUID(),op=randomUUID();
  const journals=[journal];
  function reopen(clock) {
    const next=openRehearsal(path,manifest,undefined,clock);
    journals.push(next);
    return next;
  }
  t.after(()=>{
    for (const handle of journals.reverse()) handle.close();
    rmSync(folder,{recursive:true,force:true});
  });
  return {journal,reopen,path,manifest,base,body,key,op,session,marker,setTime:n=>{time=n;}};
}

const snapshotChanges=[
  ['alvo',s=>s.target.id=942],['slug do alvo',s=>s.target.slug='outro'],
  ['controle',s=>s.control.id=941],['slug do controle',s=>s.control.slug='outro'],
  ['estado do controle',s=>s.control.version++],['escopo do banco',s=>s.database='maono_maps'],
  ['origem',s=>s.origin='https://maono.invalid'],['papel',s=>s.role='client'],
  ['ator',s=>s.actor=2],['sessão',s=>s.sessionRef='0'.repeat(64)],['auditoria da gestão',s=>s.audit=false],
  ['auditoria da API',s=>s.operationsAudit=false],['storage',s=>s.storage=digest(['troca'])],
  ['vínculos',s=>s.links=digest([])],['versão',s=>s.target.version++],['valor anterior',s=>s.target.description='terceiro'],
  ['revisão do produto',s=>s.productSha='f'.repeat(40)],['assets',s=>s.assetDigest='e'.repeat(64)],
  ['código do operador',s=>s.operatorDigest='f'.repeat(64)],['tentativa',s=>s.attempt++],
  ['run',s=>s.run++],['id da coleta',s=>s.runId=randomUUID()]
];
for (const [label,change] of snapshotChanges) test('recusa mudança de '+label,t=>{
  const f=fixture(t),s=structuredClone(f.base); change(s);
  assert.throws(()=>f.journal.claim('edit',s,f.key,f.body),/B2_/);
  f.journal.claim('edit',f.base,f.key,f.body);
});
for (const [label,change] of [
  ['campo extra',b=>b.items[0].ownerId=2],['alvo do envio',b=>b.items[0].id=942],['nome alterado',b=>b.items[0].name='outro'],
  ['segunda organização',b=>b.items.push(b.items[0])],['tipo',b=>b.kind='pause']
]) test('recusa payload com '+label,t=>{
  const f=fixture(t),body=structuredClone(f.body);change(body);
  assert.throws(()=>f.journal.claim('edit',f.base,f.key,body),/B2_REQUEST/);
});

test('recusa preflight antigo, prazo da edição e reabertura com outro manifesto',t=>{
  const f=fixture(t),m={...f.manifest,preflightAt:f.manifest.openedAt-901_000};
  assert.throws(()=>openRehearsal(join(f.path,'..','stale.sqlite'),m,f.base),/B2_STALE_PREFLIGHT/);
  f.setTime(f.manifest.editUntil);
  assert.throws(()=>f.journal.claim('edit',f.base,f.key,f.body),/B2_EDIT_DEADLINE/);
  assert.throws(()=>openRehearsal(f.path,{...f.manifest,runId:randomUUID()}),/B2_JOURNAL_SCOPE/);
});

test('recusa originais ambíguos ou normalizados pelo formulário',t=>{
  const f=fixture(t);
  for (const description of [null,'',' x ']) {
    const base=structuredClone(f.base);base.target.description=description;base.persistedDescriptionDigest=digest([f.manifest.runId,description]);
    assert.throws(()=>openRehearsal(join(f.path,'..','original.sqlite'),f.manifest,base),/B2_ORIGINAL_NOT_RESTORABLE/);
  }
});

test('um processo interrompido após reservar não pode autorizar outro envio',async t=>{
  const f=fixture(t);
  const mod=new URL('../scripts/acceptance/organization-b2-rehearsal.mjs',import.meta.url).href;
  const child="const {openRehearsal}=await import(process.argv[1]); const [path,m,s,k,b]=JSON.parse(process.argv[2]); openRehearsal(path,m).claim('edit',s,k,b); process.exit(0);";
  execFileSync(process.execPath,['--input-type=module','-e',child,mod,JSON.stringify([f.path,f.manifest,f.base,f.key,f.body])]);
  assert.throws(()=>f.journal.claim('edit',f.base,randomUUID(),f.body),/B2_INTENT_ALREADY_RESERVED/);
  await assert.rejects(f.journal.step('edit',()=>f.base,f.op,{retry:false},()=>{}),/B2_RECOVERY_READ_ONLY/);
  const paths=[];
  const result=await f.journal.recover('edit',()=>f.base,path=>{paths.push(path);return {operation:null};});
  assert.deepEqual(result,{state:'unconfirmed'});
  assert.deepEqual(paths,[management+'/operations/by-key?key='+f.key]);
  assert.throws(()=>f.journal.claim('restore',f.base,randomUUID(),f.body),/B2_EDIT_UNCONFIRMED/);
});

test('a chave só abre o seu step uma vez, revalida o estado após resolver a chave',async t=>{
  const f=fixture(t);f.journal.claim('edit',f.base,f.key,f.body);
  const read=async()=>({operation:{id:f.op,kind:'change',done:false,items:[{}]}});
  await assert.rejects(f.journal.step('edit',()=>f.base,randomUUID(),{retry:false},read),/OPERATION_MISMATCH/);
  await assert.rejects(f.journal.step('edit',()=>f.base,f.op,{retry:true},read),/STEP_SCOPE/);
  const changed=structuredClone(f.base);changed.control.version++;
  await assert.rejects(f.journal.step('edit',()=>changed,f.op,{retry:false},read),/DRIFT/);
  await f.journal.step('edit',()=>f.base,f.op,{retry:false},read);
  await assert.rejects(f.journal.step('edit',()=>f.base,f.op,{retry:false},read),/STEP_ALREADY_RESERVED/);
});

test('recuperação valida o recibo, o ator, o evento e a releitura antes de liberar a restauração',async t=>{
  const f=fixture(t);f.journal.claim('edit',f.base,f.key,f.body);
  const op={id:f.op,kind:'change',done:false,items:[{}]};
  await f.journal.step('edit',()=>f.base,f.op,{retry:false},()=>({operation:op}));
  Object.assign(op,{done:true,items:[{state:'succeeded',result:{id:941}}]});
  const event={entry:{id:'frame:12',action:'organization.update',result:'succeeded',actor:{id:1},organization:{id:941}},
    technical:{originalActor:{id:1},source:'organization_operation',operationId:f.op,version:4}};
  const read=path=>path.includes('/by-key?')?{operation:op}:path.startsWith(management)?op:
    path.includes('/operations/')?{eventId:'frame:12'}:event;
  const s=structuredClone(f.base);s.target.description=f.marker;s.target.version++;s.persistedDescriptionDigest=digest([f.manifest.runId,f.marker]);
  for (const [obj,k,v] of [[event.technical,'operationId',randomUUID()],[event.entry.actor,'id',2],
    [event.technical,'version',5],[event.entry.organization,'id',942],[event.entry,'id','frame:11']]) {
    const old=obj[k];obj[k]=v;
    await assert.rejects(f.journal.recover('edit',()=>s,read),/B2_AUDIT/);
    obj[k]=old;
  }
  await assert.rejects(f.journal.recover('edit',()=>f.base,read),/DRIFT/);
  assert.throws(()=>f.journal.claim('restore',s,randomUUID(),{}),/EDIT_UNCONFIRMED/);
  const proof=await f.journal.recover('edit',()=>s,read);assert.equal(proof.state,'verified');
  const body=structuredClone(f.body);Object.assign(body.items[0],{version:5,description:'Original'});
  const changed=structuredClone(s);changed.target.version++;changed.target.description='Outra edição';
  assert.throws(()=>f.journal.claim('restore',changed,randomUUID(),body),/DRIFT/);
  f.setTime(f.manifest.closeAt);assert.throws(()=>f.journal.claim('restore',s,randomUUID(),body),/EXPIRED/);
  f.setTime(f.manifest.closeAt-1);f.journal.claim('restore',s,randomUUID(),body);
});

test('o adaptador recusa escrita externa, consulta mutante e troca de sessão antes de transmitir',async t=>{
  const f=fixture(t);
  const req={url:f.manifest.origin+management+'/operations',method:'POST',body:f.body,
    headers:{cookie:'maono_session='+f.session,'idempotency-key':f.key}};
  const deny=()=>assert.fail('rota recusada não deveria ler a aplicação');
  const attempt=r=>authorizeBrowserWrite(f.journal,f.manifest,'edit',r,deny,deny);
  await assert.rejects(attempt({...req,url:'https://maono.invalid'+management+'/operations'}),/WRITE_ROUTE/);
  await assert.rejects(attempt({...req,url:req.url+'/'+f.op+'/consult'}),/WRITE_ROUTE/);
  await assert.rejects(attempt({...req,method:'DELETE'}),/WRITE_ROUTE/);
  await assert.rejects(attempt({...req,headers:{...req.headers,cookie:'maono_session=outra'}}),/WRITE_SESSION/);
});

async function pendingRestore(t) {
  const f=fixture(t);
  const s=structuredClone(f.base);
  const edit={id:f.op,kind:'change',done:false,items:[{index:0,state:'pending',attempts:0,result:null}]};
  const restore={...structuredClone(edit),id:randomUUID()};
  const restoreKey=randomUUID();
  const eventFor=(op,id,version,result)=>({
    entry:{id,action:'organization.update',result,actor:{id:1},organization:{id:941}},
    technical:{originalActor:{id:1},source:'organization_operation',operationId:op.id,version}
  });
  const editEvent=eventFor(edit,'frame:3',4,'succeeded');
  const authorized=eventFor(restore,'frame:5',5,'authorized');
  const read=async path=>{
    if (path===management+'/operations/by-key?key='+f.key) return {operation:edit};
    if (path===management+'/operations/by-key?key='+restoreKey) return {operation:restore};
    for (const [op,event] of [[edit,editEvent],[restore,authorized]]) {
      if (path===management+'/operations/'+op.id) return op;
      if (path==='/api/admin/audit/operations/'+op.id) return {eventId:event.entry.id};
      if (path==='/api/admin/audit/'+encodeURIComponent(event.entry.id)) return event;
    }
    assert.fail('Leitura fora da operação original');
  };
  f.journal.claim('edit',s,f.key,f.body);
  await f.journal.step('edit',()=>s,edit.id,{retry:false},read);
  edit.done=true;edit.items=[{index:0,state:'succeeded',attempts:1,result:{id:941}}];
  Object.assign(s.target,{description:f.marker,version:5});
  s.persistedDescriptionDigest=digest([f.manifest.runId,f.marker]);
  await f.journal.recover('edit',()=>s,read);
  const back=structuredClone(f.body);
  Object.assign(back.items[0],{version:5,description:'Original'});
  f.journal.claim('restore',s,restoreKey,back);
  const reopened=f.reopen(()=>f.manifest.openedAt+1);
  const pending=await reopened.recover('restore',()=>s,read);
  assert.deepEqual(pending,{state:'pending',operation:restore.id});
  const approval={action:'advance-pending-restore-once',operation:restore.id,manifestDigest:digest(f.manifest),version:5};
  const resume=(journal=reopened,decision=approval,getSnapshot=()=>s)=>
    journal.resumePendingRestore(decision,restore.id,{retry:false},getSnapshot,read);
  return {...f,s,authorized,restore,read,approval,reopened,resume};
}

test('a intervenção exige autorização específica para a restauração observada',async t=>{
  const f=await pendingRestore(t);
  for (const decision of [undefined,{...f.approval,operation:f.op},{...f.approval,manifestDigest:'0'.repeat(64)},
    {...f.approval,version:4},{...f.approval,action:'edit'}]) {
    await assert.rejects(f.reopened.resumePendingRestore(decision,f.restore.id,{retry:false},()=>f.s,f.read),/RESUME_APPROVAL/);
  }
  await assert.rejects(f.reopened.resumePendingRestore({...f.approval,operation:f.op},f.op,{retry:false},()=>f.s,f.read),/RESTORE_NOT_AVAILABLE/);
  await assert.rejects(f.reopened.resumePendingRestore(f.approval,f.restore.id,{retry:true},()=>f.s,f.read),/STEP_SCOPE/);
  await assert.rejects(f.reopened.step('restore',()=>f.s,f.restore.id,{retry:false},f.read),/RECOVERY_READ_ONLY/);
  const req={url:f.manifest.origin+management+'/operations',method:'POST',headers:{cookie:'maono_session='+f.session},body:f.body};
  await assert.rejects(authorizeBrowserWrite(f.reopened,f.manifest,'restore',req,()=>f.s,f.read,f.approval),/RESUME_ROUTE/);
});

test('recusa item já iniciado ou terminal e exige o evento autorizado do mesmo ator, alvo e versão',async t=>{
  const f=await pendingRestore(t);
  const item=f.restore.items[0], event=f.authorized;
  for(const [object,field,value,code] of [
    [item,'index',1,/RESTORE_NOT_PENDING/],[item,'attempts',1,/RESTORE_NOT_PENDING/],
    [item,'state','running',/RESTORE_NOT_PENDING/],[f.restore,'done',true,/RESTORE_NOT_PENDING/],
    [event.entry,'result','succeeded',/AUDIT/],[event.entry.organization,'id',942,/AUDIT/],
    [event.technical.originalActor,'id',2,/AUDIT/],[event.technical,'version',4,/AUDIT/],
    [event.technical,'operationId',f.op,/AUDIT/]]) {
    const original=object[field];object[field]=value;
    await assert.rejects(f.resume(),code);
    object[field]=original;
  }
  await f.resume();
});

test('a última releitura barra mudança de marcador, versão, vínculos, controle e sessão',async t=>{
  const f=await pendingRestore(t);
  for(const change of [s=>s.target.description='concorrente',s=>s.target.version++,
    s=>s.persistedDescriptionDigest=digest('outro'),s=>s.links=digest(['novo']),s=>s.control.version++,
    s=>s.sessionRef='0'.repeat(64)]) {
    const drift=structuredClone(f.s);change(drift);
    let reads=0;
    await assert.rejects(f.resume(f.reopened,f.approval,()=>++reads===1?f.s:drift),/B2_(VALUE_OR_VERSION_DRIFT|CONTROL_OR_LINK_DRIFT|SCOPE_sessionRef)/);
    assert.equal(reads,2);
  }
  f.setTime(f.manifest.closeAt);
  await assert.rejects(f.resume(f.journal),/B2_EXPIRED/);
});

test('dois operadores só conseguem reservar um envio e uma queda antes do transporte mantém a recuperação em leitura',async t=>{
  const f=await pendingRestore(t);
  const results=await Promise.allSettled([f.resume(),f.resume(f.journal)]);
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
  assert.match(String(results.find(r=>r.status==='rejected').reason),/STEP_ALREADY_RESERVED|RESTORE_NOT_AVAILABLE/);
  const restart=openRehearsal(f.path,f.manifest);
  try {
    const receipt=await restart.recover('restore',()=>f.s,f.read);
    assert.deepEqual(receipt,{state:'pending',operation:f.restore.id});
    await assert.rejects(f.resume(restart),/RESTORE_NOT_AVAILABLE/);
  } finally {restart.close();}
});
