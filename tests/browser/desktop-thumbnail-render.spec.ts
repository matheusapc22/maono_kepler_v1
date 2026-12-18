import { createHash } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { canvasGeometry, expectStableCanvas, openLayers, openMap, panel, PROJECT_NAME, PROJECT_SLUG, rail, ready, rows, seedConfig } from './fixtures/map-panel-minimal';
import { mapPixelDifference } from './fixtures/map-pixel-difference';

// Real compiled editor, renderer, PNG encoder and upload. Only the transport
// and the map's background style use the existing deterministic local fixtures.
const camera = { longitude: -45, latitude: -20.5, zoom: 3.5, pitch: 0, bearing: 0 };
const landmarks: [number, number, string][] = [
  [-45, -20.5, 'center'], [-48, -22.5, 'southwest'], [-42, -18.5, 'northeast'],
  // These two points are outside the phone's live viewport at the saved zoom.
  [-65, -18.5, 'west'], [-25, -22.5, 'east'],
];

// Independent Web Mercator reference at zero pitch and bearing, in CSS pixels.
const world = 512 * 2 ** camera.zoom;
const latitudeY = (lat: number) => Math.asinh(Math.tan(lat * Math.PI / 180)) / (2 * Math.PI);
const expected = landmarks.map(([lon, lat, name]) => ({
  name,
  x: 480 + world * (lon - camera.longitude) / 360,
  y: 270 + world * (latitudeY(camera.latitude) - latitudeY(lat)),
}));

async function inspectPng(page: Page, bytes: Buffer) {
  const result = await page.evaluate(async ({ encoded, targets }) => {
    const png = new Image();
    png.src = 'data:image/png;base64,' + encoded;
    await png.decode();
    const buffer = document.createElement('canvas');
    buffer.width = png.naturalWidth;
    buffer.height = png.naturalHeight;
    const ctx = buffer.getContext('2d')!;
    ctx.drawImage(png, 0, 0);
    const pixels = ctx.getImageData(0, 0, buffer.width, buffer.height).data;
    const markers = targets.map(({ name }) => ({ name, count: 0, x: 0, y: 0 }));
    let unexpected = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      const x = i / 4 % buffer.width + 0.5;
      const y = Math.floor(i / 4 / buffer.width) + 0.5;
      const [r, g, b, a] = [pixels[i], pixels[i + 1], pixels[i + 2], pixels[i + 3]];
      // Solid #182029 local basemap. Anything else must belong to a marker,
      // including its anti-aliased rim. This also rejects captured UI/letterboxing.
      if (a === 255 && Math.abs(r - 24) + Math.abs(g - 32) + Math.abs(b - 41) <= 3) continue;
      const index = targets.findIndex(p => Math.hypot(x - p.x, y - p.y) <= 9);
      if (a !== 255 || index < 0) { unexpected++; continue; }
      if (r <= 100 || g <= 75 || b >= 130) continue;
      markers[index].count++;
      markers[index].x += x;
      markers[index].y += y;
    }
    return {
      size: [buffer.width, buffer.height], unexpected,
      markers: markers.map(p => ({ ...p, x: p.x / p.count, y: p.y / p.count })),
    };
  }, { encoded: bytes.toString('base64'), targets: expected });
  expect(result.size).toEqual([960, 540]);
  expect(result.unexpected).toBe(0);
  result.markers.forEach((p, i) => {
    expect(p.count, p.name).toBeGreaterThan(50);
    expect(Math.abs(p.x - expected[i].x), p.name + ' longitude').toBeLessThanOrEqual(1);
    expect(Math.abs(p.y - expected[i].y), p.name + ' latitude').toBeLessThanOrEqual(1);
  });
  return result;
}

