import type { VisState } from "@kepler.gl/schemas";
import type { Layer } from "@kepler.gl/layers";
import { hexToRgb } from "@kepler.gl/utils";
import {
  bindColorView, buildColorClasses, colorHex, colorStatistics, MISSING_COLOR,
  type ColorResult, type ColorStatistics, type ColorView,
} from "../engine-adapter/color-classes.ts";
import { filteredColorValues } from "../engine-adapter/filtered-color-values.ts";
import { libraryColorSelection, type LibraryColorSelection } from "../engine-adapter/library-color-source.ts";

const channels = [
  { field: "colorField", scale: "colorScale", domain: "colorDomain", range: "colorRange" },
  { field: "strokeColorField", scale: "strokeColorScale", domain: "strokeColorDomain", range: "strokeColorRange" },
] as const;

// Kepler exposes stroke channels only on the concrete point / geometry
// configurations, although their visualChannels are present on base Layer.
type ThematicConfig = Layer["config"] & {
  strokeColorField?: {name: string; type?: string} | null;
  strokeColorDomain?: number[];
  strokeColorScale?: string;
};

type RuntimeScale = {
  key: string;
  source: object;
  domain: number[];
  spec: ColorResult | null;
  accessor: (value: unknown) => number[];
};

const scales = new WeakMap<object, RuntimeScale>();
const formatted = new WeakMap<object, RuntimeScale[]>();
const missing = hexToRgb(MISSING_COLOR);

function makeScale(key: string, source: object, stats: ColorStatistics | null, field: string,
  integer: boolean, colors: string[], reversed: boolean, quintile: boolean, stroke: boolean,
  library?: LibraryColorSelection): RuntimeScale {
  const info = library?.fields.get(field);
  const title = info?.title || field;
  const spec = stats && buildColorClasses({ stats, field, integer, colors, reversed,
    title: stroke ? "Contorno · " + title : title, unit: info?.unit,
    method: quintile ? "quintile" : "equal" });
  // Deck watches this domain by reference. Keep project palettes and the
  // original field's filter domain intact even for constants and ties.
  const domain = !spec ? [] : quintile ? [spec.min, ...stats!.cuts, spec.max] : [spec.min, spec.max];
  let view: ColorView = {message: library?.state === "loading" ? "Aguardando os dados do recorte…"
    : library?.state === "error" || (library && !info) ? "Escala indisponível para " + title + "."
    : "Nenhum valor válido para " + title + " no recorte."};
  if (spec) {
    const {index, color, ...legend} = spec;
    // Remove runtime accessors from the serializable legend.
    void index; void color;
    view = {legend};
  }
  bindColorView(domain, view);
  const swatches = spec?.bins.map(b => hexToRgb(b.color)) ?? [];
  const accessor = (value: unknown) => {
    if (!spec || value == null || typeof value === "boolean" || (typeof value === "string" && !value.trim())) return missing;
    return swatches[spec.index(Number(value))] ?? missing;
  };
  const scale = {key, source, domain, spec, accessor};
  scales.set(domain, scale);
  return scale;
}

// Use the layer's own formatters for row access, especially the two GeoJSON
// modes and Arrow. Only the scale lookup changes, never picking or filtering.
function formatColors(layer: Layer, vis: VisState, data: Record<string, unknown>, applied: RuntimeScale[]) {
  const renderer: Layer = Object.create(layer);
  renderer.getColorScale = (name, domain, range) => {
    const match = scales.get(domain);
    return match ? match.accessor as unknown as ReturnType<Layer["getColorScale"]>
      : layer.getColorScale(name, domain, range);
  };
  renderer.getEncodedChannelValue = (scale, row, field, nullValue, getValue) =>
    layer.getEncodedChannelValue(scale, row, field,
      applied.some(item => item.accessor === scale) ? [...missing, 255] : nullValue, getValue);
  const output = renderer.formatLayerData(vis.datasets, data, vis.animationConfig) as Record<string, unknown>;
  const updated = {...data};
  for (const channel of Object.values(layer.visualChannels)) {
    const { accessor, domain } = channel;
    if (accessor && applied.some(item => Reflect.get(layer.config, domain) === item.domain) &&
        typeof output[accessor] === "function") {
      updated[accessor] = output[accessor];
    }
  }
  formatted.set(updated, applied);
  return updated;
}

type MapState = {visState: VisState};

export function reconcileFilteredColors<T extends MapState>(state: T, previous?: MapState): T {
  const vis = state.visState;
  const old = previous?.visState;
  if (!vis?.layers?.length || (old && old.datasets === vis.datasets && old.filters === vis.filters &&
    old.layers === vis.layers && old.layerData === vis.layerData)) return state;
  let result: VisState | undefined;

  vis.layers.forEach((layer, index) => {
    const cfg = layer.config as ThematicConfig;
    const id = cfg?.dataId;
    const data = vis.layerData[index];
    // MVT uses authorized summary statistics. Aggregate domains are produced
    // by Deck after binning, and heatmaps use a continuous intensity ramp.
    if (!id || !data || !vis.datasets[id] || !layer.isValid ||
        ["rasterTile","heatmap","grid","hexagon","cluster","wms"].includes(layer.type ?? "")) return;
    const library = libraryColorSelection(vis.datasets[id], id);
    if (layer.type === "vectorTile" && !library) return;
    const applied: RuntimeScale[] = [];
    const config = {...cfg};
    for (const channel of channels) {
      const field = cfg[channel.field];
      const name = field?.name;
      const method = cfg[channel.scale];
      const palette = cfg.visConfig[channel.range];
      if (!name || (method !== "quantize" && method !== "quantile") || !Array.isArray(palette?.colors) ||
          !Object.values(layer.visualChannels).some(v => v.field === channel.field && v.accessor)) continue;
      const colors: string[] = palette.colors.map(colorHex);
      if (colors.length < 2 || colors.some(c => !c)) continue;
      const values = library ? null : filteredColorValues(vis, id, name);
      const source = library ?? values;
      if (!source) continue;
      const key = JSON.stringify([id, channel.field, name, field.type, method, palette.reversed, colors]);
      const currentDomain = cfg[channel.domain];
      const prior = currentDomain && scales.get(currentDomain);
      const scale = prior?.key === key && prior.source === source ? prior
        : makeScale(key, source, values ? colorStatistics(values) :
          library?.state === "ready" ? library.fields.get(name)?.stats ?? null : null,
          name, field.type === "integer", colors, Boolean(palette.reversed),
          method === "quantile", channel.field === "strokeColorField", library);
      config[channel.domain] = scale.domain;
      applied.push(scale);
    }
    if (!applied.length) return;
    const before = formatted.get(data);
    if (before?.length === applied.length && before.every((scale, i) => scale === applied[i])) return;
    const next: Layer = Object.assign(Object.create(Object.getPrototypeOf(layer)), layer, {config});
    if (library && layer.type === "vectorTile") config.visConfig = {...cfg.visConfig, dynamicColor: false};
    const updated = formatColors(next, vis, data, applied);
    result ??= {...vis, layers: vis.layers.slice(), layerData: vis.layerData.slice()};
    result.layers[index] = next;
    result.layerData[index] = updated;
  });
  return result ? {...state, visState: result} : state;
}
