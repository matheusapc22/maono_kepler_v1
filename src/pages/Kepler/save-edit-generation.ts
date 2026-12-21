import { hasIbge, IBGE_ID } from "./components/maono-map-shell/ibge-id.ts";
import { stableStringify } from "./engine-adapter/serialization.ts";
import { ibgeLayerRevision } from "./components/maono-map-shell/project-presentation.ts";

/** Lightweight projection of KeplerGlSchema v1 inputs, without serializing data on edits. */
function read(value: any, key: string) { return typeof value?.get === "function" ? value.get(key) : value?.[key]; }
function values(value: any, keys: readonly string[]) { return keys.map(key => read(value, key)); }
export function persistedMapInputs(state: any, territoryKey: string | null = null): unknown[] {
  const vis = read(state, "visState");
  const map = read(state, "mapState");
  const style = read(state, "mapStyle");
  const legend = read(read(read(state, "uiState"), "mapControls"), "mapLegend");
  const datasets = read(vis, "datasets");
  const layers = read(vis, "layers");
  const remote = hasIbge(datasets);
  // Only the remote metadata changes on suspend/renew. Compare each local
  // dataset by identity without ever walking its rows or geometry.
  const dataInputs = remote
    ? Object.keys(datasets).filter(id => id !== IBGE_ID).sort().flatMap(id => [id, datasets[id]])
    : [datasets];
  const layerInputs = remote && Array.isArray(layers) ? layers.map(layer =>
    read(read(layer, "config"), "dataId") === IBGE_ID
      ? stableStringify(ibgeLayerRevision(layer)) : layer) : [layers];
  return [
    territoryKey, remote, dataInputs.length, ...dataInputs, layerInputs.length, ...layerInputs,
    ...values(vis, ["mapInfo", "layerOrder", "filters", "effects", "effectOrder", "interactionConfig", "layerBlending", "overlayBlending", "splitMaps"]),
    ...values(read(vis, "animationConfig"), ["currentTime", "speed"]),
    ...values(read(vis, "editor"), ["features", "visible"]),
    ...values(map, ["bearing", "dragRotate", "latitude", "longitude", "pitch", "zoom", "isSplit", "isViewportSynced", "isZoomLocked", "splitMapViewports"]),
    ...values(style, ["styleType", "topLayerGroups", "visibleLayerGroups", "threeDBuildingColor", "backgroundColor", "mapStyles"]),
    read(legend, "active"), ...values(read(legend, "settings"), ["position", "contentHeight"]),
  ];
}
export function createSaveEditGeneration(initialMap: any, initialKey: string | null = null) {
  let previous = persistedMapInputs(initialMap, initialKey);
  let generation = 0;
  return {
    get generation() { return generation; },
    observe(map: any, territoryKey: string | null = null) {
      const current = persistedMapInputs(map, territoryKey);
      if (current.length !== previous.length || current.some((value, index) => value !== previous[index])) generation += 1;
      previous = current;
      return generation;
    },
    observeExtensionChange() { generation += 1; return generation; },
  };
}