async function observeRender(page: Page) {
  // Observe the entire interval, not just matching dimensions before and after.
  return page.evaluateHandle(() => {
    const viewport = document.querySelector<HTMLElement>('#root .maono-kepler-viewport')!;
    const canvases = [...viewport.querySelectorAll('canvas')];
    const originals = [viewport, ...canvases].map(node => ({ node, rect: node.getBoundingClientRect() }));
    const buffers = canvases.map(c => [c.width, c.height]);
    const roots = new Set<Element>();
    let independentFrame = false;
    let resized = false;
    const check = () => {
      resized ||= originals.some(({ node, rect }) => {
        const now = node.getBoundingClientRect();
        return !node.isConnected || now.width !== rect.width || now.height !== rect.height;
      }) || canvases.some((c, i) => c.width !== buffers[i][0] || c.height !== buffers[i][1]);
      for (const root of document.querySelectorAll('[data-maono-desktop-preview]')) {
        roots.add(root);
        const rect = root.getBoundingClientRect();
        if (rect.width !== 960 || rect.height !== 540 || viewport.contains(root) || root.contains(viewport)) continue;
        independentFrame ||= [...root.querySelectorAll('canvas')].some(c =>
          !canvases.includes(c) && c.width >= 960 && c.height >= 540);
      }
    };
    const dimensions = new ResizeObserver(check);
    for (const { node } of originals) dimensions.observe(node);
    const changes = new MutationObserver(records => {
      for (const record of records) {
        const index = canvases.indexOf(record.target as HTMLCanvasElement);
        if (index < 0 || record.type !== 'attributes') continue;
        const original = buffers[index][record.attributeName === 'width' ? 0 : 1];
        if (Number(record.oldValue) !== original) resized = true;
      }
      check();
    });
    changes.observe(document.body, { subtree: true, childList: true, attributeOldValue: true,
      attributeFilter: ['width', 'height', 'data-maono-desktop-preview'] });
    return () => {
      check();
      dimensions.disconnect();
      changes.disconnect();
      return { independentFrame, resized, roots: roots.size, released: [...roots].every(root => !root.isConnected) };
    };
  });
}

test('one save renders the same independent desktop preview from a phone and a desktop', async ({ browser, browserName, baseURL }, info) => {
  test.skip(browserName !== 'chromium', 'Chromium provides mobile touch and DPR emulation in this comparison.');
  test.setTimeout(140_000);
  const seed = seedConfig(1);
  expect(seed.config.mapState).toMatchObject(camera);
  seed.datasets[0].data.allData = landmarks;
  seed.config.visState.layers[0].config.visConfig.radius = 26;
  let desktop: { bytes: Buffer; markers: Awaited<ReturnType<typeof inspectPng>>['markers'] } | undefined;

  for (const mobile of [false, true]) {
    const width = mobile ? 390 : 1440;
    const context = await browser.newContext({
      baseURL, viewport: { width, height: mobile ? 844 : 900 }, deviceScaleFactor: mobile ? 2 : 1,
      isMobile: mobile, hasTouch: mobile, locale: 'pt-BR', serviceWorkers: 'block',
    });
    try {
      const page = await context.newPage();
      const fixture = await openMap(page, { seed });
      await openLayers(page);
      const before = await canvasGeometry(page, true);
      expect(before.canvases.length).toBeGreaterThan(0);
      if (mobile) expect(before.width / 2).toBeLessThan(Math.abs(expected[3].x - 480));
      else expect(before.width).toBeGreaterThan(960);
      const loads = fixture.configLoads;
      const host = page.locator('[data-maono-desktop-preview]');
      await expect(host).toHaveCount(0);
      const probe = await observeRender(page);
      const writes: string[] = [];
      page.on('request', request => {
        const path = new URL(request.url()).pathname;
        if (path.includes('/save-operations') && ['POST', 'PUT'].includes(request.method())) writes.push(request.method());
      });

      // Delay only the PNG upload. The single click must already have saved
      // the map and unlocked the live editor while preview storage is pending.
      const release = fixture.previews.holdNextUpload();
      const button = panel(page).locator('[data-panel-save-proxy="primary"]');
      try {
        if (mobile) await button.tap();
        else await button.click();
        await expect(panel(page).locator('[data-panel-save-action]')).toHaveAttribute('data-save-state', 'saved');
        await expect(button).toBeEnabled();
        await expect.poll(() => fixture.previews.attempts, { timeout: 30_000 }).toBe(1);
        await expect(panel(page).locator('.maono-layer-panel__preview-status')).toHaveText('Enviando prévia…');
        expect(fixture.previews.uploads).toHaveLength(0);
        await expectStableCanvas(page, before);
      } finally { release(); }

      await expect.poll(() => fixture.previews.uploads.length, { timeout: 15_000 }).toBe(1);
      await expect(panel(page).locator('[data-panel-save-action]')).toHaveAttribute('data-preview-state', 'READY');
      await expect(panel(page).locator('.maono-layer-panel__preview-status')).toHaveCount(0);
      await expect(host).toHaveCount(0);
      const render = await probe.evaluate(finish => finish());
      await probe.dispose();
      expect(render).toEqual({ independentFrame: true, resized: false, roots: 1, released: true });
      await expectStableCanvas(page, before);
      expect(fixture.configLoads).toBe(loads);
      expect(writes).toEqual(['POST', 'PUT']);
      expect(fixture.manifests).toHaveLength(1);
      expect(fixture.saves).toHaveLength(1);
      expect(fixture.revision).toBe(2);
      const save = fixture.saves[0];
      expect(save.config.config.config.mapState).toMatchObject(camera);
      expect(save.config.datasets[0].data.allData).toEqual(landmarks);
      expect(fixture.operationState(save.operationId)).toBe('PUBLISHED');
      expect(fixture.previews.manifests).toHaveLength(1);
      expect(fixture.previews.attempts).toBe(1);
      const { bytes, manifest, receipt } = fixture.previews.uploads[0];
      expect(manifest).toMatchObject({ saveOperationId: save.operationId, configChecksum: fixture.manifests[0].contentHash,
        revision: 2, captureMethod: 'canvas-composite', sizeBytes: bytes.length });
      expect(receipt.imageChecksum).toBe(manifest.imageChecksum);
      expect(fixture.unexpectedWrites).toEqual([]);
      expect(fixture.errors).toEqual([]);

      await info.attach('preview-' + width + '.png', { body: bytes, contentType: 'image/png' });
      const image = await inspectPng(page, bytes);
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      await info.attach('render-' + width + '.json', {
        body: JSON.stringify({ before, render, writes, sha256, image }, null, 2), contentType: 'application/json',
      });
      if (desktop) {
        const changed = await mapPixelDifference(page, desktop.bytes, bytes);
        await info.attach('comparison.json', { body: JSON.stringify({ identical: desktop.bytes.equals(bytes), changed }), contentType: 'application/json' });
        // Allow one antialiasing rim per marker at DPR 2, never a translated layer.
        expect(changed).toBeLessThanOrEqual(50 * landmarks.length);
        for (const [i, marker] of image.markers.entries()) {
          const reference = desktop.markers[i];
          expect(Math.hypot(reference.x - marker.x, reference.y - marker.y), marker.name).toBeLessThanOrEqual(0.75);
          expect(Math.abs(marker.count - reference.count) / reference.count, marker.name).toBeLessThanOrEqual(0.15);
        }
      } else desktop = { bytes, markers: image.markers };
    } finally { await context.close(); }
  }
});

