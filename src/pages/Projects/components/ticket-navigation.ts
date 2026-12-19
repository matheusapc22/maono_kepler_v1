import { DEFAULT_TICKET_FILTERS, type TicketFilters, type TicketViewMode } from "./ticket-types.ts";
import { readSessionQuery, writeSessionQuery } from "../../../lib/query-session.ts";
const prefix = "cc_";
const filterKeys = Object.keys(DEFAULT_TICKET_FILTERS) as (keyof TicketFilters)[];

export function isTicketLink(url: URL) {
  return url.searchParams.has('cc_view') || url.searchParams.has('cc_ticket') || url.searchParams.has('cc_org');
}

function withoutTicketParams(url: URL) {
  for (const key of [...url.searchParams.keys()]) if (key.startsWith(prefix)) url.searchParams.delete(key);
  return url;
}

export function leaveTicketUrl(url: string) {
  return withoutTicketParams(new URL(url)).href;
}

// The session alone chooses the organization. A history entry can only cause
// stale ticket data to be discarded, never a change to the session.
export function ticketEntryUrl(url: string, organizationId: string, staleEntry: boolean) {
  const target = new URL(url);
  if (!isTicketLink(target)) return target;
  const legacy = target.searchParams.getAll('cc_org');
  const view = target.searchParams.get('cc_view');
  if (staleEntry || (legacy.length && (legacy.length !== 1 || !organizationId || legacy[0] !== organizationId))) {
    withoutTicketParams(target);
  }
  target.searchParams.delete('cc_org');
  target.searchParams.set('cc_view', view === 'kanban' || view === 'calendar' ? view : 'list');
  return target;
}

export function currentTicketEntry(organizationId?: string | number | null, userId?: string | number | null) {
  const id = String(organizationId ?? '');
  const scope = JSON.stringify([String(userId ?? ''), id]);
  const previous = window.history.state?.maonoTicketScope;
  const url = ticketEntryUrl(window.location.href, id, previous != null && previous !== scope);
  return { url, scope };
}

function readFilters(params: URLSearchParams): TicketFilters {
  const filters = { ...DEFAULT_TICKET_FILTERS };
  filters.q = (params.get('cc_q') || '').slice(0,160);
  const status = params.get('cc_status'), priority = params.get('cc_priority'), sort = params.get('cc_sort');
  if (['new','open','in_progress','in_review','closed'].includes(status || '')) filters.status = status as TicketFilters['status'];
  if (['low','normal','high'].includes(priority || '')) filters.priority = priority as TicketFilters['priority'];
  if (['updated_desc','updated_asc','due_asc','priority_desc'].includes(sort || '')) filters.sort = sort as TicketFilters['sort'];
  const assignee = params.get('cc_assigneeId') || '';
  if (assignee === 'unassigned' || /^[1-9]\d*$/.test(assignee)) filters.assigneeId = assignee;
  for (const key of ['from','to'] as const) {
    const date = params.get(prefix + key) || '';
    if (/^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0,10) === date) filters[key] = date;
  }
  filters.overdueOnly = params.get('cc_overdueOnly') === '1';
  return filters;
}

function filterParams(filters: TicketFilters) {
  const params = new URLSearchParams();
  for (const key of filterKeys) {
    const value = filters[key];
    if (value && value !== DEFAULT_TICKET_FILTERS[key]) {
      params.set(prefix + key, value === true ? '1' : String(value));
    }
  }
  return params;
}

export function rememberTicketFilters(scope: string, filters: TicketFilters) {
  const value = filterParams(filters).toString();
  writeSessionQuery('tickets:' + scope, value || null);
}

export function readTicketNavigation(url: string, scope?: string) {
  const target = new URL(url);
  const params = target.searchParams;
  // Even a shared empty query must replace, rather than merge with, saved filters.
  const shared = params.get('cc_shared') === '1' || filterKeys.some(key => params.has(prefix + key));
  const filters = readFilters(!scope || (isTicketLink(target) && shared)
    ? params
    : new URLSearchParams(readSessionQuery('tickets:' + scope) ?? ''));
  const view = params.get('cc_view');
  const ticket = params.get('cc_ticket');
  return { filters, view: (view === 'kanban' || view === 'calendar' ? view : 'list') as TicketViewMode, ticketId: ticket && /^[1-9]\d*$/.test(ticket) ? ticket : null };
}
export function ticketNavigationUrl(url: string, view: TicketViewMode, ticketId: string | number | null) {
  const target = withoutTicketParams(new URL(url));
  target.searchParams.set('cc_view',view);
  if (ticketId) target.searchParams.set('cc_ticket',String(ticketId));
  return target.href;
}

export function shareTicketQueryUrl(url: string, filters: TicketFilters, view: TicketViewMode) {
  // Build from an allowlist. A link never inherits another screen's context.
  const target = new URL('/projects', url);
  target.searchParams.set('cc_view', view);
  target.searchParams.set('cc_shared', '1');
  for (const [key, value] of filterParams(filters)) target.searchParams.set(key, value);
  return target.href;
}
export function ticketQueueAge(enteredAt?: string | null, now = Date.now()) {
  if (!enteredAt || !Number.isFinite(Date.parse(enteredAt))) return 'Início não observado';
  const hours = Math.max(0, Math.floor((now - Date.parse(enteredAt)) / 3600000));
  return hours < 24 ? `${hours} h na fila` : `${Math.floor(hours / 24)} d na fila`;
}
