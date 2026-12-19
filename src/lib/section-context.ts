import { createContext, useContext } from "react";
import type { SectionCache } from "./section-cache";

export type Panel = "metrics" | "knowledge" | "feedback" | "cases" | "exports";
export type Panels = Record<Panel, boolean>;

// null while checking, undefined when talking to an older server.
export const PanelContext = createContext<Panels | null | undefined>(undefined);
export const usePanelAvailability = () => useContext(PanelContext);

export const TicketCacheContext = createContext<SectionCache | null>(null);
export const useTicketAuxiliaryCache = () => useContext(TicketCacheContext);
