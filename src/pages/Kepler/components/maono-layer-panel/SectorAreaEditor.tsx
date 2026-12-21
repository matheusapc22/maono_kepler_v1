import { WebMercatorViewport } from "@deck.gl/core";
import { union } from "polyclip-ts";
import { useEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import { createPortal } from "react-dom";

import type { useKeplerState } from "../../hooks/useKeplerState";
import { isSectorArea, type Position, type SectorArea } from "../maono-map-shell/sector-area";
import { viewportArea } from "../maono-map-shell/viewport-area";
import { screenToMarkerOrigin } from "../map-overlay/marker-projection";
import { findMapCanvasSurface, useMapCanvasRect } from "../map-overlay/useMapCanvasRect";
import "./sector-area.css";

type Props = {
  area: SectorArea;
  onChange: (area: SectorArea) => void;
  viewport: ReturnType<typeof useKeplerState>["viewport"];
};
type Draft = { extend: boolean; parts: Position[][]; points: Position[] };

function polygons(area: SectorArea): Position[][][] {
  if (area.mode !== "drawn") return [];
  return area.geometry.type === "Polygon" ? [area.geometry.coordinates] : area.geometry.coordinates;
}

class DrawingError extends Error {}

function closePart(points: Position[]): Position[][] {
  const ring = [...points, points[0]];
  const geometry = { type: "Polygon" as const, coordinates: [ring] };
  // Validate *before* union. A clipping operation could otherwise turn a
  // self-intersecting bow tie into two apparently valid polygons.
  if (points.length < 3 || !isSectorArea({ mode: "drawn", geometry })) {
    throw new DrawingError("Faça uma parte com pelo menos três pontos distintos, sem cruzar as linhas. Desfaça o último ponto para ajustar.");
  }
  return geometry.coordinates;
}

function combine(area: SectorArea, draft: Draft): SectorArea {
  const parts = [...(draft.extend ? polygons(area) : []), ...draft.parts.map(closePart), closePart(draft.points)];
  const merged = parts.length > 1 ? union(parts[0], ...parts.slice(1)) : parts;
  const next: SectorArea = {
    mode: "drawn",
    geometry: merged.length === 1
      ? { type: "Polygon", coordinates: merged[0] }
      : { type: "MultiPolygon", coordinates: merged },
  };
  if (!merged.length || !isSectorArea(next)) throw new DrawingError("Confira os limites do desenho e reduza o número de pontos.");
  return next;
}

type OverlayProps = {
  viewport: Props["viewport"];
  rings: Position[][];
  onPoint?: (point: Position) => void;
};

// Anchor both overlays to the map's stacking context, below the dock and
// table. Only the draft receives pointer events. Store no screen coordinates.
function AreaOverlay({ viewport, rings, onPoint }: OverlayProps) {
  const rect = useMapCanvasRect();
  const press = useRef<{ id: number; x: number; y: number } | null>(null);
  const map = useMemo(() => viewport && viewport.width > 0 && viewport.height > 0
    ? new WebMercatorViewport(viewport) : null, [viewport]);
  const host = rect && (findMapCanvasSurface()?.closest<HTMLElement>(".maono-map-runtime__map") ??
    document.querySelector<HTMLElement>(".maono-map-runtime__map"));
  if (!rect || !host || !map || !viewport) return null;
  const origin = host.getBoundingClientRect();
  const drawing = !!onPoint;
  const projected = rings.map(ring => ring.map(point => {
    const [x, y] = map.project(point);
    return [x * rect.width / viewport.width, y * rect.height / viewport.height];
  }));
  const path = projected.map(ring => ring.length ? "M" + ring.join("L") + (ring.length >= 3 ? "Z" : "") : "").join(" ");

  function down(event: PointerEvent<SVGSVGElement>) {
    if (!onPoint || !event.isPrimary || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    press.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
    event.currentTarget.setPointerCapture(event.pointerId);
  }
  function up(event: PointerEvent<SVGSVGElement>) {
    const start = press.current;
    if (!start || start.id !== event.pointerId || !onPoint) return;
    press.current = null;
    event.stopPropagation();
    if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > 6) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    const point = screenToMarkerOrigin(event.clientX, event.clientY, bounds, viewport);
    if (point) onPoint([+point.longitude.toFixed(9), +point.latitude.toFixed(9)]);
  }

  return createPortal(
    <svg className="maono-sector-area-overlay" data-drawing={drawing} aria-hidden="true"
      data-maono-no-preview="true" viewBox={`0 0 ${rect.width} ${rect.height}`}
      style={{ left: rect.left - origin.left, top: rect.top - origin.top, width: rect.width, height: rect.height }}
      onPointerDown={down} onPointerUp={up} onPointerCancel={() => { press.current = null; }}
      onLostPointerCapture={() => { press.current = null; }}>
      {drawing && <rect width="100%" height="100%" fill="transparent" />}
      {drawing ? projected.map((ring, i) => ring.length > 1 &&
        <path key={i} d={"M" + ring.join("L") + (ring.length >= 3 ? "Z" : "")} />)
        : <path d={path} fillRule="evenodd" />}
      {projected.map((points, i) => <g key={i}>
        {points.map(([x, y], j) => <circle key={j} cx={x} cy={y} r={drawing ? 4 : 3}
          className={drawing ? "is-draft" : "is-fixed"} />)}
      </g>)}
    </svg>, host,
  );
}

// Mounted by the runtime so the applied outline survives closing the editor.
export function SectorAreaOutline({ area, viewport }: Pick<Props, "area" | "viewport">) {
  if (area.mode !== "drawn") return null;
  const rings = polygons(area).flatMap(polygon => polygon.map(ring => ring.slice(0, -1)));
  return <AreaOverlay rings={rings} viewport={viewport} />;
}

export default function SectorAreaEditor({ area, onChange, viewport }: Props) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState("");
  const visible = useMemo(() => viewport ? viewportArea(viewport) : null, [viewport]);
  const applied = polygons(area);
  const ready = !!viewport && viewport.width > 0 && viewport.height > 0;

  function reset() {
    setDraft(null);
    setError("");
  }
  function start(extend: boolean) {
    setDraft({ extend, parts: [], points: [] });
    setError("");
  }
  function undo() {
    setDraft(d => {
      if (!d) return null;
      if (d.points.length) return { ...d, points: d.points.slice(0, -1) };
      if (!d.parts.length) return d;
      return { ...d, parts: d.parts.slice(0, -1), points: d.parts[d.parts.length - 1] };
    });
    setError("");
  }
  function point(next: Position) {
    if (!draft) return;
    const all = draft.parts.reduce((count, part) => count + part.length + 1, draft.points.length + 2);
    if (all > 2000) {
      setError("O limite é de 2.000 pontos, incluindo os fechamentos. Desfaça um ponto para continuar.");
      return;
    }
    if (draft.points.some(([x, y]) => x === next[0] && y === next[1])) {
      setError("Esse ponto já está no desenho. Para fechar a parte, use Adicionar parte ou Aplicar desenho.");
      return;
    }
    setDraft({ ...draft, points: [...draft.points, next] });
    setError("");
  }
  function finish(more: boolean) {
    if (!draft) return;
    let value: SectorArea;
    try {
      value = combine(area, draft);
    } catch (e) {
      setError(e instanceof DrawingError
        ? e.message : "Não foi possível unir as partes. Desfaça um ponto ou redesenhe a área.");
      return;
    }
    if (more) {
      setDraft({ ...draft, parts: [...draft.parts, draft.points], points: [] });
      setError("");
    } else {
      reset();
      onChange(value);
    }
  }

  const drawing = !!draft;
  useEffect(() => {
    if (!drawing) return;
    function key(event: KeyboardEvent) {
      if (event.target instanceof Element && event.target.closest("input, textarea, select, [contenteditable=true]")) return;
      if (event.key === "Escape") reset();
      else if (event.key === "Backspace") undo();
      else return;
      event.stopPropagation();
      event.preventDefault();
    }
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [drawing]);

  return <section className="maono-sector-area" aria-label="Recorte dos setores" data-mode={area.mode} data-drawing={drawing}>
    <header>
      <strong>Recorte dos setores</strong>
      <span>{area.mode === "territory" ? "Todo o território" : area.mode === "viewport" ? "Segue o mapa"
        : applied.length === 1 ? "1 parte fixa" : `${applied.length} partes fixas`}</span>
    </header>
    {draft ? <>
      <AreaOverlay viewport={viewport} rings={[...draft.parts, draft.points]} onPoint={point} />
      <p>Clique no mapa para marcar ao menos três pontos. A última linha fecha a parte. Áreas sobrepostas serão unidas.</p>
      <span role="status">Parte {draft.parts.length + 1} · {draft.points.length} {draft.points.length === 1 ? "ponto" : "pontos"}</span>
      <div>
        <button type="button" onClick={undo} disabled={!draft.points.length && !draft.parts.length}>Desfazer ponto</button>
        <button type="button" onClick={() => finish(true)} disabled={draft.points.length < 3}>Adicionar parte</button>
        <button type="button" onClick={reset}>Cancelar desenho</button>
        <button type="button" className="is-primary" onClick={() => finish(false)} disabled={draft.points.length < 3}>Aplicar desenho</button>
      </div>
      {error && <p role="alert">{error}</p>}
    </> : <>
      <div>
        <button type="button" disabled={!ready} onClick={() => start(false)}>Desenhar área</button>
        <button type="button" aria-pressed={area.mode === "viewport"} disabled={!visible || area.mode === "viewport"}
          onClick={() => visible && onChange(visible)}>Área visível</button>
        {area.mode === "drawn" && <button type="button" disabled={!ready} onClick={() => start(true)}>Adicionar parte</button>}
        {area.mode !== "territory" && <button type="button" onClick={() => onChange({ mode: "territory" })}>Limpar recorte</button>}
      </div>
      {area.mode === "viewport" && visible && <p>O recorte acompanha o deslocamento e o zoom do mapa.</p>}
    </>}
    {!visible && <p role="alert">{area.mode === "viewport"
      ? "A última área válida está em uso. Aproxime o mapa ou limpe o recorte."
      : "Aproxime o mapa para usar a área visível."}</p>}
  </section>;
}
