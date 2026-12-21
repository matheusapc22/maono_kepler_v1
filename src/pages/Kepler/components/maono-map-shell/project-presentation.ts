import { IBGE_ID, ibgeRef } from "./ibge-id.ts";

type Dict = Record<string, unknown>;
export type ProjectPresentation = {
  version: 1;
  nativeDatasetId: typeof IBGE_ID;
  layer: Dict;
  index: number;
  tooltip?: unknown[];
  // null means the layer was absent from the view. false means explicitly off.
  split: (boolean | null)[];
};

function check(ok: unknown): asserts ok {
  if (!ok) throw new TypeError("Composição IBGE ausente, ambígua ou incompatível.");
}
function object(value: unknown): value is Dict {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
function record(value: unknown): Dict {
  return object(value) ? value : {};
}
function field(value: unknown) {
  return object(value) ? { name: value.name, type: value.type } : null;
}

// Project the same inputs as the Kepler v1 layer schema. Runtime layer objects
// are mutable. Do not track tiles, field domains, accessors or request metadata.
export function ibgeLayerRevision(value: unknown) {
  const layer = record(value);
  const c = record(layer.config);
  const { dataId, columnMode, label, color, highlightColor, isVisible, visConfig, hidden } = c;
  const columns = Object.fromEntries(Object.entries(record(c.columns))
    .map(([key, column]) => [key, record(column).value]).filter(([, v]) => v));
  const textLabel = Array.isArray(c.textLabel) ? c.textLabel.map(entry => ({
    ...record(entry), field: field(record(entry).field),
  })) : [];
  const visualChannels: Dict = {};
  for (const channel of Object.values(record(layer.visualChannels))) {
    if (!object(channel)) continue;
    if (typeof channel.field === "string") visualChannels[channel.field] = field(c[channel.field]);
    if (typeof channel.scale === "string") visualChannels[channel.scale] = c[channel.scale];
  }
  return {
    id: layer.id, type: layer.type,
    config: { dataId, columnMode, label, color, highlightColor, columns, isVisible, visConfig, hidden, textLabel },
    visualChannels,
  };
}

function layerId(layer: unknown): string {
  check(object(layer) && typeof layer.id === "string" && layer.id && !Object.hasOwn(Object.prototype, layer.id));
  return layer.id;
}
function remoteLayer(layer: unknown) {
  return record(record(layer).config).dataId === IBGE_ID;
}
function uniqueLayer(layers: unknown[]) {
  check(new Set(layers.map(layerId)).size === layers.length);
  const remote = layers.filter(remoteLayer);
  check(remote.length === 1 && object(remote[0]) && remote[0].type === "vectorTile");
  return remote[0];
}
function datasetId(dataset: unknown) {
  const entry = record(dataset);
  const ids = [record(entry.data).id, record(entry.info).id, entry.id].filter(v => v != null);
  check(typeof ids[0] === "string" && ids[0] && new Set(ids).size === 1 && ids[0] !== IBGE_ID);
  return ids[0];
}

// Work on the small, serialized config only. Never clone the CSV/GeoJSON
// payloads. Camera, split viewports, map style and legend stay in that config.
function copyConfig<T>(input: T) {
  check(object(input) && object(input.config) && Array.isArray(input.datasets));
  const datasetIds = new Set(input.datasets.map(datasetId));
  check(datasetIds.size === input.datasets.length);
  const config = structuredClone(input.config);
  const contents = object(config.config) ? config.config : config;
  const vis = contents.visState;
  check(object(vis) && Array.isArray(vis.layers));
  const layers: unknown[] = vis.layers;
  const order = vis.layerOrder;
  if (order !== undefined) {
    check(Array.isArray(order) && order.length === layers.length && order.every((id, i) => id === layerId(layers[i])));
  }
  // A conventional Kepler filter over the remote table would become orphaned.
  // Confirmed IBGE rules are held exclusively by the reference.
  for (const filter of Array.isArray(vis.filters) ? vis.filters : []) {
    const id = record(filter).dataId;
    check(id !== IBGE_ID && !(Array.isArray(id) && id.includes(IBGE_ID)));
  }
  const tooltip = record(record(vis.interactionConfig).tooltip);
  const fields = record(tooltip.config ?? tooltip).fieldsToShow;
  check(fields === undefined || object(fields));
  const views = vis.splitMaps ?? [];
  check(Array.isArray(views));
  const split = views.map(view => {
    check(object(view) && object(view.layers));
    return view.layers;
  });
  return { saved: { ...input, config } as T, layers, order, datasetIds, fields, split };
}

// The schema selects allowed layer properties. Guard nested free-form style
// options too. Refuse an unexpected runtime payload rather than persist it.
function checkedCopy(value: unknown): ProjectPresentation {
  const copy: unknown = JSON.parse(JSON.stringify(value, (key, item) => {
    check(!/^(?:__proto__|prototype|constructor|metadata|maonoLab|mount|generation|analysis|count|(?:state|snapshot|query)(?:_?id)?|expires.*|.*url.*|.*token|authorization|credentials|headers|tiles?|histograms?|rows|allData|response|summary|session.*)$/i.test(key));
    check(typeof item !== "string" || !/^(?:https?:\/\/|data:|blob:|bearer\s)/i.test(item));
    check(typeof item !== "number" || Number.isFinite(item));
    return item;
  }));
  check(object(copy) && copy.version === 1 && copy.nativeDatasetId === IBGE_ID);
  check(Object.keys(copy).every(key => ["version", "nativeDatasetId", "index", "layer", "split", "tooltip"].includes(key)));
  check(typeof copy.index === "number" && Number.isSafeInteger(copy.index) && copy.index >= 0);
  check(Array.isArray(copy.split) && copy.split.every(v => v === null || typeof v === "boolean"));
  check(copy.tooltip === undefined || Array.isArray(copy.tooltip));
  const layer = uniqueLayer([copy.layer]);
  check(Object.keys(layer).every(k => ["id", "type", "config", "visualChannels"].includes(k)));
  check(Object.keys(record(layer.config)).every(k => [
    "dataId", "columnMode", "label", "color", "highlightColor", "columns", "isVisible", "visConfig", "hidden", "textLabel",
  ].includes(k)));
  return copy as ProjectPresentation;
}

// Expects Kepler v1 in either its versioned or flattened envelope. The caller
// has already withheld the remote table; saved layers follow rendering order.
export function splitProjectPresentation<T>(saved: T) {
  return separate(copyConfig(saved));
}

function separate<T>(copy: ReturnType<typeof copyConfig<T>>) {
  const { saved: local, layers, order, fields, split } = copy;
  const layer = uniqueLayer(layers);
  const id = layerId(layer);
  const index = layers.indexOf(layer);
  const presentation = checkedCopy({
    version: 1, nativeDatasetId: IBGE_ID, index, layer,
    tooltip: fields?.[IBGE_ID],
    split: split.map(view => Object.hasOwn(view, id) ? view[id] : null),
  });
  layers.splice(index, 1);
  if (Array.isArray(order)) order.splice(index, 1);
  if (fields) delete fields[IBGE_ID];
  for (const view of split) delete view[id];
  return { local, presentation };
}

// Kepler represents a missing split slot as false for visible layers and
// vice versa for hidden ones. Preserve the distinction only for the exact
// immutable view restored here. A user toggle replaces the view's layers.
const restoredSlots = new WeakMap<object, { id: string; slot: false | null }>();
export function rememberSplitSlots(views: readonly { layers: object }[] | undefined,
  id: string, slots: readonly (boolean | null)[]) {
  views?.forEach(({ layers }, index) => {
    const slot = slots[index];
    if (slot === null && record(layers)[id] === false || slot === false && !Object.hasOwn(layers, id)) {
      restoredSlots.set(layers, { id, slot });
    }
  });
}

// Only call for a confirmed source. Keep the actual layer instances so that
// Kepler's serializer handles visual channels and layer ordering as usual.
export function saveProjectPresentation<M, T>(mapState: M, save: (state: M) => T) {
  const vis = record(record(mapState).visState);
  check(object(vis.datasets) && Array.isArray(vis.layers) && Array.isArray(vis.layerOrder));
  const datasets = { ...vis.datasets };
  const remote = datasets[IBGE_ID];
  check(ibgeRef(remote) && (record(remote).id ?? IBGE_ID) === IBGE_ID);
  delete datasets[IBGE_ID];
  for (const [id, dataset] of Object.entries(datasets)) {
    check(!ibgeRef(dataset) && (record(dataset).id ?? id) === id);
  }
  const id = layerId(uniqueLayer(vis.layers));
  const order = vis.layerOrder;
  check(order.length === vis.layers.length && new Set(order).size === order.length && order.includes(id));
  const copy = copyConfig(save({ ...mapState, visState: { ...vis, datasets } }));
  // Kepler skips layers it considers incomplete. In a mixed composition a
  // missing local layer would shift the remote index, so refuse a partial save.
  const ids = Object.keys(datasets);
  check(copy.datasetIds.size === ids.length && ids.every(key => copy.datasetIds.has(key)));
  check(copy.layers.length === order.length && copy.layers.every((layer, i) => layerId(layer) === order[i]));
  check(remoteLayer(copy.layers[order.indexOf(id)]));
  if (Array.isArray(vis.splitMaps)) {
    const views = vis.splitMaps;
    copy.split.forEach((view, index) => {
      const slot = restoredSlots.get(views[index]?.layers);
      if (slot?.id !== id || view[id]) return;
      if (slot.slot === null) delete view[id];
      else view[id] = false;
    });
  }
  return separate(copy);
}

// Inverse for the authorized reopen path. Does not fetch data or grant access.
// Never inject the result into Kepler before binding the authorized dataset.
export function restoreProjectPresentation<T>(local: T, raw: unknown): T {
  const presentation = checkedCopy(raw);
  const { saved, layers, order, fields, split } = copyConfig(local);
  const { index, layer, tooltip } = presentation;
  const id = layerId(layer);
  check(new Set(layers.map(layerId)).size === layers.length && layers.every(v => !remoteLayer(v) && layerId(v) !== id));
  check(index <= layers.length && split.length === presentation.split.length && !Object.hasOwn(fields ?? {}, IBGE_ID));
  layers.splice(index, 0, layer);
  if (Array.isArray(order)) order.splice(index, 0, id);
  if (tooltip !== undefined) {
    check(fields);
    fields[IBGE_ID] = tooltip;
  }
  split.forEach((view, i) => {
    check(!Object.hasOwn(view, id));
    const enabled = presentation.split[i];
    if (enabled !== null) view[id] = enabled;
  });
  return saved;
}
