import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { TicketWorkspaceIcon as Icon } from "./TicketWorkspaceIcon";
import { formatTicketDate, formatTicketDateTime, ticketPersonName } from "./ticket-format";
import { CATEGORY_LABELS, PRIORITY_LABELS, STATUS_LABELS, type Ticket, type TicketDetailResponse } from "./ticket-types";
import { DEMAND_NATURE_LABELS, getTicketTriageQuestions, IMPACT_LABELS, URGENCY_LABELS } from "./ticket-triage-form";
import { TicketIntakeSummary } from "./TicketTriageFields";
import "./ticket-detail-workspace.css";

export type ExitCheck = RefObject<(() => boolean) | null>;
export type TicketPanel = "details" | "classification" | "attachments" | "sla" | "changes";
export type PanelState = { dirty: boolean; busy: boolean; uncertain: boolean };
const panels = [
  ["details", "Detalhes do chamado", "info"],
  ["classification", "Classificação", "tag"],
  ["attachments", "Anexos", "attachment"],
  ["sla", "SLA e prazos", "clock"],
  ["changes", "Mudanças vinculadas", "changes"],
] as const;

type ShellProps = {
  organization: string;
  exitCheck?: ExitCheck;
  canLeave: () => boolean;
  pending: boolean;
  onClose: () => void;
  children: ReactNode;
};

export function TicketDetailWorkspace({ organization, exitCheck, canLeave, pending, onClose, children }: ShellProps) {
  const back = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!exitCheck) return;
    exitCheck.current = canLeave;
    return () => { exitCheck.current = null; };
  }, [exitCheck, canLeave]);
  useLayoutEffect(() => {
    // The workspace owns the viewport. The list stays mounted at its return position.
    const previous = document.activeElement;
    const app = document.getElementById("root");
    const inert = app?.inert;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    if (app && !app.contains(back.current)) app.inert = true;
    back.current?.focus({ preventScroll: true });
    return () => {
      document.body.style.overflow = overflow;
      if (app) app.inert = !!inert;
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true });
    };
  }, []);
  useEffect(() => {
    if (!pending) return;
    function warn(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = true;
    }
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [pending]);

  const page = (
    <main className="ticket-workspace" aria-label="Detalhes do chamado"
      onClickCapture={event => {
        const link = (event.target as Element).closest("a[href]");
        if (link && !link.hasAttribute("download") && !link.hasAttribute("target") &&
          !event.ctrlKey && !event.metaKey && !event.shiftKey && !canLeave()) event.preventDefault();
      }}>
      <header className="ticket-ws-bar">
        <span className="ticket-ws-brand">
          <svg width="28" height="33" viewBox="0 0 28 33" fill="currentColor" aria-hidden="true">
            <path fillRule="evenodd" d="M14 1C4 1 0 11 5 19l9 13 9-13C28 11 24 1 14 1Zm0 6a5 5 0 1 0 0 10 5 5 0 0 0 0-10Z" />
          </svg>Maõno
        </span>
        <button ref={back} type="button" className="ticket-ws-back" aria-label="Voltar à Central de Chamados"
          onClick={() => { if (canLeave()) onClose(); }}>
          <Icon name="back" /> Central de Chamados
        </button>
        <span className="ticket-ws-org" title={organization}><Icon name="building" /><span>{organization}</span></span>
      </header>
      {children}
    </main>
  );
  return typeof document === "undefined" ? page : createPortal(page, document.body);
}

export function StatusBadge({ ticket }: { ticket: Ticket }) {
  return <span className={"ticket-status-badge status-" + ticket.status}>{STATUS_LABELS[ticket.status]}</span>;
}

export function TicketFacts({ ticket }: { ticket: Ticket }) {
  return <dl className="ticket-ws-facts">
    <div><dt>Solicitante</dt><dd>{ticket.createdBy ? ticketPersonName(ticket.createdBy) : "Não informado"}</dd></div>
    <div><dt>Responsável</dt><dd>{ticketPersonName(ticket.assignedTo)}</dd></div>
    <div><dt>Status</dt><dd><StatusBadge ticket={ticket} /></dd></div>
    <div><dt>Prioridade</dt><dd><span className={"ticket-priority priority-" + ticket.priority}>{PRIORITY_LABELS[ticket.priority]}</span></dd></div>
    <div><dt>Prazo</dt><dd>{ticket.dueAt ? formatTicketDate(ticket.dueAt) : "Não definido"}</dd></div>
  </dl>;
}

