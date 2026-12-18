import assert from 'node:assert/strict';
import test from 'node:test';
import { fixture, localStorage, storeConfig, register } from './helpers/project-save-operation-fixture.mjs';
import { persistenceFixture, interruption } from './helpers/project-persistence-fixture.mjs';
import { processProjectSaveOperation, acquireProjectSaveUpload, recoverProjectSaveUpload } from '../functions/_lib/project-save-operations.js';
import { uploadProjectSaveOperationPayload, verifyStoredProjectSaveOperation, recoverStoredProjectSaveOperation } from '../functions/_lib/project-save-operation-payload.js';
import { DropboxMapConfigRepository } from '../functions/_lib/dropbox-map-config-repository.js';
import { readPublishedProjectConfig } from '../functions/_lib/project-config-service.js';
import { isSegmentedMapConfigRef } from '../functions/_lib/map-config-storage-ref.js';
import { dropboxContentHashHex } from '../functions/_lib/dropbox-content-hash.js';
import { openSegmentedMapConfig, readMapConfigIndex, segmentedResponse } from '../functions/_lib/map-config-parts.js';
import { openLinkedConfig } from '../functions/api/organizations/[id]/files/[fileId]/download.js';

const text = new TextEncoder();
const project = { id: 5, organization_id: 2, dropbox_root_path: '/offline/b/map' };
const data = (id, value) => ({ info:{ id }, data:{ allData:[[{
  type:'Feature', geometry:{type:'Point',coordinates:[-45, -20]}, properties:{ value }
}]] } });
const map = (zoom=1, label='Maõno') => ({
  version:'v1', config:{ mapState:{zoom}, custom:'🗺️', nested:{ datasets:[{}] } },
  datasets:[data('d1', 'A,"]}'), data('d2', label)], meta:{title:'sem alterações'}
});
const objects = (f, suffix) => [...f.objects.keys()].filter(name=>name.endsWith(suffix));
const body = (bytes, step) => {
  let i=0;
  return new ReadableStream({ pull(c) {
    if(i>=bytes.length) return c.close();
    c.enqueue(bytes.subarray(i,i+step));
    i+=step;
  } });
};
const operation = async (bytes, id, extra={}) => ({
  id, project_id:project.id, organization_id:project.organization_id, upload_epoch:1,
  size_bytes:bytes.length, checksum:await dropboxContentHashHex(bytes), checksum_algorithm:'dropbox-content-hash',
  serialization_version:1, schema_name:'legacy-kepler', schema_version:1, config_version:'v1',
  stage:'UPLOAD_PARTS_V1', ...extra
});
async function readUnpublished(f, ref) {
  const index = await readMapConfigIndex(f.env, ref);
  return new Uint8Array(await segmentedResponse(f.env, ref.project, index).arrayBuffer());
}
async function upload(f, doc, id, step=65536, scope=project) {
  const bytes=text.encode(typeof doc==='string' ? doc : JSON.stringify(doc));
  const op=await operation(bytes,id,{organization_id:scope.organization_id,project_id:scope.id});
  const opts={project:scope, operation:op};
  const artifact=await uploadProjectSaveOperationPayload(f.env,{...opts,body:body(bytes,step)});
  assert.equal(artifact.storageProviderHash,op.checksum);
  assert.equal(artifact.sizeBytes,bytes.length);
  assert.ok(isSegmentedMapConfigRef(artifact.storageRef));
  const verified=await verifyStoredProjectSaveOperation(f.env,{
    project:scope,operation:{...op,stage:'VERIFY',storage_ref:artifact.storageRef}
  });
  assert.equal(verified.storageRef,artifact.storageRef);
  const repo=new DropboxMapConfigRepository(f.env);
  const ref={project:scope, storageRef:artifact.storageRef, revision:1};
  assert.deepEqual(await readUnpublished(f,ref),bytes);
  await assert.rejects(repo.getRevision(ref),{code:'MAP_CONFIG_STORAGE_INTEGRITY_MISMATCH'});
  assert.equal((await repo.getMetadata(ref)).providerHash,op.checksum);
  return { bytes, op, ref, artifact };
}

