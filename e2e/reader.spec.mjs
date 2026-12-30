import { test, expect, snapshot } from './fixtures.mjs';
import { Resvg } from '@resvg/resvg-js';

async function expectPage(page, n) {
  const image = page.getByRole('img', { name: `Орбита · Страница ${n}`, exact: true });
  await expect(image).toBeVisible();
  await expect.poll(() => image.evaluate(img => img.naturalWidth)).toBeGreaterThan(0);
  await expect(page.getByRole('slider', { name: 'Выбрать страницу' })).toHaveValue(String(n));
  await expect(page.getByRole('button', { name: 'Перейти к странице' })).toHaveText(`${n} / 8`);
}

async function openReader(page, n = 1) {
  await page.goto(n === 1 ? '/#read/orbit' : `/#read/orbit/${n}`);
  await expect(page).toHaveTitle('Орбита — Panel');
  await expectPage(page, n);
}

test('Возобновление перевода в читалке требует подтверждения', async ({ page }) => {
  const posts = [];
  let paused = true;
  const manifest = () => ({ ready: [], pending: [1], failed: [], paused });
  await page.route('**/api/translation/orbit', route => route.fulfill({ json: manifest() }));
  await page.route('**/api/translation', route => {
    const body = route.request().postDataJSON();
    posts.push(body);
    if (body.paused === false) {
      paused = false;
      return route.fulfill({ json: manifest() });
    }
    return route.fulfill({ status: 202, json: { status: 'queued' } });
  });
  await openReader(page);
  const button = page.locator('#translatePage');
  await expect(button).toHaveAccessibleName('Возобновить перевод');
  const prompt = page.waitForEvent('dialog');
  const click = button.click();
  await (await prompt).dismiss();
  await click;
  await expect(button).toHaveAccessibleName('Возобновить перевод');
  expect(posts).toEqual([]);
  page.once('dialog', dialog => dialog.accept());
  await button.click();
  await expect.poll(() => posts.slice(0, 2)).toEqual([
    { id: 'orbit', paused: false }, { id: 'orbit', page: 1 },
  ]);
  await expect(button).toHaveAccessibleName('Перевод готовится');
});

test('Готовая во время паузы страница открывается без возобновления книги', async ({ page }) => {
  let ready = false;
  const actions = [];
  await page.route('**/api/translation/orbit', route => route.fulfill({
    json: { ready: ready ? [1] : [], pending: ready ? [] : [1], failed: [], paused: true },
  }));
  await page.route('**/api/translation/orbit/1.jpg', route => route.continue({
    url: new URL('/library/orbit/1.jpg', route.request().url()).href,
  }));
  await page.route('**/api/translation', route => {
    actions.push(route.request().postDataJSON());
    return route.abort();
  });
  page.on('dialog', dialog => {
    actions.push(dialog.message());
    return dialog.dismiss();
  });
  await openReader(page);
  const button = page.locator('#translatePage');
  await expect(button).toHaveAccessibleName('Возобновить перевод');
  ready = true;
  await button.click();
  await expect(page.locator('.translatedPage')).toBeVisible();
  expect(actions).toEqual([]);
});

