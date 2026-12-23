import { useContext, useEffect, useState } from "react";
import type { MaonoFilterSnapshot } from "../../../integration/keplerBridge.ts";
import { AddDataDockContext } from "../../maono-map-shell/AddDataDockContext";
import type { LibraryDistribution, LibraryHistogramReader } from "../../../engine-adapter/histogram-types.ts";
import { numberPair } from "./filter-utils.ts";

type Result = {
  source: object;
  dataset: string | null;
  field: string;
  attempt: number;
  data: LibraryDistribution | null;
};

function datasetId({ dataId }: MaonoFilterSnapshot) {
  return Array.isArray(dataId) ? (dataId.length === 1 ? dataId[0] : null) : dataId;
}

export function useLibraryReader(filter: MaonoFilterSnapshot) {
  const context = useContext(AddDataDockContext);
  const id = datasetId(filter);
  const reader = id ? context?.histogramReaders?.get(id) : undefined;
  // A remote filter must never borrow a different dataset's rows.
  return reader === undefined && filter.index < 0 ? null : reader;
}

function validDistribution(data: LibraryDistribution) {
  if (!Number.isSafeInteger(data.total) || data.total < 0 || !Array.isArray(data.bins)) return false;
  const { bins } = data;
  if (!bins.length) return data.total === 0;
  const width = bins[0].max - bins[0].min;
  let sum = 0;
  for (let i = 0; i < bins.length; i++) {
    const { min, max, count } = bins[i];
    if (!Number.isFinite(min) || !Number.isFinite(max) || !Number.isSafeInteger(count) || count < 0 ||
        (bins.length === 1 ? min !== max : min >= max) ||
        (i > 0 && (min !== bins[i - 1].max ||
          Math.abs(max - (min + width)) > 1e-12 * Math.max(1, Math.abs(max), Math.abs(min))))) return false;
    sum += count;
  }
  return sum === data.total && bins[0].count > 0 && bins[bins.length - 1].count > 0;
}

// The selection owns the cache and authorization. This editor only owns its
// subscription to one field, including its retry and its cancellation.
export function useLibraryHistogram(filter: MaonoFilterSnapshot, readings: LibraryHistogramReader | null) {
  const dataset = datasetId(filter);
  const field = filter.fieldNames[0];
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<Result | null>(null);

  useEffect(() => {
    if (!readings) return;
    const request = new AbortController();
    const { signal } = request;
    // Ignore a transient mount, including React's development effect replay.
    queueMicrotask(async () => {
      if (signal.aborted) return;
      let data: LibraryDistribution | null;
      try {
        data = await readings.histogram(field, signal);
        if (!validDistribution(data)) data = null;
      } catch {
        data = null;
      }
      if (!signal.aborted) setResult({ source: readings, dataset, field, attempt, data });
    });
    return () => request.abort();
  }, [readings, dataset, field, attempt]);

  // Guard during render as well as cleanup. No old bars, even on the first
  // frame after a new selection, retry or loss of access.
  const data = result && result.source === readings && result.dataset === dataset && result.field === field && result.attempt === attempt
    ? result.data : undefined;
  const state = !readings ? "waiting" : data === undefined ? "loading" : data === null ? "error" : "ready";
  // The server computes equal-width bins after all predicates except this
  // field's own range. Use the same support for the axis and both controls.
  const bins = data?.bins ?? [];
  const displayDomain: [number, number] | null = bins.length
    ? [bins[0].min, bins[bins.length - 1].max] : null;
  return {
    source: "library" as const,
    unitNames: readings?.unitNames ?? (["registro", "registros"] as const),
    field,
    label: filter.label,
    state,
    retry: () => setAttempt(n => n + 1),
    axisScale: filter.type === "timeRange" ? "time" as const : "linear" as const,
    originalDomain: numberPair(filter.domain, filter.domain),
    displayDomain,
    observedCount: data?.total ?? 0,
    bins: bins.map(({ min, max, count }) => ({ start: min, end: max, count })),
  };
}

export type LibraryPlot = ReturnType<typeof useLibraryHistogram>;
