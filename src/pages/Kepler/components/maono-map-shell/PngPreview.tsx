import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { MaonoSelect } from "../../../../components/selection/MaonoSelect";
import { frameFor, sizes, type Scene, type Size } from "./png-scene";
import { compose, renderScene, surface } from "./png-render";
import { IBGE_CREDIT } from "./ibge-id";
import { SelectionError } from "./territory-selection";
import { pngAttempt, pngDeadline } from "./png-cancellation";

import { sendPng, validProof, type Coverage } from "./png-proof";
import type { Decision } from "./png-export";

type Props = {
  initialDeadline:number; scene: Scene; showLegend: boolean; current:()=>boolean; close:()=>void;
  authorize:(signal:AbortSignal)=>Promise<Decision>;
  stop:(status:Exclude<Decision,"ready">|"changed")=>void;
};
type Phase="idle"|"checking"|"saved"|"failed"|"timeout";
function saveFile(file:Blob,name:string) {
  const url=URL.createObjectURL(file);
  const link=document.createElement("a");
  link.href=url;link.download=name;
  document.body.appendChild(link);
  try {link.click();}
  finally {link.remove(); window.setTimeout(()=>URL.revokeObjectURL(url),10000);}
}

export function PngPreview({initialDeadline,scene,showLegend,current,authorize,stop,close}:Props) {
  const [size,setSize]=useState<Size>("screen");
  const [legend,setLegend]=useState(showLegend);
  const [deadline,retry]=useState(initialDeadline);
  const [timeout,setTimeoutState]=useState(false);
  const [status,setStatus]=useState<"loading"|"preview"|"error">("loading");
  const [coverage,setCoverage]=useState<Coverage[]>([]);
  const [phase,setPhase]=useState<Phase>("idle");
  const delivery=useRef<ReturnType<typeof pngAttempt>|null>(null);
  const frame=useMemo(()=>frameFor(scene.mapState,size),[scene,size]);
  const canvas=useRef<HTMLCanvasElement>(null);
  const base=useRef<HTMLCanvasElement|null>(null);
  const activeLegend=useRef(legend);
  const {summary}=scene.territory;
  const first=frame.views[0];
  useLayoutEffect(()=>{
    delivery.current?.cancel(); delivery.current=null; setPhase("idle");
    activeLegend.current=legend;
    if (canvas.current && base.current) compose(canvas.current,base.current,scene,legend);
  },[scene,legend]);
  useLayoutEffect(()=>{
    const target=canvas.current!;
    const clear=()=>{
      base.current=null;
      target.getContext("2d")?.clearRect(0,0,target.width,target.height);
    };
    setStatus("loading");setCoverage([]);setPhase("idle");setTimeoutState(false);
    const owner=pngAttempt(deadline,()=>{
      clear();
      setTimeoutState(true);
      setStatus("error");
    });
    if (owner.valid()) void renderScene(scene,frame,owner.signal).then(({image,coverage:proof})=>{
      if (!owner.valid()) return;
      if (!current()) {stop("changed");return;}
      if (!validProof(frame,proof)) throw new Error("PNG_UNVERIFIED");
      compose(target,image,scene,activeLegend.current);
      if (!owner.valid()) return;
      base.current=image;
      setCoverage(proof);
      setStatus("preview");
    }).catch((error:unknown)=>{
      if (!owner.valid()) return;
      owner.cancel();
      clear();
      if (error instanceof SelectionError) {
        const {issue}=error;
        if (issue==="expired" || issue==="denied") {stop(issue);return;}
        if (issue==="stale" || issue==="incompatible") {stop("unavailable");return;}
      }
      setStatus("error");
    }).finally(owner.finish);
    return ()=>{
      owner.cancel();
      delivery.current?.cancel();delivery.current=null;
      clear();
    };
  },[scene,frame,deadline]);
  const ready=status==="preview" && validProof(frame,coverage);
  const blocks=coverage.reduce((n,p)=>n+p.required.length,0);
  async function download() {
    const original=base.current;
    if (!ready || !original || delivery.current) return;
    const owner=pngAttempt(pngDeadline(),()=>{
      if (delivery.current===owner) {delivery.current=null;setPhase("timeout");}
    });
    delivery.current=owner;
    setPhase("checking");
    try {
      const decision=await sendPng({
        frame,coverage,signal:owner.signal,authorize:()=>authorize(owner.signal),
        current:()=>delivery.current===owner && base.current===original && current() &&
          activeLegend.current===legend && Date.now()<scene.territory.expiresAt && owner.valid(),
        encode:()=>new Promise<Blob>((resolve,reject)=>{
          // Encode the private image, never a live editor surface.
          const output=surface(frame.width,frame.height).canvas;
          compose(output,original,scene,legend);
          output.toBlob(file=>file ? resolve(file) : reject(new Error("PNG_EMPTY")),"image/png");
        }),
        deliver:file=>{
          const label=summary.count===1?"setor":"setores";
          saveFile(file,"maono-ibge-"+summary.count+"-"+label+"-"+frame.width+"x"+frame.height+".png");
        },
      });
      if (delivery.current!==owner || owner.signal.aborted) return;
      if (decision==="ready") setPhase("saved");
      else if (decision==="failed") setPhase("failed");
      else stop(decision);
    } catch {
      if (delivery.current===owner) setPhase("failed");
    } finally {
      owner.finish();
      if (delivery.current===owner) delivery.current=null;
    }
  }
  const message=phase==="checking" ? "Confirmando o acesso ao projeto…" :
    phase==="timeout" ? "O download excedeu 30 segundos. Tente novamente." :
    phase==="failed" ? "Não foi possível baixar o PNG. Tente novamente." :
    phase==="saved" ? "Download iniciado." :
    timeout ? "A prévia excedeu 30 segundos. Tente novamente." :
    status==="error" ? "A imagem está incompleta. Refaça a prévia." :
    !ready ? "Aguardando a imagem completa." :
    !summary.count ? "Seleção vazia. O PNG não inclui polígonos do IBGE." :
    !blocks ? "Sem setores visíveis neste enquadramento." :
    blocks===1 ? "1 bloco conferido." : blocks+" blocos conferidos.";
  return <div className="maono-png__preview">
    <div className="maono-png__settings">
      <strong>{summary.count.toLocaleString("pt-BR")} {summary.count===1?"setor":"setores"}</strong>
      <label>Formato
        <MaonoSelect data-png-size="" value={size} onChange={e=>{setSize(e.target.value as Size);retry(pngDeadline());}}>
          {Object.entries(sizes).map(([value,label])=><option key={value} value={value}>{label}</option>)}
        </MaonoSelect>
      </label>
      <span>{frame.width.toLocaleString("pt-BR")} × {frame.height.toLocaleString("pt-BR")} px</span>
      <label><input data-png-legend="" type="checkbox" checked={legend}
        onChange={e=>setLegend(e.target.checked)} /> Legenda</label>
    </div>
    <div data-png-scene="" data-timeout={timeout} data-state={status} data-png-coverage={ready?JSON.stringify(coverage):undefined} data-camera={[first.longitude,first.latitude,first.zoom].join(",")}
      aria-busy={status==="loading"} className="maono-png__scene">
      <canvas ref={canvas} width={frame.width} height={frame.height}
        aria-label={"Prévia do mapa · "+IBGE_CREDIT} hidden={status!=="preview"} />
      {status==="loading" && <span role="status">Preparando o mapa…</span>}
      {status==="error" && <div role="alert">Não foi possível preparar a prévia.
        <button type="button" onClick={()=>retry(pngDeadline())}>Tentar novamente</button></div>}
    </div>
    <div className="maono-png__source">
      <span>{IBGE_CREDIT}</span><span>Revisão da base <code>{summary.revision}</code></span>
    </div>
    <footer>
      <p id="maono-png-explanation" role="status" data-error={phase==="failed" || phase==="timeout" || status==="error"}>{message}</p>
      <button type="button" onClick={close}>Fechar</button>
      <button type="button" data-png-download="" data-timeout={phase==="timeout"} disabled={!ready || phase==="checking"}
        onClick={()=>void download()}>Baixar PNG</button>
    </footer>
  </div>;
}
