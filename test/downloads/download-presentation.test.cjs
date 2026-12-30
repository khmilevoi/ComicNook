const test = require('node:test');
const assert = require('node:assert/strict');
const {
  backgroundProgress,
  bytes,
  launchLabel,
  panelNotice,
  statusLine,
} = require('../../src/downloads/download-presentation.ts');

const item = { done: 2, total: 3, bytes: 1536, reused: 0, ru: 0 };

test('download sizes keep binary units and Russian rounding at unit boundaries', () => {
  for (const [size, label] of [
    [0, '0 Б'],
    [512, '0,5 КиБ'],
    [1280, '1,25 КиБ'],
    [10 * 1024 + 256, '10,3 КиБ'],
    [2 ** 20, '1 МиБ'],
    [2 ** 30, '1 ГиБ'],
  ]) {
    assert.equal(bytes(size), label);
  }
});

test('labels distinguish a finished book from partial downloads and manual errors', () => {
  for (const [status, text] of [
    ['downloading', 'Загрузка'],
    ['waiting', 'Ждём связи с платой'],
    ['paused', 'Пауза'],
  ]) {
    assert.equal(statusLine({ ...item, status }), text + ' · 2 из 3 стр. · 1,5 КиБ');
  }
  assert.equal(
    statusLine({ ...item, status: 'error', arc: true, error: 'Нет места' }),
    'Арка · Ошибка · 2 из 3 стр. · 1,5 КиБ — Нет места',
  );
  const ready = { ...item, status: 'ready', done: 3, smart: true, reused: 1 };
  assert.equal(
    statusLine({ ...ready, ru: 2 }, 'Переводим'),
    'Авто · Скачано · 3 стр. · 1,5 КиБ · Общих стр. 1 · RU 2/3 · Переводим',
  );
  assert.equal(
    statusLine({ ...ready, ru: 3 }, 'Переводим'),
    'Авто · Скачано · 3 стр. · 1,5 КиБ · Общих стр. 1 · RU 3/3',
  );
});

test('При ошибке отдельно показаны переводы на устройстве и готовые на плате', () => {
  const book = { ...item, smart: true, status: 'ready', done: 198, total: 198 };
  const error = 'Ошибка перевода на стр. 42, 192';
  for (const ru of [0, 27, 196]) {
    assert.equal(
      statusLine({ ...book, ru }, error, 196),
      'Авто · Скачано · 198 стр. · 1,5 КиБ · На устройстве RU ' +
        ru +
        '/198 · На плате RU 196/198 · ' +
        error,
    );
  }
  assert.equal(statusLine(book), 'Авто · Скачано · 198 стр. · 1,5 КиБ');
});

test('background network meter handles a known zero value and an unknown total differently', () => {
  const network = { phase: 'network', downloaded: 0, total: 2048 };
  assert.deepEqual(backgroundProgress(item, network), {
    text: 'В фоне · 0 Б из 2 КиБ',
    max: 2048,
    value: 0,
  });
  assert.equal(launchLabel(item, { ...network, downloaded: 512 }), '25%');
  const unknown = { ...network, downloaded: 1024, total: 0 };
  assert.deepEqual(backgroundProgress(item, unknown), {
    text: 'В фоне · 1 КиБ',
    max: 1,
    value: null,
  });
  assert.equal(launchLabel(item, unknown), '66%');
});

test('saving uses the leading page count and stops displaying the byte percentage', () => {
  for (const [downloaded, done] of [
    [1, 2],
    [3, 3],
  ]) {
    const saving = { phase: 'processing', downloaded, total: 0 };
    assert.deepEqual(backgroundProgress(item, saving), {
      text: 'Сохранение · ' + done + ' из 3 стр.',
      max: 3,
      value: done,
    });
    assert.equal(launchLabel(item, saving), 'Сохранение');
    assert.equal(launchLabel(undefined, saving), 'Загрузки');
  }
});

test('connecting and stopping have indeterminate meters and preserve the previous scale', () => {
  assert.deepEqual(backgroundProgress(item, undefined), {
    text: 'Подготовка загрузки…',
    value: null,
  });
  assert.deepEqual(backgroundProgress(item, { phase: 'stopping' }), {
    text: 'Останавливаем…',
    value: null,
  });
});

test('panel notice prioritizes background, active tab, waiting queue and offline in that order', () => {
  const idle = { active: null, background: null, items: [] };
  const waiting = { ...idle, items: [{ status: 'waiting' }] };
  const active = { ...waiting, active: 'orbit' };
  const background = { ...active, background: { id: 'orbit' } };
  assert.equal(panelNotice(idle, null, false), '');
  assert.equal(panelNotice(idle, null, true), 'Нет связи с платой. Скачанное можно читать.');
  assert.equal(
    panelNotice(waiting, null, true),
    'Загрузка продолжится автоматически, когда плата снова будет доступна.',
  );
  assert.equal(
    panelNotice(active, null, true),
    'Фоновая загрузка недоступна. Оставь Panel открытым.',
  );
  assert.equal(panelNotice(background, null, true), 'Подключаем фоновую загрузку…');
  for (const [phase, text] of [
    ['network', 'Можно свернуть Panel. Оставайся в домашней сети до конца передачи.'],
    ['processing', 'Сохраняем страницы для чтения без сети. Можно свернуть Panel.'],
    ['stopping', 'Останавливаем передачу и сохраняем полученные страницы.'],
  ]) {
    assert.equal(panelNotice(background, { phase }, true), text);
  }
});
