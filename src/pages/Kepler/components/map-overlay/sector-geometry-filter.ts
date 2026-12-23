import type { Feature } from "@kepler.gl/types";
import type { GeometryFilterSnapshot } from "../../engine-adapter/geometry-filter-command.ts";
import { isSectorArea, type SectorArea, type SectorGeometry } from "../maono-map-shell/sector-area.ts";
import { IBGE_ID } from "../maono-map-shell/ibge-id.ts";
import type { MapLayerSummary } from "../../engine-adapter/types.ts";

// Chave local de apresentação. O recorte real já pertence à seleção territorial.
export const SECTOR_FILTER_ID = "maono:drawn:" + IBGE_ID;
type Drawn = {mode:"drawn"; geometry: SectorGeometry};

export function sectorLayerId(layers: readonly MapLayerSummary[]) {
  return layers.find(layer=>layer.type==="vectorTile" &&
    layer.dataIds.length===1 && layer.dataIds[0]===IBGE_ID)?.id ?? null;
}

export function sectorAreaForFeature(feature: Feature | null | undefined): Drawn | null {
  const g = feature?.geometry;
  if (!g || (g.type!=="Polygon" && g.type!=="MultiPolygon")) return null;
  const area = {mode:"drawn" as const, geometry:{type:g.type,coordinates:g.coordinates}};
  if (!isSectorArea(area) || area.mode!=="drawn") return null;
  return {mode:"drawn", geometry:area.geometry};
}

export function sameSectorArea(a?: SectorArea | null, b?: SectorArea | null) {
  return a?.mode==="drawn" && b?.mode==="drawn" && a.geometry.type===b.geometry.type &&
    JSON.stringify(a.geometry.coordinates)===JSON.stringify(b.geometry.coordinates);
}

// Compartilha o contorno e o gesto de gestão quando o desenho também afeta
// pontos locais. A camada remota jamais entra em um Polygon Filter do Kepler.
export function withSectorSnapshot(native: GeometryFilterSnapshot[], layerId: string | null, area?: SectorArea) {
  if (!layerId || area?.mode!=="drawn" || !isSectorArea(area)) return native;
  const found = native.find(s=>s.enabled && sameSectorArea(area,sectorAreaForFeature(s.feature)));
  if (found) return native.map(s=>s!==found ? s :
    { ...s,layerIds:[...new Set([...s.layerIds,layerId])] });
  const feature = {type:"Feature", id:SECTOR_FILTER_ID, properties:{isClosed:true}, geometry:area.geometry} as Feature;
  return [...native, {id:SECTOR_FILTER_ID,feature,layerIds:[layerId],enabled:true,
    maonoManaged:true,sourceLayerId:null}];
}
