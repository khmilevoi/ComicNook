import { createHash } from 'node:crypto';
import { test, expect } from './fixtures.mjs';

const request = '12345678-1234-1234-1234-123456789abc';
const panels = [{ x: 0, y: 0, w: 1, h: .5 }, { x: 0, y: .5, w: 1, h: .5 }];
const dialogues = [{ x: .2, y: .08, w: .1, h: .04, bubble: { x: .1, y: .03, w: .3, h: .2 } }];

async function open(page) {
  const posts = [];
  await page.route('**/api/progress', route => route.fulfill({
    headers: { 'X-Panel-Analysis': '1' }, json: [],
  }));
  await page.route('**/api/analysis', route => {
    expect(route.request().headers()['x-panel']).toBe('1');
    posts.push(route.request().postDataJSON());
    return route.fulfill({ status: 202, json: { request } });
  });
  await page.goto('/#read/orbit/2');
  const button = page.locator('#refinePage');
  await expect(button).toBeEnabled();
  await expect(button).toBeVisible();
  return { button, posts };
}

test('Ручной анализ обновляет кадры, облачка и перевод одной страницы', async ({ page }) => {
  const artwork = await (await page.request.get('/library/orbit/3.jpg')).body();
  const revision = createHash('sha256').update(artwork).digest('hex');
  await page.route('**/api/translation/orbit/2.jpg?revision=*', route => route.fulfill({
    contentType: 'image/jpeg', body: artwork,
  }));
  await page.route('**/api/analysis/' + request, route => route.fulfill({ json: {
    id: 'orbit', page: 2, status: 'ready', sha256: 'a'.repeat(64),
    version: 'jev-1.16.0:layout-3', panels, dialogues, revision,
  } }));
  const { button, posts } = await open(page);
  await expect(button).toHaveAccessibleName('Уточнить разметку и перевод');
  page.once('dialog', dialog => dialog.dismiss());
  await button.click();
  expect(posts).toEqual([]);
  page.once('dialog', dialog => dialog.accept());
  await button.click();
  await expect(page.locator('#translationStatus')).toContainText('Кадры, облачка и перевод обновлены');
  expect(posts).toEqual([{ id: 'orbit', page: 2, reader: {
    mode: 'page', step: 0, reviewed: false, russian: false, panels: null, dialogues: null,
  } }]);
  await page.getByRole('button', { name: 'Показать перевод' }).click();
  await expect(page.locator('.translatedPage')).toBeVisible();
  await page.locator('#openReaderSettings').click();
  await page.locator('#readingMode').selectOption('panels');
  await page.keyboard.press('Escape');
  await page.locator('#nextPage').click();
  await expect(page.locator('#frameStatus')).toHaveText('Кадр 1 из 2');
  await expect(page.locator('#seek')).toHaveValue('2');
});

test('Запоздалый анализ не меняет соседнюю страницу и не запускается повторно', async ({ page }) => {
  const gate = Promise.withResolvers();
  await page.route('**/api/analysis/' + request, async route => {
    await gate.promise;
    await route.fulfill({ json: {
      id: 'orbit', page: 2, status: 'partial', sha256: 'b'.repeat(64),
      version: 'jev-1.16.0:layout-3', panels, dialogues, error: 'paused',
    } });
  });
  const { button, posts } = await open(page);
  page.once('dialog', dialog => dialog.accept());
  await button.click();
  try {
    await expect(button).toBeDisabled();
    await page.locator('#nextPage').click();
    await expect(page.locator('#seek')).toHaveValue('3');
    await expect(button).toBeEnabled();
  } finally { gate.resolve(); }
  await expect.poll(() => page.evaluate(() => document.querySelector('#translationStatus').textContent)).toBe('');
  await page.locator('#prevPage').click();
  await expect(button).toBeEnabled();
  await expect(page.locator('#seek')).toHaveValue('2');
  expect(posts).toHaveLength(1);
});
