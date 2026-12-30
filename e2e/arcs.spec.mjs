import { expect, test } from './fixtures.mjs';

test.use({
  serviceWorkers: 'allow',
  // После обновления прогресса скругления карточек не должны зависеть от прошлого кадра.
  launchOptions: { args: ['--disable-blink-features=BackgroundFetch', '--disable-partial-raster'] },
});

// Порядок в каталоге специально отличается от порядка чтения.
const books = [
  { id: 'orbit-vol-1', title: 'Мстители', pages: 303 },
  { id: 'city-02', title: 'Transmetropolitan · Том 2', pages: 3 },
  { id: 'city-01', title: 'Transmetropolitan · Том 1', pages: 3 },
  { id: 'polar-v3-001', title: 'Polar Trail #001', pages: 3 },
  { id: 'polar-v3-012', title: 'Polar Trail #012', pages: 3 },
  { id: 'polar-v1-001', title: 'Polar Trail · Том 1 · #001', pages: 3 },
  { id: 'polar-v2-001', title: 'Polar Trail · Том 2 · #001', pages: 3 },
  { id: 'polar-deluxe-1', title: 'Polar Trail · Deluxe 1', pages: 3 },
  { id: 'polar-detour', title: 'Вне маршрута', pages: 6 },
  { id: 'long-title', title: 'North Winds · 30th Anniversary Deluxe Edition', pages: 3 },
  { id: 'opening', title: 'Вступление', pages: 3 },
  { id: 'winter', title: 'Зима', pages: 3 },
  { id: 'summer', title: 'Лето', pages: 3 },
  { id: 'spring', title: 'Весна', pages: 3 },
  { id: 'autumn', title: 'Осень', pages: 3 },
  { id: 'manual', title: 'Приложение · Официальный путеводитель', pages: 3 },
  { id: 'polar-v2-preview', title: 'Том 2 · Preview', pages: 3 },
  { id: 'polar-v1-005', title: 'Том 1 · #005', pages: 3 },
  { id: 'polar-v1-004', title: 'Том 1 · #004', pages: 3 },
  { id: 'polar-v1-preview', title: 'Том 1 · Preview', pages: 3 },
  { id: 'polar-deluxe-2', title: 'Polar Trail · Deluxe 2', pages: 3 },
];

