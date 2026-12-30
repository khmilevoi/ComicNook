import { chromium, expect, test as base } from '@playwright/test';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const book = { id: 'orbit', title: 'Орбита', pages: 3 };
const translation = { ready: [2], pending: [], failed: [] };

// Model an earlier release in memory. Change only a markup marker and the
// versioned cache name. The second release is the untouched production build.
async function serve(page, background) {
  const read = (file) => readFile(new URL('../public/' + file, import.meta.url));
  const html = (await read('index.html')).toString();
  const worker = (await read('sw.js')).toString();
  const current = worker.match(/panel-shell-[a-f0-9]{16}/)[0];
  const priorHtml = html.replace('<head>', '<head><meta name="previous-release" content="1">');
  const prior = 'panel-shell-' + createHash('sha256').update(priorHtml).digest('hex').slice(0, 16);
  const files = new Map([
    ['/manifest.webmanifest', ['application/manifest+json', await read('manifest.webmanifest')]],
    ['/library/index.json', ['application/json', JSON.stringify([book])]],
    ['/api/progress', ['application/json', '[]']],
    ['/api/translation', ['application/json', JSON.stringify({ orbit: translation })]],
    ['/api/translation/orbit', ['application/json', JSON.stringify(translation)]],
  ]);
  for (const icon of ['icon-192.png', 'icon-512.png', 'icon-maskable.png']) {
    files.set('/' + icon, ['image/png', await read(icon)]);
  }
  // Width identifies each image even if the app compresses JPEGs to WebP.
  const images = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.height = 480;
    const ctx = canvas.getContext('2d');
    return ['#276', '#522', '#253', '#225', '#825'].map((color, i) => {
      canvas.width = 320 + i;
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      return canvas.toDataURL('image/jpeg').split(',')[1];
    });
  });
  ['cover', '1', '2', '3'].forEach((name, i) => {
    files.set('/library/orbit/' + name + '.jpg', ['image/jpeg', Buffer.from(images[i], 'base64')]);
  });
  files.set('/api/translation/orbit/2.jpg', ['image/jpeg', Buffer.from(images[4], 'base64')]);
  function publish(shell, script) {
    files.set('/', ['text/html; charset=utf-8', shell]);
    files.set('/sw.js', ['text/javascript', script]);
  }
  publish(priorHtml, worker.replaceAll(current, prior));
  // Hold the JPEGs until the test observes the browser-owned job. Even on
  // fast machines Chrome cannot complete it before we capture its ID.
  const pages = Promise.withResolvers();
  const imageRequests = [];
  const sent = [];
  const server = createServer(async (req, res) => {
    const path = new URL(req.url, 'http://localhost').pathname;
    if (path.endsWith('.jpg')) imageRequests.push(req.url);
    const file = files.get(path);
    if (background && /^\/library\/orbit\/\d+\.jpg$/.test(path)) {
      await pages.promise;
      res.once('finish', () => sent.push(path));
    }
    if (path === '/api/translation/orbit/2.jpg') {
      res.setHeader('X-Panel-Dialogues', JSON.stringify([{ x: 0.1, y: 0.2, w: 0.3, h: 0.1 }]));
    }
    res.writeHead(file ? 200 : 404, {
      'Content-Type': file?.[0] ?? 'text/plain',
      'Cache-Control': 'no-store',
    });
    res.end(file?.[1]);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    origin: 'http://127.0.0.1:' + server.address().port,
    prior,
    current,
    releasePages: pages.resolve,
    imageRequests,
    sent,
    addArc() {
      const arc = { id: 'space', title: 'Космос' };
      const catalog = [
        { ...book, arc: { ...arc, order: 1 } },
        { id: 'comet', title: 'Комета', pages: 3, arc: { ...arc, order: 2 } },
      ];
      files.set('/library/index.json', ['application/json', JSON.stringify(catalog)]);
      for (const name of ['cover', '1', '2', '3']) {
        files.set('/library/comet/' + name + '.jpg', files.get('/library/orbit/' + name + '.jpg'));
      }
    },
    complete() {
      for (const n of [1, 3]) {
        files.set(
          '/api/translation/orbit/' + n + '.jpg',
          files.get('/api/translation/orbit/2.jpg'),
        );
      }
      const orbit = { ...translation, ready: [1, 2, 3] };
      files.set('/api/translation', ['application/json', JSON.stringify({ orbit })]);
    },
    repair() {
      const jpeg = Buffer.from(images[0], 'base64');
      const hash = createHash('sha256').update(jpeg).digest('hex');
      const orbit = { ...translation, ready: [1, 2, 3], revisions: { 2: hash } };
      files.set('/api/translation', ['application/json', JSON.stringify({ orbit })]);
      files.set('/api/translation/orbit/2.jpg', ['image/jpeg', jpeg]);
      imageRequests.length = 0;
      return hash;
    },
    update: () => publish(html, worker),
    async stop() {
      pages.resolve();
      if (!server.listening) return;
      const closed = once(server, 'close');
      server.close();
      server.closeAllConnections();
      await closed;
    },
  };
}

