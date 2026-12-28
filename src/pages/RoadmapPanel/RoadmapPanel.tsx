import { useAdminParams } from "../Admin/useAdminParams";
import { useLayoutEffect, useState } from "react";
import { useSearchParams } from "react-router";
import { MaonoSelect } from "../../components/selection/MaonoSelect";
import { endpoint, read, usePanelAccess } from "./access";
import "./panel.css";

type Org = { org: number; organization: string; active: number; managerId: number | null; manager: string };
type Plan = { plan: number; name: string; org: number };
type Row = Org &
  Plan & {
    initiatives: number;
    nowCount: number;
    nextCount: number;
    laterCount: number;
    overdue: number;
    start_date: string;
    end_date: string;
  };
type Item = { id: number; title: string; horizon: string; review: string | null };
type Panel = {
  revision: string;
  currentOrg: number | null;
  total: number;
  consultedAt: string;
  organizations: Org[];
  options: Plan[];
  rows: Row[];
  detail:
    | null
    | (Org &
        Plan & {
          initiatives: (Item & { objective: string })[];
          events: (Item & { previous: string; created: string; reason: string })[];
          more: boolean;
        });
};
const date = (value: string | null) =>
  value ? value.slice(0, 10).split("-").reverse().join("/") : "Sem data";
const horizon = (key: string) => ({ now: "Agora", next: "Próximo", later: "Depois" })[key] ?? "Sem horizonte";
const fields = ["search", "org", "plan", "managerId", "from", "to", "page", "detail", "history"];

export function GlobalPanel({ actor }: { actor: string }) {
  const revision = usePanelAccess(true, actor, "", true);
  return <PanelQuery revision={revision} global navigation={useAdminParams()} />;
}

export function RoadmapPanel({ revision }: { revision?: string }) {
  return <PanelQuery revision={revision} global={false} navigation={useSearchParams()} />;
}

function PanelQuery({ revision, global, navigation }: { revision?: string; global: boolean; navigation: ReturnType<typeof useSearchParams> }) {
  const [params, setParams] = navigation;
  const filters = new URLSearchParams();
  for (const [name, value] of params) if (fields.includes(name)) filters.append(name, value);
  const query = filters.toString();
  const base: Record<string, string> = global ? { section: "roadmapPanel" } : { panel: "1" };
  const update = (changes: Record<string, string>, reset = false) => {
    const next = new URLSearchParams(reset ? undefined : filters);
    Object.entries({ ...base, ...changes }).forEach(([key, value]) =>
      value ? next.set(key, value) : next.delete(key),
    );
    setParams(next);
  };
  if (!revision)
    return <p role="status">{revision === undefined ? "Verificando acesso…" : "Painel indisponível."}</p>;
  return <Results key={revision + ":" + query} {...{ revision, global, query, update }} />;
}