for (const edit of [false, true]) test(`a confirmed save ${edit ? 'rejects a frame mutated by a later unsaved edit' : 'finishes its independent frame'} after returning to the project list`, async ({ page, browserName }, info) => {
  test.skip(browserName !== 'chromium', 'Mobile layout and controlled font readiness in Chromium.');
  await page.setViewportSize({ width: 390, height: 844 });
  const seed = seedConfig(1);
  seed.datasets[0].data.allData = landmarks;
  seed.config.visState.layers[0].config.visConfig.radius = 26;
  const fixture = await openMap(page, { seed });
  await openLayers(page);
  const host = page.locator('[data-maono-desktop-preview]');
  const preview = page.locator('.mm-project-card__preview');
  const creating = preview.getByText('Criando nova prévia…', { exact: true });
  const imageReads: string[] = [];
  if (!edit) {
    // The fixture starts with a saved JSON but no PNG. Model the previous
    // artifact on the list and pending reads only. Real upload, receipt,
    // READY status and PNG transport stay with the panel fixture.
    const thumbnail = `/api/projects/${PROJECT_SLUG}/thumbnail`;
    const pending = () => ({
      configRevision: fixture.revision, thumbnailRevision: 1, artifactId: 'previous-frame',
      thumbnailStatus: 'PENDING', jobState: 'WAITING_CAPTURE',
    });
    await page.route('**/api/projects', route => route.fulfill({ json: { ok: true, projects: [{
      id: 1, slug: PROJECT_SLUG, name: PROJECT_NAME, organizationId: 1, accessLevel: 'owner', ...pending(),
    }] } }));
    await page.route(`**${thumbnail}/status`, route => fixture.previews.uploads.length
      ? route.fallback() : route.fulfill({ json: { ok: true, ...pending() } }));
    page.on('request', request => {
      const url = new URL(request.url());
      if (request.method() === 'GET' && url.pathname === thumbnail) imageReads.push(url.search);
    });
  }

  // Hold the frame before its first pixel copy. A delayed upload alone would
  // only exercise the path where the PNG was already frozen before navigation.
  const fonts = await page.evaluateHandle(() => {
    const set = document.fonts;
    const ready = set.ready;
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const held = () => Boolean(document.querySelector('[data-maono-desktop-preview]'));
    let waiting = false;
    let encodes = 0;
    const encode = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function (...args: Parameters<typeof encode>) {
      if (held() && this.width === 960 && this.height === 540) encodes++;
      return encode.apply(this, args);
    };
    Object.defineProperty(set, 'status', { configurable: true, get: () => held() ? 'loading' : 'loaded' });
    Object.defineProperty(set, 'ready', { configurable: true, get() {
      if (!held()) return ready;
      waiting = true;
      return gate.then(() => ready);
    } });
    return {
      waiting: () => waiting,
      release() {
        Reflect.deleteProperty(set, 'status');
        Reflect.deleteProperty(set, 'ready');
        release();
      },
      finish() {
        HTMLCanvasElement.prototype.toBlob = encode;
        return encodes;
      },
    };
  });
  let releaseUpload: (() => void) | undefined;
  try {
    await panel(page).locator('[data-panel-save-proxy="primary"]').click();
    await expect(panel(page).locator('[data-panel-save-action]')).toHaveAttribute('data-save-state', 'saved');
    await expect.poll(() => fonts.evaluate(gate => gate.waiting())).toBe(true);
    const progress = panel(page).locator('.maono-layer-panel__preview-status');
    await expect(progress).toHaveText('Preparando prévia…');
    if (edit) {
      // Kepler can mutate an existing layer instance in place. A pending
      // render that may now hide all saved markers must fail closed.
      await rows(page).first().getByRole('button', { name: /^Ocultar / }).click();
      await expect(rows(page).first().getByRole('button', { name: /^Mostrar / })).toBeVisible();
      await expect(panel(page).locator('[data-panel-save-action]')).toHaveAttribute('data-save-state', 'idle');
      await expect(progress).toHaveCount(0);
      page.once('dialog', dialog => dialog.type() === 'confirm' && dialog.message().includes('sair sem salvar')
        ? dialog.accept() : dialog.dismiss());
    }
    await rail(page).getByRole('link', { name: 'Voltar ao início' }).click();
    await page.waitForURL('**/projects');
    await expect(page.locator('#root .maono-kepler-viewport')).toHaveCount(0);
    await expect(host).toHaveCount(1);
    expect(fixture.previews.attempts).toBe(0);
    if (!edit) releaseUpload = fixture.previews.holdNextUpload();
  } finally {
    await fonts.evaluate(gate => gate.release());
  }
  if (releaseUpload) {
    try {
      await expect(creating).toBeVisible();
      await expect(preview.locator('.mm-skeleton-fill')).toBeVisible();
      await expect(preview).toHaveAttribute('aria-busy', 'true');
      await expect(preview.locator('img, .mm-project-card__preview-notice.is-failed')).toHaveCount(0);
      expect(imageReads).toEqual([]);
      await info.attach('creating-after-navigation.png', { body: await preview.screenshot(), contentType: 'image/png' });
    } finally { releaseUpload(); }
  }
  await expect(host).toHaveCount(0);
  const encodes = await fonts.evaluate(gate => gate.finish());
  await fonts.dispose();
  expect(fixture.saves).toHaveLength(1);
  expect(fixture.operationState(fixture.saves[0].operationId)).toBe('PUBLISHED');
  if (edit) {
    // Check the encoding boundary as well as transport, so a PNG still
    // being staged in IndexedDB cannot give this test a false success.
    expect(encodes).toBe(0);
    expect(fixture.previews.manifests).toHaveLength(0);
    expect(fixture.previews.attempts).toBe(0);
    expect(fixture.previews.uploads).toHaveLength(0);
    expect(fixture.unexpectedWrites).toEqual([]);
    expect(fixture.errors).toEqual([]);
    return;
  }
  expect(encodes).toBe(1);
  await expect.poll(() => fixture.previews.uploads.length, { timeout: 20_000 }).toBe(1);
  expect(fixture.previews.attempts).toBe(1);
  const { bytes, manifest } = fixture.previews.uploads[0];
  expect(manifest).toMatchObject({ saveOperationId: fixture.saves[0].operationId,
    configChecksum: fixture.manifests[0].contentHash, revision: 2, captureMethod: 'canvas-composite' });
  await inspectPng(page, bytes);
  const query = `?v=2&artifactId=${encodeURIComponent(fixture.previews.uploads[0].receipt.artifactId)}`;
  await expect(preview.locator('img.is-loaded')).toHaveAttribute('src', `/api/projects/${PROJECT_SLUG}/thumbnail${query}`, { timeout: 15_000 });
  await expect(preview).toHaveAttribute('aria-busy', 'false');
  await expect(creating).toHaveCount(0);
  await expect(preview.locator('.mm-project-card__preview-notice.is-failed')).toHaveCount(0);
  expect(imageReads).toEqual([query]);
  await info.attach('ready-after-navigation.png', { body: await preview.screenshot(), contentType: 'image/png' });
  await info.attach('after-navigation.png', { body: bytes, contentType: 'image/png' });
  expect(fixture.unexpectedWrites).toEqual([]);
  expect(fixture.errors).toEqual([]);
});

