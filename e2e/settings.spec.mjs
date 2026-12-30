import { test, expect } from './fixtures.mjs';

async function openSettings(page) {
  const button = page.locator('#openReaderSettings');
  await expect(button).toHaveAccessibleName('Настройки чтения');
  const dialog = page.getByRole('dialog', { name: 'Настройки чтения' });
  const mode = dialog.getByRole('combobox', { name: 'Режим чтения' });
  const motion = dialog.getByRole('combobox', { name: 'Переход между кадрами' });
  const smart = dialog.getByRole('checkbox', { name: 'Умное приближение диалогов' });
  const smooth = dialog.getByRole('checkbox', { name: 'Плавное движение между репликами' });
  await expect(button).toHaveAttribute('aria-expanded', 'false');
  await button.click();
  await expect(button).toHaveAttribute('aria-expanded', 'true');
  await expect(mode).toBeFocused();
  return { button, dialog, mode, motion, smart, smooth };
}

async function settingsSnapshot(dialog, name, bottom = false) {
  await dialog.evaluate(async (element, bottom) => {
    await document.fonts.ready;
    element.scrollTop = bottom ? element.scrollHeight : 0;
  }, bottom);
  await expect(dialog).toHaveScreenshot(name + '.png');
}

async function expectPage(page) {
  await expect(page.getByRole('img', { name: 'Орбита · Страница 4' })).toBeVisible();
  await page.locator('#pageImage').evaluate((image) => image.decode());
  await expect(page.locator('#paper')).not.toHaveClass(/\bloading\b/);
  await expect(page.locator('#folio')).toHaveText('4 / 8');
}

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto('/#read/orbit/4');
  await expectPage(page);
});

test('Движение кадра и приближение диалогов сохраняются независимо', async ({ page }) => {
  const { button, dialog, mode, motion, smart, smooth } = await openSettings(page);
  await expect(mode).toHaveValue('page');
  await expect(motion).toHaveValue('instant');
  await expect(smart).toBeHidden();
  await expect(smooth).toBeHidden();
  await mode.selectOption('panels');
  await expect(page.locator('#paper')).toHaveClass(/\bguided\b/);
  await expect(smart).toBeChecked();
  await expect(smooth).toBeChecked();
  await motion.selectOption('smooth');
  const hint = dialog.locator('#motionHint .shift');
  await expect(hint).toBeVisible();
  await expect(motion).toHaveAccessibleDescription(await hint.textContent());
  await settingsSnapshot(dialog, 'guided-smooth');
  if (test.info().project.name === 'landscape') {
    const heading = dialog.getByRole('heading', { name: 'Настройки чтения' });
    const top = (await heading.boundingBox()).y;
    await settingsSnapshot(dialog, 'guided-controls', true);
    await expect(smooth).toBeInViewport({ ratio: 1 });
    expect(await dialog.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
    expect((await heading.boundingBox()).y).toBe(top);
  }
  await smooth.uncheck();
  await motion.selectOption('cinematic');
  await expect(hint).toBeHidden();
  await expect(smooth).not.toBeChecked();
  await smart.uncheck();
  await expect(smooth).toBeHidden();
  await settingsSnapshot(dialog, 'guided-without-dialogues');
  await dialog.getByRole('button', { name: 'Закрыть' }).click();
  await expect(button).toBeFocused();
  await expect(button).toHaveAttribute('aria-expanded', 'false');
  await page.reload();
  await expectPage(page);
  await openSettings(page);
  await expect(mode).toHaveValue('panels');
  await expect(motion).toHaveValue('cinematic');
  await expect(smart).not.toBeChecked();
  await expect(smooth).toBeHidden();
  await smart.check();
  await expect(smooth).toBeVisible();
  await expect(smooth).not.toBeChecked();
  await mode.selectOption('width');
  await expect(smart).toBeHidden();
  await expect(smooth).toBeHidden();
  await mode.selectOption('panels');
  await expect(smart).toBeChecked();
  await expect(smooth).not.toBeChecked();
  await page.keyboard.press('Escape');
  await expect(button).toBeFocused();
  await expectPage(page);
});

test('Системное уменьшение движения меняет подсказку и сохраняет выбранный переход', async ({
  page,
}) => {
  const { dialog, motion } = await openSettings(page);
  await motion.selectOption('smooth');
  const shift = dialog.locator('#motionHint .shift');
  const reduced = dialog.locator('#motionHint .reduced');
  await expect(shift).toBeVisible();
  await expect(reduced).toBeHidden();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(reduced).toBeVisible();
  await expect(shift).toBeHidden();
  await expect(motion).toHaveAccessibleDescription(await reduced.textContent());
  await expect(motion).toHaveValue('smooth');
  await expect(dialog).toHaveCSS('animation-name', 'none');
  await settingsSnapshot(dialog, 'reduced-motion');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await expect(reduced).toBeHidden();
  await expect(shift).toBeVisible();
  await expect(motion).toHaveValue('smooth');
});

test('Старое значение «Без анимации» отключает движение реплик только до явного выбора', async ({
  page,
}) => {
  await page.evaluate(() => {
    localStorage.setItem('panel.readingMode', 'panels');
    localStorage.setItem('panel.readingMotion', 'instant');
    localStorage.removeItem('panel.dialogueMotion');
  });
  await page.reload();
  await expectPage(page);
  const { motion, smooth } = await openSettings(page);
  await expect(smooth).toBeVisible();
  await expect(smooth).not.toBeChecked();
  await motion.selectOption('smooth');
  await page.reload();
  await expectPage(page);
  await openSettings(page);
  await expect(motion).toHaveValue('smooth');
  await expect(smooth).not.toBeChecked();
  await smooth.check();
  await motion.selectOption('instant');
  await page.reload();
  await expectPage(page);
  await openSettings(page);
  await expect(motion).toHaveValue('instant');
  await expect(smooth).toBeChecked();
});

test('Открытие настроек скрывает ввод номера, щелчок вне окна сохраняет прокрутку', async ({
  page,
}) => {
  await page.locator('#folio').click();
  await expect(page.locator('#jump')).toBeFocused();
  const { button, dialog, mode } = await openSettings(page);
  await expect(page.locator('#jumpForm')).toBeHidden();
  await mode.selectOption('width');
  await page.keyboard.press('Escape');
  const paper = page.locator('#paper');
  await expect(paper).toHaveClass(/\bwide\b/);
  const position = await paper.evaluate((element) => {
    element.scrollTop = 100;
    return element.scrollTop;
  });
  if (test.info().project.name === 'landscape') expect(position).toBeGreaterThan(0);
  await openSettings(page);
  await page.mouse.click(5, 5);
  await expect(dialog).toBeHidden();
  await expect(button).toBeFocused();
  await expect(paper).toHaveJSProperty('scrollTop', position);
  await expectPage(page);
});

test('Неизвестные режимы сбрасываются, переход по ссылке закрывает настройки', async ({ page }) => {
  await page.evaluate(() => {
    localStorage.setItem('panel.readingMode', 'unknown-mode');
    localStorage.setItem('panel.readingMotion', 'unknown-motion');
  });
  await page.reload();
  await expectPage(page);
  const { button, dialog, mode, motion } = await openSettings(page);
  await expect(mode).toHaveValue('page');
  await expect(motion).toHaveValue('instant');
  await page.goto('/#read/orbit/5');
  await expect(dialog).toBeHidden();
  await expect(button).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByRole('img', { name: 'Орбита · Страница 5' })).toBeVisible();
});

