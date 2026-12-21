import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { SectorPage } from "../maono-map-shell/sector-readings.ts";
import { protectSectorSelection } from "./sector-copy.ts";
import LayerPanelIcon from "./LayerPanelIcon.tsx";
import "./sector-table.css";

type Readings = { page: (offset: number, signal: AbortSignal) => Promise<SectorPage> };
type Request = { readings: Readings; offset: number };
type Result = { request: Request; page: SectorPage | null };
const pageSize = 200;
const integer = new Intl.NumberFormat("pt-BR");
const area = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 6 });
const density = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 2 });

function SectorRows({ page }: { page: SectorPage }) {
  const rows = useRef<HTMLTableElement>(null);
  const [blocked, setBlocked] = useState(false);
  useLayoutEffect(() => {
    const table = rows.current;
    if (!table) return;
    let timer: number | undefined;
    const release = protectSectorSelection(table, () => {
      setBlocked(true);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setBlocked(false), 4500);
    });
    return () => { release(); window.clearTimeout(timer); };
  }, []);
  return (
    <>
    {blocked && <div className="maono-sector-table__copy" data-maono-copy-blocked="" role="status">
      Os setores estão disponíveis para consulta. A cópia dessas linhas está desativada.
    </div>}
    <div className="maono-sector-table__scroll" role="region" aria-label="Linhas e colunas dos setores" tabIndex={0}>
      <table ref={rows} aria-label="Setores censitários do IBGE">
        <thead><tr>
          <th scope="col">Código do setor</th>
          <th scope="col">Município</th>
          <th scope="col">Cód. municipal</th>
          <th scope="col">Situação</th>
          <th scope="col">População</th>
          <th scope="col">Domicílios</th>
          <th scope="col">Área (km²)</th>
          <th scope="col">Densidade (pessoas/km²)</th>
        </tr></thead>
        <tbody>
          {page.rows.map(row => (
            <tr key={row.cd_setor}>
              <th scope="row">{row.cd_setor}</th>
              <td>{row.nm_mun}</td>
              <td>{row.cd_mun}</td>
              <td>{row.situacao}</td>
              <td>{integer.format(row.populacao)}</td>
              <td>{integer.format(row.domicilios)}</td>
              <td>{area.format(row.area_km2)}</td>
              <td>{density.format(row.densidade)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
    </>
  );
}

function Pages({ readings }: { readings: Readings }) {
  const [request, load] = useState<Request>({ readings, offset: 0 });
  const [result, setResult] = useState<Result | null>(null);
  // A new selection always starts at zero, even if React batches both updates.
  // Comparing request identities also covers a retry for the same offset.
  if (request.readings !== readings) load({ readings, offset: 0 });
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const finish = (page: SectorPage | null) => {
      if (!signal.aborted) setResult({ request, page });
    };
    void request.readings.page(request.offset, signal).then(finish, () => finish(null));
    return () => controller.abort();
  }, [request]);

  if (result?.request !== request || request.readings !== readings) {
    return <p role="status">Carregando setores…</p>;
  }
  const { page } = result;
  if (!page) return (
    <div className="maono-sector-table__error">
      <p role="alert">Não foi possível carregar esta página.</p>
      <button type="button" onClick={() => load({ ...request })}>Tentar novamente</button>
    </div>
  );
  if (!page.total) return <p role="status">Nenhum setor atende aos filtros.</p>;

  const first = page.offset + 1;
  const last = page.offset + page.rows.length;
  return (
    <>
      <SectorRows page={page} />
      <footer>
        <span role="status">
          {integer.format(first)}–{integer.format(last)} de {integer.format(page.total)} {page.total === 1 ? "setor" : "setores"}
        </span>
        <nav aria-label="Paginação dos setores">
          <button type="button" aria-label="Página anterior" disabled={!page.offset}
            onClick={() => load({ readings, offset: page.offset - pageSize })}>
            <LayerPanelIcon name="arrow-left" />
          </button>
          <span>Página {page.offset / pageSize + 1} de {Math.ceil(page.total / pageSize)}</span>
          <button type="button" aria-label="Próxima página" disabled={last >= page.total}
            onClick={() => load({ readings, offset: page.offset + pageSize })}>
            <LayerPanelIcon name="arrow-left" className="maono-sector-table__next" />
          </button>
        </nav>
      </footer>
    </>
  );
}

export default function SectorTable({ readings, interrupted }: {
  readings: Readings | null; interrupted: boolean;
}) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);
  const [open, setOpen] = useState(false);
  const [host, setHost] = useState<HTMLElement | null>(null);

  // The sidebar clips its children. On wide screens use the adjacent overlay,
  // leaving both the filter controls and the map's viewport intact.
  useLayoutEffect(() => {
    const wide = window.matchMedia("(min-width: 1021px)");
    const place = () => setHost(wide.matches
      ? trigger.current?.closest<HTMLElement>(".maono-map-panel-host") ?? null : null);
    place();
    wide.addEventListener("change", place);
    return () => wide.removeEventListener("change", place);
  }, []);
  useLayoutEffect(() => {
    if (open) panel.current?.focus({ preventScroll: true });
  }, [open, host]);

  function close() {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  }

  const table = open ? (
    <section ref={panel} id={id} className="maono-sector-table" tabIndex={-1}
      aria-labelledby={id + "-title"} data-maono-no-preview="true"
      onKeyDown={event => {
        if (event.key === "Escape") {
          event.stopPropagation();
          close();
        }
      }}>
      <header>
        <h3 id={id + "-title"}>Setores censitários</h3>
        <span>IBGE · 2022</span>
        <button type="button" aria-label="Fechar tabela de setores" onClick={close}>
          <LayerPanelIcon name="x" />
        </button>
      </header>
      {readings ? <Pages readings={readings} /> :
        <p role="status">{interrupted ? "Tabela indisponível. Tente novamente no painel de filtros." : "Atualizando a seleção…"}</p>}
    </section>
  ) : null;
  return (
    <>
      <button type="button" className="maono-sector-table-toggle" ref={trigger}
        aria-controls={open ? id : undefined} aria-expanded={open} disabled={!readings && !open}
        onClick={() => setOpen(!open)}>
        <svg aria-hidden="true" width="17" height="17" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5">
          <rect x="2" y="3" width="16" height="14" rx="2" />
          <path d="M2 8h16M2 12.5h16M8 8v9" />
        </svg>
        {open ? "Ocultar tabela de setores" : "Ver tabela de setores"}
        <LayerPanelIcon name={open ? "chevron-up" : "chevron-down"} />
      </button>
      {host ? createPortal(table, host) : table}
    </>
  );
}
