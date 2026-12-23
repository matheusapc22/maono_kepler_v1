import { MaonoSelect } from "../../../../components/selection/MaonoSelect";
import {
  useMemo,
  type ReactNode,
} from "react";

import {
  LAYER_BLENDING_MODES,
  OVERLAY_BLENDING_MODES,
  fieldKind,
  isIbgeColorField,
  scalesForField,
} from "../../engine-adapter/layer-style-management.ts";
import type {
  MapColorScale,
  MapLayerBlendingMode,
  MapOverlayBlendingMode,
  MapPaletteSelection,
  MapPointLayerType,
  MapRgbColor,
} from "../../engine-adapter/types.ts";
import type {
  MaonoDatasetSnapshot,
  MaonoLayerSnapshot,
} from "../../integration/keplerBridge.ts";
import {
  DEFAULT_MAONO_PALETTE,
  MAONO_LAYER_PALETTES,
  hexToRgb,
  invertSectorPalette,
  orderedPalette,
  paletteById,
  paletteKindLabel,
  palettesForScale,
  sectorPalette,
} from "./palettes.ts";
import PanelHint from "./PanelHint";
import LayerPanelIcon from "./LayerPanelIcon";
import RangeControl from "./SliderNumberControl";
import { opacityToPercent, percentToOpacity } from "./numeric-control.ts";
import { IBGE_ID } from "../maono-map-shell/ibge-id";
import { sectorField } from "../maono-map-shell/sector-filters";
import { ClassRamp, SectorColor, SectorRamp, ThinStroke } from "./SectorAppearance";
import { supportsQuintiles } from "../maono-map-shell/sector-classes.ts";

const COLOR_SCALE_LABELS: Record<MapColorScale, string> = {
  quantile: "Quintis",
  quantize: "Intervalos iguais",
  linear: "Linear (contínua)",
  sqrt: "Raiz quadrada",
  log: "Logarítmica",
  ordinal: "Ordinal (categorias)",
};

const POINT_LAYER_TYPES: Array<{
  value: MapPointLayerType;
  label: string;
}> = [
  { value: "point", label: "Pontos" },
  { value: "cluster", label: "Agrupamentos" },
  { value: "heatmap", label: "Mapa de calor" },
];

const LAYER_BLENDING_LABELS: Record<MapLayerBlendingMode, string> = {
  normal: "Normal",
  additive: "Aditivo",
  subtractive: "Subtrativo",
};

const OVERLAY_BLENDING_LABELS: Record<MapOverlayBlendingMode, string> = {
  normal: "Normal",
  screen: "Screen",
  darken: "Darken",
};

export type LayerStyleChange =
  | { kind: "type"; value: MapPointLayerType }
  | { kind: "opacity"; value: number }
  | { kind: "fillEnabled"; value: boolean }
  | { kind: "fillColor"; value: MapRgbColor }
  | { kind: "fillField"; value: string | null }
  | { kind: "fillScale"; value: MapColorScale }
  | { kind: "fillPalette"; value: MapPaletteSelection }
  | { kind: "strokeEnabled"; value: boolean }
  | { kind: "strokeColor"; value: MapRgbColor }
  | { kind: "strokeField"; value: string | null }
  | { kind: "strokeScale"; value: MapColorScale }
  | { kind: "strokePalette"; value: MapPaletteSelection }
  | { kind: "strokeOpacity"; value: number }
  | { kind: "strokeWidth"; value: number }
  | { kind: "pointRadius"; value: number }
  | { kind: "radiusField"; value: string | null }
  | { kind: "radiusRange"; value: [number, number] }
  | { kind: "clusterRadius"; value: number }
  | { kind: "heatmapRadius"; value: number }
  | { kind: "layerBlending"; value: MapLayerBlendingMode }
  | { kind: "overlayBlending"; value: MapOverlayBlendingMode };

type Props = {
  layer: MaonoLayerSnapshot;
  dataset: MaonoDatasetSnapshot | null;
  layerBlending: string | null;
  overlayBlending: string | null;
  dimensionAddon?: ReactNode;
  onChange: (change: LayerStyleChange) => void;
};

