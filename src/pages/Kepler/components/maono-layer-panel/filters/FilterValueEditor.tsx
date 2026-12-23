import {
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import type { MapFilterDomainValue } from "../../../engine-adapter/types.ts";
import { useSmartFilterHistogram } from "../../../engine-adapter/useSmartFilterHistogram.ts";
import type { MaonoFilterSnapshot } from "../../../integration/keplerBridge.ts";
import { MaonoSelect } from "../../../../../components/selection/MaonoSelect";
import { municipalities } from "../../maono-map-shell/territory-filters.ts";
import { rangeInUFs, scopedValueLabel, situationsInUFs } from "./uf-domains.ts";
import { NATIONAL } from "../../maono-map-shell/national.ts";
import MunicipalitySearch from "./MunicipalitySearch.tsx";
import StateFilterEditor from "./StateFilterEditor.tsx";
import NumericInput from "../NumericInput";
import FilterHistogram from "./FilterHistogram.tsx";
import { useLibraryHistogram, useLibraryReader, type LibraryPlot } from "./useLibraryHistogram.ts";
import type { LibraryHistogramReader, MapSmartHistogram } from "../../../engine-adapter/histogram-types.ts";
import {
  filterDomainValueLabel,
  filterValueLabel,
  inputValueToTimestamp,
  numberPair,
  projectHistogramRange,
  sameFilterValue,
  selectedFilterValues,
  timestampToInputValue,
} from "./filter-utils.ts";

type Props = {
  filter: MaonoFilterSnapshot;
  activeUFs?: readonly string[];
  editable: boolean;
  onChange: (value: unknown) => void;
};

function clamp(value: number, minimum: number, maximum: number) {
  return Math.min(maximum, Math.max(minimum, value));
}

function useStableRange(range: [number, number] | null) {
  const minimum = range?.[0] ?? null;
  const maximum = range?.[1] ?? null;
  return useMemo<[number, number] | null>(
    () => minimum === null || maximum === null ? null : [minimum, maximum],
    [minimum, maximum],
  );
}

type RangeProps = Pick<Props, "filter" | "onChange">;
type Plot = MapSmartHistogram | LibraryPlot;
type RangeControls = {
  filter: MaonoFilterSnapshot;
  histogram: Plot;
  onChange: (value: [number, number]) => void;
  clearApplied?: () => void;
  outside?: boolean;
};

function LocalRangeEditor(props: RangeProps) {
  const histogram = useSmartFilterHistogram(props.filter);
  return <ContextualRangeEditor {...props} histogram={histogram} />;
}

function LibraryRangeEditor({ filter, activeUFs, onChange, reader }: RangeProps & {
  activeUFs?: readonly string[];
  reader: LibraryHistogramReader | null;
}) {
  const uf = rangeInUFs(filter, activeUFs);
  const histogram = useLibraryHistogram(uf ? { ...filter, domain: uf.domain } : filter, reader);
  return <ContextualRangeEditor filter={filter} histogram={histogram} uf={uf} onChange={onChange} />;
}

function ContextualRangeEditor({ filter, onChange, histogram, uf }: RangeProps & {
  histogram: Plot;
  uf?: ReturnType<typeof rangeInUFs>;
}) {
  const scoped = histogram.displayDomain ? projectHistogramRange(filter, histogram.displayDomain) : uf;
  const shown = scoped ? { ...filter, domain: scoped.domain, value: scoped.value } : filter;
  const Editor = filter.type === "timeRange" ? TimeRangeEditor : NumericRangeEditor;
  const phase = histogram.source === "library" ? histogram.state : histogram.source;
  const edit = (next: [number, number]) => {
    if (!scoped) return onChange(next);
    // Selecting the entire visible axis clears the predicate. A saved
    // endpoint outside the current view survives edits to the opposite end.
    if (sameFilterValue(next, scoped.domain)) return onChange(filter.domain);
    if (scoped.clipped && !scoped.outside) {
      return onChange(next.map((value, i) => value === scoped.value[i] ? scoped.original[i] : value));
    }
    onChange(next);
  };
  return <>
    {scoped?.clipped && (histogram.displayDomain || uf?.outside) && <p className="maono-filter-editor__warning" role="status">
      {scoped.outside
        ? "A faixa de " + filterValueLabel(filter) + (uf?.outside ? " está fora das UFs selecionadas." : " está fora do recorte.") + " Escolha outra faixa ou limpe o filtro."
        : "A faixa de " + filterValueLabel(filter) + " foi mantida. Os controles mostram a parte disponível no recorte."}
    </p>}
    <Editor key={shown.domain.join(":") + ":" + phase}
      filter={shown} histogram={histogram} outside={scoped?.outside} onChange={edit}
      clearApplied={scoped?.applied ? () => onChange(filter.domain) : undefined} />
  </>;
}

function NumericRangeEditor({
  filter,
  onChange,
  histogram,
  clearApplied,
  outside,
}: RangeControls) {
  const remote = histogram.source === "library";
  const decimal = filter.fieldType !== "integer";
  const endpoint = (x: number) => decimal ? x : Math.round(x);
  const domain = useStableRange(numberPair(filter.domain, filter.domain));
  const value = useStableRange(numberPair(filter.value, filter.domain) ?? domain);
  // The map store may publish a brush move synchronously, before React
  // processes the preview queued by the pointer event. A preview belongs
  // only to the applied range on which the user started editing it.
  const [preview, setPreview] = useState<{ base: typeof value; range: [number, number] } | null>(null);
  const draft = preview && preview.base === value ? preview.range : value;
  const setDraft = (range: [number, number]) => setPreview({ base: value, range });
  const appliedRangeRef = useRef(value);

  useEffect(() => {
    appliedRangeRef.current = value;
    setPreview(current => current && current.base !== value ? null : current);
  }, [value]);

  if (!domain || !draft) {
    return (
      <p className="maono-filter-editor__empty">
        Não foi possível calcular um domínio numérico válido para este campo.
      </p>
    );
  }

  const currentDomain = domain;
  const currentDraft = draft;
  // A failed histogram request must not prevent a manual range entry.
  const showNumbers = histogram.bins.length > 0 || (remote && histogram.state === "error") ||
    (!remote && !!histogram.fallbackReason);
  const span = Math.max(0, currentDomain[1] - currentDomain[0]);
  // The global step can exceed the entire local interval.
  const step = (parts: number) => {
    const local = span / parts || 1;
    const increment = Math.min(filter.step ?? local, local);
    return decimal ? increment : Math.max(1, Math.round(increment));
  };
  const inputStep = step(100);
  const brushStep = step(1000);

  function commit(next: [number, number] = currentDraft) {
    if (!sameFilterValue(next, appliedRangeRef.current)) {
      appliedRangeRef.current = next;
      onChange(next);
    }
  }

  function updateBrush(next: [number, number]) {
    setDraft(next);
    // Local filters stay live. The remote query waits for the last pointer
    // position, cancellation, lost capture or an explicit keyboard step.
    if (!remote) commit(next);
  }

  return (
    <div className="maono-filter-editor is-range">
      {histogram && <FilterHistogram
        histogram={histogram}
        selectedRange={currentDraft}
        integer={!decimal}
        outside={outside && sameFilterValue(currentDraft, currentDomain)}
        editable={currentDomain[1] > currentDomain[0]}
        step={brushStep}
        onRangeChange={updateBrush}
        onRangeCommit={commit}
      />}

      {showNumbers && <div className="maono-filter-range__numbers">
        <label>
          <span>Mínimo</span>
          <NumericInput
            label="Mínimo"
            minimum={currentDomain[0]}
            maximum={currentDraft[1]}
            step={inputStep}
            allowAnyStep={decimal}
            value={currentDraft[0]}
            onPreview={(next) => setDraft([next, currentDraft[1]])}
            onCommit={(next) => remote ? setDraft([endpoint(next), currentDraft[1]]) : commit([next, currentDraft[1]])}
          />
        </label>
        <label>
          <span>Máximo</span>
          <NumericInput
            label="Máximo"
            minimum={currentDraft[0]}
            maximum={currentDomain[1]}
            step={inputStep}
            allowAnyStep={decimal}
            value={currentDraft[1]}
            onPreview={(next) => setDraft([currentDraft[0], next])}
            onCommit={(next) => remote ? setDraft([currentDraft[0], endpoint(next)]) : commit([currentDraft[0], next])}
          />
        </label>
      </div>}

      {remote ? <div className="maono-population-actions">
        {showNumbers && <button type="button" disabled={sameFilterValue(value, currentDraft)}
          onClick={() => commit([endpoint(currentDraft[0]), endpoint(currentDraft[1])])}>Aplicar faixa</button>}
        <button type="button" disabled={!clearApplied && sameFilterValue(value, currentDomain) && sameFilterValue(currentDraft, currentDomain)}
          onClick={() => { setDraft(currentDomain); if (clearApplied) clearApplied(); else commit(currentDomain); }}>Limpar filtro</button>
        {showNumbers && <small>{filter.enabled ? "Os dois limites estão incluídos." : "Filtro desativado. Reative para aplicar a faixa."}</small>}
      </div> : <button
        type="button"
        className="maono-filter-editor__reset"
        disabled={!clearApplied && sameFilterValue(value, currentDomain) && sameFilterValue(currentDraft, currentDomain)}
        onClick={() => {
          if (clearApplied) { setDraft(currentDomain); clearApplied(); }
          else updateBrush(currentDomain);
        }}
      >
        Restaurar domínio completo
      </button>}
    </div>
  );
}

function TimeRangeEditor({
  filter,
  onChange,
  histogram,
  clearApplied,
  outside,
}: RangeControls) {
  const domain = useStableRange(numberPair(filter.domain, filter.domain));
  const value = useStableRange(numberPair(filter.value, filter.domain) ?? domain);
  // Keep exact timestamps separate from minute-formatted date inputs. Otherwise
  // a live pointer update would round the band and change its visual width.
  const [draft, setDraft] = useState<[number, number] | null>(value);
  const appliedRangeRef = useRef(value);
  const [minimum, setMinimum] = useState(
    value ? timestampToInputValue(value[0]) : "",
  );
  const [maximum, setMaximum] = useState(
    value ? timestampToInputValue(value[1]) : "",
  );

  useEffect(() => {
    setDraft(value);
    appliedRangeRef.current = value;
    setMinimum(value ? timestampToInputValue(value[0]) : "");
    setMaximum(value ? timestampToInputValue(value[1]) : "");
  }, [value]);

  if (!domain || !value || !draft) {
    return (
      <p className="maono-filter-editor__empty">
        Não foi possível calcular um período válido para este campo.
      </p>
    );
  }

  const currentDomain = domain;
  const currentValue = value;
  const currentDraft = draft;
  const minimumDomain = timestampToInputValue(currentDomain[0]);
  const maximumDomain = timestampToInputValue(currentDomain[1]);
  const brushStep = Math.max((currentDomain[1] - currentDomain[0]) / 1000, 1);

  function updateBrush(next: [number, number]) {
    setDraft(next);
    setMinimum(timestampToInputValue(next[0]));
    setMaximum(timestampToInputValue(next[1]));
    if (!sameFilterValue(next, appliedRangeRef.current)) {
      appliedRangeRef.current = next;
      onChange(next);
    }
  }

  function commit() {
    const nextMinimum = inputValueToTimestamp(minimum);
    const nextMaximum = inputValueToTimestamp(maximum);
    if (nextMinimum === null || nextMaximum === null || nextMinimum > nextMaximum) {
      setDraft(currentValue);
      setMinimum(timestampToInputValue(currentValue[0]));
      setMaximum(timestampToInputValue(currentValue[1]));
      return;
    }
    // An untouched input must not truncate seconds/milliseconds from a brush.
    const next: [number, number] = [
      minimum === timestampToInputValue(currentDraft[0]) ? currentDraft[0]
        : clamp(nextMinimum, currentDomain[0], currentDomain[1]),
      maximum === timestampToInputValue(currentDraft[1]) ? currentDraft[1]
        : clamp(nextMaximum, currentDomain[0], currentDomain[1]),
    ];
    // Rounded input strings can appear ordered while an untouched endpoint
    // still has seconds. Validate the actual tuple before applying it.
    if (next[0] > next[1]) {
      setDraft(currentValue);
      setMinimum(timestampToInputValue(currentValue[0]));
      setMaximum(timestampToInputValue(currentValue[1]));
      return;
    }
    updateBrush(next);
  }

  function previewInput(text: string, index: 0 | 1) {
    if (index === 0) setMinimum(text);
    else setMaximum(text);
    const parsed = inputValueToTimestamp(text);
    if (parsed === null) return;
    const next: [number, number] = [...currentDraft];
    next[index] = clamp(parsed, currentDomain[0], currentDomain[1]);
    if (next[0] <= next[1]) setDraft(next);
  }

  return (
    <div className="maono-filter-editor is-time">
      <FilterHistogram
        histogram={histogram}
        selectedRange={currentDraft}
        outside={outside && sameFilterValue(currentDraft, currentDomain)}
        integer
        editable={currentDomain[1] > currentDomain[0]}
        step={brushStep}
        onRangeChange={updateBrush}
        onRangeCommit={updateBrush}
      />

      {histogram.bins.length > 0 && <div className="maono-filter-time__inputs">
        <label>
          <span>De</span>
          <input
            type="datetime-local"
            min={minimumDomain}
            max={maximum || maximumDomain}
            value={minimum}
            onChange={(event) => previewInput(event.target.value, 0)}
            onBlur={commit}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                event.stopPropagation();
                event.currentTarget.blur();
              }
            }}
          />
        </label>
        <label>
          <span>Até</span>
          <input
            type="datetime-local"
            min={minimum || minimumDomain}
            max={maximumDomain}
            value={maximum}
            onChange={(event) => previewInput(event.target.value, 1)}
            onBlur={commit}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                event.stopPropagation();
                event.currentTarget.blur();
              }
            }}
          />
        </label>
      </div>}

      <button
        type="button"
        className="maono-filter-editor__reset"
        disabled={!clearApplied && sameFilterValue(currentValue, currentDomain)}
        onClick={() => clearApplied ? clearApplied() : updateBrush(currentDomain)}
      >
        Restaurar período completo
      </button>
    </div>
  );
}

