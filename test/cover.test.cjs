const { component } = require('./component.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const { scriptSource } = require('../tools/script-source.cjs');
const { runInNewContext } = require('node:vm');

function coverFixture() {
  let state;
  const { Cover } = component('cover', {
    'preact/hooks': {
      useState: (initial) => [
        state ?? initial,
        (value) => {
          state = value;
        },
      ],
    },
  });
  let key;
  return (model) => {
    const image = Cover({ model }).props.children[0];
    if (image.key !== key) state = undefined;
    key = image.key;
    return image.type(image.props).props.children;
  };
}

test('Смена издания или резервной обложки сбрасывает ошибки общих адресов', () => {
  const draw = coverFixture();
  const issue = { id: 'a', title: 'Выпуск', cover: 'issue.jpg', fallback: 'a.jpg', number: '3' };
  const [first, noBadge] = draw(issue);
  assert.equal(first.props.src, 'issue.jpg');
  assert.ok(!noBadge);
  first.props.onError();
  const [volume, badge] = draw(issue);
  assert.equal(volume.props.src, 'a.jpg');
  assert.equal(badge.props.children, '№3');
  volume.props.onError();
  assert.equal(draw(issue)[0].props.class, 'poster');
  const other = { ...issue, fallback: 'b.jpg' };
  const [retry] = draw(other);
  assert.equal(retry.props.src, 'issue.jpg');
  retry.props.onError();
  assert.equal(draw(other)[0].props.src, 'b.jpg');
  assert.equal(draw({ ...other, id: 'b' })[0].props.src, 'issue.jpg');
});

test('После восстановления связи полка повторяет запрос по прежнему адресу', () => {
  const shelfCover = runInNewContext(scriptSource('shelf') + '\nshelfCover;', {
    window: { addEventListener() {} },
  });
  const book = { id: 'volume', title: 'Том', cover: 'cover.jpg', pages: 10 };
  for (const copy of [undefined, { book, page: 1, last: 10 }]) {
    const draw = coverFixture();
    const model = shelfCover(book, copy);
    draw(model)[0].props.onError();
    assert.equal(draw(model)[0].props.class, 'poster');
    assert.equal(draw(shelfCover(book, copy))[0].props.src, 'cover.jpg');
  }
});

test('Без адреса изображения отображается заглушка с названием и идентификатором', () => {
  const [poster] = coverFixture()({ id: '12', title: 'Выпуск' });
  assert.equal(poster.props.class, 'poster');
  assert.equal(poster.props.children[1].props.children, 'Выпуск');
  assert.equal(poster.props.children[2].props.children, 'ID 12');
});
