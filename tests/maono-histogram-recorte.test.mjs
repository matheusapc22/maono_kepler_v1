// node --experimental-strip-types --test tests/maono-histogram-recorte.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { setImmediate as flush } from 'node:timers/promises';
import React from 'react';
import renderer from 'react-test-renderer';
import ts from 'typescript';

process.env.MAONO_PROJETO_BR = '1';
const panel = new URL('../src/pages/Kepler/components/maono-layer-panel/', import.meta.url);
const load = file => import(new URL(file + '.ts', panel));
const { sectorRule, activeRules, editRules } = await load('../maono-map-shell/sector-filters');
const Context = React.createContext(null);
const deps = {
  react: React,
  '../../maono-map-shell/AddDataDockContext': { AddDataDockContext: Context },
  '../../maono-map-shell/territory-filters.ts': await load('../maono-map-shell/territory-filters'),
  '../../maono-map-shell/national.ts': await load('../maono-map-shell/national'),
  '../../../engine-adapter/histogram-strategies.ts': await load('../../engine-adapter/histogram-strategies'),
  './histogram-range.ts': await load('filters/histogram-range'),
  './numeric-control.ts': await load('numeric-control'),
  './filter-utils.ts': await load('filters/filter-utils'),
  './uf-domains.ts': await load('filters/uf-domains'),
};

// Use the actual sector editor, its asynchronous subscription and both kinds
// of controls. Only the context and the readings supplied by the map are local.
function component(file) {
  const { outputText } = ts.transpileModule(readFileSync(new URL(file, panel), 'utf8'), {
    fileName: file,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React },
  });
  const exports = {};
  compileFunction(outputText, ['exports', 'require', 'React'])(exports, name => deps[name], React);
  return exports;
}
deps['../NumericInput'] = component('NumericInput.tsx');
deps['./useLibraryHistogram.ts'] = component('filters/useLibraryHistogram.ts');
deps['./FilterHistogram.tsx'] = component('filters/FilterHistogram.tsx');
const Editor = component('filters/FilterValueEditor.tsx').default;
const population = { fields: [{ name: 'populacao', min: 0, max: 10163 }] };
const national = [0, 10163];
const rule = value => sectorRule(population, 'populacao', value);
const text = node => typeof node === 'string' ? node : node.children.map(text).join('');

// Synthetic counts. Preserve the response contract of contiguous contextual
// bins with inclusive last endpoint, including singletons and empty results.
function distribution(low, high, total) {
  const size = low === high ? 1 : 12;
  const edge = i => low + (high - low) * i / size;
  return {
    total,
    bins: Array.from({ length: size }, (_, i) => ({
      min: edge(i), max: edge(i + 1), count: Math.floor(total / size) + Number(i < total % size),
    })),
  };
}
const city = distribution(0, 1047, 109);
const urban = distribution(20, 1047, 80);
function source(response) {
  const calls = [];
  return { calls, pending: typeof response?.then === 'function', unitNames: ['setor','setores'], async histogram(field, signal) {
    calls.push({ field, signal });
    return response;
  } };
}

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

async function mount(t, readings, filter = rule(), activeUFs = ['MG']) {
  const changes = [];
  const tree = (current, saved) => React.createElement(Context.Provider,
    { value: { histogramReaders: new Map([[saved.dataId, current]]) } },
    React.createElement(Editor, { filter: saved, activeUFs, editable: true, onChange: v => changes.push(v) }));
  const ui = renderer.create(tree(readings, filter));
  t.after(() => ui.unmount());
  let activeReader = readings;
  await waitForCommit(ui, activeReader);
  const inputs = () => ui.root.findAllByType('input').map(node => node.props);
  const bars = () => ui.root.findAllByType('span').map(node => node.props).filter(p => p['data-count'] !== undefined);
  const button = label => ui.root.findAllByType('button').find(node => text(node) === label)?.props;
  const clear = () => {
    const reset = button('Limpar filtro');
    assert.equal(reset.disabled, false);
    reset.onClick();
    assert.deepEqual(changes, [national]);
    assert.deepEqual(activeRules(editRules(population, [filter], filter.index, { value: changes[0] })), []);
  };
  function verify(data, expected) {
    const { bins, total } = data;
    const domain = [bins[0].min, bins.at(-1).max];
    const values = expected ?? domain;
    const [min, max] = inputs();
    assert.deepEqual([min.min, max.max], domain);
    assert.deepEqual([Number(min.value), Number(max.value)], values);
    assert.deepEqual([min.max, max.min], [values[1], values[0]]);
    assert.deepEqual(bars().map(p => [p['data-min'], p['data-max'], p['data-count']]),
      bins.map(b => [b.min, b.max, b.count]));
    assert.ok(text(ui.root).includes(total + (total === 1 ? ' setor' : ' setores')));
    if (domain[0] !== domain[1]) {
      const controls = ui.root.findAllByType('button').map(n => n.props).filter(p => p.role === 'slider');
      assert.deepEqual(controls.map(p => p['aria-valuenow']), values);
      assert.deepEqual([controls[0]['aria-valuemin'], controls[1]['aria-valuemax']], domain);
      assert.ok(controls.every(p => !p.disabled));
      const axis = ui.root.findByType('footer');
      assert.deepEqual(axis.findAllByType('span').map(text), domain.map(n => n.toLocaleString('pt-BR')));
    }
  }
  function type(index, value) {
    inputs()[index].onChange({ target: { value: String(value) } });
    inputs()[index].onBlur();
  }
  return {
    ui, changes, inputs, bars, button, clear, verify, type,
    update: async next => {
      const previous = activeReader !== next ? activeReader?.calls.at(-1)?.signal : undefined;
      ui.update(tree(next, filter));
      await waitForCommit(ui, next, previous);
      activeReader = next;
    },
  };
}

