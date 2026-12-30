import { books, expect, snapshot, test } from './fixtures.mjs';
import { openVolumes, volume } from './book-dialogs.mjs';

// При смене полки и фильтров сглаживание скруглений не должно зависеть от прошлого кадра.
test.use({ launchOptions: { args: ['--disable-partial-raster'] } });

const button = (parent, name) => parent.getByRole('button', { name, exact: true });

async function shelfSnapshot(page, name) {
  await snapshot(page, name);
  // На горизонтальном телефоне часть полки уходит ниже первого экрана.
  if (test.info().project.name === 'landscape') {
    await page
      .locator('#shelf img')
      .evaluateAll((images) => Promise.all(images.map((image) => image.decode())));
    await expect(page).toHaveScreenshot(name + '-full.png', { fullPage: true });
  }
}

test('Первый запуск, ожидание каталога, пустая библиотека и ошибка сервера', async ({ page }) => {
  await page.route('/', async (route) => {
    const response = await route.fetch();
    const body = (await response.text()).replace(
      /id="libraryProfile">.*?<\/script>/,
      'id="libraryProfile">{}</script>',
    );
    await route.fulfill({ response, body });
  });
  const requested = Promise.withResolvers();
  const result = Promise.withResolvers();
  await page.route('**/library/index.json', async (route) => {
    requested.resolve();
    await route.fulfill(await result.promise);
  });
  await page.goto('/');
  await requested.promise;
  try {
    await expect(page.locator('#total')).toBeEmpty();
    await expect(page.locator('.empty')).toBeHidden();
    await expect(button(page, 'На плате')).toHaveCount(0);
    await snapshot(page, 'loading');
  } finally {
    result.resolve({ json: [] });
  }
  await expect(page.locator('.empty h2')).toHaveText('Библиотека пуста');
  await expect(page.locator('#total')).toHaveText('0');
  await expect(page.locator('#toast')).toBeHidden();
  await snapshot(page, 'empty');
  const add = button(page, 'Добавить выпуск');
  await add.click();
  await expect(page.locator('#address')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(add).toBeFocused();
  await page.route('**/library/index.json', (route) => route.fulfill({ status: 503 }));
  await page.reload();
  await expect(page.locator('#toast')).toHaveText(
    'Не удалось загрузить список комиксов с платы. Обнови страницу.',
  );
  await expect(add).toBeVisible();
  await expect(page.locator('#syncNow')).toBeHidden();
  await snapshot(page, 'catalog-error');
  await expect(page.locator('#toast')).toBeHidden();
});

test('Сортировки, продолжение чтения, длинное название и ошибка записи', async ({ page }) => {
  const title = 'Атлас ночного неба. Путеводитель по созвездиям и галактикам Северного полушария';
  await page.route('**/library/index.json', (route) =>
    route.fulfill({ json: [books[0], books[1], { ...books[2], title }] }),
  );
  await page.route('**/library/atlas/cover.jpg', (route) => route.fulfill({ status: 404 }));
  await page.route('**/api/progress', (route) => route.fulfill({ json: [] }));
  await page.addInitScript(() => {
    const key = 'panel-library-v1';
    const marks = {
      orbit: { page: 3, opened: 20, fav: true },
      atlas: { page: 6, opened: 10, read: true },
    };
    const state = { books: [], view: 'list', arcShelf: true, shelfMode: 'volumes', marks };
    localStorage.setItem(key, JSON.stringify(state));
    const write = Storage.prototype.setItem;
    Storage.prototype.setItem = function (name, value) {
      if (name === key) throw new DOMException('Лимит', 'QuotaExceededError');
      return write.call(this, name, value);
    };
  });
  await page.goto('/');
  await expect(page.locator('#syncNow')).toHaveAttribute('data-state', 'ok');
  const titles = page.locator('#shelf h3');
  const order = page.getByLabel('Сортировка');
  await expect(titles).toHaveText(['Орбита', 'Маяк', title]);
  await expect(page.locator('#resume')).toHaveAttribute('href', '#read/orbit');
  await expect(page.locator('#resume span')).toHaveText('Продолжить · Стр. 3 из 8');
  const progress = page.locator('[data-source="orbit"] .progress span');
  expect(await progress.evaluate((element) => element.style.width)).toBe('37.5%');
  await order.selectOption('recent');
  await expect(titles).toHaveText(['Орбита', title, 'Маяк']);
  await expect(page.locator('#orderText')).toHaveText('Недавно открытые');
  await expect(page.locator('#storageNote')).toHaveText(
    'Изменения доступны только в этой вкладке. Сохрани копию через «Добавить → Экспорт».',
  );
  await order.selectOption('new');
  await expect(titles).toHaveText([title, 'Маяк', 'Орбита']);
  await expect(page.locator('#shelf .poster strong')).toHaveText(title);
  await expect(page.locator('#syncNow')).toHaveAttribute('data-state', 'ok');
  await page.mouse.move(0, 0);
  await shelfSnapshot(page, 'poster-and-resume');
  await order.selectOption('default');
  await expect(titles).toHaveText(['Орбита', 'Маяк', title]);
  await page.locator('#resume').click();
  await expect(page.locator('#folio span')).toHaveText('3 / 8');
  await page.locator('#returnBook').click();
  await expect(page.locator('#resume')).toBeVisible();
});

test('Возврат сети заново загружает обложку по тому же адресу после отказа', async ({
  page,
  context,
  origin,
}) => {
  const url = origin + '/library/orbit/cover.jpg';
  let available = false;
  await page.route(url, (route) => (available ? route.continue() : route.fulfill({ status: 503 })));
  await page.goto('/');
  await expect(page.locator('#syncNow')).toHaveAttribute('data-state', 'ok');
  await page.locator('[data-mode="volumes"]').click();
  const cover = page.locator('#shelf [data-source="orbit"] .cover');
  await expect(cover.locator('.poster strong')).toHaveText('Орбита');
  const query = page.locator('#query');
  if (!(await query.isVisible())) await page.locator('#find').click();
  await query.focus();
  await expect(query).toBeFocused();
  await context.setOffline(true);
  await expect(page.locator('#networkNote')).toBeVisible();
  await expect(cover.locator('.poster strong')).toHaveText('Орбита');
  available = true;
  await context.setOffline(false);
  await expect(page.locator('#networkNote')).toBeHidden();
  await expect(cover.locator('img')).toHaveJSProperty('src', url);
  await expect(cover.locator('img')).toHaveJSProperty('naturalWidth', 800);
  await expect(cover.locator('.poster')).toHaveCount(0);
  await expect(query).toBeFocused();
});

test('Поиск и фильтры при смене полки и коллекции', async ({ page }) => {
  await openVolumes(page);
  const query = page.locator('#query');
  const find = page.locator('#find');
  const narrow = await find.isVisible();
  if (narrow) {
    await find.click();
    await expect(find).toHaveAttribute('aria-expanded', 'true');
    await expect(query).toBeFocused();
  }
  await query.fill('Comet №2');
  await expect(query).toBeFocused();
  await expect(page.locator('#shelf h3')).toHaveText(['Комета']);
  await expect(page.locator('#localShelf .modes span')).toHaveText(['1', '1']);
  await volume(page).click();
  await expect(page.locator('#contents .focusIssue')).toContainText('Comet #2');
  await page.keyboard.press('Escape');
  await expect(volume(page)).toBeFocused();
  await page.locator('[data-mode="issues"]').click();
  await expect(page.locator('#shelf h3')).toHaveText(['Comet #2']);
  await expect(query).toHaveValue('Comet №2');
  await page.mouse.move(0, 0);
  await shelfSnapshot(page, 'issue-search');
  await page.locator('[data-filter="fav"]').click();
  await expect(page.locator('.empty h2')).toHaveText('Ничего не найдено');
  await expect(page.locator('#localShelf .modes span')).toHaveText(['0', '0']);
  await page.locator('[data-filter="all"]').click();
  await expect(page.locator('#shelf h3')).toHaveText(['Comet #2']);
  if (narrow) {
    await find.click();
    await expect(find).toHaveAttribute('aria-expanded', 'false');
    await expect(query).toBeHidden();
    await expect(query).toHaveValue('');
    await find.click();
    await query.fill('Comet №2');
  }
  await button(page, 'Арки').click();
  await expect(query).toHaveValue('');
  await expect(query).toHaveAttribute('placeholder', 'Поиск по аркам и выпускам');
  await expect(page.locator('#localShelf')).toBeHidden();
  await expect(page.locator('#syncNow')).toBeHidden();
  await page.locator('[data-filter="read"]').click();
  await button(page, 'На плате').click();
  await expect(page.locator('[data-filter="all"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('[data-mode="issues"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#total')).toHaveText('17');
});

test.describe('Сохранённая книга', () => {
  test.use({ serviceWorkers: 'allow' });

  test('Фильтр скачанных томов, ручная синхронизация и потеря связи', async ({
    page,
    context,
    origin,
  }) => {
    const jpg = await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      return canvas.toDataURL('image/jpeg').split(',')[1];
    });
    await context.route(
      (url) => url.origin === origin && /^\/library\/orbit\/\d+\.jpg$/.test(url.pathname),
      (route) => route.fulfill({ contentType: 'image/jpeg', body: Buffer.from(jpg, 'base64') }),
    );
    let connected = true;
    await context.route(origin + '/api/progress', (route) =>
      route.fulfill(connected ? { json: [] } : { status: 503 }),
    );
    await page.goto('/');
    await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');
    const sync = page.locator('#syncNow');
    await expect(sync).toHaveAttribute('data-state', 'ok');
    await page.locator('[data-mode="volumes"]').click();
    await page.evaluate(
      ({ id, title, pages }) =>
        window.PanelOffline.download({
          id: id + ':1-' + pages,
          title,
          bookId: id,
          first: 1,
          last: pages,
        }),
      books[0],
    );
    await page.locator('#savedOnly').click();
    await expect(page.locator('#shelf h3')).toHaveText(['Орбита']);
    await expect(page.locator('#shelf .book')).toHaveAccessibleDescription('Скачано');
    await expect(page.locator('#shelf .downloaded')).toHaveAccessibleName('Скачано');
    await expect(page.locator('#savedOnly')).toHaveAttribute('aria-pressed', 'true');
    await page.mouse.move(0, 0);
    await shelfSnapshot(page, 'downloaded');
    connected = false;
    await sync.click();
    await expect(sync).toHaveAttribute('data-state', 'offline');
    await expect(page.locator('#toast')).toContainText('Нет связи с синхронизацией');
    await page.locator('#networkNote').click();
    await expect(page.locator('#downloads')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('#networkNote')).toBeFocused();
    connected = true;
    await sync.click();
    await expect(sync).toHaveAttribute('data-state', 'ok');
    await expect(page.locator('#networkNote')).toBeHidden();
    await expect(page.locator('#toast')).toHaveText('Прогресс сохранён на плате');
    await expect(page.locator('#shelf h3')).toHaveText(['Орбита']);
  });
});
