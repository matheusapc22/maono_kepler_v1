import { createContext } from "react";
import type { CatalogScope } from "./maono-catalog";

// The outlet changes presentation only. Kepler keeps ownership of import
// actions, progress, notifications and async completion in its Redux state.
export const AddDataDockContext = createContext<{
  target: HTMLDivElement | null;
  enabled: boolean;
  catalog: CatalogScope;
  close: () => void;
} | null>(null);
