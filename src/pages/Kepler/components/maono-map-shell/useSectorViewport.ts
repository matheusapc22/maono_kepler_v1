import { useLayoutEffect, useRef } from "react";
import type { MapViewportSummary } from "../../engine-adapter/types";
import type { TerritorySelection } from "./useTerritorySelection";
import { viewportArea } from "./viewport-area";

// This listener lives in the map runtime. Collapsing the sidebar must not turn
// a live viewport into a fixed polygon or cancel the final camera update.
export function useSectorViewport(viewport: MapViewportSummary | null | undefined,
  controls: TerritorySelection["controls"]) {
  const current = useRef(controls);
  useLayoutEffect(() => { current.current = controls; }, [controls]);
  const area = controls?.area;
  const active = area?.mode === "viewport";
  const prior = useRef(false);
  const restored = controls?.restoredArea;
  const pointers = useRef(new Set<number>());
  const { longitude, latitude, zoom, pitch, bearing, width, height } = viewport ?? {};
  useLayoutEffect(() => {
    if (!active) return;
    const held = pointers.current;
    const down = (event: PointerEvent) => {
      if (event.target instanceof Element && event.target.closest(".maono-map-runtime__map")) held.add(event.pointerId);
    };
    const up = (event: PointerEvent) => { held.delete(event.pointerId); };
    const release = () => held.clear();
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("pointerup", up, true);
    window.addEventListener("pointercancel", up, true);
    window.addEventListener("blur", release);
    return () => {
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("pointerup", up, true);
      window.removeEventListener("pointercancel", up, true);
      window.removeEventListener("blur", release);
      release();
    };
  }, [active]);
  useLayoutEffect(() => {
    // Opening a saved viewport must not replace its polygon with the current
    // screen size. The next actual camera change resumes the live viewport.
    const initial = active && !prior.current;
    prior.current = active;
    if (initial && restored) return;
    if (!active || !area || longitude == null || latitude == null || zoom == null ||
      pitch == null || bearing == null || width == null || height == null) return;
    function settle() {
      const controls = current.current;
      if (!controls || controls.area !== area || document.hidden) return;
      if (pointers.current.size) {
        timer = window.setTimeout(settle, 150);
        return;
      }
      const next = viewportArea(camera);
      if (next) controls.setArea(next);
    }
    const camera = { longitude, latitude, zoom, pitch, bearing, width, height };
    let timer = window.setTimeout(settle, 360);
    return () => window.clearTimeout(timer);
  }, [active, area, restored, longitude, latitude, zoom, pitch, bearing, width, height]);
}
