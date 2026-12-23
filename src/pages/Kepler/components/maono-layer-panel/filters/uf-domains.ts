import type { MaonoFilterSnapshot } from "../../../integration/keplerBridge.ts";
import { IBGE_REVISION } from "../../maono-map-shell/maono-catalog.ts";
import { domainsByUF, ufDomainRevision } from "../../maono-map-shell/domains-by-uf.ts";
import { NATIONAL } from "../../maono-map-shell/national.ts";
import { filterValueLabel, projectHistogramRange, selectedFilterValues } from "./filter-utils.ts";
import { IBGE_ID } from "../../maono-map-shell/ibge-id.ts";
import { municipalitySelectionLabel } from "./municipality-values.ts";

type Rule = Pick<MaonoFilterSnapshot, "fieldName" | "dataId" | "index" | "domain" | "value">;

function sources(rule: Rule, activeUFs?: readonly string[]) {
  if (!NATIONAL || rule.dataId !== IBGE_ID || rule.index >= 0 || !activeUFs?.length || IBGE_REVISION !== ufDomainRevision) return null;
  if (!activeUFs.every(uf => Object.hasOwn(domainsByUF, uf))) return null;
  return activeUFs.map(uf => domainsByUF[uf]);
}

// The full domain remains authoritative for validation, saved projects and
// clearing a rule. A change to another filter only affects the editor.
export function rangeInUFs(rule: Rule, activeUFs?: readonly string[]) {
  const name = rule.fieldName;
  if (name !== "populacao" && name !== "domicilios" && name !== "area_km2" && name !== "densidade") return null;
  const rows = sources(rule, activeUFs);
  if (!rows) return null;
  return projectHistogramRange(rule, [Math.min(...rows.map(r => r[name][0])), Math.max(...rows.map(r => r[name][1]))]);
}

export function situationsInUFs(rule: Rule, activeUFs?: readonly string[]) {
  const rows = rule.fieldName === "situacao" && sources(rule, activeUFs);
  if (!rows) return rule.domain;
  const allowed = new Set(rows.flatMap(r => r.situacao));
  return rule.domain.filter(item => allowed.has(String(item)));
}

export function scopedValueLabel(filter: MaonoFilterSnapshot, activeUFs?: readonly string[]) {
  if (filter.index < 0 && filter.fieldName === "cd_mun") {
    return municipalitySelectionLabel(selectedFilterValues(filter.value), activeUFs);
  }
  const range = rangeInUFs(filter, activeUFs);
  if (range?.outside) return "Faixa fora das UFs";
  if (range) return filterValueLabel({ ...filter, value: range.value });
  if (filter.index < 0 && filter.fieldName === "situacao" && activeUFs?.length) {
    const allowed = situationsInUFs(filter, activeUFs);
    const selected = selectedFilterValues(filter.value);
    const visible = selected.filter(item => allowed.includes(item));
    if (visible.length < selected.length) return visible.length
      ? filterValueLabel({ ...filter, value: visible }) + " · " + (selected.length - visible.length) + " fora das UFs"
      : "Seleção fora das UFs";
  }
  return filterValueLabel(filter);
}
