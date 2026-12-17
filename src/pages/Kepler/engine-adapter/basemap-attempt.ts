import type { BaseMapStyle } from "@kepler.gl/types";

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

class BasemapHttpError extends Error {
  readonly status: number;

  constructor(status: number) {
    super("BASEMAP_HTTP_ERROR");
    this.status = status;
  }
}

export async function loadBasemapStyle(
  entry: BaseMapStyle,
  url: string | null,
  signal: AbortSignal,
): Promise<BaseMapStyle> {
  if (entry.style) return entry;
  if (!url) throw new Error("BASEMAP_URL_MISSING");
  const response = await fetch(url, { signal });
  if (!response.ok) throw new BasemapHttpError(response.status);
  const style: unknown = await response.json();
  if (
    !isRecord(style) || style.version !== 8 || !isRecord(style.sources) ||
    !Array.isArray(style.layers) ||
    !style.layers.every(layer => isRecord(layer) && typeof layer.id === "string" &&
      (typeof layer.type === "string" || typeof layer.ref === "string"))
  ) {
    throw new Error("BASEMAP_STYLE_INVALID");
  }
  return { ...entry, style };
}

type BasemapAttempt = {
  load: (signal: AbortSignal) => Promise<BaseMapStyle>;
  prepareFrame: (entry: BaseMapStyle, fail: () => void) => () => boolean;
  commit: (entry: BaseMapStyle) => void;
  failed: (failure: {
    phase: "download" | "render";
    code: "BASEMAP_TIMEOUT" | "BASEMAP_FAILED";
    httpStatus?: number;
  }) => void;
};

/** One deadline covers both the style document and its first rendered frame.
 * Cancellation also fences late JSON, renderer callbacks and superseded taps. */
export function startBasemapAttempt(
  { load, prepareFrame, commit, failed }: BasemapAttempt,
  timeoutMs = 20_000,
) {
  const controller = new AbortController();
  const { signal } = controller;
  let frame = 0;
  let rendering = false;
  const timer = setTimeout(() => fail(undefined, true), timeoutMs);

  function cancel() {
    if (signal.aborted) return;
    clearTimeout(timer);
    if (frame) cancelAnimationFrame(frame);
    controller.abort();
  }

  function fail(error?: unknown, timeout = false) {
    if (signal.aborted) return;
    cancel();
    // Never forward request URLs, raw provider errors or tile coordinates.
    failed({
      phase: rendering ? "render" : "download",
      code: timeout ? "BASEMAP_TIMEOUT" : "BASEMAP_FAILED",
      httpStatus: error instanceof BasemapHttpError ? error.status : undefined,
    });
  }

  async function run() {
    const entry = await load(signal);
    if (signal.aborted) return;
    rendering = true;
    const rendered = prepareFrame(entry, () => fail());
    function check() {
      if (signal.aborted) return;
      try {
        if (!rendered()) {
          frame = requestAnimationFrame(check);
          return;
        }
        commit(entry);
        cancel();
      } catch {
        fail();
      }
    }
    if (!signal.aborted) frame = requestAnimationFrame(check);
  }

  void run().catch(fail);
  return cancel;
}