test('zoom, metadata, changing one table and reordering tables reuse unchanged objects in Dropbox',async t=>{
  const f=persistenceFixture(t);
  const first=await upload(f,map(),'first',1);
  assert.equal(objects(f,'.bin').length,2);
  const second=await upload(f,map(12),'second',7);
  assert.equal(objects(f,'.bin').length,2);
  assert.notEqual(first.artifact.storageRef,second.artifact.storageRef);
  const next=map(12,'outra geometria ou atributo');
  await upload(f,next,'third',29);
  assert.equal(objects(f,'.bin').length,3);
  next.datasets.reverse();
  await upload(f,next,'fourth');
  assert.equal(objects(f,'.bin').length,3);
  assert.equal(objects(f,'.parts-v1').length,4);
  assert.equal(f.calls.filter(c=>c.op==='upload').length,7);
  assert.ok(f.calls.filter(c=>c.op==='upload').every(c=>c.args.mode==='add' && c.args.strict_conflict));
  assert.equal(f.calls.filter(c=>c.op==='delete_v2').length,0);
  assert.deepEqual(await readUnpublished(f,first.ref),first.bytes);
});

test('same root across projects or organizations cannot share objects or read other references',async t=>{
  const f=persistenceFixture(t);
  const saved=await upload(f,map(),'one');
  for(const scope of [{...project,id:7},{...project,organization_id:3}]) {
    await upload(f,map(),'one',4096,scope);
    await assert.rejects(openSegmentedMapConfig(f.env,{...saved.ref,project:scope}),{code:'MAP_CONFIG_STORAGE_REF_MISMATCH'});
  }
  assert.equal(objects(f,'.bin').length,6);
  await assert.rejects(verifyStoredProjectSaveOperation(f.env,{project,operation:{...saved.op,id:'another',storage_ref:saved.ref.storageRef}}),
    {code:'MAP_CONFIG_STORAGE_REF_MISMATCH'});
});

test('large UTF-8 dataset crosses multiple 4 MiB blocks without changing bytes, including whitespace and escapes',async t=>{
  const f=persistenceFixture(t);
  const document=map(13,'🗺'.repeat(2*1024*1024+1));
  const raw=JSON.stringify(document,null,2).replace('"datasets": [\n    {\n      "info"', '"data\\u0073ets": [\n    {\n      "info"');
  await upload(f,raw,'large-map',49157);
  assert.equal(objects(f,'.bin').length,4);
  await upload(f,raw.replace('"zoom": 13','"zoom": 4'),'large-zoom',32768);
  assert.equal(objects(f,'.bin').length,4);
  assert.ok([...f.objects.values()].every(obj=>obj.bytes.length<=4194304));
});

test('many tiny datasets, empty tables and no data stay bounded and byte exact',async t=>{
  const f=persistenceFixture(t);
  for(const n of [0,1,16,17,500]) {
    const doc={version:'v1',datasets:Array.from({length:n},(_,i)=>i%2 ? {} : {id:String(i)}),config:{}};
    await upload(f,doc,'map'+n,5);
  }
  assert.ok(objects(f,'.bin').length<20);
});

test('lost manifest upload response is reconciled, retries do not duplicate the document',async t=>{
  let lost=false;
  const f=persistenceFixture(t,{afterProvider({op,args}) {
    if(op==='upload' && args.path.endsWith('.parts-v1') && !lost) {
      lost=true; throw interruption('DROPBOX_TIMEOUT');
    }
  }});
  const {op,ref}=await upload(f,map(),'retry');
  assert.ok(lost);
  const recovered=await recoverStoredProjectSaveOperation(f.env,{project,operation:op});
  assert.equal(recovered.storageRef,ref.storageRef);
  assert.equal(await recoverStoredProjectSaveOperation(f.env,{project,operation:{...op,upload_epoch:2}}),null);
  assert.equal((await uploadProjectSaveOperationPayload(f.env,{project,operation:op,body:null})).idempotent,true);
  assert.equal(f.objects.size,3);
});

test('a corrupted manifest or missing/altered part cannot be published or served',async t=>{
  const f=persistenceFixture(t);
  const {ref,op}=await upload(f,map(),'corruption');
  const check=()=>verifyStoredProjectSaveOperation(f.env,{project,operation:{...op,storage_ref:ref.storageRef}});
  const index=objects(f,'.parts-v1')[0], key=objects(f,'.bin')[0];
  f.objects.get(index).bytes[8]^=1;
  await assert.rejects(check(),{code:'MAP_CONFIG_STORAGE_INTEGRITY_MISMATCH'});
  f.objects.get(index).bytes[8]^=1;
  f.objects.get(key).bytes[4]^=1;
  await assert.rejects(check(),{code:'MAP_CONFIG_STORAGE_INTEGRITY_MISMATCH'});
  f.objects.delete(key);
  await assert.rejects(check(),{code:'DROPBOX_PATH_NOT_FOUND'});
});

