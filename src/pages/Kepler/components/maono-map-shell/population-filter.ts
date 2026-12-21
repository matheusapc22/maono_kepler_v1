import type { MapFilterSummary } from "../../engine-adapter/types";
import type { Territory } from "./territory-selection";
import { IBGE_ID } from "./ibge-id.ts";

// Local Kepler indices are non-negative. Never pass this key to the Redux updaters.
export const POPULATION_INDEX = -1;
export type PopulationRange = [number, number];
export type PopulationFilter = MapFilterSummary & { value: PopulationRange; domain: PopulationRange };

export function populationDomain(value: Territory): PopulationRange {
  const field = value.metadata.fields.find(f => f.name === "populacao");
  if (!field || !Number.isSafeInteger(field.min) || !Number.isSafeInteger(field.max)) {
    throw new TypeError("Domínio de população inválido");
  }
  return [field.min, field.max];
}

export function populationFilter(domain: PopulationRange, range: unknown = domain,
  enabled = true): PopulationFilter {
  if (!Array.isArray(range) || range.length !== 2 || !Number.isSafeInteger(range[0]) ||
      !Number.isSafeInteger(range[1]) || range[0] < domain[0] || range[1] > domain[1] || range[0] > range[1]) {
    throw new TypeError("Intervalo de população inválido");
  }
  return {
    id: "maono-ibge-populacao", index: POPULATION_INDEX, label: "População",
    dataIds: [IBGE_ID], dataId: IBGE_ID, fieldNames: ["populacao"], fieldName: "populacao",
    fieldType: "integer", type: "range", domain: [...domain], domainSize: 2, domainTruncated: false,
    value: [range[0], range[1]], step: 1, histogram: [], enabled, compatible: true, compatibilityReason: null,
  };
}
export function populationRules(filter: PopulationFilter | null) {
  if (!filter || !filter.enabled) return [];
  const { value, domain } = filter;
  if (value[0] === domain[0] && value[1] === domain[1]) return [];
  return [filter];
}
