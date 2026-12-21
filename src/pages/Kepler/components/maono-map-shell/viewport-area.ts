import { WebMercatorViewport } from "@math.gl/web-mercator";
import type { MapViewportSummary } from "../../engine-adapter/types";
import type { Position, SectorArea } from "./sector-area";

// Use the map canvas, independent of docks and floating controls. Unproject the
// four corners individually so bearing and pitch are preserved.
export function viewportArea(viewport?: MapViewportSummary | null): SectorArea | null {
  if (!viewport) return null;
  const { longitude, latitude, bearing, pitch, width, height, zoom } = viewport;
  if (![longitude, latitude, bearing, pitch, width, height, zoom].every(Number.isFinite)
    || width < 1 || height < 1 || Math.abs(latitude) > 85.051129 || Math.abs(pitch) > 85) return null;

  try {
    const map = new WebMercatorViewport({ longitude, latitude, bearing, pitch, width, height, zoom });
    const ring = [[0, 0], [0, height], [width, height], [width, 0]].map((p): Position => {
      const [x, y] = map.unproject(p);
      return [+x.toFixed(9), +y.toFixed(9)];
    });
    if (ring.some(([x, y]) => !Number.isFinite(x) || !Number.isFinite(y) ||
      Math.abs(x) > 180 || Math.abs(y) > 85.051129)) return null;
    const lng = ring.map(p => p[0]);
    if (Math.max(...lng) - Math.min(...lng) > 180) return null;
    // Reject a collapsed footprint or a camera looking past the horizon.
    if (ring.some(([x, y], i) => {
      const [bx, by] = ring[(i + 1) % 4], [cx, cy] = ring[(i + 2) % 4];
      return (bx - x) * (cy - y) <= (by - y) * (cx - x);
    })) return null;
    return { mode: "viewport", geometry: { type: "Polygon", coordinates: [[...ring, [...ring[0]]]] } };
  } catch {
    return null;
  }
}
