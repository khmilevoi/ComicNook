import { expect, snapshot, test } from './fixtures.mjs';
import { issueActions, openVolumes } from './book-dialogs.mjs';

test.beforeEach(async ({ page }) => openVolumes(page));

test('Меню тома возвращает фокус и сохраняет прокрутку', async ({ page }) => {
  const button = page.getByRole('button', { name: 'Действия · Комета', exact: true });
  await button.scrollIntoViewIfNeeded();
  const top = await page.evaluate(() => scrollY);
  await button.click();
  const dialog = page.locator('#actions');
  await expect(dialog.locator('.close')).toBeFocused();
  await expect(dialog.locator('.localChoice')).toHaveAttribute('href', '#read/comet-alt');
  await expect(dialog.locator('.getCopy')).toHaveText('Скачать книгу · 51 стр.');
  await expect(page.locator('#edit')).toBeHidden();
  await expect(page.locator('#remove')).toBeHidden();
  await snapshot(page, 'volume');
  await page.keyboard.press('Escape');
  await expect(button).toBeFocused();
  expect(await page.evaluate(() => scrollY)).toBe(top);
  await button.click();
  await dialog.locator('.inVolume').click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('#contents')).toBeVisible();
});

test('Меню выпуска, ссылки и выбор другого издания', async ({ page }) => {
  await issueActions(page);
  const dialog = page.locator('#actions');
  await expect(page.locator('#edit')).toBeVisible();
  await expect(page.locator('#remove')).toBeVisible();
  await expect(dialog.locator('.getCopy')).toHaveText('Скачать выпуск · 13 стр.');
  await expect(dialog.getByText('Открыть в Marvel')).toHaveAttribute('href', /\/viewer\/\d+$/);
  await dialog.locator('summary').click();
  await expect(dialog.locator('.altEditions a')).toHaveAttribute('href', '#read/comet/17');
  await snapshot(page, 'editions');
  await dialog.locator('.altEditions button').click();
  await expect(page.locator('#volumeTitle')).toHaveText('Комета · Архив');
  await expect(page.locator('.focusIssue')).toContainText('Comet #2');
  await page.locator('#contents .chapterOptions').last().click();
  await expect(dialog).toHaveAccessibleName('Comet #0');
  await expect(page.locator('#edit')).toBeHidden();
  await expect(dialog.getByText('Открыть в Marvel')).toHaveCount(0);
  await dialog.locator('.close').click();
  await expect(dialog).toBeHidden();
});
