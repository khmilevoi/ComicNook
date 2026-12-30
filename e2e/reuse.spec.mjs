import { expect, test } from './fixtures.mjs';

test.use({
  serviceWorkers: 'allow',
  launchOptions: { args: ['--disable-blink-features=BackgroundFetch'] },
});

const button = (parent, name) => parent.getByRole('button', { name, exact: true });
const orbit = { id: 'orbit', title: 'Орбита', pages: 4 };
const atlas = { id: 'atlas', title: 'Атлас ночного неба', pages: 4 };

async function prepare({ page, context, origin }, target = orbit, other = atlas) {
  const requests = [];
  const jpg = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 120;
    canvas.height = 180;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#184360';
    ctx.fillRect(0, 0, 120, 180);
    ctx.fillStyle = '#ffbe67';
    ctx.beginPath();
    ctx.arc(60, 70, 38, 0, Math.PI * 2);
    ctx.fill();
    return canvas.toDataURL('image/jpeg').split(',')[1];
  });
  await context.route(origin + '/library/index.json', (route) =>
    route.fulfill({ json: [target, other] }),
  );
  await context.route(origin + '/library/**/*.jpg*', (route) => {
    const [, , id, file] = new URL(route.request().url()).pathname.split('/');
    if (id === target.id && /^\d+\.jpg$/.test(file)) requests.push(parseInt(file, 10));
    return route.fulfill({ contentType: 'image/jpeg', body: Buffer.from(jpg, 'base64') });
  });
  await page.goto('/');
  await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');
  await page.locator('[data-mode="volumes"]').click();
  await expect(button(page, 'Действия · ' + target.title)).toBeVisible();

  async function seed(book, first, last) {
    await page.evaluate(
      ({ book, first, last }) =>
        window.PanelOffline.download({
          id: book.id + ':' + first + '-' + last,
          title: book.title,
          bookId: book.id,
          first,
          last,
        }),
      { book, first, last },
    );
    requests.length = 0;
  }
  async function open() {
    await button(page, 'Действия · ' + target.title).click();
    await button(page, 'Скачать книгу · ' + target.title).click();
    const sheet = page.getByRole('dialog', { name: 'Скачать на устройство' });
    await expect(button(sheet, 'Закрыть')).toBeFocused();
    await expect(sheet.locator('strong')).toHaveText(target.title);
    await expect(sheet.locator('#planTotal')).toHaveText('Всего ' + target.pages + ' стр.');
    await expect(sheet.locator('dl')).toHaveAttribute('aria-live', 'polite');
    await expect(sheet).toHaveAccessibleDescription(await sheet.locator('#planNote').textContent());
    return sheet;
  }
  async function completed(expectedPages, reuse, reused) {
    await expect(page.locator('#reuseDialog')).toBeHidden();
    await expect(page.locator('#downloads')).toBeVisible();
    await expect
      .poll(() =>
        page.evaluate(
          (id) => window.PanelOffline.snapshot().items.find((item) => item.id === id),
          target.id + ':1-' + target.pages,
        ),
      )
      .toMatchObject({
        status: 'ready',
        done: target.pages,
        reuse,
        reused,
      });
    expect(requests).toEqual(expectedPages);
  }
  return { seed, open, completed, requests };
}

// Подменяем только карту соответствий. Сохранение, расчёт плана, IndexedDB и SW настоящие.
async function matches(page, exact, visual) {
  await page.evaluate(
    ({ exact, visual }) => {
      window.PanelMatches.peers = (key, allowVisual) => {
        const n = Number(key.split('/')[1]);
        return key.startsWith('orbit/') &&
          (exact.includes(n) || (allowVisual && visual.includes(n)))
          ? ['atlas/' + n]
          : [];
      };
    },
    { exact, visual },
  );
}

async function snapshot(sheet, name) {
  await sheet.locator('img').evaluate((image) => image.decode());
  await sheet.evaluate(async (dialog) => {
    await document.fonts.ready;
    dialog.scrollTop = 0;
  });
  await expect(sheet).toHaveScreenshot(name + '.png');
  const scrollable = test.info().project.name === 'landscape';
  expect(await sheet.evaluate((dialog) => dialog.scrollHeight > dialog.clientHeight)).toBe(
    scrollable,
  );
  if (scrollable) {
    await sheet.evaluate((dialog) => {
      dialog.scrollTop = dialog.scrollHeight;
    });
    await expect(button(sheet, 'Отмена')).toBeInViewport();
    await expect(sheet).toHaveScreenshot(name + '-end.png');
  }
}

