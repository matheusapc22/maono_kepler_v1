import { useSyncExternalStore } from "react";
import type { Layer } from "@kepler.gl/layers";
import { colorHex, type ColorView } from "../engine-adapter/color-classes.ts";

// The logical layer exposes the current frame through its prototype. Neither
// its configuration nor its saved project contains these temporary values.
export type AdaptiveCounts = {
  symbols: number;
  max: number;
  reversed: boolean;
  steps: { lo: number; rgb: readonly number[] }[];
};

export type AdaptiveCountSource = {
  subscribe: (listener: () => void) => () => void;
  snapshot: () => AdaptiveCounts | undefined;
};

type AdaptiveLayer = Layer & { adaptiveCounts?: () => AdaptiveCountSource };
const views = new WeakMap<AdaptiveCounts, ColorView>();
const format = new Intl.NumberFormat("pt-BR").format;

function viewOf(counts?: AdaptiveCounts): ColorView | undefined {
  if (!counts) return undefined;
  const cached = views.get(counts);
  if (cached) return cached;
  const { steps, max, symbols, reversed } = counts;
  const view: ColorView = !steps.length
    ? { message: "Nenhum ponto no recorte da área visível." }
    : { legend: {
      field: "pointCount", title: "Pontos por agrupamento", unit: "",
      method: "equal", methodLabel: "Intervalos iguais", integer: true, reversed,
      scopeLabel: format(symbols) + (symbols === 1 ? " grupo na área visível" : " grupos na área visível"),
      min: steps[0].lo, max,
      bins: steps.map(({ lo, rgb }, i) => {
        const next = steps[i + 1];
        const upper = next ? next.lo - 1 : max;
        return {
          lo, hi: next?.lo ?? max, color: colorHex(rgb),
          label: upper === lo ? format(lo) : format(lo) + " – " + format(upper),
        };
      }),
    } };
  views.set(counts, view);
  return view;
}

const empty = () => undefined;
const noSubscription = () => empty;

export function adaptiveColorView(layer: Layer): ColorView | undefined {
  return viewOf((layer as AdaptiveLayer).adaptiveCounts?.().snapshot());
}

export function useAdaptiveColorView(layer: Layer): ColorView | undefined {
  const source = (layer as AdaptiveLayer).adaptiveCounts?.();
  const snapshot = source?.snapshot ?? empty;
  return viewOf(useSyncExternalStore(source?.subscribe ?? noSubscription, snapshot, snapshot));
}
