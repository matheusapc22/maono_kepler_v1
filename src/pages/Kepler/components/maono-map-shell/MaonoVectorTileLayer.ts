import { VectorTileLayer } from "@kepler.gl/layers";
import { ibgeRef, IBGE_ID } from "./ibge-id";
import { loadSectorTile } from "./ibge-tiles";
import type { Territory } from "./territory-selection";

type Source = {
  mount: string;
  getTileData: (tile: Parameters<typeof loadSectorTile>[1]) => ReturnType<typeof loadSectorTile>;
  onViewport: (populated: boolean) => void;
};
// Only the editor holding the live selection may resolve a URL. Keep the
// transport outside Redux, the Kepler dataset metadata and saved configs.
let current: Source | undefined;
export function connectSource(mount: string, value: Territory, signal: AbortSignal,
  ready: () => void, fail: (e: unknown) => void) {
  if (current) throw new Error("Seleção em uso");
  const source: Source = {
    mount,
    async getTileData(tile) {
      try {
        return await loadSectorTile(value, tile, signal);
      } catch (error) {
        if (!signal.aborted && !tile.signal?.aborted) queueMicrotask(() => fail(error));
        throw error;
      }
    },
    onViewport(populated) {
      if (!signal.aborted && populated) queueMicrotask(ready);
    },
  };
  current = source;
  signal.addEventListener("abort", () => { if (current === source) current = undefined; }, { once: true });
}

export class MaonoVectorTileLayer extends VectorTileLayer {
  private ibgeMount?: string;

  override setInitialLayerConfig(dataset: Parameters<VectorTileLayer["setInitialLayerConfig"]>[0]): ReturnType<VectorTileLayer["setInitialLayerConfig"]> {
    const ref = ibgeRef(dataset);
    if (!ref) return super.setInitialLayerConfig(dataset);
    this.updateLayerConfig({ color: [34, 173, 164], colorField: null });
    this.updateLayerVisConfig({ opacity: 0.6, stroked: true, strokeColor: [11, 79, 91],
      strokeWidth: 1, strokeOpacity: 0.95 });
    this.config.uniqueIdField = "cd_setor";
    return this;
  }

  override formatLayerData(...args: Parameters<VectorTileLayer["formatLayerData"]>) {
    this.ibgeMount = this.config.dataId === IBGE_ID ? ibgeRef(args[0][IBGE_ID])?.mount : undefined;
    return super.formatLayerData(...args);
  }

  override renderLayer(opts: Parameters<VectorTileLayer["renderLayer"]>[0]) {
    if (!this.ibgeMount) return super.renderLayer(opts);
    const source = current;
    if (!source || source.mount !== this.ibgeMount) return [];
    // The template is an opaque Deck cache key. All network reads go through
    // getTileData with the validated project path and the current state.
    const data = { ...opts.data, extent: opts.data.bounds, maxRequests: 4,
      tilesetDataUrl: "maono://" + source.mount + "/{z}/{x}/{y}.mvt", tileSource: source };
    const [base, ...rest] = super.renderLayer({ ...opts, data });
    if (!base) return [];
    const loaded = (tiles: Parameters<typeof this.onViewportLoad>[0]) => {
      this.onViewportLoad(tiles);
      const content = tiles as unknown as { content?: { features?: unknown[] } }[];
      if (content.every(t => Array.isArray(t.content?.features))) {
        source.onViewport(content.some(t => !!t.content?.features?.length));
      }
    };
    const props = { ...base.props, onViewportLoad: loaded };
    return [base.clone(props), ...rest];
  }
}
