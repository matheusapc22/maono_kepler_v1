// Stable reference from the 2.5 contract. No session, URL or server state ID.
export const IBGE_ID = "ibge-se-01";
export const SAVE_BLOCKED = "Remova a camada IBGE para salvar";
export const IBGE_CREDIT = "IBGE · Censo 2022";
export const IBGE_LABEL = "Setores censitários · IBGE 2022";
export function ibgeRef(dataset: unknown) {
  const ref = (dataset as { metadata?: { maonoLab?: {
    nativeDatasetId: string; count: number | null; mount: string;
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
export function blocksIncompleteOutput(datasets: unknown, maono?: Record<string, unknown>) {
  return hasIbge(datasets) || hasStoredTerritory(maono);
}
const nativeOutputs = new Set(["exportMap", "exportData", "exportImage", "saveMap", "overwriteMap", "shareMap"]);
export function blockedOutputModal(modal: unknown, datasets: unknown, extensions: () => Record<string, unknown> | undefined) {
  return nativeOutputs.has(String(modal)) && blocksIncompleteOutput(datasets, extensions());
}
