import { AddDataDockContext } from "./AddDataDockContext";
import { useContext, useEffect, useState } from "react";
import { activeCoverage, matchesQuery, otherLocalProject, readCatalog, type CatalogEntry, type CatalogResult, type CatalogScope } from "./maono-catalog";
import { NATIONAL } from "./national.ts";
import type { TerritorySelection } from "./useTerritorySelection";
import { LAB_SAVE_ENABLED } from "./project-save-client";
import "./maono-catalog.css";
import "./local-coverage.css";

const messages = {
  loading: "Consultando as bases deste projeto…",
  paused: "Consulta pausada.",
  empty: "Nenhuma base disponível para este projeto.",
  denied: "Catálogo indisponível para este acesso.",
  expired: "Sua sessão terminou. Entre novamente para consultar as bases.",
  failed: "Não foi possível carregar o catálogo.",
  incompatible: "A versão do catálogo é incompatível com este mapa.",
  busy: "Muitas consultas. Aguarde um momento antes de tentar novamente.",
};

const progress = {
  drawing: "Desenhando os setores no mapa…",
  checking: "Conferindo o acesso e a base…",
  creating: "Preparando os setores…",
  reading: "Conferindo os totais e a fonte do mapa…",
  renewing: "Renovando a seleção…",
};
const issues = {
  ...messages,
  failed: "Não foi possível carregar os setores. Tente novamente.",
  invalid: "Os dados recebidos não correspondem à base. Confira a fonte antes de tentar novamente.",
  stale: "A seleção expirou. Prepare uma nova seleção.",
  incompatible: "A revisão da base mudou. Reabra o catálogo para conferir a versão.",
};

function SelectionAction({ entry, selection }: { entry: CatalogEntry; selection: TerritorySelection }) {
  const { view, add, remove, cancel } = selection;
  if (!selection.enabled) return null;
  if (view.status === "ready") {
    const { summary } = view.value;
    return (
      <div className="maono-selection">
        <div role="status">
          <h5>{summary.count === 0 ? "Nenhum setor atende aos filtros" : "Camada adicionada"}</h5>
          <dl>
            <dt>Setores</dt><dd>{summary.count.toLocaleString("pt-BR")}</dd>
            <dt>População</dt><dd>{summary.populacao?.toLocaleString("pt-BR") ?? "—"}</dd>
            <dt>Domicílios</dt><dd>{summary.domicilios?.toLocaleString("pt-BR") ?? "—"}</dd>
          </dl>
          <p>{LAB_SAVE_ENABLED ? "Salve os filtros e a aparência da camada no projeto."
            : "Esta camada é temporária. Remova-a antes de salvar o projeto."}</p>
        </div>
        <button type="button" className="maono-selection__secondary" onClick={remove}>Remover camada</button>
      </div>
    );
  }
  if (view.status === "updating" || view.status === "interrupted") return (
    <div className="maono-selection">
      {view.status === "updating" ? <p role="status">Atualizando setores…</p> : <>
        <p role="alert">A leitura dos setores foi interrompida.</p>
        <button type="button" onClick={selection.retry}>Tentar novamente</button>
      </>}
      <button type="button" className="maono-selection__secondary" onClick={remove}>Remover camada</button>
    </div>
  );
  if (view.status === "pending") return (
    <div className="maono-selection">
      <p role="status">{progress[view.progressStep]}</p>
      {!selection.reopening && <button type="button" className="maono-selection__secondary" onClick={cancel}>Cancelar</button>}
    </div>
  );
  if (selection.reopening) return (
    <div className="maono-selection">
      <p role="alert">{view.status === "error" ? issues[view.issue] : "A camada salva está indisponível."}</p>
      <p>A referência do projeto foi preservada.</p>
      {selection.canReopen && <button type="button" onClick={selection.retry}>Tentar novamente</button>}
    </div>
  );
  return (
    <div className="maono-selection maono-catalog__save">
      {view.status === "error" && <p role="alert">{issues[view.issue]}</p>}
      {selection.project.status === "unavailable" && (
        <p role="status">A camada temporária está indisponível. Adicione a base de novo ou remova a camada para salvar.</p>
      )}
      <button type="button" onClick={() => void add(entry)}>
        {view.status === "error" ? "Tentar novamente" : "Adicionar ao mapa"}
      </button>
      {selection.project.status === "unavailable" && (
        <button type="button" className="maono-selection__secondary" onClick={remove}>Remover camada</button>
      )}
    </div>
  );
}

function Entry({ entry, selection }: { entry: CatalogEntry; selection?: TerritorySelection }) {
  return (
    <article className="maono-catalog__entry" aria-label={entry.label}>
      <div className="maono-catalog__byline">
        <svg aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round">
          <path d="m3 5 6-2 6 2 6-2v16l-6 2-6-2-6 2ZM9 3v16m6-14v16M3 10l6 2 6-3 6 3" />
        </svg>
        {entry.source} · Censo {entry.year}
      </div>
      <h4>Setores censitários</h4>
      <p>{activeCoverage.coverage}{NATIONAL && " · Em validação"}</p>
      {selection?.view.status !== "ready" && (
        <div className="maono-catalog__count"><strong>{entry.count.toLocaleString("pt-BR")}</strong> setores</div>
      )}
      <details>
        <summary>Detalhes da base</summary>
        <dl>
          <dt>Indicadores</dt><dd>População, domicílios, área em km² e densidade em pessoas por km².</dd>
          <dt>Identificação</dt><dd>Código de setor, código e nome do município e situação territorial.</dd>
          <dt>Revisão</dt><dd><code>{entry.revision}</code></dd>
        </dl>
      </details>
      {selection && <SelectionAction entry={entry} selection={selection} />}
    </article>
  );
}

