import type { MapFilterHistogramBin } from "./types.ts";

// A remote reader belongs to one authorized selection of one dataset.
// Each request excludes the field's own rule and returns equally spaced
// intervals, including empty intervals. The last upper bound is inclusive.
export type LibraryDistribution = {
  total: number;
  bins: { min: number; max: number; count: number }[];
};
export type LibraryHistogramReader = {
  unitNames?: readonly [string, string];
  histogram(field: string, signal: AbortSignal): Promise<LibraryDistribution>;
};

export type MapHistogramAxisScale = "linear" | "log-shifted" | "time";

export type MapHistogramStrategy =
  | "freedman-diaconis"
  | "sturges"
  | "sqrt"
  | "calendar"
  | "native";

export type MapHistogramQuality = "exact" | "sampled" | "fallback";
export type MapHistogramSource = "smart" | "kepler-native" | "empty";

export type MapSmartHistogram = {
  bins: MapFilterHistogramBin[];
  originalDomain: [number, number] | null;
  displayDomain: [number, number] | null;
  observedDomain: [number, number] | null;
  observedCount: number;
  scannedRowCount: number;
  sampleSize: number | null;
  strategy: MapHistogramStrategy;
  quality: MapHistogramQuality;
  source: MapHistogramSource;
  axisScale: MapHistogramAxisScale;
  fallbackReason: string | null;
};
