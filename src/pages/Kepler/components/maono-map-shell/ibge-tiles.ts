import { MVTLoader } from "@loaders.gl/mvt";
import { NATIONAL } from "./national.ts";
import { matchesSectorState } from "./sector-state.ts";
import { SelectionError, type Territory } from "./territory-selection.ts";
type Index = { x: number; y: number; z: number };
type Tile = { index: Index; signal?: AbortSignal };

export function tileUrl(template: string, { x, y, z }: Index) {
  if (![x, y, z].every(Number.isSafeInteger) || z < 0 || z > 18 ||
      x < 0 || y < 0 || x >= 2 ** z || y >= 2 ** z) throw new SelectionError("invalid");
  return template.replace("{z}", String(z)).replace("{x}", String(x)).replace("{y}", String(y));
}

export async function loadSectorTile(value: Territory, tile: Tile, lifetime: AbortSignal) {
  const { source, expiresAt } = value;
  const signal = AbortSignal.any([lifetime, ...(tile.signal ? [tile.signal] : []), AbortSignal.timeout(15000)]);
  signal.throwIfAborted();
  if (Date.now() >= expiresAt) throw new SelectionError("stale");
  const response = await fetch(tileUrl(source.tiles[0], tile.index), {
    signal, credentials: "same-origin", mode: "same-origin", redirect: "error", cache: "no-store",
  });
  signal.throwIfAborted();
  const { headers, status } = response;
  if (status !== 200 && status !== 204) throw new SelectionError(
    status === 401 ? "expired" : status === 403 ? "denied" : status === 404 || status === 410 ?
      "stale" : status === 409 ? "incompatible" : status === 429 ? "busy" : "failed");
  if (Date.now() >= expiresAt) throw new SelectionError("stale");
  const count = headers.get("X-Feature-Count");
  if (headers.get("X-State-Id") !== source.state_id ||
      headers.get("X-Dataset-Revision") !== source.revision ||
      headers.get("Content-Type") !== "application/vnd.mapbox-vector-tile" ||
      !headers.get("Cache-Control")?.includes("no-store") ||
      !count || !/^\d+$/.test(count) || Number(headers.get("Content-Length")) > 4194304) {
    throw new SelectionError("invalid");
  }
  if (status === 204) {
    if (count !== "0") throw new SelectionError("invalid");
    return { shape: "geojson-table", type: "FeatureCollection", features: [] };
  }
  const bytes = await response.arrayBuffer();
  signal.throwIfAborted();
  if (!bytes.byteLength || bytes.byteLength > 4194304) throw new SelectionError("invalid");
  const table = await MVTLoader.parse(bytes, {
    mvt: { shape: "geojson-table", coordinates: "wgs84", tileIndex: tile.index, layers: ["setores"] },
  });
  signal.throwIfAborted();
  if (Date.now() >= expiresAt) throw new SelectionError("stale");
  const selected = value.analysis?.selected_ids?.length ? new Set(value.analysis.selected_ids) : null;
  if (!("features" in table) || !Array.isArray(table.features) || !table.features.length ||
      table.features.length !== Number(count) || table.features.some(f =>
        !["Polygon", "MultiPolygon"].includes(f.geometry?.type) ||
        typeof f.properties?.cd_setor !== "string" || !/^\d{15}$/.test(f.properties.cd_setor) ||
        (NATIONAL && (!matchesSectorState(f.properties.cd_mun, f.properties.uf, value.analysis.categories?.uf) ||
          !f.properties.cd_setor.startsWith(f.properties.cd_mun))) ||
        (selected && !selected.has(f.properties.cd_setor)))) {
    throw new SelectionError("invalid");
  }
  return table;
}
