import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, before, test } from "node:test";
import { IBGE_ID } from "../src/pages/Kepler/components/maono-map-shell/ibge-id.ts";
import { forkLayer } from "../src/pages/Kepler/components/maono-map-shell/png-scene.ts";
import { ibgeLayerRevision, saveProjectPresentation, restoreProjectPresentation } from "../src/pages/Kepler/components/maono-map-shell/project-presentation.ts";
import { prepareTerritoryView } from "../src/pages/Kepler/components/maono-map-shell/project-restore-view.ts";
import { normalizeKeplerLayers } from "../src/pages/Kepler/engine-adapter/selectors.ts";
import { sectorField } from "../src/pages/Kepler/components/maono-map-shell/sector-filters.ts";
import { palettesForScale, orderedPalette, invertSectorPalette, sectorPalette } from "../src/pages/Kepler/components/maono-layer-panel/palettes.ts";
import { createKeplerEngineCommands } from "../src/pages/Kepler/engine-adapter/commands.ts";

const require = createRequire(import.meta.url);
const { VectorTileLayer } = require("@kepler.gl/layers");
const { DatasetType, RemoteTileFormat } = require("@kepler.gl/constants");
const priorWindow = globalThis.window;
before(() => { globalThis.window = new EventTarget(); });
after(() => {
  if (priorWindow === undefined) delete globalThis.window;
  else globalThis.window = priorWindow;
});

// Domains from the published metadata. The medians cover actual intermediate
// values in the 1,363-sector release, including the strongly skewed areas.
const indicators = [
  ["populacao", "População", "integer", 0, 524, 1624],
  ["domicilios", "Domicílios", "integer", 0, 234, 805],
  ["area_km2", "Área (km²)", "real", 0.003243955057503, 0.052333264351433, 66.6931716098723],
  ["densidade", "Densidade (pessoas/km²)", "real", 0, 10483.833625559178, 77838.3807122173],
];
const palettes = palettesForScale("quantize");
const fixed = [47, 166, 173];
const layerId = "censo";
const rgb = hex => Array.from(Buffer.from(hex.slice(1), "hex"));
const feature = properties => ({ type: "Feature", properties });

function setup() {
  const dataset = {
    id: IBGE_ID, type: DatasetType.VECTOR_TILE,
    fields: indicators.map(([name, , type, min, , max], i) => ({
      name, type, id: name, fieldIdx: i + 4, filterProps: { domain: [min, max] },
    })),
    metadata: {
      remoteTileFormat: RemoteTileFormat.MVT, tilesetDataUrl: "", minZoom: 0, maxZoom: 18,
      maonoLab: { nativeDatasetId: IBGE_ID, mount: "local-test", count: 1363,
        analysis: { dataset: "setores", revision: "ibge2022-59b893faf81e3951", mode: "territory" } },
    },
  };
  const layer = new VectorTileLayer({ id: layerId, label: "Setores", dataId: IBGE_ID });
  layer.updateLayerConfig({ color: [...fixed], colorField: null });
  const datasets = { [IBGE_ID]: dataset };
  const visState = { datasets, layers: [layer], layerOrder: [layerId], filters: [] };
  const commands = createKeplerEngineCommands({
    getState: () => ({ demo: { keplerGl: { map: { visState, mapState: {} } } } }),
    capabilities: { editLayerStyle: true, editLayers: true }, context: null,
    dispatch({ payload }) {
      if (payload.newVisConfig) layer.updateLayerVisConfig(payload.newVisConfig);
      else layer.updateLayerConfig(payload.newConfig);
    },
    setSelectedLayerId() {}, isTransientDataset() { return false; },
    markTransientDataset() {}, markPersistentDataset() {},
  });
  function apply(method, value) {
    assert.deepEqual(commands[method](layerId, value), { ok: true, changed: true }, method);
    layer.updateLayerDomain(datasets);
  }
  // Native Kepler formatting and Deck MVT layer props, without a tile fetch,
  // browser, WebGL context or GPU filtering. No color accessor is substituted.
  function deck(source = layer) {
    const data = source.formatLayerData(datasets, undefined, {});
    const [mvt] = source.renderLayer({
      data: { ...data, tileSource: {}, tilesetDataUrl: "maono://test/{z}/{x}/{y}.mvt" },
      mapState: { zoom: 11 }, visible: true, layerCallbacks: {}, animationConfig: {},
      gpuFilter: { filterValueAccessor: () => () => () => [], filterRange: [], filterValueUpdateTriggers: {} },
    });
    return mvt.props;
  }
  return { layer, apply, deck, commands, datasets, visState,
    style: () => normalizeKeplerLayers([layer],[layerId],layerId,datasets)[0].style };
}

