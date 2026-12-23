// node --test tests/histogram-import-editor.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { compileFunction } from "node:vm";
import { buildSync } from "esbuild";
import React from "react";
import { setImmediate as flush } from "node:timers/promises";
import renderer from "react-test-renderer";

const require = createRequire(import.meta.url);
const { processCsvData } = require("@kepler.gl/processors");
const { createStore } = require("redux");
const csv = new URL("./fixtures/maono-histograma-sintetico.csv", import.meta.url);
const { fields, rows } = processCsvData(readFileSync(csv, "utf8"));
const id = "arquivo-local-exemplo";
const table = { id, fields, allData: rows, allIndexes: rows.map((_, i) => i) };

// Componentes, seletor e cálculo reais, sem escrever a compilação no disco.
const bundle = buildSync({
  stdin: {
    resolveDir: fileURLToPath(new URL("../src/pages/Kepler/", import.meta.url)),
    contents: [
      'export { normalizeKeplerFilters } from "./engine-adapter/selectors.ts";',
      'export { default as Editor } from "./components/maono-layer-panel/filters/FilterValueEditor.tsx";',
    ].join("\n"),
  },
  bundle: true, write: false, platform: "node", format: "cjs", target: "es2022",
  jsx: "automatic", packages: "external", loader: { ".css": "empty" },
});
const compiled = { exports: {} };
// O renderer 16 instalado não implementa useSyncExternalStore do React 18.
// O contexto entrega o estado real do Redux aos seletores a cada despacho.
const State = React.createContext(null);
const useSelector = read => read(React.useContext(State));
compileFunction(bundle.outputFiles[0].text, ["module", "require"])(compiled,
  name => name === "react-redux" ? { useSelector } : require(name));
const { Editor, normalizeKeplerFilters } = compiled.exports;
const vila = "Vila Exemplo", lago = "Lago Modelo", serra = "Serra Fictícia";
const allIntegers = [10, 2700], allDecimals = [1.125, 537.5];

async function mount(t, { name = "Inteiro", city = vila, saved, other } = {}) {
  const column = fields.findIndex(f => f.name === name);
  const values = rows.map(row => row[column]);
  const domain = [Math.min(...values), Math.max(...values)];
  const filters = [
    { id: "localidade", dataId: [id], name: ["Município"], type: "multiSelect", enabled: true,
      domain: [vila, lago, serra], value: [city] },
    { id: "faixa", dataId: [id], name: [name], type: "range", fieldType: fields[column].type,
      enabled: true, domain, value: saved ?? domain, step: name === "Inteiro" ? 1 : 0.01 },
  ];
  if (other) filters.push({ id: "outra", dataId: [id], name: ["Decimal"], type: "range",
    fieldType: "real", enabled: true, domain: allDecimals, value: other });
  const changes = [];
  // O contêiner local substitui só o armazenamento das regras. O editor
  // recebe seu próprio retorno do Redux a cada gesto, como na aplicação.
  const datasets = { [id]: table };
  const root = rules => ({ demo: { keplerGl: { map: { visState: { datasets, filters: rules } } } } });
  const selectFilters = s => s.demo.keplerGl.map.visState.filters;
  const store = createStore((state = root(filters), action) => {
    if (action.type !== "editar") return state;
    return root(selectFilters(state).map((f, i) => i === action.index ? { ...f, value: action.value } : f));
  });
  function update(index, value) {
    store.dispatch({ type: "editar", index, value });
  }
  function Panel() {
    const current = useSelector(selectFilters);
    const filter = normalizeKeplerFilters(current)[1];
    return React.createElement(Editor, { filter, editable: true, onChange(value) {
      changes.push(value);
      update(1, value);
    } });
  }
  const tree = () => React.createElement(State.Provider, { value: store.getState() }, React.createElement(Panel));
  const ui = renderer.create(tree());
  const release = store.subscribe(() => ui.update(tree()));
  t.after(() => { release(); ui.unmount(); });
  await flush();

  const controls = tag => ui.root.findAllByType(tag).map(n => n.props);
  const inputs = () => controls("input");
  const sliders = () => controls("button").filter(p => p.role === "slider");
  const bars = () => controls("span").filter(p => p["data-count"] !== undefined);
  const reset = () => controls("button").find(p => p.className === "maono-filter-editor__reset");
  const applied = () => selectFilters(store.getState())[1].value;
  function verify(axis, selected = axis, counts = [3, 3, 3, 3, 3, 3]) {
    const [min,max] = inputs();
    assert.deepEqual([min.min,max.max], axis);
    assert.deepEqual([Number(min.value),Number(max.value)], selected);
    assert.deepEqual([min.max,max.min], [selected[1],selected[0]]);
    const bins = bars();
    assert.deepEqual([bins[0]["data-min"],bins.at(-1)["data-max"]], axis);
    assert.deepEqual(bins.map(b => b["data-count"]), counts);
    for (let i = 1; i < bins.length; i++) assert.equal(bins[i]["data-min"],bins[i-1]["data-max"]);
    if (axis[0] === axis[1]) assert.equal(sliders().length, 0);
    else {
      assert.deepEqual(sliders().map(p => p["aria-valuenow"]), selected);
      assert.deepEqual([sliders()[0]["aria-valuemin"],sliders()[1]["aria-valuemax"]], axis);
    }
  }
  return {
    verify, changes, applied, bars, inputs, sliders, reset,
    async select(...names) { update(0, names); await flush(); },
    async type(i, value) {
      inputs()[i].onChange({ target: { value: String(value) } });
      await flush();
      inputs()[i].onBlur();
      await flush();
    },
    async key(i, key) {
      sliders()[i].onKeyDown({ key, preventDefault() {}, stopPropagation() {} });
      await flush();
    },
    async clear() {
      assert.equal(reset().disabled, false);
      reset().onClick();
      await flush();
      assert.deepEqual(applied(),domain);
      assert.equal(reset().disabled, true);
    },
  };
}