function CategoryEditor({
  filter,
  activeUFs,
  onChange,
}: {
  filter: MaonoFilterSnapshot;
  activeUFs?: readonly string[];
  onChange: (value: MapFilterDomainValue[]) => void;
}) {
  const [search, setSearch] = useState("");
  const deferredSearch = useDeferredValue(search);
  const selected = selectedFilterValues(filter.value);
  const selectedSet = useMemo(() => new Set(selected), [selected]);
  const domain = useMemo(() => situationsInUFs(filter, activeUFs), [filter, activeUFs]);
  const outside = domain === filter.domain ? [] : selected.filter(item => !domain.includes(item));
  const normalizedSearch = deferredSearch.trim().toLocaleLowerCase();

  const matching = useMemo(() => {
    const values = normalizedSearch
      ? domain.filter((value) =>
          filterDomainValueLabel(value)
            .toLocaleLowerCase()
            .includes(normalizedSearch),
        )
      : [...domain];

    return values.sort((left, right) => {
      const selectedDifference =
        Number(selectedSet.has(right)) - Number(selectedSet.has(left));

      return (
        selectedDifference ||
        filterDomainValueLabel(left).localeCompare(
          filterDomainValueLabel(right),
          "pt-BR",
        )
      );
    });
  }, [domain, normalizedSearch, selectedSet]);

  function toggle(value: MapFilterDomainValue) {
    const next = selectedSet.has(value)
      ? selected.filter((candidate) => !Object.is(candidate, value))
      : [...selected, value];

    onChange(next);
  }

  return (
    <div className="maono-filter-editor is-category">
      <div className="maono-filter-category__summary">
        <span>
          {selected.length
            ? `${selected.length} selecionada${selected.length === 1 ? "" : "s"}`
            : "Todas as categorias"}
        </span>
        {selected.length ? (
          <button type="button" onClick={() => onChange([])}>
            Limpar seleção
          </button>
        ) : null}
      </div>

      {outside.length > 0 && <div className="maono-filter-category__summary">
        <span>{outside.map(filterDomainValueLabel).join(", ")} · fora das UFs</span>
        <button type="button" onClick={() => onChange(selected.filter(item => domain.includes(item)))}>
          Remover do filtro
        </button>
      </div>}
      <label className="maono-filter-category__search">
        <span>Pesquisar categoria</span>
        <input
          type="search"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder="Digite para localizar"
        />
      </label>

      {filter.domainTruncated ? (
        <p className="maono-filter-editor__warning">
          A lista de valores desta propriedade está incompleta na origem do filtro.
        </p>
      ) : null}

      <div className="maono-filter-category__options">
        {matching.length ? (
          matching.map((value, index) => {
            const checked = selectedSet.has(value);

            return (
              <label key={`${typeof value}-${String(value)}-${index}`}>
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={() => toggle(value)}
                />
                <span aria-hidden="true" />
                <strong>{filterDomainValueLabel(value)}</strong>
              </label>
            );
          })
        ) : (
          <p>Nenhuma categoria encontrada.</p>
        )}
      </div>
    </div>
  );
}

