import { WebMercatorViewport } from "@deck.gl/core";
import { polygons } from "./sector-area-union";
import { useMemo } from "react";
import { createPortal } from "react-dom";

import type { MapViewportSummary } from "../../engine-adapter/types";
import { type SectorArea } from "../maono-map-shell/sector-area";
import { viewportArea } from "../maono-map-shell/viewport-area";
import { useFlightViewport } from "../../engine-adapter/flight-camera";
import { findMapCanvasSurface, useMapCanvasRect } from "../map-overlay/useMapCanvasRect";
import "./sector-area.css";

type Props = {
  area: SectorArea;
  viewport: MapViewportSummary | null;
};

// Keep the applied outline on the map even while the tools menu is closed.
// The drawing canvas and all pointer handling belong to the map overlay.
export function SectorAreaOutline({ area, viewport: baseViewport }: Props) {
  const viewport = useFlightViewport(baseViewport);
  const rect = useMapCanvasRect();
  const map = useMemo(() => viewport && viewport.width > 0 && viewport.height > 0
    ? new WebMercatorViewport(viewport) : null, [viewport]);
  const host = rect && (findMapCanvasSurface()?.closest<HTMLElement>(".maono-map-runtime__map") ??
    document.querySelector<HTMLElement>(".maono-map-runtime__map"));
  if (area.mode !== "drawn" || !rect || !host || !map || !viewport) return null;
  const origin = host.getBoundingClientRect();
  const rings = polygons(area).flatMap(polygon => polygon.map(ring => ring.slice(0, -1)));
  const projected = rings.map(ring => ring.map(point => {
    const [x, y] = map.project(point);
    return [x * rect.width / viewport.width, y * rect.height / viewport.height];
  }));
  const path = projected.map(ring => "M" + ring.join("L") + "Z").join(" ");

  return createPortal(
    <svg className="maono-sector-area-overlay" aria-hidden="true"
      data-maono-no-preview="true" viewBox={`0 0 ${rect.width} ${rect.height}`}
      style={{ left: rect.left - origin.left, top: rect.top - origin.top, width: rect.width, height: rect.height }}>
      <path d={path} fillRule="evenodd" />
      {projected.map((points, i) => <g key={i}>
        {points.map(([x, y], j) => <circle key={j} cx={x} cy={y} r={3} />)}
      </g>)}
    </svg>, host,
  );
}

// These commands only affect the sector layer. Drawing a new filter for any
// combination of layers uses the common action in AnalysisToolMenu.
export function SectorAreaActions({ area, viewport, onChange, onExtend }: Props & {
  onChange: (next: SectorArea) => void;
  onExtend: () => void;
}) {
  const visible = area.mode === "territory" ? viewportArea(viewport) : null;
  return <>
    {visible && (
      <button type="button" role="menuitem" onClick={() => onChange(visible)}>
        <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor">
          <path d="M3 9V4h5m8 0h5v5m0 6v5h-5M8 20H3v-5" />
          <rect x="7" y="8" width="10" height="8" rx="1" />
        </svg>
        <span><strong>Área visível do IBGE</strong><small>Acompanhar o zoom e o movimento do mapa</small></span>
      </button>
    )}
    {area.mode !== "territory" && (
      <button type="button" role="menuitem" onClick={() => onChange({ mode: "territory" })}>
        <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor">
          <path d="m3 13 10-10 8 8-10 10H8l-5-5Zm4-4 8 8m-5 4h12" />
        </svg>
        <span><strong>Limpar recorte do IBGE</strong><small>Manter os demais filtros e seleções</small></span>
      </button>
    )}
    {area.mode === "drawn" && (
      <button type="button" role="menuitem" onClick={onExtend}>
        <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor">
          <path d="M3 6 13 3l4 7-7 7-7-3ZM18 13v9m-4.5-4.5h9" />
        </svg>
        <span><strong>Adicionar parte ao recorte</strong><small>Ampliar a área desenhada do IBGE</small></span>
      </button>
    )}
  </>;
}