test('Boa Esperança e seu recorte urbano substituem os limites de MG sem aplicar uma faixa', async t => {
  const saved = rule();
  const cityReadings = source(city);
  const view = await mount(t, cityReadings, saved);
  view.verify(city);
  assert.deepEqual(cityReadings.calls.map(c => c.field), ['populacao']);
  assert.equal(view.button('Limpar filtro').disabled, true);
  await view.update(source(urban));
  view.verify(urban);
  assert.ok(view.bars().every(p => p.className === 'is-selected'));
  assert.deepEqual(view.changes, []);
  assert.deepEqual(saved.domain, national);
  assert.deepEqual(saved.value, national);
  assert.deepEqual(activeRules([saved]), []);
});

test('A faixa 300–600 não reduz seu próprio eixo e limpar devolve o domínio nacional', async t => {
  const saved = rule([300, 600]);
  const view = await mount(t, source(urban), saved);
  view.verify(urban, [300, 600]);
  assert.deepEqual(view.bars().map(p => p.className === 'is-selected'),
    urban.bins.map(bin => bin.max > 300 && bin.min <= 600));
  assert.deepEqual(view.changes, []);
  view.clear();
});

test('Sem UF explícita, aplicar o eixo urbano inteiro elimina o predicado de população', async t => {
  const saved = rule([300, 600]);
  const view = await mount(t, source(urban), saved, []);
  view.verify(urban, [300, 600]);
  view.type(0, 20);
  view.type(1, 1047);
  view.verify(urban);
  assert.deepEqual(view.changes, []);
  assert.equal(view.button('Aplicar faixa').disabled, false);
  view.button('Aplicar faixa').onClick();
  assert.deepEqual(view.changes, [national]);
  assert.deepEqual(saved.value, [300, 600]);
});

test('O máximo de Boa Esperança é incluído no último intervalo', async t => {
  const view = await mount(t, source(city), rule([1047, 1047]));
  view.verify(city, [1047, 1047]);
  assert.deepEqual(view.bars().filter(p => p.className === 'is-selected').map(p => p['data-max']), [1047]);
  assert.deepEqual(view.changes, []);
  view.clear();
});

test('Trocar readings remove o gráfico anterior e descarta uma resposta tardia mesmo que o servidor ignore o aborto', async t => {
  const slow = Promise.withResolvers();
  const obsolete = source(slow.promise);
  const view = await mount(t, source(city));
  view.verify(city);
  await view.update(obsolete);
  assert.equal(obsolete.calls.length, 1);
  assert.equal(obsolete.calls[0].signal.aborted, false);
  assert.equal(view.bars().length, 0);
  assert.equal(view.inputs().length, 0);
  await view.update(source(urban));
  assert.equal(obsolete.calls[0].signal.aborted, true);
  view.verify(urban);
  slow.resolve(distribution(0, 2309, 1000));
  await slow.promise;
  await flush();
  view.verify(urban);
  assert.deepEqual(view.changes, []);
});

for (const { descriptor, value, visible, warning } of [
  { descriptor: 'parcial', value: [300, 3900], visible: [300, 1047], warning: /foi mantida/ },
  { descriptor: 'fora do recorte', value: [1100, 1500], visible: [20, 1047], warning: /fora do recorte/ },
  { descriptor: 'mais ampla que o recorte', value: [10, 2000], visible: [20, 1047], warning: /foi mantida/ },
]) {
  test('Faixa ' + descriptor + ' preserva os valores salvos e permite limpar', async t => {
    const saved = rule(value);
    const original = structuredClone(saved);
    const view = await mount(t, source(urban), saved);
    view.verify(urban, visible);
    assert.match(text(view.ui.root), warning);
    assert.ok(view.bars().every(p =>
      (p.className === 'is-selected') === (p['data-max'] > value[0] && p['data-min'] <= value[1])));
    assert.deepEqual(saved, original);
    assert.deepEqual(view.changes, []);
    view.clear();
    assert.deepEqual(saved, original);
  });
}

test('Aplicar uma edição no mínimo preserva o máximo salvo fora da área visível', async t => {
  const saved = rule([300, 3900]);
  const view = await mount(t, source(urban), saved);
  view.type(0, 400);
  view.verify(urban, [400, 1047]);
  assert.deepEqual(view.changes, []);
  assert.equal(view.button('Aplicar faixa').disabled, false);
  view.button('Aplicar faixa').onClick();
  assert.deepEqual(view.changes, [[400, 3900]]);
  assert.deepEqual(saved.value, [300, 3900]);
});

test('Uma distribuição constante mostra o único valor nos dois campos sem permitir arraste', async t => {
  const point = distribution(451, 451, 1);
  const view = await mount(t, source(point), rule([300, 600]));
  view.verify(point, [451, 451]);
  assert.equal(view.ui.root.findAllByProps({ role: 'slider' }).length, 0);
  assert.deepEqual(view.changes, []);
  view.clear();
});

test('Uma distribuição vazia oculta os campos e a alça, mas permite limpar a faixa existente', async t => {
  const view = await mount(t, source(urban), rule([300, 600]));
  await view.update(source({ total: 0, bins: [] }));
  assert.equal(view.bars().length, 0);
  assert.equal(view.inputs().length, 0);
  assert.equal(view.ui.root.findAllByProps({ role: 'slider' }).length, 0);
  assert.equal(view.button('Aplicar faixa'), undefined);
  assert.deepEqual(view.changes, []);
  view.clear();
});
