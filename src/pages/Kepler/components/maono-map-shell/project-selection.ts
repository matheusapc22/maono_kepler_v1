import { encodeReference, referenceKey, type ReferenceInput } from "./project-reference.ts";
import { activeRules } from "./sector-filters.ts";
import { compileSelection, type Analysis } from "./territory-filters.ts";

type Removed = { status: "removed"; savedConfig?: unknown };
export type ProjectSelection =
  | { status: "absent" }
  | Removed
  | { status: "pending"; key: string | null; afterRemoval?: Removed }
  | { status: "unavailable"; key: string | null }
  | { status: "ready"; key: string; mount: string; input: ReferenceInput; savedConfig?: unknown };

export function reopenDefinition(savedConfig: unknown, edits?: ReferenceInput) {
  if (edits) return { maono: encodeReference(edits) };
  return { maono: (savedConfig as { maono?: unknown } | null)?.maono };
}

export function pendingProject(previous: ProjectSelection): ProjectSelection {
  // Re-adding from the catalog starts with a clean layer. Preserve the prior
  // explicit removal until the new layer has actually drawn, including when
  // the original IBGE reference belongs to a project loaded from disk.
  if (previous.status === "removed") return { status: "pending", key: null, afterRemoval: previous };
  return { status: "pending", key: "key" in previous ? previous.key : null };
}

// A cancelled first insertion has no prior layer. Once confirmed, an absent
// owner, revoked permission or failed refresh must block saving a partial map.
export function interruptedProject(previous: ProjectSelection): ProjectSelection {
  if (previous.status === "removed" || previous.status === "absent") return previous;
  if (previous.status === "pending" && previous.afterRemoval) return previous.afterRemoval;
  return previous.status === "pending" && previous.key === null
    ? { status: "absent" }
    : { status: "unavailable", key: previous.key };
}

export function confirmedProject(current: ReferenceInput, mount: string, drawn: Analysis, savedConfig?: unknown):
  Extract<ProjectSelection, { status: "ready" }> {
  const { metadata, rules, area, selectedIds } = current;
  const { dataset, revision, fields, regions, categories } = metadata;
  // Do not retain the binding, catalog, tile URL, query id, clock or readings.
  const input: ReferenceInput = structuredClone({
    metadata: { dataset, revision, fields, regions, categories },
    rules, area, ...(selectedIds && { selectedIds }),
  });
  const active = compileSelection(input.metadata, activeRules(input.rules), input.area, input.selectedIds);
  if (!mount || JSON.stringify(active.analysis) !== JSON.stringify(drawn)) {
    throw new TypeError("A consulta desenhada não corresponde aos controles do IBGE.");
  }
  return { status: "ready", key: referenceKey(input), mount, input, ...(savedConfig !== undefined && { savedConfig }) };
}