export function Classification({ detail, compact, onEdit }: { detail: TicketDetailResponse; compact?: boolean; onEdit?: () => void }) {
  const t = detail.ticket;
  const author = detail.assignees.find(p => String(p.id) === String(t.triagedBy));
  const rows = [
    ["layers", "Tipo de solicitação", t.demandNature && DEMAND_NATURE_LABELS[t.demandNature]],
    ["screen", "Área afetada", CATEGORY_LABELS[t.category]],
    ["people", "Impacto", t.impact && IMPACT_LABELS[t.impact]],
    ["bolt", "Urgência", t.urgency && URGENCY_LABELS[t.urgency]],
  ] as const;
  const classified = t.triageSource === "human" && !t.needsTriage;
  const by = author ? ticketPersonName(author) : t.triagedBy ? "Usuário #" + t.triagedBy : "Pessoa responsável";
  return (
    <section className={compact ? "ticket-ws-summary" : "ticket-ws-classification"} aria-label="Classificação do chamado">
      {compact ? <div className="ticket-ws-subhead">
        <h3>Classificação</h3>
        {onEdit && <button type="button" onClick={onEdit} aria-label="Editar classificação"><Icon name="edit" /></button>}
      </div> : <p className="ticket-ws-muted">Como o chamado foi classificado</p>}
      <dl className={compact ? "ticket-ws-facts" : "ticket-ws-class-list"}>
        {rows.map(([name, label, value]) => <div key={name}>
          <dt>{!compact && <Icon name={name} size={24} />}{label}</dt><dd>{value || "Não informado"}</dd>
        </div>)}
      </dl>
      {!compact && <dl className="ticket-ws-answers">
        <div><dt>Resultado esperado</dt><dd>{t.expectedResult || "Não informado"}</dd></div>
        {getTicketTriageQuestions(t.demandNature || "").map(({ key, label }) => t.triageAnswers?.[key] &&
          <div key={key}><dt>{label}</dt><dd>{t.triageAnswers[key]}</dd></div>)}
        {t.context && <div><dt>Contexto adicional</dt><dd>{t.context}</dd></div>}
        {t.priorityReason && <div><dt>Justificativa</dt><dd>{t.priorityReason}</dd></div>}
      </dl>}
      <div className="ticket-ws-author">
        {classified ? <>
          {!compact && <span aria-hidden="true">{by.slice(0, 2).toUpperCase()}</span>}
          <div>Classificado por <strong>{by}</strong>{!compact && <small>{formatTicketDateTime(t.triagedAt)}</small>}</div>
        </> : t.triageSource === "legacy" && !t.requestIntake ? "Chamado anterior à classificação estruturada" : "Aguardando triagem"}
      </div>
      {!compact && onEdit && <button type="button" className="ticket-ws-outline" onClick={onEdit}>
        <Icon name="edit" />{classified ? "Editar classificação" : "Classificar chamado"}
      </button>}
      {!compact && t.requestIntake && <details className="ticket-ws-disclosure"><summary>Relato do solicitante</summary><TicketIntakeSummary ticket={t} /></details>}
    </section>
  );
}

type RailProps = {
  panel: TicketPanel | null;
  select: (panel: TicketPanel | null) => void;
  available: Record<TicketPanel, boolean>;
  count: number;
  children: ReactNode;
};

export function TicketDetailRail({ panel, select, available, count, children }: RailProps) {
  const refs = useRef<Partial<Record<TicketPanel, HTMLButtonElement | null>>>({});
  const scroll = useRef<HTMLElement>(null);
  const positions = useRef<Partial<Record<TicketPanel, number>>>({});
  const [lastPanel, setLastPanel] = useState<TicketPanel>("details");
  useLayoutEffect(() => {
    const el = scroll.current;
    if (!panel || !el) return;
    const offsets = positions.current;
    el.scrollTop = offsets[panel] || 0;
    return () => { offsets[panel] = el.scrollTop; };
  }, [panel]);
  useEffect(() => {
    if (panel) setLastPanel(panel);
  }, [panel]);
  useEffect(() => {
    if (!panel) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented ||
          document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]:not([hidden]), [role="listbox"]:not([hidden])')) return;
      event.preventDefault();
      select(null);
      refs.current[panel]?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [panel, select]);
  const title = panels.find(([key]) => key === (panel ?? lastPanel))![1];
  return <>
    <aside className="ticket-ws-panel" id="ticket-context" hidden={!panel} ref={scroll} aria-labelledby="ticket-context-name">
      <div className="ticket-ws-panel-title">
        <h2 id="ticket-context-name">{title}{panel === "attachments" && <span>{count}</span>}</h2>
        <button type="button" onClick={() => { select(null); refs.current[panel ?? lastPanel]?.focus(); }}>
          Recolher <Icon name="chevrons" size={16} />
        </button>
      </div>
      {children}
    </aside>
    <nav className="ticket-ws-rail" aria-label="Painéis do chamado">
      {panels.map(([key, label, icon]) => available[key] && <button type="button" key={key}
        ref={el => { refs.current[key] = el; }} aria-label={label} aria-expanded={key === panel} aria-controls="ticket-context"
        onClick={() => select(key === panel ? null : key)}>
        <Icon name={icon} size={25} /><span aria-hidden="true">{label}</span>
      </button>)}
    </nav>
  </>;
}
