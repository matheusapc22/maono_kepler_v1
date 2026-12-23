import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, before, test } from "node:test";
import { IBGE_ID } from "../src/pages/Kepler/components/maono-map-shell/ibge-id.ts";
import { ibgeLayerRevision } from "../src/pages/Kepler/components/maono-map-shell/project-presentation.ts";
import { forkLayer } from "../src/pages/Kepler/components/maono-map-shell/png-scene.ts";
import { createKeplerEngineCommands } from "../src/pages/Kepler/engine-adapter/commands.ts";
import { layerStyleCompatibilityForType } from "../src/pages/Kepler/engine-adapter/layer-style-management.ts";
import { normalizeKeplerLayers, selectEngineSnapshot } from "../src/pages/Kepler/engine-adapter/selectors.ts";

const { VectorTileLayer } = createRequire(import.meta.url)("@kepler.gl/layers");
const previousWindow = globalThis.window;
before(() => { globalThis.window = new EventTarget(); });
after(() => {
  if (previousWindow === undefined) delete globalThis.window;
  else globalThis.window = previousWindow;
});

const id = "setores-ibge";
const palette = {
  id: "azuis", kind: "sequential", label: "Azuis",
  colors: ["#D5EAF3", "#4385BA", "#123762"],
};
const editor = { editLayerStyle: true, editLayers: true, duplicateLayer: true };

test("a captura do IBGE mantém o leitor de população em memória e isola as configurações de cada painel", () => {
  const {layer, data}=scenario();
  const valueAccessor = row => row.properties.populacao;
  layer.updateLayerConfig({colorField:{...data.fields[2],valueAccessor},colorScale:"quantize"});
  assert.throws(()=>structuredClone(layer.config),{name:"DataCloneError"});
  const scene=forkLayer(layer);
  const panel=forkLayer(scene);
  assert.ok(panel instanceof VectorTileLayer);
  assert.equal(panel.config.colorField.valueAccessor({properties:{populacao:579}}),579);
  panel.config.colorField.filterProps.domain[0]=100;
  panel.config.visConfig.opacity=0.9;
  assert.equal(layer.config.colorField.filterProps.domain[0],0);
  assert.equal(scene.config.colorField.filterProps.domain[0],0);
  assert.equal(scene.config.visConfig.opacity,0.6);
  assert.equal(layer.config.visConfig.opacity,0.6);
  assert.deepEqual(ibgeLayerRevision(layer).visualChannels.colorField,{name:"populacao",type:"integer"});
});

test("a captura continua rejeitando funções desconhecidas fora do leitor do campo de cor", () => {
  const {layer}=scenario();
  layer.config.visConfig.unknownAccessor=()=>42;
  assert.throws(()=>forkLayer(layer),{name:"DataCloneError"});
});

function scenario({ capabilities = editor, dataId = IBGE_ID, tagged = true, type = "vectorTile" } = {}) {
  const data = {
    id: dataId, label: "Setores", allData: [],
    fields: [
      { name: "cd_setor", type: "string" },
      { name: "situacao", type: "string" },
      { name: "populacao", type: "integer", filterProps: { domain: [0, 1624] } },
      { name: "domicilios", type: "integer", filterProps: { domain: [0, 805] } },
      { name: "area_km2", type: "real", filterProps: { domain: [0.003, 66.7] } },
      { name: "densidade", type: "real", filterProps: { domain: [0, 77838.38] } },
      { name: "nao_publicado", type: "integer", filterProps: { domain: [0, 10] } },
    ].map((f, fieldIdx) => ({ ...f, fieldIdx, id: f.name })),
    metadata: tagged ? { maonoLab: {
      nativeDatasetId: IBGE_ID, mount: "private-mount", count: 1363,
      analysis: { dataset: "setores", revision: "ibge2022-59b893faf81e3951", mode: "territory" },
    } } : {},
  };
  const layer = type === "vectorTile"
    ? new VectorTileLayer({ id, dataId, label: data.label })
    : { id, type, config: { dataId, visConfig: {} } };
  if (type === "vectorTile") {
    layer.updateLayerConfig({ color: [34, 173, 164], colorField: null });
    layer.updateLayerVisConfig({
      opacity: 0.6, stroked: true, strokeColor: [11, 79, 91], strokeOpacity: 0.95, strokeWidth: 1,
    });
  }
  const other = { id: "limites", fields: [{ name: "geometry", type: "geojson" }] };
  const datasets = { [dataId]: data, [other.id]: other };
  const visState = { layers: [layer], layerOrder: [id], datasets, filters: [] };
  const getState = () => ({ demo: { keplerGl: { map: { visState: { ...visState }, mapState: {} } } } });
  const dispatched = [];
  const commands = createKeplerEngineCommands({
    getState, capabilities, context: null, dispatch(action) { dispatched.push(action); },
    setSelectedLayerId() {}, isTransientDataset() { return false; },
    markTransientDataset() {}, markPersistentDataset() {},
  });
  function change(name, value) {
    assert.deepEqual(commands[name](id, value), { ok: true, changed: true }, name);
    assert.equal(dispatched.length, 1, name);
    const { payload } = dispatched.pop();
    assert.equal(payload.meta._id_, "map");
    return payload;
  }
  function reject(name, value, code) {
    const result = commands[name](id, value);
    assert.equal(result.ok, false, name);
    assert.equal(result.code, code, name);
    assert.equal(dispatched.length, 0, name);
  }
  return { layer, data, datasets, change, reject, commands, dispatched,
    snapshot: () => selectEngineSnapshot(getState(), id).layers[0] };
}

