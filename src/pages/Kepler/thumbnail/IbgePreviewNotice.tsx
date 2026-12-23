import { useLayoutEffect, useState } from "react";
import { createPortal } from "react-dom";
import type { PreviewNotice } from "./useIbgePreview";
import "./ibge-preview.css";

export function IbgePreviewNotice({notice,close,retry}:{notice:PreviewNotice;close:()=>void;retry:()=>void}) {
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
