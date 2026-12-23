import { VectorTileLayer } from "@kepler.gl/layers";
import { _Tileset2D } from "@deck.gl/geo-layers/typed";
import { WebMercatorViewport } from "@deck.gl/core/typed";
import type { MapViewportSummary } from "../../engine-adapter/types";
import { destinationGrid } from "./sector-flight-tiles";
import { NATIONAL } from "./national";
import { paletteById } from "../maono-layer-panel/palettes";
import { ibgeRef, IBGE_ID } from "./ibge-id";
import { loadSectorTile } from "./ibge-tiles";
import { sectorFillProps } from "./sector-classes";
import type { Territory } from "./territory-selection";

type Source = {
  classes: Territory["summary"]["classes"];
  extent: Territory["summary"]["bounds"];
  mount: string;
  generation: string;
  grid: ReturnType<typeof destinationGrid> | null;
  afterPaint?: () => void;
  redraw?: () => boolean;
  syncCamera?: (viewport: MapViewportSummary) => void;
  manual?: (ok: boolean) => void;
  empty: boolean;
  getTileData: (tile: Parameters<typeof loadSectorTile>[1]) => ReturnType<typeof loadSectorTile>;
  onViewport: (tiles: { content?: { features?: unknown[] } }[]) => void;
};
// Only the editor holding the live selection may resolve a URL. Keep the
// transport outside Redux, the Kepler dataset metadata and saved configs.
let current: Source | undefined;

const sectorGold = [255, 188, 35, 235];
// Decorate only the live IBGE source. The preview, PNG, native style and
// filter state must not acquire the transient selection from the editor.
export function linkSectorTiles(layers: unknown, code: string | undefined, pick: (code: string) => boolean): unknown {
  const source = current;
  if (!source || !Array.isArray(layers)) return layers;
  return layers.map(layer => {
    if (Array.isArray(layer)) return linkSectorTiles(layer, code, pick);
    if (layer?.props?.tileSource !== source) return layer;
    return layer.clone({
      uniqueIdProperty: "cd_setor",
      ...(code ? { highlightedFeatureId: code, highlightColor: sectorGold } : {}),
      onClick(info: { picked: boolean; object?: { properties?: { cd_setor?: string } } }) {
        const id = info.object?.properties?.cd_setor;
        if (!info.picked || !id || current !== source) return false;
        return pick(id);
      },
    });
  });
}

// Deck 8 updates composite layers with their last activated viewport.
// With a direct camera, activate this frame before the layer update so
// rapid zoom changes don't project the previous frame's tiles.
export function syncSectorCamera(viewport: MapViewportSummary) {
  if (current?.grid?.moving) current.syncCamera?.(viewport);
}

export function releaseSectorGrid() {
  const source = current;
  if (source?.grid?.pinned) {
    source.grid.release();
    source.redraw?.();
  }
  source?.manual?.(false);
}

export function prepareSectorFlight(target: MapViewportSummary, signal: AbortSignal,
  route: (progress: number) => MapViewportSummary) {
  const source = current;
  // A filter change has already drawn and pinned its destination.
  if (!source?.grid || source.grid.pinned || !source.redraw || source.empty || signal.aborted) return null;
  source.grid.pin(new WebMercatorViewport(target), t => new WebMercatorViewport(route(t)));
  if (!source.redraw()) {
    source.grid.release();
    return null;
  }
  return new Promise<boolean>(resolve => {
    const cancel = () => source.manual?.(false);
    const timeout = window.setTimeout(cancel, 30000);
    source.manual = ok => {
      window.clearTimeout(timeout);
      signal.removeEventListener("abort", cancel);
      source.manual = undefined;
      source.afterPaint = undefined;
      if (!ok && source.grid?.pinned) {
        source.grid.release();
        source.redraw?.();
      }
      resolve(ok);
    };
    signal.addEventListener("abort", cancel, {once: true});
  });
}

// onViewportLoad fires inside Deck's updateState, before the draw. Only
// acknowledge the renderer that owns the newly authorized generation.
export function confirmSectorPaint(layers: unknown) {
  const source = current;
  if (!source?.grid || !Array.isArray(layers)) return;
  const layer = layers.flat(3).find(item => item?.props?.tileSource === source);
  if (!layer) return;
  source.syncCamera = viewport => {
    const live = layer.getCurrentLayer?.();
    if (current === source && live?.props?.tileSource === source) {
      live.activateViewport?.(new WebMercatorViewport(viewport));
    }
  };
  source.redraw = () => {
    const live = layer.getCurrentLayer?.();
    if (current !== source || live?.props?.tileSource !== source) return false;
    live.setNeedsUpdate();
    return true;
  };
  if (!source.afterPaint) return;
  const acknowledge = source.afterPaint;
  source.afterPaint = undefined;
  acknowledge();
}

