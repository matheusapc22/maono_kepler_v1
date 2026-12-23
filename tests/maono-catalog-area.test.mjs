import { test } from "node:test";
import assert from "node:assert/strict";
// Estes dados de teste simulam a revisão com dois municípios. A API do
// projeto Brasil publica outra revisão, validada em testar-poligono.mjs.
const entry = Object.freeze({
  dataset: "setores", revision: "ibge2022-59b893faf81e3951",
  label: "IBGE · Censo 2022 · Setores censitários de Aracaju e São Cristóvão (SE)",
  source: "IBGE", year: 2022, count: 1363,
  fields: ["cd_setor","cd_mun","nm_mun","situacao","populacao","domicilios","area_km2","densidade"],
});
import { isSectorArea, copySectorArea } from "../src/pages/Kepler/components/maono-map-shell/sector-area.ts";
import { compileSelection } from "../src/pages/Kepler/components/maono-map-shell/territory-filters.ts";
import { ruleKey, sectorRule } from "../src/pages/Kepler/components/maono-map-shell/sector-filters.ts";
import { prepareTerritory, SelectionError } from "../src/pages/Kepler/components/maono-map-shell/territory-selection.ts";
import { bindReadings } from "../src/pages/Kepler/components/maono-map-shell/bind-readings.ts";

const { revision } = entry;
const scope = { status: "ready", slug: "map", generation: "test", canFilter: true };
const base = "/api/projects/map/lab-tiles/";
const all = { mode: "territory" };
const box = (x, y, size) => [[x,y],[x+size,y],[x+size,y+size],[x,y+size],[x,y]];
const shape = (coordinates, mode = "drawn", type = "Polygon") => ({ mode, geometry: { type, coordinates } });
const drawn = shape([box(-37.08, -10.97, 0.03)]);
const viewport = shape([box(-37.12, -10.99, 0.04)], "viewport");
const multi = shape([[box(-37.07, -10.97, 0.02)], [box(-37.16, -10.95, 0.03)]], "drawn", "MultiPolygon");
const bounds = [-37.4,-11.2,-37,-10.8];
const meta = {
  dataset: "setores", revision, bounds, minzoom: 0, maxzoom: 18, spatial_rule: "intersects", source_layer: "setores",
  state_ttl_seconds: 3600, notice: "Setor inteiro",
  source: { organization: "IBGE", year: 2022, catalog: "https://www.ibge.gov.br/estatisticas/sociais/trabalho/22827-censo-demografico-2022.html?edicao=41852&t=resultados" },
  fields: [["populacao","pessoas"],["domicilios","domicílios"],["area_km2","km²"],["densidade","pessoas/km²"]]
    .map(([name,unit]) => ({ name, label: name, unit, min: 0, max: 2000, type: "number" })),
  regions: [{ name: "Aracaju", code: "2800308", bounds }, { name: "São Cristóvão", code: "2806701", bounds }],
  categories: { situacao: ["Rural", "Sem informação", "Urbana"] },
};
const pop = sectorRule(meta, "populacao", [500,600]);
const rural = sectorRule(meta, "situacao", ["Rural"]);
const city = sectorRule(meta, "cd_mun", ["2806701"]);
const issue = expected => error => error instanceof SelectionError && error.issue === expected;

test("aceita área desenhada, janela, ilhas, buraco e toque pontual sem alterar as coordenadas", () => {
  for (const area of [all, drawn, viewport, multi, shape([box(0,0,5),box(1,1,2)]),
    shape([[box(0,0,1)],[box(1,1,2)]], "drawn", "MultiPolygon")]) {
    assert.equal(isSectorArea(area), true);
    const copy = copySectorArea(area);
    assert.deepEqual(copy, area);
    if (copy.geometry) assert.notEqual(copy.geometry.coordinates[0][0], area.geometry.coordinates[0][0]);
  }
});
test("recusa forma inválida, cruzamento, sobreposição, anel aberto e dados fora dos limites", () => {
  for (const invalid of [null, {}, { ...all, geometry: null }, { mode: "viewport" }, { ...drawn, mode: "outro" },
    { ...drawn, extra: true }, { ...drawn, geometry: { ...drawn.geometry, crs: "fake" } },
    shape([], "drawn", "Point"), shape([]), shape([[]]), shape([[[0,0],[1,1],[2,2],[0,0]]]),
    shape([[[0,0],[3,3],[0,3],[2,0],[0,0]]]), shape([box(0,0,1).slice(0,-1)]),
    shape([box(0,0,1),box(2,2,1)]), shape([[box(0,0,3)],[box(1,1,1)]], "drawn", "MultiPolygon"),
    shape([[box(0,0,2)],[box(1,1,2)]], "drawn", "MultiPolygon"),
    shape([box(179,0,2)]), shape([box(0,85,1)]), shape([[[-179,0],[179,0],[0,2],[-179,0]]]),
    ...[[0,1,2],[0,NaN],[0,Infinity],["0",0]].map(point => shape([[[0,0],[1,0],point,[0,0]]]))]) {
    assert.equal(isSectorArea(invalid), false);
    assert.throws(() => compileSelection(entry, [], invalid), TypeError);
  }
});
test("o limite de 2.000 posições soma todos os anéis e seus fechamentos", () => {
  const ring = Array.from({length:1992}, (_,x) => [x/1992,0]);
  ring.push([1,1],[0,1],[0,0]);
  const area = shape([[ring], [box(2,2,1)]], "drawn", "MultiPolygon");
  assert.equal(isSectorArea(area), true);
  ring.splice(1,0,[0.00001,0]);
  assert.equal(isSectorArea(area), false);
});
test("chave estável combina recorte, município, categoria e faixa, sem regras desativadas", () => {
  const key = ruleKey(entry, [pop, city, rural], drawn);
  assert.equal(key, ruleKey(entry, [rural, city, pop], {geometry: drawn.geometry, mode: "drawn"}));
  assert.equal(key, ruleKey(entry, [pop, city, rural, sectorRule(meta, "domicilios", [2,5], false)], drawn));
  assert.notEqual(key, ruleKey(entry, [pop, city, rural], { ...drawn, mode: "viewport" }));
  assert.notEqual(key, ruleKey(entry, [pop, city, rural], multi));
  const active = { dataset: "setores", revision, filters: { populacao: {min:500,max:600} },
    categories: { situacao:["Rural"] }, region: "2806701" };
  assert.deepEqual(JSON.parse(key), { ...active, ...drawn, spatial_rule: "intersects" });
  assert.deepEqual(JSON.parse(ruleKey(entry, [pop, city, rural], all)), { ...active, ...all });
  assert.deepEqual(JSON.parse(ruleKey(entry, [], all)), { dataset: "setores", revision, ...all });
});

