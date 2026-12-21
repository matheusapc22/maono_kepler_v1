import { AddDataDockContext } from "./AddDataDockContext";
import { useContext, useEffect, useState } from "react";
import { matchesQuery, readCatalog, type CatalogEntry, type CatalogResult, type CatalogScope } from "./maono-catalog";
import "./maono-catalog.css";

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

function Entry({ entry }: { entry: CatalogEntry }) {
  return (
    <article className="maono-catalog__entry" aria-label={entry.label}>
      <div className="maono-catalog__byline">
        <svg aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round">
          <path d="m3 5 6-2 6 2 6-2v16l-6 2-6-2-6 2ZM9 3v16m6-14v16M3 10l6 2 6-3 6 3" />
        </svg>
        {entry.source} · Censo {entry.year}
      </div>
      <h4>Setores censitários</h4>
      <p>Aracaju e São Cristóvão (SE)</p>
      <div className="maono-catalog__count"><strong>{entry.count.toLocaleString("pt-BR")}</strong> setores</div>
      <details>
        <summary>Detalhes da base</summary>
        <dl>
          <dt>Indicadores</dt><dd>População, domicílios, área em km² e densidade em pessoas por km².</dd>
          <dt>Identificação</dt><dd>Código de setor, código e nome do município e situação territorial.</dd>
          <dt>Revisão</dt><dd><code>{entry.revision}</code></dd>
        </dl>
      </details>
    </article>
  );
}

function AuthorizedCatalog({ slug, query }: { slug: string; query: string }) {
  const [view, setView] = useState<CatalogResult | { status: "loading" | "paused" }>({ status: "loading" });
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
        if (!disposed && controller === next) setView({ status: "failed" });
      }, 12000);
      void readCatalog(slug, next.signal).then(
        (value) => {
          if (!disposed && !next.signal.aborted) setView(value);
        },
        () => {
          if (!disposed && !next.signal.aborted) setView({ status: "failed" });
        },
      ).finally(() => { if (controller === next) window.clearTimeout(expiry); });
    }
    refresh();
    document.addEventListener("visibilitychange", refresh);
    return () => {
      disposed = true;
      document.removeEventListener("visibilitychange", refresh);
      cancel();
    };
  }, [slug, attempt]);
  if (view.status === "entry") {
    if (!matchesQuery(view.entry, query)) return <p role="status" className="maono-map-data-sidebar__empty">Nenhuma base corresponde à busca.</p>;
    return <Entry entry={view.entry} />;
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
      <p>Bases e dados oficiais disponibilizados pela Maõno.</p>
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
