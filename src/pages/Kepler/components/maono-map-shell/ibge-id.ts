import type { Territory } from "./territory-selection";
import { NATIONAL } from "./national.ts";

// Stable reference from the 2.5 contract. No session, URL or server state ID.
export const IBGE_ID = "ibge-se-01";
export const SAVE_BLOCKED = "Remova a camada IBGE para salvar";
export const IBGE_CREDIT = "IBGE · Censo 2022";
export const IBGE_LABEL = "Setores censitários · IBGE 2022";
// The navigation envelope is ephemeral. Never reuse the previous extent
// while its replacement is loading, or a tile's clipped geometry after panning.
export function territoryFocus(value: Territory | null): {
  focusBounds: Territory["metadata"]["bounds"] | null; filtered: boolean;
} {
  if (!value) return { focusBounds: null, filtered: false };
  const { analysis: a, summary: s, metadata: meta } = value;
  const otherFilters = a.mode !== "territory" || !!a.selected_ids?.length ||
    !!a.categories?.situacao?.length || !!a.categories?.uf?.length || Object.keys(a.filters ?? {}).length > 0;
  const filtered = otherFilters || !!a.region || !!a.regions?.length;
  let area = s.count === 0 ? null : s.bounds ?? (!filtered ? meta.bounds : null);
  if (NATIONAL && !area && s.count > 0 && !otherFilters && filtered) {
    const codes = new Set(a.region ? [a.region] : a.regions);
    for (const { code, bounds } of meta.regions) {
      if (!codes.has(code)) continue;
      area = area ? [Math.min(area[0], bounds[0]), Math.min(area[1], bounds[1]),
        Math.max(area[2], bounds[2]), Math.max(area[3], bounds[3])] : bounds;
    }
  }
  return { focusBounds: area ? [...area] : null, filtered };
}
export function ibgeRef(dataset: unknown) {
  const ref = (dataset as { metadata?: { maonoLab?: {
    nativeDatasetId: string; count: number | null; mount: string;
    focusBounds?: [number, number, number, number] | null; filtered?: boolean;
    analysis: { dataset: string; revision: string; mode: string };
  } } } | undefined)?.metadata?.maonoLab;
  return ref?.nativeDatasetId === IBGE_ID && ref.analysis?.dataset === "setores" ? ref : null;
}
export function hasIbge(datasets: unknown): boolean {
  return !!ibgeRef((datasets as Record<string, unknown> | undefined)?.[IBGE_ID]);
}

export const territoryKeys = ["labTiles", "labTilesPanel", "labTilesPresentation"] as const;
export function hasStoredTerritory(maono?: Record<string, unknown>) {
  return !!maono && territoryKeys.some(key => Object.hasOwn(maono, key));
}

// Native export and preview cannot serialize the remote layer. Keep the
// reference protected even when no tiles can be loaded in this session.
// Output cannot depend on successful hydration. Reserve the dataset key and
// metadata marker even if the remote reference is partial or under a new key.
export function protectedDataset(id:unknown, dataset:unknown) {
  if (id === IBGE_ID) return true;
  const item = dataset as {id?:unknown; metadata?:object} | undefined;
  return item?.id === IBGE_ID || (!!item?.metadata && Object.hasOwn(item.metadata, "maonoLab"));
}
export function blocksIncompleteOutput(datasets: unknown, maono?: Record<string, unknown>) {
  if (hasStoredTerritory(maono)) return true;
  if (!datasets || typeof datasets !== "object") return false;
  const entries = datasets instanceof Map ? datasets : Object.entries(datasets);
  for (const [id,dataset] of entries) if (protectedDataset(id,dataset)) return true;
  return false;
}
const nativeOutputs = new Set(["exportMap", "exportData", "exportImage", "saveMap", "overwriteMap", "shareMap"]);
export function blockedOutputModal(modal: unknown, datasets: unknown, extensions: () => Record<string, unknown> | undefined) {
  return nativeOutputs.has(String(modal)) && blocksIncompleteOutput(datasets, extensions());
}

const wholeMapActions = new Set([
  "@@kepler.gl/EXPORT_FILE_TO_CLOUD", "@@kepler.gl/START_EXPORTING_IMAGE",
  "@@kepler.gl/SET_EXPORT_IMAGE_DATA_URI", "@@kepler.gl/SET_EXPORT_DATA",
]);

type NativeAction = {type?:unknown; dataId?:unknown; payload?:unknown; meta?:{_forward_?:string}};
// Kepler's column updater writes the clipboard inside the reducer. Filtering
// the resulting state alone is too late. wrapTo keeps the original action type.
export function blockedNativeAction(input:NativeAction, datasets:unknown, extensions:()=>Record<string,unknown>|undefined) {
  let action=input;
  if (input.meta?._forward_==="@redux-forward/FORWARD") {
    if (!input.payload || typeof input.payload!=="object") return true;
    action=input.payload as NativeAction;
  }
  if (action.type==="@@kepler.gl/COPY_TABLE_COLUMN" || action.type==="@@kepler.gl/SHOW_DATASET_TABLE") {
    const id=action.dataId;
    if (typeof id!=="string" || !id || !datasets || typeof datasets!=="object") return blocksIncompleteOutput(datasets,extensions());
    const dataset=datasets instanceof Map ? datasets.get(id) : (datasets as Record<string,unknown>)[id];
    return protectedDataset(id,dataset);
  }
  if (action.type==="@@kepler.gl/TOGGLE_MODAL") return blockedOutputModal(action.payload,datasets,extensions);
  return wholeMapActions.has(String(action.type)) && blocksIncompleteOutput(datasets,extensions());
}