test('a separate issue cover fits the reader and precedes its numbered pages', async ({ page }) => {
  const body = new Resvg(`<svg xmlns="http://www.w3.org/2000/svg" width="300" height="450">
    <rect width="300" height="450" fill="#227799"/>
    <rect x="4" y="4" width="292" height="442" fill="none" stroke="#ffe274" stroke-width="8"/>
  </svg>`).render().asPng();
  // Intercept the artwork locally. The actual cover host receives no requests.
  await page.route(/^https:\/\//, route => route.fulfill({ contentType: 'image/png', body }));
  await page.route('**/library/index.json', route => route.fulfill({
    json: [{ id: 'new-avengers-vol-1', title: 'Сборник', pages: 303 }],
  }));
  await page.route('**/library/new-avengers-vol-1/*.jpg', route => route.continue({
    url: new URL('/library/orbit/3.jpg', route.request().url()).href,
  }));
  const checks = [];
  await page.route('**/api/translation/new-avengers-vol-1', route => {
    checks.push(route.request().method());
    return route.fulfill({ json: { ready: [], pending: [], failed: [] } });
  });
  await page.addInitScript(() => globalThis.localStorage.setItem('panel.readingMode', 'panels'));
  await page.goto('/#read/new-avengers-vol-1/6');
  const cover = page.getByRole('img', { name: 'Обложка · New Avengers #1', exact: true });
  await expect(cover).toBeVisible();
  await expect(cover).toHaveJSProperty('naturalWidth', 300);
  await expect(cover).toHaveCSS('object-fit', 'contain');
  await expect(cover).toHaveCSS('transform', 'none');
  await expect(cover).toHaveCSS('clip-path', 'none');
  await expect(page.locator('#folio')).toHaveText('Обложка');
  await expect(page.locator('#translatePage')).toBeDisabled();
  expect(checks).toEqual([]);
  await page.getByRole('button', { name: 'Первая страница выпуска', exact: true }).click();
  await expect(page.getByRole('img', { name: 'Сборник · Страница 6' })).toBeVisible();
  await expect(page.locator('#folio')).toHaveText('6 / 303');
  await expect(page.locator('#readerChapters')).toContainText('Стр. 1 из 22');
  await expect.poll(() => checks).toContain('GET');
  await expect(page).toHaveURL('/#read/new-avengers-vol-1/6');
  const previous = page.locator('#prevPage');
  await expect(previous).toHaveAccessibleName('Обложка выпуска');
  await previous.click();
  await expect(cover).toBeVisible();
  await expect(page.locator('#translatePage')).toBeDisabled();
  // The reading order starts here. Pages 1–5 are outside the first issue.
  await expect(previous).toBeDisabled();
  await expect(page.locator('#prevSheet')).toBeDisabled();
  await page.locator('#nextPage').click();
  await expect(page.getByRole('img', { name: 'Сборник · Страница 6' })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('img', { name: 'Сборник · Страница 6' })).toBeVisible();
  // The same deep link was just resumed. Choosing the chapter explicitly
  // starts it from the cover instead, even though its URL has not changed.
  await page.locator('#readerChapters').click();
  await page.locator('#chapters a[href$="#read/new-avengers-vol-1/6"]').click();
  await expect(cover).toBeVisible();
  await page.locator('#nextSheet').click();
  await expect(page.getByRole('img', { name: 'Сборник · Страница 6' })).toBeVisible();
  // A restored bookmark at another chapter start should go straight to it.
  await page.route('**/api/progress', route => route.fulfill({
    json: [['new-avengers-vol-1', { page: [28, 2] }]],
  }));
  await page.evaluate(() => globalThis.dispatchEvent(new globalThis.Event('online')));
  await expect(page.getByRole('img', { name: 'Сборник · Страница 28' })).toBeVisible();
  await expect(page.locator('#folio')).toHaveText('28 / 303');
  await page.unroute('**/api/progress');
  const secondCover = page.getByRole('img', { name: 'Обложка · New Avengers #2', exact: true });
  await expect(previous).toHaveAccessibleName('Обложка выпуска');
  await previous.click();
  await expect(secondCover).toBeVisible();
  await page.locator('#prevSheet').click();
  await expect(page.getByRole('img', { name: 'Сборник · Страница 27' })).toBeVisible();
  await page.locator('#nextSheet').click();
  await expect(secondCover).toBeVisible();
  await page.locator('#nextPage').click();
  await expect(page.getByRole('img', { name: 'Сборник · Страница 28' })).toBeVisible();
  await page.locator('#nextSheet').click();
  await expect(page.locator('#folio')).toHaveText('29 / 303');
  // The counter changes before the image loads. The URL changes after saving the page.
  await expect(page).toHaveURL('/#read/new-avengers-vol-1/29');
  await page.getByRole('button', { name: 'В библиотеку' }).click();
  await page.getByRole('button', { name: 'Арки', exact: true }).click();
  await page.getByRole('button', { name: 'Думсдей', exact: true }).click();
  await page.getByRole('button', { name: 'Все подряд', exact: true }).click();
  await page.getByRole('button', { name: 'Сетка', exact: true }).click();
  const issues = page.locator('#shelf article');
  const current = issues.filter({ has: page.getByText('New Avengers #2', { exact: true }) });
  await expect(issues.locator('.issueProgress')).toHaveCount(1);
  await expect(current.locator('.book')).toHaveAccessibleName(/Страница 2 из 25/);
  const strip = current.locator('.issueProgress');
  await expect(strip).toBeVisible();
  await expect(strip).toHaveText('');
  await expect(strip.locator('span')).toBeVisible();
  const { bounds, track, fill } = await strip.evaluate(element => ({
    bounds: element.closest('.cover').getBoundingClientRect().toJSON(),
    track: element.getBoundingClientRect().toJSON(),
    fill: element.firstElementChild.getBoundingClientRect().toJSON(),
  }));
  expect(track).toMatchObject({
    left: bounds.left,
    bottom: bounds.bottom,
    width: bounds.width,
    height: 4,
  });
  expect(fill).toMatchObject({ left: track.left, bottom: track.bottom, height: track.height });
  expect(fill.width / track.width).toBeCloseTo(2 / 25, 3);
});

test('reader restores the last successful turn after closing and reloading the shelf', async ({ page }) => {
  await openReader(page);
  await expect(page.locator('#paper')).toBeFocused();
  await snapshot(page, 'reader');
  await expect(page.getByRole('button', { name: 'Назад на страницу' })).toBeDisabled();
  await page.getByRole('button', { name: 'Вперёд на страницу' }).click();
  await expectPage(page, 2);
  await page.keyboard.press('PageDown');
  await expectPage(page, 3);
  await page.getByRole('button', { name: 'В библиотеку' }).click();
  await expect(page).toHaveURL('/');
  await page.reload();
  await page.getByRole('link', { name: /Продолжить · Орбита .*Стр\. 3 из 8/ }).click();
  await expectPage(page, 3);
  await page.goBack();
  await expect(page.getByRole('region', { name: 'Читалка' })).toBeHidden();
  await expect(page.locator('#resume')).toBeVisible();
});

test('page jump validates bounds, restores focus and keeps the deep link current', async ({ page }) => {
  await openReader(page, 3);
  const jump = page.getByRole('spinbutton', { name: 'Страница' });
  const toggle = page.getByRole('button', { name: 'Перейти к странице' });
  await toggle.click();
  await expect(jump).toBeFocused();
  await expect(jump).toHaveValue('3');
  await jump.fill('9');
  await jump.press('Enter');
  await expect(jump).toBeVisible();
  await jump.press('Escape');
  await expect(jump).toBeHidden();
  await expectPage(page, 3);
  await toggle.click();
  await jump.fill('6');
  await jump.press('Enter');
  await expectPage(page, 6);
  await expect(page.locator('#paper')).toBeFocused();
  await expect(page).toHaveURL('/#read/orbit/6');
  await page.keyboard.press('ArrowLeft');
  await expectPage(page, 5);
  await page.keyboard.press('End');
  await expectPage(page, 8);
  await expect(page.getByRole('button', { name: 'Вперёд на страницу' })).toBeDisabled();
  await page.keyboard.press('ArrowRight');
  await expectPage(page, 8);
  await expect(page).toHaveURL('/#read/orbit/8');
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL('/');
  await expect(page.locator('#resume')).toBeHidden();
});

test('settings isolate navigation and persist width mode', async ({ page }) => {
  await openReader(page, 4);
  const settings = page.getByRole('button', { name: 'Настройки чтения' });
  const dialog = page.getByRole('dialog', { name: 'Настройки чтения' });
  const mode = dialog.getByRole('combobox', { name: 'Режим чтения' });
  await settings.click();
  await expect(mode).toBeFocused();
  await expect(mode).toHaveValue('page');
  await snapshot(page, 'reader-settings');
  await mode.selectOption('width');
  await dialog.getByRole('button', { name: 'Закрыть' }).press('ArrowRight');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(settings).toBeFocused();
  await expectPage(page, 4);
  await page.reload();
  await expectPage(page, 4);
  await expect(page.locator('#paper')).toHaveClass(/\bwide\b/);
  await settings.click();
  await expect(mode).toHaveValue('width');
});

test('a failed image never advances saved progress and can be retried', async ({ page }) => {
  await page.route('**/library/orbit/5.jpg', route => route.fulfill({ status: 503 }));
  await openReader(page, 4);
  await page.keyboard.press('ArrowRight');
  const failure = page.getByText('Не удалось загрузить страницу', { exact: true });
  await expect(failure).toBeVisible();
  await expect(page).toHaveURL('/#read/orbit/4');
  await page.getByRole('button', { name: 'В библиотеку' }).click();
  await page.getByRole('link', { name: /Продолжить · Орбита .*Стр\. 4 из 8/ }).click();
  await expectPage(page, 4);
  await page.keyboard.press('ArrowRight');
  await expect(failure).toBeVisible();
  await page.unroute('**/library/orbit/5.jpg');
  await page.getByRole('button', { name: 'Повторить', exact: true }).click();
  await expect(failure).toBeHidden();
  await expectPage(page, 5);
});

test('center and edges toggle controls, Escape exits quiet mode first', async ({ page }) => {
  await openReader(page, 2);
  const paper = page.locator('#paper');
  await paper.click();
  await expect(page.locator('#returnBook')).toBeHidden();
  await page.keyboard.press('Escape');
  await expectPage(page, 2);
  const { width, height } = await paper.boundingBox();
  await paper.click({ position: { x: width * 0.9, y: height / 2 } });
  await expect(page.locator('#returnBook')).toBeHidden();
  await paper.click({ position: { x: width * 0.1, y: height / 2 } });
  await expect(page.locator('#returnBook')).toBeVisible();
  await expectPage(page, 2);
});

test('horizontal touch swipes turn exactly one page each way', async ({ page, context }) => {
  await openReader(page, 3);
  const session = await context.newCDPSession(page);
  await session.send('Emulation.setTouchEmulationEnabled', { enabled: true });
  const { x, y, width, height } = await page.locator('#paper').boundingBox();
  async function swipe(direction) {
    for (let i = 0; i <= 6; i++) {
      await session.send('Input.dispatchTouchEvent', {
        type: i === 0 ? 'touchStart' : 'touchMove',
        touchPoints: [{ x: x + width * (0.5 + direction * (i - 3) / 10), y: y + height / 2 }],
      });
    }
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  }
  await swipe(-1);
  await expectPage(page, 4);
  await swipe(1);
  await expectPage(page, 3);
});

async function enterGuided(page, geometry) {
  // Keep the frame geometry independent of the viewport and detector.
  await page.evaluate(result => {
    globalThis.PanelAnalysis.detect = async () => result;
  }, geometry);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.getByRole('button', { name: 'Настройки чтения' }).click();
  await page.getByRole('combobox', { name: 'Режим чтения' }).selectOption('panels');
  await page.keyboard.press('Escape');
  await expect(page.locator('#nextPage')).toHaveAccessibleName('Первый кадр');
}

async function touchGesture(page, context) {
  const session = await context.newCDPSession(page);
  await session.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 2 });
  const { x, y, width, height } = await page.locator('#paper').boundingBox();
  return async (...steps) => {
    for (const [i, offsets] of steps.entries()) {
      await session.send('Input.dispatchTouchEvent', {
        type: i === 0 ? 'touchStart' : 'touchMove',
        touchPoints: offsets.map((offset, id) => ({
          x: x + width / 2 + offset, y: y + height / 2, id,
        })),
      });
    }
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };
}

