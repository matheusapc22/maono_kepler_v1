import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fixture } from './helpers/project-preview-fixture.mjs';
import { storeConfig } from './helpers/project-save-operation-fixture.mjs';
import { listLocalStorageFolder } from '../functions/_lib/local-storage.js';
import { processProjectSaveOperation } from '../functions/_lib/project-save-operations.js';
import { manifestLinks, storageInventory } from '../scripts/storage/inventory.mjs';
import { previewArtifactFileName } from '../functions/_lib/project-preview-payload.js';

const select = readFileSync(new URL('../scripts/storage/inventory.sql',import.meta.url),'utf8');
const root = '/private-org/project-name';
const base = {org:1,project:7};
const project = {...base,kind:'project',root,file:'map.json',active:1,lifecycle:'ACTIVE',revision:0};
const rows = (...items) => items.map(record => ({record:JSON.stringify(record),total:items.length}));
const page = (...entries) => ({entries,has_more:false});
function file(name, size = 25, hash = 'b', folder = root) {
  return {'.tag':'file', path_lower:folder+'/'+name, id:'private:'+folder+'/'+name,
    size,rev:'sensitive',content_hash:hash.repeat(64)};
}
const extra = file('config.o1.p7.op-unused.u4.json');
const map = file('map.json');
const summarize = (items,files,links) => storageInventory(rows(...items),page(...files),links).projects[0];

test('one read-only SQL export joins both ledgers without counting receipts twice', async t => {
  const f = await fixture(t);
  const op = await f.ready();
  f.sqlite.exec('PRAGMA query_only=ON');
  const data = f.sqlite.prepare(select).all();
  assert.ok(!JSON.stringify(data).includes('owner@save.invalid'));
  const revision = JSON.parse(data.find(row => JSON.parse(row.record).kind === 'revision').record);
  const id = revision.ref.split('/').at(-3);
  const entries = page({...file('config.o1.p1.op-'+id+'.u1.json',100,'a','/a/map'),rev:revision.version},
    {...file(previewArtifactFileName(op),op.size_bytes,'c','/a/map'),rev:op.storage_provider_version},
    file('config.kepler.json',30,'a','/b/other'));
  const report = storageInventory([{success:true,results:data}],entries);
  const [first,second] = report.projects;
  assert.equal(first.logicalRevisionBytes,100+op.size_bytes);
  assert.equal(first.physical.bytes,first.logicalRevisionBytes);
  assert.equal(first.current.files,2);
  assert.deepEqual(first.holds,[]);
  assert.equal(first.shared.files,0);
  assert.equal(second.current.files,1);
  assert.equal(report.physical.files,3);
  assert.equal(report.authorizedDeletions,0);
  assert.equal(report.mode,'dry-run');
});

test('local saves reuse one dataset and one PNG across three published zoom levels', async t => {
  const f = await fixture(t,{publishSave:false});
  f.env.PROJECT_CONFIG_PARTS_V1 = 'true';
  f.env.PROJECT_PREVIEW_DEDUP_V1 = 'true';
  const config = JSON.parse(readFileSync(new URL('./fixtures/maps/golden/map-geojson-polygon.kepler.json',import.meta.url)));
  const table = config.datasets[0].data;
  const geometry = table.allData[0][1];
  table.allData = Array.from({length:1000},(_,i) => ['area-'+i,geometry,i]);
  for (let revision = 1; revision <= 3; revision++) {
    config.config.mapState.zoom = 5 + revision;
    const operation = await storeConfig(f,config,'save-inventory-'+revision);
    assert.equal((await processProjectSaveOperation(f.env,{operation})).state,'PUBLISHED');
    const op = await f.register({revision,operationId:'preview-inventory-'+revision,
      saveOperationId:operation.operation_id,configChecksum:operation.checksum});
    assert.equal((await f.process(await f.upload(op))).state,'READY');
  }
  f.sqlite.exec('PRAGMA query_only=ON');
  const links = {};
  for (const row of f.sqlite.prepare("SELECT content FROM local_storage_objects WHERE path LIKE '%.parts-v1'").all()) {
    Object.assign(links,manifestLinks(row.content));
  }
  const listing = await listLocalStorageFolder(f.env,f.project().dropbox_root_path);
  const [result] = storageInventory(f.sqlite.prepare(select).all(),listing,links).projects;
  assert.equal(result.types.manifest.files,3);
  assert.equal(result.types.part.files,1);
  assert.equal(result.types.png.files,1);
  assert.equal(result.shared.files,2);
  assert.ok(result.physical.bytes < result.logicalRevisionBytes);
  assert.equal(result.reviewOnly.files,0);
  assert.deepEqual(result.holds,[]);
});

