import type { Territory } from "./territory-selection.ts";
import { SelectionError } from "./territory-selection.ts";
import { readSectorHistogram, readSectorPage, type SectorHistogram } from "./sector-readings.ts";

// Only one live selection owns these reads. The token never becomes a React key,
// dataset property or part of a persistent cache. A component may cancel its own
// request without cancelling the other panel or the map.
export function bindReadings(slug: string, value: Territory, owner: AbortSignal,
  invalidate: (error: SelectionError) => void) {
  const histograms = new Map<string, SectorHistogram>();
  owner.addEventListener("abort", () => histograms.clear(), { once: true });
  async function read<T>(component: AbortSignal, run: (signal: AbortSignal) => Promise<T>) {
    owner.throwIfAborted();
    component.throwIfAborted();
    const live = AbortSignal.any([owner, component]);
    function check() {
      live.throwIfAborted();
      if (Date.now() >= value.expiresAt) throw new SelectionError("stale");
    }
    try {
      check();
      const result = await run(live);
      check();
      return result;
    } catch (error) {
      owner.throwIfAborted();
      component.throwIfAborted();
      // A transient failure has its own inline retry. Only the selection owner
      // can resolve expiry or loss of access, once for all concurrent consumers.
      if (error instanceof SelectionError && error.issue !== "failed" && error.issue !== "busy") {
        invalidate(error);
      }
      throw error;
    }
  }
  return {
    page: (offset: number, signal: AbortSignal) =>
      read(signal, live => readSectorPage(slug, value, offset, live)),
    async histogram(field: string, signal: AbortSignal) {
      const data = await read(signal, async live =>
        histograms.get(field) ?? await readSectorHistogram(slug, value, field, live));
      owner.throwIfAborted();
      signal.throwIfAborted();
      histograms.set(field, data);
      return data;
    },
  };
}
