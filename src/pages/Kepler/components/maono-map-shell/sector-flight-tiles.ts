import type { _Tileset2D } from "@deck.gl/geo-layers/typed";
import type { Viewport } from "@deck.gl/core/typed";
import { flightCost, preferPreview, tryPreview, type FlightCost } from "./sector-flight-cost.ts";

type Request = Parameters<_Tileset2D["getTileIndices"]>[0];
type Grid = ReturnType<_Tileset2D["getTileIndices"]>;
type Tiles = Parameters<typeof flightCost>[0];
type Step = "normal" | "measure" | "compare" | "restore" | "ready";
type FlightPath = (progress: number) => Viewport;
type Options = Parameters<_Tileset2D["setOptions"]>[0];

const pathSamples = 64;
const maxExtraTiles = 40;
const tileKey = ({ x, y, z }: Grid[number]) => `${z}/${x}/${y}`;

// Keep the existing Deck tileset (and its bounded cache) for manual flights.
// A new authorized selection always gets its own tileset, including its preview.
export function destinationGrid(Base: typeof _Tileset2D, initial?: Viewport) {
  let target = initial;
  let step: Step = initial ? "measure" : "normal";
  let full: Grid | undefined;
  let selected: Grid | undefined;
  let cost: FlightCost | undefined;
  let preview: FlightCost | undefined;
  let path: FlightPath | undefined;
  let originZoom = 0;
  let origin = new Set<string>();
  const extra = new Set<string>();
  let travel = 0;
  let revision = 0;
  function reset(next?: Viewport, route?: FlightPath) {
    target = next;
    path = route;
    origin.clear();
    extra.clear();
    step = next ? "measure" : "normal";
    full = selected = undefined;
    cost = preview = undefined;
    travel = 0;
    revision++;
  }

  class DestinationTiles extends Base {
    private seenRevision = 0;
    declare private options: Options;
    private showingOrigin = false;

    override setOptions(options: Options) {
      this.options = options;
      this.showingOrigin = false;
      super.setOptions(options);
    }

    override update(...args: Parameters<_Tileset2D["update"]>) {
      // A click and arrival both change the tile selection while the camera
      // is stationary. Force one comparison miss, without nudging the map.
      if (this.seenRevision !== revision) {
        this.seenRevision = revision;
        args[0] = Object.create(args[0], { equals: { value: () => false } });
        if (path && step === "measure") {
          // An errored Deck tile is marked loaded but contains null. Valid
          // empty IBGE responses always have a FeatureCollection.
          for (const tile of this.tiles) {
            if (tile.isLoaded && !tile.content) tile.setNeedsReload();
          }
        }
      }
      // While warming the cache, Deck's no-overlap refinement would pick the
      // coarsest parent. Refine before Deck compares visibility, so each
      // background response doesn't trigger a rebuild of all sublayers.
      const warming = !!path && step === "measure";
      if (warming !== this.showingOrigin) {
        this.showingOrigin = warming;
        super.setOptions(warming ? {
          ...this.options,
          refinementStrategy: tiles => {
            for (const tile of tiles) {
              tile.isVisible = tile.isLoaded && origin.has(tileKey(tile.index));
            }
          },
        } : this.options);
      }
      return super.update(...args) + this.seenRevision;
    }

    private cameraGrid(request: Request, viewport: Viewport): Grid {
      const end = full![0].z;
      const z = Math.round(viewport.zoom);
      // Match Deck's rounded tile zoom. Keep the exact endpoints. Between
      // them, sample alternate levels, at most two below the native grid.
      // Switching at half-zoom avoids loading the outer ring of each grid.
      const low = Math.min(originZoom, end);
      if (z <= low || z >= Math.max(originZoom, end)) {
        return super.getTileIndices({ ...request, viewport });
      }
      const level = low + 2 * Math.floor((z - low - 1) / 2);
      return super.getTileIndices({ ...request, viewport, maxZoom: Math.min(request.maxZoom ?? level, level) });
    }

    private warm(request: Request, destination: Grid, route: FlightPath): Grid {
      const start = super.getTileIndices(request);
      originZoom = start[0]?.z ?? Math.round(request.viewport.zoom);
      origin = new Set(start.map(tileKey));
      const union = new Map([...start, ...destination].map(index => [tileKey(index), index]));
      // Sample the actual fly-to curve, including its zoom-out on long pans.
      // The current camera remains authoritative if a frame falls outside
      // this bounded prefetch or a very large viewport exhausts the budget.
      for (let i = 1; i < pathSamples; i++) {
        const indices = this.cameraGrid(request, route(i / pathSamples));
        for (const index of indices) {
          const key = tileKey(index);
          if (union.has(key)) continue;
          union.set(key, index);
          extra.add(key);
          if (extra.size >= maxExtraTiles) return [...union.values()];
        }
      }
      return [...union.values()];
    }
    override getTileIndices(request: Request): Grid {
      if (target) {
        if (path && step === "ready" && full) return this.cameraGrid(request, request.viewport);
        if (selected) return selected;
        const grid = super.getTileIndices({ ...request, viewport: target });
        if (grid.length && grid.length <= 32) {
          const view = request.viewport;
          const [x, y] = target.project(view.unproject([view.width / 2, view.height / 2]));
          travel = Math.max(Math.abs(target.zoom - view.zoom),
            Math.hypot(x / target.width - 0.5, y / target.height - 0.5));
          full = grid;
          selected = path ? this.warm(request, grid, path) : grid;
          return selected;
        }
        reset(); // Outside coverage, invalid projection or exceptional display.
      }
      return super.getTileIndices(request);
    }
  }
  return {
    TilesetClass: DestinationTiles,
    pin(view: Viewport, route?: FlightPath) { reset(view, route); },
    release() { if (target) reset(); },
    get pinned() { return !!target; },
    get warming() { return !!path && step === "measure"; },
    get moving() { return !!path && step === "ready"; },
    isOptional(index: Grid[number]) { return extra.has(tileKey(index)); },
    get metrics() {
      return { cost, preview, travel, reduced: !path && !!full && full !== selected, zoom: full?.[0]?.z };
    },
    // True means another selection needs to be painted before starting.
    advance(tiles: Tiles, allowPreview: boolean) {
      if (!full || !target || !selected || step === "ready") return false;
      if (path) {
        // Restore the camera's own selection and wait for that draw before
        // removing the still frame. Do not treat prefetched tiles as data.
        step = "ready";
        revision++;
        return true;
      }
      if (step === "measure") {
        cost = flightCost(tiles);
        const zoom = full[0].z;
        if (allowPreview && tryPreview(cost, zoom, travel)) {
          // Cover exactly the target with its immediate parents. Never
          // request intermediate zoom levels or cross into another query.
          const parents = new Map<string, Grid[number]>();
          for (const { x, y, z } of full) {
            const parent = { x: x >> 1, y: y >> 1, z: z - 1 };
            parents.set(parent.x + "/" + parent.y, parent);
          }
          selected = [...parents.values()];
          step = "compare";
          revision++;
          return true;
        }
      } else if (step === "compare" && cost) {
        preview = flightCost(tiles);
        if (!preferPreview(cost, preview)) {
          selected = full;
          step = "restore";
          revision++;
          return true;
        }
      }
      step = "ready";
      return false;
    },
  };
}
