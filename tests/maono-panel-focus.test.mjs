import { test } from "node:test";
import assert from "node:assert/strict";
import { WebMercatorViewport } from "@deck.gl/core";
import {
  fitNavigationTarget, layerPanelInset, observeLayerPanelInset, viewportNeedsFocus,
} from "../src/pages/Kepler/engine-adapter/map-navigation.ts";

const vertical = {
  minLongitude: -45.67, minLatitude: -21.45, maxLongitude: -45.49, maxLatitude: -21.06,
  sampled: false,
};
const horizontal = { ...vertical, maxLongitude: -43.2 };
const camera = { longitude: -45, latitude: -21, zoom: 7, width: 1550, height: 738, bearing: 0, pitch: 0 };
const fit = (view, bounds, leftInsetPx) => fitNavigationTarget(view, bounds, { leftInsetPx });

test("Recolher o painel desloca o centro mesmo sem nenhuma mudança de zoom", () => {
  const open = fit(camera, vertical, 408);
  const closed = fit(camera, vertical, 0);
  assert.equal(open.zoom, closed.zoom);
  const [x] = new WebMercatorViewport(open).project([closed.longitude, closed.latitude]);
  assert.ok(Math.abs(x - camera.width / 2 - 204) < 0.01);
  assert.equal(viewportNeedsFocus(open, closed), true);
  assert.equal(viewportNeedsFocus(open, fit(open, vertical, 408)), false);
  assert.equal(viewportNeedsFocus(closed, fit(closed, vertical, 0)), false);
  assert.equal(viewportNeedsFocus(closed, open), true);
});

test("Brilho acompanha o enquadramento nas duas direções, inclusive em telas largas", () => {
  for (const [width, height, panel] of [[1286, 768, 510], [1550, 738, 408], [2560, 1440, 408], [3840, 2160, 510]]) {
    for (const bounds of [vertical, horizontal]) {
      const view = {...camera, width, height};
      const open = fit(view, bounds, panel);
      const closed = fit(view, bounds, 0);
      for (const [before, after] of [[open, closed], [closed, open]]) {
        assert.equal(viewportNeedsFocus(before, before), false);
        assert.equal(viewportNeedsFocus(before, after), true);
        assert.equal(viewportNeedsFocus(after, after), false);
      }
    }
  }
});

test("Pequenos deslocamentos, ausência de dados e zoom sem centro deslocado", () => {
  const target = fit(camera, vertical, 0);
  const map = new WebMercatorViewport(target);
  const [longitude, latitude] = map.unproject([camera.width / 2 + 3, camera.height / 2 - 2]);
  assert.equal(viewportNeedsFocus({...target, longitude, latitude}, target), false);
  assert.equal(viewportNeedsFocus({...target, zoom: target.zoom + 1}, target), true);
  assert.equal(viewportNeedsFocus(null, target), false);
  assert.equal(viewportNeedsFocus(camera, null), false);
  assert.equal(viewportNeedsFocus({...camera, width: 0}, target), false);
});

test("O painel informa a largura final durante a animação e deixa de observar ao recolher", t => {
  let open = true, width = 408, resized, watched;
  const panel = {getBoundingClientRect: () => ({width, left: -220, right: width - 220})};
  const host = {
    getAttribute: key => key === "data-panel-open" ? String(open) : null,
    querySelector: selector => selector === ".maono-map-panel-host__panel" ? panel : null,
  };
  const saved = { document: globalThis.document, ResizeObserver: globalThis.ResizeObserver };
  t.after(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete globalThis[key];
      else globalThis[key] = value;
    }
  });
  globalThis.document = {querySelector: selector => selector === ".maono-map-panel-host" ? host : null};
  globalThis.ResizeObserver = class {
    constructor(cb) { resized = cb; }
    observe(node) { watched = node; }
    disconnect() { watched = null; }
  };
  const widths = [];
  const report = px => widths.push(px);
  const stop = observeLayerPanelInset(host, report);
  assert.equal(watched, panel);
  assert.equal(layerPanelInset(), 408);
  width = 510;
  resized();
  assert.equal(layerPanelInset(), 510);
  stop();
  open = false;
  observeLayerPanelInset(host, report);
  assert.equal(watched, null);
  assert.equal(layerPanelInset(), 0);
  open = true;
  observeLayerPanelInset(host, report)();
  observeLayerPanelInset(null, report);
  assert.deepEqual(widths, [408, 510, 0, 510, 0]);
});
