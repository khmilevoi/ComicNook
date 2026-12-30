const {exampleProfile} = require('../helpers/profile.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} = require('node:fs');
const {tmpdir} = require('node:os');
const {join} = require('node:path');
const {assignArcs} = require('../../tools/catalog-arcs.mjs');

const book = (id, arc) => ({id, title: 'Орбита', pages: 1, ...(arc === undefined ? {} : {arc})});

test('первичная сборка создаёт одиночные арки и сохраняет явную привязку', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'panel-catalog-'));
  t.after(() => rmSync(cwd, {recursive: true, force: true}));
  const stage = join(cwd, '.panel-stage');
  const rows = [book('alpha'), book('beta'), book('gamma', {id: 'alpha'})];
  for (const {id} of rows) {
    const dir = join(stage, 'library', id);
    mkdirSync(dir, {recursive: true});
    for (const file of ['cover.jpg', '1.jpg']) writeFileSync(join(dir, file), 'test');
  }
  writeFileSync(join(stage, 'pdfs.json'), JSON.stringify(rows));
  execFileSync(process.execPath, [require.resolve('../../tools/catalog.mjs'), '--preview'], {cwd});
  const index = JSON.parse(readFileSync(join(stage, 'library', 'index.json'), 'utf8'));
  assert.deepEqual(index.map(row => row.arc), [
    {id: 'alpha', title: 'Орбита', order: 1},
    {id: 'beta', title: 'Орбита', order: 1},
    {id: 'alpha', title: 'Орбита', order: 2},
  ]);
});

test('пополнение добавляет издание и продолжение, сохраняя порядок и название', () => {
  const existing = [book('first', {id: 'orbit', title: 'Вся история', order: 5})];
  const additions = [book('uk', {id: 'orbit', order: 5, edition: 'UK'}),
    book('second', {id: 'orbit'}), book('third', {id: 'orbit'})];
  const result = assignArcs(existing, additions);
  assert.deepEqual(result.map(row => row.arc), [
    {id: 'orbit', title: 'Вся история', order: 5, edition: 'UK'},
    {id: 'orbit', title: 'Вся история', order: 6},
    {id: 'orbit', title: 'Вся история', order: 7},
  ]);
  assert.deepEqual(assignArcs([...existing, ...result], additions), result);
});

test('ручные арки и главы сохраняются, пополнение следует после последней позиции', () => {
  const rows = ['city-01', 'elara', 'orbit-vol-1'].map(id => book(id));
  assert.deepEqual(assignArcs([], rows, exampleProfile()), rows);
  const [next] = assignArcs([], [book('extra', {id: 'polar-v3'})], exampleProfile());
  assert.deepEqual(next.arc, {id: 'polar-v3', title: 'Polar Trail · Том 3', order: 3});
});

test('неизвестные поля, несовместимые названия и занятые позиции отклоняются', () => {
  const original = book('original', {id: 'orbit', title: 'Орбита', order: 1, edition: 'UK'});
  for (const arc of [null, {}, {id: 'orbit', position: 2}, {id: 'orbit', title: 'Другая'},
    {id: 'orbit', order: 0}, {id: 'orbit', order: 1}, original.arc,
    {id: 'city', order: 3}, {id: 'polar'}]) {
    assert.throws(() => assignArcs([original], [book('next', arc)], exampleProfile()));
  }
});
