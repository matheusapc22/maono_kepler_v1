import { SelectionError, type Issue, type Territory } from "./territory-selection.ts";
import { units } from "./territory-filters.ts";
import { IBGE_COUNT } from "./maono-catalog.ts";
import { NATIONAL } from "./national.ts";
import { matchesSectorState } from "./sector-state.ts";
import type { LibraryDistribution } from "../../engine-adapter/histogram-types.ts";

export type SectorRow = {
  cd_setor: string; cd_mun: string; nm_mun: string; uf?: string; situacao: string;
  populacao: number; domicilios: number; area_km2: number; densidade: number;
};
export type SectorPage = { total: number; offset: number; rows: SectorRow[] };
export type SectorHistogram = LibraryDistribution;
export type SectorBounds = [number, number, number, number];

export const sectorPageSize = 200;
const limit = sectorPageSize;
const intervals = 12;
const maxBytes = 2 * 1024 * 1024;
const maxSectors = IBGE_COUNT;

function check(ok: unknown, issue: Issue = "invalid"): asserts ok {
  if (!ok) throw new SelectionError(issue);
}
function exact(input: unknown, names: string): input is Record<string, unknown> {
  const keys = names ? names.split(" ") : [];
  return !!input && typeof input === "object" && !Array.isArray(input) &&
    Object.keys(input).length === keys.length && keys.every(key => Object.hasOwn(input, key));
}
function nonnegative(n: unknown): n is number {
  return typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
}
function finite(n: unknown): n is number {
  return typeof n === "number" && Number.isFinite(n);
}
function close(a: number, b: number) {
  return Math.abs(a - b) <= 1e-12 * Math.max(1, Math.abs(a), Math.abs(b));
}

function selectionBase(slug: string, value: Territory, signal: AbortSignal) {
  signal.throwIfAborted();
  check(/^[a-zA-Z0-9_-]{1,160}$/.test(slug), "denied");
  const base = "/api/projects/" + encodeURIComponent(slug) + "/lab-tiles/";
  const { analysis, metadata, source, summary } = value;
  const { state_id, revision } = summary;
  check(analysis.dataset === "setores" && metadata.dataset === analysis.dataset &&
    revision === analysis.revision && revision === metadata.revision && revision === source.revision, "incompatible");
  check(/^[0-9a-f]{32}$/.test(state_id) && source.state_id === state_id &&
    nonnegative(summary.count) && summary.count <= maxSectors);
  check(source.tiles[0] === base + "tiles/setores/{z}/{x}/{y}.mvt?revision=" + revision + "&state_id=" + state_id, "denied");
  check(value.expiresAt > Date.now(), "stale");
  return base;
}

async function request(url: string, value: Territory, keys: string, signal: AbortSignal, body?: string) {
  const { revision } = value.summary;
  const lifetime = AbortSignal.any([signal, AbortSignal.timeout(15000)]);
  try {
    const response = await fetch(url, {
      method: body ? "POST" : "GET", credentials: "same-origin", mode: "same-origin",
      ...(body && { headers: { "Content-Type": "application/json" }, body }),
      cache: "no-store", redirect: "error", signal: lifetime,
    });
    lifetime.throwIfAborted();
    const { status, headers } = response;
    if (status !== (body ? 201 : 200)) throw new SelectionError(
      status === 401 ? "expired" : status === 403 ? "denied" : status === 404 || status === 410 ? "stale" :
      status === 409 ? "incompatible" : status === 429 ? "busy" : status === 502 || status < 500 ? "invalid" : "failed");
    check(headers.get("X-Dataset-Revision") === revision, "incompatible");
    check(headers.get("Cache-Control")?.split(",").some(token => token.trim().toLowerCase() === "no-store") &&
      headers.get("Content-Type")?.split(";")[0] === "application/json" &&
      Number(headers.get("Content-Length")) <= maxBytes);
    const bytes = await response.arrayBuffer();
    lifetime.throwIfAborted();
    check(bytes.byteLength <= maxBytes);
    let data: unknown;
    try {
      data = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    } catch {
      throw new SelectionError("invalid");
    }
    check(exact(data, keys));
    check(data.revision === revision, "incompatible");
    check(value.expiresAt > Date.now(), "stale");
    return data;
  } catch (error) {
    signal.throwIfAborted();
    throw error instanceof SelectionError ? error : new SelectionError("failed");
  }
}

