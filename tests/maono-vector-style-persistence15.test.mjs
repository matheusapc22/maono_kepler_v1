import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { compileFunction } from "node:vm";
import ts from "typescript";
import * as ids from "../src/pages/Kepler/components/maono-map-shell/ibge-id.ts";
import * as presentation from "../src/pages/Kepler/components/maono-map-shell/project-presentation.ts";
import * as view from "../src/pages/Kepler/components/maono-map-shell/project-restore-view.ts";
import { IBGE_REVISION } from "../src/pages/Kepler/components/maono-map-shell/maono-catalog.ts";
import { composeProject, blocksProjectSave } from "../src/pages/Kepler/components/maono-map-shell/project-composition.ts";
import { decodeReference } from "../src/pages/Kepler/components/maono-map-shell/project-reference.ts";
import { confirmedProject, pendingProject } from "../src/pages/Kepler/components/maono-map-shell/project-selection.ts";
import { compileSelection, municipalities, units, situations } from "../src/pages/Kepler/components/maono-map-shell/territory-filters.ts";
import { activeRules, sectorRule } from "../src/pages/Kepler/components/maono-map-shell/sector-filters.ts";
import { SECTOR_BREAKS } from "../src/pages/Kepler/components/maono-map-shell/sector-breaks.ts";
import { classesForLayer, QUINTILE_CATEGORY, sectorFillProps } from "../src/pages/Kepler/components/maono-map-shell/sector-classes.ts";
import { orderedPalette, paletteById } from "../src/pages/Kepler/components/maono-layer-panel/palettes.ts";
import { createKeplerEngineCommands } from "../src/pages/Kepler/engine-adapter/commands.ts";
import { normalizeKeplerLayers } from "../src/pages/Kepler/engine-adapter/selectors.ts";

const require = createRequire(import.meta.url);
const actions = require("@kepler.gl/actions");
const { KeplerGlSchema } = require("@kepler.gl/schemas");
const { KeplerTable } = require("@kepler.gl/table");
const { visStateReducer } = require("@kepler.gl/reducers");
const previous = globalThis.window;
before(() => { globalThis.window = new EventTarget(); });
after(() => {
  if (previous === undefined) delete globalThis.window;
  else globalThis.window = previous;
});

const { IBGE_ID: id } = ids;
const metadata = {
  dataset: "setores", revision: IBGE_REVISION, minzoom: 0, maxzoom: 18,
  bounds: [-37.4, -11.2, -37, -10.8],
  fields: Object.entries(SECTOR_BREAKS).map(([name, {min, max}]) => ({name, min, max, unit: units[name], type:"number"})),
  regions: Object.entries(municipalities).map(([code, name]) => ({code, name})),
  categories: {situacao: situations},
};
const read = name => readFileSync(new URL(name, import.meta.url), "utf8");
const json = data => JSON.parse(JSON.stringify(data));
function legacy() {
  // Keep the v1 fixed-color style and remove only the point fixture.
  const doc = JSON.parse(read("./fixtures/maps/maono-ibge-52.json"));
  doc.datasets = [];
  doc.config.config.visState.layers = [];
  doc.config.config.visState.interactionConfig.tooltip.fieldsToShow = {};
  doc.maono.labTilesPresentation.index = 0;
  return doc;
}

const { outputText } = ts.transpileModule(read("../src/pages/Kepler/components/maono-map-shell/attach-territory.ts"),
  {compilerOptions:{target:ts.ScriptTarget.ES2022, module:ts.ModuleKind.CommonJS}});
const attachment = compileFunction(outputText, ["exports", "require"]);
const catalog = await import("../src/pages/Kepler/components/maono-map-shell/maono-catalog.ts");
const national = await import("../src/pages/Kepler/components/maono-map-shell/national.ts");

