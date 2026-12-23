import { timeToUnixMilli } from "@kepler.gl/utils";
import { createDatasetTableReader } from "./dataset-table-reader.ts";
import {
  compileOtherDatasetFilters,
  rowPassesHistogramRules,
  toFiniteHistogramValue,
} from "./filter-rule-evaluator.ts";
import { buildAdaptiveHistogram } from "./histogram-strategies.ts";
import type { MapSmartHistogram } from "./histogram-types.ts";
import {
  collectionToArray,
  findRawDataset,
  normalizeKeplerFilters,
  readValue,
  selectKeplerVisState,
} from "./selectors.ts";

const MAX_CACHE_ENTRIES_PER_DATASET = 32;

const datasetCache = new WeakMap<object, Map<string, MapSmartHistogram>>();

function values(value: unknown): unknown[] {
  const array = collectionToArray<unknown>(value);
  if (array.length) return array;
  return value == null ? [] : [value];
}

function firstString(value: unknown) {
  const normalized = String(values(value)[0] ?? "").trim();
  return normalized || null;
}

function numericDomain(value: unknown): [number, number] | null {
  const pair = values(value).slice(0, 2).map(Number);
  return pair.length === 2 &&
    pair.every(Number.isFinite) &&
    pair[1] >= pair[0]
    ? [pair[0], pair[1]]
    : null;
}

function fallbackHistogram(
  rawFilters: unknown,
  filterIndex: number,
  domain: [number, number] | null,
  temporal: boolean,
  reason: string,
): MapSmartHistogram {
  const normalized = normalizeKeplerFilters(rawFilters)[filterIndex];
  const bins = normalized?.histogram ?? [];
  return {
    bins,
    originalDomain: domain,
    displayDomain: domain,
    observedDomain: null,
    observedCount: bins.reduce((total, bin) => total + bin.count, 0),
    scannedRowCount: 0,
    sampleSize: null,
    strategy: bins.length ? "native" : temporal ? "calendar" : "sturges",
    quality: bins.length ? "fallback" : "exact",
    source: bins.length ? "kepler-native" : "empty",
    axisScale: temporal ? "time" : "linear",
    fallbackReason: reason,
  };
}

function cacheForDataset(dataset: object) {
  let cache = datasetCache.get(dataset);
  if (!cache) {
    cache = new Map<string, MapSmartHistogram>();
    datasetCache.set(dataset, cache);
  }
  return cache;
}

function remember(
  dataset: object,
  key: string,
  histogram: MapSmartHistogram,
) {
  const cache = cacheForDataset(dataset);
  if (cache.has(key)) cache.delete(key);
  cache.set(key, histogram);
  while (cache.size > MAX_CACHE_ENTRIES_PER_DATASET) {
    const oldest = cache.keys().next().value as string | undefined;
    if (!oldest) break;
    cache.delete(oldest);
  }
  return histogram;
}

function cacheIdentity(dataset: object) {
  const dataContainer = readValue(dataset, "dataContainer");
  return dataContainer && typeof dataContainer === "object"
    ? (dataContainer as object)
    : dataset;
}

export function buildSmartFilterHistogram(
  rootState: unknown,
  filterIndex: number,
): MapSmartHistogram {
  const visState = selectKeplerVisState(rootState);
  const rawFilters = readValue(visState, "filters");
  const rawFilter = collectionToArray<unknown>(rawFilters)[filterIndex];
  const type = String(readValue(rawFilter, "type") ?? "");
  const temporal = type === "timeRange";
  const domain = numericDomain(readValue(rawFilter, "domain"));

  if (!rawFilter || (type !== "range" && type !== "timeRange")) {
    return fallbackHistogram(
      rawFilters,
      filterIndex,
      domain,
      temporal,
      "O filtro não é numérico ou temporal.",
    );
  }

  const datasetId = firstString(readValue(rawFilter, "dataId"));
  const fieldName = firstString(readValue(rawFilter, "name"));
  if (!datasetId || !fieldName) {
    return fallbackHistogram(
      rawFilters,
      filterIndex,
      domain,
      temporal,
      "O filtro ainda não possui dataset e propriedade válidos.",
    );
  }

  const dataset = findRawDataset(rootState, datasetId);
  if (!dataset || typeof dataset !== "object") {
    return fallbackHistogram(
      rawFilters,
      filterIndex,
      domain,
      temporal,
      "O dataset do filtro não está disponível.",
    );
  }

  const reader = createDatasetTableReader(dataset);
  const columnIndex = reader.fieldIndex(fieldName);
  if (columnIndex < 0) {
    return fallbackHistogram(
      rawFilters,
      filterIndex,
      domain,
      temporal,
      "A propriedade do filtro não foi encontrada no dataset.",
    );
  }

  const compiled = compileOtherDatasetFilters(
    rawFilters,
    datasetId,
    filterIndex,
    reader,
    { dataset, layers: readValue(visState, "layers") },
  );
  const incompatible = () => fallbackHistogram(rawFilters, filterIndex, domain, temporal,
    "Um filtro desta base exige o histograma nativo. A escala pode abranger a base inteira.");
  if (compiled.unsupported) return incompatible();

  // Kepler may have normalized the original text column (including local
  // date formats) to milliseconds already. Use the same instants as the map.
  const field = temporal ? collectionToArray(readValue(dataset, "fields"))[columnIndex] : null;
  const mapped = readValue(readValue(field, "filterProps"), "mappedValue");
  const format = readValue(field, "format");
  const cacheKey = JSON.stringify([
    datasetId,
    fieldName,
    columnIndex,
    type,
    format,
    domain,
    reader.rowCount,
    readValue(dataset, "allIndexes")?.length,
    compiled.signature,
  ]);
  const owner = mapped && typeof mapped === "object" ? mapped : cacheIdentity(dataset);
  const cached = compiled.cacheable && cacheForDataset(owner).get(cacheKey);
  if (cached) return cached;

  // A small category can fall entirely between sample positions. Scan every
  // eligible row and exclude only the rule being edited, even for large files.
  const histogramValues: number[] = [];
  const indexes = reader.allIndexes;
  for (const rowIndex of indexes) {
    if (!rowPassesHistogramRules(reader, rowIndex, compiled.rules)) continue;
    const raw = mapped ? mapped[rowIndex] : reader.valueAt(rowIndex, columnIndex);
    const numeric = !mapped && format && (typeof raw === "string" || typeof raw === "number")
      ? timeToUnixMilli(raw, format) : toFiniteHistogramValue(raw, temporal);
    if (numeric !== null && Number.isFinite(numeric)) histogramValues.push(numeric);
  }
  if (compiled.unsupported) return incompatible();

  const adaptive = buildAdaptiveHistogram(histogramValues, domain, temporal);
  const histogram: MapSmartHistogram = {
    bins: adaptive.bins,
    originalDomain: domain,
    displayDomain: adaptive.displayDomain,
    observedDomain: adaptive.observedDomain,
    observedCount: histogramValues.length,
    scannedRowCount: indexes.length,
    sampleSize: null,
    strategy: adaptive.strategy,
    quality: "exact",
    source: adaptive.bins.length ? "smart" : "empty",
    axisScale: adaptive.axisScale,
    fallbackReason: null,
  };

  return compiled.cacheable ? remember(owner, cacheKey, histogram) : histogram;
}