async function read(slug: string, value: Territory, path: "table" | "histogram",
  params: Record<string, string>, signal: AbortSignal) {
  const base = selectionBase(slug, value, signal);
  const { state_id } = value.summary;
  const query = new URLSearchParams({ state_id, ...params });
  const keys = path === "table" ? "state_id revision total offset limit rows" :
    "state_id revision field bins null_count contextual ignored_filter interval_rule selected_range";
  const data = await request(base + path + "?" + query, value, keys, signal);
  check(data.state_id === state_id);
  return data;
}

// The tile under the pointer can be clipped or absent. Ask for the full
// sector envelope without replacing the map's selection or its saved filters.
export async function readSectorBounds(slug: string, value: Territory, code: string,
  signal: AbortSignal): Promise<SectorBounds> {
  const base = selectionBase(slug, value, signal);
  const { analysis, summary, metadata } = value;
  check(typeof code === "string" && /^[0-9]{15}$/.test(code) && summary.count > 0 &&
    (!analysis.selected_ids?.length || analysis.selected_ids.includes(code)), "failed");
  const body = JSON.stringify({ ...analysis, selected_ids: [code] });
  const state = await request(base + "states", value, "state_id revision expires_at", signal, body);
  signal.throwIfAborted();
  const id = state.state_id;
  check(typeof id === "string" && /^[0-9a-f]{32}$/.test(id) && id !== summary.state_id &&
    typeof state.expires_at === "string" && Date.parse(state.expires_at) > Date.now());
  const result = await request(base + "summary?state_id=" + id, value,
    "state_id revision count populacao domicilios area_km2 densidade missing area_rule bounds", signal);
  signal.throwIfAborted();
  check(result.state_id === id);
  check(result.count === 1, "failed");
  const box = result.bounds;
  const domain = summary.bounds ?? metadata.bounds;
  const epsilon = 1e-6;
  check(Array.isArray(box) && box.length === 4 && box.every(finite) &&
    box[0] < box[2] && box[1] < box[3] &&
    box[0] >= domain[0] - epsilon && box[1] >= domain[1] - epsilon &&
    box[2] <= domain[2] + epsilon && box[3] <= domain[3] + epsilon);
  return [box[0], box[1], box[2], box[3]];
}

