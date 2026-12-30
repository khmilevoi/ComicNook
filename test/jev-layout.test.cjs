const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { apply } = require('../sync/jev-layout.cjs');

const box = (x, y, w, h) => ({ x, y, w, h });
const top = box(0, 0, 1, 0.5);
const left = box(0, 0.5, 0.5, 0.5);
const right = box(0.5, 0.5, 0.5, 0.5);
const raw = [top, left, right];
const split = [box(0, 0, 0.5, 0.5), box(0.5, 0, 0.5, 0.5)];
const joined = box(0, 0.5, 1, 0.5);
const layout = {
  raw,
  base: 'C',
  choices: {
    A: [[0, 0, 1000, 1000]],
    B: [
      [30, 0, 400, 1000],
      [400, 0, 990, 1000],
    ],
    C: [
      [0, 0, 1000, 500],
      [0, 500, 500, 1000],
      [500, 500, 1000, 1000],
    ],
  },
  proposals: [
    { name: 'A', kind: 'split', remove: [0], insert: split },
    { name: 'B', kind: 'merge', remove: [1, 2], insert: [joined] },
  ],
};
const yes = { choice: 'yes', confidence: 0.8, probabilities: { yes: 0.92, no: 0.08 } };
const no = { choice: 'no', confidence: 0.95, probabilities: { yes: 0.2, no: 0.8 } };

test('layout worker reads bounded RGBA rasters in browser, high and low resolution order', () => {
  function raster(axis) {
    const width = 100;
    const height = 120;
    const bytes = Buffer.alloc(8 + width * height * 4, 97);
    bytes.writeUInt32LE(width, 0);
    bytes.writeUInt32LE(height, 4);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const pos = 8 + (y * width + x) * 4;
        if ((axis === 'x' && x >= 48 && x < 52) || (axis === 'y' && y >= 58 && y < 62))
          bytes.fill(255, pos, pos + 4);
      }
    }
    return bytes;
  }
  const worker = require.resolve('../sync/jev-layout.cjs');
  const result = spawnSync(process.execPath, [worker], {
    input: Buffer.concat([raster('y'), raster('x'), raster(null)]),
    windowsHide: true,
  });
  assert.equal(result.status, 0);
  const normal = JSON.parse(result.stdout);
  assert.deepEqual(normal.map((row) => row.compatibleWithLayout1), [true, true, true]);
  assert.deepEqual(normal.map((row) => row.panels), [
    [top, joined],
    [box(0, 0, 0.5, 1), box(0.5, 0, 0.5, 1)],
    [box(0, 0, 1, 1)],
  ]);
  const detailed = spawnSync(process.execPath, [worker, '--detailed'], {
    input: Buffer.concat([raster('x'), raster('y'), raster('x'), raster(null)]),
    windowsHide: true,
  });
  assert.equal(detailed.status, 0);
  assert.deepEqual(JSON.parse(detailed.stdout).map((row) => row.panels), [
    [box(0, 0, 0.5, 1), box(0.5, 0, 0.5, 1)],
    ...normal.map((row) => row.panels),
  ]);
});

test('only unanimous new layouts suppress a split along a caption in a staggered row', () => {
  // Supply the image measurements directly, without Pillow or NumPy in the unit test.
  const script = `
import runpy, sys
from unittest.mock import Mock, patch
with patch.dict(sys.modules, {"numpy": Mock(), "PIL": Mock()}):
    prepare = runpy.run_path("sync/jev-layout.py")["prepare"]

def caption(image, rect, axis, alternatives):
    if axis == 1 and rect[0] < .05:
        x, y, r, b = rect
        yield .2, .4, [(x, y, r, .4), (x, .4, r, b)]

for detailed in (False, True):
    results = [dict(compatibleWithLayout1=False, panels=[
        dict(x=.02+j*.32, y=.15-.04*j+i*.002, w=.30, h=.68)
        for j in range(3)
    ]) for i in range(4 if detailed else 3)]
    with patch.dict(prepare.__globals__, detect=lambda *_: results, splits=caption,
                    merge=lambda *_: [], crop=Mock(), jpeg=Mock()):
        def proposals():
            return prepare(Mock(), detailed)["proposals"]
        assert not proposals()
        results[0]["compatibleWithLayout1"] = True
        assert proposals()[0]["kind"] == "split"
        for result in results:
            result["compatibleWithLayout1"] = True
        assert proposals()[0]["kind"] == "split"
        for result in results:
            result["compatibleWithLayout1"] = False
        results[-1]["panels"][0]["y"] += .07
        assert proposals()[0]["kind"] == "split"
`;
  const python = process.platform === 'win32' ? 'python' : 'python3';
  const result = spawnSync(python, ['-B', '-c', script], { windowsHide: true });
  assert.equal(result.status, 0, String(result.error || result.stderr));
});

test('split yes and merge no refer to the original indices, including confidence exactly 0.80', () => {
  const snapshot = structuredClone(layout);
  assert.deepEqual(apply(layout, { choice: 'C', answers: { A: yes, B: no } }), [...split, joined]);
  assert.deepEqual(apply(layout, { answers: { A: no, B: yes } }), raw);
  assert.deepEqual(layout, snapshot);
});

test('alternate geometry ignores local answers and preserves whole-page choice', () => {
  const answers = { A: yes, B: no };
  assert.deepEqual(apply(layout, { choice: 'A', answers }), [box(0, 0, 1, 1)]);
  assert.deepEqual(apply(layout, { choice: 'B', answers }), [
    box(0.03, 0, 0.37, 1),
    box(0.4, 0, 0.59, 1),
  ]);
  assert.deepEqual(apply(layout, { choice: 'D', answers }), raw);
});

test('missing, ambiguous, malformed and low confidence replies leave original geometry intact', () => {
  const polygon = [
    [0, 0],
    [1, 0],
    [1, 0.5],
    [0, 0.45],
  ];
  const panels = [{ ...top, h: 0.50001, polygon }, left, right];
  for (const A of [
    undefined,
    { ...yes, probabilities: { yes: 0.5, no: 0.5 } },
    { ...yes, confidence: 0.7999 },
    { ...yes, confidence: Infinity },
    { ...yes, probabilities: no.probabilities },
    { ...yes, probabilities: { yes: 0.9 } },
    { ...yes, choice: 'invalid' },
  ])
    assert.deepEqual(apply({ ...layout, raw: panels }, { answers: { A } }), panels);
});

test('conflicting proposals prefer higher confidence then earlier letter', () => {
  const C = { name: 'C', kind: 'merge', remove: [0, 1], insert: [joined] };
  const page = { ...layout, proposals: [C, ...layout.proposals] };
  assert.deepEqual(apply(page, { answers: { A: yes, C: no } }), [joined, right]);
  assert.deepEqual(apply(page, { answers: { A: yes, C: { ...no, confidence: 0.8 } } }), [
    ...split,
    left,
    right,
  ]);
});