function componentToHex(value: number) {
  return Math.min(255, Math.max(0, Math.round(value)))
    .toString(16)
    .padStart(2, "0");
}

function toHex(color: MapRgbColor) {
  return `#${color.map(componentToHex).join("")}`;
}

function isPointLayerType(value: string): value is MapPointLayerType {
  return value === "point" || value === "cluster" || value === "heatmap";
}

function isColorScale(value: string): value is MapColorScale {
  return Object.prototype.hasOwnProperty.call(COLOR_SCALE_LABELS, value);
}

function isLayerBlendingMode(value: string): value is MapLayerBlendingMode {
  return LAYER_BLENDING_MODES.some((mode) => mode === value);
}

function isOverlayBlendingMode(value: string): value is MapOverlayBlendingMode {
  return OVERLAY_BLENDING_MODES.some((mode) => mode === value);
}

function Toggle({
  checked,
  label,
  onChange,
}: {
  checked: boolean;
  label: string;
  onChange: (checked: boolean) => void;
}) {
  return (
    <button
      type="button"
      className="maono-style-toggle"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
    >
      <span aria-hidden="true" />
    </button>
  );
}

function PalettePicker({
  paletteId,
  colors,
  scale,
  reversed = false,
  onChange,
}: {
  paletteId: string | null;
  colors: string[];
  scale: MapColorScale | null;
  reversed?: boolean;
  onChange: (palette: MapPaletteSelection) => void;
}) {
  const candidates = palettesForScale(scale);
  const selected = paletteById(paletteId);

  return (
    <div className="maono-style-palettes" aria-label="Paleta de cores">
      {candidates.map((palette) => {
        const choice = orderedPalette(palette, reversed);
        const active = selected
          ? selected.id === palette.id
          : colors.length === palette.colors.length &&
            colors.every(
              (color, index) =>
                color.toLocaleUpperCase() ===
                palette.colors[index]?.toLocaleUpperCase(),
            );

        return (
          <button
            type="button"
            key={palette.id}
            className={active ? "is-selected" : ""}
            aria-pressed={active}
            aria-label={`${palette.label}, ${paletteKindLabel(palette.kind)}`}
            onClick={() => onChange(choice)}
          >
            <span
              aria-hidden="true"
              style={{
                background: `linear-gradient(90deg, ${choice.colors.join(",")})`,
              }}
            />
            <small>{palette.label}</small>
          </button>
        );
      })}
    </div>
  );
}

function FieldSelect({
  label,
  field,
  fields,
  emptyLabel,
  sectorLabels = false,
  onChange,
}: {
  label: string;
  field: string | null;
  fields: MaonoDatasetSnapshot["fields"];
  emptyLabel: string;
  sectorLabels?: boolean;
  onChange: (value: string | null) => void;
}) {
  return (
    <label className="maono-style-field">
      <span>{label}</span>
      <MaonoSelect
        value={field ?? ""}
        onChange={(event) => onChange(event.target.value || null)}
      >
        <option value="">{emptyLabel}</option>
        {fields.map((candidate) => (
          <option key={candidate.name} value={candidate.name}>
            {sectorLabels ? sectorField(candidate.name)?.label : candidate.name}
          </option>
        ))}
      </MaonoSelect>
    </label>
  );
}

