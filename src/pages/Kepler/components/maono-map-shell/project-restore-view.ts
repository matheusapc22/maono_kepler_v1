import { IBGE_ID } from "./ibge-id.ts";
import { restoreProjectPresentation, type ProjectPresentation } from "./project-presentation.ts";

type Dict = Record<string, unknown>;
type Runtime = {
  datasets: object;
  layers: readonly { id: string; config: { dataId?: unknown } }[];
  layerOrder: readonly string[];
  splitMaps: readonly { layers: object }[];
};
function check(ok: unknown): asserts ok {
  if (!ok) throw new TypeError("A apresentação não corresponde ao mapa aberto.");
}
function object(value: unknown): Dict {
  check(value && typeof value === "object" && !Array.isArray(value));
  return value as Dict;
}

// Verify both the stored and live binding before touching Redux. Keep all
// user data in place. Only the new layer is passed to Kepler for hydration.
export function prepareTerritoryView(saved: unknown, vis: Runtime) {
  const project = object(saved);
  const input = object(project.maono).labTilesPresentation;
  const full = restoreProjectPresentation(project, input);
  const config = object(full.config);
  const state = object(object(config.config ?? config).visState);
  const { index, tooltip, split } = input as ProjectPresentation;
  check(Array.isArray(state.layers) && Array.isArray(project.datasets));
  const layer = object(state.layers[index]);
  // This detached copy is about to enter the tile renderer. In the Maõno
  // catalog the scale belongs to the publication, even on a legacy project.
  const appearance = object(layer.config).visConfig;
  if (appearance && object(appearance).dynamicColor === true) {
    object(appearance).dynamicColor = false;
  }
  const id = String(layer.id);
  const local = state.layers.map(row => object(row).id);
  local.splice(index, 1);
  const tableIds = project.datasets.map(row => row?.data?.id ?? row?.info?.id ?? row?.id);
  check(layer.id === id && id !== IBGE_ID && typeof object(layer.config).isVisible === "boolean");
  const order = [...vis.layerOrder];
  const visible = object(layer.config).isVisible && (!split.length || split.some(Boolean));

  // Repeat after the async dataset action. A late result must not overwrite
  // another layer, a different project or a user's intervening rearrangement.
  function matches(current: Runtime) {
    return current.layers.length === local.length && current.layerOrder.length === local.length &&
      current.layerOrder.every((key, i) => key === local[i]) &&
      current.layers.every(row => row.id !== id && row.config.dataId !== IBGE_ID) &&
      current.splitMaps.length === split.length && current.splitMaps.every(view => !Object.hasOwn(view.layers, id)) &&
      Object.keys(current.datasets).filter(key => key !== IBGE_ID).length === tableIds.length &&
      tableIds.every(key => Object.hasOwn(current.datasets, key));
  }
  check(matches(vis));
  order.splice(index, 0, id);
  return { id, order, layer, visible, matches, split: [...split], tooltip: structuredClone(tooltip) };
}