test('losing the preview WebGL context preserves the save and a subsequent save renders a valid PNG', async ({ page, browserName }, info) => {
  test.skip(browserName !== 'chromium', 'Controlled WebGL loss in the Chromium renderer.');
  const seed = seedConfig(1);
  seed.datasets[0].data.allData = landmarks;
  seed.config.visState.layers[0].config.visConfig.radius = 26;
  const fixture = await openMap(page, { seed });
  await openLayers(page);
  const before = await canvasGeometry(page, true);
  const loads = fixture.configLoads;
  const host = page.locator('[data-maono-desktop-preview]');
  const footer = panel(page).locator('[data-panel-save-action]');
  const save = footer.locator('[data-panel-save-proxy="primary"]');
  await expect(host).toHaveCount(0);

  // Only the first offscreen basemap loses its real context. Do not replace
  // WebGL methods, simulate a save result or touch the interactive contexts.
  const failure = await page.evaluateHandle(() => {
    const editor = document.querySelector('#root .maono-kepler-viewport')!;
    const state = { injected: false, lost: false, editorLosses: 0 };
    editor.addEventListener('webglcontextlost', () => state.editorLosses++, true);
    const observer = new MutationObserver(() => {
      const root = document.querySelector('[data-maono-desktop-preview]');
      const canvas = root?.querySelector<HTMLCanvasElement>('canvas.maplibregl-canvas, canvas.mapboxgl-canvas');
      if (!canvas || editor.contains(canvas)) return;
      const gl = canvas.getContext('webgl2') ?? canvas.getContext('webgl');
      if (!gl || gl.isContextLost()) return;
      const extension = gl.getExtension('WEBGL_lose_context');
      if (!extension) throw new Error('WEBGL_lose_context unavailable in the preview');
      observer.disconnect();
      canvas.addEventListener('webglcontextlost', () => { state.lost = true; }, { once: true });
      extension.loseContext();
      state.injected = true;
      state.lost = gl.isContextLost();
    });
    observer.observe(document.body, { childList: true, subtree: true });
    return state;
  });

  await save.click();
  await expect.poll(() => failure.jsonValue()).toEqual({ injected: true, lost: true, editorLosses: 0 });
  await expect(footer).toHaveAttribute('data-save-state', 'saved');
  await expect(footer).toHaveAttribute('data-preview-state', 'WAITING_CAPTURE', { timeout: 16_000 });
  await expect(footer.locator('.maono-layer-panel__preview-status')).toHaveText('Prévia indisponível.');
  await expect(host).toHaveCount(0);
  await expect(save).toBeEnabled();
  await expect(page.locator('[data-maono-save-notice="error"]')).toHaveCount(0);
  expect(fixture.saves).toHaveLength(1);
  expect(fixture.operationState(fixture.saves[0].operationId)).toBe('PUBLISHED');
  expect(fixture.revision).toBe(2);
  expect(fixture.previews.manifests).toHaveLength(0);
  expect(fixture.previews.attempts).toBe(0);
  expect(fixture.previews.uploads).toHaveLength(0);
  await ready(page);
  await expectStableCanvas(page, before);

  await save.click();
  await expect.poll(() => fixture.previews.uploads.length, { timeout: 25_000 }).toBe(1);
  await expect(footer).toHaveAttribute('data-save-state', 'saved');
  await expect(footer).toHaveAttribute('data-preview-state', 'READY');
  await expect(footer.locator('.maono-layer-panel__preview-status')).toHaveCount(0);
  await expect(host).toHaveCount(0);
  expect(fixture.saves.map(s => s.expectedConfigRevision)).toEqual([1, 2]);
  expect(fixture.revision).toBe(3);
  expect(fixture.previews.manifests).toHaveLength(1);
  expect(fixture.previews.attempts).toBe(1);
  const { bytes, manifest } = fixture.previews.uploads[0];
  expect(manifest).toMatchObject({ saveOperationId: fixture.saves[1].operationId,
    configChecksum: fixture.manifests[1].contentHash, revision: 3, captureMethod: 'canvas-composite' });
  expect(manifest.saveOperationId).not.toBe(fixture.saves[0].operationId);
  await info.attach('after-context-loss.png', { body: bytes, contentType: 'image/png' });
  await inspectPng(page, bytes);
  await expectStableCanvas(page, before);
  expect((await failure.jsonValue()).editorLosses).toBe(0);
  await failure.dispose();
  expect(fixture.configLoads).toBe(loads);
  expect(fixture.unexpectedWrites).toEqual([]);
  expect(fixture.errors).toEqual([]);
});
