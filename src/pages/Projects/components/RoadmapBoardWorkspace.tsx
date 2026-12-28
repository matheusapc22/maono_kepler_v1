import { apiErrorDiagnostic } from "../../../lib/error-contract";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { MaonoSelect } from "../../../components/selection/MaonoSelect";
import { readBoard, readStrategyPlans, type BoardResult } from "./roadmap-board-api";
import { boardHref, clearBoardLink, type BoardLink } from "./roadmap-board-navigation";
import type { RoadmapBundle, RoadmapTask } from "./roadmap-types";
import RoadmapStrategyBoard from "./RoadmapStrategyBoard";

function useVisibleRevalidation(renew: (background: boolean) => void, enabled = true) {
  useEffect(() => {
    if (!enabled) return;
    const visible = () => { if (!document.hidden) renew(false); };
    const restore = (event: PageTransitionEvent) => { if (event.persisted) visible(); };
    window.addEventListener("focus", visible);
    window.addEventListener("pageshow", restore);
    document.addEventListener("visibilitychange", visible);
    const timer = window.setInterval(() => { if (!document.hidden) renew(true); }, 30000);
    return () => {
      window.removeEventListener("focus", visible);
      window.removeEventListener("pageshow", restore);
      document.removeEventListener("visibilitychange", visible);
      window.clearInterval(timer);
    };
  }, [enabled, renew]);
}

export function PausedStrategyPlans({ org, open }: { org: number; open: (plan: number) => void }) {
  const [plans, setPlans] = useState<{ id: number; name: string }[]>([]);
  const [id, setId] = useState<number>();
  const [revision, setRevision] = useState(0);
  const renew = useCallback((background: boolean) => {
    if (!background) setPlans([]);
    setRevision(value => value + 1);
  }, []);
  useVisibleRevalidation(renew);
  useLayoutEffect(() => {
    const request = new AbortController();
    void readStrategyPlans(org, request.signal).then(items => {
      if (!request.signal.aborted) setPlans(items);
    }).catch(() => { if (!request.signal.aborted) setPlans([]); });
    return () => request.abort();
  }, [org, revision]);
  if (!plans.length) return null;
  const selected = plans.find(plan => plan.id === id) ?? plans[0];
  return <>
    <MaonoSelect aria-label="Roadmap para consulta" value={selected.id} onChange={event => setId(Number(event.target.value))}>
      {plans.map(plan => <option key={plan.id} value={plan.id}>{plan.name}</option>)}
    </MaonoSelect>
    <button type="button" className="mm-button" onClick={() => open(selected.id)}>Estratégia</button>
  </>;
}

type Props = {
  link: BoardLink; allowed: boolean; pausedOnly?: boolean; navigate: (link: BoardLink | null, replace?: boolean) => void;
  renderTask: (bundle: RoadmapBundle, task: RoadmapTask) => ReactNode;
};

