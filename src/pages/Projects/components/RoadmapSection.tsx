import { useInitialLoadingPresentation } from "../../../components/loading/useInitialLoadingPresentation";
import { useSectionCache, type SectionCache } from "../../../lib/section-cache";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Skeleton, LoadingStatus, StaticLoadingText } from "../../../components/loading/Skeleton";
import { useSkeletonCount } from "../../../components/loading/useSkeletonCount";
import { isRegionAccessDenied, isRegionAuthenticationError } from "../../../components/loading/region-loading-policy";
import RoadmapDependencies from "./RoadmapDependencies";
import { Link } from "react-router";
import { MaonoSelect } from "../../../components/selection/MaonoSelect";
import RoadmapBoardWorkspace, { PausedStrategyPlans } from "./RoadmapBoardWorkspace";
import { useBoardNavigation } from "./roadmap-board-navigation";
import RoadmapPhases from "./RoadmapPhases";
import RoadmapStrategyEditor from "./RoadmapStrategyEditor";
import RoadmapHorizonDecision from "./RoadmapHorizonDecision";
import { DocumentIcon } from "./DocumentsUi";
import DocumentsPagination from "./DocumentsPagination";
import { paginateRoadmapTasks, reconcileRoadmapPagination, roadmapPaginationKey, type RoadmapPaginationState } from "./roadmap-pagination";
import "./roadmap-workspace.css";
import { can, type AccessControlUser } from "../../../access-control/can";
import { PERMISSION } from "../../../access-control/permissions";
import { normalizeUserError } from "../../../lib/user-error-catalog";
import { apiErrorDiagnostic } from "../../../lib/error-contract";
import { createRoadmap, createRoadmapTask, createTaskComment, deleteRoadmapTask, getRoadmap, listRoadmaps, listTaskComments, updateRoadmapTask } from "./roadmap-api";
import { DEFAULT_ROADMAP_FILTERS, ROADMAP_PRIORITY_LABELS, ROADMAP_STATUS_LABELS, type RoadmapBundle, type RoadmapComment, type RoadmapFilters, type RoadmapScale, type RoadmapSummary, type RoadmapTask, type RoadmapTaskStatus, type RoadmapView } from "./roadmap-types";

type Props = { user?: AccessControlUser | null; organizationId?: number | string | null; organizationName?: string | null; onHome?: () => void };
const DAY = 86400000;
const today = () => new Date().toISOString().slice(0, 10);
const formatDate = (value: string) => new Date(`${value}T12:00:00`).toLocaleDateString("pt-BR", { day: "2-digit", month: "short", year: "numeric" });
const person = (task: RoadmapTask) => task.assigneeName || "Não atribuído";
const errorText = (error: unknown) => normalizeUserError(error).message || "Não foi possível concluir.";

