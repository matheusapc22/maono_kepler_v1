import { createContext, useContext, useLayoutEffect, useSyncExternalStore } from "react";
import { MapViewStateContext } from "@kepler.gl/components";
import type { MapViewStateContextType as MapCamera } from "@kepler.gl/components/dist/map-view-state-context";
import type { MapViewportSummary } from "./types.ts";
import { beginDeckFlight } from "./deck-flight.ts";

// Kepler ships React 18 declarations. The app uses the React 19 context type.
const KeplerCameraContext = MapViewStateContext as unknown as React.Context<MapCamera>;

// Local to one editor. Only the map and projected outlines need the intermediate
// frames. The saved camera and the rest of the editor use the final position.
export class FlightCamera {
  private map?: MapCamera;
  private renderer?: () => Parameters<typeof beginDeckFlight>[0];
  private direct: ReturnType<typeof beginDeckFlight> = null;
  private frame: MapViewportSummary | null = null;
  private listeners = new Set<() => void>();

  attach(map: MapCamera) {
    this.map = map;
    return () => { if (this.map === map) this.map = undefined; };
  }

  attachRenderer(read: () => Parameters<typeof beginDeckFlight>[0]) {
    this.renderer = read;
    return () => {
      if (this.renderer !== read) return;
      this.direct?.restore();
      this.direct = null;
      this.renderer = undefined;
    };
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  snapshot = () => this.frame;

  read(base: MapViewportSummary | null) {
    if (this.frame) return this.frame;
    const current = this.map?.getInternalViewState(0);
    if (!base || !current) return base;
    const { longitude, latitude, zoom, pitch = base.pitch, bearing = base.bearing } = current;
    return [longitude, latitude, zoom, pitch, bearing].every(Number.isFinite)
      ? { ...base, longitude, latitude, zoom, pitch, bearing } : base;
  }

  move(next: MapViewportSummary) {
    const current = this.map?.getInternalViewState(0);
    if (!this.map || !current) return false;
    const { longitude, latitude, zoom, pitch, bearing } = next;
    const view = { ...current, longitude, latitude, zoom, pitch, bearing, transitionDuration: 0 };
    if (!this.frame && this.renderer) this.direct = beginDeckFlight(this.renderer());
    if (!this.direct?.move(view)) this.map.setInternalViewState(view, 0);
    this.frame = next;
    this.listeners.forEach(notify => notify());
    return true;
  }

  release(commit = true) {
    const last = this.frame;
    if (this.direct) {
      this.direct.restore();
      this.direct = null;
      const current = this.map?.getInternalViewState(0);
      if (commit && this.map && current && last) {
        const { longitude, latitude, zoom, pitch, bearing } = last;
        this.map.setInternalViewState({ ...current, longitude, latitude, zoom, pitch, bearing, transitionDuration: 0 }, 0);
      }
    }
    this.frame = null;
    if (last) this.listeners.forEach(notify => notify());
    return last;
  }
}

export const FlightCameraContext = createContext<FlightCamera | null>(null);

export function FlightCameraBridge({ renderer }: { renderer: () => Parameters<typeof beginDeckFlight>[0] }) {
  const camera = useContext(FlightCameraContext);
  const map = useContext(KeplerCameraContext);
  useLayoutEffect(() => camera?.attach(map), [camera, map]);
  useLayoutEffect(() => camera?.attachRenderer(renderer), [camera, renderer]);
  return null;
}

const idle = () => null;
const noopSubscribe = () => () => {};
export function useFlightViewport(base: MapViewportSummary | null, enabled = true) {
  const camera = useContext(FlightCameraContext);
  const live = enabled ? camera : null;
  return useSyncExternalStore(live?.subscribe ?? noopSubscribe, live?.snapshot ?? idle, idle) ?? base;
}
