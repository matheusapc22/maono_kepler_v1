// node --experimental-strip-types --test tests/filtered-aggregation.test.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { WebMercatorViewport } from "@deck.gl/core";
import { getFilterDataFunc, LayerClasses } from "@kepler.gl/layers";
import { getLayerColorScale, hexToRgb } from "@kepler.gl/utils";
import {
  aggregationLayerClasses, aggregationLegendLayer,
} from "../src/pages/Kepler/clustering/filtered-aggregation.ts";

const colors = Object.freeze(["#100000", "#200000", "#300000", "#400000", "#500000", "#600000"]);
const palette = Object.freeze({ name: "Original", colors });
const expected = [0, 1, 3, 4, 5].map(i => colors[i]);
const mapState = { longitude: -45, latitude: -21, width: 1440, height: 760, zoom: 10 };
const data = [1, 2, 2, 4, 5, 6, 0].flatMap((n, i) =>
  Array.from({ length: n + 1 }, (_, j) => ({
    position: [-45 + (i - 3) * 0.12, -21], selected: Number(j < n), amount: j < n ? 2 : 100,
  })));
const params = {
  viewport: new WebMercatorViewport(mapState), numInstances: data.length,
  attributes: { positions: {
    value: Float64Array.from(data.flatMap(row => [...row.position, 0])),
    getAccessor: () => ({ size: 3 }),
  } },
};

function render(layer, filterRange, onSetLayerDomain) {
  const row = layer.getPointData;
  const [deck] = layer.renderLayer({
    mapState, gpuFilter: { filterRange, filterValueUpdateTriggers: {} },
    layerCallbacks: { onSetLayerDomain },
    data: {
      data, getPosition: d => d.position,
      _filterData: getFilterDataFunc(filterRange, p => [row(p).selected]),
      getColorValue: points => points.reduce((sum, p) => sum + row(p).amount, 0),
      getElevationValue: points => points.length,
    },
  });
  return deck;
}

for (const [type, Layer] of Object.entries(aggregationLayerClasses)) {
  test(type + " usa o domínio das células filtradas, inclusive empates e recorte vazio", () => {
    const layer = new Layer({ id: type });
    assert.ok(layer instanceof LayerClasses[type]);
    layer.updateLayerConfig({ colorScale: "quantile" });
    layer.updateLayerVisConfig({ colorRange: palette, worldUnitSize: 1, clusterRadius: 35 });
    const received = [];
    function publish({ domain, aggregatedBins }) {
      received.push(domain);
      layer.updateLayerConfig({ colorDomain: domain, aggregatedBins });
    }
    const first = render(layer, [[0, 1]], publish);
    // Only the WebGL attribute manager is stubbed. Run the actual Kepler CPU
    // aggregator, including Supercluster and Deck's grid/hexagon algorithms.
    const host = { getAttributeManager: () => ({ add() {} }) };
    first.initializeState.call(host);
    const cpu = host.state.cpuAggregator;
    cpu.updateState({ props: first.props, oldProps: {}, changeFlags: { dataChanged: true } }, params);
    assert.deepEqual(received[0], [100, 102, 104, 104, 108, 110, 112]);
    const selected = render(layer, [[1, 1]], publish);
    assert.equal(first.props.colorRange, selected.props.colorRange);
    const changeFlags = { updateTriggersChanged: { [type === "cluster" ? "filterData" : "_filterData"]: true } };
    cpu.updateState({ props: selected.props, oldProps: first.props, changeFlags }, params);
    assert.deepEqual(received[1], [2, 4, 4, 8, 10, 12]);
    assert.equal(Object.values(layer.config.aggregatedBins).reduce((n, b) => n + b.counts, 0), 20);
    const visible = aggregationLegendLayer(layer);
    assert.deepEqual(visible.config.visConfig.colorRange.colors, expected);
    assert.deepEqual(selected.props.colorRange, expected.map(hexToRgb));
    assert.equal(layer.config.visConfig.colorRange, palette);
    assert.equal(visible.config.colorDomain, received[1]);
    const legend = getLayerColorScale({
      range: visible.config.visConfig.colorRange, scaleType: visible.config.colorScale,
      domain: visible.config.colorDomain, layer: visible,
    });
    const scale = cpu.state.dimensions.fillColor.scaleFunc;
    assert.deepEqual(legend.quantiles(), scale.quantiles());
    assert.equal(legend.quantiles().length, 4);
    for (const value of received[1]) {
      assert.deepEqual(legend(value), scale(value));
    }
    const empty = render(layer, [[2, 2]], publish);
    cpu.updateState({ props: empty.props, oldProps: selected.props, changeFlags }, params);
    assert.deepEqual(aggregationLegendLayer(layer).config.colorDomain, []);

    layer.updateLayerConfig({ colorScale: "quantize" });
    const equal = render(layer, [[1, 1]], publish);
    cpu.updateState({ props: equal.props, oldProps: empty.props, changeFlags }, params);
    assert.deepEqual(received.at(-1), [2, 12]);
    assert.equal(aggregationLegendLayer(layer), layer);
    assert.deepEqual(equal.props.colorRange, colors.map(hexToRgb));
  });
}

test("Paleta invertida espelha as cinco cores e paleta curta conserva os extremos", () => {
  const layer = new aggregationLayerClasses.grid({ id: "grade" });
  layer.updateLayerConfig({ colorScale: "quantile" });
  const visible = () => aggregationLegendLayer(layer).config.visConfig.colorRange.colors;
  layer.updateLayerVisConfig({ colorRange: { colors: [...colors].reverse(), reversed: true } });
  assert.deepEqual(visible(), [...expected].reverse());
  layer.updateLayerVisConfig({ colorRange: { colors: ["#000000", "#FFFFFF"] } });
  assert.deepEqual(visible(), ["#000000", "#404040", "#808080", "#BFBFBF", "#FFFFFF"]);
  layer.updateLayerVisConfig({ colorRange: { colors: expected } });
  assert.equal(aggregationLegendLayer(layer), layer);
  layer.updateLayerVisConfig({ colorRange: palette });
  layer.updateLayerConfig({ colorScale: "custom" });
  assert.equal(aggregationLegendLayer(layer), layer);
});

test("O registro se limita às três agregações nativas", () => {
  assert.deepEqual(Object.keys(aggregationLayerClasses).sort(), ["cluster", "grid", "hexagon"]);
  for (const type of ["heatmap", "vectorTile", "point", "geojson", "hexagonId"]) {
    const layer = { type, config: { colorScale: "quantile", visConfig: { colorRange: palette } } };
    assert.equal(aggregationLegendLayer(layer), layer);
  }
});