function fixture(t, count, override = () => {}) {
  const bodies = [];
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const [path, query] = url.slice(base.length).split("?");
    requests.push({ path, query });
    if (path === "states") bodies.push(JSON.parse(init.body));
    const state_id = String(bodies.length).padStart(32, "0");
    const identity = { revision, state_id };
    const result = {
      catalog: { ok: true, datasets: [entry] }, metadata: meta,
      states: { ...identity, expires_at: new Date(Date.now() + 3600000).toISOString() },
      summary: { ...identity, count, populacao: count ? 579 : null, domicilios: count ? 253 : null,
        area_km2: count ? 1 : null, densidade: count ? 579 : null, missing: {populacao:0}, area_rule: "Setor inteiro" },
      tilejson: { ...identity, tilejson: "3.0.0", name: "setores", scheme: "xyz", bounds, minzoom:0, maxzoom:18,
        attribution:"IBGE · Censo 2022", tiles:[base+"tiles/setores/{z}/{x}/{y}.mvt?revision="+revision+"&state_id="+state_id] },
      table: { ...identity, limit:200, offset:0, rows:[], total:0 },
      histogram: { ...identity, field:"populacao", bins:[], null_count:0, contextual:true,
        ignored_filter:"populacao", selected_range:{}, interval_rule:"[min,max), com máximo final inclusivo" },
    }[path];
    const status = await override(path, bodies.length, init.signal) ?? (path === "states" ? 201 : 200);
    return Response.json(result, { status, headers: { "Cache-Control":"no-store", "X-Dataset-Revision":revision } });
  });
  return { bodies, requests };
}
function select(area, rules = [], ctrl = new AbortController(), permitted = true) {
  return prepareTerritory({ ...scope, canFilter:permitted }, entry, ctrl.signal, () => {}, undefined, rules, area);
}
test("sem edição ou com área inválida não há pedido nem retorno ao território completo", async t => {
  const f = fixture(t, 1);
  await assert.rejects(select(drawn, [], undefined, false), issue("denied"));
  await assert.rejects(select(shape([])), issue("invalid"));
  assert.equal(f.requests.length, 0);
});
test("uma área sem atributos admite interseção parcial com um setor inteiro", async t => {
  const f = fixture(t, 1);
  const next = await select(multi);
  assert.equal(next.summary.count, 1);
  assert.equal(next.summary.populacao, 579);
  assert.deepEqual(f.bodies, [{ dataset:"setores", revision, ...multi, spatial_rule:"intersects" }]);
  await assert.rejects(select(all), issue("invalid"));
});
test("área vazia mantém tabela e histograma vinculados à seleção do mapa", async t => {
  const f = fixture(t, 0);
  const value = await select(viewport);
  const owner = new AbortController();
  const readings = bindReadings(scope.slug, value, owner.signal, assert.fail);
  assert.deepEqual(await readings.page(0, owner.signal), { total:0, offset:0, rows:[] });
  assert.deepEqual(await readings.histogram("populacao", owner.signal), { total:0, bins:[] });
  for (const { query } of f.requests.slice(3)) {
    assert.equal(new URLSearchParams(query).get("state_id"), value.source.state_id);
  }
  assert.equal(f.bodies.length, 1);
});
test("renovação copia e repete a mesma janela com os mesmos atributos", async t => {
  const area = structuredClone(viewport), filters = structuredClone([pop, rural, city]);
  const f = fixture(t, 1, (path, n) => {
    if (path === "summary" && n === 1) {
      area.geometry.coordinates[0][0][0] = 100;
      filters[0].value[0] = 10;
      return 410;
    }
  });
  const next = await select(area, filters);
  assert.equal(f.bodies.length, 2);
  assert.deepEqual(f.bodies[0], f.bodies[1]);
  assert.deepEqual(next.analysis, JSON.parse(ruleKey(entry, [pop,rural,city], viewport)));
  assert.equal(next.summary.state_id, next.source.state_id);
});
test("cancelar a área em voo impede a publicação de um resumo atrasado", async t => {
  const ctrl = new AbortController();
  const started = Promise.withResolvers(), resume = Promise.withResolvers();
  const f = fixture(t, 1, async (path, n) => {
    if (path === "summary" && n === 1) { started.resolve(); await resume.promise; }
  });
  const pending = select(drawn, [pop], ctrl);
  await started.promise;
  ctrl.abort();
  const next = await select(viewport, [pop]);
  resume.resolve();
  await assert.rejects(pending, { name:"AbortError" });
  assert.equal(f.bodies.length, 2);
  assert.deepEqual(next.analysis.geometry, viewport.geometry);
});
