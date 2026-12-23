import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { validateLabTilesProject as validate } from "../functions/_lib/lab-tiles-project.js";

const nativeId = "ibge-se-01";
const fixture = name => JSON.parse(readFileSync(new URL("./fixtures/maps/" + name, import.meta.url), "utf8"));
const real = fixture("maono-ibge-52.json");
const fresh = () => structuredClone(real);
const copy = input => structuredClone(input);
function parts(project) {
  const { maono, config: { config } } = project;
  const { labTiles: ref, labTilesPresentation: p } = maono;
  const [entry] = ref.datasets;
  return { project, maono, ref, entry, a: entry.analysis, p, layer: p.layer, config, vis: config.visState };
}
const polygon = { type: "Polygon", coordinates: [[[-37, -11], [-37, -10], [-36, -11], [-37, -11]]] };
const panel = {
  version: 1, nativeDatasetId: nativeId, inactiveRegion: "2806701",
  fields: [
    { field: "situacao", enabled: false }, { field: "populacao", enabled: true },
    { field: "cd_mun", enabled: false }, { field: "densidade", enabled: true },
  ],
};

test("documento real misto da 5.2 e projeção sem linhas preservam pontos e filtros suspensos", () => {
  const full = fresh();
  assert.equal(validate(full), true);
  assert.deepEqual(full, real);
  full.datasets = [{ data: { id: "golden-points" } }];
  delete full.info;
  assert.equal(validate(full), true);
  full.config = full.config.config;
  assert.equal(validate(full), true);
});
test("IBGE sozinho sem tabela e sem camada local", () => {
  const { project, vis, p } = parts(fresh());
  project.datasets = [];
  vis.layers = [];
  vis.interactionConfig.tooltip.fieldsToShow = {};
  p.index = 0;
  assert.equal(validate(project), true);
});
test("mapas sem a extensão mantêm a compatibilidade", () => {
  for (const file of ["map-point-basic.kepler.json", "map-filters-smart-histogram.kepler.json"]) {
    const local = fixture("golden/" + file);
    local.maono = { custom: { count: 2, url: "https://example.org" } };
    assert.equal(validate(local), false);
  }
  const local = fresh();
  delete local.maono;
  assert.equal(validate(local), false);
});
test("sem percorrer nem excluir conteúdo local, inclusive campos que coincidem com nomes da extensão", () => {
  const full = fresh();
  const data = full.datasets[0].data;
  data.fields.push({ name: "token", type: "string" });
  full.maono.custom = { url: "https://example.org", id: nativeId };
  data.allData.push([1, 2, "maonoLab", "ibge-se-01"]);
  assert.equal(validate(full), true);
  Object.defineProperty(data, "allData", { get() { throw new Error("row access"); } });
  assert.equal(validate(full), true);
});
test("ordem do painel, região inativa, campo neutro, tela dividida e camada oculta", () => {
  const { project, vis, config, maono, p, layer } = parts(fresh());
  maono.labTilesPanel = panel;
  config.mapState.isSplit = true;
  vis.splitMaps = [{ layers: { points: true } }, { layers: { points: false } }];
  p.split = [false, null];
  layer.config.isVisible = false;
  layer.visualChannels.colorField = { name: "area_km2", type: "real" };
  assert.equal(validate(project), true);
  assert.deepEqual(maono.labTilesPanel, panel);
});
test("recorte, município ativo, três faixas, categorias e códigos explícitos", () => {
  const { project, a } = parts(fresh());
  a.mode = "drawn";
  a.geometry = polygon;
  a.spatial_rule = "intersects";
  a.region = "2800308";
  a.filters.area_km2 = { min: 0.1, max: 1.345 };
  a.filters.domicilios = { min: 0, max: 450 };
  a.selected_ids = ["280030805000001"];
  assert.equal(validate(project), true);
  a.mode = "viewport";
  a.selected_ids = [];
  assert.equal(validate(project), true);
});
for (const [name, mutate] of [
  ["versão do projeto", ({ project }) => project.version = "v2"],
  ["versão do envelope", ({ project }) => project.config.version = "v2"],
  ["configurações concorrentes", ({ project }) => project.config.visState = {}],
  ["vínculo ausente", ({ maono }) => delete maono.labTiles],
  ["complemento órfão", ({ maono }) => { delete maono.labTiles; delete maono.labTilesPresentation; maono.labTilesPanel = panel; }],
  ["apresentação ausente", ({ maono }) => delete maono.labTilesPresentation],
  ["extensão paralela", ({ maono }) => maono.labTilesPreview = { count: 239 }],
  ["referência aninhada", ({ config }) => config.maono = real.maono],
  ["versão da referência", ({ ref }) => ref.version = 2],
  ["mais de um conjunto", ({ ref }) => ref.datasets.push(copy(ref.datasets[0]))],
  ["identificador estrangeiro", ({ entry }) => entry.nativeDatasetId = "other"],
  ["fonte estrangeira", ({ a }) => a.dataset = "quadras"],
  ["revisão incorreta", ({ a }) => a.revision += ".nova"],
  ["código inválido", ({ a }) => a.selected_ids = [280030805000001]],
  ["código duplicado", ({ a }) => a.selected_ids = ["280030805000001", "280030805000001"]],
  ["mais de dois mil códigos", ({ a }) => a.selected_ids = Array.from({ length: 2001 }, (_, i) => String(i).padStart(15, "0"))],
  ["outro município", ({ a }) => a.region = "0000000"],
  ["limite local excedido", ({ a }) => a.filters.populacao.max = 1625],
  ["domicílios fracionários", ({ a }) => a.filters.domicilios = { min: 1.5, max: 2 }],
  ["faixa invertida", ({ a }) => a.filters.populacao.min = 710],
  ["área fora da base", ({ a }) => a.filters.area_km2 = { min: 0, max: 100 }],
  ["categoria repetida", ({ entry }) => entry.disabled.categories.situacao.push("Rural")],
  ["predicado ativo e suspenso", ({ a }) => a.categories = { situacao: ["Urbana"] }],
  ["regra espacial incorreta", ({ a }) => a.spatial_rule = "contains"],
  ["modo sem geometria", ({ a }) => a.mode = "viewport"],
  ["geometria sem modo", ({ a }) => a.geometry = polygon],
  ["anel aberto", ({ a }) => { a.mode = "drawn"; a.geometry = copy(polygon); a.geometry.coordinates[0].pop(); }],
  ["painel incompleto", ({ maono }) => maono.labTilesPanel = { ...panel, fields: panel.fields.slice(1) }],
  ["painel contraditório", ({ maono }) => { maono.labTilesPanel = copy(panel); maono.labTilesPanel.fields[0].enabled = true; }],
  ["região inativa inválida", ({ maono }) => maono.labTilesPanel = { ...panel, inactiveRegion: "fake" }],
  ["transporte no painel", ({ maono }) => maono.labTilesPanel = { ...panel, state_id: "private" }],
  ["contagem", ({ entry }) => entry.count = 1],
  ["estado de consulta", ({ a }) => a.state_id = "private"],
  ["credencial", ({ p }) => p.sessionToken = "private"],
  ["URL de transporte", ({ layer }) => layer.config.label = "/api/projects/example/lab-tiles/tiles/setores/1"],
  ["malha no estilo", ({ layer }) => layer.config.visConfig.geometry = polygon],
  ["histograma embutido", ({ layer }) => layer.config.visConfig.colorRange.histogram = []],
  ["opacidade inválida", ({ layer }) => layer.config.visConfig.opacity = 2],
  ["tipo da camada", ({ layer }) => layer.type = "point"],
  ["visibilidade inválida", ({ layer }) => layer.config.isVisible = "true"],
  ["canal desconhecido", ({ layer }) => layer.visualChannels.colorField = { name: "other", type: "integer" }],
  ["campo da dica inexistente", ({ p }) => p.tooltip[0].name = "other"],
  ["colisão de camada", ({ layer }) => layer.id = "points"],
  ["colisão de tabela", ({ project }) => project.datasets[0].data.id = nativeId],
  ["duas identidades de tabela", ({ project }) => project.datasets[0].id = "wrong"],
  ["camada aponta para tabela ausente", ({ vis }) => vis.layers[0].config.dataId = "absent"],
  ["camada remota entre locais", ({ vis }) => vis.layers[0].config.dataId = [nativeId]],
  ["dica órfã", ({ vis }) => vis.interactionConfig.tooltip.fieldsToShow[nativeId] = []],
  ["filtro órfão", ({ vis }) => vis.filters.push({ dataId: [nativeId] })],
  ["ordem incorreta", ({ p }) => p.index = 2],
  ["referência visual trocada", ({ p }) => p.nativeDatasetId = "foreign"],
  ["outra vista", ({ p }) => p.split = [false, true]],
  ["câmera corrompida", ({ config }) => config.mapState.zoom = null],
  ["legenda inválida", ({ config }) => config.uiState.mapControls.mapLegend.active = "sim"],
]) {
  test("rejeita " + name, () => {
    const input = fresh();
    mutate(parts(input));
    const original = copy(input);
    assert.throws(() => validate(input));
    assert.deepEqual(input, original);
  });
}
for (const [name, edit] of [
  ["ID da camada em filtros", c => c.config.config.visState.filters.push({ dataId: [nativeId] })],
  ["ID reservado na tabela", c => c.datasets[0].info = { id: nativeId }],
  ["metadados da sessão", c => c.datasets[0].data.metadata.maonoLab = { mount: "test" }],
  ["URL das telhas", c => c.datasets[0].data.metadata.tilesetDataUrl = "/api/projects/demo/lab-tiles/tiles/setores/{z}"],
]) {
  test("bloqueia fonte incorporada sem maono.labTiles por " + name, () => {
    const input = fresh();
    delete input.maono;
    edit(input);
    assert.throws(() => validate(input));
  });
}