test("a camada vinculada ao catálogo habilita aparência e mantém a geometria protegida", () => {
  const { layer, snapshot, datasets } = scenario();
  const state = snapshot();
  assert.deepEqual(state.style.compatibility, {
    supported: true, fixedColor: true, colorField: true, colorScale: true, palette: true,
    opacity: true, fill: true, stroke: true, strokeField: false, radius: false,
    radiusField: false, radiusRange: false, clusterRadius: false, heatmapRadius: false,
  });
  assert.equal(state.structure.supported, false);
  assert.deepEqual(normalizeKeplerLayers([layer], [id], id, datasets)[0].style, state.style);
  assert.equal(state.style.opacity, 0.6);
  assert.equal(state.style.colorField, null);
  assert.equal(state.style.strokeWidth, 1);
  assert.equal(state.style.strokeOpacity, 0.95);
  assert.equal(JSON.stringify(state).includes("private-mount"), false);
});

test("um tile genérico ou uma associação incompleta não adquire o editor de setores", () => {
  assert.equal(layerStyleCompatibilityForType("vectorTile").supported, false);
  for (const options of [{ tagged: false }, { dataId: "outra-fonte" }]) {
    const { snapshot, reject } = scenario(options);
    assert.equal(snapshot().style.compatibility.supported, false);
    reject("setLayerOpacity", 0.5, "UNSUPPORTED");
    reject("setColorField", "populacao", "UNSUPPORTED");
    reject("setFixedColor", [0, 0, 0], "UNSUPPORTED");
    reject("setStrokeWidth", 2, "UNSUPPORTED");
    reject("setColorPalette", palette, "UNSUPPORTED");
  }
});

test("cor fixa, opacidade e contorno usam chaves próprias da camada vetorial", () => {
  const { layer, change, snapshot, reject, commands, dispatched } = scenario();
  const rgb = [38, 120, 191];
  assert.deepEqual(change("setFixedColor", rgb).newConfig, { color: rgb });
  for (const [method, value, key] of [
    ["setLayerOpacity", 0, "opacity"], ["setStrokeWidth", 2.5, "strokeWidth"],
    ["setStrokeOpacity", 0.4, "strokeOpacity"], ["setStrokeColor", [60, 10, 35], "strokeColor"],
    ["setStrokeEnabled", false, "stroked"],
  ]) {
    const patch = change(method, value).newVisConfig;
    assert.deepEqual(patch, { [key]: value });
    layer.updateLayerVisConfig(patch);
    assert.deepEqual(commands[method](id, value), { ok: true, changed: false });
    assert.equal(dispatched.length, 0);
  }
  const { style } = snapshot();
  assert.equal(style.opacity, 0);
  assert.equal(style.strokeWidth, 2.5);
  assert.equal(style.strokeOpacity, 0.4);
  assert.equal(style.strokeEnabled, false);
  reject("setFixedColor", [12, 24, 256], "COMMAND_INVALID");
  reject("setLayerOpacity", -0.1, "COMMAND_INVALID");
  reject("setStrokeOpacity", 1.1, "COMMAND_INVALID");
  reject("setStrokeWidth", 0, "COMMAND_INVALID");
  reject("setStrokeWidth", 11, "COMMAND_INVALID");
  for (const width of [0.1, 10]) {
    assert.deepEqual(change("setStrokeWidth", width).newVisConfig, { strokeWidth: width });
  }
});

