import { useLayoutEffect, useMemo, useState } from "react";
import { municipalityLabel } from "../../maono-map-shell/territory-filters.ts";
import { matchingMunicipalities, municipalityIndex, municipalitySelectionLabel, splitMunicipalities, toggleMunicipality } from "./municipality-values.ts";

const pageSize = 8;
const chipLimit = 3;
type Props = {
  domain: readonly unknown[];
  activeUFs?: readonly string[];
  value: readonly string[];
  onChange: (values: string[]) => void;
};

function SelectedCity({ code, remove }: { code: string; remove: (code: string) => void }) {
  const label = municipalityLabel(code);
  return <button type="button" aria-label={"Remover " + label} onClick={() => remove(code)}>
    <span>{label}</span><b aria-hidden="true">×</b>
  </button>;
}

// These are removal actions only. They must never be searchable choices or
// contribute to the page count in either the full list or the selection view.
function OutsideSelection({ codes, remove, clear }: {
  codes: readonly string[]; remove: (code: string) => void; clear: () => void;
}) {
  const [requested, setPage] = useState(0);
  const pages = Math.ceil(codes.length / chipLimit);
  const page = Math.min(requested, pages - 1);
  return <div className="maono-municipality__outside" role="group" aria-label="Municípios fora das UFs selecionadas">
    <div className="maono-filter-category__summary">
      <strong aria-live="polite">{codes.length.toLocaleString("pt-BR")} fora das UFs selecionadas</strong>
      {codes.length > 1 && <button type="button" onClick={clear}
        aria-label="Remover todos os municípios fora das UFs selecionadas">Remover todos</button>}
    </div>
    <div className="maono-municipality__chips">
      {codes.slice(page * chipLimit, (page + 1) * chipLimit).map(code =>
        <SelectedCity key={code} code={code} remove={remove} />)}
    </div>
    {pages > 1 && <div className="maono-filter-category__summary">
      <button type="button" aria-label="Ver anteriores fora das UFs" disabled={!page}
        onClick={() => setPage(page - 1)}>Anterior</button>
      <span>{page + 1} de {pages}</span>
      <button type="button" aria-label="Ver próximos fora das UFs" disabled={page + 1 >= pages}
        onClick={() => setPage(page + 1)}>Próxima</button>
    </div>}
  </div>;
}

// Keep the draft local. Typing must never create a remote analysis or change the map.
export default function MunicipalitySearch({ domain, activeUFs, value, onChange }: Props) {
  const [text, setText] = useState("");
  const [requestedPage, setPage] = useState(0);
  const [onlySelected, setOnlySelected] = useState(false);
  const scope = activeUFs?.join(",") ?? "";
  useLayoutEffect(() => {
    setPage(0);
    setOnlySelected(false);
  }, [scope]);
  const index = useMemo(() => municipalityIndex(domain, activeUFs), [domain, activeUFs]);
  const { inside, outside } = splitMunicipalities(value, activeUFs);
  const selected = useMemo(() => new Set(value), [value]);
  const found = useMemo(() => matchingMunicipalities(index, text), [index, text]);
  const reviewing = onlySelected && inside.length > 0;
  const matches = reviewing ? found.filter(({ code }) => selected.has(code)) : found;
  const pages = Math.ceil(matches.length / pageSize);
  const page = Math.max(0, Math.min(requestedPage, pages - 1));

  function review(flag: boolean) {
    setOnlySelected(flag);
    setText("");
    setPage(0);
  }
  function toggle(code: string) {
    const next = toggleMunicipality(value, code);
    if (reviewing && inside.length === 1 && inside[0] === code) review(false);
    onChange(next);
  }
  return <div className="maono-filter-editor maono-municipality">
    <div className="maono-filter-category__summary">
      <strong aria-live="polite">{selected.size === 0 ? municipalitySelectionLabel(value, activeUFs) :
        inside.length === 0 ? "Nenhum selecionado nas UFs" :
        inside.length === 1 ? "1 município selecionado" : inside.length.toLocaleString("pt-BR") + " municípios selecionados"}</strong>
      {selected.size > 0 && <button type="button" onClick={() => {
        if (reviewing) review(false);
        onChange([]);
      }}>Limpar seleção</button>}
    </div>
    {inside.length > 0 && <div className="maono-municipality__chips" role="group" aria-label="Municípios selecionados">
      {inside.slice(0, chipLimit).map(code => <SelectedCity key={code} code={code} remove={toggle} />)}
      {(inside.length > chipLimit || reviewing) && <button type="button" className="maono-municipality__more"
        aria-pressed={reviewing} onClick={() => review(!reviewing)}>
        {reviewing ? "Voltar à lista completa" : "+" + (inside.length - chipLimit).toLocaleString("pt-BR") + " · Ver seleção"}
      </button>}
    </div>}
    {outside.length > 0 && <OutsideSelection key={scope} codes={outside} remove={toggle} clear={() => onChange(inside)} />}
    <label className="maono-filter-category__search">
      <span>{reviewing ? "Pesquisar na seleção" : "Pesquisar município"}</span>
      <input type="search" autoComplete="off" placeholder="Nome, UF ou código IBGE"
        value={text} onChange={event => { setText(event.target.value); setPage(0); }}
        onKeyDown={event => {
          if (event.key === "Enter" && matches.length === 1) {
            event.preventDefault();
            toggle(matches[0].code);
          }
        }} />
    </label>
      <div className="maono-filter-category__summary" role="status">
        {matches.length === 0 ? "Nenhum município encontrado." : matches.length === 1 ? "1 município" :
          matches.length.toLocaleString("pt-BR") + " municípios"}
        {matches.length > pageSize && <span>
          {page + 1} de {pages}
        </span>}
      </div>
      <div className="maono-municipality__results" role="group" aria-label="Municípios encontrados" key={scope + "/" + page}>
        {matches.slice(page * pageSize, (page + 1) * pageSize).map(({ code }) =>
          <label key={code}>
            <input type="checkbox" checked={selected.has(code)} value={code} onChange={() => toggle(code)} />
            <span>{municipalityLabel(code)}</span><small>{code}</small>
          </label>)}
      </div>
      {matches.length > pageSize && <div className="maono-filter-category__summary">
        <button type="button" disabled={!page} onClick={() => setPage(page - 1)}>Anterior</button>
        <button type="button" disabled={(page + 1) * pageSize >= matches.length}
          onClick={() => setPage(page + 1)}>Próxima</button>
      </div>}
  </div>;
}
