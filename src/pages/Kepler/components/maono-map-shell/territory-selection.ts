import { IBGE_REVISION, readCatalog, type CatalogEntry, type CatalogScope } from "./maono-catalog.ts";
import { decodeReference } from "./project-reference.ts";
import { activeRules } from "./sector-filters.ts";
import { NATIONAL } from "./national.ts";
import type { SelectionBreaks } from "./sector-breaks.ts";
import type { MapPanelContextValue } from "../../map-panel/types";
import type { CatalogMapLoad } from "./catalog-return";

import { compileSelection, isStateDomain, municipalities, situations, units, type Analysis, type PanelRule } from "./territory-filters.ts";
import type { SectorArea } from "./sector-area.ts";

export type Scope = Extract<CatalogScope, { status: "ready" }> & { canFilter: boolean };
export function selectionScope(catalog: CatalogScope, context: MapPanelContextValue | null,
  loaded: CatalogMapLoad | null, pathname: string): Scope | null {
  if (catalog.status !== "ready" || !context?.allowed || context.mode !== "editor" ||
      !context.capabilities.importData || !context.capabilities.createLayer || !context.project ||
      pathname !== "/projects/" + catalog.slug + "/edit" || loaded?.slug !== catalog.slug ||
      String(loaded.projectId) !== String(context.project.id) || context.project.slug !== catalog.slug ||
      (loaded.organizationId !== undefined && String(loaded.organizationId) !== String(context.organization?.id)) ||
      loaded.revision == null || (context.version ?? loaded.revision) !== loaded.revision ||
      (context.project.configRevision ?? loaded.revision) !== loaded.revision) return null;
  const canFilter = context.capabilities.viewFilters === true && context.capabilities.editFilters === true;
  return { ...catalog, canFilter, generation: catalog.generation + ":" + loaded.revision + ":" + canFilter };
}

const sourceUrl = "https://www.ibge.gov.br/estatisticas/sociais/trabalho/22827-censo-demografico-2022.html?edicao=41852&t=resultados";
type Bounds = [number, number, number, number];
type Indicator = { name: keyof typeof units; label: string; unit: string; type: "number"; min: number; max: number };
type Region = { code: keyof typeof municipalities; name: string; bounds: Bounds };
type Metadata = {
  bounds: Bounds; fields: Indicator[]; regions: Region[]; categories: { situacao: string[]; uf?: string[] };
  dataset: "setores"; revision: string; source_layer: "setores"; minzoom: 0; maxzoom: 18;
  spatial_rule: "intersects"; state_ttl_seconds: number; notice: string;
  source: { organization: "IBGE"; year: 2022; catalog: string };
};
type Summary = { count: number; bounds?: Bounds | null; classes?: SelectionBreaks | null; populacao: number | null; domicilios: number | null; area_km2: number | null;
  densidade: number | null; missing: {populacao: number}; area_rule: string; revision: string; state_id: string };
type TileJSON = { tilejson: "3.0.0"; name: "setores"; scheme: "xyz"; attribution: string; bounds: Bounds;
  minzoom: 0; maxzoom: 18; tiles: [string]; state_id: string; revision: string };
