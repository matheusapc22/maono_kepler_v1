import { createContext, useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { WebMercatorViewport } from "@deck.gl/core/typed";
import type { MapViewportSummary } from "../../engine-adapter/types";
import type { bindReadings } from "./bind-readings";

type Readings = ReturnType<typeof bindReadings>;
type Focus = { code: string; fromMap: boolean; owner: Readings };
type Link = {
  tableOpen: boolean;
  setTableOpen: (open: boolean) => void;
  focus: Focus | null;
  clear: () => void;
  pick: (code: string) => void;
  center: ((code: string) => void) | null;
  error: boolean;
};
export const SectorFocusContext = createContext<Link | null>(null);

// Use the entire sector, never the part clipped to the clicked vector tile.
// The table and the sidebar overlay the canvas without changing its dimensions.
export function sectorCamera(view: MapViewportSummary, bounds: number[], left: number, bottom: number) {
  const width = Math.max(1, view.width - left);
  const height = Math.max(1, view.height - bottom);
  const [west, south, east, north] = bounds;
  const fit = new WebMercatorViewport({ width, height }).fitBounds(
    [[west, south], [east, north]], { padding: Math.floor(Math.min(width, height) * .21), maxZoom: 17.5 },
  );
  const camera = new WebMercatorViewport({
    ...view, longitude: fit.longitude, latitude: fit.latitude, zoom: fit.zoom,
  });
  const center = camera.panByPosition([fit.longitude, fit.latitude], [left + width / 2, height / 2]);
  return { longitude: center.longitude!, latitude: center.latitude!, zoom: fit.zoom };
}

export function useSectorFocus(readings: Readings | null, canFocus: boolean,
  view: MapViewportSummary | null | undefined, move: (camera: ReturnType<typeof sectorCamera>) => boolean) {
  const [focus, setFocus] = useState<Focus | null>(null);
  const [tableOpen, setTableOpen] = useState(false);
  const [error, setError] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const latest = useRef({ view, move });
  useLayoutEffect(() => { latest.current = { view, move }; }, [view, move]);
  const clear = useCallback(() => {
    pending.current?.abort();
    setFocus(null);
    setError(false);
  }, []);
  useLayoutEffect(() => {
    clear();
    const cancel = () => pending.current?.abort();
    const interrupt = (event: Event) => {
      if (event.target instanceof Element && event.target.closest(".maono-map-runtime__map")) cancel();
    };
    window.addEventListener("pointerdown", interrupt, true);
    window.addEventListener("wheel", interrupt, true);
    return () => {
      cancel();
      window.removeEventListener("pointerdown", interrupt, true);
      window.removeEventListener("wheel", interrupt, true);
    };
  }, [readings, canFocus, clear]);

  const pick = useCallback((code: string) => {
    if (!readings || !/^\d{15}$/.test(code)) return;
    pending.current?.abort();
    setError(false);
    setFocus({ code, owner: readings, fromMap: true });
  }, [readings]);

  const center = useCallback(async (code: string) => {
    if (!readings || !canFocus) return;
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    const { signal } = controller;
    setError(false);
    setFocus({ code, owner: readings, fromMap: false });
    try {
      const bounds = await readings.bounds(code, signal);
      if (signal.aborted) return;
      const { view: camera, move: navigate } = latest.current;
      const map = document.querySelector(".maono-map-runtime__map")?.getBoundingClientRect();
      const side = document.querySelector('.maono-map-panel-host[data-panel-open="true"] .maono-map-panel-host__panel')?.getBoundingClientRect();
      const tray = document.querySelector(".maono-sector-table")?.getBoundingClientRect();
      if (!camera || !map || !map.width || !map.height) throw new Error("Mapa indisponível");
      const left = side ? Math.max(0, side.right - map.left) * camera.width / map.width : 0;
      const bottom = tray ? Math.max(0, map.bottom - tray.top) * camera.height / map.height : 0;
      if (!navigate(sectorCamera(camera, bounds, left, bottom))) setError(true);
    } catch {
      if (!signal.aborted) setError(true);
    } finally {
      if (pending.current === controller) pending.current = null;
    }
  }, [readings, canFocus]);
  return useMemo(() => readings ? {
    tableOpen, setTableOpen,
    focus: focus?.owner === readings ? focus : null, clear, pick, center: canFocus ? center : null, error,
  } : null, [readings, tableOpen, focus, clear, pick, canFocus, center, error]);
}
