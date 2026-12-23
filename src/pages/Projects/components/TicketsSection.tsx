import TicketPanelGate from "./TicketPanelGate";
import { usePanelAvailability } from "../../../lib/section-context";
import { useSectionCache } from "../../../lib/section-cache";
import { readTicketPage, rememberTicketResult, savedTicketResult, ticketPrefix, useTicketScroll } from "./ticket-session";
import { useInitialLoadingPresentation } from "../../../components/loading/useInitialLoadingPresentation";
import { isRegionAccessDenied, isRegionAuthenticationError } from "../../../components/loading/region-loading-policy";
import TicketFeedbackPanel from "./TicketFeedbackPanel";
import TicketKnowledgePanel from "./TicketKnowledgePanel";
import TicketMetricsPanel from './TicketMetricsPanel';
import TicketExportsPanel from './TicketExportsPanel';
import TicketCasesPanel from './TicketCasesPanel';
import "./ticket-flow.css";
import "./ticket-center-visual.css";
import { DocumentActionMenu } from "./DocumentsUi";
import TicketFlowSettings from "./TicketFlowSettings";
import { useLocation } from "react-router";
import { currentTicketEntry, isTicketLink, readTicketNavigation, rememberTicketFilters, ticketNavigationUrl } from "./ticket-navigation";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { can, type AccessControlUser } from "../../../access-control/can";
import { PERMISSION } from "../../../access-control/permissions";
import {
  LoadingStatus, Skeleton, StaticLoadingText,
} from "../../../components/loading/Skeleton";
import NewTicketPopover from "./NewTicketPopover";
import TicketCalendarView from "./TicketCalendarView";
import TicketDetailDrawer from "./TicketDetailDrawer";
import TicketKanbanBoard from "./TicketKanbanBoard";
import { changeTicketFacets, matchesTicketFilters, ticketQueryKey, type TicketChange } from "./ticket-live-state";
import TicketListView from "./TicketListView";
import TicketsToolbar from "./TicketsToolbar";
import TicketNotifications from "./TicketNotifications";
import TicketErrorNotice from "./TicketErrorNotice";
import {
  getTicketDetails,
  runTicketCommand,
  TicketApiError,
  toTicketApiError,
  updateTicket,
} from "./tickets-api";
import {
  DEFAULT_TICKET_ATTACHMENT_LIMITS,
  type Ticket,
  type TicketCommand,
  type TicketAttachmentLimits,
  type TicketIntakeCapability,
  type TicketDetailResponse,
  type TicketFacets,
  type TicketFilters,
  type TicketListResponse,
  type TicketPagination,
  type TicketStatus,
  type TicketViewMode,
  type UpdateTicketPayload,
} from "./ticket-types";

type TicketsSectionProps = {
  user?: AccessControlUser | null;
  organizationId?: number | string | null;
  organizationName?: string | null;
  onHome: () => void;
};

const EMPTY_FACETS: TicketFacets = {
  byStatus: {
    new: 0,
    open: 0,
    in_progress: 0,
    in_review: 0,
    closed: 0,
  },
  overdue: 0,
};

const EMPTY_PAGINATION: TicketPagination = {
  page: 1,
  limit: 50,
  total: 0,
  totalPages: 1,
  hasMore: false,
};

function mergeTickets(current: Ticket[], incoming: Ticket[]) {
  const byId = new Map(current.map((ticket) => [String(ticket.id), ticket]));
  for (const ticket of incoming) byId.set(String(ticket.id), ticket);
  return Array.from(byId.values());
}

function replaceTicket(current: Ticket[], updated: Ticket) {
  const exists = current.some(
    (ticket) => String(ticket.id) === String(updated.id),
  );
  if (!exists) return [updated, ...current];

  return current.map((ticket) =>
    String(ticket.id) === String(updated.id) ? updated : ticket,
  );
}

function storedViewMode(organizationId: number | string | null | undefined) {
  if (!organizationId || typeof window === "undefined") return "list";
  try {
    const stored = window.localStorage.getItem(`maono:ticket-view:${organizationId}`);
    return stored === "kanban" || stored === "calendar" ? stored : "list";
  } catch {
    return "list";
  }
}

export default function TicketsSection(props: TicketsSectionProps) {
  return <TicketsSectionContent key={JSON.stringify([props.organizationId, props.user?.id, props.user?.role, props.user?.permissions, props.user?.deniedPermissions, props.user?.scopes])} {...props} />;
}

