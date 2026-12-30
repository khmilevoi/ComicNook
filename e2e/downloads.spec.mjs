import { books, expect, test } from './fixtures.mjs';

// Exercise the tab download path. The full Chrome test covers Background Fetch.
test.use({
  serviceWorkers: 'allow',
  // Rasterize the entire tile after progress updates so the trash icon's
  // antialiased edge does not depend on the previously painted frame.
  launchOptions: { args: ['--disable-blink-features=BackgroundFetch', '--disable-partial-raster'] },
});

async function savedPages(page) {
  return page.evaluate(async () => {
    const read = (request) =>
      new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
    const db = await read(indexedDB.open('panel-offline-v1'));
    try {
      const tx = db.transaction(['pages', 'metadata']);
      const pages = tx.objectStore('pages');
      const [keys, images, library] = await Promise.all([
        read(pages.getAllKeys()),
        read(pages.getAll()),
        read(tx.objectStore('metadata').get('library')),
      ]);
      // IndexedDB сортирует ключи. Реальный порядок записи хранит Map в той же транзакции.
      const order = [...library.sizes.keys()];
      if (order.length !== keys.length || keys.some((key, index) => order[index] !== key)) {
        throw Error('Страницы сохранены не по порядку');
      }
      return Promise.all(
        images.map(async (image, i) => ({
          key: keys[i],
          hash: Array.from(
            new Uint8Array(await crypto.subtle.digest('SHA-256', await image.arrayBuffer())),
          ),
        })),
      );
    } finally {
      db.close();
    }
  });
}

async function panelSnapshot(page, name) {
  const dialog = page.locator('#downloads');
  await dialog.locator('.savedBook img').evaluate((image) => image.decode());
  await page.evaluate(() => document.fonts.ready.then(() => true));
  // Show the controls in the short landscape viewport.
  await dialog.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await expect(dialog).toHaveScreenshot(name + '.png');
}

async function openBook({ page, context, origin }, intercept) {
  const count = books.find((book) => book.id === 'orbit').pages;
  const numbers = Array.from({ length: count }, (_, i) => i + 1);
  const images = await page.evaluate((numbers) => {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    return numbers.map((n) => {
      ctx.fillStyle = 'hsl(' + n * 40 + ' 75% 40%)';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      return canvas.toDataURL('image/jpeg').split(',')[1];
    });
  }, numbers);

  const requests = [];
  const isPage = (url) =>
    url.origin === origin && /^\/library\/orbit\/\d+\.jpg$/.test(url.pathname);
  await context.route(isPage, async (route) => {
    const n = Number(new URL(route.request().url()).pathname.match(/(\d+)\.jpg$/)[1]);
    requests.push(n);
    if (await intercept(n, requests.length)) return route.fulfill({ status: 404 });
    await route.fulfill({
      contentType: 'image/jpeg',
      headers: { 'Cache-Control': 'no-store' },
      body: Buffer.from(images[n - 1], 'base64'),
    });
  });

  await page.goto('/');
  await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');
  await page.locator('[data-mode="volumes"]').click();
  await page.getByRole('button', { name: 'Действия · Орбита' }).click();
  await page.getByRole('button', { name: 'Скачать книгу · Орбита' }).click();
  return { count, numbers, requests };
}

