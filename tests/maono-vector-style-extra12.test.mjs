import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, before, test } from "node:test";
import { IBGE_ID } from "../src/pages/Kepler/components/maono-map-shell/ibge-id.ts";
import { ibgeLayerRevision } from "../src/pages/Kepler/components/maono-map-shell/project-presentation.ts";
import { createKeplerEngineCommands } from "../src/pages/Kepler/engine-adapter/commands.ts";
import { selectEngineSnapshot } from "../src/pages/Kepler/engine-adapter/selectors.ts";

const { VectorTileLayer } = createRequire(import.meta.url)("@kepler.gl/layers");
const previousWindow = globalThis.window;
before(() => { globalThis.window = new EventTarget(); });
after(() => {
  if (previousWindow === undefined) delete globalThis.window;
  else globalThis.window = previousWindow;
});

function sectors(edit = true) {
  const id = "setores-ibge";
  const data = {
    id: IBGE_ID, label: "Setores", allData: [],
    fields: [{
      id: "populacao", name: "populacao", fieldIdx: 0, type: "integer",
      filterProps: { domain: [0, 1624] },
    }],
    metadata: { maonoLab: {
      nativeDatasetId: IBGE_ID, mount: "private-mount", count: 239,
      analysis: {
        dataset: "setores", revision: "ibge2022-59b893faf81e3951", mode: "territory",
        filters: { populacao: { min: 500, max: 600 } },
      },
    } },
  };
  const layer = new VectorTileLayer({ id, dataId: IBGE_ID, label: data.label });
  layer.updateLayerConfig({ color: [34, 173, 164], colorField: null });
  layer.updateLayerVisConfig({
    opacity: 0.6, stroked: true, strokeColor: [11, 79, 91], strokeOpacity: 0.95, strokeWidth: 1,
  });
  const datasets = { [IBGE_ID]: data };
  const visState = { datasets, layers: [layer], layerOrder: [id], filters: [] };
  const getState = () => ({ demo: { keplerGl: { map: { visState: { ...visState }, mapState: {} } } } });
  const actions = [];
  const commands = createKeplerEngineCommands({
    getState, context: null, dispatch: action => actions.push(action),
    capabilities: { inspectLayer: true, viewLayers: true, editLayers: edit, editLayerStyle: edit },
    setSelectedLayerId() {}, isTransientDataset() { return false; },
    markTransientDataset() {}, markPersistentDataset() {},
  });
  const style = () => selectEngineSnapshot(getState(), id).layers[0].style;
  const originalData = structuredClone(datasets);
  const checkData = () => {
    assert.equal(layer.config.dataId, IBGE_ID);
    assert.deepEqual(datasets, originalData);
    assert.deepEqual(visState.layerOrder, [id]);
    assert.deepEqual(visState.filters, []);
  };
  function apply(name, value) {
    assert.deepEqual(commands[name](id, value), { ok: true, changed: true }, name);
    assert.equal(actions.length, 1, name);
    const { payload } = actions.pop();
    assert.equal(payload.meta._id_, "map");
    if (payload.newVisConfig) layer.updateLayerVisConfig(payload.newVisConfig);
    else layer.updateLayerConfig(payload.newConfig);
    assert.deepEqual(commands[name](id, value), { ok: true, changed: false }, name);
    assert.equal(actions.length, 0, name);
    checkData();
  }
  function reject(name, value, code = "COMMAND_INVALID") {
    const original = structuredClone(ibgeLayerRevision(layer));
    const result = commands[name](id, value);
    const message = name + " (" + String(value) + ")";
    assert.equal(result.ok, false, message);
    assert.equal(result.code, code, message);
    assert.equal(actions.length, 0, message);
    assert.deepEqual(ibgeLayerRevision(layer), original, message);
    checkData();
  }
  return { apply, reject, layer, style };
}

test("IBGE • o tema preserva a cor fixa e a volta à cor fixa preserva a paleta, o contorno e o recorte", () => {
  const { apply, layer, style } = sectors();
  apply("setFixedColor", [255, 0, 32]);
  apply("setLayerOpacity", 0.29);
  apply("setStrokeColor", [0, 0, 0]);
  apply("setStrokeOpacity", 0);
  apply("setStrokeWidth", 0.4);
  apply("setColorField", "populacao");
  const palette = ["#F7FBFF", "#4A87B4"];
  apply("setColorPalette", palette);
  const themed = style();
  assert.equal(themed.colorField, "populacao");
  assert.deepEqual(themed.colorPalette, palette);
  apply("setColorField", null);
  const fixed = style();
  assert.equal(fixed.colorField, null);
  assert.deepEqual(fixed.color, [255, 0, 32]);
  assert.equal(fixed.opacity, 0.29);
  assert.deepEqual(fixed.strokeColor, [0, 0, 0]);
  assert.equal(fixed.strokeOpacity, 0);
  assert.equal(fixed.strokeWidth, 0.4);
  const saved = ibgeLayerRevision(layer);
  assert.equal(saved.visualChannels.colorField, null);
  assert.deepEqual(saved.config.color, fixed.color);
  assert.deepEqual(saved.config.visConfig.colorRange.colors, palette);
  assert.doesNotMatch(JSON.stringify(saved), /private-mount|filterProps|allData|analysis/);
  apply("setColorField", "populacao");
  assert.deepEqual(style(), themed);
});