// Recreate a store and authorized table on each open. Simulate only the
// asynchronous hand-off of the table, count and MVT completion callback.
async function open(doc, count) {
  const decoded = decodeReference(doc.maono, metadata);
  assert.equal(decoded.status, "ready");
  const camera = structuredClone(doc.config.config.mapState);
  const map = {mapState: camera, uiState: {}, visState: visStateReducer(undefined, {type:"init"})};
  const listeners = new Set();
  const errors = [];
  const store = {
    getState: () => ({demo:{keplerGl:{map}}}),
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    dispatch(action) {
      assert.equal(action.payload.meta._id_, "map");
      map.visState = visStateReducer(map.visState, action.payload);
      for (const listener of [...listeners]) listener();
    },
  };
  const { area } = decoded;
  const value = (rules, n) => ({
    metadata, summary: {count: n}, analysis: compileSelection(metadata, activeRules(rules), area).analysis,
  });
  let table, draw, selection;
  const imports = {
    "@deck.gl/core": {},
    "@kepler.gl/actions": {...actions, updateVisData(data, options) {
      assert.equal(options.autoCreateLayers, false);
      table = data;
      return {type:"fixture/arriving"};
    }},
    "@kepler.gl/constants": require("@kepler.gl/constants"),
    "@kepler.gl/schemas": {KeplerGlSchema},
    "./ibge-id": ids, "./project-presentation": presentation, "./project-restore-view": view,
    "./maono-catalog": catalog, "./national": national,
    "./MaonoVectorTileLayer": {connectSource(_mount, _territory, _query, ready) { draw = ready; }},
    "./territory-selection": {SelectionError:Error},
  };
  const api = {};
  attachment(api, key => imports[key]);
  const owner = new AbortController();
  const confirm = (rules, current) => {
    selection = confirmedProject({metadata, rules, area}, binding.mount, current.analysis, doc);
  };
  const territory = value(decoded.rules, count);
  const fail = error => errors.push(error);
  const binding = api.attachTerritory(store, territory, owner.signal, () => confirm(decoded.rules, territory), fail,
    () => assert.fail("remoção inesperada"), owner.signal, () => {}, doc);
  const dataset = new KeplerTable({...table, color:[7,8,9]});
  await dataset.importData(table);
  map.visState = {...map.visState, datasets:{[id]:dataset}};
  for (const listener of [...listeners]) listener();
  await Promise.resolve();
  if (errors.length) throw errors[0];
  draw();
  assert.equal(selection.status, "ready");
  const commands = createKeplerEngineCommands({
    ...store, capabilities:{editLayerStyle:true, editLayers:true, toggleLayerVisibility:true}, context:null,
    setSelectedLayerId(){}, isTransientDataset(){return false;}, markTransientDataset(){}, markPersistentDataset(){},
  });
  const layer = () => map.visState.layers[0];
  function save() {
    assert.equal(blocksProjectSave(map, selection, doc.maono, true), false);
    const copy = json(composeProject(map, selection, doc.maono, state => KeplerGlSchema.save(state)));
    assert.equal(copy.datasets.length, 0);
    assert.equal(copy.config.config.visState.layers.length, 0);
    assert.deepEqual(copy.maono.labTilesPresentation, api.snapshotTerritory(store).maono.labTilesPresentation);
    assert.doesNotMatch(JSON.stringify(copy), /maonoLab|filterProps|generation|mount|tilesetDataUrl|state_id/);
    assert.deepEqual(map.mapState, doc.config.config.mapState);
    return copy;
  }
  return {
    save, layer, mount:binding.mount, rules:decoded.rules,
    style:() => normalizeKeplerLayers([layer()], map.visState.layerOrder, layer().id, map.visState.datasets)[0].style,
    edit(method, arg) {
      const result = commands[method](layer().id, arg);
      assert.deepEqual(result, {ok:true,changed:true}, method);
    },
    replace(rules, n) {
      selection = pendingProject(selection);
      binding.suspend();
      assert.equal(blocksProjectSave(map, selection, doc.maono, true), true);
      assert.equal(ids.ibgeRef(map.visState.datasets[id]).count, null);
      const next = value(rules, n);
      binding.replace(next, new AbortController().signal, () => confirm(rules, next), fail, () => {});
      draw();
      assert.equal(ids.ibgeRef(map.visState.datasets[id]).count, n);
      assert.equal(selection.status, "ready");
    },
  };
}

test("Extra 1.5 • projeto v1 de cor única é reaberto e salvo sem migrar o estilo", async () => {
  const source = legacy();
  const original = structuredClone(source);
  const first = await open(source, 239);
  assert.deepEqual(first.layer().config.color, [34,173,164]);
  assert.equal(classesForLayer(first.layer().config), null);
  assert.deepEqual(first.save().maono.labTilesPresentation, original.maono.labTilesPresentation);
  first.edit("setFixedColor", [24, 92, 185]);
  first.edit("setLayerOpacity", 0.37);
  first.edit("setStrokeWidth", 0.65);
  first.edit("setStrokeOpacity", 0.42);
  first.edit("setStrokeColor", [201, 20, 43]);
  first.edit("setStrokeEnabled", false);
  const saved = first.save();
  const next = await open(saved, 239);
  assert.notEqual(first.mount, next.mount);
  assert.deepEqual(next.layer().config.color, [24,92,185]);
  assert.equal(next.layer().config.visConfig.stroked, false);
  assert.deepEqual(next.save().maono, saved.maono);
  assert.deepEqual(next.style(), first.style());
  assert.deepEqual(source, original);
});

