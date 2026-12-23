import { MaonoSelect } from "../../../../components/selection/MaonoSelect";
import type { CSSProperties } from "react";

import type {
  MaonoDatasetSnapshot,
  MaonoFilterSnapshot,
} from "../../integration/keplerBridge.ts";
import FilterValueEditor from "./filters/FilterValueEditor.tsx";
import {
  filterTypeLabel,
  filterValueLabel,
  filterableDatasetFields,
} from "./filters/filter-utils.ts";
import LayerPanelIcon from "./LayerPanelIcon.tsx";
import PanelActionMenu, { type PanelActionMenuItem } from "./PanelActionMenu.tsx";

type Props = {
  inline?: boolean;
  activeUFs?: readonly string[];
  filter: MaonoFilterSnapshot;
  datasets: MaonoDatasetSnapshot[];
  editable: boolean;
  accent: string;
  onBack: () => void;
  onBindField: (index: number, datasetId: string, fieldName: string) => void;
  onChangeValue: (index: number, value: unknown) => void;
  onToggle: (index: number, enabled: boolean) => void;
  onRemove: (index: number) => void;
  onFocusResults: () => void;
  onExportCsv: (datasetId: string, label: string) => void;
};

function firstFilterableField(dataset: MaonoDatasetSnapshot | undefined) {
  return dataset
    ? filterableDatasetFields(dataset.fields)[0]?.name ?? null
    : null;
}

export default function FilterDetailView({
  inline = false,
  activeUFs,
  filter,
  datasets,
  editable,
  accent,
  onBack,
  onBindField,
  onChangeValue,
  onToggle,
  onRemove,
  onFocusResults,
  onExportCsv,
}: Props) {
  // A synchronized filter may list a hidden dataset first. Use only a
  // visible binding for its details and CSV export.
  const binding = filter.dataIds.findIndex(id => datasets.some(item => item.id === id));
  const datasetId = filter.dataIds[binding] ?? "";
  const dataset = datasets.find((item) => item.id === datasetId) ?? null;
  const fieldName = filter.fieldNames[binding] ?? filter.fieldNames[0] ?? "";
  const fields = dataset ? filterableDatasetFields(dataset.fields) : [];
  const filterableDatasets = datasets.filter(
    (candidate) => firstFilterableField(candidate) !== null,
  );
  const canEdit = editable && filter.compatible;
  const remote = filter.index < 0;
  const title = remote ? filter.label : fieldName || `Filtro ${filter.index + 1}`;
  const menuItems: PanelActionMenuItem[] = [];

  if (datasetId && !remote) {
    menuItems.push({
      label: "Exportar resultados (CSV)",
      icon: "download",
      onSelect: () => onExportCsv(datasetId, dataset?.label ?? title),
    });
  }
  if (editable) {
    menuItems.push({
      label: "Remover filtro",
      icon: "trash",
      danger: true,
      separatorBefore: menuItems.length > 0,
      onSelect: () => onRemove(filter.index),
    });
  }

  function changeDataset(nextDatasetId: string) {
    const nextDataset = datasets.find((candidate) => candidate.id === nextDatasetId);
    const nextField = firstFilterableField(nextDataset);
    if (nextField) onBindField(filter.index, nextDatasetId, nextField);
  }

  return (
    <section
      className={`maono-detail-view maono-filter-detail${inline ? " maono-filter-detail--inline" : ""}`}
      style={{ "--maono-filter-accent": accent } as CSSProperties}
      aria-label={`Configuração de ${title}`}
    >
      <header className="maono-detail-view__header">
        <button
          type="button"
          className="maono-detail-view__back"
          onClick={onBack}
          aria-label={inline ? "Recolher condição" : "Voltar para a lista de filtros"}
          title={inline ? "Recolher condição" : "Voltar para filtros"}
        >
          <LayerPanelIcon name={inline ? "chevron-down" : "arrow-left"} />
        </button>
        <div className="maono-detail-view__identity">
          <strong>{title}</strong>
          <small>{filterTypeLabel(filter.type)}</small>
        </div>
        <button
          type="button"
          className="maono-detail-view__visibility"
          aria-label={filter.enabled ? `Desativar filtro ${title}` : `Ativar filtro ${title}`}
          aria-pressed={filter.enabled}
          title={filter.enabled ? "Desativar filtro" : "Ativar filtro"}
          disabled={!canEdit}
          onClick={() => onToggle(filter.index, !filter.enabled)}
        >
          <LayerPanelIcon name={filter.enabled ? "eye" : "eye-off"} />
        </button>
        {menuItems.length ? (
          <PanelActionMenu label={`Ações de ${title}`} items={menuItems} />
        ) : null}
      </header>

      <div className="maono-detail-view__scroll">
        <section className="maono-filter-essential">
          <header className="maono-filter-essential-title"><strong>Essencial</strong></header>
          {canEdit && !remote ? (
            <div className="maono-filter-binding">
              <label className="maono-style-field">
                <span>Base de dados</span>
                <MaonoSelect
                  value={datasetId}
                  onChange={(event) => changeDataset(event.target.value)}
                >
                  {filterableDatasets.map((candidate) => (
                    <option key={candidate.id} value={candidate.id}>
                      {candidate.label}
                    </option>
                  ))}
                </MaonoSelect>
              </label>
              <label className="maono-style-field">
                <span>Propriedade</span>
                <MaonoSelect
                  value={fieldName}
                  onChange={(event) =>
                    onBindField(filter.index, datasetId, event.target.value)
                  }
                >
                  {fields.map((field) => (
                    <option key={field.name} value={field.name}>
                      {field.name}
                    </option>
                  ))}
                </MaonoSelect>
              </label>
            </div>
          ) : (
            <dl className="maono-filter-facts">
              <div>
                <dt>Base</dt>
                <dd>{dataset?.label ?? (datasetId || "Não encontrada")}</dd>
              </div>
              <div>
                <dt>Propriedade</dt>
                <dd>{remote ? filter.label : fieldName || "Não encontrada"}</dd>
              </div>
            </dl>
          )}
        </section>

        {filter.compatibilityReason ? (
          <p className="maono-filter-compatibility" role="status">
            <LayerPanelIcon name="warning" />
            <span>{filter.compatibilityReason}</span>
          </p>
        ) : null}

        <section className="maono-filter-value-section">
          <header>
            <strong>Valor do filtro</strong>
          </header>
          <FilterValueEditor
            filter={filter}
            activeUFs={activeUFs}
            editable={editable}
            onChange={(value) => onChangeValue(filter.index, value)}
          />
        </section>

        {!remote && <button
          type="button"
          className="maono-filter-focus-results"
          onClick={onFocusResults}
        >
          <LayerPanelIcon name="settings" />
          Centralizar resultados filtrados
        </button>}

        {!editable ? (
          <small className="maono-filter-card__readonly">
            Somente leitura · {filterValueLabel(filter)}
          </small>
        ) : null}
      </div>
    </section>
  );
}