test('shared PNG, latest distinct recovery and old receipts stay protected', () => {
  const previews = [1,2,3,4].map(epoch => {
    const id = '00000000-1111-2222-3333-44444444444'+epoch;
    const checksum = (epoch < 3 ? 'a' : 'b').repeat(64);
    const ref = epoch === 1 ? root+'/.maono-preview-1-7-'+id+'.png'
      : 'project-preview://organizations/1/projects/7/sha256/'+checksum+'/operations/'+id;
    return {...base,kind:'preview',root,id,checksum,ref,epoch,status:'READY',size:10,stored:1};
  });
  const old = file('.maono-preview-1-7-'+previews[0].id+'.png',10,'a');
  const prev = file('.maono-preview-1-7-sha256-'+previews[1].checksum+'.png',10,'a');
  const current = file('.maono-preview-1-7-sha256-'+previews[2].checksum+'.png',10,'b');
  const report = summarize([{...project,preview:previews[3].id}, ...previews],[map,old,prev,current]);
  assert.equal(report.types.png.bytes,30);
  assert.equal(report.logicalRevisionBytes,40);
  assert.equal(report.shared.bytes,10);
  assert.equal(report.current.bytes,35);
  assert.equal(report.recovery.bytes,10);
  assert.equal(report.otherHistoricalPng.bytes,10);
  assert.equal(report.duplicates.bytes,10);
  assert.equal(report.reviewOnly.files,0);
});

test('segmented JSON tracks shared parts and blocks review without a reference index', () => {
  const configs = [1,2].map(revision => ({...base,kind:'revision',size:2000,status:'READY',revision,
    ref:'project-config://organizations/1/projects/7/operations/op'+revision+'/uploads/1/parts-v1/'+String(revision).repeat(64)}));
  const data = [{...project,revision:2,ref:configs[1].ref}, ...configs];
  const hash = 'c'.repeat(64);
  const files = [file('config.o1.p7.op-op1.u1.parts-v1',100,'a'), file('config.o1.p7.op-op2.u1.parts-v1',100,'b'),
    file('.maono-part-1-7-sha256-'+hash+'.bin',1900,'e'),extra];
  const index = {['1'.repeat(64)]:[hash],['2'.repeat(64)]:[hash]};
  const report = summarize(data,files,index);
  assert.equal(report.logicalRevisionBytes,4000);
  assert.equal(report.types.manifest.bytes,200);
  assert.equal(report.shared.bytes,1900);
  assert.equal(report.types.part.files,1);
  assert.equal(report.current.bytes,2000);
  assert.equal(report.reviewOnly.files,1);
  const incomplete = summarize(data,files);
  assert.ok(incomplete.holds.includes('incompletePartIndex'));
  assert.equal(incomplete.reviewOnly.files,0);
  assert.equal(incomplete.heldUnmatched.bytes,1925);
  const missing = summarize(data,[files[0],files[1],extra],index);
  assert.equal(missing.missing,1);
  assert.equal(missing.reviewOnly.files,0);
});