function filters(active, municipality) {
  return [
    sectorRule(metadata, "populacao", [500,600], active),
    sectorRule(metadata, "situacao", ["Rural"], false),
    sectorRule(metadata, "cd_mun", [municipality ?? "2800308"], Boolean(municipality)),
  ];
}

for (const [method, palette, reverse] of [["quintile","ocean",true], ["equal","fire",false]]) {
  const label = method === "quintile" ? "quintis" : "intervalos iguais";
  test("Extra 1.5 • " + label + " preservam cores e filtros após trocar município, salvar e reabrir", async () => {
    let current = await open(legacy(), 239);
    current.edit("setColorField", "populacao");
    current.edit("setColorPalette", {...orderedPalette(paletteById(palette), reverse), sectorMethod:method});
    current.edit("setLayerOpacity", 0.86);
    current.edit("setStrokeWidth", 0.4);
    const style = current.style();
    const initial = current.save().maono.labTilesPresentation;
    const colorRange = initial.layer.config.visConfig.colorRange;
    assert.equal(colorRange.category === QUINTILE_CATEGORY, method === "quintile");
    assert.equal(colorRange.reversed === true, reverse);
    assert.equal(style.sectorMethod ?? "equal", method);
    assert.equal(classesForLayer(current.layer().config).method, method);
    const probes = [0,291,292,500,578,579,600,709,1624,null];
    function colors(session) {
      const {getFillColor} = sectorFillProps(session.layer().config);
      return probes.map(populacao => getFillColor({properties:{populacao}}));
    }
    const reference = colors(current);
    for (const [rules, count] of [
      [filters(true), 239], [filters(true, "2800308"), 210], [filters(true, "2806701"), 29],
      [filters(false, "2806701"), 219], [filters(false, "2800308"), 1144], [filters(false), 1363],
    ]) {
      current.replace(rules, count);
      assert.deepEqual(colors(current), reference);
      const saved = current.save();
      assert.deepEqual(saved.maono.labTilesPresentation, initial);
      const analysis = saved.maono.labTiles.datasets[0].analysis;
      assert.equal(analysis.region, rules[2].enabled ? rules[2].value[0] : undefined);
      assert.deepEqual(analysis.filters, rules[0].enabled ? {populacao:{min:500,max:600}} : undefined);
      const next = await open(saved, count);
      assert.notEqual(next.mount, current.mount);
      assert.deepEqual(next.rules, rules);
      assert.deepEqual(next.style(), style);
      assert.deepEqual(colors(next), reference);
      assert.deepEqual(next.save().maono, saved.maono);
      current = next;
    }
  });
}

test("Extra 1.5 • a volta à cor fixa preserva a última paleta para uma escolha posterior", async () => {
  const first = await open(legacy(), 239);
  first.edit("setFixedColor", [11, 100, 50]);
  first.edit("setColorField", "area_km2");
  first.edit("setColorPalette", {...orderedPalette(paletteById("balance"), true), sectorMethod:"quintile"});
  const themed = first.save().maono.labTilesPresentation;
  first.edit("setColorField", null);
  const fixed = first.save();
  const second = await open(fixed, 239);
  assert.equal(second.style().colorField, null);
  assert.equal(classesForLayer(second.layer().config), null);
  assert.deepEqual(second.layer().config.color, [11,100,50]);
  assert.deepEqual(second.save().maono, fixed.maono);
  second.edit("setColorField", "area_km2");
  assert.deepEqual(second.save().maono.labTilesPresentation, themed);
  second.edit("setColorField", "densidade");
  const other = await open(second.save(), 239);
  assert.deepEqual(other.style(), second.style());
  assert.equal(classesForLayer(other.layer().config).method, "quintile");
  assert.deepEqual(other.style().sectorDomain, [SECTOR_BREAKS.densidade.min, SECTOR_BREAKS.densidade.max]);
});

test("Extra 1.5 • setores ocultos preservam indicador, cores, limite zero e exibição ao reativar", async () => {
  const first = await open(legacy(), 239);
  first.edit("setColorField", "domicilios");
  first.edit("setColorPalette", {...orderedPalette(paletteById("gold"), true), sectorMethod:"quintile"});
  first.edit("setLayerOpacity", 0);
  first.edit("setStrokeOpacity", 0);
  const original = first.save();
  first.edit("setLayerVisibility", false);
  const hidden = first.save();
  const next = await open(hidden, 239);
  assert.equal(next.layer().config.isVisible, false);
  assert.deepEqual(next.save().maono, hidden.maono);
  assert.equal(next.style().opacity, 0);
  assert.equal(next.style().strokeOpacity, 0);
  next.edit("setLayerVisibility", true);
  assert.deepEqual(next.save().maono, original.maono);
});