test("população, quantize e paleta passam do comando à configuração salva sem materializar setores", () => {
  const { layer, change, snapshot, reject, commands, dispatched } = scenario();
  const result = change("setColorField", "populacao");
  assert.equal(result.channel, "color");
  assert.equal(result.newConfig.colorField.name, "populacao");
  assert.equal(result.newConfig.colorScale, "quantize");
  layer.updateLayerConfig(result.newConfig);
  const { newVisConfig } = change("setColorPalette", palette);
  assert.deepEqual(newVisConfig.colorRange.colors, palette.colors);
  assert.equal(newVisConfig.colorRange.type, "sequential");
  layer.updateLayerVisConfig(newVisConfig);
  const { style } = snapshot();
  assert.equal(style.colorField, "populacao");
  assert.equal(style.colorScale, "quantize");
  assert.deepEqual(style.colorPalette, palette.colors);
  const saved = ibgeLayerRevision(layer);
  assert.deepEqual(saved.visualChannels.colorField, { name: "populacao", type: "integer" });
  assert.equal(saved.visualChannels.colorScale, "quantize");
  assert.deepEqual(saved.config.visConfig.colorRange.colors, palette.colors);
  assert.equal(saved.config.visConfig.dynamicColor, false);
  assert.doesNotMatch(JSON.stringify(saved), /private-mount|filterProps|state_id/);
  assert.deepEqual(commands.setColorScale(id, "quantize"), { ok: true, changed: false });
  assert.equal(dispatched.length, 0);
  for (const scale of ["linear", "quantile", "ordinal", "sqrt", "log"]) {
    reject("setColorScale", scale, "COMMAND_INVALID");
  }
  reject("setColorPalette", ["#000000", "bad"], "COMMAND_INVALID");
  layer.updateLayerConfig(change("setColorField", null).newConfig);
  assert.equal(snapshot().style.colorField, null);
});

test("a escolha por campo respeita o conjunto e o tipo dos indicadores publicados", () => {
  const { change, reject, data } = scenario();
  for (const name of ["populacao", "domicilios", "area_km2", "densidade"]) {
    const { newConfig } = change("setColorField", name);
    assert.equal(newConfig.colorField.name, name);
    assert.equal(newConfig.colorScale, "quantize");
  }
  for (const name of ["cd_setor", "situacao", "nao_publicado"]) reject("setColorField", name, "COMMAND_INVALID");
  reject("setColorField", "ausente", "FIELD_NOT_FOUND");
  data.fields.find(field => field.name === "populacao").type = "string";
  reject("setColorField", "populacao", "COMMAND_INVALID");
});

test("os controles visuais não habilitam mudanças estruturais ou canais incompatíveis", () => {
  const { reject } = scenario();
  reject("setLayerType", "geojson", "UNSUPPORTED");
  reject("associateLayerDataset", "limites", "CONFLICT");
  reject("setLayerColumns", { geojson: "geometry" }, "UNSUPPORTED");
  reject("duplicateLayer", undefined, "COMMAND_INVALID");
  reject("setFillEnabled", false, "UNSUPPORTED");
  reject("setPointRadius", 18, "UNSUPPORTED");
  reject("setStrokeColorField", "populacao", "UNSUPPORTED");
  reject("setStrokeColorScale", "quantize", "UNSUPPORTED");
  reject("setStrokeColorPalette", palette, "UNSUPPORTED");
});

test("editar camadas sem permissão de estilo não permite alterar a aparência", () => {
  const { reject } = scenario({ capabilities: { editLayers: true, inspectLayer: true } });
  for (const [name, value] of [
    ["setLayerOpacity", 0.3], ["setFixedColor", [255, 255, 255]], ["setColorField", "populacao"],
    ["setColorScale", "quantize"], ["setColorPalette", palette], ["setStrokeOpacity", 0.2],
    ["setStrokeEnabled", false], ["setStrokeWidth", 3], ["setStrokeColor", [0, 0, 0]],
  ]) reject(name, value, "CAPABILITY_DENIED");
});

test("GeoJSON e pontos conservam escala, largura e preenchimento usuais", () => {
  for (const type of ["geojson", "point"]) {
    const { change, snapshot } = scenario({ type, dataId: "local", tagged: false });
    assert.equal(snapshot().style.compatibility.supported, true);
    assert.equal(change("setColorField", "populacao").newConfig.colorScale, "quantile");
    assert.equal(change("setColorField", "situacao").newConfig.colorScale, "ordinal");
    assert.deepEqual(change("setStrokeWidth", 15).newVisConfig, { thickness: 15 });
    assert.deepEqual(change("setFillEnabled", false).newVisConfig, { filled: false });
  }
});