export default function RoadmapBoardWorkspace({ link, allowed, pausedOnly = false, navigate, renderTask }: Props) {
  const [page, setPage] = useState<{ link: BoardLink; cursor: string }>();
  const [revision, setRevision] = useState(0);
  const [poll, setPoll] = useState(0);
  const [result, setResult] = useState<(BoardResult & { checkId: number; link: BoardLink; revision: number; cursor?: string }) | null>(null);
  const [failed, setFailed] = useState(false);
  const cursor = page?.link === link ? page.cursor : undefined;
  const sequence = useRef(0);
  const refresh = useCallback(() => { setPage(undefined); setRevision(value => value + 1); }, []);
  const [offline, setOffline] = useState(false);

  // Polling keeps keyboard focus. Hide the board on a foreground recheck.
  const renew = useCallback((background: boolean) => {
    if (!background) refresh();
    else if (!offline) {
      setPage(undefined);
      setPoll(value => value + 1);
    }
  }, [offline, refresh]);
  useVisibleRevalidation(renew, allowed && !failed);

  useLayoutEffect(() => {
    const request = new AbortController();
    const id = ++sequence.current;
    const current = () => id === sequence.current && !request.signal.aborted;
    setFailed(false);
    if (!allowed) { clearBoardLink(); setResult(null); return; }
    const run = async () => {
      try {
        const { data, bundle } = await readBoard(link, request.signal, pausedOnly, cursor);
        if (!current()) return;
        setOffline(false);
        setResult(previous => {
          if (cursor && previous?.link === link && previous.data.nextCursor === cursor) {
            return { data: { ...data, items: [...previous.data.items, ...data.items] }, bundle, link, revision, cursor, checkId: id };
          }
          return { data, bundle, link, revision, cursor, checkId: id };
        });
      } catch (error) {
        if (!current()) return;
        const diagnostic = apiErrorDiagnostic(error);
        if (diagnostic && (!diagnostic.status || diagnostic.status >= 500)) {
          // Hide all projections, but keep an unconfirmed E1 draft until access can be checked.
          setOffline(true);
          return;
        }
        setResult(null);
        setFailed(true);
        clearBoardLink();
      }
    };
    const timer = window.setTimeout(run, link.query.search && !cursor ? 150 : 0);
    return () => { request.abort(); window.clearTimeout(timer); };
  }, [allowed, link, revision, cursor, pausedOnly, poll]);

  const back = () => navigate({ ...link, task: undefined });
  const exit = <button type="button" className="mm-button" onClick={() => navigate(null)}>Voltar ao Roadmap</button>;
  if (!allowed || failed) return <section className="roadmap-shell roadmap-workspace">
    <div className="roadmap-empty" role="alert">
      <p>Estratégia indisponível. Confira o link e seu acesso à organização.</p>
      {link.task && allowed && <button type="button" className="mm-button" onClick={back}>Voltar à estratégia</button>}
      {exit}
    </div>
  </section>;
  const revalidating = offline || result?.revision !== revision;
  const busy = revalidating || result?.link !== link || result?.cursor !== cursor;
  const task = result?.bundle?.tasks.find(t => t.id === link.task);
  const changedFilter = result && result.link !== link && (
    result.link.query.search !== link.query.search || result.link.query.objectiveId !== link.query.objectiveId ||
    result.link.query.horizon !== link.query.horizon);
  return <section className="roadmap-shell roadmap-workspace">
    {offline && <div className="roadmap-error" role="alert">Não foi possível verificar o acesso.
      <button type="button" onClick={refresh}>Tentar novamente</button>{exit}
    </div>}
    {busy && !offline && <span role="status" className="mm-sr-only">Consultando estratégia…</span>}
    {!result && !offline && <p>Consultando estratégia…</p>}
    {result && <div className="strategy-workspace" hidden={revalidating}>
      <header className="roadmap-header">
        <div className="roadmap-heading">
          <h1>Roadmap · {result.data.roadmapName}</h1>
          <span>Organização · {result.data.organizationName}</span>
        </div>
        <div className="roadmap-header-actions">
          {link.task && <button type="button" className="mm-button" onClick={back}>Voltar à estratégia</button>}
          {exit}
        </div>
      </header>
      {link.task ? (task && result.bundle && !busy && renderTask(result.bundle, task)) :
        <RoadmapStrategyBoard boardCheck={revalidating ? null : result.checkId} data={changedFilter ? { ...result.data, items: [], total: 0, detail: null,
            counts: { now: 0, next: 0, later: 0, unset: 0 }, nextCursor: null } : result.data}
          bundle={result.bundle} busy={busy} query={link.query}
          onQuery={patch => navigate({ ...link, query: { ...link.query, ...patch } }, true)}
          onRefresh={refresh}
          onMore={() => { if (result.data.nextCursor) setPage({ link, cursor: result.data.nextCursor }); }}
          taskHref={id => boardHref({ ...link, task: id, query: { search: "", horizon: "", initiativeId: link.query.initiativeId } })}
          onTask={id => navigate({ ...link, task: id })} />}
    </div>}
  </section>;
}
