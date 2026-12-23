import { IBGE_ID } from "./ibge-id.ts";
import { NATIONAL } from "./national.ts";
import { nationalNames, statesByPrefix } from "./municipalities-br.ts";
import { copySectorArea, type SectorArea } from "./sector-area.ts";
import type { MapFilterSummary } from "../../engine-adapter/types";
import type { CatalogEntry } from "./maono-catalog";

export const units = { populacao: "pessoas", domicilios: "domicílios", area_km2: "km²", densidade: "pessoas/km²" };
export const municipalities: Readonly<Record<string, string>> = NATIONAL
  ? nationalNames : { "2800308": "Aracaju", "2806701": "São Cristóvão" };
export function municipalityLabel(code: unknown) {
  if (typeof code !== "string" || !Object.hasOwn(municipalities, code)) return "Todos os municípios";
  return NATIONAL ? municipalities[code] + " · " + statesByPrefix[code.slice(0, 2)] : municipalities[code];
}
export const situations = ["Urbana", "Rural", "Sem informação"];
// Use the same UF codes as municipality search. Order is independent of
// the database collation and of the order in which the user checks states.
export const stateCodes = Object.freeze(Object.values(statesByPrefix).sort());
export function isStateDomain(values: unknown): values is string[] {
  return NATIONAL && Array.isArray(values) && values.length === 27 &&
    stateCodes.length === 27 && stateCodes.every(code => values.includes(code));
}
type Numeric = keyof typeof units;
type Municipality = keyof typeof municipalities;
type Limits = { min: number; max: number };
type Predicates = { filters?: Partial<Record<Numeric, Limits>>; categories?: { situacao?: string[]; uf?: string[] } };
export type Analysis = Predicates & SectorArea & {
  dataset: "setores"; revision: string; region?: Municipality; regions?: Municipality[]; spatial_rule?: "intersects";
  selected_ids?: string[];
};

// Only explain an empty intersection. Never prune the user's municipality
// selection to match another filter, including when reopening a project.
export function municipalitiesOutsideStates(analysis: Analysis) {
  const states = analysis.categories?.uf;
  const cities = analysis.region ? [analysis.region] : analysis.regions;
  return !!states?.length && !!cities?.length &&
    !cities.some(code => states.includes(statesByPrefix[code.slice(0, 2)]));
}

// The native snapshot is owned by the editor. Never mutate its values or send the
// snapshot, local rules, disabled predicates or UI identifiers to the service.
export type PanelRule = Pick<MapFilterSummary, "dataIds" | "fieldNames" | "enabled" | "type" | "value">;
export type CompiledSelection = {
  analysis: Analysis;
  disabled: Predicates;
  // Disabled municipalities are saved only in the editor panel.
  inactiveRegion?: Municipality;
  inactiveRegions?: Municipality[];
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
      if (field === "situacao" || (NATIONAL && field === "uf")) {
        const domain = field === "uf" ? stateCodes : situations;
        const chosen = new Set(value);
        requireRule(chosen.size === value.length && [...chosen].every(v => domain.includes(v)));
        // [] means "all" in the native editor, but "none" in SQL.
        if (chosen.size) (target.categories ??= {})[field] = domain.filter(v => chosen.has(v));
      } else {
        requireRule(field === "cd_mun" && value.length <= (NATIONAL ? 5570 : 1));
        const codes = [...new Set(value)];
        requireRule(codes.length === value.length && codes.every(municipality));
        if (codes.length === 1) {
          if (rule.enabled) output.analysis.region = codes[0];
          else output.inactiveRegion = codes[0];
        } else if (codes.length > 1) {
          // Stable keys for equivalent selections regardless of click order.
          if (rule.enabled) output.analysis.regions = codes.sort();
          else output.inactiveRegions = codes.sort();
        }
      }
    }
  }
  return output;
}
