// node --test tests/histogram-library-contract.test.mjs
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import { setImmediate as flush } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { compileFunction } from "node:vm";
import { buildSync } from "esbuild";
import React from "react";
import renderer from "react-test-renderer";

// O mesmo grafo do painel, inclusive o contexto e os hooks reais, compilado
// em memória. Somente as respostas da fonte de dados são fictícias.
const require = createRequire(import.meta.url);
const { Provider } = require("react-redux");
const { createStore } = require("redux");
const bundle = buildSync({
  stdin: {
    resolveDir: fileURLToPath(new URL("../src/pages/Kepler/components/", import.meta.url)),
    contents: [
      'export { AddDataDockContext } from "./maono-map-shell/AddDataDockContext.ts";',
      'export { default as Editor } from "./maono-layer-panel/filters/FilterValueEditor.tsx";',
    ].join("\n"),
  },
  bundle: true, write: false, platform: "node", format: "cjs", target: "es2022",
  jsx: "automatic", packages: "external", loader: { ".css": "empty" },
});
const compiled = { exports: {} };
compileFunction(bundle.outputFiles[0].text, ["module", "require"])(compiled, require);
const { AddDataDockContext, Editor } = compiled.exports;

const shops = "biblioteca-lojas";
const events = "biblioteca-eventos";
const field = "Saldo";
const domains = { [shops]: [-1000, 1000], [events]: [-4000, 50000] };
function filter(dataId, index, value = domains[dataId]) {
  return {
    id: "faixa-saldo", index, dataId, dataIds: [dataId], fieldName: field, fieldNames: [field],
    label: field, type: "range", fieldType: "real", step: 0.01, enabled: true, compatible: true,
    domain: [...domains[dataId]], value: [...value], histogram: [],
  };
}

function distribution(edges, counts) {
  return {
    total: counts.reduce((sum, count) => sum + count, 0),
    bins: counts.map((count, i) => ({ min: edges[i], max: edges[i + 1], count })),
  };
}
const allShops = distribution([-12.5, -2.5, 7.5, 17.5], [3, 7, 2]);
const district = distribution([0.125, 0.625, 1.125, 1.625], [3, 0, 5]);
const annual = distribution([100, 150, 200, 250], [2, 1, 4]);
const single = distribution([7.125, 7.125], [1]);
const empty = distribution([], []);

function reader(response) {
  const calls = [];
  return {
    calls,
    pending: typeof response?.then === "function",
    async histogram(name, signal) {
      calls.push({ name, signal });
      return response;
    },
  };
}
const text = node => typeof node === "string" ? node : node.children.map(text).join("");

async function waitForCommit(ui, reader, previous) {
  const expected = !reader ? "waiting" : reader.pending ? "loading" : "ready";
  // The installed React 18 / renderer 16 pair does not support act().
  // Observe the actual commit and subscription cleanup, not one event-loop turn.
  for (let turn = 0; turn < 500; turn++) {
    const state = ui.root.findAllByType("div").find(n => n.props["data-state"] !== undefined)?.props["data-state"];
    if (state === expected && (!reader || reader.calls.length > 0) &&
        (!previous || previous.aborted)) return;
    await flush();
  }
  assert.fail("Histogram did not commit " + expected + " or cancel the previous subscription");
}

async function mount(t, initial, readers) {
  const changes = [];
  const store = createStore(() => ({ demo: { keplerGl: { map: { visState: { datasets: {}, filters: [] } } } } }));
  const tree = (current, histogramReaders) => React.createElement(Provider, { store },
    React.createElement(AddDataDockContext.Provider, { value: { histogramReaders } },
      React.createElement(Editor, { filter: current, editable: true, onChange: value => changes.push(value) })));
  const ui = renderer.create(tree(initial, readers));
  t.after(() => ui.unmount());
  let activeReader = readers.get(initial.dataId);
  await waitForCommit(ui, activeReader);
  const props = tag => ui.root.findAllByType(tag).map(n => n.props);
  const inputs = () => props("input");
  const sliders = () => props("button").filter(p => p.role === "slider");
  const bars = () => props("span").filter(p => p["data-count"] !== undefined);
  const button = label => ui.root.findAllByType("button").find(n => text(n) === label)?.props;
  function blank() {
    assert.equal(bars().length, 0);
    assert.equal(inputs().length, 0);
    assert.equal(sliders().length, 0);
  }
  function verify(data, selected, units = ["registro", "registros"]) {
    const { bins, total } = data;
    const domain = [bins[0].min, bins.at(-1).max];
    const expected = selected ?? domain;
    const [min, max] = inputs();
    assert.ok(min && max);
    assert.deepEqual([min.min, max.max], domain);
    assert.deepEqual([Number(min.value), Number(max.value)], expected);
    assert.deepEqual(bars().map(p => [p["data-min"], p["data-max"], p["data-count"]]),
      bins.map(b => [b.min, b.max, b.count]));
    assert.equal(bars().reduce((n, p) => n + p["data-count"], 0), total);
    assert.ok(text(ui.root).includes(total + " " + units[total === 1 ? 0 : 1]));
    assert.doesNotMatch(text(ui.root), /\bsetor(es)?\b/i);
    if (domain[0] === domain[1]) {
      assert.equal(sliders().length, 0);
    } else {
      const controls = sliders();
      assert.deepEqual(controls.map(p => p["aria-valuenow"]), expected);
      assert.deepEqual([controls[0]["aria-valuemin"], controls[1]["aria-valuemax"]], domain);
    }
  }
  function clear(domain) {
    const reset = button("Limpar filtro");
    assert.ok(reset && !reset.disabled);
    reset.onClick();
    assert.deepEqual(changes, [domain]);
  }
  async function update(current, nextReaders) {
    const nextReader = nextReaders.get(current.dataId);
    const previous = activeReader !== nextReader ? activeReader?.calls.at(-1)?.signal : undefined;
    ui.update(tree(current, nextReaders));
    await waitForCommit(ui, nextReader, previous);
    activeReader = nextReader;
  }
  return { changes, verify, blank, update, clear, button };
}

