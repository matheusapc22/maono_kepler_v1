import { IBGE_ID } from "./ibge-id.ts";
import { copySectorArea, type SectorArea } from "./sector-area.ts";
import type { MapFilterSummary } from "../../engine-adapter/types";
import type { CatalogEntry } from "./maono-catalog";

export const units = { populacao: "pessoas", domicilios: "domicílios", area_km2: "km²", densidade: "pessoas/km²" };
export const municipalities = { "2800308": "Aracaju", "2806701": "São Cristóvão" };
export const situations = ["Urbana", "Rural", "Sem informação"];
type Numeric = keyof typeof units;
type Municipality = keyof typeof municipalities;
type Limits = { min: number; max: number };
type Predicates = { filters?: Partial<Record<Numeric, Limits>>; categories?: { situacao: string[] } };
export type Analysis = Predicates & SectorArea & {
  dataset: "setores"; revision: string; region?: Municipality; spatial_rule?: "intersects";
  selected_ids?: string[];
};

// The native snapshot is owned by the editor. Never mutate its values or send the
// snapshot, local rules, disabled predicates or UI identifiers to the service.
export type PanelRule = Pick<MapFilterSummary, "dataIds" | "fieldNames" | "enabled" | "type" | "value">;
export type CompiledSelection = {
  analysis: Analysis;
  disabled: Predicates;
  // v1 only accepts numeric and categorical rules in disabled. Keep the
  // inactive municipality in the runtime until the persistence contract evolves.
  inactiveRegion?: Municipality;
};
function requireRule(ok: unknown): asserts ok {
  if (!ok) throw new TypeError("Regra incompatível com a base do IBGE");
}
// Only explicit choices belong here. Never infer them from a result page.
export function copySelectedIds(ids: unknown): string[] {
  requireRule(Array.isArray(ids) && ids.length <= 2000 && new Set(ids).size === ids.length);
  for (const id of ids) requireRule(typeof id === "string" && /^[0-9]{15}$/.test(id));
  return [...ids].sort();
}
function numeric(field: string): field is Numeric {
  return Object.hasOwn(units, field);
}
function municipality(value: unknown): value is Municipality {
  return typeof value === "string" && Object.hasOwn(municipalities, value);
}
export function compileSelection(entry: Pick<CatalogEntry, "dataset" | "revision">,
  rules: readonly PanelRule[], area: SectorArea = { mode: "territory" }, selectedIds?: readonly string[]): CompiledSelection {
  const region = copySectorArea(area);
  const output: CompiledSelection = {
    analysis: { dataset: entry.dataset, revision: entry.revision, ...region },
    disabled: {},
  };
  if (region.mode !== "territory") output.analysis.spatial_rule = "intersects";
  if (selectedIds !== undefined) output.analysis.selected_ids = copySelectedIds(selectedIds);
  const fields = new Set<string>();
  for (const rule of rules) {
    if (!rule.dataIds.includes(IBGE_ID)) continue;
    requireRule(rule.dataIds.length === 1 && rule.fieldNames.length === 1 && typeof rule.enabled === "boolean");
    const [field] = rule.fieldNames;
    requireRule(typeof field === "string" && !fields.has(field));
    fields.add(field);
    const target = rule.enabled ? output.analysis : output.disabled;
    const value = rule.value;
    if (numeric(field)) {
      requireRule(rule.type === "range" && Array.isArray(value) && value.length === 2);
      const [min, max] = value;
      requireRule(Number.isFinite(min) && Number.isFinite(max) && min <= max);
      (target.filters ??= {})[field] = { min, max };
    } else {
      requireRule(rule.type === "multiSelect" && Array.isArray(value));
      if (field === "situacao") {
        const chosen = new Set(value);
        requireRule(chosen.size === value.length && [...chosen].every(v => situations.includes(v)));
        // [] means "all" in the native editor, but "none" in SQL.
        if (chosen.size) target.categories = { situacao: situations.filter(v => chosen.has(v)) };
      } else {
        requireRule(field === "cd_mun" && value.length <= 1);
        if (value.length) {
          const [code] = value;
          requireRule(municipality(code));
          if (rule.enabled) output.analysis.region = code;
          else output.inactiveRegion = code;
        }
      }
    }
  }
  return output;
}