async function expectShell(page, name) {
  await expect
    .poll(() =>
      page.evaluate(async () =>
        (await caches.keys()).filter((key) => key.startsWith('panel-shell-')),
      ),
    )
    .toEqual([name]);
}

// Read actual persistent storage without calling the app's offline helpers.
async function saved(page) {
  return page.evaluate(async () => {
    const result = (request) =>
      new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
    const db = await result(indexedDB.open('panel-offline-v1'));
    const tx = db.transaction(['metadata', 'pages']);
    const pages = tx.objectStore('pages');
    const [library, keys, blobs] = await Promise.all([
      result(tx.objectStore('metadata').get('library')),
      result(pages.getAllKeys()),
      result(pages.getAll()),
    ]);
    db.close();
    const cover = await caches.match('/library/orbit/cover.jpg', { cacheName: 'panel-covers-v1' });
    const digest = async (blob) =>
      Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer())));
    return {
      items: library.items,
      background: library.background?.token ?? null,
      sizes: [...library.sizes],
      keys,
      hashes: await Promise.all(blobs.map(digest)),
      cover: await digest(cover),
    };
  });
}

async function expectImage(page, n, translated = false) {
  const name = 'Орбита · Страница ' + n + (translated ? ' · Перевод' : '');
  const image = page.getByRole('img', { name, exact: true });
  await expect(image).toBeVisible();
  await expect(image).toHaveJSProperty('naturalWidth', translated ? 324 : 320 + n);
}

async function expectBackgroundDownload(page, server) {
  await expect(page.locator('#downloadList')).toContainText('В фоне');
  const job = await page.evaluateHandle(async () => {
    const sw = navigator.serviceWorker;
    const manager = (await sw.ready).backgroundFetch;
    const ids = await manager.getIds();
    const ready = new Promise((resolve) => {
      sw.addEventListener('message', ({ data }) => {
        if (data?.type === 'panel:background' && data.phase === 'ready') resolve(data);
      });
    });
    return { ids, ready };
  });
  const ids = await job.evaluate((job) => job.ids);
  expect(ids).toEqual([expect.stringMatching(/^panel-books-/)]);
  server.releasePages();
  await expect(page.locator('#downloadList')).toContainText('Скачано · 3 стр.', {
    timeout: 35_000,
  });
  expect(await job.evaluate((job) => job.ready)).toMatchObject({
    id: ids[0],
    done: book.pages,
    total: book.pages,
  });
}

// Give browser setup and teardown their own budget, including when a test
// times out. The measured scenario still includes the full offline restart.
const test = base.extend({
  background: false,
  session: [
    async ({ background }, use, info) => {
      const profile = await mkdtemp(join(tmpdir(), 'panel-e2e-'));
      const launch = (offline) =>
        chromium.launchPersistentContext(profile, {
          ...info.project.use,
          serviceWorkers: 'allow',
          offline,
          // Headless Shell can register a Background Fetch without sending requests.
          ...(background
            ? { channel: 'chrome' }
            : { args: ['--disable-blink-features=BackgroundFetch'] }),
        });
      let context, server;
      try {
        context = await launch(false);
        const page = context.pages()[0];
        server = await serve(page, background);
        await use({
          page,
          server,
          async restartOffline() {
            await context.close();
            await server.stop();
            context = await launch(true);
            return context.pages()[0];
          },
        });
      } finally {
        await server?.stop();
        await context?.close();
        await rm(profile, { recursive: true, force: true, maxRetries: 3 });
      }
    },
    { timeout: 120_000 },
  ],
});

