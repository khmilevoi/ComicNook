const {scriptSource} = require('../tools/script-source.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const {runInNewContext} = require('node:vm');

const code = ['issues','order','extra-chapters','editions','arcs'].map(name =>
  scriptSource(name)).join('\n;\n');
const {arcTree,defaults,local} = runInNewContext(code + `
  const defaults = readingOrder(SERIES);
  const localBooks = [...new Set([...volumes.flatMap(v => v.files),...Object.keys(extraChapters)])]
    .map(id => ({id,pages:600}));
  connectEditions();
  ({arcTree,defaults,local:libraryIssues()});
`);

test('flat Doomsday preserves the complete crossover guide without mutating input', () => {
  const source = Object.freeze([...defaults].reverse());
  const tree = arcTree(source);
  assert.deepEqual(tree.books,defaults);
  assert.equal(tree.books[0],defaults[0]);
  assert.equal(tree.children.at(-1).title,'Battleworld (2025)');
});

test('every local issue has one leaf and side stories precede the finale', () => {
  const root = arcTree(local);
  const seen = new Set();
  function check(node) {
    assert.ok(!seen.has(node.id));
    seen.add(node.id);
    assert.ok(node.books.length);
    if (!node.children.length) return;
    assert.deepEqual(node.children.flatMap(child => child.books),node.books);
    node.children.forEach(check);
  }
  check(root);
  assert.equal(root.books.length,local.length);
  assert.deepEqual(new Set(root.books),new Set(local));
  assert.deepEqual(root.books.filter(b => !b.localIssue),defaults);
  const wars = root.children.find(child => child.id === 'secret');
  assert.equal(wars.books[0].title,'Secret Wars #0');
  assert.equal(wars.books.at(-1).title,'Secret Wars #9');
  const side = wars.children[1].children.find(child => child.id === 'side-thors');
  assert.equal(side.books[0].title,'Thors #1');
  assert.equal(arcTree(side.books).children[0].children[0].children[0].id,side.id);
});

test('custom entries survive filtering and empty branches disappear', () => {
  const custom = {id:'123456789',title:'Custom'};
  assert.equal(arcTree([custom]).children[0].books[0],custom);
  assert.equal(arcTree([]).children.length,0);
});