test('guided reading steps through separate balloons without a translation', async ({ page }) => {
  const requests = [];
  const ready = page.waitForResponse('**/api/translation/dialogues');
  await page.route('**/api/translation/dialogues', route => {
    requests.push(route.request().postDataJSON());
    const dialogues = [0.26, 0.1].map(x => ({
      x, y: 0.03, w: 0.06, h: 0.025,
      bubble: { x: x - 0.02, y: 0.02, w: 0.1, h: 0.05 },
    }));
    return route.fulfill({ json: { dialogues } });
  });
  await openReader(page);
  await enterGuided(page, {
    panels: [{ x: 0, y: 0, w: 1, h: 0.1 }, { x: 0, y: 0.1, w: 1, h: 0.9 }],
    dialogues: [],
  });
  const next = page.locator('#nextPage');
  const status = page.locator('#frameStatus');
  await (await ready).finished();
  await next.click();
  await expect(status).toHaveText('Кадр 1 из 2');
  await next.click();
  await expect(status).toHaveText('1/2 · Речь 1/2');
  await next.click();
  await expect(status).toHaveText('1/2 · Речь 2/2');
  expect(requests).toEqual([{ id: 'orbit', page: 1 }]);
});

test('guided reading uses translation boxes on the original and the Russian page', async ({ page }) => {
  const body = new Resvg('<svg xmlns="http://www.w3.org/2000/svg" width="160" height="240"/>').render().asPng();
  await page.route('**/api/translation/orbit', route => route.fulfill({
    json: { ready: [1], pending: [], failed: [] },
  }));
  await page.route('**/api/translation/orbit/1.jpg', route => route.fulfill({
    contentType: 'image/png', body,
    headers: { 'X-Panel-Dialogues': JSON.stringify([{ x: 0.45, y: 0.02, w: 0.1, h: 0.06 }]) },
  }));
  await openReader(page);
  const translate = page.locator('#translatePage');
  await expect(translate).toHaveAccessibleName('Показать перевод');
  await enterGuided(page, {
    panels: [{ x: 0, y: 0, w: 1, h: 0.1 }, { x: 0, y: 0.1, w: 1, h: 0.9 }],
    dialogues: [],
  });
  await page.locator('#nextPage').click();
  await page.locator('#nextPage').click();
  await expect(page.locator('#frameStatus')).toHaveText('1/2 · Речь 1/1');
  await translate.click();
  await expect(page.locator('.translatedPage')).toBeVisible();
  await expect(page.locator('#frameStatus')).toHaveText('1/2 · Речь 1/1');
});

