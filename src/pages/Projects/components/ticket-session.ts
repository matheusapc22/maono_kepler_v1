import { useLayoutEffect, useRef } from "react";
import type { SectionCache } from "../../../lib/section-cache";
import { ticketQueryKey } from "./ticket-live-state";
import type { TicketFilters, TicketListResponse, TicketPagination, TicketViewMode } from "./ticket-types";
import { listTickets } from "./tickets-api";

export function ticketPrefix(filters: TicketFilters) {
  return "ticket:" + ticketQueryKey(filters) + ":";
}

export function snapshotExpired(pagination?: TicketPagination) {
  return Boolean(pagination?.snapshot && pagination.expiresAt &&
    Date.parse(pagination.expiresAt) <= Date.now());
}

function pageKey(filters: TicketFilters, limit: number, page: number, queue?: string, snapshot?: string | null) {
  // A queue or subsequent page belongs to one frozen ordering. Page one of
  // the unpartitioned query supplies the token for the following pages.
  return ticketPrefix(filters) + JSON.stringify([queue, limit, page, queue || page > 1 ? snapshot : null]);
}

export async function readTicketPage(
  cache: SectionCache,
  organization: string | number,
  filters: TicketFilters,
  page: number,
  options: { limit: number; snapshot?: string | null; queue?: string },
  forceFresh = false,
) {
  const key = pageKey(filters, options.limit, page, options.queue, options.snapshot);
  const saved = cache.peek<TicketListResponse>(key);
  const force = forceFresh || snapshotExpired(saved?.pagination) ||
    Boolean(saved && options.snapshot && saved.pagination.snapshot !== options.snapshot);
  // The session, not the component, owns the fetch. Detaching a view must
  // not cancel an identical request that the next view can consume.
  const result = await cache.read(key, async signal => {
    const response = await listTickets(organization, filters, page, signal, { ...options, includeUndated: true });
    if (!Array.isArray(response.tickets) || !response.pagination || !response.facets ||
        response.tickets.some(ticket => String(ticket.organizationId) !== String(organization))) {
      throw new Error("Resposta de chamados inválida.");
    }
    return response;
  }, { force });
  // A stale offset can finish after a new view starts reading the same
  // filters. Evict stored offsets before recovery without cancelling that
  // read (including a possible 403) or removing a frozen snapshot.
  const { pagination } = result;
  if (!pagination.snapshot && pagination.page > Math.max(1, pagination.totalPages)) {
    cache.evictCached(ticketPrefix(filters), value => {
      const savedPage = (value as { pagination?: TicketPagination } | null)?.pagination;
      return Boolean(savedPage && !savedPage.snapshot);
    });
  }
  return result;
}

export function rememberTicketResult(
  cache: SectionCache, filters: TicketFilters, mode: TicketViewMode, response: TicketListResponse,
) {
  cache.put(ticketPrefix(filters) + mode + ":" + response.pagination.limit, response);
}

export function savedTicketResult(cache: SectionCache, filters: TicketFilters, mode: TicketViewMode, size: number) {
  // List and calendar may both request 50 rows, but only the calendar merges
  // successive pages. A board can use metadata from either unpartitioned query.
  const modes: TicketViewMode[] = mode === "kanban" ? ["kanban", "list", "calendar"] : [mode];
  for (const candidate of modes) {
    const limit = candidate === "list" ? size : 50;
    const saved = cache.peek<TicketListResponse>(ticketPrefix(filters) + candidate + ":" + limit)
      ?? cache.peek<TicketListResponse>(pageKey(filters, limit, 1));
    if (saved && !snapshotExpired(saved.pagination)) return saved;
  }
}

export function useTicketScroll(cache: SectionCache, view: string, ready: boolean) {
  const root = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (!root.current || !ready) return;
    const main = root.current.closest<HTMLElement>(".mm-projects-main");
    const regions = Array.from(root.current.querySelectorAll<HTMLElement>(
      ".ticket-list-scroll, .ticket-kanban, .ticket-kanban-stack, .ticket-calendar-grid",
    ));
    if (main) regions.unshift(main);
    const key = "ui:ticket-scroll:" + view;
    const saved = cache.peek<[number, number][]>(key);
    if (saved) regions.forEach((element, index) => {
      const offset = saved[index];
      if (offset) [element.scrollLeft, element.scrollTop] = offset;
    });
    const remember = () => cache.put(key, regions.map(element => [element.scrollLeft, element.scrollTop]));
    for (const element of regions) element.addEventListener("scroll", remember, { passive: true });
    return () => {
      for (const element of regions) element.removeEventListener("scroll", remember);
    };
  }, [cache, view, ready]);
  return root;
}
