// e2e/smoke-portal/s313-site-icon.spec.ts — the site icon answers 200 with an image (icon.ts). Signed out, read-only.
import { expect, test } from '@playwright/test';
import { iconProblem, iconUrl } from './icon';

test('the site icon is served', async ({ page, request }) => {
  await page.goto('/signed-out', { waitUntil: 'domcontentloaded' });
  const url = iconUrl(await page.$$eval('link[rel~="icon"]', (links) => links.map((l) => l.getAttribute('href'))), page.url());
  const res = await request.get(url, { maxRedirects: 0 });
  expect(iconProblem(res.status(), res.headers()['content-type']), url).toBeNull();
});
