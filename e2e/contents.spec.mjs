import { expect, test } from './fixtures.mjs';
import { openVolumes, volume } from './book-dialogs.mjs';

const button = (parent, name) => parent.getByRole('button', { name, exact: true });

async function snapshot(page, dialog, name) {
  await page.mouse.move(0, 0);
  await dialog.locator('.volumeInfo img').evaluate((image) => image.decode());
  await page.evaluate(() => document.fonts.ready.then(() => true));
  await expect(dialog).toHaveScreenshot(name + '.png');
}

test('Повтор выпуска в томе прокручивает оглавление к последнему вхождению', async ({ page }) => {
  await openVolumes(page, { repeatedIssue: true });
  await page.locator('[data-mode="issues"]').click();
  const trigger = button(page, 'В томе · Орбита · Спутник #1');
  await trigger.click();
  const dialog = page.locator('#contents');
  const matches = dialog.locator('.focusIssue');
  await expect(matches.locator('small')).toHaveText(['стр. 1–5', 'стр. 256–260']);
  await expect(matches.first()).not.toBeInViewport();
  await expect(matches.last()).toBeInViewport({ ratio: 1 });
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
});

test('Оглавление, фильтры серий и смена издания', async ({ page }) => {
  await openVolumes(page);
  const trigger = volume(page);
  await trigger.click();
  const dialog = page.locator('#contents');
  const picker = dialog.getByLabel('Перейти к тому');
  const count = dialog.locator('#chapterCount');
  const filters = dialog.getByRole('group', { name: 'Серии в томе' });
  const rows = dialog.locator('.chapter:visible');
  await expect(dialog).toHaveAccessibleName('Комета');
  await expect(picker).toBeFocused();
  await expect(picker).toHaveValue('comet-alt');
  await expect(picker.locator('option')).toHaveText(['Том 1 из 2', 'Том 2 из 2']);
  await expect(dialog.locator('#volumeMeta')).toHaveText('Альбом · 51 стр.');
  await expect(dialog.locator('.volumeStart')).toHaveAttribute('href', '#read/comet-alt');
  await expect(button(dialog, 'Скачать книгу · Комета')).toBeVisible();
  await expect(button(dialog, 'Скачать выпуск · Comet #2')).toBeVisible();
  await expect(count).toHaveText('5 глав');
  await expect(rows.locator('small')).toHaveText([
    'стр. 1–2',
    'стр. 4–17',
    'стр. 18–30',
    'стр. 31–44',
    'стр. 45–51',
  ]);
  await expect(filters.getByRole('button')).toHaveText(['Все', 'Comet', 'Другие']);
  await expect(button(filters, 'Все')).toHaveAttribute('aria-pressed', 'true');
  await snapshot(page, dialog, 'chapters');

  await button(filters, 'Comet').click();
  await expect(count).toHaveText('4 главы');
  await expect(rows.locator('.seq')).toHaveText(['02', '03', '04', '05']);
  await button(filters, 'Другие').click();
  await expect(filters.locator('[aria-pressed=true]')).toHaveText('Другие');
  await expect(count).toHaveText('1 глава');
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText('Предисловие');
  await button(filters, 'Все').click();
  await expect(rows).toHaveCount(5);
  await dialog.locator('#copies summary').click();
  const archive = button(dialog, 'Архив · 50 стр.');
  await expect(archive).toBeVisible();
  await archive.click();
  await expect(dialog).toHaveAccessibleName('Комета · Архив');
  await expect(dialog.locator('#volumeMeta')).toHaveText('Архив · 50 стр.');
  await expect(dialog).toHaveJSProperty('scrollTop', 0);
  await expect(picker).toBeHidden();
  await expect(filters).toBeHidden();
  await expect(dialog.locator('#copies details')).toHaveJSProperty('open', false);
  await expect(count).toHaveText('4 главы');
  await expect(rows.nth(1).locator('a')).toHaveAttribute('href', '#read/comet/17');
  await snapshot(page, dialog, 'archive');
  await button(dialog, 'Закрыть').click();
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
});

test('Смена тома и возврат из действий к выбранной главе', async ({ page }) => {
  await openVolumes(page);
  await volume(page).click();
  const dialog = page.locator('#contents');
  const picker = dialog.locator('#volumePicker');
  await button(dialog.locator('#chapterFilters'), 'Другие').click();
  await picker.focus();
  await picker.selectOption('orbit-vol-1');
  await expect(dialog).toHaveAccessibleName('Орбита');
  await expect(picker).toBeFocused();
  await expect(picker).toHaveValue('orbit-vol-1');
  await expect(dialog.locator('#chapterCount')).toHaveText('12 глав');
  await expect(dialog.locator('#copies, #chapterFilters')).toHaveText(['', '']);
  await expect(dialog).toHaveJSProperty('scrollTop', 0);
  await picker.selectOption('comet-alt');
  await expect(dialog.locator('#chapterCount')).toHaveText('5 глав');
  await expect(picker).toBeFocused();
  await expect(dialog.locator('#chapterFilters [aria-pressed=true]')).toHaveText('Все');
  await picker.selectOption('orbit-vol-1');
  await button(dialog, 'Действия · Orbit #12').click();
  await expect(dialog).toBeHidden();
  const actions = page.locator('#actions');
  await expect(actions).toHaveAccessibleName('Orbit #12');
  await actions.locator('.inVolume').click();
  await expect(actions).toBeHidden();
  await expect(picker).toBeFocused();
  const selected = dialog.locator('.focusIssue');
  await expect(selected).toContainText('Orbit #12');
  await expect(selected).toBeInViewport({ ratio: 1 });
  expect(await dialog.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  await snapshot(page, dialog, 'selected');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(volume(page)).toBeFocused();
});

test('Открытие главы с полки, закладка в читалке и возврат фокуса', async ({ page }) => {
  await openVolumes(page);
  await page.locator('[data-mode="issues"]').click();
  const trigger = button(page, 'В томе · Орбита · Orbit #12');
  await trigger.evaluate((element) => element.scrollIntoView({ block: 'center' }));
  await trigger.focus();
  const offset = await page.evaluate(() => window.scrollY);
  expect(offset).toBeGreaterThan(0);
  await trigger.press('Enter');
  const dialog = page.locator('#contents');
  const selected = dialog.locator('.focusIssue');
  await expect(selected).toBeInViewport({ ratio: 1 });
  await expect(selected.locator('a')).toHaveAttribute('href', '#read/orbit-vol-1/235');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
  expect(await page.evaluate(() => window.scrollY)).toBe(offset);

  await trigger.press('Enter');
  await selected.locator('a').click();
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL('/#read/orbit-vol-1/235');
  await expect(page.getByRole('img', { name: 'Обложка · Orbit #12' })).toBeVisible();
  await page.locator('#nextPage').click();
  await expect(page.locator('#folio')).toHaveText('235 / 260');
  await expect(page.getByRole('img', { name: 'Орбита · Страница 235' })).toBeVisible();
  await expect(page.locator('#paper')).not.toHaveClass(/\bloading\b/);
  const reader = page.locator('#readerChapters');
  await reader.click();
  await expect(selected).toHaveAttribute('aria-current', 'page');
  await expect(selected.locator('small')).toHaveText('Сейчас · стр. 235–260');
  await expect(dialog.locator('.volumeStart')).toHaveText('Продолжить со стр. 235');
  await expect(dialog.locator('#volumeMeta')).toHaveText('260 стр. · 90%');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(reader).toBeFocused();
  await expect(page).toHaveURL('/#read/orbit-vol-1/235');
});
