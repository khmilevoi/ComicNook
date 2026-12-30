import { expect, test } from './fixtures.mjs';

test.use({
  serviceWorkers: 'allow',
  launchOptions: { args: ['--disable-blink-features=BackgroundFetch'] },
});

test('Две копии выпуска переезжают в том и сохраняют раскрытые разделы', async ({
  page,
  context,
  origin,
}) => {
  const books = [
    { id: 'comet', title: 'Комета', pages: 16 },
    { id: 'comet-alt', title: 'Комета · Альбом', pages: 17 },
  ];
  await context.route(origin + '/library/index.json', (route) => route.fulfill({ json: books }));
  const jpeg = await page.evaluate(
    () => globalThis.document.createElement('canvas').toDataURL('image/jpeg').split(',')[1],
  );
  await context.route(origin + '/library/**/*.jpg*', (route) =>
    route.fulfill({ contentType: 'image/jpeg', body: Buffer.from(jpeg, 'base64') }),
  );
  await page.goto('/');
  await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');
  await page.locator('[data-mode="volumes"]').click();
  await page.locator('#openDownloads').click();
  const list = page.locator('#downloadList');
  // Старые загрузки без issueId распознаются по диапазонам страниц двух изданий.
  const save = (bookId, first, last) =>
    page.evaluate((item) => globalThis.PanelOffline.download(item), {
      bookId,
      first,
      last,
      title: 'Комета',
      id: bookId + ':' + first + '-' + last,
    });
  await save('comet', 3, 16);
  await save('comet-alt', 4, 17);
  const copies = list.locator('.savedCopies');
  await expect(list.locator('.savedBook')).toHaveCount(1);
  await expect(copies.locator('summary')).toHaveText('Копии · 2');
  await copies.locator('summary').click();
  await expect(copies.locator('.savedCopy')).toHaveCount(2);
  await save('comet', 1, 16);
  await expect(list.locator('.savedBook')).toHaveCount(1);
  const issues = list.locator('.savedChapters');
  await expect(issues.locator(':scope > summary')).toHaveText('Сохранённые выпуски · 1');
  await issues.locator(':scope > summary').click();
  await expect(issues.locator('.savedIssue > strong')).toHaveText('Comet #1');
  await expect(copies).toHaveJSProperty('open', true);
  const archive = copies.locator('[data-download-id="comet:3-16"]');
  const album = copies.locator('[data-download-id="comet-alt:4-17"]');
  await expect(archive.getByRole('link')).toHaveAttribute('href', '#read/comet/3');
  const read = album.getByRole('link');
  await expect(read).toHaveAttribute('href', '#read/comet-alt/4');
  await read.focus();
  await page.evaluate(() => globalThis.PanelDownloads.refreshPanel());
  await expect(read).toBeFocused();
  await expect(issues).toHaveJSProperty('open', true);
  await expect(copies).toHaveJSProperty('open', true);
  page.once('dialog', (dialog) => dialog.accept());
  await archive.getByRole('button', { name: 'Удалить' }).click();
  await expect(copies).toHaveCount(0);
  await expect(issues).toHaveJSProperty('open', true);
  await expect(issues.getByRole('link')).toHaveAttribute('href', '#read/comet-alt/4');
});