function ColorScaleControl({
  view,
  remote = false,
  field,
  scale,
  paletteId,
  palette,
  fields,
  paletteOnly = false,
  onScaleChange,
  onPaletteChange,
}: {
  view?: MaonoLayerSnapshot["style"]["colorView"];
  remote?: boolean;
  field: string | null;
  scale: MapColorScale | null;
  paletteId: string | null;
  palette: string[];
  fields: MaonoDatasetSnapshot["fields"];
  paletteOnly?: boolean;
  onScaleChange: (value: MapColorScale) => void;
  onPaletteChange: (value: MapPaletteSelection) => void;
}) {
  const selectedField = fields.find((candidate) => candidate.name === field) ?? null;
  const scales = scalesForField(selectedField).filter(s => !remote || s === "quantize" || s === "quantile");
  const effectiveScale =
    scale && scales.includes(scale) ? scale : scales[0] ?? "quantile";
  const activePalette =
    palette.length >= 2 ? palette : (DEFAULT_MAONO_PALETTE?.colors ?? []);

  return (
    <div className="maono-style-channel-options">
      {!paletteOnly && field ? (
        <label className="maono-style-field">
          <span>Escala da cor</span>
          <MaonoSelect
            value={effectiveScale}
            onChange={(event) => {
              if (isColorScale(event.target.value)) {
                onScaleChange(event.target.value);
              }
            }}
          >
            {scales.map((candidate) => (
              <option key={candidate} value={candidate}>
                {COLOR_SCALE_LABELS[candidate]}
              </option>
            ))}
          </MaonoSelect>
          {selectedField ? (
            <small>
              Campo {fieldKind(selectedField) === "numeric" ? "numérico" : "categórico"}
            </small>
          ) : null}
        </label>
      ) : null}

      {!paletteOnly && field && view && <ClassRamp view={view} />}
      <PalettePicker
        paletteId={paletteId}
        colors={activePalette}
        scale={field ? effectiveScale : "quantile"}
        onChange={onPaletteChange}
      />
    </div>
  );
}

