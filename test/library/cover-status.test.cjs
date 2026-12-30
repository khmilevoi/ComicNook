const test = require('node:test');
const assert = require('node:assert/strict');
const { component, jsx } = require('../helpers/component.cjs');
const { scriptSource } = require('../../tools/script-source.cjs');
const { runInNewContext } = require('node:vm');
const { BookCard } = component('library/book-card', { '@reatom/jsx': jsx });

function coverMarks(link) {
  const cover = link.children.props.children[0]();
  const [, , marks] = cover.props.children;
  return marks.map((render) => render()).filter(Boolean);
}

function renderCard(downloaded) {
  const view = BookCard({
    id: '100',
    title: 'Выпуск',
    cover: { id: '100', title: 'Выпуск' },
    href: '#read/sample/1',
    label: 'Читать Выпуск на плате',
    onBoard: true,
    downloaded,
  });
  const link = view.props.children[0].props;
  const labels = [],
    icons = [];
  for (const tag of coverMarks(link)) {
    assert.equal(tag.props.role, 'img');
    assert.equal(tag.props.title, tag.props['aria-label']);
    labels.push(tag.props['aria-label']);
    const icon = tag.props.children;
    assert.equal(icon.type, 'svg:svg');
    assert.equal(icon.props.children.type, 'svg:use');
    icons.push(icon.props.children.props.href);
  }
  return { labels, icons, description: link['aria-description']() };
}

test('download refreshes preserve the board icon and never duplicate the download icon', () => {
  const saved = {
    labels: ['На плате', 'Скачано'],
    icons: ['#server', '#download'],
    description: 'Скачано',
  };
  const online = { labels: ['На плате'], icons: ['#server'], description: undefined };
  assert.deepEqual(renderCard(false), online);
  assert.deepEqual(renderCard(true), saved);
  assert.deepEqual(renderCard(true), saved);
  assert.deepEqual(renderCard(false), online);
});

test('Карточка выпуска сохраняет диапазон, закладку арки и переход с модификатором', () => {
  const issue = { id: '123', title: 'Выпуск' };
  const book = { id: 'volume', title: 'Том', pages: 90, opened: 1, page: 45 };
  const copy = { book, page: 16, last: 25 };
  const queue = { key: 'guide:branch', bookmarked: true, books: [issue], cursor: 0, page: 19 };
  const calls = [];
  const bookCard = runInNewContext(scriptSource('library/shelf') + '\nbookCard;', {
    window: {
      addEventListener() {},
      PanelDownloads: {
        saved: (...args) => {
          calls.push(args);
          return true;
        },
      },
      PanelArcs: { open: (...args) => calls.push(args) },
    },
    series: '',
    localTab: '@local',
    bestCopy: () => copy,
    activeQueueForIssue: () => queue,
    chapterURL: () => '#read/volume/16',
    persist: () => calls.push('persist'),
  });
  const article = BookCard(bookCard(issue));
  assert.deepEqual(calls, [['volume', 16, 25]]);
  assert.equal(article.props['attr:data-first'](), 16);
  assert.equal(article.props['attr:data-last'](), 25);
  assert.equal(article.props['attr:data-source'](), 'volume');
  assert.equal(article.props['attr:data-issue'](), '123');
  const link = article.props.children[0].props;
  assert.equal(link['attr:href'](), '#read/volume/16');
  assert.equal(link['aria-description'](), 'Скачано');
  assert.equal(link['aria-label'](), 'Читать Выпуск на плате · Читаю · Страница 4 из 10');
  const progress = coverMarks(link).find(
    (child) => child?.props?.class === 'progress issueProgress',
  );
  assert.equal(progress.props.children.props['style:width'], '40%');
  link['on:click']({ preventDefault: () => calls.push('prevent') });
  assert.deepEqual(calls.slice(1), ['prevent', ['guide:branch', '123']]);
  for (const key of ['ctrlKey', 'metaKey', 'altKey', 'shiftKey']) link['on:click']({ [key]: true });
  assert.deepEqual(calls.slice(3), Array(4).fill('persist'));
  issue.read = true;
  assert.equal(bookCard(issue).progress, undefined);
});
