'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { valid, edit, insertInset, layoutKey } = require('../../sync/jev-geometry.cjs');

const box = (x, y, w, h) => ({ x, y, w, h });
const page = box(0, 0, 1, 1);
const top = box(0, 0, 1, 0.5);
const bottom = box(0, 0.5, 1, 0.5);
const inset = box(0.4, 0.4, 0.2, 0.2);
const cut = (name, seam, index = 0) => ({ name, kind: 'split', remove: [index], seam });
const join = (insert) => ({ name: 'join', kind: 'merge', remove: [0, 1], insert: [insert] });
const diagonal = cut('diagonal', [400, 0, 600, 1000]);
const left = {
  ...box(0, 0, 0.6, 1),
  polygon: [
    [0, 0],
    [0.4, 0],
    [0.6, 1],
    [0, 1],
  ],
};
const right = {
  ...box(0.4, 0, 0.6, 1),
  polygon: [
    [0.4, 0],
    [1, 0],
    [1, 1],
    [0.6, 1],
  ],
};

test('Jev rejects duplicates, cropped polygons, self-intersections and unbounded coordinates', () => {
  for (const panels of [
    [],
    [page, page],
    [page, top, bottom],
    [page, box(0.01, 0.01, 0.98, 0.98)],
    [top, box(0.2, 0.3, 0.7, 0.5)],
    [box(0, 0, 0.001, 1)],
    [box(0, 0, 1, 1.001)],
    [{ ...left, w: 0.59 }],
    [{ ...page, x: NaN }],
    [
      {
        ...page,
        polygon: [
          [0, 0],
          [1, 1],
          [0, 1],
          [1, 0],
        ],
      },
    ],
    [
      {
        ...page,
        polygon: [
          [0, 0],
          [0, 0],
          [1, 0],
          [1, 1],
          [0, 1],
        ],
      },
    ],
    [
      {
        ...page,
        polygon: [
          [0, 0],
          [1, 0],
          [1, 1],
          [0, 1.1],
        ],
      },
    ],
    [
      {
        ...page,
        polygon: [
          [0, 0],
          [1, 0],
          [1, 1],
          [0.5, 0.4],
          [0, 1],
        ],
      },
    ],
    [left, box(0.5, 0, 0.5, 1)],
  ])
    assert.equal(valid(panels), false, JSON.stringify(panels));
  assert.ok(valid([left, right]));
  assert.ok(valid([{ ...left, polygon: left.polygon.toReversed() }, right]));
  assert.ok(valid([{ ...top, h: 0.505 }, bottom]));
});

test('only adjoining raster frames can reserve a shared band along a tilted border', () => {
  assert.ok(valid([box(0, 0, 1, 0.53), box(0, 0.465, 1, 0.535)]));
  assert.ok(valid([box(0, 0, 0.26, 1), box(0.23, 0, 0.77, 0.5), box(0.23, 0.5, 0.77, 0.5)]));
  assert.equal(valid([box(0, 0, 1, 0.56), box(0, 0.47, 1, 0.53)]), false);
  assert.equal(valid([box(0, 0, 0.8, 0.52), box(0.2, 0.48, 0.8, 0.52)]), false);
  assert.equal(valid([box(0, 0, 0.2, 1), box(0.15, 0, 0.85, 1)]), false);
});

test('Jev keeps a confirmed inset inside the parent or across a shared gutter only', () => {
  assert.deepEqual(insertInset([page], inset), [page, inset]);
  assert.deepEqual(insertInset([top, bottom], inset), [top, inset, bottom]);
  assert.deepEqual(insertInset([left, right], inset), [left, inset, right]);
  assert.equal(insertInset([page, inset], inset), null);
  assert.equal(insertInset([page], { ...inset, w: 1 }), null);
  assert.equal(insertInset([left], inset), null);
  assert.equal(insertInset([top], bottom), null);
  assert.equal(insertInset([top], box(0.2, 0.499, 0.15, 0.25)), null);
});

