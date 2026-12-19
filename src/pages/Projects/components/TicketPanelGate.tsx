import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { usePanelAvailability, type Panel } from "../../../lib/section-context";

const panels: Record<Panel, [string, string]> = {
  metrics: ["ticket-metrics-panel", "Métricas do atendimento"],
  feedback: ["ticket-feedback-panel", "Resultado, esforço e feedback"],
  knowledge: ["ticket-knowledge", "Conhecimento e respostas reutilizáveis"],
  cases: ["ticket-cases", "Incidentes e problemas"],
  exports: ["ticket-exports", "Relatórios e exportações"],
};

// Only a server-confirmed capability gets a disclosure. A panel still owns
// its requests, retries, permission checks and pending form after first use.
export default function TicketPanelGate({ name, activate = 0, children }: {
  name: Panel;
  activate?: number;
  children: ReactNode;
}) {
  const availability = usePanelAvailability();
  const [opened, setOpened] = useState(false);
  const [ready, setReady] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLDetailsElement>(null);
  const wanted = opened || activate > 0;
  const enabled = availability?.[name];
  useLayoutEffect(() => {
    const host = panel.current;
    if (!host || !wanted || ready || !enabled) return;
    // The authorized panel creates its native details only once its data arrives.
    // Preserve the user's disclosure and focus without reopening it on refresh.
    function reveal() {
      const details = host?.querySelector("details");
      if (!details && !host?.querySelector(".ticket-optional-panel-error")) return;
      if (details) {
        details.open = Boolean(trigger.current?.open || activate);
        if (trigger.current?.contains(document.activeElement)) {
          details.querySelector("summary")?.focus({ preventScroll: true });
        }
      }
      setReady(true);
    }
    const observer = new MutationObserver(reveal);
    observer.observe(host, { childList: true, subtree: true });
    reveal();
    return () => observer.disconnect();
  }, [activate, enabled, ready, wanted]);

  if (availability === undefined) return children;
  if (!enabled) return null;
  const [className, label] = panels[name];
  return <>
    {!ready && <details className={className} ref={trigger} onToggle={event => {
      if (event.currentTarget.open) setOpened(true);
    }}>
      <summary>{label}</summary>
      <span role="status">Carregando…</span>
    </details>}
    {wanted && <div ref={panel} style={{ display: "contents" }}>{children}</div>}
  </>;
}
