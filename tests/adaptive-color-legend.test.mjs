// node --experimental-strip-types --test tests/adaptive-color-legend.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createFixture, materialize } from './helpers/point-cluster-render-harness.mjs';
import { updatePointClusterLayerPolicy } from '../src/pages/Kepler/clustering/point-cluster-store.ts';
import { adaptiveColorView, useAdaptiveColorView } from '../src/pages/Kepler/clustering/adaptive-color-legend.ts';

const palette = ['#112233', '#234567', '#334466', '#448899', '#55BBCD', '#FFEEDD'];
const rgb = color => color.slice(1).match(/../g).map(hex => parseInt(hex, 16));
function fixture(type = 'point') {
  const f = createFixture(type, [1, 2, 3, 4, 5, 6]);
  const { logical, opts } = f;
  updatePointClusterLayerPolicy(logical.id, { enabled: true, clusterSize: 30, showCount: true });
  logical.config.visConfig.colorRange = { colors: [...palette] };
  logical.config.colorField = { name: 'renda', type: 'integer' };
  logical.config.colorDomain = [10, 500];
  logical.config.colorScale = 'quantile';
  const longitude = [0, 0.01, 0.02, 6, 6.01, 15];
  opts.data.data.forEach((point, i) => {
    if (type === 'point') point.position = [longitude[i], 0];
    else point.geometry.coordinates = [longitude[i], 0];
  });
  opts.data.getFilterValue = point => [point.value ?? point.properties.value];
  return f;
}

function Legend({ layer }) {
  const view = useAdaptiveColorView(layer);
  return view?.legend?.title ?? view?.message ?? 'original';
}
const title = layer => renderToStaticMarkup(React.createElement(Legend, { layer }));

function checkDeck(cluster, view) {
  const cpu = cluster.state.cpuAggregator;
  const accessor = cpu.getAccessor('fillColor', cluster.props);
  const scale = cpu.state.dimensions.fillColor.scaleFunc;
  const { min, max, bins } = view.legend;
  assert.deepEqual([min, max], scale.domain());
  for (let count = min; count <= max; count++) {
    const bin = bins.findLast(bin => bin.lo <= count);
    assert.deepEqual(rgb(bin.color), Array.from(scale(count)), 'Escala nativa para ' + count);
  }
  for (const cell of cpu.state.layerData.data) {
    const count = (cell.filteredPoints ?? cell.points).length;
    const bin = bins.findLast(bin => bin.lo <= count);
    assert.deepEqual(rgb(bin.color), Array.from(accessor(cell)));
  }
}

for (const type of ['point', 'geojson']) {
  test(type + ' usa a contagem materializada, a paleta do Deck e os dois filtros sem substituir o domínio original', async () => {
    const f = fixture(type);
    const { logical, opts } = f;
    const original = logical.config.colorDomain;
    const saved = f.saved();
    let notifications = 0;
    const unsubscribe = logical.adaptiveCounts().subscribe(() => { notifications++; });
    assert.equal(title(logical), 'original');
    const [first] = f.produce();
    materialize(first);
    assert.equal(notifications, 0);
    await Promise.resolve();
    assert.equal(notifications, 1);
    assert.equal(title(logical), 'Pontos por agrupamento');
    const grouped = adaptiveColorView(logical);
    checkDeck(first, grouped);
    assert.deepEqual(grouped.legend.bins.map(b => b.label), ['1', '2', '3']);
    assert.deepEqual(grouped.legend.bins.map(b => b.color), [palette[0], palette[3], palette[5]]);
    assert.equal(first.props.getColorValue([1, 2, 3]), 3);
    assert.equal(first.props.onSetColorDomain, undefined);

    const [repeat] = f.produce();
    materialize(repeat, first);
    await Promise.resolve();
    assert.equal(notifications, 1, 'a mesma escala não dispara outro render');
    assert.equal(adaptiveColorView(logical), grouped);

    opts.gpuFilter.filterRange = [[4, 6]];
    const [filtered] = f.produce();
    materialize(filtered, repeat);
    await Promise.resolve();
    checkDeck(filtered, adaptiveColorView(logical));
    assert.deepEqual(adaptiveColorView(logical).legend.bins.map(bin => bin.label), ['1', '2']);

    opts.data.getFiltered = row => Number((row.value ?? row.properties.value) !== 6);
    const [constant] = f.produce();
    materialize(constant, filtered);
    await Promise.resolve();
    checkDeck(constant, adaptiveColorView(logical));
    assert.deepEqual(adaptiveColorView(logical).legend.bins.map(bin => bin.color), [palette.at(-1)]);
    assert.equal(adaptiveColorView(logical).legend.min, 2);

    opts.gpuFilter.filterRange = [[7, 8]];
    const [empty] = f.produce();
    materialize(empty, constant);
    await Promise.resolve();
    assert.match(title(logical), /Nenhum ponto/);
    assert.equal(logical.config.colorDomain, original);
    assert.deepEqual(logical.config.colorDomain, [10, 500]);
    assert.equal(logical.config.colorScale, 'quantile');
    assert.deepEqual(f.saved(), saved);
    unsubscribe();
  });
}

test('Produção antiga e outro projeto com o mesmo ID não alteram a legenda atual', async () => {
  const f = fixture();
  const [obsolete] = f.produce();
  f.opts.gpuFilter.filterRange = [[4, 5]];
  const [latest] = f.produce();
  materialize(latest);
  await Promise.resolve();
  const view = adaptiveColorView(f.logical);
  assert.equal(view.legend.min, 2);
  const other = fixture();
  assert.equal(adaptiveColorView(other.logical), undefined);
  materialize(other.produce()[0]);
  materialize(obsolete);
  await Promise.resolve();
  assert.equal(adaptiveColorView(other.logical).legend.min, 1);
  assert.equal(adaptiveColorView(f.logical), view);
});

test('Zoom de pontos e agrupamento desativado restauram a legenda da camada e cancelam publicações em trânsito', async () => {
  const f = fixture();
  const original = f.logical.config.colorDomain;
  updatePointClusterLayerPolicy(f.logical.id, { showCount: false });
  materialize(f.produce()[0]);
  await Promise.resolve();
  assert.equal(title(f.logical), 'Pontos por agrupamento');
  f.opts.mapState = { ...f.opts.mapState, zoom: 16 };
  f.produce();
  await Promise.resolve();
  assert.equal(title(f.logical), 'original');
  f.opts.mapState = { ...f.opts.mapState, zoom: 4 };
  materialize(f.produce()[0]);
  updatePointClusterLayerPolicy(f.logical.id, { enabled: false });
  f.produce();
  await Promise.resolve();
  assert.equal(title(f.logical), 'original');
  assert.equal(f.logical.config.colorDomain, original);
  assert.equal(title({}), 'original');
});
