import { useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { sectorPageSize as pageSize, type SectorPage } from "../maono-map-shell/sector-readings.ts";
import { SectorFocusContext } from "../maono-map-shell/sector-focus";
import { findSectorPage, type SectorReader as Readings } from "./sector-page.ts";
import { NATIONAL } from "../maono-map-shell/national.ts";
import { protectSectorSelection } from "./sector-copy.ts";
import LayerPanelIcon from "./LayerPanelIcon.tsx";
import "./sector-table.css";

type Request = { readings: Readings; offset: number; target?: string; shown?: SectorPage };
type Result = { request: Request; page: SectorPage | null };
const integer = new Intl.NumberFormat("pt-BR");
const area = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 6 });
const density = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 2 });

function SectorRows({ page }: { page: SectorPage }) {
  const link = useContext(SectorFocusContext);
  const focus = link?.focus;
  const center = link?.center ?? undefined;
  const rows = useRef<HTMLTableElement>(null);
  const [blocked, setBlocked] = useState(false);
  useLayoutEffect(() => {
    const table = rows.current;
    const row = table?.querySelector("tr[aria-selected=true]");
    const scroll = table?.parentElement;
    if (!scroll || !row) return;
    const rect = row.getBoundingClientRect();
    const region = scroll.getBoundingClientRect();
    const top = region.top + (table?.tHead?.offsetHeight ?? 0);
    if (rect.top < top || rect.bottom > region.bottom) {
      scroll.scrollTop += (rect.top + rect.bottom - top - region.bottom) / 2;
    }
  }, [focus, page]);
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
          {NATIONAL && <th scope="col">UF</th>}
          <th scope="col">Cód. municipal</th>
          <th scope="col">Situação</th>
          <th scope="col">População</th>
          <th scope="col">Domicílios</th>
          <th scope="col">Área (km²)</th>
          <th scope="col">Densidade (pessoas/km²)</th>
        </tr></thead>
        <tbody>
          {page.rows.map(row => {
            const selected = focus?.code === row.cd_setor;
            const onClick = selected ? link?.clear : center && (() => center(row.cd_setor));
            return (
              <tr key={row.cd_setor} aria-selected={selected}
                className={onClick ? "is-locatable" : undefined} onClick={onClick}>
                <th scope="row">{onClick ? (
                  <button type="button" className="maono-sector-table__locate"
                    aria-label={selected ? "Remover destaque do setor " + row.cd_setor : "Centralizar setor " + row.cd_setor + " no mapa"}
                    title={selected ? "Remover destaque" : "Destacar e centralizar no mapa"}>{row.cd_setor}</button>
                ) : row.cd_setor}</th>
                <td>{row.nm_mun}</td>
                {NATIONAL && <td>{row.uf}</td>}
                <td>{row.cd_mun}</td>
                <td>{row.situacao}</td>
                <td>{integer.format(row.populacao)}</td>
                <td>{integer.format(row.domicilios)}</td>
                <td>{area.format(row.area_km2)}</td>
                <td>{density.format(row.densidade)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
    </>
  );
}

function Pages({ readings }: { readings: Readings }) {
  const link = useContext(SectorFocusContext);
  const focus = link?.focus;
  const [seen, remember] = useState(focus);
  const [request, load] = useState<Request>({ readings, offset: 0, target: focus?.code });
  const [result, setResult] = useState<Result | null>(null);
  // A new selection always starts at zero, even if React batches both updates.
  // Comparing request identities also covers a retry for the same offset.
  if (request.readings !== readings) {
    remember(focus);
    load({ readings, offset: 0, target: focus?.code });
  } else if (seen !== focus) {
    remember(focus);
    const shown = result?.request === request ? result.page ?? undefined : undefined;
    if (focus?.fromMap && !shown?.rows.some(row => row.cd_setor === focus.code)) {
      load({ readings, offset: 0, target: focus.code, shown });
    } else if (!focus && request.target && !shown) {
      // Cancel a pending page search and keep the page visible before the pick.
      const restore = { readings, offset: request.shown?.offset ?? 0 };
      load(restore);
      if (request.shown) setResult({ request: restore, page: request.shown });
    }
  }
  useEffect(() => {
    if (result?.request === request) return;
    const controller = new AbortController();
    const { signal } = controller;
    const finish = (page: SectorPage | null) => {
      if (!signal.aborted) setResult({ request, page });
    };
    const lookup = request.target
      ? findSectorPage(request.readings, request.target, signal, request.shown)
      : request.readings.page(request.offset, signal);
    void lookup.then(finish, () => finish(null));
    return () => controller.abort();
  }, [request, result]);

  if (result?.request !== request || request.readings !== readings) {
    return <p role="status">{request.target ? "Localizando setor…" : "Carregando setores…"}</p>;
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
      {link?.error && <div className="maono-sector-table__copy" role="alert">
        Não foi possível centralizar o setor. Para tentar novamente, desmarque a linha e selecione-a de novo.
      </div>}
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

export default function SectorTable({ host, readings, interrupted }: {
  host: HTMLDivElement; readings: Readings | null; interrupted: boolean;
}) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);
  const [open, setOpen] = useState(false);
  const setTableOpen = useContext(SectorFocusContext)?.setTableOpen;
  const label = open ? "Ocultar tabela de setores" : "Ver tabela de setores";

  const close = useCallback(() => {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  }, []);

  useLayoutEffect(() => {
    if (!open) return;
    setTableOpen?.(true);
    panel.current?.focus({ preventScroll: true });
    // Handle Escape before the shell's window listener, even after a page
    // change removes the previously focused pagination button.
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      close();
    }
    document.addEventListener("keydown", onKeyDown);
    return () => {
      setTableOpen?.(false);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open, host, close, setTableOpen]);

  const table = open ? (
    <section ref={panel} id={id} className="maono-sector-table" tabIndex={-1}
      aria-labelledby={id + "-title"} data-maono-no-preview="true">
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
      <button type="button" className={open ? "is-active" : ""} ref={trigger}
        title={label} aria-label={label}
        aria-controls={open ? id : undefined} aria-expanded={open} disabled={!readings && !open}
        onClick={open ? close : () => setOpen(true)}>
        <svg aria-hidden="true" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5">
          <rect x="2" y="3" width="16" height="14" rx="2" />
          <path d="M2 8h16M2 12.5h16M8 8v9" />
        </svg>
      </button>
      {table && createPortal(table, host)}
    </>
  );
}