export type Territory = {
  analysis: Analysis;
  metadata: Metadata; summary: Summary; source: TileJSON; expiresAt: number;
};
export type Stage = "checking" | "creating" | "reading" | "renewing";
export type Issue = "denied" | "expired" | "empty" | "incompatible" | "invalid" | "busy" | "failed" | "stale";
export class SelectionError extends Error {
  readonly issue: Issue;
  constructor(issue: Issue) { super(issue); this.issue = issue; }
}
function ensure(value: unknown, issue: Issue = "invalid"): asserts value {
  if (!value) throw new SelectionError(issue);
}
function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
// The pilot contract lists required properties and disallows additional ones.
function exact(value: unknown, keys: string): value is Record<string, unknown> {
  const names = keys.split(" ");
  return object(value) && Object.keys(value).length === names.length &&
    names.every(k => Object.prototype.hasOwnProperty.call(value, k));
}
function bounds(v: unknown): v is Bounds {
  return Array.isArray(v) && v.length === 4 && v.every(Number.isFinite) &&
    v[0] >= -180 && v[2] <= 180 && v[1] >= -85.051129 && v[3] <= 85.051129 && v[0] < v[2] && v[1] < v[3];
}
function metadata(m: Record<string, unknown>): asserts m is Metadata {
  ensure(exact(m, "dataset revision fields regions categories bounds source minzoom maxzoom source_layer spatial_rule state_ttl_seconds notice"));
  ensure(m.dataset === "setores" && m.source_layer === "setores" && m.spatial_rule === "intersects" &&
    m.minzoom === 0 && m.maxzoom === 18 && bounds(m.bounds) && typeof m.notice === "string" &&
    typeof m.state_ttl_seconds === "number" && Number.isSafeInteger(m.state_ttl_seconds) && m.state_ttl_seconds > 0 &&
    exact(m.source, "organization year catalog") && m.source.organization === "IBGE" && m.source.year === 2022 && m.source.catalog === sourceUrl);
  const { fields, regions, categories } = m;
  ensure(Array.isArray(fields) && fields.length === 4 && Object.entries(units).every(([name, unit]) =>
    fields.some(f => exact(f, "name label type unit min max") && f.name === name && f.unit === unit && f.type === "number" &&
      typeof f.label === "string" && !!f.label.trim() && typeof f.min === "number" && typeof f.max === "number" &&
      Number.isFinite(f.min) && Number.isFinite(f.max) && f.min <= f.max)));
  // One pass also detects duplicate codes, without scanning 5,570 entries for each name.
  ensure(Array.isArray(regions) && regions.length === Object.keys(municipalities).length);
  const seen = new Set<string>();
  for (const r of regions) {
    ensure(exact(r, "code name bounds") && typeof r.code === "string" && !seen.has(r.code) &&
      Object.hasOwn(municipalities, r.code) && municipalities[r.code] === r.name && bounds(r.bounds));
    seen.add(r.code);
  }
  ensure(exact(categories, NATIONAL ? "situacao uf" : "situacao"));
  if (NATIONAL) ensure(isStateDomain(categories.uf));
  const values = categories.situacao;
  ensure(Array.isArray(values) && values.length === 3 && situations.every(v => values.includes(v)));
}
function needsClasses(a: Analysis) {
  return NATIONAL && (a.mode!=="territory" || !!a.region || !!a.regions?.length || a.selected_ids!==undefined ||
    !!a.categories?.situacao?.length || !!a.categories?.uf?.length || Object.keys(a.filters ?? {}).length>0);
}
function validateClasses(value: unknown, count: number, fields: Indicator[]) {
  if (!count) { ensure(value===null); return; }
  ensure(exact(value,"populacao domicilios area_km2 densidade"));
  for (const field of fields) {
    const stats = value[field.name];
    ensure(exact(stats,"min max cuts counts"));
    const {min,max,cuts,counts}=stats;
    const integer = field.name==="populacao" || field.name==="domicilios";
    const valid = (v:unknown): v is number => typeof v==="number" && Number.isFinite(v) && (!integer || Number.isSafeInteger(v));
    ensure(valid(min) && valid(max) && min>=field.min && min<=max && max<=field.max);
    ensure(Array.isArray(cuts) && cuts.length<=4 &&
      cuts.every((v,i)=>valid(v) && v>(i ? cuts[i-1] : min) && v<=max));
    ensure(Array.isArray(counts) && counts.length===cuts.length+1 &&
      counts.every(n=>Number.isSafeInteger(n) && n>0) && counts.reduce((t,n)=>t+n,0)===count);
  }
}
function summary(s: Record<string, unknown>, total: number, a: Analysis, meta: Metadata): asserts s is Summary {
  const domain=meta.bounds;
  const fields = "state_id revision count populacao domicilios area_km2 densidade missing area_rule" + (needsClasses(a) ? " classes" : "");
  const hasBounds = Object.hasOwn(s, "bounds");
  if (a.categories?.uf?.length) ensure(hasBounds);
  ensure(exact(s, hasBounds ? fields + " bounds" : fields));
  const { count } = s;
  ensure(typeof count === "number" && Number.isSafeInteger(count) && count >= 0 && count <= total);
  if (needsClasses(a)) validateClasses(s.classes,count,meta.fields);
  if (hasBounds) {
    const box = s.bounds;
    const epsilon = 1e-6;
    ensure(count === 0 ? box === null : bounds(box) &&
      box[0] >= domain[0] - epsilon && box[1] >= domain[1] - epsilon &&
      box[2] <= domain[2] + epsilon && box[3] <= domain[3] + epsilon);
  }
  if (a.selected_ids?.length) ensure(count <= a.selected_ids.length);
  else if (a.mode === "territory" && !a.filters && !a.categories && !a.region && !a.regions) ensure(count === total);
  ensure(typeof s.area_rule === "string" && exact(s.missing, "populacao") &&
    typeof s.missing.populacao === "number" && Number.isInteger(s.missing.populacao) &&
    s.missing.populacao >= 0 && s.missing.populacao <= count);
  if (count === 0) {
    ensure(s.populacao === null && s.domicilios === null && s.area_km2 === null && s.densidade === null);
    return;
  }
  ensure(typeof s.populacao === "number" && Number.isSafeInteger(s.populacao) && s.populacao >= 0 &&
    typeof s.domicilios === "number" && Number.isSafeInteger(s.domicilios) && s.domicilios >= 0 &&
    typeof s.area_km2 === "number" && Number.isFinite(s.area_km2) && s.area_km2 > 0 &&
    typeof s.densidade === "number" && Number.isFinite(s.densidade) && s.densidade >= 0);
}
function source(t: Record<string, unknown>, meta: Metadata, template: string): asserts t is TileJSON {
  ensure(exact(t, "state_id revision tilejson scheme name bounds minzoom maxzoom attribution tiles"));
  ensure(t.tilejson === "3.0.0" && t.scheme === "xyz" && t.name === meta.source_layer &&
    t.minzoom === meta.minzoom && t.maxzoom === meta.maxzoom && t.attribution === "IBGE · Censo 2022" &&
    bounds(t.bounds) && t.bounds.every((n, i) => n === meta.bounds[i]) &&
    Array.isArray(t.tiles) && t.tiles.length === 1 && t.tiles[0] === template);
}

