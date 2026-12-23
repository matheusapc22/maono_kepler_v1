import type { Filter } from "@kepler.gl/types";
import { getFilterFunction, timeToUnixMilli } from "@kepler.gl/utils";
import type { DatasetTableReader } from "./dataset-table-reader.ts";
import { collectionToArray, readValue } from "./selectors.ts";

export type HistogramFilterRule = (reader: DatasetTableReader, rowIndex: number) => boolean;

export type CompiledHistogramRules = {
  rules: HistogramFilterRule[];
  unsupported: boolean;
  cacheable: boolean;
  signature: string;
};

type Context = { dataset: unknown; layers: unknown };

function valueArray(value: unknown): unknown[] {
  if (value == null) return [];
  if (typeof value !== "object") return [value];
  const array = collectionToArray<unknown>(value);
  return array.length || Array.isArray(value) || typeof readValue(value, "toArray") === "function" ||
    Symbol.iterator in value ? array : [value];
}

function finiteNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string" || value.trim() === "") return null;
  const parsed = Number(value.trim());
  return Number.isFinite(parsed) ? parsed : null;
}

function finiteTemporalValue(value: unknown): number | null {
  if (value instanceof Date) return finiteNumber(value.getTime());
  const numeric = finiteNumber(value);
  if (numeric !== null) return numeric;
  if (typeof value === "string" && value.trim()) return finiteNumber(Date.parse(value.trim()));
  return null;
}

export function toFiniteHistogramValue(value: unknown, temporal: boolean) {
  return temporal ? finiteTemporalValue(value) : finiteNumber(value);
}

// The polygon's names are layer labels. Kepler resolves positions through the
// original layer instances and intersects all addressed layers of this dataset.
function spatialRule(filter: unknown, datasetId: string, context?: Context): HistogramFilterRule | null {
  const container = readValue(context?.dataset, "dataContainer");
  const ids = valueArray(readValue(filter, "layerId"));
  const value = readValue(filter, "value");
  const geometry = readValue(value, "geometry");
  if (!container || !ids.length || !["Polygon", "MultiPolygon"].includes(geometry?.type) ||
    !Array.isArray(geometry.coordinates) || !geometry.coordinates.length) return null;

  const layers = collectionToArray(context?.layers).filter(layer =>
    ids.includes(layer.id) && layer.config?.dataId === datasetId);
  // getFilterFunction defaults to true for missing or unrecognized layers.
  // Surface those as unsupported instead of silently presenting a global plot.
  if (!layers.length || layers.some(layer =>
    !["point", "icon", "line", "arc", "hexagonId", "geojson"].includes(layer.type) ||
    typeof layer.getPositionAccessor !== "function" ||
    (layer.type === "geojson" && typeof layer.isInPolygon !== "function"))) return null;

  const predicate = getFilterFunction(null, datasetId,
    { type: "polygon", layerId: ids, value } as Filter, layers, container);
  const row = { index: 0, dataContainer: container };
  return (_reader, index) => {
    row.index = index;
    return predicate(row);
  };
}

export function compileOtherDatasetFilters(
  rawFilters: unknown,
  datasetId: string,
  excludedIndex: number,
  reader: DatasetTableReader,
  context?: Context,
): CompiledHistogramRules {
  const compiled: CompiledHistogramRules = {
    rules: [], unsupported: false, cacheable: true, signature: "",
  };
  const signature: unknown[] = [datasetId];
  const fields = collectionToArray(readValue(context?.dataset, "fields"));
  const spatial: HistogramFilterRule[] = [];
  const unsupported = () => {
    compiled.unsupported = true;
    compiled.cacheable = false;
  };

  collectionToArray<unknown>(rawFilters).forEach((filter, index) => {
    if (index === excludedIndex || readValue(filter, "enabled") === false) return;
    const slot = valueArray(readValue(filter, "dataId")).indexOf(datasetId);
    if (slot < 0) return;

    const type = readValue(filter, "type");
    if (!type) return; // Pending field selection.
    if (type === "polygon") {
      // Both geometry and layer accessors can change with the same dataContainer.
      compiled.cacheable = false;
      try {
        const rule = spatialRule(filter, datasetId, context);
        if (!rule) return unsupported();
        spatial.push(rule);
      } catch {
        unsupported();
      }
      return;
    }
    if (!["range", "timeRange", "select", "multiSelect"].includes(type)) return unsupported();

    const values = valueArray(readValue(filter, "value"));
    if (!values.length) return;
    const name = valueArray(readValue(filter, "name"))[slot];
    const column = valueArray(readValue(filter, "fieldIdx"))[slot];
    const field = typeof column === "number" && Number.isInteger(column) && column >= 0
      ? column : reader.fieldIndex(String(name ?? ""));
    if (field < 0 || field >= reader.fieldNames.length) return unsupported();

    if (type === "range" || type === "timeRange") {
      const temporal = type === "timeRange";
      const convert = temporal ? finiteTemporalValue : finiteNumber;
      const low = convert(values[0]);
      const high = convert(values[1]);
      if (low === null || high === null || values.length !== 2 || low > high) return unsupported();
      const domain = valueArray(readValue(filter, "domain"));
      // A full GPU range still rejects missing cells in Kepler's accessor.
      if (!readValue(filter, "gpu") && low === convert(domain[0]) && high === convert(domain[1])) return;
      const mapped = temporal && readValue(readValue(fields[field], "filterProps"), "mappedValue");
      const format = temporal && readValue(fields[field], "format");
      if (Array.isArray(mapped)) compiled.cacheable = false;
      signature.push([type, field, low, high, format]);
      compiled.rules.push((table, index) => {
        const raw = mapped ? mapped[index] : table.valueAt(index, field);
        const numeric = !mapped && format && (typeof raw === "string" || typeof raw === "number")
          ? timeToUnixMilli(raw, format) : convert(raw);
        return numeric !== null && numeric >= low && numeric <= high;
      });
      return;
    }

    // Kepler compares categorical values strictly. Preserve false and avoid
    // repeatedly traversing every selected category for every row.
    if (values.some(v => v !== null && typeof v !== "string" && typeof v !== "boolean" && !Number.isFinite(v))) return unsupported();
    const selected = new Set(values);
    signature.push([type, field, values]);
    compiled.rules.push((table, index) => selected.has(table.valueAt(index, field)));
  });

  // Run inexpensive attribute filters before invoking layer accessors.
  for (const rule of spatial) {
    compiled.rules.push((table, index) => {
      if (compiled.unsupported) return false;
      try {
        return rule(table, index);
      } catch {
        // The engine checks this flag again after the scan and discards partial results.
        unsupported();
        return false;
      }
    });
  }
  compiled.signature = JSON.stringify(signature);
  return compiled;
}

export function rowPassesHistogramRules(
  reader: DatasetTableReader,
  rowIndex: number,
  rules: readonly HistogramFilterRule[],
) {
  for (const rule of rules) {
    if (!rule(reader, rowIndex)) return false;
  }
  return true;
}
