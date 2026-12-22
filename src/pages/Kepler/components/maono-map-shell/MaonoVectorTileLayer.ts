import { VectorTileLayer } from "@kepler.gl/layers";
import { paletteById } from "../maono-layer-panel/palettes";
import { ibgeRef, IBGE_ID } from "./ibge-id";
import { loadSectorTile } from "./ibge-tiles";
import { sectorFillProps } from "./sector-classes";
import type { Territory } from "./territory-selection";

const SECTOR_KEY = "cd_setor";

type Source = {
  mount: string;
  generation: string;
  empty: boolean;
  getTileData: (tile: Parameters<typeof loadSectorTile>[1]) => ReturnType<typeof loadSectorTile>;
  onViewport: (empty: boolean) => void;
};
// Only the editor holding the live selection may resolve a URL. Keep the
// transport outside Redux, the Kepler dataset metadata and saved configs.
let current: Source | undefined;
export function connectSource(mount: string, value: Territory, signal: AbortSignal,
  ready: () => void, fail: (e: unknown) => void, viewport: (empty: boolean) => void) {
  if (current) throw new Error("Seleção em uso");
  const source: Source = {
    mount, generation: crypto.randomUUID(), empty: value.summary.count === 0,
    async getTileData(tile) {
      try {
        return await loadSectorTile(value, tile, signal);
      } catch (error) {
        if (!signal.aborted && !tile.signal?.aborted) queueMicrotask(() => fail(error));
        throw error;
      }
    },
    onViewport(empty) {
      queueMicrotask(() => {
        if (signal.aborted || current !== source) return;
        viewport(empty);
        ready();
      });
    },
  };
  current = source;
  signal.addEventListener("abort", () => { if (current === source) current = undefined; }, { once: true });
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
    // Kepler 3.2.0 does not declare this extension. Keep it for newer
    // versions and pass the identity to Deck directly for both versions.
    Object.assign(this.config, { uniqueIdField: SECTOR_KEY });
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
    const data = { ...opts.data, ...sectorFillProps(this.config), extent: opts.data.bounds, maxRequests: 4,
      tilesetDataUrl: "maono://" + source.generation + "/{z}/{x}/{y}.mvt", tileSource: source };
    const [base, ...rest] = super.renderLayer({ ...opts, data });
    if (!base) return [];
    const accept = this.onViewportLoad.bind(this);
    const loaded = (tiles: Parameters<typeof accept>[0]) => {
      if (current !== source) return;
      accept(tiles);
      const content = tiles as unknown as { content?: { features?: unknown[] } }[];
      if (content.every(t => Array.isArray(t.content?.features))) {
        // Only the summary can say the selection is empty. An entire
        // viewport of valid 204 tiles is also a completed draw.
        // Outside the coverage extent Deck may select no tiles at all.
        source.onViewport(content.every(t => !t.content?.features?.length));
      }
    };
    // A URL change alone lets Deck keep drawing the previous tiles.
    // Rotate only the internal Deck ID, never the Kepler layer ID.
    this.deckId = base.id + "-" + source.generation;
    const props = { ...base.props, id: this.deckId, uniqueIdProperty: SECTOR_KEY, onViewportLoad: loaded };
    return [base.clone(props), ...rest];
  }
}
