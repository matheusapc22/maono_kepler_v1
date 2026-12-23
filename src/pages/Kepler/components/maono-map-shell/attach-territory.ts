import { WebMercatorViewport } from "@deck.gl/core";
import { addLayer, interactionConfigChange, layerConfigChange, toggleLayerForMap } from "@kepler.gl/actions";
import { KeplerGlSchema } from "@kepler.gl/schemas";
import { rememberSplitSlots, saveProjectPresentation } from "./project-presentation";
import { prepareTerritoryView } from "./project-restore-view";
import { removeDataset, reorderLayer, updateDatasetProps, onLayerHover, onLayerClick, updateMap, updateVisData, wrapTo } from "@kepler.gl/actions";
import { ALL_FIELD_TYPES, DatasetType, REMOTE_TILE, RemoteTileFormat } from "@kepler.gl/constants";
import type { KeplerGlState } from "@kepler.gl/reducers";
import type { Store } from "redux";
import { IBGE_CREDIT, IBGE_ID, IBGE_LABEL, ibgeRef, territoryFocus } from "./ibge-id";
import { connectSource } from "./MaonoVectorTileLayer";
import { sectorTextFields } from "./maono-catalog";
import { NATIONAL } from "./national";
import { fitNavigationTarget, layerPanelInset } from "../../engine-adapter/map-navigation";
import { SelectionError, type Territory } from "./territory-selection";

