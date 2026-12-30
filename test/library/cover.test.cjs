const { component, jsx } = require('../helpers/component.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const { scriptSource } = require('../../tools/script-source.cjs');
const { runInNewContext } = require('node:vm');

const { Cover } = component('shared/cover', { '@reatom/jsx': jsx });
const { shelfCover: bindCover } = component('library/book-card', { '@reatom/jsx': jsx });

test('Полка переиспользует загруженную обложку и обновляет её после ошибки или смены издания', () => {
  let cover = { id: 'a', title: 'Выпуск', cover: 'issue.jpg', fallback: 'a.jpg' };
  const draw = bindCover(
    () => ({ cover }),
    ({ cover: src }) => ({
      src,
      querySelector(selector) {
        assert.equal(selector, 'img');
        return this.src ? { getAttribute: name => name === 'src' && this.src } : null;
      },
    }),
  );
  const first = draw();
  cover = { ...cover };
  assert.equal(draw(), first);
  first.src = cover.fallback;
  assert.equal(draw(), first);
  for (const patch of [{}, { fallback: 'b.jpg' }, { id: 'b' }]) {
    const previous = draw();
    cover = { ...cover, ...patch };
    assert.notEqual(draw(), previous);
    assert.equal(draw().src, 'issue.jpg');
  }
  const poster = draw();
  poster.src = null;
  cover = { ...cover };
  assert.notEqual(draw(), poster);
});

function coverFixture(model) {
  const [image, badge] = Cover({ model }).props.children;
  return () => [image(), badge()];
}

test('Смена издания или резервной обложки сбрасывает ошибки общих адресов', () => {
  const issue = { id: 'a', title: 'Выпуск', cover: 'issue.jpg', fallback: 'a.jpg', number: '3' };
  const draw = coverFixture(issue);
  const [first, noBadge] = draw();
  assert.equal(first.props.src, 'issue.jpg');
  assert.ok(!noBadge);
  first.props['on:error']();
  const [volume, badge] = draw();
  assert.equal(volume.props.src, 'a.jpg');
  assert.equal(badge.props.children, '№3');
  volume.props['on:error']();
  assert.equal(draw()[0].props.class, 'poster');
  const other = { ...issue, fallback: 'b.jpg' };
  const redraw = coverFixture(other);
  const [retry] = redraw();
  assert.equal(retry.props.src, 'issue.jpg');
  retry.props['on:error']();
  assert.equal(redraw()[0].props.src, 'b.jpg');
  assert.equal(coverFixture({ ...other, id: 'b' })()[0].props.src, 'issue.jpg');
});

test('После восстановления связи полка повторяет запрос по прежнему адресу', () => {
  const shelfCover = runInNewContext(scriptSource('library/shelf') + '\nshelfCover;', {
    window: { addEventListener() {} },
  });
  const book = { id: 'volume', title: 'Том', cover: 'cover.jpg', pages: 10 };
  for (const copy of [undefined, { book, page: 1, last: 10 }]) {
    const model = shelfCover(book, copy);
    const draw = coverFixture(model);
    draw()[0].props['on:error']();
    assert.equal(draw()[0].props.class, 'poster');
    assert.equal(coverFixture(shelfCover(book, copy))()[0].props.src, 'cover.jpg');
  }
});

test('Без адреса изображения отображается заглушка с названием и идентификатором', () => {
  const [poster] = coverFixture({ id: '12', title: 'Выпуск' })();
  assert.equal(poster.props.class, 'poster');
  assert.equal(poster.props.children[1].props.children, 'Выпуск');
  assert.equal(poster.props.children[2].props.children, 'ID 12');
});
