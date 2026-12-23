import { union } from "polyclip-ts";
import { isSectorArea, type Position, type SectorArea } from "../maono-map-shell/sector-area";

export function polygons(area: SectorArea): Position[][][] {
  if (area.mode !== "drawn") return [];
  return area.geometry.type === "Polygon" ? [area.geometry.coordinates] : area.geometry.coordinates;
}

// Both inputs have already been validated before the union. Validate the
// output too, since the combined geometry can exceed the service limits.
export function extendSectorArea(area: SectorArea, part: SectorArea): SectorArea | null {
  if (area.mode !== "drawn" || part.mode !== "drawn") return null;
  try {
    const merged = union(polygons(area), polygons(part));
    const next: SectorArea = {
      mode: "drawn",
      geometry: merged.length === 1
        ? { type: "Polygon", coordinates: merged[0] }
        : { type: "MultiPolygon", coordinates: merged },
    };
    return isSectorArea(next) ? next : null;
  } catch {
    return null;
  }
}