test("IBGE • o motor recebe cinco paletas numéricas e os quatro rótulos publicados", () => {
  assert.deepEqual(palettes.map(p => p.id).sort(), ["balance", "fire", "gold", "ocean", "royal"]);
  for (const [name, label] of indicators) assert.equal(sectorField(name)?.label, label);
});

test("reconhece ordens antigas pelos RGB e duas inversões mantêm o catálogo e a cor do projeto intactos", () => {
  for (const p of palettes) {
    const original = structuredClone(p);
    const selector = orderedPalette(p,false);
    const inverted = invertSectorPalette(selector);
    assert.deepEqual(invertSectorPalette(inverted),selector);
    assert.deepEqual(sectorPalette(inverted.colors.map(c=>c.toLowerCase())),inverted);
    assert.deepEqual(sectorPalette(selector.colors,true),selector);
    assert.deepEqual(p,original);
  }
  const custom=sectorPalette(["#009966","#fba122"]);
  assert.equal(custom.id,"custom");
  assert.deepEqual(invertSectorPalette(invertSectorPalette(custom)),custom);
});

test("a inversão persiste entre indicadores e paletas sem tocar nos limites, filtros ou na cor fixa", () => {
  const {apply,commands,style,visState,datasets}=setup();
  visState.filters.push({name:"populacao",value:[500,600]});
  const before=structuredClone(datasets);
  apply("setColorField","populacao");
  const reverse=invertSectorPalette(orderedPalette(palettes[1],false));
  apply("setColorPalette",reverse);
  assert.deepEqual(commands.setColorPalette(layerId,reverse),{ok:true,changed:false});
  assert.equal(commands.setColorPalette(layerId,{...reverse,reversed:"false"}).code,"COMMAND_INVALID");
  for(const [name,,,lo,,hi] of indicators.slice(1)){
    apply("setColorField",name);
    assert.equal(style().colorPaletteReversed,true);
    assert.deepEqual(style().sectorDomain,[lo,hi]);
    assert.deepEqual(style().colorPalette,reverse.colors);
  }
  const ocean=orderedPalette(palettes[2],style().colorPaletteReversed);
  apply("setColorPalette",ocean);
  assert.deepEqual(style().colorPalette,[...palettes[2].colors].reverse());
  apply("setColorField",null);
  assert.deepEqual(style().color,fixed);
  apply("setColorField","populacao");
  assert.deepEqual(style().sectorDomain,[0,1624]);
  assert.equal(style().colorPaletteReversed,true);
  apply("setColorPalette",invertSectorPalette(ocean));
  assert.deepEqual(style().colorPalette,palettes[2].colors);
  assert.equal(Boolean(style().colorPaletteReversed),false);
  assert.deepEqual(visState.filters,[{name:"populacao",value:[500,600]}]);
  assert.deepEqual(datasets,before);
});

