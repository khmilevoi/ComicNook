import { expect, test } from './fixtures.mjs';

const button = (parent, name) => parent.getByRole('button', { name, exact: true });
const title = 'Transmetropolitan';

async function catalog(page, origin, partial = false) {
  const books = [{ id: 'city-01', title, pages: 3 }];
  if (partial) books.push({ id: 'orbit-vol-1', title: 'Мстители', pages: 303 });
  await page.route(origin + '/library/index.json', (route) => route.fulfill({ json: books }));
  const art = await page.request.get(origin + '/library/orbit/1.jpg');
  await page.route(origin + '/library/**/*.jpg*', (route) => route.fulfill({ response: art }));
  await page.route(/^https:\/\//, (route) => route.fulfill({ response: art }));
  await page.goto('/');
  await button(page, 'Арки').click();
}

async function open(page, trigger, name, declaresPopup = true) {
  if (declaresPopup) await expect(trigger).toHaveAttribute('aria-haspopup', 'dialog');
  else await expect(trigger).not.toHaveAttribute('aria-haspopup');
  await trigger.click();
  const dialog = page.getByRole('dialog', { name, exact: true });
  await expect(button(dialog, 'Закрыть')).toBeFocused();
  await expect(page.locator('dialog.arcOptions')).toHaveCount(1);
  return dialog;
}

async function snapshot(page, dialog, name) {
  await page.mouse.move(0, 0);
  await dialog.evaluate(async (element) => {
    await document.fonts.ready;
    element.scrollTop = 0;
  });
  await expect(dialog).toHaveScreenshot(name + '.png');
}

async function closed(page) {
  await expect(page.locator('dialog.arcOptions')).toHaveCount(0);
}

test('Выбор загрузки, смена режима в активной арке и удаление', async ({ page, origin }) => {
  await catalog(page, origin);
  await button(page.locator('#shelf'), title).click();
  const nav = page.locator('#arcView');
  const start = button(nav, 'Начать арку');
  const dialog = await open(page, start, title);
  const smart = dialog.getByRole('button', { name: /^По пять выпусков/ });
  const all = dialog.getByRole('button', { name: /^Всю арку/ });
  const stop = button(dialog, 'Убрать из активных');
  await expect(dialog.locator('p')).toHaveText('Как скачивать выпуски этой арки?');
  await expect(dialog.locator('[aria-current]')).toHaveCount(0);
  await expect(stop).toHaveCount(0);
  await snapshot(page, dialog, 'start');
  await page.keyboard.press('Escape');
  await closed(page);
  await expect(start).toBeFocused();
  await open(page, start, title);
  await smart.click();
  await closed(page);
  await expect(page).toHaveURL('/#read/city-01/1');
  await expect(page.locator('#pageImage')).toHaveJSProperty('naturalWidth', 800);
  await button(page, 'В библиотеку').click();
  const manage = button(nav, 'Настройки арки');
  await open(page, manage, title);
  await expect(smart).toHaveAttribute('aria-current', 'true');
  await expect(all).not.toHaveAttribute('aria-current');
  await snapshot(page, dialog, 'smart');
  await all.click();
  await closed(page);
  await expect(button(nav, 'Продолжить')).toBeVisible();
  await button(page, 'На плате').click();
  const settings = button(page, 'Настройки арки «' + title + '»');
  await expect(settings).toHaveText('Целиком');
  await open(page, settings, title);
  await expect(smart).not.toHaveAttribute('aria-current');
  await expect(all).toHaveAttribute('aria-current', 'true');
  await snapshot(page, dialog, 'all');
  await stop.scrollIntoViewIfNeeded();
  await expect(stop).toBeInViewport();
  if (test.info().project.name === 'landscape') {
    expect(await dialog.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
    await expect(dialog).toHaveScreenshot('all-end.png');
  }
  await stop.click();
  await closed(page);
  await expect(page.locator('#activeArcs')).toBeHidden();
  await page.reload();
  await expect(button(page, 'Арки')).toBeVisible();
  await expect(page.locator('#activeArcs')).toBeHidden();
});

test('Часть выпусков доступна, отмена сохраняет позицию и фокус', async ({ page, origin }) => {
  await catalog(page, origin, true);
  await button(page.locator('#shelf'), 'Думсдей').click();
  const start = button(page.locator('#arcView'), 'Начать арку');
  await start.focus();
  const before = await page.evaluate(() => scrollY);
  const dialog = await open(page, start, 'Думсдей');
  await expect(dialog.locator('p')).toHaveText(
    /^На плате доступно [1-9]\d* из \d+\. Остальные открываются онлайн\.$/,
  );
  await expect(dialog.locator('.arcOption')).toHaveCount(2);
  await snapshot(page, dialog, 'partial');
  await button(dialog, 'Закрыть').click();
  await closed(page);
  await expect(start).toBeFocused();
  expect(await page.evaluate(() => scrollY)).toBe(before);
});

test('Онлайн без загрузки, переход к следующей арке и остановка', async ({ page, origin }) => {
  await catalog(page, origin);
  // Сохраняем реальную очередь, подменяем только уход на внешний сайт.
  await page.evaluate(() => {
    window.PanelArcs.resume = (key) => (window.resumedArc = key);
  });
  const shelf = page.locator('#shelf');
  await button(shelf, 'Думсдей').click();
  await button(shelf, 'Путь к Бесконечности').click();
  const name = 'Столкновение миров';
  await button(shelf, name).click();
  const dialog = await open(page, button(page.locator('#arcView'), 'Начать арку'), name);
  await expect(dialog.locator('.arcOption')).toHaveCount(0);
  await snapshot(page, dialog, 'online');
  await button(dialog, 'Начать чтение').click();
  await closed(page);
  expect(await page.evaluate(() => window.resumedArc)).toBe('guide:incursions');
  await button(page, 'На плате').click();
  const settings = button(page, 'Настройки арки «' + name + '»');
  await expect(settings).toHaveText('Онлайн');
  await open(page, settings, name);
  await expect(dialog.locator('.arcOption, .primary')).toHaveCount(0);
  await snapshot(page, dialog, 'online-active');
  await page.keyboard.press('Escape');
  await closed(page);
  await page.evaluate(() => {
    const read = new Set(window.PanelArcs.queues()[0].books.map((book) => book.id));
    window.smartIsRead = (book) => read.has(book.id);
    window.dispatchEvent(new Event('panel:arcs'));
  });
  const next = button(page, 'Дальше · Южный путь');
  // У исходной кнопки «Дальше» нет aria-haspopup в отличие от двух других входов.
  const following = await open(page, next, 'Южный путь', false);
  await button(following, 'Начать чтение').click();
  await closed(page);
  expect(await page.evaluate(() => window.resumedArc)).toBe('guide:world');
  await expect(settings).toHaveCount(0);
  await open(page, button(page, 'Настройки арки «Южный путь»'), 'Южный путь');
  await button(following, 'Убрать из активных').click();
  await closed(page);
  expect(await page.evaluate(() => window.PanelArcs.queues())).toEqual([]);
});

async function startOnlineArc(page, origin) {
  await catalog(page, origin);
  await page.evaluate(() => {
    window.PanelArcs.resume = (key) => (window.resumedArc = key);
  });
  const shelf = page.locator('#shelf');
  const nav = page.locator('#arcView');
  const name = 'Столкновение миров';
  for (const arc of ['Думсдей', 'Путь к Бесконечности', name]) {
    await button(shelf, arc).click();
  }
  const dialog = await open(page, button(nav, 'Начать арку'), name);
  await button(dialog, 'Начать чтение').click();
  await closed(page);
  await expect(button(nav, 'Продолжить')).toBeVisible();
  expect(await page.evaluate(() => window.resumedArc)).toBe('guide:incursions');
  return { nav, name };
}

test('После остановки незавершённой арки фокус остаётся на кнопке в заголовке', async ({
  page,
  origin,
}) => {
  const { nav, name } = await startOnlineArc(page, origin);
  const manage = button(nav, 'Настройки арки');
  await manage.focus();
  const dialog = await open(page, manage, name);
  await button(dialog, 'Убрать из активных').click();
  await closed(page);
  await expect(button(nav, 'Продолжить')).toHaveCount(0);
  await expect(button(nav, 'Начать арку')).toBeFocused();
});

test('После завершения арки в фоне фокус остаётся на кнопке настроек активной арки', async ({
  page,
  origin,
}) => {
  const { name } = await startOnlineArc(page, origin);
  await button(page, 'На плате').click();
  const settings = button(page, 'Настройки арки «' + name + '»');
  await settings.focus();
  await expect(settings).toBeFocused();
  await page.evaluate(() => {
    const read = new Set(window.PanelArcs.queues()[0].books.map((book) => book.id));
    window.smartIsRead = (book) => read.has(book.id);
    window.dispatchEvent(new Event('panel:arcs'));
  });
  await expect(button(page, 'Дальше · Южный путь')).toBeVisible();
  await expect(settings).toBeFocused();
});
