import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useDispatch, useStore } from "react-redux";
import { toggleModal, wrapTo } from "@kepler.gl/actions";
import type { KeplerEngineState } from "../../engine-adapter/types";
import type { TerritorySelection } from "./useTerritorySelection";
import { getMaonoConfigForSave } from "../../clustering/point-cluster-store";
import { checkPngAccess, pngSubject, type Decision, type Invitation, type Subject } from "./png-export";
import { cameraKey,currentMap,invalidateScene,snapshot,type Scene } from "./png-scene";
import { useSession } from "../../../../auth/session.ts";
import { capturePreviewSessionFence } from "../../thumbnail/preview-recovery";
import { pngAttempt, pngContext, pngDeadline } from "./png-cancellation";
import { PngPreview } from "./PngPreview";
import MapShellIcon from "./MapShellIcon";
import "./png-action.css";

type Props = {
  target: Invitation;
  selection: TerritorySelection;
  engine: KeplerEngineState;
  enabled: boolean;
  closePanel: () => void;
};
type Status = Decision | "checking" | "changed";
type Feedback = { status: Status; scene: string; subject?: Subject; preview?:Scene; current?:()=>boolean; deadline?:number };
const messages = {
  checking: "Verificando o acesso ao projeto e à exportação…",
  denied: "Esta conta não pode exportar imagens neste projeto.",
  expired: "A sessão expirou. Entre novamente para continuar.",
  unavailable: "A base ou a revisão do projeto ficou indisponível. Reabra o projeto para conferir o acesso.",
  failed: "Não foi possível confirmar o acesso à exportação.",
  changed: "O mapa mudou. Confira a seleção novamente.",
};

