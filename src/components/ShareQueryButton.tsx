import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import "./ShareQueryButton.css";

type Props = { getUrl: () => string; disabledReason?: string };

export default function ShareQueryButton({ getUrl, disabledReason }: Props) {
  const [copied, setCopied] = useState(false);
  const [manual, setManual] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2500);
    return () => window.clearTimeout(timer);
  }, [copied]);

  useEffect(() => {
    if (!manual || !dialog.current) return;
    const modal = dialog.current;
    modal.showModal();
    modal.querySelector("input")?.select();
    return () => modal.close();
  }, [manual]);

  async function share() {
    const url = getUrl();
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      setManual(url);
    }
  }

  return (
    <>
      <button type="button" className="mm-share-query" aria-label="Compartilhar consulta"
        aria-description={disabledReason}
        disabled={Boolean(disabledReason)} title={disabledReason || "Copiar link com os filtros atuais"}
        onClick={share}>
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
          <path d="M10 13a5 5 0 0 0 7.55.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.72M14 11a5 5 0 0 0-7.55-.54l-3 3a5 5 0 0 0 7.07 7.07l1.72-1.72" />
        </svg>
        <span>Compartilhar consulta</span>
      </button>
      {copied && createPortal(<div className="mm-share-query-confirmation" role="status">Link da consulta copiado.</div>, document.body)}
      {manual && createPortal(
        <dialog className="mm-share-query-dialog" ref={dialog} aria-labelledby={title} onClose={() => setManual("")}>
          <h2 id={title}>Compartilhar consulta</h2>
          <p>O navegador não permitiu a cópia automática. Copie o link selecionado para compartilhar os filtros atuais.</p>
          <input aria-label="Link da consulta" readOnly value={manual} onFocus={event => event.target.select()} />
          <button type="button" className="mm-share-query" onClick={() => dialog.current?.close()}>Fechar</button>
        </dialog>, document.body,
      )}
    </>
  );
}
