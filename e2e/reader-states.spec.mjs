import { expect, test } from './fixtures.mjs';

test.use({ launchOptions: { args: ['--disable-partial-raster'] } });

async function shot(page, name) {
  // В состояниях загрузки и ошибки у текущей страницы ещё нет декодированного изображения.
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  await expect(page).toHaveScreenshot(name + '.png');
}

async function loaded(page, n) {
  await expect(page.locator('#reader')).toHaveAttribute('data-page', String(n));
  await expect(page.locator('#pageImage')).toHaveAttribute('alt', 'Орбита · Страница ' + n);
  await expect(page.locator('#pageImage')).toHaveJSProperty('naturalWidth', 800);
  await expect(page.locator('#paper')).not.toHaveClass(/\bloading\b/);
  await expect(page.locator('#folio')).toHaveText(n + ' / 8');
  await expect(page.locator('#seek')).toHaveValue(String(n));
  await expect(page).toHaveURL('/#read/orbit/' + n);
}

test('Ползунок, отмена и подтверждение номера, полный экран и последняя страница', async ({ page }) => {
  await page.goto('/#read/orbit/2');
  await loaded(page, 2);
  await expect(page.locator('#readerTitle')).toHaveText('Орбита');
  await expect(page.locator('#readerChapters')).toBeHidden();
  const seek = page.getByRole('slider', { name: 'Выбрать страницу' });
  // До отпускания ползунка меняется только счётчик.
  const { x, y, width, height } = await seek.boundingBox();
  await page.mouse.move(x + width * 0.7, y + height / 2);
  await page.mouse.down();
  const candidate = Number(await seek.inputValue());
  expect(candidate).toBeGreaterThan(2);
  await expect(page.locator('#folio')).toHaveText(candidate + ' / 8');
  await expect(page.locator('#reader')).toHaveAttribute('data-page', '2');
  await expect(page).toHaveURL('/#read/orbit/2');
  await page.mouse.up();
  await loaded(page, candidate);
  await expect(seek).toBeFocused();
  const jump = page.getByRole('spinbutton', { name: 'Страница' });
  await page.locator('#folio').click();
  await expect(jump).toBeFocused();
  await jump.fill('4');
  await shot(page, 'jump');
  await page.locator('#cancelJump').click();
  await expect(jump).toBeHidden();
  await loaded(page, candidate);
  await page.locator('#folio').click();
  await expect(jump).toHaveValue(String(candidate));
  await jump.fill('8');
  await page.locator('#jumpForm .primary').click();
  await expect(page.locator('#paper')).toBeFocused();
  await loaded(page, 8);
  await expect(page.locator('#nextPage')).toBeDisabled();
  await shot(page, 'last');
  const expand = page.getByRole('button', { name: 'Полный экран' });
  await expand.click();
  await expect(page.locator('#reader:fullscreen')).toBeVisible();
  await expand.click();
  await expect(page.locator('#reader:fullscreen')).toHaveCount(0);
  await loaded(page, 8);
});

