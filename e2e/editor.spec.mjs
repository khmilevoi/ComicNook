import { readFile } from 'node:fs/promises';
import { expect, snapshot, test } from './fixtures.mjs';
import { issueActions, openVolumes, volume } from './book-dialogs.mjs';

test.beforeEach(async ({ page }) => openVolumes(page));

function library(page) {
  return page.evaluate(() => JSON.parse(localStorage.getItem('panel-library-v1')));
}

async function chooseFile(page, button, file) {
  const chooser = page.waitForEvent('filechooser');
  await page.locator(button).click();
  await (await chooser).setFiles(file);
}

test('Добавление по ссылке, проверка полей, предпросмотр и экспорт обложки', async ({ page }) => {
  const editor = page.locator('#editor');
  const address = editor.locator('#address');
  const name = editor.locator('#name');
  const cover = editor.locator('#coverUrl');
  const image = editor.locator('.upload img');
  const error = editor.getByRole('alert');
  const save = editor.locator('#save');
  await page.locator('#add').click();
  await expect(address).toBeFocused();
  await address.fill('https://test.invalid/issues/42');
  await save.click();
  await expect(error).toHaveText(
    'Введи числовой ID или ссылку marvelcomicsapp.com/issues/… либо /viewer/…',
  );
  await address.fill('900000');
  await expect(error).toBeEmpty();
  await expect(name).toHaveAttribute('placeholder', 'Orbit #1');
  await expect(image).toHaveAttribute('src', 'https://test.invalid/900000.jpg');
  await save.click();
  await expect(error).toHaveText('Уже в библиотеке — Orbit #1');
  await address.fill('https://www.marvelcomicsapp.com/viewer/42/?from=test');
  await expect(image).toHaveCount(0);
  await name.fill('  Сигнал  ');
  await cover.fill('http://test.invalid/42.jpg');
  await save.click();
  await expect(error).toHaveText('Для обложки нужна ссылка https:// или файл с устройства.');
  await cover.fill('https://test.invalid/42.jpg');
  await expect(image).toHaveAttribute('src', 'https://test.invalid/42.jpg');
  await expect(image).toHaveJSProperty('naturalWidth', 800);
  await chooseFile(page, '#pick', {
    name: 'cover.png',
    mimeType: 'image/png',
    buffer: Buffer.from('broken'),
  });
  await expect(error).toHaveText('Выбери изображение JPEG, PNG или WebP до 16 МБ.');
  await expect(save).toBeEnabled();
  const response = await page.request.get('/library/orbit/cover.jpg');
  await chooseFile(page, '#pick', {
    name: 'cover.png',
    mimeType: 'image/png',
    buffer: await response.body(),
  });
  await expect(image).toHaveAttribute('src', /^data:image\/jpeg;base64,/);
  await expect(image).toHaveJSProperty('naturalWidth', 480);
  await expect(image).toHaveJSProperty('naturalHeight', 720);
  await expect(error).toBeEmpty();
  await expect(cover).toHaveValue('');
  await expect(cover).toHaveAttribute('placeholder', 'Файл выбран');
  await expect(editor.locator('#file')).toHaveValue('');
  const jpeg = await image.getAttribute('src');
  await save.scrollIntoViewIfNeeded();
  await snapshot(page, 'file-preview');
  await save.click();
  await expect(editor).toBeHidden();
  await expect(page.locator('#toast')).toHaveText('Выпуск добавлен');
  await expect(page.locator('#order')).toHaveValue('new');
  expect(await page.evaluate(() => scrollY)).toBe(0);
  const saved = await library(page);
  expect(saved.books.at(-1)).toMatchObject({ id: '42', title: 'Сигнал', cover: jpeg });

  await page.locator('#add').click();
  await expect(address).toHaveValue('');
  await expect(name).toHaveValue('');
  await expect(image).toHaveCount(0);
  const download = page.waitForEvent('download');
  await editor.locator('#downloadData').click();
  const file = await download;
  expect(file.suggestedFilename()).toBe('panel-2026-01-15.json');
  expect(JSON.parse(await readFile(await file.path(), 'utf8'))).toEqual(saved);
  await editor.getByRole('button', { name: 'Отмена' }).click();
  await expect(page.locator('#add')).toBeFocused();
});

