import { Component, useMemo, useState, type ComponentProps, type ReactNode } from "react";
import { Deck } from "@deck.gl/core";
import { createPreviewMapContainer } from "../factories/capture-render-generation";
import { registerMaonoCaptureDeckRuntime } from "./capture-render-generation";

const PreviewMapContainer = createPreviewMapContainer();
type MapProps = ComponentProps<typeof PreviewMapContainer>;

export function DesktopView(props: MapProps) {
  const index = props.index ?? 0;
  // On the first mount Kepler's onWebGLInitialized can fire before its React
  // ref has a Deck instance. Use DeckGL's Deck constructor hook instead.
  const PreviewDeck = useMemo(() => class extends Deck {
    private readonly unregister = registerMaonoCaptureDeckRuntime(this, index);
    finalize() {
      this.unregister();
      super.finalize();
    }
  }, [index]);
  // Kepler only constructs effects after the first viewport is available.
  const [, setReady] = useState(false);
  return <PreviewMapContainer {...props} desktopPreview
    deckGlProps={{ ...props.deckGlProps, Deck: PreviewDeck }}
    deckRenderCallbacks={{ onDeckLoad: () => setReady(true) }} />;
}

export class PreviewBoundary extends Component<{ fail: () => void; children: ReactNode }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch() { this.props.fail(); }
  render() { return this.state.failed ? null : this.props.children; }
}