function TicketsSectionContent({
  user,
  organizationId,
  organizationName,
  onHome,
}: TicketsSectionProps) {
  const location = useLocation();
  const [entry] = useState(() => currentTicketEntry(organizationId, user?.id));
  const [navigation] = useState(() => readTicketNavigation(entry.url.href, entry.scope));
  const permissionContext = useMemo(
    () => ({
      organizationId: organizationId ?? undefined,
      organization: organizationId ? { id: organizationId } : undefined,
    }),
    [organizationId],
  );

  const canView = can(user, PERMISSION.TICKET_VIEW, permissionContext);
  const canCreate = can(user, PERMISSION.TICKET_CREATE, permissionContext);
  const canManage = can(user, PERMISSION.TICKET_MANAGE, permissionContext);
  const canUpload = canCreate || canManage;
  const cache = useSectionCache("tickets", organizationId, user);
  const cacheRevision = cache.revision;
  const [pageSize, setPageSize] = useState(() => cache.peek<number>("ui:ticket-size") ?? 10);
  const [viewMode, setViewMode] = useState<TicketViewMode>(() =>
    isTicketLink(entry.url) ? navigation.view : storedViewMode(organizationId),
  );
  // Restore before the loading presentation starts, including an empty query.
  const [initial] = useState(() =>
    canView && organizationId ? savedTicketResult(cache, navigation.filters, viewMode, pageSize) : undefined,
  );
  const snapshotRef = useRef<string | null>(initial?.pagination.snapshot ?? null);
  const snapshotQueryKeyRef = useRef<string | null>(initial ? ticketQueryKey(navigation.filters) : null);
  const [exportOpenSignal, setExportOpenSignal] = useState(0);
  const panelAvailability = usePanelAvailability();
  const [exportAvailable, setExportAvailable] = useState(false);
  const [flowEnabled, setFlowEnabled] = useState(initial?.flowEnabled === true);
  const [queuePolicies, setQueuePolicies] = useState<import('./ticket-types').TicketQueuePolicy[]>(initial?.queuePolicies ?? []);
  const [tickets, setTickets] = useState<Ticket[]>(initial?.tickets ?? []);
  const [triageEnabled, setTriageEnabled] = useState(initial?.triageEnabled === true);
  const [requestIntake, setRequestIntake] = useState<TicketIntakeCapability | undefined>(initial?.capabilities?.requestIntake);
  const [lifecycleEnabled, setLifecycleEnabled] = useState(initial?.lifecycleEnabled === true);
  const [suggestedStatus, setSuggestedStatus] = useState<TicketStatus | null>(null);
  const [filters, setFilters] = useState<TicketFilters>(
    navigation.filters,
  );
  const [debouncedFilters, setDebouncedFilters] = useState<TicketFilters>(
    navigation.filters,
  );
  const [facets, setFacets] = useState<TicketFacets>(initial?.facets ?? EMPTY_FACETS);
  const [pagination, setPagination] =
    useState<TicketPagination>(initial?.pagination ?? EMPTY_PAGINATION);
  const [assignees, setAssignees] = useState<
    TicketDetailResponse["assignees"]
  >(initial?.assignees ?? []);
  const [attachmentLimits, setAttachmentLimits] =
    useState<TicketAttachmentLimits>(initial?.attachmentLimits ?? DEFAULT_TICKET_ATTACHMENT_LIMITS);
  const viewModeRef = useRef(viewMode);
  viewModeRef.current = viewMode;
  const [initialLoading, setInitialLoading] = useState(!initial);
  const [refreshing, setRefreshing] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasLoadedQuery, setHasLoadedQuery] = useState(Boolean(initial));
  const [error, setError] = useState<TicketApiError | null>(null);
  const [queryAccessRevoked, setQueryAccessRevoked] = useState(false);
  const queryAccessRevokedRef = useRef(false);
  const [newTicketOpen, setNewTicketOpen] = useState(false);
  const [selectedTicketId, setSelectedTicketId] = useState<
    number | string | null
  >(navigation.ticketId);
  const [detail, setDetail] = useState<TicketDetailResponse | null>(null);
  const [detailLoading, setDetailLoading] = useState(Boolean(navigation.ticketId));
  const [detailError, setDetailError] = useState<TicketApiError | null>(null);
  const [detailSaving, setDetailSaving] = useState(false);
  const [busyTicketIds, setBusyTicketIds] = useState<Set<string>>(
    () => new Set(),
  );
  const [ticketChanges, setTicketChanges] = useState<TicketChange[]>([]);
  const [boardRefresh, setBoardRefresh] = useState(0);
  // Presentation cancellation outlives the query-keyed Kanban controller.
  const [cancelledQueuePresentations, setCancelledQueuePresentations] = useState<ReadonlySet<string>>(() => new Set());
  const cancelQueuePresentations = useCallback((queues: string[]) => {
    setCancelledQueuePresentations(current => queues.every(queue => current.has(queue))
      ? current : new Set([...current, ...queues]));
  }, []);
  const mutationLocks = useRef(new Set<string>());
  const mutationRevision = useRef(0);
  const mounted = useRef(true);
  const liveFiltersRef = useRef(debouncedFilters); liveFiltersRef.current = debouncedFilters;
  const knownTicketsRef = useRef(new Map<string, Ticket>());
  const queryKeyRef = useRef(ticketQueryKey(debouncedFilters));
  queryKeyRef.current = ticketQueryKey(debouncedFilters);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const [toast, setToast] = useState<string | null>(null);

  const listRequestSequenceRef = useRef(0);
  const visibleTicketsRef = useRef(tickets);
  visibleTicketsRef.current = tickets;
  const detailExitCheck = useRef<(() => boolean) | null>(null);
  const activeUrl = useRef(window.location.href);
  const detailRequestSequenceRef = useRef(0);
  const detailControllerRef = useRef<AbortController | null>(null);
  const organizationKeyRef = useRef(String(organizationId ?? ""));
  const newTicketButtonRef = useRef<HTMLButtonElement | null>(null);
  const selectedTicketKeyRef = useRef(String(selectedTicketId ?? ""));
  selectedTicketKeyRef.current = String(selectedTicketId ?? "");

  organizationKeyRef.current = String(organizationId ?? "");

  const { structurePending, contentPending, stagePending } = useInitialLoadingPresentation({
    pending: initialLoading,
    hasData: hasLoadedQuery && snapshotQueryKeyRef.current === ticketQueryKey(debouncedFilters),
    scopeKey: String(organizationId),
    failed: Boolean(error),
    cancelled: !organizationId || !canView || queryAccessRevoked,
  });
  const sectionRef = useTicketScroll(
    cache,
    JSON.stringify([viewMode, debouncedFilters, viewMode === "list" && [pageSize, pagination.page]]),
    hasLoadedQuery && !contentPending && !queryAccessRevoked && snapshotQueryKeyRef.current === ticketQueryKey(debouncedFilters),
  );

  useEffect(() => {
    const timeout = window.setTimeout(
      () => setDebouncedFilters(filters),
      filters.q === debouncedFilters.q ? 0 : 250,
    );
    return () => window.clearTimeout(timeout);
  }, [debouncedFilters.q, filters]);

  useEffect(() => {
    if (!organizationId || typeof window === "undefined") return;
    try {
      window.localStorage.setItem(`maono:ticket-view:${organizationId}`, viewMode);
    } catch { /* The current view still works from cc_view. */ }
  }, [organizationId, viewMode]);

  useEffect(() => {
    if (canView && user?.id && organizationId && !queryAccessRevoked) {
      rememberTicketFilters(entry.scope, filters);
    }
  }, [canView, user?.id, organizationId, queryAccessRevoked, entry.scope, filters]);

  useEffect(() => {
    if (!toast) return undefined;
    const timeout = window.setTimeout(() => setToast(null), 5_000);
    return () => window.clearTimeout(timeout);
  }, [toast]);

  useEffect(() => { cache.put("ui:ticket-size", pageSize); }, [cache, pageSize]);

  const invalidateQueryAccess = useCallback(() => {
    cache.clear("ticket:");
    queryAccessRevokedRef.current = true;
    listRequestSequenceRef.current += 1;
    detailRequestSequenceRef.current += 1;
    detailControllerRef.current?.abort();
    setInitialLoading(false); setRefreshing(false); setLoadingMore(false); setDetailLoading(false);
    setQueryAccessRevoked(true); setHasLoadedQuery(false);
    setDetail(null); setSelectedTicketId(null); setSuggestedStatus(null); setNewTicketOpen(false);
    knownTicketsRef.current.clear(); setTicketChanges([]);
    setTickets([]); setFacets(EMPTY_FACETS); setPagination(EMPTY_PAGINATION); setAssignees([]);
    snapshotRef.current = null;
  }, [cache]);

  const installTicketPage = useCallback((response: TicketListResponse) => {
    queryAccessRevokedRef.current = false;
    setHasLoadedQuery(true);
    setQueryAccessRevoked(false);
    for (const ticket of response.tickets) knownTicketsRef.current.set(String(ticket.id), ticket);
    setTickets(response.tickets);
    snapshotRef.current = response.pagination.snapshot || null;
    snapshotQueryKeyRef.current = ticketQueryKey(debouncedFilters);
    setFlowEnabled(response.flowEnabled === true);
    setQueuePolicies(response.queuePolicies || []);
    setTriageEnabled(response.triageEnabled === true);
    setRequestIntake(response.capabilities?.requestIntake);
    setLifecycleEnabled(response.lifecycleEnabled === true);
    setFacets(response.facets);
    setPagination(response.pagination);
    setAssignees(response.assignees);
    setAttachmentLimits(
      response.attachmentLimits || DEFAULT_TICKET_ATTACHMENT_LIMITS,
    );
  }, [debouncedFilters]);

  const loadTicketsPage = useCallback(
    async (
      targetPage = 1,
      options: { append?: boolean; background?: boolean; reuseSnapshot?: boolean; preserveError?: boolean } = {},
    ) => {
      if (mutationLocks.current.size) return;
      if (!organizationId || !canView) {
        setTickets([]);
        return;
      }

      listRequestSequenceRef.current += 1;
      const requestSequence = listRequestSequenceRef.current;
      const requestRevision = mutationRevision.current;
      const requestOrganizationKey = String(organizationId);
      const mode = viewModeRef.current;
      const paging = { limit: viewModeRef.current === "list" ? pageSize : 50 };
      const snapshot = targetPage > 1 || options.reuseSnapshot ? snapshotRef.current : null;

      setLoadingMore(Boolean(options.append));
      if (options.background || options.append || targetPage > 1) {
        setRefreshing(true);
      } else {
        setInitialLoading(true);
      }
      if (!options.preserveError) setError(null);

      try {
        let response = await readTicketPage(
          cache, organizationId, debouncedFilters, targetPage, { ...paging, snapshot },
          options.background && !options.append && !options.reuseSnapshot,
        );

        if (
          requestSequence !== listRequestSequenceRef.current || requestRevision !== mutationRevision.current || !mounted.current ||
          requestOrganizationKey !== organizationKeyRef.current
        ) {
          return;
        }

        if (!response.pagination.snapshot && response.pagination.page > response.pagination.totalPages) {
          const lastPage = Math.max(1, response.pagination.totalPages);
          // The server reported a shorter result set. Earlier pages can still contain removed tickets.
          cache.clear(ticketPrefix(debouncedFilters));
          response = await readTicketPage(cache, organizationId, debouncedFilters, lastPage, paging);
          if (requestSequence !== listRequestSequenceRef.current || requestRevision !== mutationRevision.current || !mounted.current || requestOrganizationKey !== organizationKeyRef.current) return;
        }

        const displayed = options.append
          ? { ...response, tickets: mergeTickets(visibleTicketsRef.current, response.tickets) }
          : response;
        rememberTicketResult(cache, debouncedFilters, mode, displayed);
        installTicketPage(displayed);
      } catch (requestError) {
        if (
          requestError instanceof DOMException &&
          requestError.name === "AbortError"
        ) {
          return;
        }
        if (
          requestSequence !== listRequestSequenceRef.current || requestRevision !== mutationRevision.current || !mounted.current ||
          requestOrganizationKey !== organizationKeyRef.current
        ) {
          return;
        }

        const listFailure = toTicketApiError(requestError, "Não foi possível carregar os chamados.");
        if (snapshot && listFailure.code === "TICKET_QUERY_EXPIRED") {
          cache.clear(ticketPrefix(debouncedFilters));
          snapshotRef.current = null;
          setBoardRefresh(current => current + 1);
          void reloadListRef.current(1, { background: true });
          return;
        }
        if (isRegionAccessDenied(listFailure) || listFailure.status === 404) {
          invalidateQueryAccess();
        }
        setError(listFailure);
      } finally {
        if (
          requestSequence === listRequestSequenceRef.current &&
          requestOrganizationKey === organizationKeyRef.current
        ) {
          setInitialLoading(false);
          setRefreshing(false);
          setLoadingMore(false);
        }
      }
    },
    [cache, canView, debouncedFilters, organizationId, pageSize, invalidateQueryAccess, installTicketPage],
  );

  const previousRevision = useRef(cacheRevision);
  useLayoutEffect(() => {
    const changed = previousRevision.current !== cacheRevision;
    previousRevision.current = cacheRevision;
    const saved = canView && organizationId ? savedTicketResult(cache, debouncedFilters, viewMode, pageSize) : undefined;
    if (saved) {
      installTicketPage(saved);
      setInitialLoading(false);
      setRefreshing(false);
      setLoadingMore(false);
      setError(null);
    } else {
      const background = changed && snapshotQueryKeyRef.current === ticketQueryKey(debouncedFilters);
      snapshotRef.current = null;
      if (!background) {
        snapshotQueryKeyRef.current = null;
        setHasLoadedQuery(false);
        setTickets([]);
        setPagination(EMPTY_PAGINATION);
        setFacets(EMPTY_FACETS);
      }
      void loadTicketsPage(1, { background });
    }

    return () => { listRequestSequenceRef.current += 1; };
  }, [cache, cacheRevision, canView, organizationId, debouncedFilters, viewMode, pageSize, installTicketPage, loadTicketsPage]);

  const reloadListRef = useRef(loadTicketsPage);
  reloadListRef.current = loadTicketsPage;

  const recordTicketChange = useCallback((previous: Ticket | null, ticket: Ticket | null, queryKey = queryKeyRef.current, retain = true) => {
    if (!mounted.current || queryAccessRevokedRef.current) return;
    cache.clear("ticket:");
    const revision = ++mutationRevision.current;
    setTicketChanges(current => [...current, { revision, queryKey, previous, ticket, retain }]);
    if (ticket) knownTicketsRef.current.set(String(ticket.id), ticket);
    else if (previous) knownTicketsRef.current.delete(String(previous.id));
    if (queryKey !== queryKeyRef.current) return;
    const id = String((ticket || previous)!.id);
    setTickets(current => {
      const without = current.filter(item => String(item.id) !== id);
      return ticket && matchesTicketFilters(ticket, liveFiltersRef.current) ? replaceTicket(without, ticket) : without;
    });
    setFacets(current => changeTicketFacets(current, previous, ticket, liveFiltersRef.current, Boolean(snapshotRef.current)));
  }, [cache]);

  function lockTicket(ticketId: number | string) {
    const id = String(ticketId);
    if (mutationLocks.current.has(id)) return false;
    mutationLocks.current.add(id);
    setBusyTicketIds(new Set(mutationLocks.current));
    listRequestSequenceRef.current += 1;
    setRefreshing(false);
    if (selectedTicketKeyRef.current === id) {
      detailRequestSequenceRef.current += 1;
      detailControllerRef.current?.abort();
      setDetailLoading(false);
    }
    return true;
  }

  function unlockTicket(ticketId: number | string) {
    mutationLocks.current.delete(String(ticketId));
    if (!mounted.current) {
      cache.invalidate("ticket:");
      return;
    }
    setBusyTicketIds(new Set(mutationLocks.current));
    if (!mutationLocks.current.size) void reloadListRef.current(1, { background: true, preserveError: true });
  }

  const loadDetail = useCallback(
    async (ticketId: number | string) => {
      if (!organizationId) return;

      detailRequestSequenceRef.current += 1;
      const requestSequence = detailRequestSequenceRef.current;
      const requestOrganizationKey = String(organizationId);
      detailControllerRef.current?.abort();
      const controller = new AbortController();
      detailControllerRef.current = controller;

      setDetailLoading(true);
      setDetailError(null);

      try {
        const response = await getTicketDetails(
          organizationId,
          ticketId,
          controller.signal,
          "workspace",
        );

        if (
          requestSequence !== detailRequestSequenceRef.current || !mounted.current ||
          requestOrganizationKey !== organizationKeyRef.current
        ) {
          return;
        }

        setDetail(response);
        const known = knownTicketsRef.current.get(String(ticketId));
        if (!mutationLocks.current.has(String(ticketId)) && known && JSON.stringify(known) !== JSON.stringify(response.ticket)) {
          recordTicketChange(known, response.ticket);
          void reloadListRef.current(1, { background: true, preserveError: true });
        }
        knownTicketsRef.current.set(String(ticketId), response.ticket);
        setLifecycleEnabled(response.lifecycleEnabled === true);
        setAttachmentLimits(
          response.attachmentLimits || DEFAULT_TICKET_ATTACHMENT_LIMITS,
        );
      } catch (requestError) {
        if (
          requestError instanceof DOMException &&
          requestError.name === "AbortError"
        ) {
          return;
        }
        if (
          requestSequence !== detailRequestSequenceRef.current || !mounted.current ||
          requestOrganizationKey !== organizationKeyRef.current
        ) {
          return;
        }

        const detailFailure = toTicketApiError(
          requestError,
          "Não foi possível carregar o chamado.",
        );
        if (isRegionAuthenticationError(detailFailure)) {
          invalidateQueryAccess();
          setError(detailFailure);
          return;
        }
        if (detailFailure.status === 404 || isRegionAccessDenied(detailFailure)) {
          cache.clear("ticket:");
          const removed = knownTicketsRef.current.get(String(ticketId));
          if (removed) {
            recordTicketChange(removed, null);
            void reloadListRef.current(1, { background: true, preserveError: true });
          }
          setDetail(null);
          setSelectedTicketId(null);
          setSuggestedStatus(null);
          setDetailError(null);
          setToast("O chamado não está mais disponível para seu acesso.");
          return;
        }
        setDetailError(detailFailure);
      } finally {
        if (requestSequence === detailRequestSequenceRef.current) {
          setDetailLoading(false);
          detailControllerRef.current = null;
        }
      }
    },
    [cache, organizationId, recordTicketChange, invalidateQueryAccess],
  );

  const openTicket = useCallback(
    (ticket: Ticket) => {
      knownTicketsRef.current.set(String(ticket.id), ticket);
      setSelectedTicketId(ticket.id);
      setSuggestedStatus(null);
      setDetail(null);
      void loadDetail(ticket.id);
    },
    [loadDetail],
  );

  const closeDetail = useCallback(() => {
    detailRequestSequenceRef.current += 1;
    detailControllerRef.current?.abort();
    setSelectedTicketId(null);
    setSuggestedStatus(null);
    setDetail(null);
    setDetailError(null);
  }, []);

  const closeNewTicket = useCallback(() => {
    setNewTicketOpen(false);
  }, []);

  async function changeStatus(ticket: Ticket, status: TicketStatus) {
    if (!organizationId || !canManage || ticket.status === status || mutationLocks.current.has(String(ticket.id))) return;
    if (lifecycleEnabled) {
      openTicket(ticket);
      setSuggestedStatus(status);
      setToast("Complete os campos e confirme a mudança no detalhe do chamado.");
      return;
    }
    if (!lockTicket(ticket.id)) return;
    const queryKey = queryKeyRef.current;
    const optimistic = { ...ticket, status };
    recordTicketChange(ticket, optimistic, queryKey);
    setError(null);
    try {
      const updated = await updateTicket(organizationId, ticket.id, { status }, undefined, { etag: ticket.etag });
      if (!mounted.current) return;
      recordTicketChange(optimistic, updated, queryKey);
      if (String(ticket.id) === selectedTicketKeyRef.current) void loadDetail(ticket.id);
    } catch (requestError) {
      if (!mounted.current) return;
      const statusError = toTicketApiError(requestError, "Não foi possível alterar a situação.");
      const unavailable = isRegionAccessDenied(statusError) || statusError.status === 404;
      recordTicketChange(optimistic, unavailable ? null : ticket, queryKey, false);
      if (unavailable && String(ticket.id) === selectedTicketKeyRef.current) closeDetail();
      if (queryKey === queryKeyRef.current) setError(statusError);
    } finally {
      unlockTicket(ticket.id);
    }
  }

  async function mutateSelectedTicket(write: (organization: number | string, ticketId: number | string) => Promise<Ticket>) {
    if (!organizationId || !selectedTicketId || !canManage || detailSaving || !lockTicket(selectedTicketId)) return;
    setDetailSaving(true);
    const requestTicketId = selectedTicketId;
    const previous = detail?.ticket || tickets.find(ticket => String(ticket.id) === String(requestTicketId)) || null;
    const queryKey = queryKeyRef.current;
    try {
      const updated = await write(organizationId, requestTicketId);
      if (!mounted.current) return;
      recordTicketChange(previous, updated, queryKey);
      if (String(requestTicketId) === selectedTicketKeyRef.current) {
        setDetail(current => current && String(current.ticket.id) === String(requestTicketId) ? { ...current, ticket: updated } : current);
        await loadDetail(requestTicketId);
      }
      setToast(`${updated.code}: ação registrada no chamado.`);
    } catch (requestError) {
      if (!mounted.current) throw requestError;
      const mutationFailure = toTicketApiError(requestError, "Não foi possível atualizar o chamado.");
      if (mutationFailure.status === 404 || isRegionAccessDenied(mutationFailure)) {
        if (previous) recordTicketChange(previous, null, queryKey);
        if (String(requestTicketId) === selectedTicketKeyRef.current) {
          closeDetail();
        }
        setToast("O chamado não está mais disponível para seu acesso.");
      }
      throw mutationFailure;
    } finally {
      if (mounted.current) setDetailSaving(false);
      unlockTicket(requestTicketId);
    }
  }

  async function updateSelectedTicket(payload: UpdateTicketPayload, etag?: string) {
    await mutateSelectedTicket((organization, ticketId) => updateTicket(organization, ticketId, payload, undefined, { etag }));
  }

  async function commandSelectedTicket(command: TicketCommand, etag: string) {
    await mutateSelectedTicket((organization, ticketId) => runTicketCommand(organization, ticketId, command, etag));
  }

  function refreshTickets() {
    if (mutationLocks.current.size) return;
    cache.clear(ticketPrefix(debouncedFilters));
    snapshotRef.current = null;
    setBoardRefresh(current => current + 1);
    setTicketChanges([]);
    void loadTicketsPage(1, { background: true });
  }

  function handleCreated(ticket: Ticket, failedFiles: File[]) {
    if (String(ticket.organizationId) !== organizationKeyRef.current) return;
    if (!mounted.current) {
      cache.invalidate("ticket:");
      return;
    }
    recordTicketChange(null, ticket);
    setToast(
      failedFiles.length > 0
        ? `${ticket.code} criado; ${failedFiles.length} anexo(s) aguardam nova tentativa.`
        : `${ticket.code} criado com sucesso.`,
    );
    void loadTicketsPage(1, { background: true });
  }

  const handleCalendarRange = useCallback((from: string, to: string) => {
    setFilters((current) =>
      current.from === from && current.to === to
        ? current
        : { ...current, from, to, sort: "due_asc" },
    );
  }, []);

  const navigationInitialized = useRef(false);
  const restore = useCallback((event?: PopStateEvent) => {
    const { url, scope } = currentTicketEntry(organizationId, user?.id);
    const next = readTicketNavigation(url.href, scope);
    const previous = selectedTicketKeyRef.current;
    if (previous && (previous !== next.ticketId || new URL(activeUrl.current).pathname !== url.pathname)
      && detailExitCheck.current && !detailExitCheck.current()) {
      event?.stopImmediatePropagation();
      window.history.pushState({ ...window.history.state, maonoTicketScope: scope }, "", activeUrl.current);
      return;
    }
    if (!isTicketLink(url)) return;
    // Normalizing a bookmarked or stale entry must not consume Forward history.
    activeUrl.current = ticketNavigationUrl(url.href, next.view, next.ticketId);
    window.history.replaceState({ ...window.history.state, maonoTicketScope: scope }, "", activeUrl.current);
    setFilters(next.filters); setDebouncedFilters(next.filters); setViewMode(next.view);
    if (previous && previous === next.ticketId) return;
    setSelectedTicketId(next.ticketId); setDetail(null); setSuggestedStatus(null);
    detailControllerRef.current?.abort(); detailRequestSequenceRef.current += 1;
    if (next.ticketId) void loadDetail(next.ticketId);
  }, [organizationId, user?.id, loadDetail]);

  useEffect(() => {
    if (navigation.ticketId) void loadDetail(navigation.ticketId);
    window.addEventListener('popstate',restore,true);
    return () => { window.removeEventListener('popstate',restore,true); detailRequestSequenceRef.current += 1; detailControllerRef.current?.abort(); };
  }, [loadDetail, navigation, restore]);

  // The notice board can navigate to another ticket on the same React Router page.
  useEffect(() => {
    if (location.pathname === window.location.pathname && window.location.href !== activeUrl.current
      && isTicketLink(new URL(window.location.href))) restore();
  }, [location, restore]);

  useEffect(() => {
    const next = ticketNavigationUrl(window.location.href, viewMode, selectedTicketId);
    const state = { ...window.history.state, maonoTicketScope: entry.scope };
    if (navigationInitialized.current && next !== window.location.href) window.history.pushState(state, "", next);
    else if (next !== window.location.href || window.history.state?.maonoTicketScope !== entry.scope) window.history.replaceState(state, "", next);
    activeUrl.current = next;
    navigationInitialized.current = true;
  }, [viewMode, selectedTicketId, entry.scope]);

  if (!organizationId) {
    return (
      <section className="mm-card mm-section-card">
        <h2>Central de Chamados</h2>
        <p>Selecione uma organização para consultar chamados.</p>
      </section>
    );
  }

  if (!canView) {
    return (
      <section className="mm-card mm-section-card">
        <h2>Central de Chamados</h2>
        <p>Você não tem permissão para visualizar chamados desta organização.</p>
      </section>
    );
  }

  const openCount =
    facets.byStatus.open;
  const showInitialSkeleton = contentPending;

  return (
    <section className="ticket-center-shell ticket-center-final" ref={sectionRef}>
      <TicketsToolbar
        structurePending={structurePending}
        contentPending={contentPending}
        organizationId={organizationId}
        organizationName={organizationName}
        filters={filters}
        assignees={assignees}
        viewMode={viewMode}
        canCreate={canCreate}
        onFiltersChange={setFilters}
        onViewModeChange={setViewMode}
        onHome={onHome}
        onNewTicket={() => setNewTicketOpen(true)}
        newTicketButtonRef={newTicketButtonRef}
      />

      <LoadingStatus loading={contentPending || initialLoading || refreshing || filters !== debouncedFilters} refreshing={hasLoadedQuery && !contentPending} label="Carregando resumo dos chamados." refreshingLabel="Atualizando resumo dos chamados." />
        <section
          className="ticket-metrics"
          aria-label="Resumo dos chamados"
          aria-busy={contentPending || initialLoading || refreshing || filters !== debouncedFilters}
        >
          <button
            type="button"
            className={filters.status === "open" ? "is-active" : ""}
            aria-pressed={filters.status === "open" && !filters.overdueOnly}
            onClick={() =>
              setFilters((current) => ({
                ...current,
                status: current.status === "open" && !current.overdueOnly ? "" : "open",
                overdueOnly: false,
              }))
            }
          >
            <span className="ticket-metric-icon metric-open" aria-hidden="true">▣</span>
            <span className="ticket-metric-copy"><span><StaticLoadingText pending={structurePending}>Abertos</StaticLoadingText></span><strong>{contentPending ? <Skeleton width={38} height={25} /> : !hasLoadedQuery ? "—" : openCount}</strong></span>
          </button>
          <button
            type="button"
            className={filters.status === "in_progress" ? "is-active" : ""}
            aria-pressed={filters.status === "in_progress" && !filters.overdueOnly}
            onClick={() =>
              setFilters((current) => ({
                ...current,
                status: "in_progress",
                overdueOnly: false,
              }))
            }
          >
            <span className="ticket-metric-icon metric-progress" aria-hidden="true">◔</span>
            <span className="ticket-metric-copy"><span><StaticLoadingText pending={structurePending}>Em andamento</StaticLoadingText></span><strong>{contentPending ? <Skeleton width={38} height={25} /> : !hasLoadedQuery ? "—" : facets.byStatus.in_progress}</strong></span>
          </button>
          <button
            type="button"
            className={filters.status === "in_review" ? "is-active" : ""}
            aria-pressed={filters.status === "in_review" && !filters.overdueOnly}
            onClick={() =>
              setFilters((current) => ({
                ...current,
                status: "in_review",
                overdueOnly: false,
              }))
            }
          >
            <span className="ticket-metric-icon metric-review" aria-hidden="true">◉</span>
            <span className="ticket-metric-copy"><span><StaticLoadingText pending={structurePending}>Em revisão</StaticLoadingText></span><strong>{contentPending ? <Skeleton width={38} height={25} /> : !hasLoadedQuery ? "—" : facets.byStatus.in_review}</strong></span>
          </button>
          <button
            type="button"
            className={filters.overdueOnly ? "is-active" : ""}
            aria-pressed={filters.overdueOnly}
            onClick={() =>
              setFilters((current) => ({
                ...current,
                status: "",
                overdueOnly: !current.overdueOnly,
              }))
            }
          >
            <span className="ticket-metric-icon metric-overdue" aria-hidden="true">⚠</span>
            <span className="ticket-metric-copy"><span><StaticLoadingText pending={structurePending}>Vencidos</StaticLoadingText></span><strong>{contentPending ? <Skeleton width={38} height={25} /> : !hasLoadedQuery ? "—" : facets.overdue}</strong></span>
          </button>
          <button
            type="button"
            className={filters.status === "closed" ? "is-active" : ""}
            aria-pressed={filters.status === "closed" && !filters.overdueOnly}
            onClick={() =>
              setFilters((current) => ({
                ...current,
                status: "closed",
                overdueOnly: false,
              }))
            }
          >
            <span className="ticket-metric-icon metric-closed" aria-hidden="true">✓</span>
            <span className="ticket-metric-copy"><span><StaticLoadingText pending={structurePending}>Concluídos</StaticLoadingText></span><strong>{contentPending ? <Skeleton width={38} height={25} /> : !hasLoadedQuery ? "—" : facets.byStatus.closed}</strong></span>
          </button>
        </section>

      <TicketNotifications key={`notifications:${organizationId}:${user?.id}`} organizationId={organizationId} userId={user?.id} operator={user?.role === "super_admin"} onOpen={(id) => {
        setSelectedTicketId(id); setSuggestedStatus(null); setDetail(null); void loadDetail(id);
      }} />
      <TicketPanelGate name="feedback">
        <TicketFeedbackPanel structurePending={structurePending} stagePending={stagePending} key={`feedback:${organizationId}:${user?.id}`} organizationId={organizationId} canManage={canManage} onOpen={id=>{setSelectedTicketId(id);setSuggestedStatus(null);setDetail(null);void loadDetail(id);}} />
      </TicketPanelGate>
      <TicketPanelGate name="metrics">
        <TicketMetricsPanel structurePending={structurePending} stagePending={stagePending} organizationId={organizationId} canManage={canManage} />
      </TicketPanelGate>
      <TicketPanelGate name="knowledge">
        <TicketKnowledgePanel structurePending={structurePending} stagePending={stagePending} key={`knowledge:${organizationId}:${user?.id}`} organizationId={organizationId} canManage={canManage} reviewers={assignees} />
      </TicketPanelGate>
      <TicketPanelGate name="cases">
        <TicketCasesPanel structurePending={structurePending} stagePending={stagePending} key={`cases:${organizationId}:${user?.id}`} organizationId={organizationId} canManage={canManage} />
      </TicketPanelGate>
      {can(user, PERMISSION.EXPORT_VIEW, permissionContext) && <TicketPanelGate name="exports" activate={exportOpenSignal}>
        <TicketExportsPanel structurePending={structurePending} stagePending={stagePending} key={`exports:${organizationId}:${user?.id}`} organizationId={organizationId} canCreate={can(user, PERMISSION.EXPORT_CREATE, permissionContext)} canDownload={can(user, PERMISSION.EXPORT_DOWNLOAD, permissionContext)} openSignal={exportOpenSignal} onAvailabilityChange={setExportAvailable} />
      </TicketPanelGate>}
      {flowEnabled && canManage ? <TicketFlowSettings organizationId={organizationId} policies={queuePolicies} onSaved={() => cache.invalidate()} /> : null}
      {hasLoadedQuery && !contentPending ? <p className="mm-sr-only" role="status">
        {viewMode === "kanban" ? "Carregamento por fila. " : ""}{pagination.total} acessíveis nesta consulta.
        {pagination.snapshotAt ? " Ordem preservada por até 15 minutos; use Atualizar consulta no menu para incluir novos chamados." : ""}
      </p> : null}
      {error ? (
        <TicketErrorNotice
          error={error}
          onRetry={() => void loadTicketsPage(1)}
        />
      ) : null}

      <div
        className="ticket-view-region"
      >
        {viewMode !== "list" ? <div className="ticket-view-actions"><DocumentActionMenu label="Mais opções dos chamados" disabled={initialLoading} actions={[{ label: "Atualizar consulta", onSelect: refreshTickets, disabled: refreshing || filters !== debouncedFilters }]} /></div> : null}
        {queryAccessRevoked && viewMode === "kanban" ? null : viewMode === "list" ? (
          <TicketListView
            selectionScope={`${JSON.stringify(debouncedFilters)}:${pagination.page}:${pageSize}`}
            tickets={tickets}
            pagination={pagination}
            pageSize={pageSize}
            loading={initialLoading || refreshing || filters !== debouncedFilters}
            initialLoading={initialLoading && tickets.length === 0}
            contentPending={showInitialSkeleton}
            structurePending={structurePending}
            error={Boolean(error)}
            canCreate={canCreate}
            onNewTicket={() => setNewTicketOpen(true)}
            busyTicketIds={busyTicketIds}
            onOpen={openTicket}
            onPageSizeChange={setPageSize}
            onRefresh={refreshTickets}
            canExport={can(user, PERMISSION.EXPORT_VIEW, permissionContext)}
            exportAvailable={panelAvailability?.exports ?? exportAvailable}
            onExport={() => setExportOpenSignal(current => current + 1)}
            onPageChange={(targetPage) =>
              void loadTicketsPage(targetPage, { background: true, reuseSnapshot: true })
            }
          />
        ) : viewMode === "kanban" ? (
          <TicketKanbanBoard
            cancelledQueuePresentations={cancelledQueuePresentations}
            onCancelQueuePresentations={cancelQueuePresentations}
            structurePending={structurePending}
            stagePending={stagePending}
            key={`${organizationId}:${ticketQueryKey(debouncedFilters)}`}
            refreshKey={boardRefresh + cacheRevision}
            cache={cache}
            onAccessRevoked={failure => { invalidateQueryAccess(); setError(failure); }}
            onSnapshotExpired={refreshTickets}
            organizationId={organizationId}
            filters={debouncedFilters}
            snapshot={boardRefresh || snapshotQueryKeyRef.current !== ticketQueryKey(debouncedFilters) ? null : pagination.snapshot}
            changes={ticketChanges}
            canManage={canManage}
            busyTicketIds={busyTicketIds}
            onOpen={openTicket}
            onStatusChange={(ticket, status) =>
              void changeStatus(ticket, status)
            }
          />
        ) : (
          <TicketCalendarView
            from={filters.from}
            loading={initialLoading || refreshing || filters !== debouncedFilters}
            initialLoading={initialLoading && tickets.length === 0}
            contentPending={showInitialSkeleton}
            structurePending={structurePending}
            loadingMore={loadingMore}
            error={Boolean(error)}
            tickets={tickets}
            onOpen={openTicket}
            onRangeChange={handleCalendarRange}
          />
        )}

        {!showInitialSkeleton &&
        viewMode === "calendar" &&
        pagination.hasMore ? (
          <button
            type="button"
            className="ticket-load-more"
            disabled={refreshing}
            onClick={() =>
              void loadTicketsPage(pagination.page + 1, {
                append: true,
                background: true,
              })
            }
          >
            {refreshing ? "Carregando..." : "Carregar mais chamados"}
          </button>
        ) : null}
      </div>

      {toast ? (
        <div className="ticket-toast" role="status">
          {toast}
        </div>
      ) : null}

      {canCreate && !queryAccessRevoked && <NewTicketPopover
        key={String(organizationId)}
        open={newTicketOpen && hasLoadedQuery}
        organizationId={organizationId}
        organizationName={organizationName}
        requestIntake={requestIntake}
        assignees={assignees}
        triageEnabled={triageEnabled}
        lifecycleEnabled={lifecycleEnabled}
        onRefreshCapabilities={() => void loadTicketsPage(pagination.page, { background: true })}
        canManage={canManage}
        attachmentLimits={attachmentLimits}
        onClose={closeNewTicket}
        onCreated={handleCreated}
      />}

      <TicketDetailDrawer
        key={`detail:${organizationId}:${selectedTicketId ?? "closed"}`}
        open={selectedTicketId !== null}
        organizationName={organizationName}
        isSuperAdmin={user?.role === "super_admin"}
        exitCheck={detailExitCheck}
        organizationId={organizationId}
        detail={detail}
        loading={detailLoading}
        error={detailError}
        saving={detailSaving || busyTicketIds.has(String(selectedTicketId))}
        canManage={canManage}
        canUpload={canUpload}
        attachmentLimits={attachmentLimits}
        currentUserId={user?.id}
        onClose={closeDetail}
        onRetry={() => {
          if (selectedTicketId) void loadDetail(selectedTicketId);
        }}
        onReload={() => {
          if (selectedTicketId) {
            if (!mounted.current) {
              cache.invalidate("ticket:");
              return;
            }
            cache.clear("ticket:");
            setBoardRefresh(current => current + 1);
            void loadDetail(selectedTicketId);
            void loadTicketsPage(1, { background: true });
          }
        }}
        onUpdate={updateSelectedTicket}
        onCommand={commandSelectedTicket}
        suggestedStatus={suggestedStatus}
      />
    </section>
  );
}