export function connectSource(mount: string, value: Territory, signal: AbortSignal,
  ready: () => void, fail: (e: unknown) => void, viewport: (empty: boolean) => void,
  target?: MapViewportSummary | null) {
  if (current) throw new Error("Seleção em uso");
  const source: Source = {
    classes: value.summary.classes,
    extent: value.summary.bounds,
    grid: NATIONAL ? destinationGrid(_Tileset2D, target ? new WebMercatorViewport(target) : undefined) : null,
    mount, generation: crypto.randomUUID(), empty: value.summary.count === 0,
    async getTileData(tile) {
      const preparation = source.grid?.warming && source.grid.isOptional(tile.index) ? source.manual : null;
      try {
        return await loadSectorTile(value, tile, signal);
      } catch (error) {
        if (!signal.aborted && !tile.signal?.aborted) queueMicrotask(() => {
          if (signal.aborted || current !== source) return;
          // An interrupted speculative read must not invalidate the live selection.
          if (preparation) {
            if (source.manual === preparation) preparation(false);
            return;
          }
          source.manual?.(false);
          fail(error);
        });
        throw error;
      }
    },
    onViewport(tiles) {
      const grid = source.grid;
      if (grid?.pinned && grid.advance(tiles, !window.matchMedia("(prefers-reduced-motion: reduce)").matches)) {
        // onViewportLoad runs inside the update cycle. Schedule the next
        // comparison after Deck has finished consuming this change.
        source.afterPaint = () => queueMicrotask(() => {
          if (current === source && grid.pinned) source.redraw?.();
        });
        return;
      }
      const manual = source.manual;
      const empty = tiles.every(t => !t.content?.features?.length);
      const confirm = () => queueMicrotask(() => {
        if (signal.aborted || current !== source || manual !== source.manual) return;
        if (manual) { manual(true); return; }
        viewport(empty);
        ready();
      });
      if (source.grid?.pinned) source.afterPaint = confirm;
      else confirm();
    },
  };
  current = source;
  signal.addEventListener("abort", () => {
    source.syncCamera = undefined;
    source.redraw = undefined;
    source.manual?.(false);
    source.afterPaint = undefined;
    source.grid?.release();
    if (current === source) current = undefined;
  }, { once: true });
}

export class MaonoVectorTileLayer extends VectorTileLayer {
  private ibgeMount?: string;
  private generation?: string;
  private deckId?: string;
  override isLayerHovered(info: Parameters<VectorTileLayer["isLayerHovered"]>[0]) {
    if (!this.ibgeMount) return super.isLayerHovered(info);
    return Boolean(this.deckId && info?.picked && info.layer?.props?.id === this.deckId);
  }

  override setInitialLayerConfig(dataset: Parameters<VectorTileLayer["setInitialLayerConfig"]>[0]): ReturnType<VectorTileLayer["setInitialLayerConfig"]> {
    const ref = ibgeRef(dataset);
    if (!ref) return super.setInitialLayerConfig(dataset);
    this.updateLayerConfig({ color: [34, 173, 164], colorField: null });
    // The initial fill stays fixed. The first numeric indicator uses a
    // sequential palette, without replacing a restored project's colors.
    const fire = paletteById("fire")!;
    this.updateLayerVisConfig({ opacity: 0.6, stroked: true, strokeColor: [11, 79, 91],
      dynamicColor: false,
      colorRange: { name: "maono:" + fire.id, type: "sequential", category: "Maõno", colors: [...fire.colors] },
      strokeWidth: 1, strokeOpacity: 0.95 });
    Object.assign(this.config, { uniqueIdField: "cd_setor" });
    return this;
  }

  override formatLayerData(...args: Parameters<VectorTileLayer["formatLayerData"]>) {
    this.ibgeMount = this.config.dataId === IBGE_ID ? ibgeRef(args[0][IBGE_ID])?.mount : undefined;
    return super.formatLayerData(...args);
  }

  override renderLayer(opts: Parameters<VectorTileLayer["renderLayer"]>[0]) {
    if (!this.ibgeMount) return super.renderLayer(opts);
    const source = current;
    if (this.generation !== source?.generation) {
      this.tileDataset.updateTiles([]);
      this.generation = source?.generation;
      this.deckId = undefined;
    }
    if (!source || source.mount !== this.ibgeMount || source.empty || !this.config.isVisible || opts.visible === false) return [];
    // The template is an opaque Deck cache key. All network reads go through
    // getTileData with the validated project path and the current state.
    // Kepler includes the full colorRange in its native getFillColor trigger.
    const data = { ...opts.data, ...sectorFillProps(this.config,source.classes), extent: source.extent ?? opts.data.bounds, maxRequests: 4,
      tilesetDataUrl: "maono://" + source.generation + "/{z}/{x}/{y}.mvt", tileSource: source };
    const [base, ...rest] = super.renderLayer({ ...opts, data });
    if (!base) return [];
    const accept = this.onViewportLoad.bind(this);
    const loaded = (tiles: Parameters<typeof accept>[0]) => {
      if (current !== source) return;
      // Prefetch spans multiple zooms. Never publish that union to Kepler
      // or recalculate its dataset/domain on every frame of a manual flight.
      if (!source.grid?.warming && !source.grid?.moving) accept(tiles);
      if (source.grid?.moving && !source.manual) return;
      const content = tiles as unknown as { content?: { features?: unknown[] } }[];
      if (content.every(t => Array.isArray(t.content?.features))) {
        // Only the summary can say the selection is empty. An entire
        // viewport of valid 204 tiles is also a completed draw.
        // Outside the coverage extent Deck may select no tiles at all.
        source.onViewport(content);
      }
    };
    // A URL change alone lets Deck keep drawing the previous tiles.
    // Rotate only the internal Deck ID, never the Kepler layer ID.
    this.deckId = base.id + "-" + source.generation;
    const props = { ...base.props, id: this.deckId, uniqueIdProperty: "cd_setor", onViewportLoad: loaded,
      ...(NATIONAL ? { refinementStrategy: "no-overlap" as const } : {}),
      ...(source.grid ? { TilesetClass: source.grid.TilesetClass } : {}) };
    return [base.clone(props), ...rest];
  }
}