test('При отказе хранилища настройки действуют до перезагрузки', async ({ page }) => {
  await page.addInitScript(() => {
    const keys = new Set([
      'panel.readingMode',
      'panel.readingMotion',
      'panel.smartDialogues',
      'panel.dialogueMotion',
    ]);
    for (const method of ['getItem', 'setItem']) {
      const original = Storage.prototype[method];
      Storage.prototype[method] = function (key, ...args) {
        if (this === localStorage && keys.has(key)) throw new DOMException(key, 'SecurityError');
        return original.call(this, key, ...args);
      };
    }
  });
  await page.reload();
  await expectPage(page);
  const { mode, motion, smart, smooth } = await openSettings(page);
  await expect(mode).toHaveValue('page');
  await mode.selectOption('panels');
  await motion.selectOption('smooth');
  await smooth.uncheck();
  await smart.uncheck();
  await page.keyboard.press('Escape');
  await openSettings(page);
  await expect(mode).toHaveValue('panels');
  await expect(motion).toHaveValue('smooth');
  await expect(smart).not.toBeChecked();
  await smart.check();
  await expect(smooth).not.toBeChecked();
  await page.reload();
  await expectPage(page);
  await openSettings(page);
  await expect(mode).toHaveValue('page');
  await expect(motion).toHaveValue('instant');
  await mode.selectOption('panels');
  await expect(smart).toBeChecked();
  await expect(smooth).toBeChecked();
});

test('Смена ориентации сохраняет кадр и настройки, уменьшение движения отключает наплыв', async ({
  page,
}) => {
  await page.evaluate(() => {
    globalThis.PanelAnalysis.detect = async () => ({
      panels: [
        { x: 0, y: 0, w: 1, h: 0.5 },
        { x: 0, y: 0.5, w: 1, h: 0.5 },
      ],
      dialogues: [],
    });
  });
  const { mode, motion, dialog } = await openSettings(page);
  await mode.selectOption('panels');
  await motion.selectOption('cinematic');
  await page.keyboard.press('Escape');
  const next = page.locator('#nextPage');
  const status = page.locator('#frameStatus');
  await expect(next).toHaveAccessibleName('Первый кадр');
  // Проверяем слой в том же событии, пока браузер не успел завершить переход.
  const advance = () =>
    next.evaluate((button) => {
      button.click();
      return !!document.querySelector('#paper > canvas[aria-hidden="true"]');
    });
  expect(await advance()).toBe(true);
  await expect(page.locator('#paper > canvas')).toHaveCount(0);
  await expect(status).toHaveText('Кадр 1 из 2');
  await openSettings(page);
  const { width, height } = page.viewportSize();
  await page.setViewportSize({ width: height, height: width });
  await expect(dialog).toBeInViewport();
  await expect(mode).toBeFocused();
  await expect(mode).toHaveValue('panels');
  await expect(motion).toHaveValue('cinematic');
  await settingsSnapshot(dialog, 'rotated-cinematic');
  await page.keyboard.press('Escape');
  await expect(status).toHaveText('Кадр 1 из 2');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  expect(await advance()).toBe(false);
  await expect(status).toHaveText('Кадр 2 из 2');
  await expectPage(page);
});