test('Пауза, перезагрузка и продолжение без повтора сохранённых страниц', async ({
  page,
  context,
  origin,
}) => {
  const first = Promise.withResolvers();
  const release = Promise.withResolvers();
  let initial = true;
  const resumed = Promise.withResolvers();
  const nextPage = Promise.withResolvers();
  const { count, numbers, requests } = await openBook({ page, context, origin }, async (n) => {
    if (n === 1) await first.promise;
    if (n === 3 && initial) await release.promise;
    if (n === 5 && !initial) await resumed.promise;
    if (n === 6) await nextPage.promise;
  });
  const list = page.locator('#downloadList');
  const resume = list.getByRole('button', { name: 'Продолжить' });
  try {
    // Вторая страница отвечает раньше первой. До записи первой окно не расширяется.
    await expect.poll(() => requests).toEqual([1, 2, 3]);
    expect(await savedPages(page)).toEqual([]);
    first.resolve();
    await expect.poll(() => requests).toEqual([1, 2, 3, 4, 5]);
    await expect(list).toContainText('Загрузка · 2 из ' + count + ' стр.');
    await expect(list.getByRole('progressbar')).toHaveJSProperty('value', 2);
    await panelSnapshot(page, 'downloading');
    await list.getByRole('button', { name: 'Приостановить' }).click();
    await expect(list).toContainText('Пауза · 2 из ' + count + ' стр.');
    await expect(resume).toBeEnabled();
    await panelSnapshot(page, 'paused');
  } finally {
    first.resolve();
    release.resolve();
  }
  const partial = await savedPages(page);
  expect(partial.map((entry) => entry.key)).toEqual(['orbit/1', 'orbit/2']);
  expect(partial[0].hash).not.toEqual(partial[1].hash);

  await page.reload();
  await page.locator('#openDownloads').click();
  await expect(list).toContainText('Пауза · 2 из ' + count + ' стр.');
  await expect(resume).toBeEnabled();
  expect(await savedPages(page)).toEqual(partial);
  expect(requests).toEqual([1, 2, 3, 4, 5]);
  initial = false;
  try {
    await resume.click();
    await expect(list).toContainText('Загрузка · 4 из ' + count + ' стр.');
    await panelSnapshot(page, 'resumed');
    const pause = list.getByRole('button', { name: 'Приостановить' });
    await pause.focus();
    const dialog = page.locator('#downloads');
    const scrollTop = await dialog.evaluate((element) => element.scrollTop);
    if (test.info().project.name === 'landscape') expect(scrollTop).toBeGreaterThan(0);
    resumed.resolve();
    await expect(list.getByRole('progressbar')).toHaveJSProperty('value', 5);
    await expect(pause).toBeFocused();
    await expect(dialog).toHaveJSProperty('scrollTop', scrollTop);
  } finally {
    resumed.resolve();
    nextPage.resolve();
  }
  await expect(list).toContainText('Скачано · ' + count + ' стр.');
  await expect(list.getByRole('link', { name: 'Читать · Орбита' })).toBeVisible();
  expect(requests).toEqual([1, 2, 3, 4, 5, ...numbers.slice(2)]);
  const complete = await savedPages(page);
  expect(complete.map((entry) => entry.key)).toEqual(numbers.map((n) => 'orbit/' + n));
  expect(complete.slice(0, 2)).toEqual(partial);
  await expect(list.getByRole('button', { name: 'Удалить' })).toBeVisible();
  await panelSnapshot(page, 'completed');
  await page.keyboard.press('Escape');
  await expect(page.locator('#downloads')).toBeHidden();
  await expect(page.locator('#openDownloads')).toBeFocused();
});

test('Ошибка страницы, повтор, отмена удаления и подтверждение', async ({
  page,
  context,
  origin,
}) => {
  const fail = Promise.withResolvers();
  let failed = false;
  const { count, numbers, requests } = await openBook({ page, context, origin }, async (n) => {
    if (n !== 3 || failed) return false;
    failed = true;
    await fail.promise;
    return true;
  });
  try {
    await expect.poll(() => requests).toEqual([1, 2, 3, 4, 5]);
  } finally {
    fail.resolve();
  }
  const list = page.locator('#downloadList');
  await expect(list).toContainText('Ошибка · 2 из ' + count + ' стр.');
  await expect(list).toContainText('Не удалось получить страницу 3.');
  const partial = await savedPages(page);
  expect(partial.map((entry) => entry.key)).toEqual(['orbit/1', 'orbit/2']);
  const resume = list.getByRole('button', { name: 'Продолжить' });
  await expect(resume).toBeEnabled();
  await panelSnapshot(page, 'error');
  await resume.click();
  await expect(list).toContainText('Скачано · ' + count + ' стр.');
  expect(requests).toEqual([1, 2, 3, 4, 5, ...numbers.slice(2)]);

  const erase = list.getByRole('button', { name: 'Удалить' });
  const stored = await savedPages(page);
  expect(stored).toHaveLength(count);
  expect(stored.slice(0, 2)).toEqual(partial);
  for (const accept of [false, true]) {
    const prompt = page.waitForEvent('dialog');
    const click = erase.click();
    const dialog = await prompt;
    const message = dialog.message();
    if (accept) await dialog.accept();
    else await dialog.dismiss();
    await click;
    expect(message).toBe(
      'Удалить «Орбита» с этого устройства? Остальные загрузки и прогресс сохранятся.',
    );
    if (!accept) {
      await expect(erase).toBeEnabled();
      expect(await savedPages(page)).toEqual(stored);
    }
  }
  await expect(list.locator('.savedBook')).toHaveCount(0);
  await expect(page.locator('#downloadHint')).toBeVisible();
  await expect(page.locator('#downloadSpace strong')).toHaveText('Занято 0 Б');
  expect(await savedPages(page)).toEqual([]);
});

