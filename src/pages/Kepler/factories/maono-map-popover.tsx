// SPDX-License-Identifier: MIT

import { useContext, useMemo, useLayoutEffect, useRef, useState, type ComponentProps } from "react";
import { SectorFocusContext } from "../components/maono-map-shell/sector-focus";
import { createPortal } from "react-dom";

import {
  MapPopoverFactory,
  getSelectedFeature,
} from "@kepler.gl/components";

import { IBGE_ID } from "../components/maono-map-shell/ibge-id.ts";
import { protectSectorSelection } from "../components/maono-layer-panel/sector-copy.ts";
import GeometryFilterMenu from "../components/map-overlay/GeometryFilterMenu";
import { isPolygonGeometryFeature } from "../engine-adapter/geometry-filter-command.ts";
import "./maono-map-popover.css";
import "../components/map-overlay/geometry-filter-ui.css";
import "../components/map-overlay/geometry-filter-runtime.css";

function clamp(value: number, minimum: number, maximum: number) {
  return Math.min(Math.max(value, minimum), maximum);
}

function tooltipPosition({ x, y, container, expanded }: Pick<ComponentProps<ReturnType<typeof MapPopoverFactory>>, "x" | "y" | "container"> & { expanded: boolean }) {
  const bounds = container?.getBoundingClientRect?.();
  const viewportWidth = typeof window !== "undefined" ? window.innerWidth : 1280;
  const viewportHeight = typeof window !== "undefined" ? window.innerHeight : 800;
  const anchorX = (bounds?.left || 0) + Number(x || 0);
  const anchorY = (bounds?.top || 0) + Number(y || 0);
  const estimatedWidth = expanded ? 390 : 320;
  const estimatedHeight = expanded ? 560 : 260;
  const gap = 16;

  const placeLeft = anchorX + gap + estimatedWidth > viewportWidth - 12;
  const left = placeLeft
    ? anchorX - estimatedWidth - gap
    : anchorX + gap;
  const top = clamp(
    anchorY + 12,
    12,
    Math.max(12, viewportHeight - estimatedHeight - 12),
  );

  return {
    left: clamp(left, 12, Math.max(12, viewportWidth - estimatedWidth - 12)),
    top,
  };
}

function layerName(layerHoverProp: ComponentProps<ReturnType<typeof MapPopoverFactory>>["layerHoverProp"]) {
  return String(
    layerHoverProp?.layer?.config?.label ??
      layerHoverProp?.layer?.id ??
      "Camada",
  );
}

function GeometryFilterIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M4 6.5 9 3l5 2 6-2v14.5L15 21l-5-2-6 2V6.5Z" />
      <path d="M9 3v16M14 5v16" />
    </svg>
  );
}

MaonoMapPopoverFactory.deps = MapPopoverFactory.deps;

/**
 * Tooltip visual próprio da Maõno. O conteúdo configurado de atributos ainda
 * vem do Kepler, mas o shell e a gestão do Polygon Filter pertencem à Maõno.
 * A filtragem espacial fica recolhida até o usuário acionar explicitamente
 * "Filtrar por geometria".
 */
export function MaonoMapPopoverFactory(MapPopoverContent: Parameters<typeof MapPopoverFactory>[0]) {
  const MaonoMapPopover = ({
    x,
    y,
    frozen,
    coordinate,
    layerHoverProp,
    isBase,
    zoom,
    container,
    onClose,
  }: ComponentProps<ReturnType<typeof MapPopoverFactory>>) => {
    const [filterMenuOpen, setFilterMenuOpen] = useState(false);
    const content = useRef<HTMLDivElement>(null);
    const restricted = layerHoverProp?.layer?.config?.dataId === IBGE_ID;
    const tableOpen = useContext(SectorFocusContext)?.tableOpen;
    useLayoutEffect(() => {
      if (restricted && tableOpen && frozen) onClose();
    }, [restricted, tableOpen, frozen, onClose]);
    const [copyBlocked, setCopyBlocked] = useState(false);
    useLayoutEffect(() => {
      const node = content.current;
      if (!restricted || !node) return;
      let timeout: number | undefined;
      const release = protectSectorSelection(node, () => {
        setCopyBlocked(true);
        window.clearTimeout(timeout);
        timeout = window.setTimeout(() => setCopyBlocked(false), 4500);
      });
      return () => {
        release();
        window.clearTimeout(timeout);
        setCopyBlocked(false);
      };
    }, [restricted, container?.ownerDocument]);
    const feature = useMemo(
      () => (frozen ? getSelectedFeature(layerHoverProp) : null),
      [frozen, layerHoverProp],
    );
    const sourceLayerId = String(layerHoverProp?.layer?.id ?? "").trim() || null;
    const canManageGeometry = Boolean(
      frozen && feature && isPolygonGeometryFeature(feature),
    );
    const position = tooltipPosition({
      x,
      y,
      container,
      expanded: canManageGeometry && filterMenuOpen,
    });

    if (typeof document === "undefined") return null;

    const root = container?.ownerDocument?.body ?? document.body;

    return createPortal(
      <aside
        className={`maono-map-tooltip${frozen ? " is-frozen" : " is-hover"}${filterMenuOpen ? " has-geometry-menu" : ""}`}
        style={position}
        aria-label={`Informações da camada ${layerName(layerHoverProp)}`}
      >
        <header className="maono-map-tooltip__header">
          <span className="maono-map-tooltip__heading">
            <small>{isBase ? "Camada principal" : frozen ? "Seleção" : "Informação"}</small>
            <strong>{layerName(layerHoverProp)}</strong>
          </span>
          {frozen ? (
            <button
              type="button"
              className="maono-map-tooltip__close"
              onClick={onClose}
              aria-label="Fechar tooltip"
            >
              ×
            </button>
          ) : null}
        </header>

        <div className="maono-map-tooltip__body">
          {restricted && copyBlocked && (
            <p role="status" data-maono-copy-blocked="">
              Os dados do setor estão disponíveis apenas para consulta.
            </p>
          )}
          <div ref={content} className="maono-map-tooltip__content" data-maono-restricted={restricted || undefined}>
            <MapPopoverContent
              coordinate={coordinate}
              zoom={zoom}
              layerHoverProp={layerHoverProp}
            />
          </div>

          {canManageGeometry ? (
            <div className="maono-map-tooltip__geometry-action">
              <button
                type="button"
                className={filterMenuOpen ? "is-open" : ""}
                onClick={() => setFilterMenuOpen((current) => !current)}
                aria-haspopup="menu"
                aria-expanded={filterMenuOpen}
              >
                <GeometryFilterIcon />
                <span>Filtrar por geometria</span>
                <b aria-hidden="true">{filterMenuOpen ? "⌃" : "⌄"}</b>
              </button>

              {filterMenuOpen && feature ? (
                <div
                  className="maono-map-tooltip__geometry-dropdown"
                  role="menu"
                  aria-label="Filtragem espacial"
                >
                  <GeometryFilterMenu
                    feature={feature}
                    sourceLayerId={sourceLayerId}
                    onExit={() => setFilterMenuOpen(false)}
                  />
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      </aside>,
      root,
    );
  };

  MaonoMapPopover.displayName = "MaonoMapPopover";
  return MaonoMapPopover;
}
