import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { DatasetType, RemoteTileFormat } = require("@kepler.gl/constants");

test("a camada vetorial entrega a chave do setor ao Deck e descarta a fonte ao sair", async t => {
  const oldWindow = globalThis.window;
  const lifetime = new AbortController();
  t.after(() => {
    lifetime.abort();
    if (oldWindow === undefined) delete globalThis.window;
    else globalThis.window = oldWindow;
  });

  // Use the installed Kepler layer. The only tile source is local and no
  // request is made until Deck actually asks the layer for a tile.
  const path = new URL("../src/pages/Kepler/components/maono-map-shell/MaonoVectorTileLayer.ts", import.meta.url);
  const bundle = await build({ entryPoints: [fileURLToPath(path)], bundle: true, platform: "node",
    packages: "external", format: "cjs", write: false });
  const mod = { exports: {} };
  new Function("require", "module", "exports", bundle.outputFiles[0].text)(require, mod, mod.exports);
  const { MaonoVectorTileLayer, connectSource } = mod.exports;
  globalThis.window = new EventTarget();
  const id = "ibge-se-01";
  const mount = "sector-id-test";
  const dataset = {
    id, type: DatasetType.VECTOR_TILE, fields: [],
    metadata: { remoteTileFormat: RemoteTileFormat.MVT, minZoom: 0, maxZoom: 18,
      tilesetDataUrl: "", maonoLab: { nativeDatasetId: id, mount, count: 1, analysis: { dataset: "setores" } } },
  };
  const layer = new MaonoVectorTileLayer({ id: "sectors", label: "Setores", dataId: id });
  layer.setInitialLayerConfig(dataset);
  assert.equal(layer.config.uniqueIdField, "cd_setor");
  connectSource(mount, { summary: { count: 1 } }, lifetime.signal, () => {}, assert.fail, () => {});
  const data = layer.formatLayerData({ [id]: dataset }, undefined, {});
  const draw = () => layer.renderLayer({
    data, visible: true, mapState: { zoom: 11 }, animationConfig: {}, layerCallbacks: {},
    gpuFilter: { filterValueAccessor: () => () => () => [], filterRange: [], filterValueUpdateTriggers: {} },
  });
  const [mvt] = draw();
  assert.equal(mvt.props.uniqueIdProperty, "cd_setor");
  assert.match(mvt.props.data, /^maono:\/\//);
  lifetime.abort();
  assert.deepEqual(draw(), []);
});