function timelineDays(start: string, end: string) { return Math.max(1, Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / DAY) + 1); }
function position(value: string, start: string, total: number) { return Math.max(0, Math.min(100, (Math.round((Date.parse(`${value}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / DAY) / total) * 100)); }

function RoadmapMetrics({ bundle, loading, structurePending }: { bundle: RoadmapBundle | null; loading: boolean; structurePending: boolean }) {
  const items = [
    ["Progresso geral", bundle ? `${bundle.metrics.progress}%` : null, "◔"],
    ["Em andamento", bundle?.metrics.inProgress, "▶"],
    ["Atrasadas", bundle?.metrics.overdue, "!"],
    ["Bloqueadas", bundle?.metrics.blocked, "◆"],
    ["Próximo marco", bundle ? bundle.metrics.nextMilestone ? formatDate(bundle.metrics.nextMilestone.startDate) : "—" : null, "◇"],
  ];
  return <section className="roadmap-metrics" aria-label="Indicadores do roadmap" aria-busy={loading}>{items.map(([label, value, icon], index) => <article key={label}><span aria-hidden="true">{icon}</span><div><small><StaticLoadingText pending={structurePending}>{String(label)}</StaticLoadingText></small><strong>{value ?? (loading ? <Skeleton width={index === 4 ? 110 : 52} height={index === 4 ? 18 : 25} /> : "—")}</strong></div></article>)}</section>;
}

function GanttView({ bundle, tasks, onOpen, scale, skeletonCount = 0, structurePending }: { bundle: RoadmapBundle | null; tasks: RoadmapTask[]; onOpen: (task: RoadmapTask) => void; scale: RoadmapScale; skeletonCount?: number; structurePending: boolean }) {
  const start = bundle?.roadmap.startDate; const end = bundle?.roadmap.endDate; const total = start && end ? timelineDays(start, end) : 1;
  const markerCount = scale === "day" ? 14 : scale === "week" ? 12 : 8;
  const markers = start ? Array.from({ length: markerCount }, (_, index) => {
    const day = Math.round((total - 1) * index / Math.max(1, markerCount - 1));
    const date = new Date(Date.parse(`${start}T00:00:00Z`) + day * DAY).toISOString().slice(0, 10);
    return { date, left: (day / total) * 100 };
  }) : [];
  const todayLeft = start ? position(today(), start, total) : 0;
  return <div className={`roadmap-gantt${skeletonCount ? " roadmap-loading-gantt" : ""}`} role="table" aria-label="Cronograma Gantt">
    <div className="roadmap-gantt-head" role="row"><strong role="columnheader"><StaticLoadingText pending={structurePending}>Tarefa / responsável</StaticLoadingText></strong><div role="columnheader" aria-label="Datas do cronograma">{markers.map((item) => <span key={item.date} title={formatDate(item.date)} style={{ left: `${item.left}%` }}>{scale === "month" ? new Date(`${item.date}T12:00:00`).toLocaleDateString("pt-BR", { month: "short" }) : new Date(`${item.date}T12:00:00`).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" })}</span>)}{!bundle && skeletonCount ? <div className="roadmap-loading-dates" aria-hidden="true">{Array.from({ length: 6 }, (_, index) => <Skeleton key={index} width={42} height={12} />)}</div> : null}</div></div>
    <div className="roadmap-gantt-body">
      {bundle ? <i className="roadmap-today-line" style={{ left: `calc(320px + (100% - 320px) * ${todayLeft / 100})` }}><span>Hoje</span></i> : null}
      {skeletonCount ? <div className="roadmap-loading" aria-hidden="true">{Array.from({ length: skeletonCount }, (_, index) => <div className="roadmap-loading-row" key={index}>
        <div className="roadmap-loading-field"><Skeleton width={`${72 - index % 3 * 8}%`} height={14} /><Skeleton width="48%" height={11} /></div>
        <div className="roadmap-loading-timeline"><Skeleton width={`${28 + index % 3 * 12}%`} height={24} style={{ marginLeft: `${index % 4 * 12}%` }} /></div>
      </div>)}</div> : null}
      {tasks.map((task) => {
        const left = position(task.startDate, start!, total); const right = position(task.endDate, start!, total); const overdue = !["completed", "cancelled"].includes(task.status) && task.endDate < today();
        return <button type="button" role="row" key={task.id} className="roadmap-gantt-row" onClick={() => onOpen(task)} onKeyDown={(event) => { if (event.key === "Enter") onOpen(task); }}>
          <span role="cell"><b>{task.title}</b><small>{task.phaseName} · {person(task)}</small></span>
          <span role="cell" className="roadmap-timeline-cell">
            {task.isMilestone ? <i className="roadmap-milestone" style={{ left: `${left}%` }} title={`Marco: ${task.title}`} /> : <i className={`roadmap-task-bar status-${task.status} ${overdue ? "is-overdue" : ""}`} style={{ left: `${left}%`, width: `${Math.max(1.5, right - left + 100 / total)}%` }} aria-label={`${task.title}, ${formatDate(task.startDate)} a ${formatDate(task.endDate)}, ${task.progress}% concluído`}><em style={{ width: `${task.progress}%` }} /></i>}
          </span>
        </button>;
      })}
    </div>
  </div>;
}

function ListView({ tasks, onOpen, skeletonCount = 0, structurePending }: { tasks: RoadmapTask[]; onOpen: (task: RoadmapTask) => void; skeletonCount?: number; structurePending: boolean }) {
  return <div className={`roadmap-list${skeletonCount ? " roadmap-loading-list" : ""}`}><table><thead><tr><th scope="col"><StaticLoadingText pending={structurePending}>Tarefa</StaticLoadingText></th><th scope="col"><StaticLoadingText pending={structurePending}>Fase</StaticLoadingText></th><th scope="col"><StaticLoadingText pending={structurePending}>Período</StaticLoadingText></th><th scope="col"><StaticLoadingText pending={structurePending}>Status</StaticLoadingText></th><th scope="col"><StaticLoadingText pending={structurePending}>Progresso</StaticLoadingText></th><th scope="col"><StaticLoadingText pending={structurePending}>Responsável</StaticLoadingText></th></tr></thead><tbody className={skeletonCount ? "roadmap-loading" : undefined} aria-hidden={skeletonCount ? true : undefined}>
    {Array.from({ length: skeletonCount }, (_, index) => <tr className="roadmap-loading-row" key={`pending-${index}`}>
      <td><Skeleton width={`${72 - index % 3 * 8}%`} height={14} /><Skeleton width="48%" height={11} /></td>
      {Array.from({ length: 5 }, (_, column) => <td key={column}><Skeleton width={`${54 + (index + column) % 3 * 9}%`} height={column === 2 ? 24 : 13} /></td>)}
    </tr>)}
    {tasks.map((task) => <tr key={task.id} tabIndex={0} onClick={() => onOpen(task)} onKeyDown={(event) => { if (event.key === "Enter") onOpen(task); }}><td><strong>{task.title}</strong>{task.isMilestone ? <small>Marco</small> : null}</td><td>{task.phaseName}</td><td>{formatDate(task.startDate)} — {formatDate(task.endDate)}</td><td><span className={`roadmap-status status-${task.status}`}>{ROADMAP_STATUS_LABELS[task.status]}</span></td><td>{task.progress}%</td><td>{person(task)}</td></tr>)}
  </tbody></table></div>;
}

type TaskForm = { title: string; description: string; phaseId: string; startDate: string; endDate: string; status: RoadmapTaskStatus; progress: number; priority: "low" | "normal" | "high" | "critical"; assigneeId: string; isMilestone: boolean };
function TaskDrawer({ cache, onDenied, task, bundle, canManage, canComment, onOpenPhases, organizationId, onClose, onSaved }: { cache: SectionCache; onDenied: (error: unknown) => void; task: RoadmapTask | null; bundle: RoadmapBundle; canManage: boolean; canComment: boolean; onOpenPhases?: () => void; organizationId: number | string; onClose: () => void; onSaved: () => void }) {
  const initial: TaskForm = task ? { title: task.title, description: task.description || "", phaseId: String(task.phaseId), startDate: task.startDate, endDate: task.endDate, status: task.status, progress: task.progress, priority: task.priority, assigneeId: String(task.assigneeId || ""), isMilestone: task.isMilestone } : { title: "", description: "", phaseId: String(bundle.phases[0]?.id || ""), startDate: today(), endDate: today(), status: "planned", progress: 0, priority: "normal", assigneeId: "", isMilestone: false };
  const roadmapId = bundle.roadmap.id;
  const taskId = task?.id;
  const commentsKey = `map:${roadmapId}:comments:${taskId}:`;
  const revision = cache.revision;
  const [form, setForm] = useState<TaskForm>(initial);
  const [comments, setComments] = useState<RoadmapComment[]>(() => cache.peek<RoadmapComment[]>(commentsKey) ?? []);
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useEffect(() => {
    if (!taskId) return;
    let current = true;
    cache.read(commentsKey, signal => listTaskComments(organizationId, roadmapId, taskId, signal))
      .then(items => { if (current) setComments(items); })
      .catch(value => {
        if (!current || value?.name === "AbortError") return;
        if (isRegionAccessDenied(value) || apiErrorDiagnostic(value)?.status === 404) onDenied(value);
        else setError(errorText(value));
      });
    return () => { current = false; };
  }, [cache, commentsKey, organizationId, roadmapId, taskId, revision, onDenied]);
  function handleTaskFailure(value: unknown) {
    if (isRegionAccessDenied(value) || apiErrorDiagnostic(value)?.status === 404) {
      if (mounted.current) onDenied(value);
      else cache.invalidate();
    } else if (mounted.current) setError(errorText(value));
  }
  async function save(event: React.FormEvent) { event.preventDefault(); if (!canManage) return; setBusy(true); setError(null); try { const payload = { ...form, phaseId: Number(form.phaseId), assigneeId: form.assigneeId ? Number(form.assigneeId) : null, version: task?.version }; if (task) await updateRoadmapTask(organizationId, bundle.roadmap.id, task.id, payload); else await createRoadmapTask(organizationId, bundle.roadmap.id, payload); onSaved(); if (mounted.current) onClose(); } catch (value) { handleTaskFailure(value); } finally { setBusy(false); } }
  async function sendComment(event: React.FormEvent) {
    event.preventDefault();
    if (!taskId || !comment.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const items = await createTaskComment(organizationId, roadmapId, taskId, comment);
      if (!mounted.current) {
        cache.invalidate(commentsKey);
        return;
      }
      cache.clear(commentsKey);
      cache.put(commentsKey, items);
      setComments(items);
      setComment("");
    } catch (value) {
      handleTaskFailure(value);
    } finally {
      if (mounted.current) setBusy(false);
    }
  }
  return <div className="roadmap-drawer-backdrop" role="presentation" onMouseDown={(event) => { if (event.currentTarget === event.target) onClose(); }}><aside className="roadmap-drawer" role="dialog" aria-modal="true" aria-label={task ? `Detalhes de ${task.title}` : "Nova tarefa"}><header><div><small>{task ? "Tarefa do roadmap" : "Planejamento operacional"}</small><h3>{task ? task.title : "Nova tarefa"}</h3></div><button type="button" onClick={onClose} aria-label="Fechar">×</button></header><form onSubmit={save}>
    <label className="wide">Título<input value={form.title} disabled={!canManage} required maxLength={180} onChange={(e) => setForm({ ...form, title: e.target.value })} /></label>
    <label className="wide">Descrição<textarea value={form.description} disabled={!canManage} maxLength={5000} onChange={(e) => setForm({ ...form, description: e.target.value })} /></label>
    <label>Fase<MaonoSelect value={form.phaseId} disabled={!canManage} onChange={(e) => setForm({ ...form, phaseId: e.target.value })}>{bundle.phases.map((phase) => <option key={phase.id} value={phase.id}>{phase.name}</option>)}</MaonoSelect></label>
    {onOpenPhases ? <button className="mm-button" type="button" onClick={onOpenPhases}>Fases</button> : null}
    <label>Responsável<MaonoSelect value={form.assigneeId} disabled={!canManage} onChange={(e) => setForm({ ...form, assigneeId: e.target.value })}><option value="">Não atribuído</option>{bundle.assignees.map((item) => <option key={item.id} value={item.id}>{item.name || item.email}</option>)}</MaonoSelect></label>
    <label>Início<input type="date" value={form.startDate} disabled={!canManage} required onChange={(e) => setForm({ ...form, startDate: e.target.value, ...(form.isMilestone ? { endDate: e.target.value } : {}) })} /></label>
    <label>Fim<input type="date" value={form.endDate} disabled={!canManage || form.isMilestone} required onChange={(e) => setForm({ ...form, endDate: e.target.value })} /></label>
    <label>Status<MaonoSelect value={form.status} disabled={!canManage} onChange={(e) => setForm({ ...form, status: e.target.value as RoadmapTaskStatus })}>{Object.entries(ROADMAP_STATUS_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</MaonoSelect></label>
    <label>Prioridade<MaonoSelect value={form.priority} disabled={!canManage} onChange={(e) => setForm({ ...form, priority: e.target.value as TaskForm["priority"] })}>{Object.entries(ROADMAP_PRIORITY_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</MaonoSelect></label>
    <label className="wide">Progresso: {form.progress}%<input type="range" min="0" max="100" step="5" value={form.progress} disabled={!canManage} onChange={(e) => setForm({ ...form, progress: Number(e.target.value) })} /></label>
    <label className="roadmap-check wide"><input type="checkbox" checked={form.isMilestone} disabled={!canManage || busy}
      onChange={(e) => {
        const isMilestone = e.target.checked;
        setForm({ ...form, isMilestone, ...(!task && isMilestone ? {
          endDate: form.startDate, progress: form.progress === 100 ? 100 : 0,
        } : {}) });
      }} /> Esta entrega é um marco</label>
    {error ? <p className="mm-error-text wide">{error}</p> : null}
    {canManage ? <footer className="wide">{task ? <button type="button" className="danger" disabled={busy} onClick={() => { if (window.confirm("Arquivar esta tarefa?")) void deleteRoadmapTask(organizationId, bundle.roadmap.id, task.id).then(() => { onSaved(); if (mounted.current) onClose(); }).catch(handleTaskFailure); }}>Arquivar</button> : <span />}<button type="submit" className="mm-button" disabled={busy}>{busy ? "Salvando..." : "Salvar tarefa"}</button></footer> : null}
  </form>
    {task ? <RoadmapDependencies cache={cache} onDenied={onDenied} key={`${organizationId}/${bundle.roadmap.id}/${task.id}`} organizationId={organizationId} roadmapId={bundle.roadmap.id} taskId={task.id} /> : null}
    {task ? <section className="roadmap-comments"><h4>Comentários</h4>{comments.length ? comments.map((item) => <article key={item.id}><strong>{item.authorName || "Usuário"}</strong><time>{new Date(item.createdAt).toLocaleString("pt-BR")}</time><p>{item.content}</p></article>) : <p>Nenhum comentário.</p>}{canComment ? <form onSubmit={sendComment}><textarea value={comment} maxLength={2000} placeholder="Adicione um comentário..." onChange={(e) => setComment(e.target.value)} /><button className="mm-button" disabled={busy || !comment.trim()}>Comentar</button></form> : null}</section> : null}</aside></div>;
}

type RoadmapWorkspace = {
  roadmapId: number | null;
  filters: RoadmapFilters;
  view: RoadmapView;
  scale: RoadmapScale;
  pagination: RoadmapPaginationState;
};

function bundleKey(roadmapId: number, queryKey: string) {
  // Overdue counts can change at the day boundary without a write.
  return `map:${roadmapId}:bundle:${today()}:${queryKey}`;
}

export default function RoadmapSection(props: Props) {
  const key = JSON.stringify([props.organizationId, props.user?.id, props.user?.role, props.user?.permissions, props.user?.deniedPermissions, props.user?.scopes]);
  return <ScopedRoadmap key={key} {...props} />;
}

type ExecutionState = { plan: number; filters: RoadmapFilters; view: RoadmapView; scale: RoadmapScale };

function LinkedTask({ bundle, task }: { bundle: RoadmapBundle; task: RoadmapTask }) {
  const details = useRef<HTMLDetailsElement>(null);
  return <>
    <h2 className="strategy-task-heading">Gantt · Tarefa #{task.id}</h2>
    <div className="roadmap-scroll">
      <GanttView bundle={bundle} tasks={[task]} structurePending={false} scale="week"
        onOpen={() => { if (details.current) details.current.open = !details.current.open; }} />
    </div>
    <details className="strategy-task" open ref={details}>
      <summary>{task.title}</summary>
      <p>{task.phaseName} · {formatDate(task.startDate)} a {formatDate(task.endDate)} · {task.progress}% concluído</p>
      {task.description && <p>{task.description}</p>}
    </details>
  </>;
}

function ScopedRoadmap(props: Props) {
  const { link, navigate } = useBoardNavigation();
  const [previous, setPrevious] = useState<ExecutionState>();
  const org = Number(props.organizationId);
  const { user, organizationId } = props;
  const canView = !!organizationId && can(user, PERMISSION.ROADMAP_VIEW, { organizationId, organization: { id: organizationId } });
  if (link) return <RoadmapBoardWorkspace key={JSON.stringify([link.org, link.plan, link.task])}
    allowed={canView && link.org === org && link.plan > 0} link={link} navigate={navigate}
    renderTask={(bundle, task) => <LinkedTask bundle={bundle} task={task} />} />;
  return <RoadmapExecution {...props} canView={canView} initial={previous}
    openBoard={state => {
      setPrevious(state);
      navigate({ org, plan: state.plan, query: { search: "", horizon: "" } });
    }} />;
}

function RoadmapExecution({ user, organizationId, organizationName, onHome, initial, openBoard, canView }: Props & {
  initial?: ExecutionState; openBoard: (state: ExecutionState) => void; canView: boolean;
}) {
  const context = useMemo(() => ({ organizationId: organizationId || undefined, organization: organizationId ? { id: organizationId } : undefined }), [organizationId]);
  const canManage = can(user, PERMISSION.ROADMAP_MANAGE, context) || can(user, PERMISSION.ROADMAP_TASK_MANAGE, context); const canComment = can(user, PERMISSION.ROADMAP_COMMENT_CREATE, context);
  const canManagePhases = can(user, PERMISSION.ROADMAP_MANAGE, context);
  const [phasePanel, setPhasePanel] = useState<string | null>(null);
  const scopeKey = organizationId && canView ? String(organizationId) : null;
  const cache = useSectionCache("roadmap", organizationId, user);
  const revision = cache.revision;
  const workspace = scopeKey ? cache.peek<RoadmapWorkspace>("ui:workspace") : undefined;
  const cachedIndex = scopeKey ? cache.peek<RoadmapSummary[]>("index") : undefined;
  const initialId = cachedIndex?.find(item => item.id === (initial?.plan ?? workspace?.roadmapId))?.id ?? cachedIndex?.[0]?.id ?? null;
  const initialFilters = initial?.filters ?? workspace?.filters ?? DEFAULT_ROADMAP_FILTERS;
  const [index, setIndex] = useState<{ scopeKey: string | null; items: RoadmapSummary[]; status: "loading" | "ready" | "error" }>({ scopeKey, items: cachedIndex ?? [], status: cachedIndex ? "ready" : "loading" });
  const [selection, setSelection] = useState<{ scopeKey: string | null; id: number | null }>({ scopeKey, id: initialId });
  const roadmaps = index.scopeKey === scopeKey ? index.items : [];
  const roadmapId = selection.scopeKey === scopeKey ? selection.id : null;
  // A paused organization denies Gantt reads. Keep only the open editor's
  // identity while the strategy endpoint independently checks permission.
  const [interrupted, setInterrupted] = useState<{ scopeKey: string | null; id: number | null } | null>(null);
  const editorId = roadmapId ?? (interrupted?.scopeKey === scopeKey ? interrupted.id : null);
  const setRoadmapId = (id: number | null) => { setPhasePanel(null); setSelection({ scopeKey, id }); };
  const [bundleState, setBundleState] = useState<{ scopeKey: string; queryKey: string; value: RoadmapBundle } | null>(() => {
    if (!scopeKey || !initialId) return null;
    const queryKey = roadmapPaginationKey(organizationId, initialId, initialFilters);
    const value = cache.peek<RoadmapBundle>(bundleKey(initialId, queryKey));
    return value ? { scopeKey, queryKey, value } : null;
  });
  // Keep the current roadmap visible during refresh, but never reuse another organization's data.
  const bundle = bundleState && bundleState.scopeKey === scopeKey && bundleState.value.roadmap.id === roadmapId ? bundleState.value : null;
  const [filters, setFilters] = useState<RoadmapFilters>(initialFilters);
  const [view, setView] = useState<RoadmapView>(() => (window.innerWidth < 760 ? "list" : initial?.view ?? workspace?.view ?? "gantt"));
  const [scale, setScale] = useState<RoadmapScale>(initial?.scale ?? workspace?.scale ?? "week");
  const [loadingQueryKey, setLoadingQueryKey] = useState<string | null>(null);
  const [errorState, setErrorState] = useState<{ scopeKey: string | null; queryKey: string | null; message: string } | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false); const [selected, setSelected] = useState<RoadmapTask | null>(null);
  const requestRef = useRef(0); const indexRequestRef = useRef(0);
  const bundleControllerRef = useRef<AbortController | null>(null); const indexControllerRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const queryKey = roadmapPaginationKey(organizationId, roadmapId, filters);
  const currentRequestRef = useRef({ scopeKey, queryKey, editorId });
  currentRequestRef.current = { scopeKey, queryKey, editorId };
  const error = errorState && errorState.scopeKey === scopeKey && (errorState.queryKey === null || errorState.queryKey === queryKey) ? errorState.message : null;
  const loadedBundleKey = bundle ? bundleState?.queryKey : null;
  const indexPending = scopeKey !== null && (index.scopeKey !== scopeKey || index.status === "loading");
  // A selected but not-yet-loaded bundle includes the index-to-detail handoff and search debounce.
  const loading = indexPending || loadingQueryKey === queryKey || Boolean(roadmapId && loadedBundleKey !== queryKey && !error);
  const { structurePending, contentPending } = useInitialLoadingPresentation({
    pending: loading,
    hasData: Boolean(bundle) || (index.scopeKey === scopeKey && index.status === "ready" && roadmaps.length === 0),
    scopeKey: scopeKey ?? "unavailable", failed: Boolean(error), cancelled: !scopeKey,
  });
  const presentationLoading = loading || contentPending;
  const presentedBundle = contentPending ? null : bundle;
  useLayoutEffect(() => {
    setDrawerOpen(false);
    setSelected(null);
  }, [roadmapId]);
  const [pagination, setPagination] = useState<RoadmapPaginationState>(workspace?.pagination ?? { queryKey: "", pageIndex: 0, pageSize: 10 });
  const totalTasks = bundle?.tasks.length ?? 0;
  const resolvedPagination = reconcileRoadmapPagination(pagination, queryKey, totalTasks);
  const page = paginateRoadmapTasks(bundle?.tasks ?? [], resolvedPagination.pageIndex, resolvedPagination.pageSize);
  const paginationPending = loading || loadedBundleKey !== queryKey;
  const estimatedRows = useSkeletonCount({ layout: "table", pageSize: page.pageSize, itemHeight: 58, reservedHeight: 500 });
  const skeletonCount = contentPending ? estimatedRows : 0;
  useLayoutEffect(() => {
    if (!scopeKey || index.status !== "ready") return;
    cache.put<RoadmapWorkspace>("ui:workspace", { roadmapId, filters, view, scale, pagination });
  }, [cache, scopeKey, index.status, roadmapId, filters, view, scale, pagination]);

  // Keep the current scroller during refresh, and restore a matching one on return.
  const hasBundle = Boolean(bundle);
  const scrollKey = JSON.stringify([view, queryKey, page.pageIndex, page.pageSize]);
  useLayoutEffect(() => {
    if (!scrollRef.current) return;
    const element = scrollRef.current;
    const saved = cache.peek<{ key: string; top: number; left: number }>("ui:scroll");
    if (saved?.key === scrollKey) {
      element.scrollTop = saved.top;
      element.scrollLeft = saved.left;
    } else {
      scrollRef.current.scrollTop = 0; scrollRef.current.scrollLeft = 0;
    }
    const remember = () => cache.put("ui:scroll", { key: scrollKey, top: element.scrollTop, left: element.scrollLeft });
    element.addEventListener("scroll", remember, { passive: true });
    return () => element.removeEventListener("scroll", remember);
  }, [cache, scrollKey, hasBundle]);
  useEffect(() => {
    if (loadedBundleKey === queryKey) setPagination(current => reconcileRoadmapPagination(current, queryKey, totalTasks));
  }, [queryKey, totalTasks, loadedBundleKey]);
  function changePage(pageIndex: number, pageSize: number = page.pageSize) { setPagination({ queryKey, pageIndex, pageSize }); }
  const clearDeniedScope = useCallback((value: unknown) => {
    // Access loss invalidates every read in this scope, including another in-flight region.
    cache.clear();
    ++indexRequestRef.current; ++requestRef.current;
    indexControllerRef.current?.abort(); bundleControllerRef.current?.abort();
    setInterrupted(isRegionAuthenticationError(value) ? null : { scopeKey, id: currentRequestRef.current.editorId });
    setIndex({ scopeKey, items: [], status: "error" }); setSelection({ scopeKey, id: null });
    setBundleState(null); setLoadingQueryKey(null); setDrawerOpen(false); setSelected(null);
    setErrorState({ scopeKey, queryKey: null, message: errorText(value) });
  }, [scopeKey, cache]);
  const loadIndex = useCallback(async (recoverId?: number) => {
    if (!organizationId || !scopeKey || !mountedRef.current || currentRequestRef.current.scopeKey !== scopeKey) return;
    indexControllerRef.current?.abort();
    const controller = new AbortController(); indexControllerRef.current = controller;
    const id = ++indexRequestRef.current;
    const isCurrent = () => !controller.signal.aborted && mountedRef.current && id === indexRequestRef.current && currentRequestRef.current.scopeKey === scopeKey;
    const cached = cache.peek<RoadmapSummary[]>("index");
    if (!cached) {
      setIndex(current => ({ scopeKey, items: current.scopeKey === scopeKey ? current.items : [], status: "loading" }));
      setErrorState(null);
    }
    try {
      const items = cached ?? await cache.read("index", signal => listRoadmaps(organizationId, signal));
      if (!isCurrent()) return;
      setIndex({ scopeKey, items, status: "ready" });
      const lastId = cache.peek<RoadmapWorkspace>("ui:workspace")?.roadmapId;
      setSelection(current => {
        const preferredId = recoverId ?? (current.scopeKey === scopeKey ? current.id ?? initial?.plan ?? lastId : null);
        return { scopeKey, id: items.find(item => item.id === preferredId)?.id ?? items[0]?.id ?? null };
      });
      setInterrupted(null);
    } catch (value) {
      if (!isCurrent() || (value instanceof Error && value.name === "AbortError")) return;
      if (isRegionAccessDenied(value)) { clearDeniedScope(value); return; }
      if (apiErrorDiagnostic(value)?.status === 404) { clearDeniedScope(value); return; }
      setIndex(current => ({ scopeKey, items: current.scopeKey === scopeKey ? current.items : [], status: "error" }));
      setErrorState({ scopeKey, queryKey: null, message: errorText(value) });
    }
  }, [organizationId, scopeKey, clearDeniedScope, cache, initial?.plan]);
  const loadBundle = useCallback(async () => {
    if (!organizationId || !scopeKey || !roadmapId || !mountedRef.current || currentRequestRef.current.queryKey !== queryKey) return;
    bundleControllerRef.current?.abort();
    const controller = new AbortController(); bundleControllerRef.current = controller;
    const id = ++requestRef.current;
    const isCurrent = () => !controller.signal.aborted && mountedRef.current && id === requestRef.current && currentRequestRef.current.queryKey === queryKey;
    const key = bundleKey(roadmapId, queryKey);
    const cached = cache.peek<RoadmapBundle>(key);
    if (!cached) setLoadingQueryKey(queryKey);
    setErrorState(current => current?.queryKey === null ? current : null);
    try {
      const value = cached ?? await cache.read(key, async signal => {
        const result = await getRoadmap(organizationId, roadmapId, filters, signal);
        if (result.roadmap.id !== roadmapId || String(result.roadmap.organizationId) !== scopeKey ||
            !Array.isArray(result.phases) || !Array.isArray(result.tasks)) {
          throw new Error("Não foi possível confirmar a lista de fases deste Roadmap.");
        }
        return result;
      });
      if (!isCurrent()) return;
      setBundleState({ scopeKey, queryKey, value });
      return value.phases;
    } catch (value) {
      if (!isCurrent() || (value instanceof Error && value.name === "AbortError")) return;
      if (isRegionAccessDenied(value)) { clearDeniedScope(value); return; }
      if (apiErrorDiagnostic(value)?.status === 404) { clearDeniedScope(value); return; }
      setErrorState({ scopeKey, queryKey, message: errorText(value) });
    } finally {
      if (isCurrent()) setLoadingQueryKey(null);
    }
  }, [organizationId, scopeKey, roadmapId, filters, queryKey, clearDeniedScope, cache]);
  useLayoutEffect(() => {
    mountedRef.current = true;
    void loadIndex();
    return () => {
      mountedRef.current = false;
      indexControllerRef.current?.abort(); bundleControllerRef.current?.abort();
    };
  }, [scopeKey, loadIndex, revision]);
  useEffect(() => { const adapt = () => { if (window.innerWidth < 760) setView("list"); }; adapt(); window.addEventListener("resize", adapt); return () => window.removeEventListener("resize", adapt); }, []);
  useLayoutEffect(() => {
    if (roadmapId && cache.peek(bundleKey(roadmapId, queryKey))) {
      void loadBundle();
      return;
    }
    const timer = filters.search ? window.setTimeout(() => void loadBundle(), 250) : null;
    if (timer === null) void loadBundle();
    return () => { if (timer !== null) window.clearTimeout(timer); bundleControllerRef.current?.abort(); };
  }, [loadBundle, filters.search, cache, revision, roadmapId, queryKey]);
  async function quickCreateRoadmap() { if (!organizationId) return; const name = window.prompt("Nome do roadmap", `Roadmap ${organizationName || "da organização"}`); if (!name) return; const startDate = today(); const endDate = new Date(Date.now() + 120 * DAY).toISOString().slice(0, 10); try { const item = await createRoadmap(organizationId, { name, startDate, endDate, description: "Plano de prestação de serviços" }); cache.invalidate("index"); if (!mountedRef.current || currentRequestRef.current.scopeKey !== scopeKey) return; setIndex(current => ({ ...current, items: [item, ...current.items] })); setRoadmapId(item.id); } catch (value) { if (mountedRef.current && currentRequestRef.current.scopeKey === scopeKey) setErrorState({ scopeKey, queryKey: null, message: errorText(value) }); } }
  const phaseScope = JSON.stringify([organizationId, roadmapId]);
  const openPhases = () => setPhasePanel(phaseScope);
  const hasFilters = Object.values(filters).some(Boolean);
  const openTask = (task: RoadmapTask | null) => { setSelected(task); setDrawerOpen(true); };
  return <section className="roadmap-shell roadmap-workspace">
    <nav className="roadmap-breadcrumb" aria-label="Caminho da página">
      <Link to="/projects" onClick={event => { if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) onHome?.(); }}><StaticLoadingText pending={structurePending}>Início</StaticLoadingText></Link>
      <DocumentIcon name="chevron" /><span aria-current="page"><StaticLoadingText pending={structurePending}>Roadmap</StaticLoadingText></span>
    </nav>
    <header className="roadmap-header">
      <div className="roadmap-heading">
        <h1><StaticLoadingText pending={structurePending}>Roadmap</StaticLoadingText></h1>
        <span className="mm-sr-only">Organização ativa: {organizationName || organizationId || "Nenhuma"}</span>
      </div>
      {organizationId && canView ? <div className="roadmap-header-actions">
        {indexPending || roadmaps.length ? <MaonoSelect aria-label="Roadmap ativo" value={contentPending ? "" : roadmapId || ""} disabled={!roadmaps.length || contentPending} onChange={event => setRoadmapId(Number(event.target.value))}>
          {!roadmaps.length || contentPending ? <option value="">Carregando roadmaps…</option> : null}
          {!contentPending && roadmaps.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </MaonoSelect> : null}
        {bundle?.strategyBoard && <button type="button" className="mm-button"
          onClick={() => openBoard({ plan: bundle.roadmap.id, filters, view, scale })}>Estratégia</button>}
        {error && interrupted && <PausedStrategyPlans org={Number(organizationId)}
          open={plan => openBoard({ plan, filters, view, scale })} />}
        {editorId && <RoadmapStrategyEditor key={`${user?.id}/${scopeKey}/${editorId}`} bundle={bundle}
          onRecover={() => void (roadmapId ? loadBundle() : loadIndex(editorId))} />}
        {editorId && <RoadmapHorizonDecision key={`decision/${user?.id}/${scopeKey}/${editorId}`} bundle={bundle}
          onRecover={() => void (roadmapId ? loadBundle() : loadIndex(editorId))} />}
        {bundle && canManagePhases ? <button type="button" className="mm-button" onClick={openPhases}>Fases</button> : null}
        {canManage ? <button className="mm-button roadmap-primary-action" type="button" disabled={!bundle && (indexPending || Boolean(roadmapId) || index.status === "error")} onClick={() => bundle ? openTask(null) : void quickCreateRoadmap()}>
          <DocumentIcon name="plus" /><StaticLoadingText pending={structurePending}>{indexPending || roadmapId ? "Nova tarefa" : "Criar roadmap"}</StaticLoadingText>
        </button> : null}
      </div> : null}
    </header>
    {bundle && organizationId && canManagePhases ? <RoadmapPhases key={phaseScope} open={phasePanel === phaseScope} phases={bundle.phases} organizationId={organizationId} roadmapId={bundle.roadmap.id} onRefresh={() => {
      cache.clear(`map:${bundle.roadmap.id}:bundle:`);
      return loadBundle();
    }} onDetachedWrite={() => cache.invalidate(`map:${bundle.roadmap.id}:bundle:`)} onClose={() => setPhasePanel(null)} /> : null}
    {!organizationId ? <div className="roadmap-empty"><p>Selecione uma organização.</p></div> : !canView ? <div className="roadmap-empty"><p>Você não possui permissão para visualizar este roadmap.</p></div> : <>
      {error ? <div className="roadmap-error" role="alert"><span>{error}</span><button type="button" onClick={() => void (roadmapId && index.status !== "error" ? loadBundle() : loadIndex())}>Tentar novamente</button></div> : null}
      {presentationLoading || bundle || roadmapId || error ? <>
        <section className="roadmap-tools" aria-label="Filtros do roadmap">
          <header className="roadmap-filter-header">
            <strong><DocumentIcon name="filter" /><StaticLoadingText pending={structurePending}>Filtros</StaticLoadingText></strong>
            <button type="button" className="roadmap-clear" disabled={!hasFilters} onClick={() => setFilters(DEFAULT_ROADMAP_FILTERS)}><DocumentIcon name="restore" /><StaticLoadingText pending={structurePending}>Limpar filtros</StaticLoadingText></button>
          </header>
          <div className="roadmap-filters">
            <label><span><StaticLoadingText pending={structurePending}>Buscar tarefa</StaticLoadingText></span><span className="roadmap-search"><DocumentIcon name="search" /><input type="search" placeholder="Título da tarefa" value={filters.search} onChange={event => setFilters({ ...filters, search: event.target.value })} /></span></label>
            <label><span><StaticLoadingText pending={structurePending}>Status</StaticLoadingText></span><MaonoSelect value={filters.status} onChange={event => setFilters({ ...filters, status: event.target.value as RoadmapFilters["status"] })}>
              <option value="">Todos os status</option>{Object.entries(ROADMAP_STATUS_LABELS).map(([value, label]) => <option value={value} key={value}>{label}</option>)}
            </MaonoSelect></label>
            <label><span><StaticLoadingText pending={structurePending}>Fase</StaticLoadingText></span><MaonoSelect value={filters.phaseId} disabled={!presentedBundle} onChange={event => setFilters({ ...filters, phaseId: event.target.value })}>
              <option value="">Todas as fases</option>{presentedBundle?.phases.map(phase => <option key={phase.id} value={phase.id}>{phase.name}</option>)}
            </MaonoSelect></label>
            <label><span><StaticLoadingText pending={structurePending}>Responsável</StaticLoadingText></span><MaonoSelect value={filters.assigneeId} disabled={!presentedBundle} onChange={event => setFilters({ ...filters, assigneeId: event.target.value })}>
              <option value="">Todos os responsáveis</option>{presentedBundle?.assignees.map(item => <option key={item.id} value={item.id}>{item.name || item.email}</option>)}
            </MaonoSelect></label>
          </div>
        </section>
        <RoadmapMetrics bundle={presentedBundle} loading={presentationLoading} structurePending={structurePending} />
        <section className="roadmap-content" aria-label="Tarefas do roadmap">
          <header className="roadmap-content-header">
            <h2><StaticLoadingText pending={structurePending}>{view === "gantt" ? "Cronograma" : "Tarefas"}</StaticLoadingText></h2>
            <div className="roadmap-view-tools">
              <MaonoSelect aria-label="Escala do cronograma" value={scale} onChange={event => setScale(event.target.value as RoadmapScale)} disabled={view === "list"}>
                <option value="day">Dia</option><option value="week">Semana</option><option value="month">Mês</option>
              </MaonoSelect>
              <div className="roadmap-view-switch" role="group" aria-label="Visualização do roadmap">
                <button type="button" aria-pressed={view === "gantt"} className={view === "gantt" ? "active" : ""} onClick={() => setView("gantt")}><StaticLoadingText pending={structurePending}>Gantt</StaticLoadingText></button>
                <button type="button" aria-pressed={view === "list"} className={view === "list" ? "active" : ""} onClick={() => setView("list")}><DocumentIcon name="list" /><StaticLoadingText pending={structurePending}>Lista</StaticLoadingText></button>
              </div>
            </div>
          </header>
          <div ref={scrollRef} className="roadmap-scroll" aria-busy={presentationLoading} tabIndex={0} role="region" aria-label={view === "gantt" ? "Rolagem do cronograma" : "Rolagem das tarefas"}>
            {view === "gantt" ? <GanttView bundle={presentedBundle} tasks={contentPending ? [] : page.tasks} structurePending={structurePending} scale={scale} onOpen={openTask} skeletonCount={skeletonCount} /> : <ListView tasks={contentPending ? [] : page.tasks} structurePending={structurePending} onOpen={openTask} skeletonCount={skeletonCount} />}
            {bundle && !bundle.tasks.length && !presentationLoading ? <div className="roadmap-empty"><strong>Nenhuma tarefa no período</strong><p>Ajuste os filtros ou registre a primeira entrega.</p>{canManage ? <button className="mm-button" type="button" onClick={() => openTask(null)}>Nova tarefa</button> : null}</div> : null}
          </div>
          <footer className="roadmap-pagination" aria-label="Paginação das tarefas">
            <DocumentsPagination
              structurePending={structurePending}
              status={presentationLoading ? <LoadingStatus loading refreshing={Boolean(bundle) && !contentPending} label="Carregando roadmap." refreshingLabel="Atualizando tarefas." prolongedLabel="O roadmap continua carregando. Aguarde mais um pouco." announce={false} visuallyHidden={false} className="roadmap-loading-status" /> : paginationPending ? "Não foi possível atualizar tarefas." : `Exibindo ${page.tasks.length}/${page.total}.`}
              page={page.pageIndex + 1} pageSize={page.pageSize}
              canGoPrevious={page.canGoPrevious} canGoNext={page.canGoNext}
              disabled={paginationPending || contentPending} disablePageSize={paginationPending || contentPending}
              onPageSize={size => changePage(0, size)}
              onPrevious={() => changePage(page.pageIndex - 1)} onNext={() => changePage(page.pageIndex + 1)}
            />
          </footer>
        </section>
        {bundle && drawerOpen ? <TaskDrawer key={`${bundle.roadmap.id}/${selected?.id ?? "new"}`} cache={cache} onDenied={clearDeniedScope} task={selected} bundle={bundle} canManage={canManage} canComment={canComment} onOpenPhases={canManagePhases ? openPhases : undefined} organizationId={organizationId} onClose={() => setDrawerOpen(false)} onSaved={() => cache.invalidate(`map:${bundle.roadmap.id}:`)} /> : null}
      </> : !error ? <div className="roadmap-empty"><strong>Nenhum roadmap ativo</strong><p>Crie um plano para organizar fases, tarefas e marcos.</p>{canManage ? <button className="mm-button" type="button" onClick={() => void quickCreateRoadmap()}>Criar roadmap</button> : null}</div> : null}
    </>}
  </section>;
}
