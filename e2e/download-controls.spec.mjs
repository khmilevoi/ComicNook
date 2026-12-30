import { expect, test } from './fixtures.mjs';

test.use({
  serviceWorkers: 'allow',
  launchOptions: { args: ['--disable-blink-features=BackgroundFetch', '--disable-partial-raster'] },
});

async function snapshot(page, dialog, name) {
  await page.mouse.move(0, 0);
  await dialog.evaluate(async (element) => {
    await document.fonts.ready;
    await Promise.all([...element.querySelectorAll('img')].map((image) => image.decode()));
    element.scrollTop = 0;
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  await expect(dialog).toHaveScreenshot(name + '.png');
}

test('Шапка загрузок, пауза арок, возобновление и сохранение выбора', async ({
  page,
  context,
  origin,
}) => {
  const books = [{ id: 'orbit', title: 'Орбита', pages: 3, arc: { id: 'space', title: 'Космос' } }];
  await context.route(origin + '/library/index.json', (route) => route.fulfill({ json: books }));
  // Общая фикстура отдаёт PNG. Автозагрузка проверяет формат файла до записи в IndexedDB.
  const pages = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    return ['#184360', '#8a283a', '#155046'].map((color) => {
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      return canvas.toDataURL('image/jpeg').split(',')[1];
    });
  });
  for (const [index, image] of pages.entries()) {
    await context.route(origin + '/library/orbit/' + (index + 1) + '.jpg', (route) =>
      route.fulfill({ contentType: 'image/jpeg', body: Buffer.from(image, 'base64') }),
    );
  }
  await context.route(origin + '/api/progress', (route) => route.fulfill({ json: [] }));
  const key = 'panel-arcs-paused-v1';
  await page.goto('/');
  await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');
  await expect(page.getByRole('button', { name: 'Арки', exact: true })).toBeVisible();
  const trigger = page.locator('#openDownloads');
  const dialog = page.getByRole('dialog', { name: 'Загрузки', exact: true });
  const close = dialog.getByRole('button', { name: 'Закрыть' });
  const controls = dialog.locator('.smart');
  const pause = controls.getByRole('button', { name: 'Приостановить' });
  const resume = controls.getByRole('button', { name: 'Возобновить' });
  const status = dialog.locator('#smartStatus');
  const saved = () => page.evaluate((key) => localStorage.getItem(key), key);
  await trigger.click();
  await expect(dialog.getByRole('heading', { name: 'Загрузки' })).toBeVisible();
  await expect(close).toBeFocused();
  await expect(controls.getByRole('button')).toHaveCount(0);
  await expect(status).toBeEmpty();
  await close.click();
  await expect(trigger).toBeFocused();

  // Запускаем очередь и останавливаем до первого запроса, без открытия читалки.
  await page.evaluate(() => {
    window.PanelArcs.start('local:imported-space', 'smart');
    window.PanelSmart.pause();
  });
  await trigger.click();
  await expect(close).toBeFocused();
  await expect(status).toHaveText('Загрузка арок приостановлена.');
  await expect(resume).toBeVisible();
  await expect(pause).toBeHidden();
  await expect(dialog.locator('#downloadHint')).toBeVisible();
  await snapshot(page, dialog, 'smart-paused');

  await resume.click();
  await expect(pause).toBeVisible();
  await expect(resume).toBeHidden();
  expect(await saved()).toBe('0');
  await expect(dialog.locator('#downloadList')).toContainText('Авто · Скачано · 3 стр.');
  await expect(status).toHaveText('Очередь арок обновлена.');
  await snapshot(page, dialog, 'smart-complete');
  await pause.click();
  await expect(status).toHaveText('Загрузка арок приостановлена.');
  expect(await saved()).toBe('1');
  await dialog.evaluate((element) => { element.scrollTop = element.scrollHeight; });
  await expect(close).toBeInViewport();
  const scroll = await dialog.evaluate((element) => element.scrollTop);
  if (test.info().project.name === 'landscape') expect(scroll).toBeGreaterThan(0);
  await close.focus();
  await page.evaluate(() => window.PanelDownloads.refreshPanel());
  await expect(close).toBeFocused();
  await expect(dialog).toHaveJSProperty('scrollTop', scroll);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
  await page.reload();
  await trigger.click();
  await expect(close).toBeFocused();
  await expect(resume).toBeVisible();
  await expect(status).toHaveText('Загрузка арок приостановлена.');
  await close.click();
  await expect(trigger).toBeFocused();
});
