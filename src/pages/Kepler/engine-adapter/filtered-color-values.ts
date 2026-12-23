import { timeToUnixMilli } from "@kepler.gl/utils";

import { createDatasetTableReader } from "./dataset-table-reader.ts";
import {
  compileOtherDatasetFilters,
  rowPassesHistogramRules,
  toFiniteHistogramValue,
} from "./filter-rule-evaluator.ts";
import {
  collectionToArray,
  filterTypeForFieldType,
  findRawDataset,
  readValue,
} from "./selectors.ts";

// Keep only the last selection for each backing table. Camera changes and
// copies of a KeplerTable share the same dataContainer and underlying rows.
type Selection = { key: string; values: Map<number, readonly number[]> };
const cache = new WeakMap<object, Selection>();
const identities = new WeakMap<object, number>();
let nextId = 0;

function identity(value: unknown) {
  if (!value || (typeof value !== "object" && typeof value !== "function")) return 0;
  let id = identities.get(value);
  if (!id) {
    id = ++nextId;
    identities.set(value, id);
  }
  return id;
}

function fieldType(field: unknown) {
  return readValue(field, "type") ?? readValue(field, "dataType") ?? readValue(field, "analyzerType");
}

function mappedValues(field: unknown) {
  return readValue(readValue(field, "filterProps"), "mappedValue");
}

// The evaluator's attribute signature deliberately omits polygons and mapped
// time columns. Include the live geometry and its native position sources
// before reusing a sorted series, without serializing any row-sized arrays.
function spatialKey(filters: unknown[], layers: unknown, datasetId: string) {
  const ids = new Set<unknown>();
  const shapes = [];
  for (const filter of filters) {
    if (readValue(filter, "type") !== "polygon" || readValue(filter, "enabled") === false) continue;
    const dataId = readValue(filter, "dataId");
    if (dataId !== datasetId && !collectionToArray(dataId).includes(datasetId)) continue;
    const layerId = readValue(filter, "layerId");
    const targets = typeof layerId === "string" ? [layerId] : collectionToArray(layerId);
    for (const id of targets) ids.add(id);
    const feature = readValue(filter, "value");
    shapes.push([targets, feature.geometry, feature.properties?.shape, feature.properties?.bbox]);
  }
  if (!shapes.length) return null;
  const sources = collectionToArray(layers)
    .filter(layer => ids.has(layer.id) && layer.config?.dataId === datasetId)
    .map(layer => [
      layer.id, layer.type, layer.config.columnMode, layer.config.columns,
      identity(layer.getPositionAccessor), identity(layer.isInPolygon),
      identity(layer.centroids), identity(layer.dataToFeature?.centroids),
    ]);
  return [shapes, sources];
}

/**
 * Exact ordered observations for numeric color scales, retaining duplicates.
 * [] means a valid empty selection, null means the native scale must be kept.
 */
export function filteredColorValues(
  visState: unknown,
  datasetId: string,
  fieldName: string,
): readonly number[] | null {
  const dataset = findRawDataset({ keplerGl: { map: { visState } } }, datasetId);
  if (!dataset) return null;
  const container = readValue(dataset, "dataContainer");
  const owner = typeof container?.valueAt === "function" ? container : readValue(dataset, "allData");
  if (!owner || typeof owner !== "object") return null;

  const reader = createDatasetTableReader(dataset);
  const column = reader.fieldIndex(fieldName);
  if (column < 0) return null;
  const fields = collectionToArray(readValue(dataset, "fields") ?? readValue(readValue(dataset, "data"), "fields"));
  const field = fields[column];
  const type = fieldType(field);
  const kind = filterTypeForFieldType(type);
  const temporal = kind === "timeRange";
  if (type && !temporal && kind !== "range" && !/^(numeric|u?int(8|16|32|64))$/i.test(type)) return null;

  const filters = collectionToArray(readValue(visState, "filters"));
  const layers = readValue(visState, "layers");
  // Unlike a field histogram, color includes the field's own active range.
  const compiled = compileOtherDatasetFilters(filters, datasetId, -1, reader, { dataset, layers });
  if (compiled.unsupported) return null;
  const indexes = readValue(dataset, "allIndexes");
  const key = JSON.stringify([
    compiled.signature, reader.rowCount, identity(container?.valueAt), identity(indexes), indexes?.length,
    fields.map(f => [readValue(f, "name"), fieldType(f), readValue(f, "format"), identity(mappedValues(f))]),
    compiled.cacheable ? null : spatialKey(filters, layers, datasetId),
  ]);
  let selection = cache.get(owner);
  if (selection?.key === key) {
    const cached = selection.values.get(column);
    if (cached) return cached;
  } else {
    selection = { key, values: new Map() };
    cache.set(owner, selection);
  }

  const mapped = temporal && mappedValues(field);
  const format = temporal && readValue(field, "format");
  const values: number[] = [];
  try {
    for (const index of reader.allIndexes) {
      if (!rowPassesHistogramRules(reader, index, compiled.rules)) {
        if (compiled.unsupported) return null;
        continue;
      }
      const raw = mapped ? mapped[index] : reader.valueAt(index, column);
      const value = !mapped && format && (typeof raw === "string" || typeof raw === "number")
        ? timeToUnixMilli(raw, format) : toFiniteHistogramValue(raw, temporal);
      if (value !== null && Number.isFinite(value)) values.push(value);
    }
  } catch {
    // A failed table read must not turn a partial series into a color domain.
    return null;
  }
  values.sort((a, b) => a - b);
  selection.values.set(column, Object.freeze(values));
  return values;
}
