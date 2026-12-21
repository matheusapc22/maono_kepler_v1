import type { TerritorySelection } from "./useTerritorySelection";
import type { CatalogMapLoad } from "./catalog-return";
import { createContext } from "react";
import type { CatalogScope } from "./maono-catalog";

// The outlet changes presentation only. Kepler keeps ownership of import
// actions, progress, notifications and async completion in its Redux state.
export const AddDataDockContext = createContext<{
  target: HTMLDivElement | null;
  enabled: boolean;
  catalog: CatalogScope;
  selection: TerritorySelection;
  setSaveTarget: (node: HTMLDivElement | null) => void;
  saveTarget: HTMLDivElement | null;
  onMapLoaded: (identity: CatalogMapLoad | null) => void;
  focusCatalog: { current: boolean };
  close: () => void;
} | null>(null);
