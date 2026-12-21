import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import {
  ibgeLayerRevision, restoreProjectPresentation, saveProjectPresentation, splitProjectPresentation,
} from "../src/pages/Kepler/components/maono-map-shell/project-presentation.ts";
import { IBGE_ID as id } from "../src/pages/Kepler/components/maono-map-shell/ibge-id.ts";

const points = JSON.parse(readFileSync(new URL("./fixtures/maps/golden/map-point-basic.kepler.json", import.meta.url)));
const layerId = "ibge-layer";
const remote = () => ({
  id, metadata: { maonoLab: {
    nativeDatasetId: id, analysis: { dataset: "setores" }, mount: "private-mount", generation: 93,
  } },
  get dataContainer() { throw new Error("Remote rows must never be serialized"); },
});
const json = value => JSON.parse(JSON.stringify(value));

function mixed() {
  const saved = structuredClone(points);
  const { visState: vis, mapState } = saved.config;
  saved.datasets.push({ version: "v1", data: { id: "paths", allData: [[{ type: "Feature", geometry: null }]] } });
  vis.layers.push({
    id: layerId, type: "vectorTile",
    config: { dataId: id, isVisible: false, label: "Setores", color: [34, 173, 164],
      visConfig: { opacity: 0.6, strokeWidth: 1, strokeColor: [11, 79, 91] } },
    visualChannels: { colorField: { name: "populacao", type: "integer" }, colorScale: "quantile" },
  }, { id: "line", type: "geojson", config: { dataId: "paths" } });
  vis.layerOrder = vis.layers.map(layer => layer.id);
  vis.splitMaps = [
    { layers: { points: true, [layerId]: false } },
    { layers: { line: false, [layerId]: true } },
  ];
  vis.interactionConfig.tooltip.fieldsToShow[id] = [{ name: "cd_setor", format: null }];
  vis.filters = [{ dataId: ["paths"] }];
  mapState.isSplit = true;
  mapState.splitMapViewports = [{ longitude: -35.8 }, { longitude: -37.7 }];
  saved.config.uiState = { mapControls: { mapLegend: { active: true, settings: { position: "top" } } } };
  return saved;
}

test("Kepler v1 real com IBGE sem tabela, oculto e sem ler nenhum dado remoto", () => {
  const require = createRequire(import.meta.url);
  const { VectorTileLayer } = require("@kepler.gl/layers");
  const { KeplerGlSchema } = require("@kepler.gl/schemas");
  const layer = new VectorTileLayer({ id: layerId, dataId: id, label: "Setores" });
  layer.updateLayerConfig({ color: [34, 173, 164], isVisible: false, colorField: { name: "populacao", type: "integer" } });
  layer.updateLayerVisConfig({ opacity: 0.6, strokeWidth: 1, stroked: true });
  const { mapState, uiState } = mixed().config;
  const state = {
    mapState, uiState,
    visState: {
      datasets: { [id]: remote() }, layers: [layer], layerOrder: [layerId],
      interactionConfig: {
        tooltip: { enabled: false, config: { fieldsToShow: { [id]: [{ name: "cd_setor", format: null }] } } },
        brush: {}, geocoder: {}, coordinate: {},
      },
      splitMaps: [{ layers: { [layerId]: true } }, { layers: { [layerId]: false } }],
    },
  };
  const { local, presentation } = saveProjectPresentation(state, input => KeplerGlSchema.save(input));
  assert.deepEqual(local.datasets, []);
  assert.deepEqual(local.config.config.visState.layers, []);
  assert.deepEqual(local.config.config.mapState, mapState);
  assert.deepEqual(local.config.config.uiState, uiState);
  assert.equal(local.config.config.visState.interactionConfig.tooltip.enabled, false);
  assert.deepEqual(presentation.split, [true, false]);
  assert.equal(presentation.layer.config.isVisible, false);
  assert.deepEqual(presentation.layer, json(ibgeLayerRevision(layer)));
  assert.deepEqual(presentation.tooltip, [{ name: "cd_setor", format: null }]);
  assert.doesNotMatch(JSON.stringify({ local, presentation }), /private-mount|generation|metadata/);
  const complete = restoreProjectPresentation(json(local), json(presentation));
  const parsed = KeplerGlSchema.parseSavedConfig(complete.config);
  assert.deepEqual(parsed.visState.layers[0].config.colorField, { name: "populacao", type: "integer" });
  assert.equal(parsed.visState.layers[0].id, layerId);
  assert.equal(parsed.visState.layers[0].config.visConfig.opacity, 0.6);
  layer.updateLayerVisConfig({ opacity: 0.1 });
  assert.equal(presentation.layer.config.visConfig.opacity, 0.6);
  assert.equal(state.visState.datasets[id].metadata.maonoLab.generation, 93);
  assert.deepEqual(state.visState.splitMaps[0].layers, { [layerId]: true });
});

