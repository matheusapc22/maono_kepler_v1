import { useContext, useEffect, useState } from "react";
import type { MaonoFilterSnapshot } from "../../../integration/keplerBridge.ts";
import { AddDataDockContext } from "../../maono-map-shell/AddDataDockContext";
import type { SectorHistogram } from "../../maono-map-shell/sector-readings";
import { numberPair } from "./filter-utils.ts";

type Result = {
  source: object;
  field: string;
  attempt: number;
  data: SectorHistogram | null;
};

// The selection owns the cache and authorization. This editor only owns its
// subscription to one field, including its retry and its cancellation.
export function useSectorHistogram(filter: MaonoFilterSnapshot) {
  const readings = useContext(AddDataDockContext)?.selection.readings;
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
      let data: SectorHistogram | null;
      try {
        data = await readings.histogram(field, signal);
      } catch {
        data = null;
      }
      if (!signal.aborted) setResult({ source: readings, field, attempt, data });
    });
    return () => request.abort();
  }, [readings, field, attempt]);

  // Guard during render as well as cleanup. No old bars, even on the first
  // frame after a new selection, retry or loss of access.
  const data = result && result.source === readings && result.field === field && result.attempt === attempt
    ? result.data : undefined;
  const state = !readings ? "waiting" : data === undefined ? "loading" : data === null ? "error" : "ready";
  return {
    source: "sectors" as const,
    field,
    label: filter.label,
    integer: filter.fieldType === "integer",
    state,
    retry: () => setAttempt(n => n + 1),
    axisScale: "linear" as const,
    originalDomain: numberPair(filter.domain, filter.domain),
    displayDomain: null,
    observedCount: data?.total ?? 0,
    bins: data?.bins.map(({ min, max, count }) => ({ start: min, end: max, count })) ?? [],
  };
}

export type SectorPlot = ReturnType<typeof useSectorHistogram>;
