// Keep only pixels, never an old tile source, while the authorized query changes.
// Both WebGL canvases have preserveDrawingBuffer enabled by the editor.
export function holdTerritoryFrame(host: HTMLDivElement | null) {
  const surface = host?.parentElement;
  if (!host || !surface || host.childElementCount) return;
  const rect = host.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  const frame = document.createElement("canvas");
  const scale = Math.min(1, 1920 / rect.width, 1280 / rect.height);
  frame.width = Math.round(rect.width * scale);
  frame.height = Math.round(rect.height * scale);
  frame.dataset.maonoNoPreview = "true";
  try {
    const ctx = frame.getContext("2d");
    if (!ctx) return;
    ctx.scale(scale, scale);
    const sources = Array.from(surface.querySelectorAll<HTMLCanvasElement>(".maono-kepler-viewport canvas"));
    // The basemap sits behind Deck regardless of the order of their DOM nodes.
    const overlay = (c: HTMLCanvasElement) => Number(!c.matches(".mapboxgl-canvas,.maplibregl-canvas"));
    let captured = false;
    for (const source of sources.sort((a,b) => overlay(a) - overlay(b))) {
      const box = source.getBoundingClientRect();
      if (!box.width || !box.height || !source.width || !source.height) continue;
      ctx.drawImage(source, box.left - rect.left, box.top - rect.top, box.width, box.height);
      captured = true;
    }
    if (captured) host.appendChild(frame);
  } catch {
    // A canvas that cannot be copied must not prevent the filter from running.
  }
}
export function releaseTerritoryFrame(host: HTMLDivElement | null) {
  const frame = host?.firstElementChild;
  if (frame instanceof HTMLCanvasElement) {
    frame.width = frame.height = 0;
    frame.remove();
  }
}
