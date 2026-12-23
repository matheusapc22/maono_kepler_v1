import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { compileFunction } from "node:vm";
import test from "node:test";
import React from "react";
import renderer from "react-test-renderer";
import * as clipping from "polyclip-ts";
import ts from "typescript";
import * as validation from "../src/pages/Kepler/components/maono-map-shell/sector-area.ts";
import * as camera from "../src/pages/Kepler/components/maono-map-shell/viewport-area.ts";

const components = new URL("../src/pages/Kepler/components/", import.meta.url);
const deps = {
  react: React, "polyclip-ts": clipping,
  "../maono-map-shell/sector-area": validation,
  "../maono-map-shell/viewport-area": camera,
};
function load(path) {
  const src = readFileSync(new URL(path, components), "utf8");
  const { outputText } = ts.transpileModule(src, { fileName: path, compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React,
  }});
  const output = {};
  const frame = {requestAnimationFrame:()=>1, cancelAnimationFrame(){}};
  compileFunction(outputText,["exports","require","React","window","document","HTMLElement"])(
    output, name => deps[name], React, frame, new EventTarget(), class {});
  return output;
}
const { SectorAreaActions } = load("maono-layer-panel/SectorAreaEditor.tsx");
const { extendSectorArea } = load("maono-layer-panel/sector-area-union.ts");
const Menu = load("map-overlay/analysis-tools/AnalysisToolMenu.tsx").default;
const viewport = {longitude:-45,latitude:-21,width:1060,height:680,bearing:0,pitch:0,zoom:10};
const all = {mode:"territory"};
const box = x => ({mode:"drawn", geometry:{type:"Polygon", coordinates:[
  [[x,0],[x+1,0],[x+1,1],[x,1],[x,0]],
]}});

function tools(t, area, canGeometryFilter=true) {
  const events = [];
  const sectorActions = React.createElement(SectorAreaActions,{
    area, viewport, onChange: value => events.push(value), onExtend: () => events.push("extend"),
  });
  const ui = renderer.create(React.createElement(Menu,{
    state:{menu:"root"}, canGeometryFilter, sectorActions,
    onStartGeometryFilterDraw:()=>events.push("draw"), onCancel:()=>{},
  }));
  t.after(()=>ui.unmount());
  const buttons = ui.root.findAllByProps({role:"menuitem"});
  const labels = buttons.map(b=>b.findByType("strong").children.join(""));
  return { events, labels, click:label=>buttons[labels.indexOf(label)].props.onClick() };
}

test("Menu do mapa inicia desenho ou acompanha a vista, sem oferecer limpeza antes do recorte", t => {
  const menu = tools(t, all);
  assert.deepEqual(menu.labels,["Desenhar área de filtragem","Área visível do IBGE"]);
  menu.click(menu.labels[0]);
  menu.click(menu.labels[1]);
  assert.deepEqual(menu.events, ["draw",camera.viewportArea(viewport)]);
});

test("Limpar recorte restaura apenas a área do IBGE em desenhos e vistas salvas", t => {
  for (const area of [box(0), camera.viewportArea(viewport)]) {
    const menu = tools(t, area);
    assert.equal(menu.labels.includes("Área visível do IBGE"), false);
    menu.click("Limpar recorte do IBGE");
    assert.deepEqual(menu.events,[all]);
    assert.equal(menu.labels.includes("Adicionar parte ao recorte"),area.mode==="drawn");
    if (area.mode==="drawn") {
      menu.click("Adicionar parte ao recorte");
      assert.equal(menu.events.at(-1),"extend");
    }
  }
});

test("Somente leitura não oferece ações de geometria", t => {
  for (const area of [all, box(0), camera.viewportArea(viewport)]) {
    assert.deepEqual(tools(t, area, false).labels, []);
  }
});

test("Adicionar parte une áreas sobrepostas e preserva ilhas separadas", () => {
  const base = box(0);
  const joined = extendSectorArea(base,box(.5));
  assert.equal(joined.geometry.type,"Polygon");
  assert.equal(Math.max(...joined.geometry.coordinates[0].map(p=>p[0])),1.5);
  const islands = extendSectorArea(joined,box(3));
  assert.equal(islands.geometry.type,"MultiPolygon");
  assert.equal(islands.geometry.coordinates.length,2);
  assert.equal(validation.isSectorArea(islands),true);
  assert.equal(extendSectorArea(all,box(1)),null);
  assert.equal(extendSectorArea(box(-1),box(179)),null);
  assert.deepEqual(base,box(0));
});
