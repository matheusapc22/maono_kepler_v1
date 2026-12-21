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
import NumericInput from "../NumericInput";
import FilterHistogram from "./FilterHistogram.tsx";
import { useSectorHistogram, type SectorPlot } from "./useSectorHistogram.ts";
import {
  filterDomainValueLabel,
  filterValueLabel,
  inputValueToTimestamp,
  numberPair,
  sameFilterValue,
  selectedFilterValues,
  timestampToInputValue,
} from "./filter-utils.ts";

type Props = {
  filter: MaonoFilterSnapshot;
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

function LocalRangeEditor(props: Pick<Props, "filter" | "onChange">) {
  const histogram = useSmartFilterHistogram(props.filter);
  return <NumericRangeEditor {...props} histogram={histogram} />;
}

function SectorRangeEditor(props: Pick<Props, "filter" | "onChange">) {
  const histogram = useSectorHistogram(props.filter);
  return <NumericRangeEditor {...props} histogram={histogram} />;
}

function NumericRangeEditor({
  filter,
  onChange,
  histogram,
}: {
  filter: MaonoFilterSnapshot;
  histogram: ReturnType<typeof useSmartFilterHistogram> | SectorPlot;
  onChange: (value: [number, number]) => void;
}) {
  const remote = filter.index < 0;
  const decimal = remote && filter.fieldType === "real";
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
  const span = Math.max(0, currentDomain[1] - currentDomain[0]);
  const inputStep = filter.step ?? Math.max(span / 100, 0.0001);
  const brushStep = filter.step ?? Math.max(span / 1000, 0.0001);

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
        editable={currentDomain[1] > currentDomain[0]}
        step={brushStep}
        onRangeChange={updateBrush}
        onRangeCommit={commit}
      />}

      <div className="maono-filter-range__numbers">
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
      </div>

      {remote ? <div className="maono-population-actions">
        <button type="button" disabled={sameFilterValue(value, currentDraft)}
          onClick={() => commit([endpoint(currentDraft[0]), endpoint(currentDraft[1])])}>Aplicar faixa</button>
        <button type="button" disabled={sameFilterValue(value, currentDomain) && sameFilterValue(currentDraft, currentDomain)}
          onClick={() => { setDraft(currentDomain); commit(currentDomain); }}>Limpar filtro</button>
        <small>{filter.enabled ? "Os dois limites estão incluídos." : "Filtro desativado. Reative para aplicar a faixa."}</small>
      </div> : <button
        type="button"
        className="maono-filter-editor__reset"
        disabled={sameFilterValue(value, currentDomain)}
        onClick={() => {
          updateBrush(currentDomain);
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
}: {
  filter: MaonoFilterSnapshot;
  onChange: (value: [number, number]) => void;
}) {
  const histogram = useSmartFilterHistogram(filter);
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
        editable={currentDomain[1] > currentDomain[0]}
        step={brushStep}
        onRangeChange={updateBrush}
        onRangeCommit={updateBrush}
      />

      <div className="maono-filter-time__inputs">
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
      </div>

      <button
        type="button"
        className="maono-filter-editor__reset"
        disabled={sameFilterValue(currentValue, currentDomain)}
        onClick={() => updateBrush(currentDomain)}
      >
        Restaurar período completo
      </button>
    </div>
  );
}

function CategoryEditor({
  filter,
  onChange,
}: {
  filter: MaonoFilterSnapshot;
  onChange: (value: MapFilterDomainValue[]) => void;
}) {
  const [search, setSearch] = useState("");
  const deferredSearch = useDeferredValue(search);
  const selected = selectedFilterValues(filter.value);
  const selectedSet = useMemo(() => new Set(selected), [selected]);
  const normalizedSearch = deferredSearch.trim().toLocaleLowerCase();

  const matching = useMemo(() => {
    const values = normalizedSearch
      ? filter.domain.filter((value) =>
          filterDomainValueLabel(value)
            .toLocaleLowerCase()
            .includes(normalizedSearch),
        )
      : [...filter.domain];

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
  }, [filter.domain, normalizedSearch, selectedSet]);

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
  editable,
  onChange,
}: Props) {
  if (!editable || !filter.compatible) {
    return (
      <span className="maono-filter-list__readonly-value">
        {filterValueLabel(filter)}
      </span>
    );
  }

  if (filter.type === "range") {
    return filter.index < 0
      ? <SectorRangeEditor key={filter.id} filter={filter} onChange={onChange} />
      : <LocalRangeEditor key={filter.id} filter={filter} onChange={onChange} />;
  }
  if (filter.type === "timeRange") {
    return <TimeRangeEditor filter={filter} onChange={onChange} />;
  }
  if (filter.type === "multiSelect") {
    if (filter.index < 0 && filter.fieldName === "cd_mun") {
      const selected = selectedFilterValues(filter.value);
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
    return <CategoryEditor filter={filter} onChange={onChange} />;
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
