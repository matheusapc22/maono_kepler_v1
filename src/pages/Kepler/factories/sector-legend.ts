import { createElement, type ComponentProps } from "react";
import { LayerLegendContentFactory } from "@kepler.gl/components";
import { classesForLayer } from "../components/maono-map-shell/sector-classes";
import { SectorLegend } from "../components/maono-layer-panel/SectorLegend";

function SectorLegendContentFactory(...deps: Parameters<typeof LayerLegendContentFactory>) {
  const Native = LayerLegendContentFactory(...deps);
  return function LegendContent(props: ComponentProps<typeof Native>) {
    const spec = props.layer.type === "vectorTile" ? classesForLayer(props.layer.config) : null;
    return spec ? createElement(SectorLegend, { spec }) : createElement(Native, props);
  };
}
SectorLegendContentFactory.deps = LayerLegendContentFactory.deps;

export function replaceSectorLegend() {
  return [LayerLegendContentFactory, SectorLegendContentFactory];
}
