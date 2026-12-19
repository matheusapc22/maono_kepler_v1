import { expect, type Page } from '@playwright/test';

// Capture only explicit sharing. Never read or change the system clipboard.
export async function captureAdminQuery(page: Page) {
  await page.evaluate(() => {
    const writes: string[] = [];
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async (url: string) => { writes.push(url); } },
    });
    Object.assign(window, { adminQueryWrites: writes });
  });
  const read = () => page.evaluate(() => (window as Window & { adminQueryWrites?: string[] }).adminQueryWrites ?? []);
  return async () => {
    expect(await read()).toEqual([]);
    const visible = page.url();
    await page.getByRole('button', { name: 'Compartilhar consulta', exact: true }).click();
    await expect.poll(read).toHaveLength(1);
    await expect(page).toHaveURL(visible);
    const link = new URL((await read())[0]);
    expect(link.origin).toBe(new URL(visible).origin);
    expect(link.pathname).toBe('/admin');
    expect(link.hash).toBe('');
    expect(link.searchParams.get('shared')).toBe('1');
    return link;
  };
}