for (const wrapped of [true, false]) {
  test("Pontos e GeoJSON preservados sem referências órfãs, envelope " + (wrapped ? "duplo" : "simples"), () => {
    const saved = mixed();
    if (wrapped) saved.config = { version: "v1", config: saved.config };
    const before = structuredClone(saved);
    const { local, presentation } = splitProjectPresentation(saved);
    const { visState: vis } = wrapped ? local.config.config : local.config;
    assert.equal(local.datasets, saved.datasets);
    assert.deepEqual(vis.layers.map(v => v.id), ["points", "line"]);
    assert.deepEqual(vis.layerOrder, ["points", "line"]);
    assert.deepEqual(vis.splitMaps.map(v => v.layers), [{ points: true }, { line: false }]);
    assert.deepEqual(vis.interactionConfig.tooltip.fieldsToShow, points.config.visState.interactionConfig.tooltip.fieldsToShow);
    assert.ok(!JSON.stringify(local).includes(id));
    assert.equal(presentation.index, 1);
    assert.deepEqual(presentation.split, [false, true]);
    const copy = json(local);
    const full = restoreProjectPresentation(copy, json(presentation));
    assert.deepEqual(full, before);
    assert.deepEqual(copy, local);
    assert.deepEqual(saved, before);
    assert.throws(() => restoreProjectPresentation(full, presentation));
  });
}

test("A ausência de uma vista é diferente de visibilidade desativada e tooltip vazio é preservado", () => {
  const input = mixed();
  delete input.config.visState.splitMaps[1].layers[layerId];
  input.config.visState.interactionConfig.tooltip.fieldsToShow[id] = [];
  const { local, presentation } = splitProjectPresentation(input);
  assert.deepEqual(presentation.split, [false, null]);
  assert.deepEqual(restoreProjectPresentation(local, presentation), input);
});

test("Edição observa aparência, não metadados de consulta, domínio dinâmico nem índice de campo", () => {
  const layer = { id: layerId, type: "vectorTile", config: {
    dataId: id, colorField: { name: "populacao", type: "integer", fieldIdx: 4 }, colorScale: "linear",
    columns: {}, visConfig: { opacity: 0.3 }, textLabel: [{ field: { name: "cd_setor", type: "string" } }],
  }, visualChannels: { color: { field: "colorField", scale: "colorScale" } } };
  const key = () => JSON.stringify(ibgeLayerRevision(layer));
  const first = key();
  layer.config.colorField.fieldIdx = 17;
  layer.config.colorDomain = [0, 8];
  layer.generation = "next";
  layer.config.textLabel[0].field.filterProps = { domain: ["a", "b"] };
  assert.equal(key(), first);
  for (const edit of [
    () => layer.config.visConfig.opacity = 0.6,
    () => layer.config.colorScale = "quantile",
    () => layer.config.isVisible = false,
    () => layer.config.colorField.name = "domicilios",
  ]) {
    const original = key();
    edit();
    assert.notEqual(key(), original);
  }
  for (const raw of [null, {}, { config: { textLabel: [undefined] }, visualChannels: { unknown: null } }]) {
    assert.doesNotThrow(() => ibgeLayerRevision(raw));
  }
});

