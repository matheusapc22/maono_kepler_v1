import { createContext } from "react";
import type { MapStyle } from "@kepler.gl/reducers";

/** Scoped to the current editor. Independent exports keep using the saved style. */
export type BasemapTrial = {
  mapStyle: MapStyle;
  onError: () => void;
};

export const BasemapTrialContext = createContext<BasemapTrial | null>(null);

// The download and provisional draw must both finish before a new save.
export const BasemapPendingContext = createContext(false);