test("o esquema real guarda a paleta invertida e a leitura neutraliza o domínio dinâmico sem alterar o arquivo", () => {
  const {apply,visState}=setup();
  const {KeplerGlSchema}=require("@kepler.gl/schemas");
  apply("setColorField","densidade");
  const choice=orderedPalette(palettes[4],true);
  apply("setColorPalette",choice);
  const map={mapState:{longitude:-37,latitude:-11,zoom:11},uiState:{},visState:{
    ...visState,splitMaps:[], interactionConfig:{tooltip:{enabled:false,config:{fieldsToShow:{}}},brush:{},geocoder:{},coordinate:{}}
  }};
  const {local,presentation}=saveProjectPresentation(map,current=>KeplerGlSchema.save(current));
  const saved=JSON.parse(JSON.stringify({...local,maono:{labTilesPresentation:presentation}}));
  const channels=saved.maono.labTilesPresentation.layer.visualChannels;
  assert.equal(channels.colorField.name,"densidade");
  const full=restoreProjectPresentation(saved,saved.maono.labTilesPresentation);
  const [restored]=KeplerGlSchema.parseSavedConfig(full.config).visState.layers;
  assert.equal(restored.config.visConfig.colorRange.reversed,true);
  assert.deepEqual(restored.config.visConfig.colorRange.colors,choice.colors);
  saved.maono.labTilesPresentation.layer.config.visConfig.dynamicColor=true;
  const plan=prepareTerritoryView(saved,{datasets:{},layers:[],layerOrder:[],splitMaps:[]});
  assert.equal(plan.layer.config.visConfig.dynamicColor,false);
  assert.equal(saved.maono.labTilesPresentation.layer.config.visConfig.dynamicColor,true);
  assert.equal(JSON.stringify(saved).includes("local-test"),false);
});

for (const [name, label, type, min, median, max] of indicators) {
  for (const palette of palettes) {
    test("IBGE • Deck • " + label + " • " + palette.label + " nos dois sentidos", () => {
      const { layer, apply, deck } = setup();
      const original = [...palette.colors];
      apply("setColorField", name);
      const forward = orderedPalette(palette,false);
      for (const choice of [forward, invertSectorPalette(forward)]) {
        const colors = choice.reversed ? [...original].reverse() : original;
        apply("setColorPalette", choice);
        const props = deck();
        const trigger = props.updateTriggers.getFillColor;
        assert.equal(trigger.colorField.name, name);
        assert.equal(trigger.colorScale, "quantize");
        assert.deepEqual(trigger.colorDomain, [min, max]);
        assert.equal(trigger.colorRange.name, "maono:" + palette.id);
        assert.equal(Boolean(trigger.colorRange.reversed), choice.reversed);
        assert.deepEqual(trigger.colorRange.colors, colors);
        const fill = props.getFillColor;
        const sample = value => feature({ [name]: value });
        const index = Math.floor((median - min) * colors.length / (max - min));
        assert.deepEqual(fill(sample(min)), rgb(colors[0]));
        assert.deepEqual(fill(sample(median)), rgb(colors[index]));
        assert.deepEqual(fill(sample(max)), rgb(colors.at(-1)));
        assert.deepEqual(fill(sample(null)), [0, 0, 0, 0]);
        assert.deepEqual(fill(feature({})), [0, 0, 0, 0]);
        for (let i = 0; i < colors.length; i++) {
          const center = min + (max - min) * (i + 0.5) / colors.length;
          assert.deepEqual(fill(sample(type === "integer" ? Math.round(center) : center)), rgb(colors[i]));
        }
        const saved = ibgeLayerRevision(layer);
        assert.deepEqual(saved.config.visConfig.colorRange.colors, colors);
        const fromPng = deck(forkLayer(forkLayer(layer))).getFillColor;
        for (const value of [min, median, max]) assert.deepEqual(fromPng(sample(value)), fill(sample(value)));
      }
      apply("setColorField", null);
      assert.deepEqual(deck().getFillColor, fixed);
      apply("setColorField", name);
      assert.deepEqual(deck().getFillColor(feature({ [name]: min })), rgb(original.at(-1)));
      assert.deepEqual(palette.colors, original);
    });
  }
}