test('invalid JSON or mismatched checksum never commits a manifest',async t=>{
  const f=persistenceFixture(t);
  await assert.rejects(upload(f,'{"version":"v1"}','missing-fields'),{code:'INVALID_KEPLER_CONFIG'});
  const bytes=text.encode(JSON.stringify(map()));
  await assert.rejects(uploadProjectSaveOperationPayload(f.env,{project,operation:await operation(bytes,'bad',{checksum:'0'.repeat(64)}),body:bytes}),
    {code:'PROJECT_CONFIG_INTEGRITY_MISMATCH'});
  assert.equal(f.objects.size,0);
});

test('unverified multi-block payloads never commit data files, even with the wrong final hash',async t=>{
  const f=persistenceFixture(t);
  const bytes=text.encode(JSON.stringify(map(2,'Y'.repeat(8*1024*1024+3072))));
  const op=await operation(bytes,'interrupted',{checksum:'0'.repeat(64)});
  await assert.rejects(uploadProjectSaveOperationPayload(f.env,{project,operation:op,body:body(bytes,262144)}),
    {code:'PROJECT_CONFIG_INTEGRITY_MISMATCH'});
  assert.ok(f.calls.some(c=>c.op==='upload_session/start'));
  assert.ok(!f.calls.some(c=>c.op==='upload_session/finish'||c.op==='upload'||c.op==='delete_v2'));
  assert.equal(f.objects.size,0);
});

test('folder preparation is not repeated per part and unchanged parts require no further uploads',async t=>{
  const f=persistenceFixture(t);
  const doc=map();
  doc.datasets=Array.from({length:16},(_,i)=>data('item-'+i,'k'.repeat(1024)));
  const raw=text.encode(JSON.stringify(doc));
  for (const id of ['first','second']) {
    const before=f.calls.length;
    const op=await operation(raw,id);
    await uploadProjectSaveOperationPayload(f.env,{project,operation:op,body:raw});
    const calls=f.calls.slice(before);
    assert.equal(calls.filter(c=>c.op==='upload').length,id==='first'?17:1);
    assert.ok(calls.filter(c=>c.op==='create_folder_v2').length<=3);
    assert.ok(calls.length<50);
  }
});

test('mixed legacy and segmented revisions, reader rollback and organization download',async t=>{
  const f=localStorage(fixture(t));
  const publish=async (config,id)=>{
    const op=await storeConfig(f,config,id);
    const save=await processProjectSaveOperation(f.env,{operation:op});
    assert.equal(save.state,'PUBLISHED');
    assert.deepEqual((await readPublishedProjectConfig(f.env,f.project())).config,config);
    return op;
  };
  const legacy=await publish(map(),'legacy-save-00001');
  assert.equal(isSegmentedMapConfigRef(legacy.storage_ref),false);
  f.env.PROJECT_CONFIG_PARTS_V1='true';
  const large=map(11,'área'.repeat(1500));
  const current=await publish(large,'segmented-save-0002');
  assert.equal(isSegmentedMapConfigRef(current.storage_ref),true);
  f.env.PROJECT_CONFIG_PARTS_V1='false';
  const repo=new DropboxMapConfigRepository(f.env);
  assert.equal((await readPublishedProjectConfig(f.env,f.project())).config.config.mapState.zoom,11);
  assert.deepEqual((await repo.getRevision({project:f.project(),revision:1,storageRef:legacy.storage_ref})).bytes,text.encode(JSON.stringify(map())));
  const file={id:23,organization_id:1,project_id:1,is_project:1,file_type:'json',dropbox_path:'/a/map/config.kepler.json'};
  f.sqlite.exec("INSERT INTO organization_files(id,organization_id,project_id,name,file_name,dropbox_path,is_project,active) VALUES (23,1,1,'test.json','config.kepler.json','/a/map/config.kepler.json',1,1); UPDATE projects SET organization_file_id=23 WHERE id=1");
  const user={id:1,role:'owner',activeOrganizationId:1};
  const linked=await openLinkedConfig(f.env,user,1,file);
  assert.deepEqual(await linked.json(),large);
  assert.equal(await openLinkedConfig(f.env,user,1,{...file,is_project:0}),null);
  assert.equal(await openLinkedConfig(f.env,user,2,file),null);
  await assert.rejects(openLinkedConfig(f.env,user,1,{...file,dropbox_path:'/a/documents/elsewhere'}),{status:404});
  await assert.rejects(openLinkedConfig(f.env,{id:4,role:'viewer'},1,file),{status:404});
  await publish(map(12),'legacy-save-00003');
  assert.deepEqual((await repo.getRevision({project:f.project(),revision:2,storageRef:current.storage_ref})).bytes,text.encode(JSON.stringify(large)));
});

