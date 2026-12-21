import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { capturePreviewSessionFence } from "./preview-recovery";
import { privateBinding, publishPrivate, type PrivateBinding } from "./ibge-preview";
import { frameFor, snapshot, type Scene } from "../components/maono-map-shell/png-scene";
import { compose, renderScene, surface } from "../components/maono-map-shell/png-render";
import { validProof } from "../components/maono-map-shell/png-proof";
import { pngSubject } from "../components/maono-map-shell/png-export";
import type { TerritorySelection } from "../components/maono-map-shell/useTerritorySelection";
import type { KeplerGlState } from "@kepler.gl/reducers";
import type { DurableSaveSnapshot, SaveReceipt } from "../durable-save-store";
import "./ibge-preview.css";

type Inputs={map:KeplerGlState; selection:TerritorySelection; legend:boolean};
type Job={binding:PrivateBinding; current:()=>boolean; sameEdit:()=>boolean};
type Notice={job:Job; state:"loading"|"ready"|"failed"; image?:Blob};

async function capturePrivate(inputs:Inputs,signal:AbortSignal) {
  const {map,selection,legend}=inputs;
  const choice=selection.readProject();
  const subject=pngSubject(map.visState.datasets,undefined,choice,selection.view,Date.now());
  if (subject?.kind!=="ibge" || selection.view.status!=="ready") throw new Error("PREVIEW_SELECTION");
  const scene:Scene=snapshot(map,selection.view.value,subject);
  const frame=frameFor(scene.mapState,"thumbnail");
  const {image,coverage}=await renderScene(scene,frame,signal);
  signal.throwIfAborted();
  if (!validProof(frame,coverage)) throw new Error("PREVIEW_COVERAGE");
  const output=surface(frame.width,frame.height).canvas;
  compose(output,image,scene,legend);
  return new Promise<Blob>((resolve,reject)=>output.toBlob(
    blob=>blob ? resolve(blob) : reject(new Error("PREVIEW_ENCODING")),"image/png"));
}

// One in-memory job per editor. Retry reuses the confirmed identity, never the
// save request. A new editor, a new save or loss of authorization retires it.
export function useIbgePreview(route:string,enabled:boolean,inputs:()=>Inputs|null) {
  const active=useRef<AbortController|null>(null);
  const latest=useRef(inputs);
  const [notice,show]=useState<Notice|null>(null);
  useLayoutEffect(()=>{latest.current=inputs;});
  function cancel(){
    active.current?.abort();active.current=null;show(null);
  }
  useLayoutEffect(()=>{
    show(null);
    return ()=>{active.current?.abort();active.current=null;};
  },[route,enabled]);
  useEffect(()=>{
    if (!notice || notice.state!=="ready") return;
    const timer=window.setTimeout(()=>show(previous=>previous===notice?null:previous),12000);
    return ()=>window.clearTimeout(timer);
  },[notice]);
  useEffect(()=>{
    if (!notice) return;
    const hide=()=>{if (document.hidden) cancel();};
    document.addEventListener("visibilitychange",hide);
    return ()=>document.removeEventListener("visibilitychange",hide);
  },[notice]);
  function run(job:Job) {
    if (!enabled || active.current || !job.current() || !job.sameEdit()) return;
    const owner=new AbortController();
    active.current=owner;
    const limit=performance.now()+30000;
    const timer=window.setTimeout(()=>owner.abort(),30000);
    const current=()=>active.current===owner && job.current() && !document.hidden && performance.now()<limit;
    show({job,state:"loading"});
    void publishPrivate({
      binding:job.binding,signal:owner.signal,current,sameEdit:job.sameEdit,
      capture:async()=>{
        const live=latest.current();
        if (!live) throw new Error("PREVIEW_EDIT");
        return capturePrivate(live,owner.signal);
      },
    }).then(image=>{
      if (active.current!==owner) return;
      show(current() && job.sameEdit()?{job,state:"ready",image}:null);
    }).catch(()=>{
      if (active.current!==owner) return;
      show(job.current() && job.sameEdit()?{job,state:"failed"}:null);
    }).finally(()=>{
      window.clearTimeout(timer);
      if (active.current===owner) active.current=null;
    });
  }
  function begin(save:DurableSaveSnapshot,receipt:SaveReceipt|undefined,revision:number,
    scope:()=>boolean,edit:()=>boolean) {
    if (!enabled) return;
    // No exception in this auxiliary task can turn a published save into a failure.
    try {
      const binding=privateBinding(save,receipt,revision);
      const session=capturePreviewSessionFence(binding.actorId,binding.organizationId);
      run({binding,current:()=>session.isCurrent() && scope(),sameEdit:edit});
    } catch { /* An unverifiable receipt cannot authorize capture. */ }
  }
  const view=enabled && notice && notice.job.current() && notice.job.sameEdit()
    ? <PrivateNotice notice={notice} close={cancel} retry={()=>run(notice.job)}/> : null;
  return {begin,cancel,view};
}

function PrivateNotice({notice,close,retry}:{notice:Notice;close:()=>void;retry:()=>void}) {
  const {state,job,image}=notice;
  const [url,setUrl]=useState("");
  useLayoutEffect(()=>{
    if (!image) {setUrl("");return;}
    const src=URL.createObjectURL(image);
    setUrl(src);
    return ()=>URL.revokeObjectURL(src);
  },[image]);
  const text=state==="ready"?"Miniatura privada atualizada.":
    state==="loading"?"Gerando miniatura privada…":"Não foi possível atualizar a miniatura.";
  return createPortal(<aside className="maono-ibge-preview" data-maono-ibge-thumbnail="" data-state={state}
    data-revision={job.binding.revision} data-maono-no-preview="true" aria-label="Miniatura do projeto salvo">
    {url && image && <img src={url} alt="Miniatura privada da revisão salva" width="128" height="72" />}
    <div>
      <strong>Projeto salvo · Revisão {job.binding.revision}</strong>
      <p role="status">{text}</p>
      {state==="failed" && <button type="button" data-retry-thumbnail="" onClick={retry}>Tentar miniatura novamente</button>}
    </div>
    {state!=="loading" && <button type="button" onClick={close} aria-label="Fechar aviso da miniatura">×</button>}
  </aside>,document.body);
}