function AuthorizedCatalog({ slug, query }: { slug: string; query: string }) {
  const [view, setView] = useState<CatalogResult | { status: "loading" | "paused" }>({ status: "loading" });
  const selection = useContext(AddDataDockContext)?.selection;
  const reset = selection?.reset;
  const cancelAdd = selection?.cancel;
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let disposed = false;
    let controller: AbortController | undefined;
    let expiry: number | undefined;
    function cancel() {
      controller?.abort();
      window.clearTimeout(expiry);
    }
    function refresh() {
      cancel();
      if (document.visibilityState === "hidden") {
        setView({ status: "paused" });
        return;
      }
      setView({ status: "loading" });
      const next = new AbortController();
      controller = next;
      expiry = window.setTimeout(() => {
        next.abort();
        if (!disposed && controller === next) { reset?.(); setView({ status: "failed" }); }
      }, 12000);
      void readCatalog(slug, next.signal).then(
        (value) => {
          if (!disposed && !next.signal.aborted) {
            if (value.status !== "entry") reset?.();
            setView(value);
          }
        },
        () => {
          if (!disposed && !next.signal.aborted) { reset?.(); setView({ status: "failed" }); }
        },
      ).finally(() => { if (controller === next) window.clearTimeout(expiry); });
    }
    refresh();
    document.addEventListener("visibilitychange", refresh);
    return () => {
      disposed = true;
      cancelAdd?.();
      document.removeEventListener("visibilitychange", refresh);
      cancel();
    };
  }, [slug, attempt, reset, cancelAdd]);
  if (view.status === "entry") {
    const action = selection?.view;
    if (action?.status === "error" && ["denied", "empty", "expired", "incompatible"].includes(action.issue)) {
      return <p className="maono-map-data-sidebar__empty" role="status">{issues[action.issue]}</p>;
    }
    const other = otherLocalProject(slug);
    const matches = (project: typeof activeCoverage) => matchesQuery({
      ...view.entry, label: [project.label, project.status, project.coverage].join(" "),
    }, query);
    const currentMatch = action?.status === "pending" || matches(activeCoverage);
    const otherMatch = other && matches(other);
    if (!currentMatch && !otherMatch) return <p role="status" className="maono-map-data-sidebar__empty">Nenhuma base corresponde à busca.</p>;
    return <>
      {other && otherMatch && (
        <a className="maono-local-coverage" href={other.url} target="_blank" rel="noopener noreferrer"
          aria-label={other.label + " · Abrir projeto em nova aba"}>
          <span className="maono-local-coverage__label">IBGE · Censo 2022 · {other.status}</span>
          <strong>{other.coverage}</strong>
          <span>{other.count.toLocaleString("pt-BR")} setores censitários</span>
          <span className="maono-local-coverage__action">
            Abrir projeto em nova aba
            <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none"
              stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <path d="M14 4h6v6M20 4 10 14M10 5H5a1 1 0 0 0-1 1v13a1 1 0 0 0 1 1h13a1 1 0 0 0 1-1v-5" />
            </svg>
          </span>
        </a>
      )}
      {currentMatch && <Entry entry={view.entry} selection={selection} />}
    </>;
  }
  return (
    <div className="maono-catalog__feedback" aria-busy={view.status === "loading"}>
      <p role="status">{messages[view.status]}</p>
      {(view.status === "failed" || view.status === "busy") && (
        <button type="button" onClick={() => setAttempt((v) => v + 1)}>Tentar novamente</button>
      )}
    </div>
  );
}

export default function MaonoCatalog({ scope, query }: { scope: CatalogScope; query: string }) {
  const dock = useContext(AddDataDockContext);
  return (
    <section className="maono-map-data-sidebar__catalog">
      <h3>Dados Maõno</h3>
      <p>Bases disponíveis para este projeto.</p>
      {scope.status === "ready" ? (
        <AuthorizedCatalog key={scope.generation} slug={scope.slug} query={query} />
      ) : (
        <div className="maono-catalog__feedback">
          {scope.status !== "draft" ? (
            <p role="status">{scope.status === "blocked" ? "Catálogo indisponível neste contexto." : "Nenhuma fonte disponível no momento."}</p>
          ) : query.trim() && <p role="status">A busca fica indisponível até o projeto ser salvo.</p>}
          {scope.status === "draft" && <>
            <p>Salve o projeto para consultar as bases disponíveis.</p>
            <div ref={dock?.setSaveTarget} className="maono-catalog__save" />
          </>}
        </div>
      )}
    </section>
  );
}