test('Правка из оглавления, отмена и сохранение с отметками', async ({ page }) => {
  const editor = page.locator('#editor');
  const address = editor.locator('#address');
  const name = editor.locator('#name');
  await volume(page).scrollIntoViewIfNeeded();
  const top = await page.evaluate(() => scrollY);
  await issueActions(page);
  await page.locator('#edit').click();
  await expect(editor).toHaveAccessibleName('Изменить выпуск');
  await expect(address).toBeFocused();
  await expect(address).toHaveValue('900016');
  await expect(name).toHaveValue('Comet #2');
  await expect(editor.locator('#coverUrl')).toHaveValue('https://test.invalid/900016.jpg');
  await expect(editor.locator('.backup')).toBeHidden();
  await snapshot(page, 'edit');
  await name.fill('Не сохранять');
  await page.keyboard.press('Escape');
  await expect(volume(page)).toBeFocused();
  expect(await page.evaluate(() => scrollY)).toBe(top);
  await issueActions(page);
  await page.locator('#favorite').click();
  await issueActions(page);
  await page.locator('#readIt').click();
  await issueActions(page);
  await page.locator('#edit').click();
  await expect(name).toHaveValue('Comet #2');
  await name.fill('Комета № 2');
  await editor.getByRole('button', { name: 'Сохранить' }).click();
  await expect(editor).toBeHidden();
  await expect(page.locator('#toast')).toHaveText('Изменения сохранены');
  const { books } = await library(page);
  expect(books.filter((book) => book.id === '900016')).toMatchObject([
    { title: 'Комета № 2', read: true, fav: true, cover: 'https://test.invalid/900016.jpg' },
  ]);
  await page.reload();
  await expect(page.locator('#syncNow')).toHaveAttribute('data-state', 'ok');
  await volume(page).click();
  await page.locator('#contents').getByRole('button', { name: 'Действия · Comet #2' }).click();
  await expect(page.locator('#actions')).toHaveAccessibleName('Комета № 2');
});

test('Импорт библиотеки, повреждённый файл, отказ и подтверждение замены', async ({ page }) => {
  const editor = page.locator('#editor');
  const initial = await library(page);
  await page.locator('#add').click();
  const load = (text) =>
    chooseFile(page, '#loadData', {
      name: 'panel.json',
      mimeType: 'application/json',
      buffer: Buffer.from(text),
    });
  await load('{');
  await expect(editor.getByRole('alert')).toHaveText(
    'Не удалось прочитать файл. Выбери JSON из экспорта Panel.',
  );
  await editor.locator('#loadData').scrollIntoViewIfNeeded();
  await snapshot(page, 'import-error');
  const data = JSON.stringify({
    books: [{ id: '72', title: 'Волна', fav: true }],
    view: 'grid',
    order: 'name',
    arcShelf: true,
    shelfMode: 'volumes',
  });
  for (const accept of [false, true]) {
    const result = Promise.withResolvers();
    page.once('dialog', async (dialog) => {
      if (accept) await dialog.accept();
      else await dialog.dismiss();
      result.resolve([dialog.type(), dialog.message()]);
    });
    await load(data);
    expect(await result.promise).toEqual([
      'confirm',
      'Заменить текущую библиотеку данными из файла? Выпусков в файле — 1.',
    ]);
    if (!accept) {
      await expect(editor).toBeVisible();
      await expect(editor.locator('#importFile')).toHaveValue('');
      expect(await library(page)).toEqual(initial);
    }
  }
  await expect(editor).toBeHidden();
  await expect(page.locator('#toast')).toHaveText('Библиотека загружена');
  await expect(page.locator('#order')).toHaveValue('name');
  await expect(page.locator('[data-view="grid"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#shelf h3')).toHaveText(['Комета', 'Орбита']);
  expect((await library(page)).books).toMatchObject([{ id: '72', title: 'Волна', fav: true }]);
});

test('Отправка редактора проверяет поля и читает их текущие значения без события input', async ({
  page,
}) => {
  await page.locator('#add').click();
  const editor = page.locator('#editor');
  const save = editor.locator('#save');
  await save.click();
  await expect(editor.locator('#address')).toBeFocused();
  await expect(editor.getByRole('alert')).toBeEmpty();

  await editor.locator('#address').fill('42');
  await editor.locator('#coverUrl').fill('bad-url');
  await save.click();
  await expect(editor.locator('#coverUrl')).toBeFocused();
  await expect(editor.getByRole('alert')).toBeEmpty();

  const closed = await editor.evaluate((dialog) => {
    dialog.querySelector('#address').value = '73';
    dialog.querySelector('#name').value = '  Горизонт  ';
    dialog.querySelector('#coverUrl').value = 'https://test.invalid/73.jpg';
    dialog.querySelector('form').requestSubmit();
    return !dialog.open;
  });
  expect(closed).toBe(true);
  expect((await library(page)).books.at(-1)).toMatchObject({
    id: '73',
    title: 'Горизонт',
    cover: 'https://test.invalid/73.jpg',
  });
});
