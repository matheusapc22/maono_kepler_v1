import {test} from "node:test";
import assert from "node:assert/strict";
import {privateBinding,privateManifest,publishPrivate} from "../src/pages/Kepler/thumbnail/ibge-preview.ts";
import {dimensions,frameFor,sizes} from "../src/pages/Kepler/components/maono-map-shell/png-scene.ts";

const configChecksum="a".repeat(64), saveOperationId="save-1234567890";
const save={projectSlug:"map",scope:{projectKey:"project:42",organizationId:"7",projectId:"42",actorId:"5"},
  expectedConfigRevision:1,editorSessionId:"e1",editGeneration:3,
  manifest:{operation:"update",labTilesVersion:1,expectedConfigRevision:1,operationId:saveOperationId,contentHash:configChecksum}};
const receipt={organizationId:7,projectId:42,publishedRevision:2,currentRevision:2,operationId:saveOperationId,
  checksum:configChecksum,checksumAlgorithm:"dropbox-content-hash"};
const binding=privateBinding(save,receipt,2);
const png=new Blob([Buffer.alloc(100,55)],{type:"image/png"});
const base="/api/projects/map/thumbnail";
function fixture(options={}) {
  const controller=new AbortController(),calls=[];
  let editing=false,stale=false,manifest,tries=0;
  const job={binding,signal:controller.signal,current:()=>!stale,sameEdit:()=>!editing,
    async capture(){
      calls.push("capture");
      if(options.change==="capture")editing=true;
      if(options.failOnce && !tries++)throw Error("MVT");
      return options.blob??png;
    },
    async request(input,init){
      const {pathname,searchParams:p}=new URL(input,"https://local.test");
      assert.ok([base,base+"/status"].includes(pathname));
      assert.equal(init.cache,"no-store");
      assert.ok(init.signal);
      const step=p.has("ibge")?"check":init.method==="POST"?"register":init.method==="PUT"?"upload":p.has("artifactId")?"read":"poll";
      calls.push(step);
      if(options.change===step)editing=true;
      if(options.stale===step)stale=true;
      if(options.abort===step)controller.abort();
      if(options.deny===step)return Response.json({ok:false},{status:403});
      if(step==="check"){
        assert.equal(pathname,base+"/status");
        assert.equal(init.method,"GET");
        assert.deepEqual(Object.fromEntries(p),{ibge:"1",v:"2",checksum:configChecksum,saveOperationId,projectId:"42",organizationId:"7"});
        return Response.json({ok:true,ibge:true,configRevision:2,saveOperationId,...options.status});
      }
      if(step==="register"){
        manifest=JSON.parse(init.body);
        assert.deepEqual(Object.keys(manifest).sort(),Object.keys(privateManifest(binding,"d".repeat(64),100)).sort());
        assert.equal(manifest.captureMethod,"maono-ibge+tiles-v1");
        assert.equal(manifest.rendererVersion,"maono-ibge-v1");
      }
      if(step==="read"){
        assert.deepEqual(Object.fromEntries(p),{artifactId:"file",v:"2"});
        assert.equal(init.redirect,"error");
        assert.equal(init.mode,"same-origin");
        assert.equal(init.credentials,"same-origin");
        return new Response(options.bytes??png,{headers:{"Cache-Control":options.cache??"private, no-store"}});
      }
      if(step==="upload"||step==="poll"){
        assert.equal(p.get("operationId"),manifest.operationId);
        if(step==="upload")assert.equal(init.body,png);
      }
      const state=step==="register"?options.initial??"WAITING_CAPTURE":step==="upload"&&options.poll?"PROCESSING":"READY";
      return Response.json({ok:true,operation:{operationId:manifest.operationId,state,
        receipt:{...manifest,artifactId:"file",...options.receipt}}});
    }};
  return {job,calls,manifest:()=>manifest};
}
test("bind one published IBGE update only",()=>{
  assert.deepEqual(binding,{slug:"map",actorId:"5",organizationId:"7",projectId:"42",revision:2,
    saveOperationId,configChecksum,editorSessionId:"e1",editGeneration:3});
  assert.throws(()=>privateBinding(save,undefined,2));
  for(const change of [{operation:"create"},{labTilesVersion:0},{labTilesRemoved:true},{expectedConfigRevision:0}]){
    assert.throws(()=>privateBinding({...save,manifest:{...save.manifest,...change}},receipt,2));
  }
  for(const change of [{organizationId:6},{projectId:44},{publishedRevision:1},{currentRevision:3},{checksum:"f".repeat(64)},
    {operationId:"another"},{checksumAlgorithm:"sha256"}])assert.throws(()=>privateBinding(save,{...receipt,...change},2));
  for(const size of [0,32,4194305,NaN,45.5])assert.throws(()=>privateManifest(binding,"e".repeat(64),size));
  assert.equal(privateManifest(binding,"f".repeat(64),4194304).sizeBytes,4194304);
});
test("960x540 for the project only, no fourth download choice",()=>{
  assert.deepEqual(Object.keys(sizes),["screen","4:3","16:9"]);
  const map={latitude:-10,longitude:-37,width:1600,height:900,zoom:11,pitch:0,bearing:0};
  assert.deepEqual(dimensions(map,"thumbnail"),{width:960,height:540,panels:1,scale:0.6});
  assert.equal(frameFor(map,"thumbnail").views[0].zoom,map.zoom+Math.log2(0.6));
  assert.deepEqual(dimensions({...map,isSplit:true},"thumbnail"),{width:960,height:540,panels:2,scale:0.3});
});
test("retry after failed render keeps the save, reads back private bytes",async()=>{
  const {job,calls,manifest}=fixture({failOnce:true});
  await assert.rejects(publishPrivate(job),/MVT/);
  assert.deepEqual(calls,["check","capture"]);
  assert.deepEqual(await (await publishPrivate(job)).arrayBuffer(),await png.arrayBuffer());
  assert.deepEqual(calls,["check","capture","check","capture","register","upload","read"]);
  assert.equal(manifest().operationId,"pv2:"+saveOperationId+":"+manifest().imageChecksum.slice(0,24));
});
test("an already confirmed operation is read, never reuploaded",async()=>{
  const {job,calls}=fixture({initial:"READY"});
  await publishPrivate(job);
  assert.deepEqual(calls,["check","capture","register","read"]);
});
test("edit during upload keeps immutable bytes, processing is polled",async()=>{
  const {job,calls}=fixture({change:"upload",poll:true});
  await publishPrivate(job);
  assert.equal(job.sameEdit(),false);
  assert.deepEqual(calls,["check","capture","register","upload","poll","read"]);
});
for(const change of ["check","capture"])test("early edit at "+change+" prevents registration",async()=>{
  const {job,calls}=fixture({change});
  await assert.rejects(publishPrivate(job),/PREVIEW_STALE/);
  assert.ok(!calls.includes("register"));
});
test("current revision and save are confirmed again before drawing",async()=>{
  for(const status of [{ibge:false},{configRevision:3},{saveOperationId:"other"}]){
    const {job,calls}=fixture({status});
    await assert.rejects(publishPrivate(job),/PREVIEW_REVISION/);
    assert.deepEqual(calls,["check"]);
  }
});
for(const step of ["check","register","upload","read"])test("authorization, replacement or cancellation at "+step,async()=>{
  for(const key of ["deny","stale","abort"]){
    const {job,calls}=fixture({[key]:step});
    await assert.rejects(publishPrivate(job));
    assert.equal(calls.at(-1),step);
  }
});
test("mismatched receipt or retired operation cannot lead to GET",async()=>{
  for(const input of [{initial:"SUPERSEDED"},{initial:"FAILED_FINAL"},...[{revision:3},{projectId:"3"},{organizationId:4},
    {imageChecksum:"a".repeat(64)},{configChecksum:"b".repeat(64)},{saveOperationId:"old"},{artifactId:""},{sizeBytes:40}].map(receipt=>({receipt}))]){
    const {job,calls}=fixture(input);
    await assert.rejects(publishPrivate(job),/PREVIEW_OPERATION|PREVIEW_RECEIPT/);
    assert.ok(!calls.includes("read"));
  }
});
test("no confirmation for wrong pixels, MIME or cache policy",async()=>{
  for(const input of [{bytes:new Blob([Buffer.alloc(100,11)],{type:"image/png"})},{bytes:"html"},{cache:"public"},{blob:new Blob(["error"])}])
    await assert.rejects(publishPrivate(fixture(input).job),/PREVIEW_BYTES|PREVIEW_READ|PREVIEW_FORMAT/);
});
