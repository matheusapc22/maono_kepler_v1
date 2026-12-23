import { LayerLegendContentFactory, MapLegendPanelFactory } from "@kepler.gl/components";
import { MaonoMapLegendPanelFactory, SectorLegendContentFactory } from "./maono-map-legend-panel.tsx";

export { MaonoMapLegendPanelFactory };

export function replaceMapLegendPanel() {
  return [MapLegendPanelFactory, MaonoMapLegendPanelFactory];
}

export function replaceSectorLegend() {
  return [LayerLegendContentFactory, SectorLegendContentFactory];
}