test("O CSV muda os extremos com Município sem criar uma faixa ao trocar de grupo", async t => {
  const view = await mount(t);
  view.verify([10,27]);
  await view.select(lago);
  view.verify([100,270]);
  await view.select(serra);
  view.verify([1000,2700]);
  await view.select();
  view.verify(allIntegers, allIntegers, [36,0,4,5,4,5]);
  assert.deepEqual(view.applied(), allIntegers);
  assert.deepEqual(view.changes, []);
});

test("Editar e alargar a faixa mantém as 18 observações do grupo e permite desfazer a restrição", async t => {
  const view = await mount(t);
  await view.type(0,15);
  await view.type(1,20);
  view.verify([10,27], [15,20]);
  assert.deepEqual(view.changes, [[15,27],[15,20]]);
  await view.key(0,"Home");
  view.verify([10,27], [10,20]);
  await view.key(1,"End");
  view.verify([10,27]);
  assert.deepEqual(view.applied(), allIntegers);
  assert.equal(view.reset().disabled,true);
  await view.select(lago);
  view.verify([100,270]);
});

test("Editar o mínimo mantém um máximo salvo acima do município e limpar recupera a base inteira", async t => {
  const view = await mount(t,{saved:[15,2500]});
  view.verify([10,27],[15,27]);
  await view.type(0,17);
  view.verify([10,27],[17,27]);
  assert.deepEqual(view.changes,[[17,2500]]);
  await view.select(serra);
  view.verify([1000,2700],[1000,2500]);
  await view.clear();
  view.verify([1000,2700]);
  await view.select(vila);
  view.verify([10,27]);
  assert.deepEqual(view.changes,[[17,2500],allIntegers]);
});

test("Editar o máximo mantém o mínimo fora do recorte e não arredonda os decimais", async t => {
  const view = await mount(t,{name:"Decimal",city:lago,saved:[2.375,47.625]});
  view.verify([11.25,53.75],[11.25,47.625]);
  await view.type(1,40.5625);
  view.verify([11.25,53.75],[11.25,40.5625]);
  assert.deepEqual(view.applied(),[2.375,40.5625]);
  await view.select(vila);
  view.verify([1.125,5.375],[2.375,5.375]);
  await view.clear();
  assert.deepEqual(view.changes,[[2.375,40.5625],allDecimals]);
});

test("Uma faixa incompatível deixa as barras sem seleção e pode ser removida", async t => {
  const view = await mount(t,{saved:[15,20]});
  await view.select(lago);
  view.verify([100,270]);
  assert.ok(view.bars().every(b => b.className !== "is-selected"));
  assert.deepEqual(view.applied(),[15,20]);
  await view.clear();
  assert.ok(view.bars().every(b => b.className === "is-selected"));
});

test("A outra faixa pode produzir um valor único ou nenhum registro e ainda permite limpar", async t => {
  const view = await mount(t,{saved:[15,20],other:[2.375,2.375]});
  view.verify([15,15],[15,15],[1]);
  await view.select(lago);
  assert.equal(view.inputs().length,0);
  assert.equal(view.sliders().length,0);
  assert.equal(view.bars().length,0);
  await view.clear();
  await view.select(vila);
  view.verify([15,15],[15,15],[1]);
});
