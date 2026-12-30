const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { existsSync } = require('node:fs');
const { resolve } = require('node:path');
const { apply, evaluate, prepare, refine } = require('../../sync/jev-layout.cjs');

const box = (x, y, w, h) => ({ x, y, w, h });
const top = box(0, 0, 1, 0.5);
const left = box(0, 0.5, 0.5, 0.5);
const right = box(0.5, 0.5, 0.5, 0.5);
const raw = [top, left, right];
const split = [box(0, 0, 0.5, 0.5), box(0.5, 0, 0.5, 0.5)];
const joined = box(0, 0.5, 1, 0.5);
const full = box(0, 0, 1, 1);
const alternate = [
  {
    ...box(0.0301, 0, 0.3699, 1),
    polygon: [
      [0.0301, 0],
      [0.4, 0],
      [0.38, 1],
      [0.0301, 1],
    ],
  },
  box(0.4, 0, 0.59, 1),
];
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
  alternates: {
    A: { raw: [full], proposals: [] },
    B: {
      raw: alternate,
      proposals: [{ name: 'A', kind: 'split', axis: 'y', remove: [1], seam: [400, 500, 990, 500] }],
    },
  },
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
  const worker = require.resolve('../../sync/jev-layout.cjs');
  const result = spawnSync(process.execPath, [worker], {
    input: Buffer.concat([raster('y'), raster('x'), raster(null)]),
    windowsHide: true,
  });
  assert.equal(result.status, 0);
  const normal = JSON.parse(result.stdout);
  assert.deepEqual(
    normal.map((row) => row.compatibleWithLayout1),
    [true, true, true],
  );
  assert.deepEqual(
    normal.map((row) => row.panels),
    [[top, joined], [box(0, 0, 0.5, 1), box(0.5, 0, 0.5, 1)], [box(0, 0, 1, 1)]],
  );
  const detailed = spawnSync(process.execPath, [worker, '--detailed'], {
    input: Buffer.concat([raster('x'), raster('y'), raster('x'), raster(null)]),
    windowsHide: true,
  });
  assert.equal(detailed.status, 0);
  assert.deepEqual(
    JSON.parse(detailed.stdout).map((row) => row.panels),
    [[box(0, 0, 0.5, 1), box(0.5, 0, 0.5, 1)], ...normal.map((row) => row.panels)],
  );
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
                    merge=lambda *_: [], crop=Mock(), overlay=Mock(), jpeg=Mock()):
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

test('alternate keeps the original polygon and evaluates only its own proposals', () => {
  const answers = { A: yes, B: no };
  assert.deepEqual(apply(layout, { choice: 'A', answers }), [full]);
  assert.deepEqual(apply(layout, { choice: 'B' }), alternate);
  const panels = apply(layout, { choice: 'B', answers });
  assert.deepEqual(panels, [alternate[0], box(0.4, 0, 0.59, 0.5), box(0.4, 0.5, 0.59, 0.5)]);
  assert.deepEqual(apply({ ...layout, alternates: {} }, { choice: 'B', answers }), raw);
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

test('a narrow lead rejects both types of edit, a margin of 0.20 suffices', () => {
  for (const p of [0.5999, 0.6]) {
    const A = { ...yes, probabilities: { yes: p, no: 1 - p } };
    const B = { ...no, probabilities: { yes: 1 - p, no: p } };
    assert.deepEqual(apply(layout, { answers: { A, B } }), p === 0.6 ? [...split, joined] : raw);
  }
});

test('an invalid merge cannot crop part of a frame or displace a valid split', () => {
  const C = { name: 'C', kind: 'merge', remove: [0, 1], insert: [joined] };
  const page = { ...layout, proposals: [C, ...layout.proposals] };
  assert.deepEqual(evaluate(page, { A: yes, C: no }), {
    panels: [...split, left, right],
    applied: ['A'],
    conflicts: ['C'],
  });
  const cropped = { ...layout.proposals[1], insert: [box(0, 0.5, 0.8, 0.5)] };
  assert.deepEqual(evaluate({ raw, proposals: [cropped] }, { B: no }), {
    panels: raw,
    applied: [],
    conflicts: ['B'],
  });
});

test('valid conflicting proposals prefer higher confidence then earlier letter', () => {
  const A = { name: 'A', kind: 'split', remove: [1], seam: [250, 500, 250, 1000] };
  const page = { raw, proposals: [layout.proposals[1], A] };
  assert.deepEqual(evaluate(page, { A: yes, B: no }), {
    panels: [top, joined],
    applied: ['B'],
    conflicts: ['A'],
  });
  const result = evaluate(page, { A: yes, B: { ...no, confidence: 0.8 } });
  assert.deepEqual(result.applied, ['A']);
  assert.deepEqual(result.conflicts, ['B']);
  assert.deepEqual(result.panels, [top, box(0, 0.5, 0.25, 0.5), box(0.25, 0.5, 0.25, 0.5), right]);
});

test('prepare and refine exchange original JPEG, overlays, focus and excluded boundaries', async (t) => {
  const windows = process.platform === 'win32';
  const local = resolve(windows ? '.venv/Scripts/python.exe' : '.venv/bin/python');
  const previous = process.env.PANEL_TRANSLATION_PYTHON;
  const python = previous || (existsSync(local) ? local : windows ? 'python' : 'python3');
  process.env.PANEL_TRANSLATION_PYTHON = python;
  t.after(() => {
    if (previous === undefined) delete process.env.PANEL_TRANSLATION_PYTHON;
    else process.env.PANEL_TRANSLATION_PYTHON = previous;
  });
  const script = `
import sys
from PIL import Image, ImageDraw
page = Image.new("RGB", (480, 360), "#777777")
draw = ImageDraw.Draw(page)
for x in (160, 320):
    draw.line((x, 0, x, 360), fill="white", width=8)
page.save(sys.stdout.buffer, "JPEG")
`;
  const image = spawnSync(python, ['-B', '-c', script], { windowsHide: true });
  assert.equal(image.status, 0, String(image.error || image.stderr));
  const signal = AbortSignal.timeout(60000);
  const page = await prepare(image.stdout, signal);
  assert.ok(Buffer.isBuffer(page.jpeg));
  assert.ok(Object.keys(page.alternates).length);
  for (const option of [page, ...Object.values(page.alternates)]) {
    assert.ok(Buffer.isBuffer(option.overlay));
    assert.notDeepEqual(option.overlay, page.jpeg);
  }
  const details = await refine(image.stdout, signal, {
    raw: [full],
    focus: [0],
    excluded: [[333, 0, 333, 1000]],
  });
  assert.ok(Buffer.isBuffer(details.overlay));
  assert.equal(details.proposals.length, 1);
  assert.ok(Buffer.isBuffer(details.proposals[0].jpeg));
  assert.ok(Math.abs(details.proposals[0].seam[0] - 667) < 4);
  assert.equal(evaluate(details, { A: yes }).panels.length, 2);
});
