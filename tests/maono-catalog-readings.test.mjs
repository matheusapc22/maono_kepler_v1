import { test } from "node:test";
import assert from "node:assert/strict";
import { readSectorPage, readSectorHistogram } from "../src/pages/Kepler/components/maono-map-shell/sector-readings.ts";
import { SelectionError } from "../src/pages/Kepler/components/maono-map-shell/territory-selection.ts";
import { IBGE_PILOT } from "../functions/_lib/lab-tiles-catalog.js";

const { revision } = IBGE_PILOT;
const slug = "mapa-teste";
const base = "/api/projects/" + slug + "/lab-tiles/";
const state_id = "a".repeat(32);
const identity = { state_id, revision };
const headers = { "X-Dataset-Revision": revision, "Cache-Control": "no-store" };
const metadata = {
  dataset: "setores", revision,
  fields: [["populacao", 0, 1624], ["domicilios", 0, 805], ["area_km2", 0.003243955057503, 66.6931716098723],
    ["densidade", 0, 77838.3807122173]].map(([name, min, max]) => ({ name, min, max })),
  regions: [{ code: "2800308", name: "Aracaju" }, { code: "2806701", name: "São Cristóvão" }],
  categories: { situacao: ["Urbana", "Rural", "Sem informação"] },
};
function territory(count = 1, filters = { populacao: { min: 500, max: 600 } }, rural = true) {
  return {
    metadata, expiresAt: Date.now() + 60000,
    analysis: { dataset: "setores", revision, mode: "territory", filters, ...(rural ? { categories: { situacao: ["Rural"] } } : {}) },
    summary: { ...identity, count },
    source: { ...identity, tiles: [base + "tiles/setores/{z}/{x}/{y}.mvt?revision=" + revision + "&state_id=" + state_id] },
  };
}
// R03 and counts computed from the local 2022 GeoJSON. The technical ID is a test value.
const sector = { cd_setor: "280670105000129", cd_mun: "2806701", nm_mun: "São Cristóvão",
  situacao: "Rural", populacao: 579, domicilios: 253, area_km2: 0.647743354787991, densidade: 893.8725433771667 };
const table = () => ({ ...identity, offset: 0, limit: 200, total: 1, rows: [{ ...sector, id: 12 }] });
const ruralCounts = [5, 6, 7, 12, 7, 5, 4, 4, 3, 1, 0, 1];
const allCounts = [96, 156, 186, 282, 306, 194, 101, 26, 14, 0, 1, 1];
function histogram(value, counts = ruralCounts, lo = 2, hi = 579, field = "populacao") {
  const range = value.analysis.filters[field];
  const width = (hi - lo) / counts.length;
  return { ...identity, contextual: true, field, ignored_filter: field, null_count: 0,
    interval_rule: "[min,max), com máximo final inclusivo", selected_range: range ? { ...range, max_exclusive: false } : {},
    bins: counts.map((count, i) => {
      const min = lo + width * i, max = lo + width * (i + 1);
      const selected = !range || min <= range.max && (max > range.min || (i + 1 === counts.length && max >= range.min));
      return { min, max, count, selected };
    }),
  };
}
const page = (value = territory(), offset = 0, signal = new AbortController().signal) => readSectorPage(slug, value, offset, signal);
const chart = (value = territory(), field = "populacao") => readSectorHistogram(slug, value, field, new AbortController().signal);
const rejects = (promise, issue = "invalid") => assert.rejects(promise, e =>
  e instanceof SelectionError && e.issue === issue && !e.message.includes(state_id));
function fixture(t) {
  const calls = [];
  let reply = () => Response.json(table(), { headers });
  t.mock.method(globalThis, "fetch", async (url, options) => {
    calls.push({ url, options });
    return reply();
  });
  return { calls, respond(fn) { reply = fn; }, json(data) { reply = () => Response.json(data, { headers }); } };
}

