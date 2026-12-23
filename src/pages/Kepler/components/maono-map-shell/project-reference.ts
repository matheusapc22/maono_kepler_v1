import { IBGE_ID } from "./ibge-id.ts";
import { IBGE_REVISION } from "./maono-catalog.ts";
import { NATIONAL } from "./national.ts";
import { copySectorArea, isSectorArea, type SectorArea } from "./sector-area.ts";
import { hasSectorValue, sectorField, sectorRule, type SectorRule } from "./sector-filters.ts";
import { compileSelection, copySelectedIds, units, type CompiledSelection } from "./territory-filters.ts";
import type { Territory } from "./territory-selection";

type Meta = Pick<Territory["metadata"], "dataset" | "revision" | "fields" | "regions" | "categories">;
type Field = SectorRule["fieldName"];
type Row = { field: Field; enabled: boolean };
type JsonObject = Record<string, unknown>;
type Problem = "version" | "revision" | "binding" | "unsupported" | "invalid";
export type ReferenceInput = { metadata: Meta; rules: readonly SectorRule[]; area: SectorArea; selectedIds?: readonly string[] };
type Definition = Pick<CompiledSelection, "analysis"> & {
  nativeDatasetId: typeof IBGE_ID;
  disabled?: CompiledSelection["disabled"];
};
type Stored = {
  labTiles: { version: 1; datasets: [Definition] };
  // The 2.5 v1 schema does not include disabled municipalities, neutral
  // controls or their order. Never send this sibling to the query service.
  labTilesPanel?: { version: 1; nativeDatasetId: typeof IBGE_ID; fields: Row[];
    inactiveRegion?: CompiledSelection["inactiveRegion"]; inactiveRegions?: CompiledSelection["inactiveRegions"] };
};
type Available = { status: "ready"; rules: SectorRule[]; area: SectorArea; selectedIds?: string[] };
type Read = Available | { status: "absent" } | { status: "unavailable"; reason: Problem };
const fields: Field[] = [...Object.keys(units) as (keyof typeof units)[], "situacao", "cd_mun"];
if (NATIONAL) fields.push("uf");

class ReferenceError extends TypeError {
  readonly reason: Problem;
  constructor(reason: Problem) {
    super("Referência territorial incompatível: " + reason);
    this.reason = reason;
  }
}
function check(condition: unknown, reason: Problem = "invalid"): asserts condition {
  if (!condition) throw new ReferenceError(reason);
}
function object(raw: unknown, keys?: readonly string[]): asserts raw is JsonObject {
  check(raw && typeof raw === "object" && !Array.isArray(raw) &&
    (Object.getPrototypeOf(raw) === Object.prototype || Object.getPrototypeOf(raw) === null));
  if (keys) check(Object.keys(raw).every(k => keys.includes(k)));
}
function pilot(meta: Meta) {
  check(meta.dataset === "setores", "binding");
  check(meta.revision === IBGE_REVISION, "revision");
}
function checkSize(analysis: unknown) {
  check(new TextEncoder().encode(JSON.stringify(analysis)).byteLength <= 250_000);
}

// Only accept confirmed controls, never metadata.maonoLab.analysis. That
// snapshot describes the first mount and can be stale after a filter edit.
export function encodeReference({ metadata, rules, area, selectedIds }: ReferenceInput): Stored {
  pilot(metadata);
  check(isSectorArea(area));
  check(Array.isArray(rules) && rules.length <= fields.length);
  const seen = new Set<string>();
  const panel: Row[] = [];
  const effective: SectorRule[] = [];
  for (const rule of rules) {
    const { fieldName: field, enabled, value } = rule;
    check(typeof enabled === "boolean" && typeof field === "string" && !seen.has(field));
    check(rule.dataId === IBGE_ID && rule.dataIds.length === 1 && rule.dataIds[0] === IBGE_ID &&
      rule.fieldNames.length === 1 && rule.fieldNames[0] === field, "binding");
    check(Array.isArray(value) && sectorField(field)?.type === rule.type);
    const fresh = sectorRule(metadata, field, value, enabled);
    seen.add(field);
    panel.push({ field: fresh.fieldName, enabled });
    if (hasSectorValue(fresh)) effective.push(fresh);
  }
  // The order of object keys is stable even when panel rows move.
  effective.sort((a, b) => fields.indexOf(a.fieldName) - fields.indexOf(b.fieldName));
  const { analysis, disabled, inactiveRegion, inactiveRegions } = compileSelection(metadata, effective, area, selectedIds);
  checkSize(analysis);
  const item: Definition = { nativeDatasetId: IBGE_ID, analysis };
  if (Object.keys(disabled).length) item.disabled = disabled;
  const stored: Stored = { labTiles: { version: 1, datasets: [item] } };
  if (inactiveRegion || inactiveRegions || panel.length !== effective.length ||
      panel.some((v, i) => v.field !== effective[i].fieldName)) {
    stored.labTilesPanel = { version: 1, nativeDatasetId: IBGE_ID, fields: panel };
    if (inactiveRegion) stored.labTilesPanel.inactiveRegion = inactiveRegion;
    if (inactiveRegions) stored.labTilesPanel.inactiveRegions = inactiveRegions;
  }
  return stored;
}

