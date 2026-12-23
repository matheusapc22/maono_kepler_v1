import type { MapFilterSummary } from "../../engine-adapter/types";
import type { Territory } from "./territory-selection";
import { IBGE_ID } from "./ibge-id.ts";
import { NATIONAL } from "./national.ts";
import { POPULATION_INDEX, populationFilter } from "./population-filter.ts";
import { compileSelection, isStateDomain, stateCodes } from "./territory-filters.ts";
import type { SectorArea } from "./sector-area.ts";

const conditions = {
  populacao: { index: POPULATION_INDEX, label: "População", type: "range" },
  domicilios: { index: -2, label: "Domicílios", type: "range" },
  area_km2: { index: -3, label: "Área (km²)", type: "range" },
  densidade: { index: -4, label: "Densidade (pessoas/km²)", type: "range" },
  situacao: { index: -5, label: "Situação territorial", type: "multiSelect" },
  cd_mun: { index: -6, label: "Município", type: "multiSelect" },
  uf: { index: -7, label: "UF", type: "multiSelect" },
} as const;
type Name = keyof typeof conditions;
type Meta = Pick<Territory["metadata"], "fields" | "regions" | "categories">;
export type SectorRule = MapFilterSummary & { fieldName: Name; type: "range" | "multiSelect" };
export function sectorField(name: string) {
  if (name === "uf" && !NATIONAL) return null;
  return Object.hasOwn(conditions, name) ? conditions[name as Name] : null;
}
function requireValid(condition: unknown): asserts condition {
  if (!condition) throw new TypeError("Valor de filtro fora do domínio autorizado do IBGE");
}

export function sectorRule(meta: Meta, field: string, value?: unknown, enabled = true): SectorRule {
  const spec = sectorField(field);
  requireValid(spec);
  const fieldName = field as Name;
  const common = { ...spec, id: "maono-ibge-" + fieldName, dataId: IBGE_ID, dataIds: [IBGE_ID],
    fieldName, fieldNames: [fieldName], enabled, histogram: [], domainTruncated: false,
    compatible: true, compatibilityReason: null };
  if (fieldName === "situacao" || fieldName === "cd_mun" || fieldName === "uf") {
    if (fieldName === "uf") requireValid(isStateDomain(meta.categories.uf));
    const domain = fieldName === "uf" ? [...stateCodes] :
      fieldName === "situacao" ? [...meta.categories.situacao] : meta.regions.map(r => r.code);
    const selected = value === undefined ? [] : value;
    requireValid(Array.isArray(selected) && selected.length <= domain.length &&
      (fieldName !== "cd_mun" || NATIONAL || selected.length <= 1));
    const chosen = new Set(selected);
    const values = domain.filter(v => chosen.has(v));
    requireValid(chosen.size === selected.length && values.length === chosen.size);
    return { ...common, fieldType: "string", domain, domainSize: domain.length, step: null,
      value: values };
  }
  const data = meta.fields.find(f => f.name === fieldName);
  requireValid(data);
  const { min, max } = data;
  const integer = fieldName === "populacao" || fieldName === "domicilios";
  const valid = integer ? Number.isSafeInteger : Number.isFinite;
  requireValid(valid(min) && valid(max) && min <= max);
  const range = value === undefined ? [min, max] : value;
  if (fieldName === "populacao") {
    return { ...populationFilter([min, max], range, enabled), fieldName, type: "range" };
  }
  requireValid(Array.isArray(range) && range.length === 2 && valid(range[0]) && valid(range[1]) &&
    range[0] >= min && range[1] <= max && range[0] <= range[1]);
  return { ...common, fieldType: integer ? "integer" : "real", domain: [min, max],
    domainSize: 2, value: [...range], step: integer ? 1 : 0.01 };
}

// Keep drafts, inactive choices and full ranges in the panel only. In particular,
// a full numeric predicate would drop records with a missing indicator.
export function hasSectorValue(rule: SectorRule) {
  if (!Array.isArray(rule.value)) return false;
  if (rule.type === "multiSelect") return rule.value.length > 0;
  return rule.value[0] !== rule.domain[0] || rule.value[1] !== rule.domain[1];
}
export function activeRules(rules: readonly SectorRule[]) {
  return rules.filter(rule => rule.enabled && hasSectorValue(rule));
}
export function ruleKey(entry: Parameters<typeof compileSelection>[0], rules: readonly SectorRule[], area?: SectorArea) {
  const ordered = activeRules(rules).sort((a, b) => a.index - b.index);
  return JSON.stringify(compileSelection(entry, ordered, area).analysis);
}
export function editRules(meta: Meta, rules: readonly SectorRule[], index: number,
  change: {value: unknown} | {enabled: boolean} | "remove") {
  const target = rules.find(r => r.index === index);
  requireValid(target && index < 0);
  if (change === "remove") return rules.filter(r => r !== target);
  const updated = sectorRule(meta, target.fieldName, "value" in change ? change.value : target.value,
    "enabled" in change ? change.enabled : target.enabled);
  return rules.map(rule => rule === target ? updated : rule);
}