function BooleanEditor({
  filterId,
  value,
  onChange,
}: {
  filterId: string;
  value: unknown;
  onChange: (value: boolean) => void;
}) {
  return (
    <fieldset className="maono-filter-editor is-boolean">
      <legend>Valor aceito</legend>
      {[true, false].map((candidate) => (
        <label key={String(candidate)}>
          <input
            type="radio"
            name={`maono-filter-boolean-${filterId}`}
            checked={value === candidate}
            onChange={() => onChange(candidate)}
          />
          <span>{candidate ? "Sim / verdadeiro" : "Não / falso"}</span>
        </label>
      ))}
    </fieldset>
  );
}

export default function FilterValueEditor({
  filter,
  activeUFs,
  editable,
  onChange,
}: Props) {
  const reader = useLibraryReader(filter);
  if (!editable || !filter.compatible) {
    return (
      <span className="maono-filter-list__readonly-value">
        {scopedValueLabel(filter, activeUFs)}
      </span>
    );
  }

  if (filter.type === "range" || filter.type === "timeRange") {
    const key = JSON.stringify([filter.dataId, filter.id, filter.fieldName, filter.type]);
    return reader !== undefined
      ? <LibraryRangeEditor key={key} filter={filter} reader={reader} activeUFs={activeUFs} onChange={onChange} />
      : <LocalRangeEditor key={key} filter={filter} onChange={onChange} />;
  }
  if (filter.type === "multiSelect") {
    if (NATIONAL && filter.index < 0 && filter.fieldName === "uf") {
      return <StateFilterEditor domain={filter.domain.map(String)}
        value={selectedFilterValues(filter.value).map(String)} onChange={onChange} />;
    }
    if (filter.index < 0 && filter.fieldName === "cd_mun") {
      const selected = selectedFilterValues(filter.value);
      if (NATIONAL) return <MunicipalitySearch domain={filter.domain} activeUFs={activeUFs}
        value={selected.map(String)} onChange={onChange} />;
      return <label className="maono-style-field">
        <span>Município</span>
        <MaonoSelect aria-label="Município" value={String(selected[0] ?? "")}
          onChange={event => onChange(event.target.value ? [event.target.value] : [])}>
          <option value="">Todos os municípios</option>
          {filter.domain.map(code => <option key={String(code)} value={String(code)}>
            {municipalities[code as keyof typeof municipalities]}
          </option>)}
        </MaonoSelect>
      </label>;
    }
    return <CategoryEditor filter={filter} activeUFs={activeUFs} onChange={onChange} />;
  }
  if (filter.type === "select") {
    return (
      <BooleanEditor
        filterId={filter.id}
        value={filter.value}
        onChange={onChange}
      />
    );
  }

  return (
    <p className="maono-filter-editor__empty">
      A edição deste filtro permanece disponível no painel nativo.
    </p>
  );
}
