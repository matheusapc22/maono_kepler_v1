import type { Deck } from "@deck.gl/core/typed";

type Renderer = Pick<Deck, "isInitialized" | "props" | "setProps" | "getViewports">;
type Camera = { longitude: number; latitude: number; zoom: number };

// Deck 8.9's React wrapper schedules an extra React render for geographic
// children on every change of view. An offline, solid background has no
// geographic content. In that case Deck can draw directly on its own loop.
export function solidBackground(style: unknown) {
  if (!style || typeof style !== "object" || !("layers" in style)) return false;
  return Array.isArray(style.layers) && style.layers.every(layer => layer?.type === "background");
}

export function beginDeckFlight(deck: Renderer | null) {
  if (!deck?.isInitialized || deck.props.viewState || deck.getViewports().length !== 1) return null;
  const render = deck.props._customRender;
  if (typeof render !== "function") return null;
  let active = true;
  return {
    move(view: Camera) {
      if (!active || !deck.isInitialized) return false;
      deck.setProps({ initialViewState: view, _customRender: null });
      return true;
    },
    restore() {
      if (!active) return;
      active = false;
      if (deck.isInitialized) deck.setProps({ _customRender: render });
    },
  };
}
