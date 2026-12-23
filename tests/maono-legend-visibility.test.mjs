import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { compileFunction } from "node:vm";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { build } from "esbuild";
import { prepareLayersToRender } from "@kepler.gl/reducers";
import { IBGE_ID } from "../src/pages/Kepler/components/maono-map-shell/ibge-id.ts";

// Exercise the Maõno panel with Kepler's actual per-map mask. Capture what is
// handed to Kepler before its draggable portal needs a browser document.
const require = createRequire(import.meta.url);
const file = fileURLToPath(new URL("../src/pages/Kepler/factories/maono-map-legend-panel.tsx", import.meta.url));
const { outputFiles } = await build({
  entryPoints: [file], write: false, platform: "node", packages: "external",
  format: "cjs", bundle: true, jsx: "automatic", loader: { ".css": "empty" },
});
const module = { exports: {} };
const kepler = {
  LayerLegendContentFactory() {},
  MapLegendPanelFactory: () => ({layers, mapControls, onPosition}) => {
    onPosition?.(mapControls.mapLegend.settings?.position);
    return layers.map(layer => layer.config.label).join("|");
  },
};
const styled = require("styled-components");
compileFunction(outputFiles[0].text, ["module","require"])(module, name => {
  if (name === "@kepler.gl/components") return kepler;
  // Expose the same default tag helpers as the browser bundle to Node.
  if (name === "styled-components") return {...styled, ...styled.default};
  return require(name);
});
const Panel = module.exports.MaonoMapLegendPanelFactory(null, null, null);
const mapControls = Object.freeze({mapLegend:Object.freeze({show:true,active:true})});
const layer = (id, visible, type = "point") => ({
  id, type, config:{dataId:id, isVisible:visible, label:id},
  shouldRenderLayer: data => data.ready, isValidToSave: () => true,
});
const ibge = layer(IBGE_ID, true, "vectorTile");
const csv = layer("exemplo-histograma", true);
const hidden = l => ({...l, config:{...l.config, isVisible:false}});
const mask = (layers,panel) => prepareLayersToRender(layers,layers.map(()=>({ready:true})),panel);
function render(layers, layersToRender, isExport=false) {
  return renderToStaticMarkup(React.createElement(Panel, {
    layers, layersToRender, mapControls, isExport, mapState:{width:1280,height:720},
  }));
}

test("A legenda acompanha o olho da camada, inclusive quando todas estão ocultas",()=>{
  const off = hidden(ibge);
  for (const [layers,expected] of [
    [[ibge,csv],IBGE_ID+"|"+csv.id], [[off,csv],csv.id],
    [[off,hidden(csv)],""], [[ibge,hidden(csv)],IBGE_ID], [[ibge,csv],IBGE_ID+"|"+csv.id],
  ]) assert.equal(render(layers,mask(layers)),expected);
  assert.equal(mapControls.mapLegend.active,true);
});

test("A legenda respeita cada lado do mapa dividido e a exportação",()=>{
  const layers = [csv,ibge];
  const left = mask(layers,{[csv.id]:true,[ibge.id]:false});
  const right = mask(layers,{[ibge.id]:true});
  for (const exporting of [true,false]) {
    assert.equal(render(layers,left,exporting),csv.id);
    assert.equal(render(layers,right,exporting),ibge.id);
  }
});

test("Ocultar a camada temática só altera o conteúdo da legenda, sem deslocá-la", () => {
  const thematic = {...ibge, config: {...ibge.config, colorField: {name: "populacao"},
    colorScale: "quantize", visConfig: {colorRange: {colors: ["#eeeeee", "#112233"]}}}};
  function position(layers, {panel, stored, isExport = false, width = 1536} = {}) {
    let result = null;
    renderToStaticMarkup(React.createElement(Panel, {
      layers, layersToRender: mask(layers, panel), isExport, mapState: {width, height: 739},
      mapControls: {mapLegend: {...mapControls.mapLegend, settings: {position: stored}}},
      onPosition(value) { result = value; },
    }));
    return result;
  }
  const both = [thematic, csv];
  const off = [hidden(thematic), csv];
  const corner = {x: 20, y: 24, anchorX: "right", anchorY: "top"};
  const moved = {x: 93, y: 52, anchorX: "left", anchorY: "bottom"};
  for (const width of [820, 1280, 1536]) {
    assert.deepEqual(position(both, {width}), corner);
    assert.deepEqual(position(off, {width}), corner);
    assert.deepEqual(position(both, {width, panel: {[IBGE_ID]: false, [csv.id]: true}}), corner);
  }
  for (const layers of [both, off]) {
    assert.deepEqual(position(layers, {stored: moved}), moved);
    assert.equal(position(layers, {isExport: true}), undefined);
  }
  assert.notDeepEqual(position([csv]), corner);
});

test("Sem máscara, preserva a ordem e exclui camadas ocultas, internas ou incompletas",()=>{
  const internal = layer("interno",true);
  internal.config.hidden = true;
  const draft = {...layer("rascunho",true),isValidToSave:()=>false};
  const layers = Object.freeze([csv,internal,hidden(ibge),draft,layer("ultima",true)]);
  assert.equal(render(layers),csv.id+"|ultima");
  assert.equal(render([]),"");
  assert.equal(render([hidden(ibge)],{[ibge.id]:true}),"");
});
