import { useLayoutEffect, useRef, useState } from "react";
import { UniversalLoader } from "../../../../components/loading";
import "./territory-loading.css";

type Props = {
  busy: boolean;
  onClear: () => void;
};

export function TerritoryLoading({ busy, onClear }: Props) {
  const [visible, setVisible] = useState(false);
  const clear = useRef(onClear);

  useLayoutEffect(() => {
    clear.current = onClear;
  }, [onClear]);

  useLayoutEffect(() => {
    if (busy) {
      if (visible) return;
      const show = window.setTimeout(() => setVisible(true), 150);
      return () => window.clearTimeout(show);
    }
    if (visible) setVisible(false);
    // O voo só começa depois que o véu saiu do DOM. Uma nova carga cancela o quadro.
    const frame = window.requestAnimationFrame(() => clear.current());
    return () => window.cancelAnimationFrame(frame);
  }, [busy, visible]);

  if (!busy || !visible) return null;
  return (
    <div
      className="maono-territory-loading"
      data-maono-no-preview="true"
    >
      <UniversalLoader size="page" accessibleLabel="Atualizando o mapa" />
    </div>
  );
}
