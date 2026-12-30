const { scriptSource } = require('../../tools/script-source.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const { runInNewContext } = require('node:vm');

const searchMatcher = runInNewContext(scriptSource('library/shelf') + '\nsearchMatcher;', {
  window: { addEventListener() {} },
  $: () => ({}),
  $$: () => [],
  russian: [['pilots', 'пилоты']],
});

test('Части номера, года и названия ищутся вместе, а # и № задают точный номер', () => {
  const issue = { id: '80561', title: 'Pilots 2099', no: '34.2', year: 2015 };
  for (const query of ['4.2', '4,2', '34', '015', '099', 'ило 4.2', '#34.2', '№ 34,2', '80561']) {
    assert.ok(searchMatcher(query)(issue), query);
  }
  for (const query of ['#34', '№4.2', '#2015', '056', '4.2 неизвестный']) {
    assert.ok(!searchMatcher(query)(issue), query);
  }
});

test('Поиск внутри слов учитывает ё и е, пробелы, дефисы и порядок фрагментов', () => {
  const issue = { id: 'local-example-1', title: 'Чёрный · Человек-пароход #012', chapter: 'Полёт' };
  for (const query of ['ЧЕРН', 'ёрн', 'лет  ловекПА', 'ныйчел', 'аро 12']) {
    assert.ok(searchMatcher(query)(issue), query);
  }
  for (const query of ['example', '12пол', 'чёрн гром']) {
    assert.ok(!searchMatcher(query)(issue), query);
  }
});
