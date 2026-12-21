import { WebMercatorViewport } from "@deck.gl/core";
import { removeDataset, reorderLayer, updateMap, updateVisData, wrapTo } from "@kepler.gl/actions";
import { ALL_FIELD_TYPES, DatasetType, REMOTE_TILE, RemoteTileFormat } from "@kepler.gl/constants";
import type { KeplerGlState } from "@kepler.gl/reducers";
import type { Store } from "redux";
import { IBGE_CREDIT, IBGE_ID, IBGE_LABEL, ibgeRef } from "./ibge-id";
import { connectSource } from "./MaonoVectorTileLayer";
import { SelectionError, type Territory } from "./territory-selection";

function dataset(value: Territory, mount: string) {
  const { analysis, summary, metadata: meta } = value;
  const fields = [
    ...["cd_setor", "cd_mun", "nm_mun", "situacao"].map(name => ({
      name, type: ALL_FIELD_TYPES.string, analyzerType: "STRING",
    })),
    ...meta.fields.map(({ name, min, max }) => ({
      name, type: name === "populacao" || name === "domicilios" ? ALL_FIELD_TYPES.integer : ALL_FIELD_TYPES.real,
      analyzerType: name === "populacao" || name === "domicilios" ? "INT" : "FLOAT",
      filterProps: { domain: [min, max] },
    })),
  ].map((field, fieldIdx) => ({ ...field, id: field.name, format: "", fieldIdx }));
  return {
    info: { id: IBGE_ID, label: IBGE_LABEL, type: DatasetType.VECTOR_TILE, format: "rows" as const },
    data: { fields, rows: [] },
    metadata: {
      type: REMOTE_TILE, remoteTileFormat: RemoteTileFormat.MVT, tilesetDataUrl: "",
      minZoom: meta.minzoom, maxZoom: meta.maxzoom, bounds: meta.bounds, attributions: [IBGE_CREDIT],
      maonoLab: { nativeDatasetId: IBGE_ID, analysis, count: summary.count, mount },
    },
    supportedFilterTypes: [], disableDataOperation: true,
  };
}

export function attachTerritory(store: Store, value: Territory, signal: AbortSignal,
  ready: () => void, failed: (error: unknown) => void, removed: () => void, fitCamera = true) {
  const map = (): KeplerGlState | undefined => store.getState()?.demo?.keplerGl?.map;
  const initial = map();
  signal.throwIfAborted();
  if (!initial || initial.visState.datasets[IBGE_ID]) throw new SelectionError("invalid");
  const { width, height, longitude, latitude, zoom, pitch, bearing } = initial.mapState;
  const [west, south, east, north] = value.metadata.bounds;
  // The desktop dock covers the west edge of the canvas. On touch layouts
  // the panel closes on success and the full map is available.
  const canvas = document.querySelector(".maono-map-runtime__map")?.getBoundingClientRect();
  const dock = document.querySelector("#map-add-data-sidebar")?.getBoundingClientRect();
  const left = canvas && dock && window.matchMedia("(min-width: 1021px)").matches
    ? Math.max(0, Math.min(width / 2, dock.right - canvas.left)) : 0;
  const available = width - left;
  const fitted = new WebMercatorViewport({ width: available, height }).fitBounds([[west, south], [east, north]],
    { padding: Math.min(74, Math.floor(Math.min(available, height) * 0.15)) });
  const [lng, lat] = fitted.unproject([available / 2 - left / 2, height / 2]);
  const fit = { longitude: lng, latitude: lat, zoom: fitted.zoom };
  const mount = crypto.randomUUID();
  let observed = false;
  let drawn = false;
  const onReady = () => {
    if (!drawn && !signal.aborted && observed) {
      drawn = true;
      ready();
    }
  };
  connectSource(mount, value, signal, onReady, failed);
  const owns = () => ibgeRef(map()?.visState.datasets[IBGE_ID])?.mount === mount;
  const drop = () => {
    if (owns()) store.dispatch(wrapTo("map", removeDataset(IBGE_ID)));
  };
  // updateVisData creates the table asynchronously. Remove late arrivals even
  // when the user has already cancelled, and never remove a different table.
  const stop = store.subscribe(() => {
    const vis = map()?.visState;
    if (!vis) return;
    if (signal.aborted) {
      if (owns()) { stop(); drop(); }
      return;
    }
    const layer = vis.layers.find(l => l.config.dataId === IBGE_ID);
    if (observed && (!owns() || !layer)) {
      stop();
      removed();
      return;
    }
    if (!observed && owns() && layer) {
      observed = true;
      const order = vis.layerOrder.filter(id => id !== layer.id);
      if (vis.layerOrder.at(-1) !== layer.id) {
        store.dispatch(wrapTo("map", reorderLayer([...order, layer.id])));
      }
    }
  });
  signal.addEventListener("abort", () => {
    if (observed || owns()) stop();
    else window.setTimeout(stop, 30000);
    drop();
    const camera = map()?.mapState;
    if (fitCamera && !drawn && camera && camera.longitude === fit.longitude && camera.latitude === fit.latitude && camera.zoom === fit.zoom) {
      store.dispatch(wrapTo("map", updateMap({ longitude, latitude, zoom, pitch, bearing })));
    }
  }, { once: true });
  if (fitCamera) store.dispatch(wrapTo("map", updateMap({
    longitude: fit.longitude, latitude: fit.latitude, zoom: fit.zoom, pitch: 0, bearing: 0,
  })));
  store.dispatch(wrapTo("map", updateVisData(dataset(value, mount), { autoCreateLayers: true, centerMap: false })));
}