test('guided pinch and pan keep the current view until a fresh squeeze', async ({ page, context }) => {
  await openReader(page);
  await enterGuided(page, {
    panels: [{ x: 0, y: 0, w: 1, h: 0.1 }, { x: 0, y: 0.1, w: 1, h: 0.9 }],
    dialogues: [{ x: 0.45, y: 0.02, w: 0.1, h: 0.06 }],
  });
  const gesture = await touchGesture(page, context);
  const pose = () => page.locator('#pageImage').evaluate(image => {
    const matrix = new globalThis.DOMMatrixReadOnly(globalThis.getComputedStyle(image).transform);
    return { scale: matrix.a, left: matrix.e };
  });
  const status = page.locator('#frameStatus');
  for (const label of ['', 'Кадр 1 из 2', '1/2 · Речь 1/1']) {
    if (label) await page.locator('#nextPage').click();
    await expect(status).toHaveText(label);
    const base = await pose();
    await gesture([-40, 40], [-65, 65], [-100, 100]);
    await expect.poll(async () => (await pose()).scale).toBeGreaterThan(base.scale * 2);
    if (label === 'Кадр 1 из 2') {
      const zoom = await pose();
      await gesture([0], [-32], [-70]);
      await expect.poll(async () => (await pose()).left).toBeLessThan(zoom.left);
    }
    await gesture([-110, 110], [-55, 55], [-20, 20]);
    await expect.poll(pose).toEqual(base);
    await expect(status).toHaveText(label);
    await expectPage(page, 1);
  }
  await gesture([-80, 80], [-40, 40]);
  await expect(status).toHaveText('');
  await expect(page.locator('#nextPage')).toHaveAccessibleName('Первый кадр');
  await expectPage(page, 1);
});