test('several confirmed cuts on one panel preserve original indices and reject slivers', () => {
  const raw = [top, bottom];
  const before = structuredClone(raw);
  const result = edit(raw, [
    cut('right', [750, 0, 750, 500]),
    cut('left', [250, 0, 250, 500]),
    cut('near', [252, 0, 252, 500]),
    cut('duplicate', [750, 0, 750, 500]),
    cut('bottom', [0, 750, 1000, 750], 1),
  ]);
  assert.deepEqual(result.panels, [
    box(0, 0, 0.25, 0.5),
    box(0.25, 0, 0.5, 0.5),
    box(0.75, 0, 0.25, 0.5),
    box(0, 0.5, 1, 0.25),
    box(0, 0.75, 1, 0.25),
  ]);
  assert.deepEqual(result.applied, ['right', 'left', 'bottom']);
  assert.deepEqual(result.conflicts, ['near', 'duplicate']);
  assert.deepEqual(raw, before);
});

test('a short tilted stem stops at the T junction and never cuts the opposite frame', () => {
  const stem = cut('stem', [350, 0, 500, 500]);
  const bar = cut('bar', [0, 400, 1000, 600]);
  assert.deepEqual(edit([page], [stem]).panels, [page]);
  for (const proposals of [
    [stem, bar],
    [bar, stem],
  ]) {
    const { panels, conflicts } = edit([page], proposals);
    assert.deepEqual(conflicts, []);
    assert.equal(panels.length, 3);
    assert.ok(valid(panels));
    assert.ok(
      panels[0].polygon.some(([x, y]) => Math.abs(x - 0.5) < 1e-8 && Math.abs(y - 0.5) < 1e-8),
    );
    assert.deepEqual(panels[2].polygon, edit([page], [bar]).panels[1].polygon);
  }
});

test('a crossed grid reads row by row but two intersecting vertical seams conflict', () => {
  const row = cut('row', [0, 500, 1000, 500]);
  const column = cut('column', [500, 0, 500, 1000]);
  for (const proposals of [
    [row, column],
    [column, row],
  ]) {
    assert.deepEqual(edit([page], proposals).panels, [
      box(0, 0, 0.5, 0.5),
      box(0.5, 0, 0.5, 0.5),
      box(0, 0.5, 0.5, 0.5),
      box(0.5, 0.5, 0.5, 0.5),
    ]);
  }
  const conflict = edit([page], [diagonal, cut('cross', [600, 0, 400, 1000])]);
  assert.deepEqual(conflict.conflicts, ['cross']);
  assert.equal(conflict.panels.length, 2);
});

test('tilted boundaries survive split and merge, and a rectangular replacement cannot crop a panel', () => {
  const { panels } = edit([page], [diagonal]);
  assert.equal(layoutKey(panels), layoutKey([left, right]));
  const full = {
    ...page,
    polygon: [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
    ],
  };
  assert.deepEqual(edit(panels, [join(full)]).panels, [full]);
  assert.deepEqual(edit(panels, [join(page)]).panels, panels);
  const split = edit([left, right], [cut('local', [0, 500, 500, 500])]);
  assert.equal(split.panels.length, 3);
  assert.deepEqual(split.panels[2], right);
  assert.deepEqual(edit([top, bottom], [join(top)]).panels, [top, bottom]);
  const cropped = { kind: 'split', name: 'bad', remove: [0], insert: [top, { ...bottom, h: 0.4 }] };
  assert.deepEqual(edit([page], [cropped]).panels, [page]);
});

test('layout key ignores winding, subpixel jitter and permutations but distinguishes outlines', () => {
  const key = layoutKey([left, right]);
  assert.equal(
    key,
    layoutKey([right, { ...left, w: 0.60001, polygon: left.polygon.toReversed() }]),
  );
  assert.notEqual(key, layoutKey([box(0, 0, 0.6, 1), box(0.4, 0, 0.6, 1)]));
  const merged = {
    ...page,
    polygon: [
      [0, 0],
      [0.4, 0],
      [1, 0],
      [1, 1],
      [0.6, 1],
      [0, 1],
    ],
  };
  assert.equal(layoutKey([merged]), layoutKey([page]));
});

test('a split keeps the outer viewing margin around the original polygon', () => {
  const parent = {
    ...box(0, 0.45, 1, 0.55),
    polygon: [
      [0, 0.5],
      [1, 0.55],
      [1, 1],
      [0, 1],
    ],
  };
  const { panels } = edit([parent], [cut('vertical', [500, 450, 500, 1000])]);
  assert.equal(panels.length, 2);
  assert.equal(panels[0].y, 0.45);
  assert.equal(panels[1].y, 0.525);
  assert.deepEqual(edit(panels, [join(parent)]).panels, [parent]);
});