test('historical reads require the exact published revision even with no caller checksum',async t=>{
  const f=localStorage(fixture(t));
  f.env.PROJECT_CONFIG_PARTS_V1='true';
  const first=map(1,'X'.repeat(5000));
  const op=await storeConfig(f,first,'history-first-001');
  assert.equal((await processProjectSaveOperation(f.env,{operation:op})).state,'PUBLISHED');
  const second=await storeConfig(f,map(2,'X'.repeat(5000)),'history-second-002');
  assert.equal((await processProjectSaveOperation(f.env,{operation:second})).state,'PUBLISHED');
  f.env.PROJECT_CONFIG_PARTS_V1='false';
  const repo=new DropboxMapConfigRepository(f.env);
  const ref={project:f.project(),revision:1,storageRef:op.storage_ref};
  assert.deepEqual((await repo.getRevision(ref)).bytes,text.encode(JSON.stringify(first)));
  for (const overrides of [{revision:2},{revision:null},{revision:3},{checksum:second.checksum},{sizeBytes:op.size_bytes+1}]) {
    await assert.rejects(repo.getRevision({...ref,...overrides}),{code:'MAP_CONFIG_STORAGE_INTEGRITY_MISMATCH'});
  }
  f.env.STORAGE_DRIVER='dropbox';
  await assert.rejects(repo.getRevision(ref),{code:'MAP_CONFIG_STORAGE_INTEGRITY_MISMATCH'});
});

test('avoid overhead on small maps and maps without tables',async t=>{
  const f=localStorage(fixture(t));
  f.env.PROJECT_CONFIG_PARTS_V1='true';
  for(const doc of [map(),{version:'v1',datasets:[],config:{title:'X'.repeat(5000)}}]) {
    const op=await storeConfig(f,doc,'single-file-'+doc.datasets.length);
    assert.equal(isSegmentedMapConfigRef(op.storage_ref),false);
    assert.equal((await processProjectSaveOperation(f.env,{operation:op})).state,'PUBLISHED');
  }
  assert.equal(f.row('SELECT count(*) n FROM local_storage_objects').n,2);
});

test('expired upload recovers the committed index with writes switched off, before D1 records it',async t=>{
  const f=localStorage(fixture(t));
  f.env.PROJECT_CONFIG_PARTS_V1='true';
  const bytes=text.encode(JSON.stringify(map(1,'Z'.repeat(6500))));
  const registered=await register(f,'recover-segmented-001',{manifest:{
    sizeBytes:bytes.length, checksum:await dropboxContentHashHex(bytes), checksumAlgorithm:'dropbox-content-hash',
    serializationVersion:1, configVersion:'v1', datasetCount:2,
  }});
  const op=await acquireProjectSaveUpload(f.env,{operation:registered});
  assert.equal(op.stage,'UPLOAD_PARTS_V1');
  await uploadProjectSaveOperationPayload(f.env,{project:f.project(),operation:op,body:bytes});
  f.env.PROJECT_CONFIG_PARTS_V1='false';
  f.sqlite.exec("UPDATE project_save_operations SET lease_until=0");
  const recovered=await recoverProjectSaveUpload(f.env,{operation:op});
  assert.equal(recovered.state,'PAYLOAD_STORED');
  assert.equal((await processProjectSaveOperation(f.env,{operation:recovered})).state,'PUBLISHED');
  assert.equal(f.row('SELECT count(*) n FROM local_storage_objects').n,3);
});
