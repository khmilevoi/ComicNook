import { createHash } from 'node:crypto';
import { expect, test } from './fixtures.mjs';

test.use({
  serviceWorkers: 'allow',
  launchOptions: { args: ['--disable-blink-features=BackgroundFetch'] },
});

test('Скачанные кадры доступны после перезагрузки без сети', async ({ page, context, origin }) => {
  const jpeg = Buffer.from(
    await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = 400;
      canvas.height = 600;
      return canvas.toDataURL('image/jpeg').split(',')[1];
    }),
    'base64',
  );
  const sha256 = createHash('sha256').update(jpeg).digest('hex');
  const requests = [];
  await context.route(
    (url) => url.origin === origin && /^\/library\/orbit\/\d+\.jpg$/.test(url.pathname),
    (route) => route.fulfill({ contentType: 'image/jpeg', body: jpeg }),
  );
  await context.route(origin + '/api/jev/panels', (route) => {
    const req = route.request();
    requests.push([
      req.postDataJSON(),
      req.headers()['x-panel-sha256'],
      req.headers()['x-panel-background'],
    ]);
    return route.fulfill({
      json: {
        version: 'jev-1.16.0:layout-2',
        sha256,
        panels: [
          { x: 0, y: 0, w: 1, h: 0.5 },
          { x: 0, y: 0.5, w: 1, h: 0.5 },
        ],
      },
    });
  });
  await page.goto('/');
  await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');
  await page.evaluate(() => localStorage.setItem('panel.readingMode', 'panels'));
  await page.locator('[data-mode="volumes"]').click();
  await page.getByRole('button', { name: 'Действия · Орбита' }).click();
  await page.getByRole('button', { name: 'Скачать книгу · Орбита' }).click();
  await expect(page.locator('#downloadList')).toContainText('Кадры 8/8', { timeout: 15000 });
  expect(requests).toEqual(
    Array.from({ length: 8 }, (_, i) => [{ id: 'orbit', page: i + 1 }, sha256, '1']),
  );
  await context.setOffline(true);
  await page.reload();
  await page.locator('#openDownloads').click();
  await expect(page.locator('#downloadList')).toContainText('Кадры 8/8');
  await page.getByRole('link', { name: 'Читать · Орбита' }).click();
  await expect(page.locator('#nextPage')).toHaveAttribute('aria-label', 'Первый кадр');
  await page.locator('#nextPage').click();
  await expect(page.locator('#frameStatus')).toHaveText('Кадр 1 из 2');
  expect(requests).toHaveLength(8);
});
