import { hasIbge, IBGE_ID, ibgeRef } from "./ibge-id.ts";
import type { ProjectSelection } from "./project-selection.ts";
import { mergeReference, referenceKey } from "./project-reference.ts";
import { saveProjectPresentation } from "./project-presentation.ts";

type Extensions = Record<string, unknown>;
type MapInput = { visState?: { datasets?: Record<string, unknown> } };
const protectedKeys = ["labTiles", "labTilesPanel", "labTilesPresentation"];

export function hasStoredTerritory(maono?: Extensions) {
  return !!maono && protectedKeys.some(key => Object.hasOwn(maono, key));
}

// The clustering store preserves extension objects by identity. Only the
// controller that reauthorized this exact document may replace its reference.
export function ownsStoredTerritory(maono?: Extensions, selection?: ProjectSelection) {
  if (!maono || (selection?.status !== "ready" && selection?.status !== "removed")) return false;
  const original = (selection.savedConfig as { maono?: Extensions } | undefined)?.maono;
  return !!original?.labTiles && !!original.labTilesPresentation &&
    protectedKeys.every(key => Object.hasOwn(original,key) === Object.hasOwn(maono,key) &&
      original[key] === maono[key]);
}
export function blocksProjectSave(map: MapInput | undefined, selection?: ProjectSelection, maono?: Extensions, allowLabUpdate = false) {
  if (hasStoredTerritory(maono) && (!allowLabUpdate || !ownsStoredTerritory(maono, selection))) return true;
  if (allowLabUpdate && selection?.status === "ready") {
    const ref = ibgeRef(map?.visState?.datasets?.[IBGE_ID]);
    return !ref || !selection.mount || selection.mount !== ref.mount ||
      selection.input.metadata.revision !== ref.analysis.revision;
  }
  return hasIbge(map?.visState?.datasets) ||
    (!!selection && selection.status !== "absent" && selection.status !== "removed");
}

// Serialize once, at the boundary of the save operation. No network, thumbnail,
// live config mutation or changes to the store of independent extensions.
export function composeProject<M extends MapInput, T extends object>(
  map: M, selection: ProjectSelection | undefined, maono: Extensions | undefined, serialize: (state: M) => T,
): T & { maono?: Extensions } {
  if (hasStoredTerritory(maono)) {
    if (!ownsStoredTerritory(maono, selection)) throw new Error("Referência do IBGE sem vínculo confirmado.");
    if (selection?.status === "removed") {
      const remaining = { ...maono };
      for (const key of protectedKeys) delete remaining[key];
      maono = Object.keys(remaining).length ? remaining : undefined;
    }
  }
  if (selection?.status !== "ready") {
    if (blocksProjectSave(map, selection)) throw new Error("A seleção do IBGE ainda não está disponível.");
    const config = serialize(map);
    return maono ? { ...config, maono: structuredClone(maono) } : config;
  }
  const ref = ibgeRef(map.visState?.datasets?.[IBGE_ID]);
  if (!ref || !selection.mount || selection.mount !== ref.mount ||
      ref.analysis.revision !== selection.input.metadata.revision || selection.key !== referenceKey(selection.input)) {
    throw new Error("A seleção confirmada não corresponde à camada do IBGE.");
  }
  const extensions = mergeReference(structuredClone(maono), selection.input);
  const { local, presentation } = saveProjectPresentation(map, serialize);
  return { ...local, maono: { ...extensions, labTilesPresentation: presentation } };
}