test("Duas bases com o mesmo campo Saldo usam seus próprios leitores, inclusive com índice zero", async t => {
  const a = reader(allShops), b = reader(annual);
  const readers = new Map([[shops, a], [events, b]]);
  const view = await mount(t, filter(shops, -2), readers);
  view.verify(allShops);
  assert.equal(b.calls.length, 0);
  await view.update(filter(events, 0), readers);
  view.verify(annual);
  assert.deepEqual(a.calls.map(c => c.name), [field]);
  assert.deepEqual(b.calls.map(c => c.name), [field]);
  assert.equal(a.calls[0].signal.aborted, true);
  assert.deepEqual(view.changes, []);
});

test("Um novo recorte recalcula barras e alças sem gravar a faixa projetada", async t => {
  const saved = filter(shops, -2, [0.5, 1]);
  const original = structuredClone(saved);
  const view = await mount(t, saved, new Map([[shops, reader(allShops)]]));
  view.verify(allShops, saved.value);
  await view.update(saved, new Map([[shops, null]]));
  view.blank();
  await view.update(saved, new Map([[shops, reader(district)]]));
  view.verify(district, saved.value);
  assert.deepEqual(view.changes, []);
  view.clear(domains[shops]);
  assert.deepEqual(saved, original);
});

test("Uma leitura atrasada não repõe as barras da outra base após a troca", async t => {
  const late = Promise.withResolvers();
  const slow = reader(late.promise);
  const a = filter(shops, -1);
  const b = filter(events, 3, [120, 175]);
  const view = await mount(t, a, new Map([[shops, reader(allShops)]]));
  view.verify(allShops);
  const readers = new Map([[shops, slow], [events, reader(annual)]]);
  await view.update(a, readers);
  assert.equal(slow.calls.length, 1);
  assert.equal(slow.calls[0].signal.aborted, false);
  view.blank();
  await view.update(b, readers);
  assert.equal(slow.calls[0].signal.aborted, true);
  view.verify(annual, b.value);
  late.resolve(district);
  await late.promise;
  await flush();
  view.verify(annual, b.value);
  assert.deepEqual(view.changes, []);
  view.clear(domains[events]);
});

test("A resposta tardia do recorte anterior é ignorada sem desmontar o editor da mesma base", async t => {
  const late = Promise.withResolvers();
  const saved = filter(shops, 0);
  const slow = reader(late.promise);
  const view = await mount(t, saved, new Map([[shops, slow]]));
  view.blank();
  assert.equal(slow.calls.length, 1);
  await view.update(saved, new Map([[shops, reader(district)]]));
  assert.equal(slow.calls[0].signal.aborted, true);
  view.verify(district);
  late.resolve(allShops);
  await late.promise;
  await flush();
  view.verify(district);
  assert.deepEqual(view.changes, []);
});

test("Uma tabela de índice positivo em atualização não reaproveita outra distribuição", async t => {
  const saved = filter(events, 1, [120, 175]);
  const other = reader(allShops);
  const view = await mount(t, saved, new Map([[shops, other], [events, reader(annual)]]));
  view.verify(annual, saved.value);
  await view.update(saved, new Map([[shops, other], [events, null]]));
  view.blank();
  await view.update(saved, new Map([[shops, other], [events, reader(empty)]]));
  view.blank();
  assert.equal(other.calls.length, 0);
  assert.deepEqual(view.changes, []);
  view.clear(domains[events]);
});

test("Um único registro usa uma barra sem alças e preserva a precisão decimal ao limpar", async t => {
  const saved = filter(shops, -3, [7.125, 7.25]);
  const view = await mount(t, saved, new Map([[shops, reader(single)]]));
  view.verify(single);
  assert.deepEqual(view.changes, []);
  view.clear(domains[shops]);
  assert.deepEqual(saved.value, [7.125, 7.25]);
});

test("A unidade personalizada de uma fonte não altera a unidade padrão de outra", async t => {
  const a = { ...reader(district), unitNames: ["loja", "lojas"] };
  const readers = new Map([[shops, a], [events, reader(annual)]]);
  const view = await mount(t, filter(shops, -4), readers);
  view.verify(district, undefined, a.unitNames);
  await view.update(filter(events, 0), readers);
  view.verify(annual);
  assert.deepEqual(view.changes, []);
});
