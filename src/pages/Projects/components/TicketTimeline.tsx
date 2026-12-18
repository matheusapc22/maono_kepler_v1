import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { TicketWorkspaceIcon } from "./TicketWorkspaceIcon";
import { formatTicketHistoryDay, formatTicketTime, ticketPersonName } from "./ticket-format";
import { mergeTicketTimeline, ticketInitials } from "./ticket-timeline";
import { listTicketTimeline, toTicketApiError } from "./tickets-api";
import type {
  Ticket,
  TicketConversationMessage,
  TicketDetailResponse,
  TicketTimelineFilter,
  TicketTimelineItem,
  TicketTimelinePage,
} from "./ticket-types";
import "./ticket-timeline.css";

type TimelineProps = {
  organizationId: number | string;
  ticket: Ticket;
  refreshToken?: TicketDetailResponse;
  conversationEnabled: boolean;
  canViewInternal: boolean;
  onAccessChange: () => void;
  onVerified: () => void;
  renderMessage: (message: TicketConversationMessage, compact: boolean) => ReactNode;
};

const filters = [
  ["all", "Tudo"],
  ["messages", "Mensagens"],
  ["changes", "Alterações"],
] as const;

export function TicketTimeline(props: TimelineProps) {
  // An explicit filter change must fetch fresh data, even when returning to “Tudo”.
  const [selection, setFilter] = useState<TicketTimelineFilter>();
  const filter = selection ?? "all";
  return (
    <section className="ticket-timeline" aria-labelledby="ticket-history-title">
      <div className="ticket-timeline-heading">
        <h2 id="ticket-history-title">Histórico do chamado</h2>
        <div className="ticket-timeline-filters" role="group" aria-label="Filtrar histórico">
          {filters.map(([value, label]) => (
            <button
              type="button"
              key={value}
              aria-pressed={filter === value}
              onClick={() => { if (filter !== value) setFilter(value); }}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      <TimelineFeed key={filter} {...props} filter={filter}
        initialPage={selection === undefined ? props.refreshToken?.timeline : undefined} />
    </section>
  );
}

type Anchor = { key: string | undefined; offset: number; scrollTop: number };

function readingPosition(view: HTMLElement, older: boolean): Anchor | null {
  if (!older && view.scrollHeight - view.scrollTop - view.clientHeight < 24) return null;
  const top = view.getBoundingClientRect().top;
  const first = Array.from(view.querySelectorAll<HTMLElement>("[data-timeline-key]"))
    .find((item) => item.getBoundingClientRect().bottom > top);
  return {
    key: first?.dataset.timelineKey,
    offset: first ? first.getBoundingClientRect().top - top : 0,
    scrollTop: view.scrollTop,
  };
}

function TimelineFeed({
  organizationId, ticket, filter, refreshToken, renderMessage, initialPage,
  conversationEnabled, canViewInternal, onAccessChange, onVerified,
}: TimelineProps & { filter: TicketTimelineFilter; initialPage?: TicketTimelinePage }) {
  const view = useRef<HTMLDivElement>(null);
  const anchor = useRef<Anchor | null>(null);
  const request = useRef<AbortController | null>(null);
  const [page, setPage] = useState<TicketTimelinePage | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  async function load(older = false, included?: TicketTimelinePage) {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    setError(null);
    setLoading(true);
    function invalidate() {
      setPage(null);
      setError("O acesso ao histórico mudou. Atualize o chamado.");
      onAccessChange();
    }
    try {
      const fetchPage = (cursor?: string | null) =>
        listTicketTimeline(organizationId, ticket.id, filter, cursor, signal);
      const accessChanged = (result: TicketTimelinePage) =>
        result.conversationEnabled !== conversationEnabled ||
        result.canViewInternal !== canViewInternal ||
        result.items.some(({ message }) => message && (
          !conversationEnabled || (!canViewInternal &&
            (message.kind === "internal" || message.audience === "internal"))
        ));
      let incoming = included ?? await fetchPage(older ? page?.nextCursor : null);
      if (signal.aborted) return;
      if (accessChanged(incoming)) return invalidate();

      // Bridge a burst of more than one page between two detail refreshes.
      const previousKeys = new Set(page?.items.map((item) => item.key));
      while (!older && previousKeys.size && incoming.hasMore && incoming.nextCursor &&
        !incoming.items.some((item) => previousKeys.has(item.key))) {
        const earlier = await fetchPage(incoming.nextCursor);
        if (signal.aborted) return;
        if (accessChanged(earlier)) return invalidate();
        if (earlier.nextCursor === incoming.nextCursor) throw new Error("Cursor repetido");
        incoming = mergeTicketTimeline(incoming, earlier, true);
      }
      anchor.current = view.current && page ? readingPosition(view.current, older) : null;
      onVerified();
      setPage(mergeTicketTimeline(page, incoming, older));
    } catch (failure) {
      if (signal.aborted) return;
      const { status } = toTicketApiError(failure);
      if ([401, 403, 404, 409].includes(status || 0)) return invalidate();
      setError("Não foi possível carregar o histórico.");
    } finally {
      if (!signal.aborted) setLoading(false);
    }
  }

  // A refresh uses the current page and callbacks, but adding a page must not
  // itself trigger another request.
  const refresh = useRef(load);
  refresh.current = load;
  useEffect(() => {
    void refresh.current(false, initialPage);
    return () => request.current?.abort();
  }, [organizationId, ticket.id, refreshToken, conversationEnabled, canViewInternal, initialPage]);

  useLayoutEffect(() => {
    const viewport = view.current;
    if (!viewport || !page) return;
    const saved = anchor.current;
    if (!saved) {
      viewport.scrollTop = viewport.scrollHeight;
      return;
    }
    const first = Array.from(viewport.querySelectorAll<HTMLElement>("[data-timeline-key]"))
      .find((item) => item.dataset.timelineKey === saved.key);
    viewport.scrollTop = first
      ? viewport.scrollTop + first.getBoundingClientRect().top - viewport.getBoundingClientRect().top - saved.offset
      : saved.scrollTop;
  }, [page]);

  return (
    <div className="ticket-timeline-feed" ref={view} tabIndex={0} role="region" aria-label="Registros do chamado">
      <span className="ticket-timeline-announcement" role="status">
        {loading ? "Carregando histórico…" : page ? "Histórico atualizado." : ""}
      </span>
      {error && (
        <div role="alert" className="ticket-timeline-notice">
          {error} <button type="button" onClick={() => void load()}>Tentar novamente</button>
        </div>
      )}
      {!page && loading && <p className="ticket-timeline-notice">Carregando histórico…</p>}
      {page?.hasMore && (
        <button className="ticket-timeline-earlier" type="button"
          disabled={loading || !page.nextCursor} onClick={() => void load(true)}>
          {loading ? "Carregando…" : "Carregar anteriores"}
        </button>
      )}
      {page && !page.items.length && !page.hasMore && (
        <p className="ticket-timeline-notice">Nenhum registro neste filtro.</p>
      )}
      <ol className="ticket-timeline-list">
        {page?.items.map((item, index) => {
          const day = formatTicketHistoryDay(item.createdAt);
          const startsDay = !index || day !== formatTicketHistoryDay(page.items[index - 1].createdAt);
          return (
            <li key={item.key}>
              {startsDay && <h3 className="ticket-timeline-day">{day}</h3>}
              <TimelineRow item={item} ticket={ticket} renderMessage={renderMessage} />
            </li>
          );
        })}
      </ol>
    </div>
  );
}

function TimelineRow({ item, ticket, renderMessage }: {
  item: TicketTimelineItem;
  ticket: Ticket;
  renderMessage: TimelineProps["renderMessage"];
}) {
  const activity = item.kind === "activity" ? item : null;
  const opening = activity?.eventType === "ticket.created";
  const person = item.kind === "message" ? item.message.author :
    opening ? item.actor ?? ticket.createdBy : item.actor;
  const internal = item.message?.kind === "internal";
  const expected = ticket.requestIntake?.expectedResult || ticket.expectedResult;
  const icon = activity?.eventType === "ticket.priority.changed" ? "flag" :
    activity?.eventType === "ticket.triage.changed" ? "tag" : activity?.message ? "edit" : "changes";

  return (
    <div className="ticket-timeline-row" data-timeline-key={item.key} data-internal={internal}>
      {opening || item.kind === "message" ? (
        <span aria-hidden="true" className="ticket-timeline-avatar">{ticketInitials(person)}</span>
      ) : (
        <span aria-hidden="true" className="ticket-timeline-symbol"><TicketWorkspaceIcon name={icon} size={22} /></span>
      )}
      <div className="ticket-timeline-entry">
        <div className="ticket-timeline-byline">
          <div>
            {person && <strong>{ticketPersonName(person)}</strong>}
            {item.kind === "message" ? (
              <small>{internal ? "Nota interna" : "Comentário"}
                {item.message.version > 1 && ` · Editada · v${item.message.version}`}
              </small>
            ) : opening ? (
              person ? " abriu o chamado." : item.summary
            ) : (
              <span>{person ? " · " : ""}{item.summary}</span>
            )}
          </div>
          <time dateTime={item.createdAt || undefined}>{formatTicketTime(item.createdAt)}</time>
        </div>
        {opening && (
          <div className="ticket-timeline-opening">
            <p>{ticket.description}</p>
            {expected && <p>Resultado esperado: {expected}</p>}
          </div>
        )}
        {item.kind === "message" && renderMessage(item.message, false)}
        {activity?.message && (
          <details className="ticket-timeline-reference">
            <summary>Ver {internal ? "nota interna" : "resposta"} e revisões</summary>
            {renderMessage(activity.message, true)}
          </details>
        )}
      </div>
    </div>
  );
}
