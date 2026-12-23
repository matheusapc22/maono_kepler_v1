import { LayerClasses } from "@kepler.gl/layers";
import { colorHex, paletteSwatch } from "../engine-adapter/color-classes.ts";
import type { ColorRange } from "@kepler.gl/types";

// Deck compares colorRange by reference. Reuse it when the domain callback
// updates Redux, or the next render will trigger the same aggregation again.
const palettes = new WeakMap<ColorRange, ColorRange>();

function quintilePalette(range: ColorRange): ColorRange {
  const { colors, reversed } = range;
  if (colors.length === 5 || colors.length < 2) return range;
  const cached = palettes.get(range);
  if (cached) return cached;
  const hex = colors.map(colorHex);
  if (!hex.every(Boolean)) return range;
  const sampled = Array.from({ length: 5 }, (_, i) => paletteSwatch(hex, 5, i, !!reversed));
  const result = { ...range, colors: sampled };
  palettes.set(range, result);
  return result;
}

// The native aggregator applies the filters before computing cell values.
// Its onSetLayerDomain publishes those exact values (or the two endpoints for
// quantize). Only the displayed palette changes, never the saved layer.
export function aggregationLegendLayer<T extends { type: string | null; config: object }>(layer: T): T {
  if (layer.type !== "cluster" && layer.type !== "grid" && layer.type !== "hexagon") return layer;
  const config = layer.config as InstanceType<typeof LayerClasses.cluster>["config"];
  const range = config.visConfig?.colorRange;
  if (config.colorScale !== "quantile" || !range?.colors?.length) return layer;
  const colorRange = quintilePalette(range);
  if (colorRange === range) return layer;
  const visConfig = { ...config.visConfig, colorRange };
  return Object.create(layer, { config: { value: { ...config, visConfig }, enumerable: true } });
}

export const aggregationLayerClasses = {
  cluster: class extends LayerClasses.cluster {
    override renderLayer(opts: unknown) {
      return super.renderLayer.call(aggregationLegendLayer(this), opts);
    }
  },
  grid: class extends LayerClasses.grid {
    override renderLayer(opts: unknown) {
      return super.renderLayer.call(aggregationLegendLayer(this), opts);
    }
  },
  hexagon: class extends LayerClasses.hexagon {
    override renderLayer(opts: unknown) {
      return super.renderLayer.call(aggregationLegendLayer(this), opts);
    }
  },
};
