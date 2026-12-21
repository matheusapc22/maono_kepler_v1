import type { DurableSaveSnapshot, SaveReceipt } from "../durable-save-store";
import { hashPreviewBlob, previewReceiptMatches, type PreviewManifest, type PreviewOperation } from "./preview-contract.ts";
import { requestPreview, registerPreviewOperation, uploadProjectThumbnail, fetchPreviewOperation } from "./thumbnail-api.ts";

export type PrivateBinding = {
  slug:string; actorId:string; organizationId:string; projectId:string; revision:number;
  saveOperationId:string; configChecksum:string; editorSessionId:string; editGeneration:number;
};
const hash=/^[a-f0-9]{64}$/;
const positive=(value:string)=>Number.isSafeInteger(Number(value)) && Number(value)>0 && String(Number(value))===value;

// Retain the verified identity only. Never put the saved payload, IBGE queries,
// render callbacks, signed addresses or private pixels in a durable client queue.
export function privateBinding(save:DurableSaveSnapshot, receipt:SaveReceipt|undefined, revision:number):PrivateBinding {
  const {scope,manifest,editorSessionId,editGeneration,projectSlug:slug}=save;
  const projectId=scope.projectId, organizationId=scope.organizationId;
  if (!receipt || !projectId || !positive(projectId) || !positive(organizationId) || !scope.actorId ||
      !/^[a-zA-Z0-9_-]{1,160}$/.test(slug) || scope.projectKey!=="project:"+projectId ||
      manifest.operation!=="update" || manifest.labTilesVersion!==1 || manifest.labTilesRemoved ||
      !Number.isSafeInteger(revision) || revision!==save.expectedConfigRevision+1 ||
      manifest.expectedConfigRevision!==save.expectedConfigRevision ||
      Number(receipt.publishedRevision??receipt.configRevision??receipt.revision)!==revision ||
      (receipt.currentRevision!=null && Number(receipt.currentRevision)!==revision) ||
      String(receipt.projectId)!==projectId || String(receipt.organizationId)!==organizationId ||
      !manifest.operationId || receipt.operationId!==manifest.operationId || !hash.test(manifest.contentHash) ||
      receipt.checksum!==manifest.contentHash || receipt.checksumAlgorithm!=="dropbox-content-hash" ||
      !editorSessionId || !Number.isSafeInteger(editGeneration) || editGeneration<0) throw new Error("PREVIEW_BINDING");
  return {slug,actorId:scope.actorId,organizationId,projectId,revision,
    saveOperationId:manifest.operationId,configChecksum:manifest.contentHash,editorSessionId,editGeneration};
}

export function privateManifest(binding:PrivateBinding, imageChecksum:string, sizeBytes:number):PreviewManifest {
  const {saveOperationId,organizationId,projectId,revision,configChecksum,editorSessionId,editGeneration}=binding;
  if (!hash.test(imageChecksum) || !Number.isSafeInteger(sizeBytes) || sizeBytes<33 || sizeBytes>4194304)
    throw new Error("PREVIEW_IMAGE");
  return {operationId:"pv2:"+saveOperationId+":"+imageChecksum.slice(0,24),saveOperationId,organizationId,projectId,
    revision,configChecksum,editorSessionId,editGeneration,rendererVersion:"maono-ibge-v1",
    captureMethod:"maono-ibge+tiles-v1",imageChecksum,sizeBytes};
}

type Job = {
  binding: PrivateBinding;
  signal: AbortSignal;
  current:()=>boolean;
  sameEdit:()=>boolean;
  capture:()=>Promise<Blob>;
  request?: typeof fetch;
};

function rest(signal:AbortSignal,ms:number) {
  return new Promise<void>((resolve,reject)=>{
    signal.throwIfAborted();
    const id=setTimeout(()=>{signal.removeEventListener("abort",stop);resolve();},ms);
    function stop(){clearTimeout(id);reject(signal.reason);}
    signal.addEventListener("abort",stop,{once:true});
  });
}

export async function publishPrivate(job:Job) {
  const {binding:b,signal}=job;
  const request=job.request??globalThis.fetch.bind(globalThis);
  function ensure(freezing=false) {
    signal.throwIfAborted();
    if (!job.current() || (freezing && !job.sameEdit())) throw new Error("PREVIEW_STALE");
  }
  ensure(true);
  const params=new URLSearchParams({ibge:"1",v:String(b.revision),checksum:b.configChecksum,
    saveOperationId:b.saveOperationId,projectId:b.projectId,organizationId:b.organizationId});
  const status=await requestPreview(b.slug,"/status?"+params,{method:"GET",signal,redirect:"error",mode:"same-origin"},request);
  ensure(true);
  if (status?.ok!==true || status.ibge!==true || status.configRevision!==b.revision ||
      status.saveOperationId!==b.saveOperationId) throw new Error("PREVIEW_REVISION");
  const blob=await job.capture();
  ensure(true);
  if (blob.type!=="image/png") throw new Error("PREVIEW_FORMAT");
  const manifest=privateManifest(b,await hashPreviewBlob(blob),blob.size);
  ensure(true);
  // The bytes are now frozen. A later edit must neither replace this image
  // nor inherit this revision's success notification. A newer SAVE cancels it.
  let operation:PreviewOperation|null=await registerPreviewOperation(b.slug,manifest,signal,request);
  let sent=false;
  for (let i=0; i<30; i++) {
    ensure();
    if (!operation || operation.operationId!==manifest.operationId ||
        operation.state==="SUPERSEDED" || operation.state==="FAILED_FINAL") throw new Error("PREVIEW_OPERATION");
    if (operation.state==="READY") {
      const receipt=operation.receipt;
      if (!receipt || !previewReceiptMatches(manifest,receipt)) throw new Error("PREVIEW_RECEIPT");
      const query=new URLSearchParams({v:String(b.revision),artifactId:String(receipt.artifactId)});
      const response=await request("/api/projects/"+encodeURIComponent(b.slug)+"/thumbnail?"+query,{
        method:"GET",cache:"no-store",credentials:"same-origin",mode:"same-origin",redirect:"error",signal
      });
      ensure();
      if (response.status!==200 || response.redirected || response.headers.get("content-type")?.split(";")[0]!=="image/png" ||
          !response.headers.get("cache-control")?.toLowerCase().split(",").some(t=>t.trim()==="no-store") ||
          Number(response.headers.get("content-length"))>4194304) throw new Error("PREVIEW_READ");
      const image=await response.blob();
      if (image.size!==manifest.sizeBytes || await hashPreviewBlob(image)!==manifest.imageChecksum)
        throw new Error("PREVIEW_BYTES");
      ensure();
      return image;
    }
    if (!sent && (operation.state==="WAITING_CAPTURE" ||
        (operation.state==="RECEIVING" && !!operation.nextAttemptAt && operation.nextAttemptAt<=Date.now()))) {
      sent=true;
      operation=await uploadProjectThumbnail({slug:b.slug,manifest,blob,signal,fetchImpl:request});
      continue;
    }
    await rest(signal,Math.min(1500,200+i*100));
    ensure();
    operation=await fetchPreviewOperation(b.slug,manifest.operationId,signal,request);
  }
  throw new Error("PREVIEW_PENDING");
}