function Results({
  revision,
  global,
  query,
  update,
}: {
  revision: string;
  global: boolean;
  query: string;
  update: (changes: Record<string, string>, reset?: boolean) => void;
}) {
  const [data, set] = useState<Panel>();
  const [error, fail] = useState(false);
  const [retry, refresh] = useState(0);
  const q = new URLSearchParams(query);
  useLayoutEffect(() => {
    const controller = new AbortController();
    const signal = controller.signal;
    const url = endpoint(global);
    read<Panel>(url + "?" + query, signal)
      .then(async (result) => {
        // A response captured before revocation must not be displayed on arrival.
        const fresh = await read<{ revision: string }>(url + "?scope=1", signal);
        if (signal.aborted) return;
        if (fresh.revision !== revision || result.revision !== revision) fail(true);
        else set(result);
      })
      .catch(() => {
        if (!signal.aborted) fail(true);
      });
    return () => controller.abort();
  }, [global, query, revision, retry]);
  const clear = () => update({}, true);
  if (error)
    return (
      <div className="rm-panel" role="alert">
        Consulta indisponível ou acesso alterado.
        <button onClick={clear}>Voltar à lista</button>
        <button
          onClick={() => {
            fail(false);
            refresh(retry + 1);
          }}
        >
          Tentar novamente
        </button>
      </div>
    );
  if (!data) return <p role="status">Consultando Roadmaps…</p>;
  const detail = data.detail;
  const page = Number(q.get("page") || 1);
  const managers = new Map(
    data.organizations.flatMap((o) => (o.managerId ? [[o.managerId, o.manager] as const] : [])),
  );
  return (
    <section className="rm-panel" aria-label="Consulta consolidada">
      <header>
        <h2>{detail?.name ?? "Roadmaps consolidados"}</h2>
        <small>Somente leitura · Consulta em {new Date(data.consultedAt).toLocaleString("pt-BR")}</small>
      </header>
      {detail ? (
        <>
          <button onClick={() => update({ detail: "", history: "" })}>Voltar aos resultados</button>
          <p>
            {detail.organization} · {detail.active ? "Ativa" : "Pausada"} · Gestão por {detail.manager}
          </p>
          <h3>Iniciativas</h3>
          {detail.initiatives.length === 0 && <p>Nenhuma iniciativa ativa.</p>}
          {detail.initiatives.map((item) => (
            <article key={item.id}>
              <small>{item.objective}</small>
              <strong>{item.title}</strong>
              <span>
                {horizon(item.horizon)} · Revisão em {date(item.review)}
              </span>
              {!detail.active || detail.org === data.currentOrg ? (
                <a href={`/projects?rm_org=${detail.org}&rm_plan=${detail.plan}&rm_initiative=${item.id}`}>
                  Abrir no Roadmap de origem
                </a>
              ) : (
                <small>Para abrir a origem, selecione a organização em Projetos.</small>
              )}
            </article>
          ))}
          <h3>Histórico de decisões</h3>
          {!detail.events.length && <p>Nenhuma decisão registrada nesta página.</p>}
          {detail.events.map((e) => (
            <article key={e.id}>
              <strong>{e.title}</strong>
              <span>
                {date(e.created)} · {horizon(e.previous)} → {horizon(e.horizon)}
              </span>
              <p>{e.reason}</p>
              <small>Próxima revisão · {date(e.review)}</small>
            </article>
          ))}
          {detail.more && (
            <button onClick={() => update({ history: String(detail.events.at(-1)?.id) })}>
              Decisões anteriores
            </button>
          )}
          {q.has("history") && <button onClick={() => update({ history: "" })}>Decisões recentes</button>}
        </>
      ) : (
        <>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              const values: Record<string, string> = {};
              new FormData(event.currentTarget).forEach((v, k) => {
                if (v) values[k] = String(v);
              });
              update(values, true);
            }}
          >
            <label>
              Buscar
              <input type="search" name="search" maxLength={120} defaultValue={q.get("search") ?? ""} />
            </label>
            <label>
              Organização
              <MaonoSelect name="org" defaultValue={q.get("org") ?? ""}>
                <option value="">Todas</option>
                {data.organizations.map((o) => (
                  <option key={o.org} value={o.org}>
                    {o.organization}
                    {o.active ? "" : " · Pausada"}
                  </option>
                ))}
              </MaonoSelect>
            </label>
            <label>
              Roadmap
              <MaonoSelect name="plan" defaultValue={q.get("plan") ?? ""}>
                <option value="">Todos</option>
                {data.options.map((p) => (
                  <option key={p.plan} value={p.plan}>
                    {p.name}
                  </option>
                ))}
              </MaonoSelect>
            </label>
            <label>
              Gestor
              <MaonoSelect name="managerId" defaultValue={q.get("managerId") ?? ""}>
                <option value="">Todos</option>
                <option value="fallback">Super Admin · sem gestor</option>
                {[...managers].map(([id, name]) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </MaonoSelect>
            </label>
            <label>
              Vigência de
              <input type="date" name="from" defaultValue={q.get("from") ?? ""} />
            </label>
            <label>
              Até
              <input type="date" name="to" defaultValue={q.get("to") ?? ""} />
            </label>
            <button type="submit">Filtrar</button>
            <button type="button" onClick={clear}>
              Limpar
            </button>
          </form>
          <h3>
            {data.total} Roadmap{data.total === 1 ? "" : "s"}
          </h3>
          <div className="rm-panel-grid">
            {data.rows.map((r) => (
              <article key={r.plan}>
                <small>
                  {r.organization} · {r.active ? "Ativa" : "Pausada"}
                </small>
                <strong>{r.name}</strong>
                <span>
                  {date(r.start_date)} – {date(r.end_date)}
                </span>
                <span>Gestão por {r.manager}</span>
                <span>
                  Agora {r.nowCount} · Próximo {r.nextCount} · Depois {r.laterCount}
                </span>
                <span>
                  {r.initiatives} iniciativas · {r.overdue} revisões vencidas
                </span>
                <button onClick={() => update({ detail: String(r.plan) })}>Consultar {r.name}</button>
              </article>
            ))}
          </div>
          {page > 1 && <button onClick={() => update({ page: String(page - 1) })}>Anterior</button>}
          {page * 20 < data.total && (
            <button onClick={() => update({ page: String(page + 1) })}>Próxima</button>
          )}
        </>
      )}
    </section>
  );
}