test("R03 preserva o código oficial e retira os identificadores internos", async t => {
  const f = fixture(t);
  assert.deepEqual(await page(), { total: 1, offset: 0, rows: [sector] });
  f.json(histogram(territory()));
  const result = await chart();
  assert.equal(result.total, 55);
  assert.deepEqual(result.bins.map(b => b.count), ruralCounts);
  assert.deepEqual(Object.keys(result).sort(), ["bins", "total"]);
  assert.deepEqual(Object.keys(result.bins[0]).sort(), ["count", "max", "min"]);
  assert.deepEqual(f.calls.map(c => c.url), [
    base + "table?state_id=" + state_id + "&limit=200&offset=0",
    base + "histogram?state_id=" + state_id + "&field=populacao&bins=12&contextual=true",
  ]);
  for (const { options } of f.calls) {
    assert.equal(options.method, "GET");
    assert.equal(options.mode, "same-origin");
    assert.equal(options.credentials, "same-origin");
    assert.equal(options.redirect, "error");
    assert.equal(options.cache, "no-store");
    assert.equal(options.body, undefined);
  }
});
test("R02 mostra contexto de 1.363, R04 mantém contexto de 55 com tabela vazia", async t => {
  const f = fixture(t);
  const r02 = territory(239, { populacao: { min: 500, max: 600 } }, false);
  f.json(histogram(r02, allCounts, 0, 1624));
  assert.equal((await chart(r02)).total, 1363);
  const r04 = territory(0, { populacao: { min: 580, max: 600 } });
  f.json(histogram(r04));
  assert.equal((await chart(r04)).total, 55);
  f.json({ ...table(), rows: [], total: 0 });
  assert.deepEqual(await page(r04), { total: 0, offset: 0, rows: [] });
  f.json(histogram(r04, [], 0, 0, "densidade"));
  assert.deepEqual(await chart(r04, "densidade"), { total: 0, bins: [] });
});
test("indicadores com valor constante preservam a única classe e a precisão", async t => {
  const f = fixture(t);
  for (const field of ["domicilios", "area_km2", "densidade"]) {
    const n = sector[field];
    f.json(histogram(territory(), [1], n, n, field));
    assert.deepEqual(await chart(territory(), field), { total: 1, bins: [{ min: n, max: n, count: 1 }] });
  }
});
test("páginas de 200 e 39 linhas, ordenadas e vinculadas ao mesmo resumo", async t => {
  const f = fixture(t);
  const value = territory(239, { populacao: { min: 500, max: 600 } }, false);
  for (const offset of [0, 200]) {
    const rows = Array.from({ length: Math.min(200, 239 - offset) }, (_, i) =>
      ({ ...sector, id: offset + i, cd_setor: "2806701" + String(offset + i).padStart(8, "0") }));
    f.json({ ...table(), total: 239, offset, rows });
    const result = await page(value, offset);
    assert.equal(result.rows.length, rows.length);
    assert.equal(result.offset, offset);
    assert.ok(f.calls.at(-1).url.endsWith("&offset=" + offset));
  }
  const a = { ...sector, id: 1 }, b = { ...sector, id: 2, cd_setor: "280670105000130" };
  for (const rows of [[a, { ...b, id: 1 }], [b, a], [a, { ...a, id: 3 }]]) {
    f.json({ ...table(), total: 2, rows });
    await rejects(page(territory(2)));
  }
});
test("bloqueia origem, página, indicador ou seleção inválidos antes de chamar a ponte", async t => {
  const f = fixture(t);
  for (const offset of [-200, 1, 0.5, 200, NaN]) await rejects(page(territory(), offset));
  for (const field of ["renda_media", "__proto__", "situacao", "populacao&bins=8"]) await rejects(chart(territory(), field));
  for (const project of ["outro", "../mapa", ""]) await rejects(readSectorPage(project, territory(), 0, new AbortController().signal), "denied");
  await rejects(page({ ...territory(), expiresAt: 0 }), "stale");
  const other = territory();
  other.source.state_id = "f".repeat(32);
  await rejects(page(other));
  assert.equal(f.calls.length, 0);
});
test("rejeita paginação, linhas, filtros ou acesso a atributos fora do contrato", async t => {
  const f = fixture(t);
  for (const change of [{ total: 2 }, { limit: 10 }, { offset: 200 }, { rows: [] }, { renda: [] }, { state_id: "0".repeat(32) }]) {
    f.json({ ...table(), ...change });
    await rejects(page());
  }
  for (const change of [{ id: 2 ** 52 }, { cd_setor: 280670105000129 }, { cd_setor: "2806701" },
    { nm_mun: "Aracaju" }, { situacao: "Urbana" }, { domicilios: 0.1 }, { area_km2: 0 }, { densidade: 5 },
    { populacao: 602, densidade: 602 / sector.area_km2 }, { renda_status: "x" }]) {
    f.json({ ...table(), rows: [{ ...sector, id: 1, ...change }] });
    await rejects(page());
  }
  f.json(table());
  const value = territory();
  value.analysis.region = "2800308";
  await rejects(page(value));
});
test("exige contexto, faixa inclusiva, quantidade, contiguidade e classes válidas", async t => {
  const f = fixture(t);
  for (const mutate of [
    d => d.contextual = false, d => d.ignored_filter = "densidade", d => d.field = "area_km2",
    d => d.selected_range.max_exclusive = true, d => d.selected_range.min = 501, d => d.interval_rule = "outra",
    d => d.bins.pop(), d => d.bins[1].min++, d => d.bins[1].count = -1, d => d.bins[2].count = 10000,
    d => d.bins[2].selected = true, d => d.bins[0].extra = true, d => d.null_count = -1,
  ]) {
    const data = histogram(territory());
    mutate(data);
    f.json(data);
    await rejects(chart());
  }
});
test("recusas HTTP, respostas inconsistentes e rede não expõem mensagens da ponte", async t => {
  const f = fixture(t);
  for (const [status, issue] of [[401, "expired"], [403, "denied"], [404, "stale"], [410, "stale"],
    [409, "incompatible"], [429, "busy"], [422, "invalid"], [502, "invalid"], [503, "failed"]]) {
    f.respond(() => new Response(state_id, { status }));
    await rejects(page(), issue);
  }
  f.respond(() => { throw new TypeError(state_id); });
  await rejects(chart(), "failed");
  f.json({ ...table(), revision: "outra" });
  await rejects(page(), "incompatible");
  f.respond(() => Response.json(table(), { headers: { ...headers, "X-Dataset-Revision": "outra" } }));
  await rejects(page(), "incompatible");
  for (const change of [{ "Cache-Control": "public" }, { "Content-Type": "text/html" }, { "Content-Length": "2097153" }]) {
    f.respond(() => Response.json(table(), { headers: { ...headers, ...change } }));
    await rejects(page());
  }
  f.respond(() => new Response("{", { headers: { ...headers, "Content-Type": "application/json" } }));
  await rejects(page());
});
test("cancelamento descarta tanto leituras pendentes quanto respostas tardias", async t => {
  const f = fixture(t);
  const ctrl = new AbortController();
  f.respond(() => { ctrl.abort(); return Response.json(table(), { headers }); });
  await assert.rejects(page(territory(), 0, ctrl.signal), { name: "AbortError" });
  await assert.rejects(page(territory(), 0, ctrl.signal), { name: "AbortError" });
  assert.equal(f.calls.length, 1);
});