test("IBGE • ocultar e reativar o contorno conserva as propriedades inclusive na revisão salva", () => {
  const { apply, style, layer } = sectors();
  apply("setStrokeColor", [255, 255, 255]);
  apply("setStrokeOpacity", 0.33);
  apply("setStrokeWidth", 0.1);
  const visible = style();
  apply("setStrokeEnabled", false);
  assert.deepEqual(style(), { ...visible, strokeEnabled: false });
  const saved = ibgeLayerRevision(layer).config.visConfig;
  assert.equal(saved.stroked, false);
  assert.equal(saved.strokeWidth, 0.1);
  assert.equal(saved.strokeOpacity, 0.33);
  assert.deepEqual(saved.strokeColor, [255, 255, 255]);
  apply("setStrokeEnabled", true);
  assert.deepEqual(style(), visible);
});

test("IBGE • o seletor usa stroked e strokeWidth mesmo com chaves de pontos e GeoJSON na configuração", () => {
  const { style, layer } = sectors();
  Object.assign(layer.config.visConfig, { outline: true, thickness: 7, stroked: false, strokeWidth: 0.3 });
  assert.equal(style().strokeEnabled, false);
  assert.equal(style().strokeWidth, 0.3);
  Object.assign(layer.config.visConfig, { outline: false, thickness: 0, stroked: true, strokeWidth: 10 });
  assert.equal(style().strokeEnabled, true);
  assert.equal(style().strokeWidth, 10);
});

test("IBGE • ao inspecionar uma revisão anterior, o painel reflete a aparência efetiva sem regravar o estilo", () => {
  const { style, layer } = sectors();
  const vis = layer.config.visConfig;
  Object.assign(vis, { strokeColor: null, strokeWidth: 0, filled: false });
  const inherited = style();
  assert.deepEqual(inherited.strokeColor, layer.config.color);
  assert.equal(inherited.strokeWidth, 1);
  assert.equal(inherited.fillEnabled, true);
  assert.equal(vis.strokeColor, null);
  assert.equal(vis.strokeWidth, 0);
  assert.equal(vis.filled, false);
  vis.strokeWidth = 12;
  assert.equal(style().strokeWidth, 12);
  assert.equal(vis.strokeWidth, 12);
});

test("IBGE • as opacidades aceitam os dois extremos independentemente e a largura aceita 0,1 a 10 px", () => {
  const { apply, style } = sectors();
  for (const [fill, stroke, width] of [[0, 1, 10], [1, 0, 0.1], [0.75, 0.12, 1.5]]) {
    apply("setLayerOpacity", fill);
    apply("setStrokeOpacity", stroke);
    apply("setStrokeWidth", width);
    assert.equal(style().opacity, fill);
    assert.equal(style().strokeOpacity, stroke);
    assert.equal(style().strokeWidth, width);
    assert.equal(style().strokeEnabled, true);
  }
});

test("IBGE • canais RGB fracionários são arredondados sem modificar os valores recebidos", () => {
  const { apply, style } = sectors();
  const input = Object.freeze([0.3, 85.5, 254.9]);
  apply("setFixedColor", input);
  apply("setStrokeColor", input);
  assert.deepEqual(style().color, [0, 86, 255]);
  assert.deepEqual(style().strokeColor, [0, 86, 255]);
});

for (const name of ["setLayerOpacity", "setStrokeOpacity", "setStrokeWidth"]) {
  test("IBGE • " + name + " rejeita entradas inválidas sem convertê-las implicitamente", () => {
    const { reject } = sectors();
    const outside = name === "setStrokeWidth" ? [0, 0.09, 10.01] : [-0.01, 1.01];
    for (const value of [...outside, NaN, Infinity, -Infinity, undefined, null, "", "0.5", true, false, [0.5]]) {
      reject(name, value);
    }
  });
}

for (const name of ["setFixedColor", "setStrokeColor"]) {
  test("IBGE • " + name + " rejeita canais ausentes, tipos incorretos e cores fora dos limites", () => {
    const { reject } = sectors();
    const sparse = Object.assign(Array(3), { 0: 1, 2: 3 });
    for (const value of [
      null, "#000000", [1, 2], [1, 2, 3, 4], [-0.1, 0, 255], [0, 255.1, 0], [0, NaN, 0],
      [Infinity, 1, 1], sparse, [null, 1, 1], ["255", 0, 0], [0, 0, true], [0, [12], 0],
    ]) reject(name, value);
  });
}

test("IBGE • visibilidade do contorno exige um booleano", () => {
  const { reject } = sectors();
  for (const value of ["false", "true", 0, 1, null, undefined, [], {}]) reject("setStrokeEnabled", value);
});

test("IBGE • o modo leitura permite inspecionar o estilo e impede inclusive comandos válidos", () => {
  const { style, reject } = sectors(false);
  assert.equal(style().compatibility.supported, true);
  assert.equal(style().strokeOpacity, 0.95);
  for (const [name, value] of [
    ["setLayerOpacity", 0], ["setFixedColor", [0, 0, 0]], ["setColorField", "populacao"],
    ["setStrokeEnabled", false], ["setStrokeColor", [255, 255, 255]], ["setStrokeWidth", 10],
    ["setStrokeOpacity", 0], ["setColorField", null],
  ]) reject(name, value, "CAPABILITY_DENIED");
});