for (const [name, change] of [
  ["tabela local com ID reservado", saved => saved.datasets.push({ data: { id } })],
  ["camada local de mesmo ID", (_, vis) => vis.layers[0].id = layerId],
  ["dois vínculos da mesma base", (_, vis) => vis.layers[0].config.dataId = id],
  ["camada remota ausente", (_, vis) => vis.layers[1].config.dataId = "paths"],
  ["tipo incompatível", (_, vis) => vis.layers[1].type = "point"],
  ["filtro local depende da consulta remota", (_, vis) => vis.filters[0].dataId.push(id)],
  ["transporte embutido no estilo", (_, vis) => vis.layers[1].config.visConfig.tilesetDataUrl = "private"],
  ["URL em campo de apresentação", (_, vis) => vis.layers[1].config.label = "https://example.org/"],
  ["referência de sessão no tooltip", (_, vis) => vis.interactionConfig.tooltip.fieldsToShow[id][0].session_id = 123],
  ["ordem divergente", (_, vis) => vis.layerOrder.reverse()],
]) {
  test("Bloqueia a separação por " + name, () => {
    const saved = mixed();
    change(saved, saved.config.visState);
    const before = structuredClone(saved);
    assert.throws(() => splitProjectPresentation(saved));
    assert.deepEqual(saved, before);
  });
}

for (const [name, change] of [
  ["camada local conflitante", (v, p) => p.layer.id = v.layers[0].id],
  ["tooltip já vinculado", v => v.interactionConfig.tooltip.fieldsToShow[id] = []],
  ["controle de tooltip ausente", v => delete v.interactionConfig.tooltip],
  ["vista já vinculada", v => v.splitMaps[0].layers[layerId] = false],
  ["vista perdida", v => v.splitMaps.pop()],
  ["posição inválida", (_, p) => p.index = 6],
  ["versão futura", (_, p) => p.version = 2],
  ["outro conjunto", (_, p) => p.nativeDatasetId = "other"],
  ["nome de propriedade reservado", (_, p) => p.layer.id = "__proto__"],
]) {
  test("Recusa recomposição por " + name, () => {
    const { local, presentation } = splitProjectPresentation(mixed());
    change(local.config.visState, presentation);
    const original = structuredClone(local);
    assert.throws(() => restoreProjectPresentation(local, presentation));
    assert.deepEqual(local, original);
  });
}

test("Recusa tabela local com ID reservado, fonte ausente e camada descartada pelo schema", () => {
  const state = { visState: { ...mixed().config.visState, datasets: {} } };
  assert.throws(() => saveProjectPresentation(state, mixed));
  state.visState.datasets[id] = { id };
  assert.throws(() => saveProjectPresentation(state, mixed));
  state.visState.datasets[id] = remote();
  assert.throws(() => saveProjectPresentation(state, () => points));
});

test("Divergência entre a ordem de edição e de desenho, camada ou tabela local perdida", () => {
  const state = { visState: { ...mixed().config.visState, datasets: {
    [id]: remote(), "golden-points": { id: "golden-points" }, paths: { id: "paths" },
  } } };
  state.visState.layers.reverse();
  const { local, presentation } = saveProjectPresentation(state, ({ visState }) => {
    assert.deepEqual(Object.keys(visState.datasets), ["golden-points", "paths"]);
    return mixed();
  });
  assert.deepEqual(restoreProjectPresentation(local, presentation), mixed());
  for (const lose of [
    config => config.datasets.pop(),
    config => { config.config.visState.layers.pop(); config.config.visState.layerOrder.pop(); },
    config => { config.config.visState.layers.reverse(); config.config.visState.layerOrder.reverse(); },
  ]) {
    const partial = mixed();
    lose(partial);
    assert.throws(() => saveProjectPresentation(state, () => partial));
  }
});