test('Загрузка, ошибка, повтор и переход от обзора к кадру', async ({ page }) => {
  const request = Promise.withResolvers();
  await page.route('**/library/orbit/3.jpg', async route => {
    await request.promise;
    await route.fulfill({ status: 503 });
  }, { times: 1 });
  await page.addInitScript(() => localStorage.setItem('panel.readingMode', 'panels'));
  await page.goto('/#read/orbit/3', { waitUntil: 'domcontentloaded' });
  const frame = page.locator('#frameStatus');
  const translate = page.locator('#translatePage');
  try {
    await expect(frame).toHaveAccessibleName('Загрузка страницы');
    await expect(translate).toBeDisabled();
    await shot(page, 'loading');
  } finally {
    request.resolve();
  }
  await expect(page.locator('#pageFail p')).toHaveText('Не удалось загрузить страницу');
  await expect(page.locator('#retry')).toBeVisible();
  await expect(page.locator('#savedPages')).toBeHidden();
  await expect(translate).toBeDisabled();
  await shot(page, 'error');
  await page.evaluate(() => {
    // Удерживаем ответ детектора, чтобы проверить промежуточный статус без гонки.
    globalThis.PanelAnalysis.detect = () => new Promise(resolve => {
      globalThis.finishDetection = () => resolve({
        panels: [{ x: 0, y: 0, w: 1, h: 0.7 }, { x: 0, y: 0.7, w: 1, h: 0.3 }],
        dialogues: [],
      });
    });
  });
  await page.locator('#retry').click();
  await loaded(page, 3);
  await expect(translate).toBeEnabled();
  await expect(frame).toHaveAccessibleName('Распознавание кадров');
  await shot(page, 'analysis');
  await page.evaluate(() => globalThis.finishDetection());
  await expect(frame).toBeEmpty();
  await expect(page.locator('#nextPage')).toHaveAccessibleName('Первый кадр');
  await page.locator('#nextPage').click();
  await expect(frame).toHaveText('Кадр 1 из 2');
  await expect(page.locator('#paper')).toHaveClass(/\bfocusedPanel\b/);
  await shot(page, 'panel');
});

test('Предзагрузка используется один раз, быстрый переход отменяет прежнюю страницу', async ({ page }) => {
  const requests = [];
  const next = Promise.withResolvers();
  await page.route(/\/library\/orbit\/\d+\.jpg$/, async route => {
    const n = Number(route.request().url().match(/(\d+)\.jpg$/)[1]);
    requests.push(n);
    if (n === 4) await next.promise;
    await route.continue();
  });
  await page.goto('/#read/orbit/2');
  await loaded(page, 2);
  await expect.poll(() => requests).toEqual([2, 3]);
  await page.keyboard.press('ArrowRight');
  await loaded(page, 3);
  await expect.poll(() => requests).toEqual([2, 3, 4]);
  try {
    await page.keyboard.press('ArrowRight');
    await expect(page.locator('#paper')).toHaveClass(/\bloading\b/);
    await expect(page.locator('#folio')).toHaveText('4 / 8');
    await page.keyboard.press('End');
    await loaded(page, 8);
  } finally {
    next.resolve();
  }
  await page.reload();
  await loaded(page, 8);
  expect(requests).toEqual([2, 3, 4, 8, 8]);
});

test('Ошибка перевода, повтор, смена страницы в ожидании и готовый перевод', async ({ page }) => {
  const jobs = [];
  await page.route('**/api/translation/orbit', route => route.fulfill({
    json: { ready: [3], pending: [], failed: [] },
  }));
  await page.route('**/api/translation/orbit/3.jpg', route => route.continue({
    url: new URL('/library/beacon/3.jpg', route.request().url()).href,
  }));
  await page.route('**/api/translation', route => {
    const job = route.request().postDataJSON();
    if (job.intent === 'reading') return route.fulfill({ status: 202 });
    jobs.push(job);
    return route.fulfill({ status: job.retry ? 202 : 500 });
  });
  await page.goto('/#read/orbit/2');
  await loaded(page, 2);
  const translate = page.locator('#translatePage');
  const message = page.locator('#translationStatus');
  await translate.click();
  await expect(translate).toHaveAccessibleName('Повторить перевод');
  await expect(message).toHaveText('Не удалось перевести страницу.');
  await shot(page, 'translation-error');
  page.once('dialog', dialog => dialog.accept());
  await translate.click();
  await expect(translate).toHaveAccessibleName('Перевод готовится');
  await expect(message).toHaveText('Готовим перевод…');
  await shot(page, 'translation-pending');
  expect(jobs).toEqual([{ id: 'orbit', page: 2 }, { id: 'orbit', page: 2, retry: true }]);
  await page.locator('#nextPage').click();
  await loaded(page, 3);
  await expect(message).toBeHidden();
  await expect(translate).toHaveAccessibleName('Показать перевод');
  await expect(translate).toHaveAttribute('data-state', 'ready');
  await expect(page.locator('.translatedPage')).toBeHidden();
  await translate.click();
  await expect(translate).toHaveAccessibleName('Показать оригинал');
  await expect(translate).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#pageImage')).toBeHidden();
  await expect(page.locator('.translatedPage')).toBeVisible();
  await shot(page, 'translation');
  await translate.click();
  await expect(page.locator('#pageImage')).toBeVisible();
  await expect(page.locator('.translatedPage')).toBeHidden();
  await expect(translate).toBeFocused();
});

