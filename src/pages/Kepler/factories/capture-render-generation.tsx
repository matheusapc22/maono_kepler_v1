import { subscribePointClusterStore, getPointClusterSnapshot } from "../clustering/point-cluster-store.ts";
import React, { useCallback, useContext, useEffect, useRef, useSyncExternalStore } from "react";
import { BasemapTrialContext } from "../engine-adapter/basemap-trial-context";
import { MapContainerFactory } from "@kepler.gl/components";
import { FlightCameraBridge } from "../engine-adapter/flight-camera";
import type { Deck } from "@deck.gl/core/typed";
import { solidBackground } from "../engine-adapter/deck-flight";
import { NATIONAL } from "../components/maono-map-shell/national";
import { confirmSectorPaint, linkSectorTiles } from "../components/maono-map-shell/MaonoVectorTileLayer";
import { SectorFocusContext } from "../components/maono-map-shell/sector-focus";
import { acknowledgeMaonoDeckRender, recordMaonoDeckRenderInputs, registerMaonoCaptureStyleRuntime, registerMaonoCaptureDeckRuntime, taggedCaptureMapStyle } from "../thumbnail/capture-render-generation";

const measureFlight = typeof window !== "undefined" && window.location.port === "4197" &&
  new URLSearchParams(window.location.search).get("validarVoo") === "1";