test('Открытие первой страницы с ошибкой и подтверждение повтора только для неё', async ({
  page,
  context,
  origin,
}) => {
  const posts = [];
  const release = Promise.withResolvers();
  const jpeg = await page.evaluate(
    () => document.createElement('canvas').toDataURL('image/jpeg').split(',')[1],
  );
  const state = {
    ready: [1, 2, 4, 5, 6, 8],
    pending: [],
    failed: [7, 3],
    failureReasons: { 3: 'network', 7: 'unknown' },
  };
  await context.route('**/api/translation**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === 'POST') {
      posts.push(request.postDataJSON());
      return route.fulfill({ status: 202, json: { status: 'pending' } });
    }
    if (url.pathname.endsWith('/layout')) return route.fulfill({ status: 404 });
    if (url.pathname.endsWith('.jpg')) {
      await release.promise;
      return route.fulfill({ contentType: 'image/jpeg', body: Buffer.from(jpeg, 'base64') });
    }
    return route.fulfill({ json: url.searchParams.has('ids') ? { orbit: state } : state });
  });
  const list = page.locator('#downloadList');
  try {
    await openBook({ page, context, origin }, () => false);
    await expect(list).toContainText('Скачано · 8 стр.');
    await expect(list).toContainText('На устройстве RU 0/8 · На плате RU 6/8');
    await expect(list).toContainText('Ошибка перевода на стр. 3, 7');
    await expect(list).toContainText('Стр. 3 — Сбой связи с сервисом перевода');
    await expect(list).not.toContainText('unknown');
  } finally {
    release.resolve();
  }
  await expect(list).toContainText('На устройстве RU 6/8 · На плате RU 6/8');
  await list.getByRole('link', { name: 'Открыть стр. 3' }).click();
  await expect(page).toHaveURL('/#read/orbit/3');
  await expect(page.locator('#pageImage')).toHaveAccessibleName('Орбита · Страница 3');
  const retry = page.getByRole('button', { name: 'Повторить перевод' });
  await expect(retry).toBeVisible();
  expect(posts).toEqual([]);
  page.once('dialog', (dialog) => dialog.dismiss());
  await retry.click();
  expect(posts).toEqual([]);
  page.once('dialog', (dialog) => dialog.accept());
  await retry.click();
  await expect.poll(() => posts).toEqual([{ id: 'orbit', page: 3, retry: true }]);
  await expect(page.locator('#translatePage')).toHaveAccessibleName('Перевод готовится');
});

test('Остановка и возобновление перевода книги без удаления оригиналов', async ({
  page,
  context,
  origin,
}) => {
  let paused = false;
  const changes = [];
  await context.route('**/api/translation**', async (route) => {
    const request = route.request();
    if (request.method() === 'POST') {
      const body = request.postDataJSON();
      changes.push(body);
      paused = body.paused;
    }
    const state = { ready: [], pending: [1, 2], failed: [], paused };
    await route.fulfill({ json: request.url().includes('?ids=') ? { orbit: state } : state });
  });
  const { count } = await openBook({ page, context, origin }, () => false);
  const list = page.locator('#downloadList');
  await expect(list).toContainText('Скачано · ' + count + ' стр.');
  const original = await savedPages(page);
  expect(original).toHaveLength(count);
  const stop = list.getByRole('button', { name: 'Остановить перевод' });
  const resume = list.getByRole('button', { name: 'Возобновить перевод' });
  page.once('dialog', (dialog) => dialog.dismiss());
  await stop.click();
  expect(changes).toEqual([]);
  page.once('dialog', (dialog) => dialog.accept());
  await stop.click();
  await expect(list).toContainText('Перевод остановлен');
  expect(changes).toEqual([{ id: 'orbit', paused: true }]);
  await page.reload();
  await page.locator('#openDownloads').click();
  await expect(resume).toBeEnabled();
  page.once('dialog', (dialog) => dialog.accept());
  await resume.click();
  await expect(list).toContainText('Готовим перевод');
  expect(changes).toEqual([
    { id: 'orbit', paused: true },
    { id: 'orbit', paused: false },
  ]);
  expect(await savedPages(page)).toEqual(original);
});