test('local manifest index is pinned to exact bytes and strips inline project data', () => {
  const baseRef = 'project-config://organizations/1/projects/7/operations/op1/uploads/1';
  const inline = Buffer.from('private map data').toString('base64');
  const sha256 = 'd'.repeat(64);
  const bytes = Buffer.from(JSON.stringify({format:1,baseRef,checksum:'a'.repeat(64),sizeBytes:54,
    parts:[inline,{sha256,size:19},{sha256,size:19}]}));
  const digest = createHash('sha256').update(bytes).digest('hex');
  const links = manifestLinks(bytes);
  assert.deepEqual(links,{[digest]:[sha256,sha256]});
  const current = {...project,revision:1,ref:baseRef+'/parts-v1/'+digest};
  const files = [file('config.o1.p7.op-op1.u1.parts-v1',bytes.length,'e'),
    file('.maono-part-1-7-sha256-'+sha256+'.bin',19,'f')];
  const report = summarize([current],files,links);
  assert.equal(report.current.files,2);
  assert.equal(report.types.part.bytes,19);
  assert.equal(report.shared.files,0);
  assert.equal(report.duplicates.bytes,0);
  assert.ok(!JSON.stringify(report).includes(inline));
  const modified = manifestLinks(Buffer.concat([bytes,Buffer.from(' ')]));
  const blocked = summarize([current],files,modified);
  assert.deepEqual(blocked.holds,['incompletePartIndex']);
  assert.equal(blocked.heldUnmatched.bytes,19);
  assert.equal(blocked.reviewOnly.files,0);
  assert.throws(() => manifestLinks(Buffer.alloc(65537)));
  assert.throws(() => manifestLinks(Buffer.from('{"format":1,"parts":[{}]}')));
});

test('version mismatch holds even an apparently unrelated extra object', () => {
  const ref = 'project-config://7/revisions/1';
  const revision = {...base,kind:'revision',revision:1,ref,size:25,version:'original',status:'READY'};
  const r = summarize([{...project,revision:1,ref},revision],[file('map.r000001.json'),extra]);
  assert.equal(r.metadataMismatch,1);
  assert.deepEqual(r.holds,['metadataMismatch']);
  assert.equal(r.heldUnmatched.files,1);
});

test('missing objects, pending changes and unconfirmed uploads block review', () => {
  const unmatched = summarize([project],[extra]);
  assert.equal(unmatched.missing,1);
  assert.equal(unmatched.heldUnmatched.files,1);
  assert.equal(unmatched.reviewOnly.files,0);
  const pending = summarize([{...project,pendingChange:1},{...base,kind:'save',status:'RECEIVING'}],[map,extra]);
  assert.deepEqual(pending.holds,['changePending','uploadPending']);
  assert.equal(pending.heldUnmatched.files,1);
  assert.equal(pending.missing,0);
  const orphan = summarize([project],[map,extra]);
  assert.deepEqual(orphan.reviewOnly,{files:1,bytes:25});
  const registered = summarize([project,{...base,kind:'file',path:extra.path_lower}],[map,extra]);
  assert.equal(registered.reviewOnly.files,0);
  assert.equal(registered.types.document.files,1);
});

test('pagination, private identifiers, isolated scopes and unknown files', () => {
  const other = {...project,org:2,project:4,root:'/other'};
  const response = storageInventory(rows(project,other),[
    {entries:[map,extra],has_more:true},
    page({...map,path_lower:map.path_lower.toUpperCase()},file('map.json',25,'b','/other'),file('config.o1.p7.op-copy.u1.json',25,'b','/other'),file('private.txt')),
  ]);
  const [first,second] = response.projects;
  assert.equal(response.physical.files,5);
  assert.equal(response.unassigned.files,2);
  assert.equal(first.duplicates.files,1);
  assert.equal(second.duplicates.files,0);
  assert.equal(first.reviewOnly.files,1);
  assert.equal(second.reviewOnly.files,0);
  assert.doesNotMatch(JSON.stringify(response),/private|project-name|sensitive|map\.json|unused|b{64}/);
});

test('invalid or partial snapshots and mutating flags fail without echoing their input', () => {
  assert.throws(() => storageInventory(rows(project),{entries:[map],has_more:true}));
  assert.throws(() => storageInventory(rows(project),page(map,{...map,rev:'moved'})));
  assert.throws(() => storageInventory(rows(project),page(map,{...map,path_lower:'/other'})));
  assert.throws(() => storageInventory(rows(project,project).slice(1),page(map)));
  assert.throws(() => storageInventory(rows(project,{...base,kind:'revision',status:'READY',size:'private'}),page(map)));
  const cli = spawnSync(process.execPath,['scripts/storage/inventory.mjs','--apply','private'],{encoding:'utf8'});
  assert.equal(cli.status,1);
  assert.equal(cli.stdout,'');
  assert.doesNotMatch(cli.stderr,/private|--apply/);
});