CaptureMapContainerFactory.deps = MapContainerFactory.deps;
// Kepler dependency injection exports a factory, not a hot-reloadable component.
// eslint-disable-next-line react-refresh/only-export-components
function CaptureMapContainerFactory(...deps: Parameters<typeof MapContainerFactory>) {
  const MapContainer = MapContainerFactory(...deps);
  function CaptureMapContainer({ desktopPreview, ...originalProps }: React.ComponentProps<typeof MapContainer> & { desktopPreview?: boolean }) {
    // Let the live renderer test a candidate without changing the style saved by Redux.
    const candidate = useContext(BasemapTrialContext);
    const link = useContext(SectorFocusContext);
    const sectorLink = !desktopPreview && !originalProps.isExport ? link : null;
    const trial = !desktopPreview && !originalProps.isExport ? candidate : null;
    const props = trial ? { ...originalProps, mapStyle: trial.mapStyle } : originalProps;
    const actions = props.visStateActions;
    const visStateActions = React.useMemo(() => {
      if (!sectorLink?.focus) return actions;
      return {
        ...actions,
        onLayerClick(info: Parameters<typeof actions.onLayerClick>[0]) {
          // An empty Deck pick is distinct from null (closing a tooltip or drawing).
          if (info?.picked === false && !info.layer) sectorLink.clear();
          return actions.onLayerClick(info);
        },
      };
    }, [actions, sectorLink]);
    function pickSector(code: string) {
      if (!sectorLink) return false;
      if (sectorLink.focus?.code === code) {
        sectorLink.clear();
        // Consume the second click so Kepler cannot pin the same popup again.
        if (!sectorLink.tableOpen) actions.onMapClick();
        return true;
      }
      sectorLink.pick(code);
      return sectorLink.tableOpen;
    }
    const errors = trial ? { onError: trial.onError } : {};
    // A same-zoom Redux update can be memoized away. Subscribe at the actual
    // MapContainer boundary so external policy changes construct new layers.
    // This requests work only; provenance still comes from produced layers.
    useSyncExternalStore(subscribePointClusterStore, getPointClusterSnapshot, getPointClusterSnapshot);
    const latestProps = useRef(props);
    latestProps.current = props;
    const release = useRef({ bottom: () => {}, top: () => {}, deck: () => {} });
    useEffect(() => () => { release.current.bottom(); release.current.top(); release.current.deck(); }, []);
    const localBasemap = useRef<{getStyle: () => unknown} | null>(null);
    const bottomRef = useCallback((ref: any, index?: number) => {
      localBasemap.current = ref?.getMap?.() ?? null;
      release.current.bottom();
      release.current.bottom = registerMaonoCaptureStyleRuntime("bottom", ref?.getMap?.(), latestProps.current.index || 0);
      latestProps.current.getMapboxRef?.(ref, index);
    }, []);
    const topRef = useCallback((ref: any) => {
      release.current.top();
      release.current.top = registerMaonoCaptureStyleRuntime("top", ref?.getMap?.(), latestProps.current.index || 0);
      const existing = latestProps.current.topMapContainerProps?.ref;
      if (typeof existing === "function") existing(ref);
      else if (existing) existing.current = ref;
    }, []);
    const renderedDeck = useRef<Deck | null>(null);
    const flightRenderer = useCallback(() => {
      const { mapStyle, bottomMapContainerProps, topMapContainerProps } = latestProps.current;
      const topStyle = topMapContainerProps?.mapStyle ?? mapStyle.topMapStyle;
      const base = localBasemap.current?.getStyle?.() ?? bottomMapContainerProps?.mapStyle ?? mapStyle.bottomMapStyle;
      if (!solidBackground(base) || (topStyle && !solidBackground(topStyle))) return null;
      return renderedDeck.current;
    }, []);
    const deckInitialized = useCallback((deck: any, gl: any) => {
      renderedDeck.current = deck;
      release.current.deck(); release.current.deck = registerMaonoCaptureDeckRuntime(deck, latestProps.current.index || 0);
      latestProps.current.onDeckInitialized?.(deck, gl);
    }, []);
    const bottom = taggedCaptureMapStyle(props.bottomMapContainerProps?.mapStyle ?? props.mapStyle.bottomMapStyle);
    const top = props.mapStyle.topMapStyle ? taggedCaptureMapStyle(props.topMapContainerProps?.mapStyle ?? props.mapStyle.topMapStyle) : null;
    const original = props.deckRenderCallbacks;
    const deckRenderCallbacks = {
      ...original,
      onDeckRender(deckProps: Record<string, unknown>) {
        const base = original?.onDeckRender ? original.onDeckRender(deckProps) : deckProps;
        const result = base && sectorLink
          ? { ...base, layers: linkSectorTiles(base.layers, sectorLink.focus?.code, pickSector) }
          : base;
        if (result) recordMaonoDeckRenderInputs(result, props);
        return result;
      },
      onDeckAfterRender(deckProps: Record<string, unknown>) {
        original?.onDeckAfterRender?.(deckProps);
        acknowledgeMaonoDeckRender(deckProps);
        if (NATIONAL && !desktopPreview && !props.isExport) confirmSectorPaint(deckProps.layers);
        if (NATIONAL && !renderedDeck.current) {
          // Some Kepler mounts initialize WebGL before passing the Deck ref.
          const layers = deckProps.layers as Array<{ context?: { deck?: Deck } }> | undefined;
          renderedDeck.current = layers?.flat().find(layer => layer?.context?.deck)?.context?.deck ?? null;
        }
        if (measureFlight) {
          const view = renderedDeck.current?.getViewports?.()[0];
          const sector = Array.isArray(deckProps.layers) && deckProps.layers.flat(3).find(layer => layer?.props?.tileSource?.grid);
          const tiles = sector?.state?.tileset?.tiles as { id: string; isVisible: boolean; content?: {features?: unknown[]} }[] | undefined;
          const grid = tiles?.filter(tile => tile.isVisible && tile.content?.features?.length).map(tile => tile.id).sort().join(",");
          if (view && "longitude" in view && "latitude" in view) window.dispatchEvent(new CustomEvent("maono:flight-paint", {
            detail: { position: [view.longitude, view.latitude, view.zoom], direct: !renderedDeck.current?.props._customRender,
              grid, plan: sector?.props?.tileSource?.grid?.metrics },
          }));
        }
      },
    };
    return <>
      {NATIONAL && !desktopPreview && !props.isExport && !props.index && !props.mapState?.isSplit &&
        <FlightCameraBridge renderer={flightRenderer} />}
      <MapContainer {...props} visStateActions={visStateActions} deckRenderCallbacks={deckRenderCallbacks} getMapboxRef={bottomRef} onDeckInitialized={desktopPreview ? undefined : deckInitialized}
      bottomMapContainerProps={{ ...props.bottomMapContainerProps, ...errors, ...(bottom ? { mapStyle: bottom.style } : {}) }}
      topMapContainerProps={{ ...props.topMapContainerProps, ...errors, ...(top ? { mapStyle: top.style } : {}), ref: topRef }} />
    </>;
  }
  CaptureMapContainer.displayName = "MaonoCaptureRenderGeneration";
  return CaptureMapContainer;
}

export function replaceCaptureMapContainer() {
  return [MapContainerFactory, CaptureMapContainerFactory];
}

// Only the map surfaces belong in an export. Do not mount editor controls,
// popovers or the interactive drawing UI in the independent React tree.
export function createPreviewMapContainer() {
  const noUi = () => null;
  // SDK parameters include static fields for the interactive controls, which
  // the map container never reads when rendering its JSX placeholders.
  return CaptureMapContainerFactory(...[noUi, noUi, noUi] as unknown as Parameters<typeof MapContainerFactory>);
}