test('Поздний перевод сохраняет ввод номера, фокус и исходные узлы страницы', async ({ page }) => {
  const image = Promise.withResolvers();
  await page.route('**/api/translation/orbit', route => route.fulfill({
    json: { ready: [2], pending: [], failed: [] },
  }));
  await page.route('**/api/translation/orbit/2.jpg', async route => {
    await image.promise;
    await route.continue({ url: new URL('/library/beacon/2.jpg', route.request().url()).href });
  });
  const requested = page.waitForRequest('**/api/translation/orbit/2.jpg');
  const jump = page.locator('#jump');
  try {
    await page.goto('/#read/orbit/2', { waitUntil: 'domcontentloaded' });
    await loaded(page, 2);
    await requested;
    await page.locator('#folio').click();
    await jump.fill('6');
    await expect(jump).toBeFocused();
    const nodes = await page.evaluateHandle(() =>
      ['paper', 'pageImage', 'pageFail', 'jump', 'seek'].map(id => document.getElementById(id)));
    image.resolve();
    await expect(page.locator('#translatePage')).toHaveAttribute('data-state', 'ready');
    await expect(jump).toBeFocused();
    await expect(jump).toHaveValue('6');
    expect(await nodes.evaluate(list => list.every(node => document.getElementById(node.id) === node))).toBe(true);
    await expect(page.locator('#paper > #pageImage + .translatedPage + #pageFail')).toHaveCount(1);
    await jump.press('Enter');
    await loaded(page, 6);
    await expect(page.locator('.translatedPage')).toHaveCount(0);
    await expect(page.locator('#paper')).toBeFocused();
  } finally {
    image.resolve();
  }
});

test.describe('Чтение с установленным сервис-воркером', () => {
  test.use({ serviceWorkers: 'allow' });

  test('Без сети несохранённый перевод не заказывается, после подключения открывается готовый', async ({ page, context }) => {
    const requests = [];
    let ready = false;
    await context.route('**/api/translation/orbit', route => {
      requests.push('status');
      return route.fulfill({ json: { ready: ready ? [2] : [], pending: [], failed: [], paused: true } });
    });
    await context.route('**/api/translation/orbit/2.jpg', route => {
      requests.push('image');
      return route.continue({ url: new URL('/library/beacon/2.jpg', route.request().url()).href });
    });
    await context.route('**/api/translation', route => {
      requests.push('queue');
      return route.abort();
    });
    await page.goto('/#read/orbit/2');
    await loaded(page, 2);
    const translate = page.locator('#translatePage');
    await expect(translate).toHaveAccessibleName('Возобновить перевод');
    await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');
    expect(await page.evaluate(() => globalThis.PanelOffline.ready)).toBe(true);
    await context.setOffline(true);
    await page.waitForFunction(() => globalThis.PanelDownloads.offline);
    const before = [...requests];
    await translate.click();
    await expect(page.locator('#translationStatus')).toHaveText('Перевод не скачан. Подключись к плате.');
    await expect(page.locator('#pageImage')).toBeVisible();
    await expect(translate).toHaveAttribute('aria-pressed', 'false');
    expect(requests).toEqual(before);
    ready = true;
    await context.setOffline(false);
    await page.waitForFunction(() => !globalThis.PanelDownloads.offline);
    await translate.click();
    await expect(page.locator('.translatedPage')).toBeVisible();
    await expect(page.locator('#translationStatus')).toBeHidden();
    expect(requests).toContain('image');
    expect(requests).not.toContain('queue');
  });
});
