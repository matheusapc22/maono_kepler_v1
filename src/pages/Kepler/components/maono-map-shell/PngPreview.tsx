import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { frameFor, sizes, type Scene, type Size } from "./png-scene";
import { compose, renderScene } from "./png-render";
import { IBGE_CREDIT } from "./ibge-id";

type Props = { scene: Scene; showLegend: boolean };

export function PngPreview({scene,showLegend}:Props) {
  const [size,setSize]=useState<Size>("screen");
  const [legend,setLegend]=useState(showLegend);
  const [attempt,retry]=useState(0);
  const [status,setStatus]=useState<"loading"|"preview"|"error">("loading");
  const frame=useMemo(()=>frameFor(scene.mapState,size),[scene,size]);
  const canvas=useRef<HTMLCanvasElement>(null);
  const base=useRef<HTMLCanvasElement|null>(null);
  const activeLegend=useRef(legend);
  const {summary}=scene.territory;
  const first=frame.views[0];
  useLayoutEffect(()=>{
    activeLegend.current=legend;
    if (canvas.current && base.current) compose(canvas.current,base.current,scene,legend);
  },[scene,legend]);
  useLayoutEffect(()=>{
    const owner=new AbortController();
    const target=canvas.current!;
    setStatus("loading");
    let live=true;
    const timeout=window.setTimeout(()=>owner.abort(),30000);
    void renderScene(scene,frame,owner.signal).then(image=>{
      owner.signal.throwIfAborted();
      if (!live) return;
      base.current=image;
      compose(target,image,scene,activeLegend.current);
      setStatus("preview");
    }).catch(()=>{
      owner.abort();
      if (live) setStatus("error");
    }).finally(()=>window.clearTimeout(timeout));
    return ()=>{
      live=false;owner.abort();window.clearTimeout(timeout);
      base.current=null;
      target.getContext("2d")?.clearRect(0,0,target.width,target.height);
    };
  },[scene,frame,attempt]);
  return <div className="maono-png__preview">
    <div className="maono-png__settings">
      <strong>{summary.count.toLocaleString("pt-BR")} {summary.count===1?"setor":"setores"}</strong>
      <label>Formato
        <select data-png-size="" value={size} onChange={e=>setSize(e.target.value as Size)}>
          {Object.entries(sizes).map(([value,label])=><option key={value} value={value}>{label}</option>)}
        </select>
      </label>
      <span>{frame.width.toLocaleString("pt-BR")} × {frame.height.toLocaleString("pt-BR")} px</span>
      <label><input data-png-legend="" type="checkbox" checked={legend}
        onChange={e=>setLegend(e.target.checked)} /> Legenda</label>
    </div>
    <div data-png-scene="" data-state={status} data-camera={[first.longitude,first.latitude,first.zoom].join(",")}
      aria-busy={status==="loading"} className="maono-png__scene">
      <canvas ref={canvas} width={frame.width} height={frame.height}
        aria-label={"Prévia do mapa · "+IBGE_CREDIT} hidden={status!=="preview"} />
      {status==="loading" && <span role="status">Preparando o mapa…</span>}
      {status==="error" && <div role="alert">Não foi possível preparar a prévia.
        <button type="button" onClick={()=>retry(n=>n+1)}>Tentar novamente</button></div>}
    </div>
    <div className="maono-png__source">
      <span>{IBGE_CREDIT}</span><span>Revisão da base <code>{summary.revision}</code></span>
    </div>
    <p id="maono-png-explanation">Prévia de teste. O download será liberado após a validação da imagem completa.</p>
  </div>;
}
