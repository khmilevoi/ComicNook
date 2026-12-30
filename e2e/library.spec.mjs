import { books, expect, snapshot, test } from './fixtures.mjs';

const titles = books.map(book => book.title);

test.use({ serviceWorkers: 'allow' });

async function waitForShelf(page) {
  // Синхронизация может заменить обложки. На каждом кадре запрашиваем актуальные
  // элементы, а перед следующим действием даём браузеру отрисовать готовую полку.
  await page.evaluate(() => document.fonts.ready.then(() => true));
  await page.waitForFunction(() => [...document.querySelectorAll('#shelf img')].every(image => {
    const box = image.getBoundingClientRect();
    return !box.width || box.top >= innerHeight || (image.complete && image.naturalWidth > 0);
  }));
  await page.evaluate(() => new Promise(resolve =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
}

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'На плате', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  await expect(page.locator('#syncNow')).toHaveAttribute('data-state', 'ok');
  await page.locator('[data-mode="volumes"]').click();
  await expect(page.locator('#shelf h3')).toHaveText(titles);
  await waitForShelf(page);
});

test('Загрузки, подсказка и фильтр скачанных томов', async ({ page }) => {
  await page.locator('#openDownloads').click();
  const dialog = page.getByRole('dialog', { name: 'Загрузки' });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('#downloadHint')).toBeVisible();
  await expect(dialog.locator('#downloadSpace strong')).toHaveText('Занято 0 Б');
  await snapshot(page, 'downloads');
  await dialog.getByRole('button', { name: 'Закрыть' }).click();
  await expect(dialog).toBeHidden();
  await page.locator('#savedOnly').click();
  await expect(page.getByRole('heading', { name: 'Нет скачанных томов' })).toBeVisible();
  await page.locator('#savedOnly').click();
  await expect(page.locator('#shelf h3')).toHaveText(titles);
});

test('Список, сетка, сортировка и восстановление вида', async ({ page }) => {
  await snapshot(page, 'list');
  // Keep the save pending while capturing its status indicator. The real
  // debounce can finish between two frames on a busy test machine.
  const saving = Promise.withResolvers();
  await page.route('**/api/progress', async route => {
    await saving.promise;
    await route.continue();
  });
  await page.getByRole('button', { name: 'Сетка' }).click();
  await waitForShelf(page);
  await page.getByLabel('Сортировка').selectOption('name');
  const sorted = [titles[2], titles[1], titles[0]];
  await expect(page.locator('#shelf h3')).toHaveText(sorted);
  try {
    await expect(page.locator('#syncNow')).toHaveAttribute('data-state', 'waiting');
    await waitForShelf(page);
    await snapshot(page, 'grid-pending');
  } finally {
    saving.resolve();
  }
  await expect(page.locator('#syncNow')).toHaveAttribute('data-state', 'ok');
  await snapshot(page, 'grid');
  await page.reload();
  await expect(page.locator('#shelf h3')).toHaveText(sorted);
  // On narrow screens only the alternative layout is offered as a button.
  await expect(page.locator('[data-view="grid"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#shelf')).not.toHaveClass(/\blist\b/);
  await expect(page.getByLabel('Сортировка')).toHaveValue('name');
});

test('Поиск, очистка и сброс пустой выдачи', async ({ page }) => {
  const query = page.getByRole('textbox', { name: 'Поиск по библиотеке' });
  if (!(await query.isVisible())) await page.locator('#find').click();
  await query.fill('  НЕБА  атлас ');
  await expect(page.locator('#shelf h3')).toHaveText([titles[2]]);
  await page.getByRole('button', { name: 'Очистить поиск' }).click();
  await expect(query).toBeFocused();
  await expect(page.locator('#shelf h3')).toHaveText(titles);
  await query.fill('белая ночь');
  await expect(page.getByRole('heading', { name: 'Ничего не найдено' })).toBeVisible();
  await snapshot(page, 'no-results');
  await page.getByRole('button', { name: 'Показать все тома' }).click();
  await expect(query).toHaveValue('');
  await expect(page.locator('#shelf h3')).toHaveText(titles);
});

test('Действия с томом, избранное и прочитанное', async ({ page }) => {
  const actions = page.getByRole('button', { name: 'Действия · Орбита' });
  await actions.click();
  const dialog = page.getByRole('dialog', { name: 'Орбита' });
  await expect(dialog).toBeVisible();
  await snapshot(page, 'actions');
  await dialog.getByRole('button', { name: 'В избранное' }).click();
  await expect(dialog).toBeHidden();
  await page.locator('[data-filter="fav"]').click();
  await expect(page.locator('#shelf h3')).toHaveText([titles[0]]);
  await actions.click();
  await dialog.getByRole('button', { name: 'Отметить прочитанным' }).click();
  await page.reload();
  await expect(page.locator('#shelf h3')).toHaveText(titles);
  await page.locator('[data-filter="read"]').click();
  await expect(page.locator('#shelf h3')).toHaveText([titles[0]]);
  await actions.click();
  await dialog.getByRole('button', { name: 'Убрать из избранного' }).click();
  await page.locator('[data-filter="fav"]').click();
  await expect(page.getByRole('heading', { name: 'Здесь пока нет избранного' })).toBeVisible();
});

test('Диалог добавления, отмена и возврат фокуса', async ({ page }) => {
  const add = page.getByRole('button', { name: 'Добавить', exact: true });
  await add.click();
  await expect(page.locator('#editor')).toBeVisible();
  await snapshot(page, 'editor');
  await page.keyboard.press('Escape');
  await expect(page.locator('#editor')).toBeHidden();
  await expect(add).toBeFocused();
  await expect(page.locator('#shelf h3')).toHaveText(titles);
});
