import { useId, useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import "./sector-removal.css";

type Props = { label: string; onCancel: () => void; onConfirm: () => void };

// Keep the map responsive while a user considers deleting the last IBGE layer.
// The first (and initially focused) action is always the non-destructive one.
export default function SectorRemovalDialog({ label, onCancel, onConfirm }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const title = useId();
  const description = useId();
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return createPortal(
    <dialog ref={ref} className="maono-sector-removal" aria-labelledby={title} aria-describedby={description}
      onCancel={event => { event.preventDefault(); onCancel(); }}>
      <h2 id={title}>Remover a camada do IBGE?</h2>
      <div id={description}>
        <strong>{label}</strong>
        <p>Ao salvar o mapa, você também remove os filtros e a aparência desta camada.
          Se quiser mantê-los, cancele e oculte a camada pelo ícone de olho.</p>
      </div>
      <footer>
        <button type="button" onClick={onCancel}>Cancelar</button>
        <button type="button" onClick={onConfirm}>Remover camada</button>
      </footer>
    </dialog>,
    document.body,
  );
}