// Compare the settled canvas with an ordinary draw of the same original at
// the same object-fit size. The synthetic corner tests both axes independently.
async function expectSharperEdges(detail) {
  await expect(detail).toBeVisible();
  const { edges, ratio, dpr } = await detail.evaluate(canvas => {
    const doc = canvas.ownerDocument;
    const image = doc.querySelector('#pageImage');
    const rect = image.getBoundingClientRect();
    const crop = canvas.getBoundingClientRect();
    const scale = Math.min(rect.width / image.naturalWidth, rect.height / image.naturalHeight);
    const reference = doc.createElement('canvas');
    reference.width = canvas.width;
    reference.height = canvas.height;
    const ctx = reference.getContext('2d');
    ctx.scale(canvas.width / crop.width, canvas.height / crop.height);
    const w = image.naturalWidth * scale, h = image.naturalHeight * scale;
    const x = rect.x + (rect.width - w) / 2 - crop.x;
    const y = rect.y + (rect.height - h) / 2 - crop.y;
    ctx.drawImage(image, x, y, w, h);
    const cx = Math.round((x + 41 * scale) * canvas.width / crop.width);
    const cy = Math.round((y + 61 * scale) * canvas.height / crop.height);
    function measure(surface, horizontal) {
      const pixels = surface.getImageData(cx - 24, cy - 24, 48, 48).data;
      const sample = i => pixels[4 * (horizontal ? 44 * 48 + i : i * 48 + 44)];
      let energy = 0, moment = 0;
      for (let i = 1; i < 48; i++) {
        const slope = sample(i) - sample(i - 1);
        energy += slope * slope;
        moment += i * slope;
      }
      return { energy, center: moment / (sample(47) - sample(0)) };
    }
    const edges = [true, false].map(axis => ({
      plain: measure(ctx, axis), sharp: measure(canvas.getContext('2d'), axis),
    }));
    return { edges, ratio: canvas.width / crop.width, dpr: doc.defaultView.devicePixelRatio };
  });
  expect(ratio).toBeCloseTo(dpr, 2);
  for (const { plain, sharp } of edges) {
    expect(plain.energy).toBeGreaterThan(0);
    expect(sharp.energy).toBeGreaterThan(plain.energy);
    expect(Math.abs(sharp.center - plain.center)).toBeLessThan(0.5);
  }
}