export default function PngAction({target, selection, engine, enabled, closePanel}: Props) {
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const pending = useRef<ReturnType<typeof pngAttempt> | null>(null);
  const session = useSession();
  const dispatch = useDispatch();
  const store = useStore();
  const active = enabled && engine.ready && !engine.isLoading && !engine.error && !!engine.viewport;
  function inspect() {
    const root = store.getState() as {demo?: {keplerGl?: {map?: {visState?: {datasets?: Record<string,unknown>}}}}};
    return pngSubject(root.demo?.keplerGl?.map?.visState?.datasets, getMaonoConfigForSave(),
      selection.readProject(), selection.view, Date.now());
  }
  const subject = active ? inspect() : null;
  const scene = JSON.stringify([target, engine.save.revisionHash, engine.viewport,
    cameraKey(currentMap(store.getState())),engine.visibleLayerIds, engine.interaction.legendVisible, subject]);
  const latest = useRef(scene);
  useLayoutEffect(() => {
    latest.current = scene;
    return () => { pending.current?.cancel(); pending.current = null; };
  }, [scene]);
  const visible = !!feedback;
  useLayoutEffect(()=>{
    if (!feedback?.current) return;
    const current=feedback.current;
    const invalidate=()=>{
      pending.current?.cancel();
      pending.current=null;
      setFeedback(prev=>invalidateScene(prev));
    };
    // Observe the first state change, including edits React batches together.
    const check=()=>{if (!current()) invalidate();};
    const unsubscribe=store.subscribe(check);
    window.addEventListener("resize",invalidate);
    window.addEventListener("popstate",check);
    window.addEventListener("pagehide",invalidate);
    check();
    return ()=>{
      unsubscribe();
      window.removeEventListener("resize",invalidate);
      window.removeEventListener("popstate",check);
      window.removeEventListener("pagehide",invalidate);
    };
  },[feedback,store]);
  useLayoutEffect(() => {
    if (!visible) return;
    const node = dialog.current!;
    node.showModal();
    return () => { node.close(); button.current?.focus({preventScroll:true}); };
  }, [visible]);
  const status = feedback && (feedback.status === "ready" || feedback.status === "checking") &&
    feedback.scene !== scene ? "changed" : feedback?.status;
  useLayoutEffect(()=>{
    if (status==="changed" && feedback?.status!=="changed") {
      setFeedback(prev=>invalidateScene(prev,scene));
    }
  },[status,feedback,scene]);
  useEffect(() => {
    if (!visible) return;
    const closeOnHide = () => { if (document.hidden) close(); };
    document.addEventListener("visibilitychange", closeOnHide);
    return () => document.removeEventListener("visibilitychange", closeOnHide);
  }, [visible]);
  useEffect(() => {
    const snapshot = feedback?.subject;
    if (status !== "ready" || snapshot?.kind !== "ibge") return;
    const timer = window.setTimeout(() => setFeedback(prev=>prev===feedback ? invalidateScene(prev) : prev),
      Math.max(0,snapshot.expiresAt-Date.now()));
    return () => window.clearTimeout(timer);
  }, [status,feedback]);
  function close() {
    pending.current?.cancel();
    pending.current = null;
    setFeedback(null);
  }
  async function start() {
    const clicked = inspect();
    if (!active || !clicked || pending.current || document.hidden) return;
    const deadline=pngDeadline();
    const sessionFence=capturePreviewSessionFence(String(session.user?.id),String(target.organizationId));
    const path=window.location.pathname;
    const current=pngContext(store.getState,clicked,inspect,()=>
      latest.current===scene && !document.hidden && window.location.pathname===path && sessionFence.isCurrent());
    // Keep the shorter access request limit inside the total capture budget.
    const owner=pngAttempt(Math.min(deadline,performance.now()+12000),()=>{
      if (pending.current!==owner) return;
      pending.current=null;
      setFeedback({status:"failed",scene});
    });
    pending.current=owner;
    setFeedback({status:"checking",scene,current});
    try {
      const decision = await checkPngAccess({...target,revision:clicked.revision},owner.signal);
      if (pending.current !== owner || !owner.valid()) return;
      if (!current()) {
        setFeedback({status:"changed",scene}); return;
      }
      if (decision !== "ready") {
        setFeedback({status:decision,scene});
        if (clicked.kind === "ibge" && (decision === "expired" || decision === "unavailable")) selection.reset();
        return;
      }
      if (clicked.kind === "local") {
        setFeedback(null);
        closePanel();
        dispatch(wrapTo("map",toggleModal("exportImage")));
        return;
      }
      if (selection.view.status!=="ready") {setFeedback({status:"changed",scene});return;}
      const map=currentMap(store.getState());
      const preview=snapshot(map,selection.view.value,clicked);
      if (!owner.valid()) return;
      setFeedback({status:"ready",scene,subject:clicked,preview,current,deadline});
    } catch {
      if (pending.current === owner && !owner.signal.aborted) setFeedback({status:"failed",scene});
    } finally {
      owner.finish();
      if (pending.current === owner) pending.current = null;
    }
  }
  function isCurrent() {
    return active && feedback?.scene===scene && !!feedback.preview &&
      !!dialog.current?.open && feedback.current?.()===true;
  }
  const title = !enabled ? "Exportação não autorizada" : !subject ? "Aguarde um mapa disponível para exportar" : "Exportar PNG";
  return <>
    <button type="button" aria-label="Exportar PNG" aria-haspopup="dialog" aria-expanded={visible}
      ref={button} disabled={!subject} title={title} onClick={() => void start()}>
      <MapShellIcon name="png" />
      <span className="maono-map-sidebar__tooltip" role="tooltip">{title}</span>
    </button>
    {status && createPortal(
      <dialog className="maono-png" ref={dialog} data-maono-png-dialog="" data-status={status}
        aria-labelledby="maono-png-title" aria-describedby="maono-png-explanation"
        onCancel={(event)=>{event.preventDefault();close();}}
        onKeyDown={(event)=>{if(event.key==="Escape")event.stopPropagation();}}>
        <header><MapShellIcon name="png" /><h2 id="maono-png-title">Exportar PNG</h2></header>
        <div className="maono-png__body" aria-live="polite" aria-busy={status==="checking"}>
          {status==="ready" && feedback?.preview && feedback.deadline!==undefined
            ? <PngPreview initialDeadline={feedback.deadline} scene={feedback.preview} showLegend={!!engine.interaction.legendVisible}
                current={isCurrent} close={close}
                authorize={signal=>checkPngAccess({...target,revision:feedback.preview!.territory.analysis.revision},signal)}
                stop={decision=>{
                  setFeedback({status:decision,scene});
                  if (decision==="expired" || decision==="unavailable") selection.reset();
                }}/>
            : <p id="maono-png-explanation">{status!=="ready" && messages[status]}</p>}
        </div>
        {status!=="ready" && <footer>
          {(status==="failed" || status==="changed") && subject &&
            <button type="button" onClick={()=>void start()}>Verificar novamente</button>}
          <button type="button" onClick={close}>Fechar</button>
        </footer>}
      </dialog>,document.body)}
  </>;
}