type ReopenedControls = Extract<ReturnType<typeof decodeReference>, { status: "ready" }>;
export async function prepareTerritory(scope: Scope, entry: CatalogEntry | null, signal: AbortSignal,
  onProgress: (step: Stage) => void, renewal = { used: false }, rules: readonly PanelRule[] = [],
  area: SectorArea = { mode: "territory" }, selectedIds?: readonly string[],
  reopen?: { maono: unknown }): Promise<Territory & { entry: CatalogEntry; restored?: ReopenedControls }> {
  const base = "/api/projects/" + encodeURIComponent(scope.slug) + "/lab-tiles/";
  const { revision, dataset } = entry ?? { revision: IBGE_REVISION, dataset: "setores" as const };
  ensure(entry || reopen);
  let restored: ReopenedControls | undefined;
  // Copy once, before awaiting the catalog. A renewal must replay the same rules.
  let analysis: Analysis;
  try {
    analysis = compileSelection({ dataset, revision }, rules, area, selectedIds).analysis;
  } catch {
    throw new SelectionError("invalid");
  }
  if (analysis.mode !== "territory" || analysis.filters || analysis.categories || analysis.region || analysis.regions ||
      analysis.selected_ids !== undefined) ensure(scope.canFilter, "denied");
  async function request(path: string, reading?: AbortSignal) {
    const requestSignal = reading ?? signal;
    signal.throwIfAborted();
    const create = path === "states";
    const response = await fetch(base + path, {
      method: create ? "POST" : "GET", credentials: "same-origin", mode: "same-origin",
      redirect: "error", cache: "no-store", signal: requestSignal,
      ...(create ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(analysis) } : {}),
    });
    signal.throwIfAborted();
    const status = response.status;
    if (reading && (status === 404 || status === 410)) throw new SelectionError("stale");
    if (status !== (create ? 201 : 200)) throw new SelectionError(
      status === 401 ? "expired" : status === 403 || status === 404 ? "denied" :
      status === 409 ? "incompatible" : status === 429 ? "busy" : status === 502 || status < 500 ? "invalid" : "failed");
    ensure(response.headers.get("Cache-Control")?.includes("no-store") &&
      response.headers.get("Content-Type")?.split(";")[0] === "application/json" &&
      Number(response.headers.get("Content-Length")) <= 2097152);
    ensure(response.headers.get("X-Dataset-Revision") === revision, "incompatible");
    const data: unknown = await response.json();
    signal.throwIfAborted();
    ensure(object(data));
    ensure(data.revision === revision, "incompatible");
    return data;
  }

  for (;;) {
    signal.throwIfAborted();
    onProgress(renewal.used ? "renewing" : "checking");
    const catalog = await readCatalog(scope.slug, signal);
    signal.throwIfAborted();
    if (catalog.status !== "entry") throw new SelectionError(catalog.status);
    ensure(catalog.entry.revision === revision && catalog.entry.dataset === dataset &&
      (!entry || (catalog.entry.label === entry.label && catalog.entry.count === entry.count)), "incompatible");
    const meta = await request("metadata");
    metadata(meta);
    if (reopen) {
      // A fresh catalog and its exact metadata must authorize the saved
      // definition before any query, including a retry of an expired state.
      const saved = decodeReference(reopen.maono, meta);
      if (saved.status !== "ready") throw new SelectionError(
        saved.status === "unavailable" && saved.reason === "revision" ? "incompatible" : "invalid");
      if (saved.rules.length || saved.area.mode !== "territory" || saved.selectedIds !== undefined) {
        ensure(scope.canFilter, "denied");
      }
      restored = saved;
      analysis = compileSelection(meta, activeRules(saved.rules), saved.area, saved.selectedIds).analysis;
    }
    onProgress("creating");
    const requestedAt = Date.now();
    const state = await request("states");
    ensure(exact(state, "state_id revision expires_at"));
    const id = state.state_id;
    ensure(typeof id === "string" && /^[0-9a-f]{32}$/.test(id) && typeof state.expires_at === "string");
    const expiresAt = Date.parse(state.expires_at);
    // A state that predates our request was never valid for this creation.
    ensure(Number.isFinite(expiresAt) && expiresAt > requestedAt, "stale");
    if (expiresAt <= Date.now() && !renewal.used) { renewal.used = true; continue; }
    ensure(expiresAt > Date.now(), "stale");
    ensure(expiresAt - Date.now() <= meta.state_ttl_seconds * 1000 + 60000);
    onProgress("reading");
    // Retry the whole pair only once. A broken read must never mix two generations.
    // Access loss or a revision conflict must win even if the other response stalls.
    const pair = new AbortController();
    const abortPair = () => pair.abort();
    signal.addEventListener("abort", abortPair, { once: true });
    async function read(path: string) {
      try {
        return { data: await request(path, pair.signal) };
      } catch (error) {
        if (error instanceof SelectionError && ["expired", "denied", "incompatible"].includes(error.issue)) {
          pair.abort();
          throw error;
        }
        return { error };
      }
    }
    const results = await Promise.all([
      read("summary?state_id=" + id + (needsClasses(analysis) ? "&classes=1" : "")),
      read("tilejson?state_id=" + id + "&revision=" + revision),
    ]).finally(() => signal.removeEventListener("abort", abortPair));
    signal.throwIfAborted();
    const failed = results.filter(r => "error" in r);
    if (failed.length) {
      const other = failed.find(r => !(r.error instanceof SelectionError) || r.error.issue !== "stale");
      if (other) throw other.error;
      if (!renewal.used) { renewal.used = true; continue; }
      throw new SelectionError("stale");
    }
    const [{ data: totals }, { data: tiles }] = results;
    ensure(totals && tiles);
    ensure(totals.state_id === id && tiles.state_id === id);
    summary(totals, catalog.entry.count, analysis, meta);
    source(tiles, meta, base + "tiles/setores/{z}/{x}/{y}.mvt?revision=" + revision + "&state_id=" + id);
    if (expiresAt <= Date.now() && !renewal.used) { renewal.used = true; continue; }
    ensure(expiresAt > Date.now(), "stale");
    return { analysis, metadata: meta, summary: totals, source: tiles, expiresAt, entry: catalog.entry, restored };
  }
}