function dataset(value: Territory, mount: string) {
  const { analysis, summary, metadata: meta } = value;
  const fields = [
    ...sectorTextFields.map(name => ({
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
      maonoLab: { nativeDatasetId: IBGE_ID, analysis, count: summary.count, mount, ...territoryFocus(value) },
    },
    supportedFilterTypes: [], disableDataOperation: true,
  };
}

// For an in-session renewal only. Snapshot the live layer without serializing
// local rows, copying query metadata or reviving a previous transport URL.
export function snapshotTerritory(store: Store): unknown {
  const state: KeplerGlState = store.getState()?.demo?.keplerGl?.map;
  const { local, presentation } = saveProjectPresentation(state, current => ({
    datasets: Object.keys(current.visState.datasets).map(id => ({ id })),
    config: KeplerGlSchema.getConfigToSave(current),
  }));
  return { ...local, maono: { labTilesPresentation: presentation } };
}

function fitTerritory(initial: KeplerGlState, value: Territory) {
  const { width, height } = initial.mapState;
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
  return { longitude: lng, latitude: lat, zoom: fitted.zoom };
}

export function attachTerritory(store: Store, value: Territory, signal: AbortSignal,
  ready: () => void, failed: (error: unknown) => void, removed: (explicit: boolean) => void,
  query: AbortSignal, viewport: (empty: boolean) => void, savedProject?: unknown) {
  const map = (): KeplerGlState | undefined => store.getState()?.demo?.keplerGl?.map;
  const initial = map();
  signal.throwIfAborted();
  if (!initial || initial.visState.datasets[IBGE_ID]) throw new SelectionError("invalid");
  const { longitude, latitude, zoom, pitch, bearing } = initial.mapState;
  const restore = savedProject === undefined ? null : prepareTerritoryView(savedProject, initial.visState);
  const fit = restore ? null : fitTerritory(initial, value);
  const mount = crypto.randomUUID();
  let observed = false;
  let drawn = false;
  const onReady = () => {
    if (!drawn && !signal.aborted && observed) {
      drawn = true;
      ready();
    }
  };
  connectSource(mount, value, query, onReady, failed, viewport);
  let onHidden: (() => void) | undefined;
  let serial = 0;
  const owns = () => ibgeRef(map()?.visState.datasets[IBGE_ID])?.mount === mount;
  const drop = () => {
    if (owns()) store.dispatch(wrapTo("map", removeDataset(IBGE_ID)));
  };
  let installing = false;
  function install(view: NonNullable<typeof restore>) {
    const vis = map()?.visState;
    if (!vis || !view.matches(vis)) throw new SelectionError("invalid");
    // Kepler parses the saved visualChannels and resolves their field names
    // against the newly authorized table. Do not replay local map config.
    store.dispatch(wrapTo("map", addLayer(view.layer)));
    const current = map()?.visState;
    const layer = current?.layers.find(l => l.id === view.id);
    if (!current || !layer || layer.config.dataId !== IBGE_ID || !owns()) throw new SelectionError("invalid");
    // Kepler drops its own default stroke quantile scale when there is
    // no stroke field. Preserve that dormant choice, never force a scale
    // against an active field that the new dataset did not validate.
    const channels = view.layer.visualChannels as Record<string, unknown> | undefined;
    const identity = { label: layer.config.label, uniqueIdField: "cd_setor",
      ...(channels?.strokeColorField === null && channels.strokeColorScale === "quantile"
        ? { strokeColorScale: "quantile" } : {}) };
    store.dispatch(wrapTo("map", layerConfigChange(layer, identity)));
    store.dispatch(wrapTo("map", reorderLayer(view.order)));
    if (view.tooltip !== undefined) {
      const tooltip = current.interactionConfig.tooltip;
      // Enrich only the previous default. Custom tooltip selections are kept.
      const names = view.tooltip.map(field => (field as { name?: string } | null)?.name);
      const fields = [...view.tooltip];
      if (NATIONAL && names.join(",") === "cd_setor,cd_mun,nm_mun,situacao,populacao") {
        fields.splice(3, 0, { name: "uf", format: null });
      }
      const fieldsToShow = { ...tooltip.config.fieldsToShow, [IBGE_ID]: fields } as typeof tooltip.config.fieldsToShow;
      store.dispatch(wrapTo("map", interactionConfigChange({ ...tooltip, config: { ...tooltip.config, fieldsToShow } })));
    }
    view.split.forEach((visible, index) => {
      if (Boolean(current.splitMaps[index].layers[view.id]) !== Boolean(visible)) {
        store.dispatch(wrapTo("map", toggleLayerForMap(index, view.id)));
      }
    });
    if (signal.aborted || !owns()) throw new SelectionError("invalid");
    rememberSplitSlots(map()?.visState.splitMaps, view.id, view.split);
    observed = true;
    if (!view.visible || !value.summary.count) queueMicrotask(onReady);
  }
  // updateVisData creates the table asynchronously. Remove late arrivals even
  // when the user has already cancelled, and never remove a different table.
  const stop = store.subscribe(() => {
    const vis = map()?.visState;
    if (!vis) return;
    if (signal.aborted) {
      if (owns()) { stop(); drop(); }
      return;
    }
    if (installing) return;
    if (restore && !observed && owns()) {
      installing = true;
      try { install(restore); }
      catch (error) {
        stop();
        drop();
        if (!signal.aborted) queueMicrotask(() => failed(error));
      } finally { installing = false; }
      return;
    }
    const layer = vis.layers.find(l => l.config.dataId === IBGE_ID);
    if (observed && (!owns() || !layer)) {
      stop();
      // removeLayer leaves our own dataset in place. A missing or replaced
      // dataset is not enough evidence that the user chose to delete it.
      removed(owns() && !layer);
      return;
    }
    if (observed && layer && !layer.config.isVisible) onHidden?.();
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
    if (fit && !drawn && camera && camera.longitude === fit.longitude && camera.latitude === fit.latitude && camera.zoom === fit.zoom) {
      store.dispatch(wrapTo("map", updateMap({ longitude, latitude, zoom, pitch, bearing })));
    }
  }, { once: true });
  if (fit) store.dispatch(wrapTo("map", updateMap({
    longitude: fit.longitude, latitude: fit.latitude, zoom: fit.zoom, pitch: 0, bearing: 0,
  })));
  store.dispatch(wrapTo("map", updateVisData(dataset(value, mount), {
    autoCreateLayers: !restore, autoCreateTooltips: !restore, centerMap: false,
  })));

  function publish(result: Territory | null) {
    if (signal.aborted || !owns()) return;
    store.dispatch(wrapTo("map", updateDatasetProps(IBGE_ID, {
      metadata: { maonoLab: { count: result?.summary.count ?? null, generation: ++serial, ...territoryFocus(result) } },
    })));
  }
  return {
    mount,
    suspend() {
      if (!owns() || signal.aborted) return;
      onHidden = undefined;
      const vis = map()?.visState;
      const layer = vis?.layers.find(item => item.config.dataId === IBGE_ID);
      if (layer?.isLayerHovered(vis?.hoverInfo)) store.dispatch(wrapTo("map", onLayerHover(null)));
      if (layer?.isLayerHovered(vis?.clicked)) store.dispatch(wrapTo("map", onLayerClick(null)));
      publish(null);
    },
    replace(next: Territory, lifetime: AbortSignal, done: () => void, fail: (error: unknown) => void, onViewport: (empty: boolean) => void,
      focusOnChange = false) {
      const layer = map()?.visState.layers.find(item => item.config.dataId === IBGE_ID);
      if (signal.aborted || !owns() || !layer) throw new SelectionError("invalid");
      let pending = true;
      function finish() {
        if (!pending || lifetime.aborted || signal.aborted || !owns()) return;
        pending = false;
        onHidden = undefined;
        publish(next);
        done();
      }
      const bounds = territoryFocus(next).focusBounds;
      const camera = map()?.mapState;
      const target = NATIONAL && focusOnChange && layer.config.isVisible && camera && !camera.isSplit && bounds
        ? fitNavigationTarget(camera, {minLongitude: bounds[0], minLatitude: bounds[1],
          maxLongitude: bounds[2], maxLatitude: bounds[3], sampled: false}, {leftInsetPx: layerPanelInset()})
        : null;
      connectSource(mount, next, lifetime, finish, fail, onViewport, target);
      onHidden = () => queueMicrotask(finish);
      publish(null);
      const views = map()?.visState.splitMaps;
      if (next.summary.count === 0 || !layer.config.isVisible ||
          (views?.length && !views.some(view => view.layers[layer.id]))) queueMicrotask(finish);
    },
  };
}