// Explicit SQL predicates that the editor cannot reproduce must stay opaque.
// In particular, [] means "none" to the service and "clear" to the panel.
function unpack(maono: JsonObject, metadata: Meta): Available {
  pilot(metadata);
  const ref = maono.labTiles;
  object(ref, ["version", "datasets"]);
  check(ref.version === 1, "version");
  check(Array.isArray(ref.datasets) && ref.datasets.length === 1, "binding");
  const item = ref.datasets[0];
  object(item, ["nativeDatasetId", "analysis", "disabled"]);
  check(item.nativeDatasetId === IBGE_ID, "binding");
  const a = item.analysis;
  object(a, ["dataset", "revision", "mode", "geometry", "spatial_rule", "filters", "categories", "region", "regions", "selected_ids"]);
  check(a.dataset === metadata.dataset, "binding");
  check(a.revision === metadata.revision, "revision");
  checkSize(a);
  const selectedIds = Object.hasOwn(a, "selected_ids") ? copySelectedIds(a.selected_ids) : undefined;
  check(!Object.hasOwn(a, "spatial_rule") || a.spatial_rule === "intersects");
  const mode = Object.hasOwn(a, "mode") ? a.mode : "territory";
  const area = Object.hasOwn(a, "geometry") ? { mode, geometry: a.geometry } : { mode };
  check(isSectorArea(area));

  const values = new Map<Field, SectorRule>();
  function add(field: Field, raw: unknown, enabled: boolean) {
    check(!values.has(field) && Array.isArray(raw));
    const rule = sectorRule(metadata, field, raw, enabled);
    check(hasSectorValue(rule), "unsupported");
    values.set(field, rule);
  }
  function predicates(source: JsonObject, enabled: boolean) {
    if (Object.hasOwn(source, "filters")) {
      const ranges = source.filters;
      object(ranges, Object.keys(units));
      for (const [field, bounds] of Object.entries(ranges)) {
        object(bounds, ["min", "max", "max_exclusive"]);
        check(Object.hasOwn(bounds, "min") && Object.hasOwn(bounds, "max"), "unsupported");
        check(!Object.hasOwn(bounds, "max_exclusive") || bounds.max_exclusive === false, "unsupported");
        add(field as Field, [bounds.min, bounds.max], enabled);
      }
    }
    if (Object.hasOwn(source, "categories")) {
      const categories = source.categories;
      object(categories, NATIONAL ? ["situacao", "uf"] : ["situacao"]);
      if (Object.hasOwn(categories, "situacao")) add("situacao", categories.situacao, enabled);
      if (Object.hasOwn(categories, "uf")) add("uf", categories.uf, enabled);
    }
  }
  predicates(a, true);
  if (Object.hasOwn(a, "region")) add("cd_mun", [a.region], true);
  if (Object.hasOwn(a, "regions")) {
    check(Array.isArray(a.regions) && a.regions.length >= 2);
    add("cd_mun", a.regions, true);
  }
  if (Object.hasOwn(item, "disabled")) {
    const disabled = item.disabled;
    object(disabled, ["filters", "categories"]);
    predicates(disabled, false);
  }
  const rules: SectorRule[] = [];
  if (Object.hasOwn(maono, "labTilesPanel")) {
    const panel = maono.labTilesPanel;
    object(panel, ["version", "nativeDatasetId", "fields", "inactiveRegion", "inactiveRegions"]);
    check(panel.version === 1, "version");
    check(panel.nativeDatasetId === item.nativeDatasetId, "binding");
    if (Object.hasOwn(panel, "inactiveRegion")) add("cd_mun", [panel.inactiveRegion], false);
    if (Object.hasOwn(panel, "inactiveRegions")) {
      check(Array.isArray(panel.inactiveRegions) && panel.inactiveRegions.length >= 2);
      add("cd_mun", panel.inactiveRegions, false);
    }
    check(Array.isArray(panel.fields) && panel.fields.length > 0 && panel.fields.length <= fields.length);
    const seen = new Set<string>();
    for (const row of panel.fields) {
      object(row, ["field", "enabled"]);
      const { field, enabled } = row;
      check(typeof field === "string" && !!sectorField(field) && !seen.has(field) && typeof enabled === "boolean");
      seen.add(field);
      const rule = values.get(field as Field) ?? sectorRule(metadata, field, undefined, enabled);
      check(rule.enabled === enabled);
      rules.push(rule);
    }
    for (const key of values.keys()) check(seen.has(key));
  } else {
    for (const field of fields) {
      const rule = values.get(field);
      if (rule) rules.push(rule);
    }
  }
  return { status: "ready", rules, area: copySectorArea(area), ...(selectedIds && { selectedIds }) };
}

// This checks the editor's representation after metadata has been authorized.
// It never grants access. The caller keeps the original document on failure.
export function decodeReference(maono: unknown, metadata: Meta): Read {
  if (maono === undefined) return { status: "absent" };
  try {
    object(maono);
    if (!Object.hasOwn(maono, "labTiles")) {
      check(!Object.hasOwn(maono, "labTilesPanel"), "binding");
      return { status: "absent" };
    }
    return unpack(maono, metadata);
  } catch (error) {
    return { status: "unavailable", reason: error instanceof ReferenceError ? error.reason : "invalid" };
  }
}

export function referenceKey(input: ReferenceInput): string {
  return JSON.stringify(encodeReference(input));
}

// This is an explicit upsert for a confirmed layer only. No implicit deletion
// on unmount, permission loss, unsupported rules or a different revision.
export function mergeReference(maono: JsonObject | undefined, input: ReferenceInput): JsonObject {
  const previous = decodeReference(maono, input.metadata);
  if (previous.status === "unavailable") throw new ReferenceError(previous.reason);
  const next = encodeReference(input);
  const result = { ...maono, ...next };
  if (!next.labTilesPanel) delete result.labTilesPanel;
  return result;
}