test('Сохранённые и точные страницы остаются общими при отказе от похожих', async ({
  page,
  context,
  origin,
}) => {
  const { seed, open, completed } = await prepare({ page, context, origin });
  await seed(atlas, 1, 4);
  await seed(orbit, 1, 1);
  await matches(page, [2], [3]);
  const sheet = await open();
  const use = sheet.getByRole('checkbox', {
    name: 'Использовать похожие страницы из других изданий',
  });
  await expect(use).toBeChecked();
  await expect(sheet.locator('dd')).toHaveText(['1 стр.', '2 стр.', '1 стр.']);
  await expect(sheet.locator('#planNote')).toContainText('есть 1 стр. с тем же рисунком');
  await snapshot(sheet, 'mixed');
  await use.uncheck();
  await expect(sheet.locator('dd')).toHaveText(['1 стр.', '1 стр.', '2 стр.']);
  await expect(sheet.locator('#planNote')).toContainText('Точные копии останутся общими.');
  await snapshot(sheet, 'exact-only');
  await use.focus();
  await page.keyboard.press('Space');
  await expect(use).toBeChecked();
  await expect(sheet.locator('#planNeeded dd')).toHaveText('1 стр.');
  await expect(use).toBeFocused();
  await page.keyboard.press('Space');
  await expect(use).not.toBeChecked();
  await expect(sheet.locator('#planNeeded dd')).toHaveText('2 стр.');
  await expect(use).toBeFocused();
  await button(sheet, 'Скачать недостающие').click();
  await completed([3, 4], false, 1);
});

test('Отмена любым способом сбрасывает выбор, все похожие страницы сохраняются без скачивания', async ({
  page,
  context,
  origin,
}) => {
  const { seed, open, completed, requests } = await prepare({ page, context, origin });
  await seed(atlas, 1, 4);
  await matches(page, [], [1, 2, 3, 4]);
  const downloads = page.locator('#downloads');
  for (const action of ['Отмена', 'Закрыть', 'Escape', 'backdrop']) {
    const sheet = await open();
    const use = sheet.getByRole('checkbox');
    await expect(use).toBeChecked();
    await expect(sheet.locator('#planSaved')).toBeHidden();
    await expect(sheet.locator('#planNeeded dd')).toHaveText('0 стр.');
    await use.uncheck();
    await expect(sheet.locator('#planShared')).toBeHidden();
    await expect(button(sheet, 'Скачать полностью')).toBeVisible();
    if (action === 'Escape') await page.keyboard.press('Escape');
    else if (action === 'backdrop') await page.mouse.click(2, 2);
    else await button(sheet, action).click();
    await expect(sheet).toBeHidden();
    await expect(downloads).toBeVisible();
    await expect(button(downloads, 'Закрыть')).toBeFocused();
    expect(
      await page.evaluate(() => window.PanelOffline.snapshot().items.map((i) => i.bookId)),
    ).toEqual(['atlas']);
    expect(requests).toEqual([]);
    await button(downloads, 'Закрыть').click();
  }
  const sheet = await open();
  await expect(sheet.locator('#planShared dd')).toHaveText('4 стр.');
  await sheet.getByRole('checkbox').uncheck();
  await snapshot(sheet, 'opt-out');
  await sheet.getByRole('checkbox').check();
  await expect(sheet.locator('#planNeeded dd')).toHaveText('0 стр.');
  await snapshot(sheet, 'all-shared');
  await button(sheet, 'Сохранить без скачивания').press('Enter');
  await completed([], true, 4);
});

test('Часть тома уже сохранена без совпадений с другими изданиями', async ({
  page,
  context,
  origin,
}) => {
  const { seed, open, completed } = await prepare({ page, context, origin });
  await seed(orbit, 1, 2);
  const sheet = await open();
  await expect(sheet.locator('#planVisual')).toBeHidden();
  await expect(sheet.locator('#planShared')).toBeHidden();
  await expect(sheet.locator('#planSaved dd')).toHaveText('2 стр.');
  await expect(sheet.locator('#planNeeded dd')).toHaveText('2 стр.');
  await snapshot(sheet, 'saved');
  await button(sheet, 'Скачать недостающие').click();
  await completed([3, 4], false, 0);
});

test('Пересечение выпусков без подходящих страниц требует полного скачивания', async ({
  page,
  context,
  origin,
}) => {
  // Первый выпуск Orbit в сборнике начинается на странице 74.
  const source = { id: 'mixed-1', title: 'Сборник', pages: 74 };
  const target = { id: 'orbit-vol-1', title: 'Мстители', pages: 27 };
  const { seed, open, completed } = await prepare({ page, context, origin }, target, source);
  await seed(source, 74, 74);
  const sheet = await open();
  await expect(page.locator('#downloadList small')).toContainText(
    'Orbit и Polaris · Том 1 · Скачано',
  );
  await expect(sheet.locator('#planVisual')).toBeHidden();
  await expect(sheet.locator('dl > div:visible')).toHaveCount(1);
  await expect(sheet.locator('#planNeeded dd')).toHaveText('27 стр.');
  await expect(sheet.locator('#planNote')).toContainText(
    'подходящих страниц на устройстве не нашлось',
  );
  await snapshot(sheet, 'overlap');
  await button(sheet, 'Скачать полностью').click();
  await completed(
    Array.from({ length: 27 }, (_, i) => i + 1),
    false,
    0,
  );
});