async function verifyUpdate({ session, background }) {
  test.setTimeout(background ? 100_000 : 60_000);
  const { page, server } = session;
  await page.goto(server.origin);
  await expect(page.locator('meta[name="previous-release"]')).toHaveCount(1);
  await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');
  await expectShell(page, server.prior);
  await page.locator('[data-mode="volumes"]').click();
  await page.getByRole('button', { name: 'Действия · Орбита' }).click();
  await page.getByRole('button', { name: 'Скачать книгу · Орбита' }).click();
  if (background) await expectBackgroundDownload(page, server);
  const row = page.locator('#downloadList');
  await expect(row).toContainText('Скачано · 3 стр.');
  await expect(row).toContainText('RU 1/3');
  await page.locator('#downloads .close').click();
  await page.goto(server.origin + '/#read/orbit');
  await expectImage(page, 1);
  await page.getByRole('button', { name: 'Вперёд на страницу' }).click();
  await expectImage(page, 2);
  await page.getByRole('button', { name: 'В библиотеку' }).click();
  const resume = { name: /Продолжить · Орбита .*Стр\. 2 из 3/ };
  await expect(page.getByRole('link', resume)).toBeVisible();
  const before = await saved(page);
  expect(before.keys).toEqual(['orbit/1', 'orbit/2', 'orbit/3', 'ru:orbit/2']);
  expect(before.items).toMatchObject([{ bookId: 'orbit', first: 1, last: 3 }]);

  server.update();
  await page.evaluate(async () => {
    const sw = navigator.serviceWorker;
    const changed = new Promise((resolve) =>
      sw.addEventListener('controllerchange', resolve, { once: true }),
    );
    await (await sw.ready).update();
    await changed;
  });
  await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');
  await expectShell(page, server.current);
  expect(await saved(page)).toEqual(before);
  const cold = await test.step('Перезапуск без сервера и сети', session.restartOffline);
  const response = await cold.goto(server.origin);
  expect(response.fromServiceWorker()).toBe(true);
  expect(await cold.evaluate(() => navigator.onLine)).toBe(false);
  expect(
    await cold.evaluate(() =>
      fetch('/library/orbit/99.jpg').then(
        () => 'unexpected response',
        () => 'unreachable',
      ),
    ),
  ).toBe('unreachable');
  await expect(cold.locator('meta[name="previous-release"]')).toHaveCount(0);
  await expectShell(cold, server.current);
  expect(await saved(cold)).toEqual(before);
  await cold.locator('#openDownloads').click();
  await expect(cold.locator('#downloadList')).toContainText('Скачано · 3 стр.');
  await expect(cold.locator('#downloadList')).toContainText('RU 1/3');
  await cold.locator('#downloads .close').click();
  await cold.getByRole('link', resume).click();
  await expectImage(cold, 2);
  expect(
    await cold.evaluate(() => globalThis.PanelOffline.translationDialogues('orbit', 2)),
  ).toEqual([{ x: 0.1, y: 0.2, w: 0.3, h: 0.1 }]);
  await cold.getByRole('button', { name: 'Показать перевод' }).click();
  await expectImage(cold, 2, true);
  await cold.getByRole('button', { name: 'Показать оригинал' }).click();
  await expectImage(cold, 2);
  await cold.getByRole('button', { name: 'Назад на страницу' }).click();
  await expectImage(cold, 1);
  await cold.getByRole('button', { name: 'Вперёд на страницу' }).click();
  await expectImage(cold, 2);
  await cold.getByRole('button', { name: 'Вперёд на страницу' }).click();
  await expectImage(cold, 3);
}

test('Обновление PWA сохраняет книгу, перевод и позицию после офлайн-перезапуска', verifyUpdate);

test('Исправление обновляет только открытый перевод полностью скачанной книги', async ({
  session,
}) => {
  const { page, server } = session;
  server.complete();
  await page.goto(server.origin);
  await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');
  await page.locator('[data-mode="volumes"]').click();
  await page.getByRole('button', { name: 'Действия · Орбита' }).click();
  await page.getByRole('button', { name: 'Скачать книгу · Орбита' }).click();
  await expect(page.locator('#downloadList')).toContainText('RU 3/3');
  await page.locator('#downloads .close').click();
  const url = server.origin + '/#read/orbit/2';
  await page.goto(url);
  await page.getByRole('button', { name: 'Показать перевод' }).click();
  await expectImage(page, 2, true);
  const before = await saved(page);
  const hash = server.repair();
  await page.evaluate(() => globalThis.dispatchEvent(new Event('online')));
  const selector = 'img.translatedPage:visible';
  await expect(page.locator(selector)).toHaveJSProperty('naturalWidth', 320);
  const after = await saved(page);
  expect(after.keys).toEqual(before.keys);
  for (const [i, key] of before.keys.entries()) {
    if (key === 'ru:orbit/2') expect(after.hashes[i]).not.toEqual(before.hashes[i]);
    else expect(after.hashes[i]).toEqual(before.hashes[i]);
  }
  expect(server.imageRequests).toEqual(['/api/translation/orbit/2.jpg?revision=' + hash]);
  const cold = await session.restartOffline();
  await cold.goto(server.origin);
  await cold.getByRole('link', { name: /Продолжить · Орбита .*Стр\. 2 из 3/ }).click();
  await cold.getByRole('button', { name: 'Показать перевод' }).click();
  await expect(cold.locator(selector)).toHaveJSProperty('naturalWidth', 320);
  expect(await saved(cold)).toEqual(after);
});