export async function readSectorPage(slug: string, value: Territory, offset: number, signal: AbortSignal): Promise<SectorPage> {
  const total = value.summary.count;
  check(nonnegative(offset) && offset % limit === 0 && (offset === 0 || offset < total));
  const page = await read(slug, value, "table", { limit: String(limit), offset: String(offset) }, signal);
  signal.throwIfAborted();
  check(page.limit === limit && page.offset === offset && page.total === total &&
    Array.isArray(page.rows) && page.rows.length === Math.min(limit, total - offset));
  const { metadata, analysis } = value;
  const names = new Map(metadata.regions.map(r => [r.code, r.name]));
  const allowed = analysis.regions ? new Set(analysis.regions) : null;
  const selected = analysis.selected_ids?.length ? new Set(analysis.selected_ids) : null;
  const ids = new Set<number>();
  const rows: SectorRow[] = [];
  for (const raw of page.rows) {
    check(exact(raw, "id cd_setor cd_mun nm_mun situacao populacao domicilios area_km2 densidade" + (NATIONAL ? " uf" : "")));
    const { id, cd_setor, cd_mun, nm_mun, situacao, populacao, domicilios, area_km2, densidade } = raw;
    check(nonnegative(id) && id < 2 ** 52 && !ids.has(id));
    ids.add(id);
    check(typeof cd_setor === "string" && /^[0-9]{15}$/.test(cd_setor) && cd_setor > (rows.at(-1)?.cd_setor ?? ""));
    check(!selected || selected.has(cd_setor));
    check(typeof cd_mun === "string" && cd_setor.startsWith(cd_mun) && typeof nm_mun === "string" &&
      names.get(cd_mun) === nm_mun && (!analysis.region || analysis.region === cd_mun) && (!allowed || allowed.has(cd_mun)));
    const state = NATIONAL ? raw.uf : undefined;
    if (NATIONAL) check(matchesSectorState(cd_mun, state, analysis.categories?.uf));
    check(typeof situacao === "string" && metadata.categories.situacao.includes(situacao) &&
      (!analysis.categories?.situacao || analysis.categories.situacao.includes(situacao)));
    check(nonnegative(populacao) && nonnegative(domicilios) && finite(area_km2) && area_km2 > 0 &&
      finite(densidade) && densidade >= 0 && close(densidade, populacao / area_km2));
    const row = { cd_setor, cd_mun, nm_mun, ...(typeof state === "string" ? {uf:state} : {}), situacao, populacao, domicilios, area_km2, densidade };
    for (const { name, min, max } of metadata.fields) {
      const range = analysis.filters?.[name];
      check(row[name] >= min && row[name] <= max && (!range || (row[name] >= range.min && row[name] <= range.max)));
    }
    rows.push(row);
  }
  return { total, offset, rows };
}

export async function readSectorHistogram(slug: string, value: Territory, field: string, signal: AbortSignal): Promise<SectorHistogram> {
  const domain = value.metadata.fields.find(f => f.name === field);
  check(domain && Object.hasOwn(units, field));
  const data = await read(slug, value, "histogram", { field, bins: String(intervals), contextual: "true" }, signal);
  signal.throwIfAborted();
  check(data.field === field && data.contextual === true && data.ignored_filter === field &&
    data.interval_rule === "[min,max), com máximo final inclusivo" && nonnegative(data.null_count));
  const range = value.analysis.filters?.[domain.name];
  const selected = data.selected_range;
  if (range) {
    check((exact(selected, "min max") || exact(selected, "min max max_exclusive") && selected.max_exclusive === false) &&
      selected.min === range.min && selected.max === range.max);
  } else check(exact(selected, ""));

  const bins: SectorHistogram["bins"] = [];
  check(Array.isArray(data.bins) && [0, 1, intervals].includes(data.bins.length));
  let total = 0;
  let covered = 0;
  for (const item of data.bins) {
    check(exact(item, "min max count selected"));
    const { min, max, count } = item;
    const last = bins.length === data.bins.length - 1;
    check(finite(min) && finite(max) && nonnegative(count) &&
      (min >= domain.min || close(min, domain.min)) && (max <= domain.max || close(max, domain.max)));
    check(data.bins.length === 1 ? min === max : min < max);
    if (bins.length) check(bins.at(-1)?.max === min && close(max, min + (bins[0].max - bins[0].min)));
    const intersects = !range || (min <= range.max && (max > range.min || (last && max === range.min)));
    check(item.selected === intersects);
    if (intersects) covered += count;
    total += count;
    bins.push({ min, max, count });
  }
  // Contextual counts ignore only the requested field. A zero-result map
  // can therefore still have a populated histogram.
  const context = total + data.null_count;
  if (value.analysis.selected_ids?.length) check(context <= value.analysis.selected_ids.length);
  check(context <= maxSectors && (!bins.length || (bins[0].count > 0 && bins.at(-1)!.count > 0)));
  check(range ? covered >= value.summary.count : context === value.summary.count);
  return { total, bins };
}