async function checkDetail({ page, context }) {
  const body = new Resvg(`<svg xmlns="http://www.w3.org/2000/svg" width="160" height="240">
    <rect width="160" height="240" fill="#404040"/>
    <rect x="41" y="61" width="119" height="179" fill="#c0c0c0"/>
  </svg>`).render().asPng();
  await page.route('**/library/orbit/1.jpg', route => route.fulfill({ contentType: 'image/png', body }));
  await page.route('**/api/translation/orbit', route => route.fulfill({
    json: { ready: [1], pending: [], failed: [] },
  }));
  await page.route('**/api/translation/orbit/1.jpg', route => route.fulfill({ contentType: 'image/png', body }));
  await openReader(page);
  const translate = page.locator('#translatePage');
  await expect(translate).toHaveAccessibleName('Показать перевод');
  await enterGuided(page, {
    panels: [{ x: 0, y: 0, w: 0.5, h: 0.5 }, { x: 0.5, y: 0, w: 0.5, h: 0.5 }],
    dialogues: [],
  });
  await page.locator('#nextPage').click();
  const detail = page.locator('#paper canvas.readerDetail');
  await expectSharperEdges(detail);
  const gesture = await touchGesture(page, context);
  const initial = await detail.elementHandle();
  await gesture([-40, 40], [-60, 60], [-80, 80]);
  await expect.poll(() => initial.evaluate(element => element.isConnected)).toBe(false);
  await expectSharperEdges(detail);
  await translate.click();
  await expect(page.locator('.translatedPage')).toBeVisible();
  await expect(detail).toHaveCount(0);
  await translate.click();
  await expectSharperEdges(detail);
  await page.locator('#nextSheet').click();
  await expectPage(page, 2);
  await expect(detail).toHaveCount(0);
}

