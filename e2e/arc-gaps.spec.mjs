import { expect, test } from './fixtures.mjs';

// При обновлении прогресса перерисовываем скругления всей карточки за один кадр.
test.use({ launchOptions: { args: ['--disable-partial-raster'] } });

const button = (parent, name) => parent.getByRole('button', { name, exact: true });

test('Пропуск в локальном каталоге сохраняет место в арке и доступен онлайн', async ({
  page,
  origin,
}) => {
  const art = await page.request.get(origin + '/library/orbit/1.jpg');
  await page.route(origin + '/library/index.json', (route) =>
    route.fulfill({ json: [{ id: 'orbit-vol-1', title: 'Орбита', pages: 303 }] }),
  );
  await page.route(origin + '/library/**/*.jpg*', (route) => route.fulfill({ response: art }));
  await page.route(/^https:\/\//, (route) => route.fulfill({ response: art }));
  await page.goto('/');
  await expect(page.locator('#syncNow')).toHaveAttribute('data-state', 'ok');
  await button(page, 'Арки').click();
  const shelf = page.locator('#shelf');
  const nav = page.locator('#arcView');
  await button(shelf, 'Думсдей').click();
  await button(shelf, 'Путь к Бесконечности').click();
  await button(shelf, 'Столкновение миров').click();
  const links = shelf.locator('a.book');
  await expect(links).toHaveCount(7);
  await expect(links.nth(2)).toHaveAttribute('href', '#read/orbit-vol-1/53');
  await expect(links.nth(3)).toHaveAttribute('href', 'https://www.marvelcomicsapp.com/viewer/900003');
  await expect(links.nth(3)).toHaveAccessibleName('Читать Polaris #34');
  await expect(links.nth(4)).toHaveAttribute('href', '#read/orbit-vol-1/75');
  await button(nav, 'Начать арку').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.locator('p')).toHaveText('На плате доступно 6 из 7. Остальные открываются онлайн.');
  await page.keyboard.press('Escape');
  await expect(button(nav, 'Начать арку')).toBeFocused();

  // Все доступные на плате номера прочитаны, позиция в конце арки.
  await page.evaluate(() => {
    window.smartIsRead = (issue) => issue.id !== '900003';
    const key = 'guide:incursions';
    window.PanelArcs.start(key, 'smart');
    window.PanelArcs.record(key, window.PanelArcs.queues()[0].books.at(-1), 1, true);
  });
  await expect(nav.locator('.arcProgress')).toHaveText('6 из 7 · 86%');
  await button(page, 'На плате').click();
  const active = page.locator('#activeArcs');
  const resume = active.locator('.arcResume');
  await expect(resume).toBeEnabled();
  await expect(resume).toContainText('Polaris #34');
  await expect(resume.locator('progress')).toHaveAttribute('aria-valuetext', '6 из 7');
  await page.mouse.move(0, 0);
  await active.evaluate(async (host) => {
    await document.fonts.ready;
    await host.querySelector('img').decode();
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  await expect(active).toHaveScreenshot('missing-issue.png');
  await page.evaluate(() => {
    window.smartIsRead = () => true;
    window.dispatchEvent(new Event('panel:arcs'));
  });
  await expect(resume).toBeDisabled();
  await expect(resume.locator('.arcProgress')).toHaveText('7 из 7 · 100%');
  await expect(resume.locator('small use')).toHaveAttribute('href', '#done');
  await active.locator('img').evaluate(async (image) => {
    await image.decode();
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  await expect(active).toHaveScreenshot('complete.png');
});
