import { expect, test, type Page } from '@playwright/test';
import { installPanelFixture, openLayers, panel, rail, ready, saveMap, seedConfig } from './fixtures/map-panel-minimal';

const group = (page: Page) => page.locator('#maono-basemap-panel [role="radiogroup"]');
const option = (page: Page, id: string) => group(page).locator(`[data-basemap-id="${id}"]`);
const openChooser = (page: Page) => rail(page).getByRole('button', { name: 'Mapa base', exact: true }).tap();
const style = (color: string) => ({
  version: 8, sources: {}, layers: [{ id: 'background', type: 'background', paint: { 'background-color': color } }],
});

// A selected radio alone cannot prove that the renderer consumed the requested style.
async function pixel(page: Page) {
  return page.locator('#root .maono-kepler-viewport :is(.mapboxgl-canvas,.maplibregl-canvas)').first()
    .evaluate((canvas: HTMLCanvasElement) => {
      const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
      if (!gl || gl.isContextLost()) return [];
      const rgba = new Uint8Array(4);
      gl.readPixels(22, 22, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
      return Array.from(rgba);
    });
}

test.describe('basemap recovery', () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

  test('a pending choice prevents saving the previous background from the layers panel', async ({ page }) => {
    const seed = seedConfig(1);
    seed.config.mapStyle.styleType = 'dark-matter';
    const fixture = await installPanelFixture(page, { seed });
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    await page.route(url => url.hostname === 'api.mapbox.com' && url.pathname.startsWith('/styles/v1/'), async route => {
      await held;
      await route.fulfill({ json: style('#468261') });
    });
    await page.goto(fixture.path + '?maonoLayoutDebug=1&maonoEngineDebug=1');
    await ready(page);
    await openChooser(page);
    const button = panel(page).locator('[data-panel-save-proxy="primary"]');
    try {
      await option(page, 'satellite').tap();
      await expect(group(page)).toHaveAttribute('aria-busy', 'true');
      await openLayers(page);
      await expect(button).toBeDisabled();
      await expect(button).toHaveText('Aguarde o mapa-base…');
      expect(fixture.manifests).toHaveLength(0);
    } finally { release(); }
    await expect(button).toBeEnabled();
    const saved = await saveMap(page, fixture);
    expect(saved.config.config.config.mapStyle.styleType).toBe('satellite');
    expect(fixture.saves).toHaveLength(1);
    expect(fixture.unexpectedWrites).toEqual([]);
  });

  test('failed style keeps the visible and saved map, same option retries after an interruption', async ({ page }, testInfo) => {
    const seed = seedConfig(1);
    seed.config.mapStyle.styleType = 'dark-matter';
    const fixture = await installPanelFixture(page, { seed });
    let attempts = 0;
    await page.route(url => url.hostname === 'basemaps.cartocdn.com', route => route.fulfill({ json: style('#212d40') }));
    await page.route(url => url.hostname === 'api.mapbox.com' && url.pathname.startsWith('/styles/v1/'), route => {
      attempts++;
      if (attempts === 1) return route.fulfill({ status: 503, json: { message: 'simulated' } });
      if (attempts === 2) return route.abort('failed');
      return route.fulfill({ json: style('#468261') });
    });
    await page.goto(fixture.path + '?maonoLayoutDebug=1&maonoEngineDebug=1');
    await ready(page);
    await openChooser(page);
    await expect.poll(() => pixel(page)).toEqual([33, 45, 64, 255]);
    await option(page, 'satellite').tap();
    const alert = page.locator('#maono-basemap-panel [role=alert]');
    await expect(alert).toBeVisible();
    const tools = await page.locator('.maono-map-overlay__buttons').boundingBox();
    const errorBox = await alert.boundingBox();
    expect(errorBox!.y + errorBox!.height).toBeLessThanOrEqual(tools!.y);
    await expect(option(page, 'dark-matter')).toHaveAttribute('aria-checked', 'true');
    await expect(group(page)).toHaveAttribute('aria-busy', 'false');
    expect(await pixel(page)).toEqual([33, 45, 64, 255]);
    expect(attempts).toBe(1);
    await testInfo.attach('selection-failure', { body: await page.screenshot(), contentType: 'image/png' });
    await openLayers(page);
    const original = await saveMap(page, fixture);
    expect(original.config.config.config.mapStyle.styleType).toBe('dark-matter');
    await expect.poll(() => fixture.previews.uploads.length, { timeout: 20_000 }).toBe(1);
    await openChooser(page);
    await option(page, 'satellite').tap();
    await expect.poll(() => attempts).toBe(2);
    await expect(alert).toBeVisible();
    await expect(option(page, 'dark-matter')).toHaveAttribute('aria-checked', 'true');
    await alert.getByRole('button', { name: /Tentar novamente/i }).tap();
    await expect(option(page, 'satellite')).toHaveAttribute('aria-checked', 'true');
    await expect(alert).toHaveCount(0);
    await expect.poll(() => pixel(page)).toEqual([70, 130, 97, 255]);
    await testInfo.attach('selection-recovered', { body: await page.screenshot(), contentType: 'image/png' });
    expect(attempts).toBe(3);
    await openLayers(page);
    const recovered = await saveMap(page, fixture);
    expect(recovered.config.config.config.mapStyle.styleType).toBe('satellite');
    await expect.poll(() => fixture.previews.uploads.length, { timeout: 20_000 }).toBe(2);
    expect(fixture.previews.uploads[1].manifest.saveOperationId).toBe(recovered.operationId);
    expect(fixture.unexpectedWrites).toEqual([]);
  });

  test('a late style cannot replace the latest choice in a read-only map', async ({ page }) => {
    const seed = seedConfig(1);
    seed.config.mapStyle.styleType = 'dark-matter';
    const fixture = await installPanelFixture(page, { seed, viewer: true });
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    let requests = 0;
    await page.route(url => url.hostname === 'api.mapbox.com' && url.pathname.startsWith('/styles/v1/'), async route => {
      requests++;
      const first = requests === 1;
      if (first) await held;
      await route.fulfill({ json: style(first ? '#468261' : '#f0ead0') });
    });
    await page.goto(fixture.path + '?maonoLayoutDebug=1&maonoEngineDebug=1');
    await ready(page);
    await openChooser(page);
    try {
      await option(page, 'satellite').tap();
      await expect.poll(() => requests).toBe(1);
      await expect(group(page)).toHaveAttribute('aria-busy', 'true');
      await expect(option(page, 'dark-matter')).toHaveAttribute('aria-checked', 'true');
      await option(page, 'light').tap();
      await expect(option(page, 'light')).toHaveAttribute('aria-checked', 'true');
    } finally { release(); }
    await expect(group(page)).toHaveAttribute('aria-busy', 'false');
    await expect.poll(() => pixel(page)).toEqual([240, 234, 208, 255]);
    await expect(option(page, 'light')).toHaveAttribute('aria-checked', 'true');
    await expect(page.locator('#maono-basemap-panel')).toContainText('somente para esta sessão');
    expect(fixture.saves).toHaveLength(0);
    expect(fixture.unexpectedWrites).toEqual([]);
  });
});