test.beforeEach(async ({ page, context, origin }, testInfo) => {
  const catalog = testInfo.annotations.some(({ type }) => type === 'imported-arcs')
    ? ['1989', 'UK 1990'].map((edition, index) => ({
        id: 'sample-' + index, title: 'История · ' + edition, pages: 3,
        arc: { id: 'sample', title: 'История', edition },
      }))
    : books;
  const images = await page.evaluate((count) => {
    const canvas = document.createElement('canvas');
    canvas.width = 320;
    canvas.height = 480;
    const ctx = canvas.getContext('2d');
    return Array.from({ length: count }, (_, i) => {
      ctx.fillStyle = `hsl(${210 + i * 55} 55% 30%)`;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = '#ffbe67';
      ctx.beginPath();
      ctx.arc(90 + (i % 10) * 14, 175, 70, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#0c1e39';
      ctx.beginPath();
      ctx.moveTo(0, 320);
      ctx.lineTo(220, 235);
      ctx.lineTo(320, 320);
      ctx.lineTo(320, 480);
      ctx.lineTo(0, 480);
      ctx.fill();
      return canvas.toDataURL('image/jpeg').split(',')[1];
    });
  }, catalog.length);
  const jpeg = (index) => ({ contentType: 'image/jpeg', body: Buffer.from(images[index], 'base64') });
  await context.route(origin + '/library/index.json', (route) => route.fulfill({ json: catalog }));
  await context.route(origin + '/library/**/*.jpg*', (route) => {
    const [, , id] = new URL(route.request().url()).pathname.split('/');
    const index = catalog.findIndex((book) => book.id === id);
    return route.fulfill(index < 0 ? { status: 404 } : jpeg(index));
  });
  await context.route(/^https:\/\//, (route) => route.fulfill(jpeg(0)));
  await page.goto('/');
  await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');
  await expect(page.getByRole('button', { name: 'На плате', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Арки', exact: true }).click();
});

const button = (parent, name) => parent.getByRole('button', { name, exact: true });

test('Поиск по части названия вложенной арки и фрагменту номера выпуска', async ({ page }) => {
  const query = page.getByRole('textbox', { name: 'Поиск по библиотеке' });
  if (!(await query.isVisible())) await page.locator('#find').click();
  const shelf = page.locator('#shelf');
  await query.fill('путь к секр');
  await expect(shelf.locator('h3')).toHaveText(['Думсдей']);
  await query.fill('12  Trail');
  await expect(shelf.locator('h3')).toHaveText(['Polar Trail']);
  await button(shelf, 'Polar Trail').click();
  if (!(await query.isVisible())) await page.locator('#find').click();
  await query.fill('12');
  await expect(shelf.locator('h3')).toHaveText(['Polar Trail #012']);
});

test('Выбор издания в импортированной арке', {
  annotation: { type: 'imported-arcs' },
}, async ({ page }) => {
  const shelf = page.locator('#shelf');
  const nav = page.locator('#arcView');
  await expect(button(shelf, 'История')).toHaveCount(1);
  await button(shelf, 'История').click();
  await expect(button(nav, '1989')).toHaveAttribute('aria-pressed', 'true');
  await button(nav, 'UK 1990').click();
  await expect(button(nav, 'UK 1990')).toHaveAttribute('aria-pressed', 'true');
  await expect(button(nav, 'UK 1990')).toBeFocused();
  await expect(shelf.locator('h3')).toHaveText(['История · UK 1990']);
  await preview(page, nav, 'copy');
  await button(nav, 'Начать арку').click();
  await page.getByRole('dialog', { name: 'История' }).getByRole('button', { name: /По пять/ }).click();
  await expect(page).toHaveURL('/#read/sample-1/1');
  await expect.poll(() => page.evaluate(() =>
    window.PanelOffline.snapshot().items.map(({ bookId, status }) => [bookId, status]),
  )).toEqual([['sample-1', 'ready']]);
});

async function preview(page, region, name) {
  await page.mouse.move(0, 0);
  await page.evaluate(() => document.fonts.ready.then(() => true));
  // Полка может перерисоваться, а обложка выпуска — смениться на обложку тома.
  // Декодируем актуальные изображения и не скрываем ошибку того же файла.
  await page.waitForFunction(async () => {
    const images = [...document.querySelectorAll('#shelf .arcCard img, #activeArcs:not([hidden]) img')];
    if (!images.every((image) => {
      const box = image.getBoundingClientRect();
      return box.bottom <= 0 || box.top >= innerHeight || (image.complete && image.naturalWidth > 0);
    })) return false;
    const sources = images.map((image) => image.src);
    const current = (image, i) => image.isConnected && image.src === sources[i];
    await Promise.all(images.map(async (image, i) => {
      try {
        await image.decode();
      } catch (error) {
        if (current(image, i)) throw error;
      }
    }));
    return images.every(current);
  });
  await page.evaluate(() => new Promise((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await expect(region).toHaveScreenshot(name + '.png');
}

test('Каталог арок, список и сетка, переходы по веткам и возврат', async ({ page }) => {
  const shelf = page.locator('#shelf');
  const nav = page.locator('#arcView');
  const doom = button(shelf, 'Думсдей');
  const title = books.find((book) => book.id === 'long-title').title;
  const kingdom = button(shelf, title);
  const heading = kingdom.locator('h3');
  const polar = button(shelf, 'Polar Trail');
  await expect(doom).toBeVisible();
  await expect(button(shelf, 'Transmetropolitan')).toBeVisible();
  await expect(polar).toBeVisible();
  await expect(shelf).toHaveClass(/\blist\b/);
  await preview(page, shelf, 'arcs-list');
  await expect(heading).toHaveText(title);
  await expect(heading).not.toHaveCSS('white-space', 'nowrap');
  expect(await heading.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await button(page, 'Сетка').click();
  await expect(shelf).not.toHaveClass(/\blist\b/);
  await expect(doom.locator('.cover')).toBeVisible();
  await preview(page, shelf, 'arcs-grid');
  // В обратной сортировке эти две карточки в одном ряду при 2, 3 и 6 колонках.
  await page.getByLabel('Сортировка').selectOption('new');
  await kingdom.evaluate((card) => card.scrollIntoView({ block: 'center' }));
  await expect(heading).toHaveText(title);
  await expect(heading).toHaveCSS('white-space', 'nowrap');
  await expect(heading).toHaveCSS('overflow', 'hidden');
  await expect(heading).toHaveCSS('text-overflow', 'ellipsis');
  expect(await heading.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
  await expect(polar.locator('.arcFormat')).toBeVisible();
  // Дробная ширина колонок влияет на высоту обложек с пропорцией 2:3.
  // Сравниваем строку сетки и точные отступы под каждой обложкой.
  const layout = (card) => card.evaluate((element) => {
    const bounds = (selector) => element.querySelector(selector).getBoundingClientRect();
    const cover = bounds('.cover');
    return {
      row: cover.top,
      heading: bounds('h3').top - cover.bottom,
      progress: bounds('.arcProgress progress').top - cover.bottom,
    };
  });
  expect(await layout(kingdom)).toEqual(await layout(polar));
  await preview(page, kingdom, 'arcs-grid-long-title');
  await page.getByLabel('Сортировка').selectOption('default');
  await doom.click();
  await expect(nav.getByRole('heading', { name: 'Думсдей' })).toBeVisible();
  await expect(button(nav, 'Начать арку')).toBeVisible();
  await expect(button(shelf, 'Путь к Бесконечности')).toBeVisible();
  await preview(page, nav, 'arcs-doomsday');
  await button(shelf, 'Путь к Бесконечности').click();
  await expect(button(shelf, 'Столкновение миров')).toBeVisible();
  await button(nav, 'Назад').click();
  await expect(nav.getByRole('heading', { name: 'Думсдей' })).toBeVisible();
  await button(nav, 'Все арки').click();
  await button(shelf, 'Polar Trail').click();
  await expect(shelf.locator('.arcCard')).toHaveCount(3);
  await expect(button(nav, 'Отдельные выпуски')).toHaveAttribute('aria-pressed', 'true');
  await preview(page, nav, 'arcs-polar');
  await button(shelf, 'Polar Trail · Том 3').click();
  await expect(shelf.locator('h3')).toHaveText([books[4].title, books[3].title]);
  await button(nav, 'Все арки').click();
  await button(page, 'Список').click();
  await expect(shelf).toHaveClass(/\blist\b/);
  await expect(doom).toBeVisible();
});

test('Одна арка Polar Trail с выбором издания и общим продолжением', async ({ page }) => {
  const nav = page.locator('#arcView');
  const shelf = page.locator('#shelf');
  const editions = nav.getByRole('group', { name: 'Издание' });
  const separate = button(editions, 'Отдельные выпуски');
  const deluxe = button(editions, 'Deluxe Edition');
  await expect(shelf.locator('.arcCard').filter({ hasText: 'Polar Trail' })).toHaveCount(1);
  await button(shelf, 'Polar Trail').click();
  await expect(separate).toHaveAttribute('aria-pressed', 'true');
  await button(shelf, 'Polar Trail · Том 1').click();
  await expect(shelf.locator('h3')).toHaveText([
    'Том 1 · Preview', 'Polar Trail · Том 1 · #001', 'Том 1 · #004', 'Вне маршрута', 'Том 1 · #005',
  ]);
  await button(nav, 'Назад').click();
  await deluxe.click();
  await expect(deluxe).toBeFocused();
  await expect(deluxe).toHaveAttribute('aria-pressed', 'true');
  await expect(separate).toHaveAttribute('aria-pressed', 'false');
  await expect(shelf.locator('.arcCard')).toHaveCount(3);
  await preview(page, nav, 'polar-deluxe');
  await preview(page, shelf, 'polar-branches');
  await button(nav, 'Все арки').click();
  await button(shelf, 'Polar Trail').click();
  await expect(deluxe).toHaveAttribute('aria-pressed', 'true');
  await button(nav, 'Все подряд').click();
  await expect(shelf.locator('h3')).toHaveText([
    'Том 1 · Preview', 'Polar Trail · Deluxe 1', 'Polar Trail · Deluxe 2',
    'Том 2 · Preview', 'Polar Trail · Том 2 · #001', 'Polar Trail #012', 'Polar Trail #001',
  ]);
  expect(await page.evaluate(() => window.PanelArcs.queues().length)).toBe(0);
  await button(nav, 'Начать арку').click();
  const dialog = page.getByRole('dialog', { name: 'Polar Trail · Deluxe Edition' });
  await dialog.getByRole('button', { name: /По пять/ }).click();
  await expect(page).toHaveURL('/#read/polar-v1-preview/1');
  await expect.poll(() => page.evaluate(() =>
    window.PanelOffline.snapshot().items.filter((item) => item.status === 'ready')
      .map((item) => item.bookId).sort(),
  )).toEqual([
    'polar-deluxe-1', 'polar-deluxe-2', 'polar-v1-preview',
    'polar-v2-001', 'polar-v2-preview',
  ]);
});

test('Открытие нижней карточки и возврат к позиции и фокусу в каталоге', async ({ page }) => {
  const nav = page.locator('#arcView');
  // В обратной сортировке «Думсдей» в самом конце длинного списка.
  await page.getByLabel('Сортировка').selectOption('new');
  const doom = button(page.locator('#shelf'), 'Думсдей');
  await page.evaluate(() => document.fonts.ready.then(() => true));
  await doom.evaluate((card) => card.scrollIntoView({ block: 'center' }));
  await expect(doom).toBeInViewport({ ratio: 1 });
  const before = await page.evaluate(() => window.scrollY);
  expect(before).toBeGreaterThan(0);
  await doom.click();
  await expect(nav.getByRole('heading', { name: 'Думсдей' })).toBeFocused();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
  await button(nav, 'Назад').click();
  await expect(doom).toBeFocused();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(before);
  await expect(doom).toBeInViewport({ ratio: 1 });
});

test('Старт самостоятельной арки открывает первый том и скачивает только её книги', async ({ page }) => {
  const shelf = page.locator('#shelf');
  await button(shelf, 'Transmetropolitan').click();
  await expect(shelf.locator('h3')).toHaveText([books[2].title, books[1].title]);
  await button(page.locator('#arcView'), 'Начать арку').click();
  const dialog = page.getByRole('dialog', { name: 'Transmetropolitan' });
  await dialog.getByRole('button', { name: /По пять/ }).click();
  await expect(page).toHaveURL('/#read/city-01/1');
  await expect(page.locator('#pageImage')).toHaveJSProperty('naturalWidth', 320);
  await expect.poll(() => page.evaluate(() =>
    window.PanelOffline.snapshot().items.map(({ bookId, status }) => [bookId, status]).sort(),
  )).toEqual([[books[2].id, 'ready'], [books[1].id, 'ready']]);
  await button(page, 'В библиотеку').click();
  await expect(button(page.locator('#arcView'), 'Продолжить')).toBeVisible();
  await button(page, 'На плате').click();
  await expect(page.locator('#activeArcs')).toContainText('Transmetropolitan');
  await expect(page.locator('#activeArcs .arcProgress')).toHaveText(
    'Выпуск 1 из 2 · 17% · Продолжить',
  );
});

test('Арка из одного выпуска показывает прочитанные страницы и открывает закладку', async ({
  page,
}) => {
  const title = 'Осень';
  const card = button(page.locator('#shelf'), title);
  const nav = page.locator('#arcView');
  const image = page.locator('#pageImage');
  await card.click();
  await button(nav, 'Начать арку').click();
  const dialog = page.getByRole('dialog', { name: title });
  await dialog.getByRole('button', { name: /По пять/ }).click();
  await expect(page).toHaveURL('/#read/autumn/1');
  await expect(image).toHaveJSProperty('naturalWidth', 320);
  await button(page, 'Вперёд на страницу').click();
  await expect(page).toHaveURL('/#read/autumn/2');
  await expect(image).toHaveJSProperty('naturalWidth', 320);
  await button(page, 'В библиотеку').click();

  const progress = '2 из 3 стр. · 67%';
  await expect(nav.locator('.arcProgress')).toHaveText(progress);
  await expect(nav.locator('progress')).toHaveAttribute('aria-valuetext', progress);
  await preview(page, nav, 'arc-progress');
  await button(nav, 'Назад').click();
  await expect(card.locator('.arcProgress')).toHaveText(progress);
  await expect(card).toHaveAttribute('aria-description', progress);
  await button(page, 'На плате').click();
  const active = page.locator('#activeArcs .arcResume');
  await expect(active.locator('.arcProgress')).toHaveText(progress + ' · Продолжить');
  await expect(active.locator('progress')).toHaveJSProperty('max', 3);
  await expect(active.locator('progress')).toHaveJSProperty('value', 2);
  await preview(page, page.locator('#activeArcs'), 'active');
  await active.click();
  await expect(page).toHaveURL('/#read/autumn/2');
  await expect(image).toHaveJSProperty('naturalWidth', 320);
  await expect(image).toHaveAttribute('alt', title + ' · Страница 2');
});

test(
  'При фоновом обновлении арки сохраняются фокус и кнопка выбора издания',
  {
    annotation: { type: 'imported-arcs' },
  },
  async ({ page }) => {
    const shelf = page.locator('#shelf');
    const nav = page.locator('#arcView');
    await button(shelf, 'История').click();
    const option = button(nav, 'UK 1990');
    await option.focus();
    await expect(option).toBeFocused();
    const original = await option.elementHandle();
    await page.evaluate(() => window.dispatchEvent(new Event('panel:arcs')));
    await expect(option).toBeFocused();
    expect(await original.evaluate((node) => node === document.activeElement)).toBe(true);
    await original.dispose();
  },
);
