import { expect, snapshot, test } from './fixtures.mjs';
import { issueActions, openVolumes, volume } from './book-dialogs.mjs';

test('Удаление выпуска, отмена и повторное открытие', async ({ page }) => {
  await openVolumes(page);
  const opener = volume(page);
  const dialog = page.locator('#confirm');
  await opener.scrollIntoViewIfNeeded();
  const top = await page.evaluate(() => scrollY);
  const books = () =>
    page.evaluate(() => JSON.parse(localStorage.getItem('panel-library-v1')).books);
  const before = await books();
  expect(before.some((book) => book.title === 'Comet #2')).toBe(true);
  await issueActions(page);
  await page.locator('#remove').click();
  await expect(page.locator('#actions')).toBeHidden();
  await expect(dialog).toHaveAccessibleName('Удалить выпуск?');
  await expect(dialog.locator('#removeName')).toHaveText('Comet #2');
  await expect(dialog.locator('.closeDialog')).toBeFocused();
  await snapshot(page, 'remove');
  await page.keyboard.press('Escape');
  await expect(opener).toBeFocused();
  expect(await page.evaluate(() => scrollY)).toBe(top);
  await issueActions(page);
  await page.locator('#remove').click();
  await dialog.locator('.closeDialog').click();
  await expect(opener).toBeFocused();
  expect(await books()).toEqual(before);
  await issueActions(page);
  await page.locator('#remove').click();
  await page.locator('#confirmRemove').click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('#toast')).toHaveText('Выпуск удалён из библиотеки');
  expect(await books()).toEqual(before.filter((book) => book.title !== 'Comet #2'));
  await page.reload();
  await expect(page.locator('#syncNow')).toHaveAttribute('data-state', 'ok');
  await issueActions(page);
  await expect(page.locator('#remove')).toBeHidden();
});