test('settled close-ups sharpen original edges without shifting them', checkDetail);
test.describe('high density screen', () => {
  test.use({ deviceScaleFactor: 2 });
  test('settled close-ups preserve device pixel alignment', checkDetail);
});

test('touches between the forward arrow and translation do nothing', async ({ page, context }) => {
  // Exercise a three-digit counter even on the narrowest toolbar.
  await page.route('**/library/index.json', route => route.fulfill({
    json: [{ id: 'orbit', title: 'Орбита', pages: 330 }],
  }));
  await page.route('**/library/orbit/14*.jpg', route => route.continue({
    url: new URL('/library/orbit/3.jpg', route.request().url()).href,
  }));
  await page.route('**/api/translation/orbit', route => route.fulfill({
    json: { ready: [143, 144], pending: [], failed: [] },
  }));
  await page.route('**/api/translation/orbit/*.jpg', route => route.continue({
    url: new URL('/library/orbit/7.jpg', route.request().url()).href,
  }));
  await page.goto('/#read/orbit/143');
  const folio = page.locator('#folio');
  await expect(folio).toHaveText('143 / 330');
  const session = await context.newCDPSession(page);
  await session.send('Emulation.setTouchEmulationEnabled', { enabled: true });
  const translate = page.locator('#translatePage');
  await expect(translate).toHaveAccessibleName('Показать перевод');
  async function tap(x, y) {
    await session.send('Input.dispatchTouchEvent', {
      type: 'touchStart', touchPoints: [{ x, y, radiusX: 9, radiusY: 9 }],
    });
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  }
  async function checkGap(guided) {
    const arrow = page.locator(guided ? '#nextSheet' : '#nextPage');
    const left = await arrow.boundingBox();
    const right = await translate.boundingBox();
    const edge = left.x + left.width;
    const y = left.y + left.height / 2;
    expect(await folio.locator('span').evaluate(text => text.scrollWidth <= text.clientWidth)).toBe(true);
    expect(right.x - edge).toBeGreaterThanOrEqual(guided ? 16 : 4);
    for (const button of [left, right]) {
      expect(button.width).toBeGreaterThanOrEqual(44);
      expect(button.height).toBeGreaterThanOrEqual(44);
      expect(button.x + button.width).toBeLessThanOrEqual(page.viewportSize().width);
    }
    for (const x of [edge + 1.5, (edge + right.x) / 2, right.x - 1.5]) {
      await tap(x, y);
      await expect(translate).toHaveAttribute('aria-pressed', 'false');
      await expect(folio).toHaveText('143 / 330');
    }
  }
  await checkGap(false);
  await page.getByRole('button', { name: 'Настройки чтения' }).click();
  await page.getByRole('combobox', { name: 'Режим чтения' }).selectOption('panels');
  await page.keyboard.press('Escape');
  await expect(page.locator('#nextSheet')).toBeVisible();
  const viewport = page.viewportSize();
  if (viewport.width < viewport.height) {
    for (const width of [320, 360]) {
      await page.setViewportSize({ width, height: viewport.height });
      await checkGap(true);
    }
    await page.setViewportSize(viewport);
  }
  await checkGap(true);
  const button = await translate.boundingBox();
  await tap(button.x + button.width / 2, button.y + button.height / 2);
  await expect(translate).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('img', { name: 'Орбита · Страница 143 · Перевод' })).toBeVisible();
  const next = await page.locator('#nextSheet').boundingBox();
  await tap(next.x + next.width / 2, next.y + next.height / 2);
  await expect(page.getByRole('img', { name: 'Орбита · Страница 144 · Перевод' })).toBeVisible();
  await expect(translate).toHaveAttribute('aria-pressed', 'true');
});