export default function LayerStyleEditor({
  layer,
  dataset,
  layerBlending,
  overlayBlending,
  dimensionAddon,
  onChange,
}: Props) {
  const { style } = layer;
  const pointFamily = isPointLayerType(layer.type);
  const fields = useMemo(() => dataset?.fields ?? [], [dataset?.fields]);
  const numericFields = useMemo(
    () => fields.filter((candidate) => fieldKind(candidate) === "numeric"),
    [fields],
  );
  const compatibility = style.compatibility;
  const sectors = layer.type === "vectorTile" && layer.dataIds[0] === IBGE_ID;
  const theme = sectors && style.colorField
    ? sectorPalette(style.colorPalette, style.colorPaletteReversed)
    : null;
  const colorFields = sectors ? fields.filter(isIbgeColorField) :
    style.libraryColorFields ? fields.filter(f => style.libraryColorFields?.includes(f.name)) : fields;
  const normalizedLayerBlending = isLayerBlendingMode(layerBlending ?? "")
    ? (layerBlending as MapLayerBlendingMode)
    : "normal";
  const normalizedOverlayBlending = isOverlayBlendingMode(overlayBlending ?? "")
    ? (overlayBlending as MapOverlayBlendingMode)
    : "normal";
  const dimensionAvailable =
    compatibility.radius ||
    compatibility.clusterRadius ||
    compatibility.heatmapRadius ||
    Boolean(dimensionAddon);

  if (!compatibility.supported) {
    return (
      <p className="maono-layer-inspector__notice">
        {sectors
          ? "A edição de cores requer uma consulta ativa dos setores do IBGE."
          : "O estilo deste tipo continua disponível no configurador nativo do Kepler."}
      </p>
    );
  }

  return (
    <div className="maono-layer-style-editor">
      <section className="maono-detail-card maono-detail-card--essential">
        <header>
          <div>
            <strong>Essencial</strong>
          </div>
        </header>

        {pointFamily ? (
          <label className="maono-style-field">
            <span>Formato de visualização</span>
            <MaonoSelect
              value={layer.type}
              onChange={(event) => {
                if (isPointLayerType(event.target.value)) {
                  onChange({ kind: "type", value: event.target.value });
                }
              }}
            >
              {POINT_LAYER_TYPES.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </MaonoSelect>
          </label>
        ) : null}

        {compatibility.opacity ? (
          <RangeControl
            label={sectors ? "Opacidade do preenchimento" : "Opacidade"}
            value={opacityToPercent(style.opacity)}
            minimum={0}
            maximum={100}
            step={1}
            suffix="%"
            onCommit={(value) => onChange({ kind: "opacity", value: percentToOpacity(value) })}
          />
        ) : null}

        {compatibility.fill ? (
          <div className="maono-style-essential-color">
            <div className="maono-style-inline-heading">
              <span>Preenchimento</span>
              {!sectors ? (
                <Toggle
                  checked={style.fillEnabled}
                  label="Ativar preenchimento"
                  onChange={(value) => onChange({ kind: "fillEnabled", value })}
                />
              ) : null}
            </div>

            {style.fillEnabled ? (
              <>
                {!style.colorField && compatibility.fixedColor ? sectors ? (
                  <SectorColor
                    channel="fill"
                    color={style.color}
                    onChange={(value) => onChange({ kind: "fillColor", value })}
                  />
                ) : (
                  <label className="maono-style-color-input">
                    <span>Cor fixa</span>
                    <input
                      type="color"
                      value={toHex(style.color)}
                      onChange={(event) =>
                        onChange({
                          kind: "fillColor",
                          value: hexToRgb(event.target.value),
                        })
                      }
                    />
                  </label>
                ) : null}

                {compatibility.colorField && colorFields.length ? (
                  <FieldSelect
                    label="Colorir por"
                    field={style.colorField}
                    fields={colorFields}
                    sectorLabels={sectors}
                    emptyLabel="Cor fixa"
                    onChange={(value) => onChange({ kind: "fillField", value })}
                  />
                ) : null}
              </>
            ) : null}
          </div>
        ) : null}
      </section>

      <details className="maono-detail-section" open={sectors || undefined}>
        <summary>
          <span>
            <strong>Aparência</strong>
          </span>
          <LayerPanelIcon name="chevron-down" className="maono-detail-section__chevron" />
        </summary>
        <div className="maono-detail-section__content">
          {style.fillEnabled &&
          (style.colorField || layer.type === "cluster" || layer.type === "heatmap") ? (
            <section className="maono-style-subsection">
              <header>
                <strong>
                  {layer.type === "heatmap"
                    ? "Gradiente do mapa de calor"
                    : layer.type === "cluster"
                      ? "Cores do agrupamento"
                      : "Escala do preenchimento"}
                </strong>
              </header>
              {theme ? (
                <>
                  {style.colorScale === "quantize" ? (
                    <>
                      <div className="maono-sector-method" role="group" aria-label="Classificação">
                        {(["equal", "quintile"] as const).map(method => {
                          const selected = method === (style.sectorMethod ?? "equal");
                          const valid = method === "equal" || (theme.colors.length >= 5 &&
                            supportsQuintiles(style.colorField ?? "",style.sectorDomain));
                          return <button key={method} type="button" aria-pressed={selected}
                            disabled={!valid}
                            title={valid ? undefined : "É preciso usar a publicação aprovada e pelo menos cinco cores."}
                            onClick={() => {
                              if (!selected) onChange({kind:"fillPalette",value:{...theme,sectorMethod:method}});
                            }}>{method === "equal" ? "Intervalos iguais" : "Quintis"}</button>;
                        })}
                      </div>
                      <SectorRamp style={style} palette={theme} />
                    </>
                  ) : (
                    <button type="button" className="maono-sector-action"
                      onClick={() => onChange({kind: "fillScale", value: "quantize"})}>
                      Usar intervalos iguais
                    </button>
                  )}
                  <div className="maono-style-inline-heading maono-sector-direction">
                    <span>{theme.label}</span>
                    <button type="button" className="maono-sector-action"
                      aria-pressed={Boolean(theme.reversed)}
                      disabled={theme.colors.length < 2 || theme.colors.length > 20}
                      onClick={() => onChange({kind: "fillPalette", value: invertSectorPalette(theme)})}>
                      <span aria-hidden="true">⇄</span> Inverter cores
                    </button>
                  </div>
                  <PalettePicker paletteId={theme.id} colors={theme.colors} scale="quantize"
                    reversed={theme.reversed}
                    onChange={value => onChange({kind: "fillPalette", value})} />
                </>
              ) : (
              <ColorScaleControl
                view={style.colorView}
                remote={Boolean(style.libraryColorFields)}
                field={style.colorField}
                scale={style.colorScale}
                paletteId={style.colorPaletteId}
                palette={style.colorPalette}
                fields={colorFields}
                paletteOnly={layer.type === "heatmap"}
                onScaleChange={(value) => onChange({ kind: "fillScale", value })}
                onPaletteChange={(value) => onChange({ kind: "fillPalette", value })}
              />
              )}
            </section>
          ) : null}

          {compatibility.stroke ? (
            <section className="maono-style-subsection">
              <header className="maono-style-inline-heading">
                <div>
                  <strong>Contorno</strong>
                  <small>Cor e espessura das bordas</small>
                </div>
                <Toggle
                  checked={style.strokeEnabled}
                  label="Ativar contorno"
                  onChange={(value) => onChange({ kind: "strokeEnabled", value })}
                />
              </header>

              {style.strokeEnabled ? (
                <>
                  {!style.strokeColorField ? sectors ? (
                    <SectorColor
                      channel="stroke"
                      color={style.strokeColor}
                      onChange={(value) => onChange({ kind: "strokeColor", value })}
                    />
                  ) : (
                    <label className="maono-style-color-input">
                      <span>Cor fixa do contorno</span>
                      <input
                        type="color"
                        value={toHex(style.strokeColor)}
                        onChange={(event) =>
                          onChange({
                            kind: "strokeColor",
                            value: hexToRgb(event.target.value),
                          })
                        }
                      />
                    </label>
                  ) : null}

                  {compatibility.strokeField && fields.length ? (
                    <FieldSelect
                      label="Contorno por coluna"
                      field={style.strokeColorField}
                      fields={fields}
                      emptyLabel="Cor fixa"
                      onChange={(value) => onChange({ kind: "strokeField", value })}
                    />
                  ) : null}

                  {style.strokeColorField && !sectors ? (
                    <ColorScaleControl
                      view={style.strokeColorView}
                      field={style.strokeColorField}
                      scale={style.strokeColorScale}
                      paletteId={style.strokeColorPaletteId}
                      palette={style.strokeColorPalette}
                      fields={fields}
                      onScaleChange={(value) => onChange({ kind: "strokeScale", value })}
                      onPaletteChange={(value) => onChange({ kind: "strokePalette", value })}
                    />
                  ) : null}

                  <RangeControl
                    label="Espessura"
                    value={style.strokeWidth}
                    minimum={sectors ? 0.1 : 0}
                    maximum={sectors ? 10 : 100}
                    step={0.1}
                    suffix=" px"
                    onCommit={(value) => onChange({ kind: "strokeWidth", value })}
                  />

                  {sectors ? (
                    <ThinStroke
                      width={style.strokeWidth}
                      onChange={(value) => onChange({kind: "strokeWidth", value})}
                    />
                  ) : null}
                  {layer.type === "geojson" || sectors ? (
                    <RangeControl
                      label="Opacidade do contorno"
                      value={opacityToPercent(style.strokeOpacity)}
                      minimum={0}
                      maximum={100}
                      step={1}
                      suffix="%"
                      onCommit={(value) =>
                        onChange({ kind: "strokeOpacity", value: percentToOpacity(value) })
                      }
                    />
                  ) : null}
                </>
              ) : null}
            </section>
          ) : null}
        </div>
      </details>

      {dimensionAvailable ? (
        <details className="maono-detail-section">
          <summary>
            <span>
              <strong>Dimensão e agrupamento</strong>
            </span>
            <LayerPanelIcon name="chevron-down" className="maono-detail-section__chevron" />
          </summary>
          <div className="maono-detail-section__content">
            {compatibility.radius ? (
              <section className="maono-style-subsection">
                <header><strong>Tamanho dos pontos</strong></header>
                <label className="maono-style-field">
                  <span>Raio orientado por campo</span>
                  <MaonoSelect
                    value={style.radiusField ?? ""}
                    onChange={(event) =>
                      onChange({
                        kind: "radiusField",
                        value: event.target.value || null,
                      })
                    }
                  >
                    <option value="">Raio fixo</option>
                    {numericFields.map((field) => (
                      <option key={field.name} value={field.name}>
                        {field.name}
                      </option>
                    ))}
                  </MaonoSelect>
                </label>

                {style.radiusField && compatibility.radiusRange ? (
                  <div className="maono-style-range-pair">
                    <RangeControl
                      label="Raio mínimo"
                      value={style.radiusRange?.[0] ?? 0}
                      minimum={0}
                      maximum={500}
                      step={0.1}
                      suffix=" px"
                      onCommit={(minimum) =>
                        onChange({
                          kind: "radiusRange",
                          value: [
                            minimum,
                            Math.max(minimum, style.radiusRange?.[1] ?? 50),
                          ],
                        })
                      }
                    />
                    <RangeControl
                      label="Raio máximo"
                      value={style.radiusRange?.[1] ?? 50}
                      minimum={0}
                      maximum={500}
                      step={0.1}
                      suffix=" px"
                      onCommit={(maximum) =>
                        onChange({
                          kind: "radiusRange",
                          value: [
                            Math.min(maximum, style.radiusRange?.[0] ?? 0),
                            maximum,
                          ],
                        })
                      }
                    />
                  </div>
                ) : (
                  <RangeControl
                    label={layer.type === "geojson" ? "Raio de pontos GeoJSON" : "Raio do ponto"}
                    value={style.pointRadius ?? 10}
                    minimum={0}
                    maximum={100}
                    step={0.1}
                    suffix=" px"
                    onCommit={(value) => onChange({ kind: "pointRadius", value })}
                  />
                )}
              </section>
            ) : null}

            {compatibility.clusterRadius ? (
              <section className="maono-style-subsection">
                <header><strong>Dimensão do cluster nativo</strong></header>
                <RangeControl
                  label="Raio de agregação"
                  value={style.clusterRadius ?? 40}
                  minimum={1}
                  maximum={500}
                  step={0.1}
                  suffix=" px"
                  onCommit={(value) => onChange({ kind: "clusterRadius", value })}
                />
              </section>
            ) : null}

            {compatibility.heatmapRadius ? (
              <section className="maono-style-subsection">
                <header><strong>Dimensão do mapa de calor</strong></header>
                <RangeControl
                  label="Raio do mapa de calor"
                  value={style.heatmapRadius ?? 20}
                  minimum={0}
                  maximum={100}
                  step={0.1}
                  suffix=" px"
                  onCommit={(value) => onChange({ kind: "heatmapRadius", value })}
                />
              </section>
            ) : null}

            {dimensionAddon}
          </div>
        </details>
      ) : null}

      {!sectors ? <details className="maono-detail-section">
        <summary>
          <span>
            <strong>Avançado</strong>
          </span>
          <LayerPanelIcon name="chevron-down" className="maono-detail-section__chevron" />
        </summary>
        <div className="maono-detail-section__content">
          <div className="maono-panel-hint-field">
            <label className="maono-style-field">
              <span>Camadas de dados</span>
              <MaonoSelect
                value={normalizedLayerBlending}
                onChange={(event) => {
                  if (isLayerBlendingMode(event.target.value)) {
                    onChange({ kind: "layerBlending", value: event.target.value });
                  }
                }}
              >
                {LAYER_BLENDING_MODES.map((mode) => (
                  <option key={mode} value={mode}>
                    {LAYER_BLENDING_LABELS[mode]}
                  </option>
                ))}
              </MaonoSelect>
            </label>
            <PanelHint label="Sobre os modos de composição">
              {"Estes modos são globais e afetam a composição de todas as camadas."}
            </PanelHint>
          </div>

          <label className="maono-style-field">
            <span>Overlays sobre o mapa-base</span>
            <MaonoSelect
              value={normalizedOverlayBlending}
              onChange={(event) => {
                if (isOverlayBlendingMode(event.target.value)) {
                  onChange({ kind: "overlayBlending", value: event.target.value });
                }
              }}
            >
              {OVERLAY_BLENDING_MODES.map((mode) => (
                <option key={mode} value={mode}>
                  {OVERLAY_BLENDING_LABELS[mode]}
                </option>
              ))}
            </MaonoSelect>
          </label>

        </div>
      </details> : null}

      <span className="maono-style-palette-catalog" hidden>
        {MAONO_LAYER_PALETTES.length} paletas Maõno disponíveis
      </span>
    </div>
  );
}