test.describe('Chrome Background Fetch', () => {
  test.use({ background: true });
  test('Книга и перевод доступны после обновления PWA офлайн', verifyUpdate);

  for (const [mode, title] of [
    ['manual', 'Ручная загрузка'],
    ['smart', 'По пять'],
    ['all', 'Целиком'],
  ]) {
    test(
      title + ' · Chrome сохраняет выпуск после закрытия Panel и открывает все страницы без сети',
      async ({ session }) => {
        test.setTimeout(100_000);
        const { page, server } = session;
        const context = page.context();
        server.update();
        if (mode !== 'manual') server.addArc();
        await page.goto(server.origin);
        await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');
        await page.locator('[data-mode="volumes"]').click();
        if (mode === 'manual') {
          await page.getByRole('button', { name: 'Действия · Орбита' }).click();
          await page.getByRole('button', { name: 'Скачать книгу · Орбита' }).click();
        } else {
          // Запускаем настоящую очередь без открытия читалки и её отдельных запросов JPEG.
          const active = await page.evaluate((mode) => {
            window.PanelArcs.start('local:imported-space', mode);
            const [queue] = window.PanelArcs.queues();
            return [queue.mode, queue.books.map((issue) => issue.id)];
          }, mode);
          expect(active).toEqual([mode, ['local-orbit-1', 'local-comet-1']]);
          await page.locator('#openDownloads').click();
          await expect(page.locator('#smartStatus')).toContainText('В фоне только этот выпуск');
        }
        await expect(page.locator('#downloadList')).toContainText('В фоне');
        const ids = await page.evaluate(async () =>
          (await navigator.serviceWorker.ready).backgroundFetch.getIds(),
        );
        expect(ids).toEqual([expect.stringMatching(/^panel-books-/)]);
        await page.waitForFunction(async () => !!(await caches.match('/library/orbit/cover.jpg')));
        expect(await saved(page)).toMatchObject({ background: ids[0], keys: [] });

        // Сохраняем процесс Chrome, но ни одного окна Panel. На сервере ещё удержаны все JPEG.
        await context.newPage();
        await page.close();
        expect(context.pages().map((tab) => tab.url())).toEqual(['about:blank']);
        expect(server.sent).toEqual([]);
        server.releasePages();
        const paths = [1, 2, 3].map((n) => '/library/orbit/' + n + '.jpg');
        await expect.poll(() => [...server.sent].sort(), { timeout: 35_000 }).toEqual(paths);

        // После отправки последнего JPEG проверяем через воркер реальную IndexedDB до перезапуска.
        const worker = context.serviceWorkers().find((sw) => sw.url() === server.origin + '/sw.js');
        await expect.poll(async () => (await saved(worker)).background).toBeNull();
        const complete = await saved(worker);
        expect(complete.keys).toEqual(['orbit/1', 'orbit/2', 'orbit/3']);
        expect(complete.items).toMatchObject([{ bookId: 'orbit', first: 1, last: 3 }]);
        if (mode !== 'manual')
          expect(complete.items[0][mode === 'all' ? 'arc' : 'smart']).toBe(true);
        expect(server.imageRequests.filter((name) => /\/\d+\.jpg$/.test(name)).sort()).toEqual(
          paths,
        );

        const cold = await session.restartOffline();
        const response = await cold.goto(server.origin);
        expect(response.fromServiceWorker()).toBe(true);
        expect(await cold.evaluate(() => navigator.onLine)).toBe(false);
        expect(await saved(cold)).toEqual(complete);
        await cold.locator('#openDownloads').click();
        await expect(cold.locator('#downloadList')).toContainText('Скачано · 3 стр.');
        await cold.getByRole('link', { name: 'Читать · Орбита' }).click();
        for (let n = 1; n <= book.pages; n++) {
          if (n > 1) await cold.getByRole('button', { name: 'Вперёд на страницу' }).click();
          await expectImage(cold, n);
        }
      },
    );
  }
});
