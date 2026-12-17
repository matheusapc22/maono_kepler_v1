import type { ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { MapViewStateContextProvider } from "@kepler.gl/components";
import { DEFAULT_MAPBOX_API_URL } from "@kepler.gl/constants";
import { theme } from "@kepler.gl/styles";
import { ThemeProvider } from "styled-components";
import { CLOUD_PROVIDERS_CONFIGURATION } from "../constants/default-settings";
import { DesktopView, PreviewBoundary } from "./DesktopView";
import { PREVIEW_HEIGHT, PREVIEW_WIDTH } from "./capture-pixels";
import { captureViews, maonoCaptureDeckRuntimes, maonoCaptureStyleRuntimes } from "./capture-render-generation";
import { boundedCaptureWait, captureAbortError, throwIfCaptureAborted } from "./capture-waits";

type MapProps = ComponentProps<typeof DesktopView>;
const noop = () => undefined;

// Kepler's export mode still dispatches loading, error and resize actions.
// Keep these local. No Redux provider, editor observer, navigation or save UI.
function exportActions(fail: () => void) {
  return {
    visStateActions: {
      layerSetIsValid: fail, setLoadingIndicator: noop, onLayerHover: noop,
      layerConfigChange: noop, layerFilteredItemsChange: noop, wmsFeatureInfo: noop,
      onLayerClick: noop, setFeatures: noop, setSelectedFeature: noop,
    } as unknown as MapProps["visStateActions"],
    uiStateActions: { addNotification: fail } as unknown as MapProps["uiStateActions"],
    mapStateActions: { updateMap: noop } as unknown as MapProps["mapStateActions"],
  };
}

/** The supplied state is the same immutable Redux revision used by the save
 * serializer. Keep data/layer identities for provenance, but never share GPU
 * effects or a viewport controller with the interactive map. */
export async function mountDesktopPreview(clicked: any, signal: AbortSignal, isCurrent: () => boolean) {
  throwIfCaptureAborted(signal);
  if (!isCurrent()) throw captureAbortError();
  const views = captureViews(clicked.mapState);
  const width = PREVIEW_WIDTH / views.length;
  const height = PREVIEW_HEIGHT;
  const state = {
    ...clicked,
    mapState: { ...clicked.mapState, width, height, transitionDuration: 0 },
    visState: {
      ...clicked.visState, hoverInfo: null, clicked: null,
      effects: clicked.visState.effects.map((effect: { clone: () => unknown }) => effect.clone()),
    },
  };

  const root = document.createElement("div");
  root.dataset.maonoDesktopPreview = "true";
  root.setAttribute("aria-hidden", "true");
  root.inert = true;
  root.style.cssText = `position:fixed;left:-10000px;top:0;width:${PREVIEW_WIDTH}px;height:${height}px;display:flex;pointer-events:none;overflow:hidden;contain:strict`;
  let failed = false;
  const fail = () => { failed = true; };
  const actions = exportActions(fail);
  const mapProps = { interactive: false, reuseMaps: false, pixelRatio: 1, preserveDrawingBuffer: true, onError: fail };
  const tree = createRoot(root);
  const release = () => {
    // MapLibre releases its own contexts. Deck finalizes its resources but
    // leaves the context alive until GC, which can evict the editor on phones.
    const contexts = maonoCaptureDeckRuntimes(root).map(({ deck }) =>
      deck.canvas?.getContext("webgl2") ?? deck.canvas?.getContext("webgl"));
    try { tree.unmount(); } finally {
      root.remove();
      for (const gl of contexts) if (gl && !gl.isContextLost()) gl.getExtension("WEBGL_lose_context")?.loseContext();
    }
  };
  try {
    document.body.appendChild(root);
    tree.render(
      <PreviewBoundary fail={fail}>
        <ThemeProvider theme={theme}>
          {views.map(({ index, camera }) => {
            const viewport = { ...state.mapState, ...camera };
            return (
              <div key={index} style={{ width, height }}>
                <MapViewStateContextProvider mapState={viewport}>
                  <DesktopView {...actions} index={index} primary={false} isExport readOnly
                    mapState={viewport} visState={state.visState} mapStyle={state.mapStyle}
                    mapControls={clicked.uiState.mapControls} activeSidePanel={null} theme={theme}
                    mapboxApiAccessToken={CLOUD_PROVIDERS_CONFIGURATION.MAPBOX_TOKEN}
                    mapboxApiUrl={DEFAULT_MAPBOX_API_URL}
                    bottomMapContainerProps={mapProps} topMapContainerProps={mapProps}
                    deckGlProps={{ id: `maono-preview-deck-${index}`, useDevicePixels: false,
                      style: { mixBlendMode: state.visState.overlayBlending }, glOptions: { preserveDrawingBuffer: true } }} />
                </MapViewStateContextProvider>
              </div>
            );
          })}
        </ThemeProvider>
      </PreviewBoundary>,
    );
    // Wait only for refs here. The shared capture gate still requires a real
    // draw with the clicked camera, style, datasets, filters and cluster policy.
    await boundedCaptureWait<void>((resolve, reject) => {
      let frame = 0;
      const check = () => {
        if (!isCurrent() || !root.isConnected) return reject(captureAbortError());
        if (failed) return reject(new Error("CAPTURE_DESKTOP_RENDER_FAILED"));
        const styles = maonoCaptureStyleRuntimes(root);
        const decks = maonoCaptureDeckRuntimes(root);
        const ready = views.every(({ index }) =>
          styles.filter(entry => entry.index === index).length === (state.mapStyle.topMapStyle ? 2 : 1)
          && decks.some(entry => entry.index === index));
        if (ready) resolve();
        else frame = requestAnimationFrame(check);
      };
      frame = requestAnimationFrame(check);
      return () => cancelAnimationFrame(frame);
    }, signal, 8000, "desktop-mount");
    return { root, state, release, failed: () => failed };
  } catch (error) {
    release();
    throw error;
  }
}
