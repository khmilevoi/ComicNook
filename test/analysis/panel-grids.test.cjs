const { test } = require('node:test');
const assert = require('node:assert/strict');
const { detect } = require('../../src/analysis/panels.js');

function grid(width, height, colour) {
  const [r, g, b] = colour;
  const tone = (77 * r + 150 * g + 29 * b) >> 8;
  // There is no contrast in greyscale between the rules and the artwork.
  const paper = [tone, tone, tone];
  const data = new Uint8ClampedArray(width * height * 4);
  function fill(x, y, w, h, rgb = colour) {
    const pixel = [...rgb, 255];
    for (let j = y; j < y + h; j++) {
      for (let i = x; i < x + w; i++) data.set(pixel, (width * j + i) * 4);
    }
  }
  fill(0, 0, width, height, paper);
  return { fill, read: () => detect({ width, height, data }) };
}

test('coloured grids read across each row despite slight scan tilt and gaps', () => {
  for (const colour of [[206, 18, 19], [24, 21, 182]]) {
    const { fill, read } = grid(400, 600, colour);
    for (let i = 0; i < 3; i++) {
      if (i) {
        fill(0, 200 * i - 1, 150, 2);
        fill(174, 200 * i, 226, 2);
      }
      for (let x = 100; x < 400; x += 100) fill(x - i, 200 * i, 2, 200);
    }
    const panels = read();
    assert.equal(panels.length, 12);
    panels.forEach(({ x, y, w, h }, i) => {
      assert.ok(Math.abs(x * 400 - (i % 4) * 100) < 4);
      assert.ok(Math.abs(y * 600 - Math.floor(i / 4) * 200) < 4);
      assert.ok(Math.abs(w * 400 - 100) < 4 && Math.abs(h * 600 - 200) < 4);
    });
  }
});

test('dark dividers above a partial colour rule can have different spacing below', () => {
  const { fill, read } = grid(400, 600, [212, 22, 18]);
  for (const x of [138, 260]) fill(x, 0, 4, 300, [10, 10, 10]);
  for (const x of [0, 200]) fill(x, 300, 100, 2);
  for (const x of [100, 200, 300]) fill(x, 302, 2, 298);
  const panels = read();
  assert.equal(panels.length, 7);
  assert.deepEqual(panels.map((box) => Math.round(box.y * 2)), [0, 0, 0, 1, 1, 1, 1]);
  assert.ok(Math.abs(panels[1].x * 400 - 140) < 4);
  assert.ok(Math.abs(panels[4].x * 400 - 100) < 4);
});

test('an isolated stripe and partial colour motifs do not imply a grid', () => {
  const { fill, read } = grid(400, 600, [220, 30, 25]);
  fill(0, 300, 400, 2);
  for (const x of [100, 200, 300]) fill(x, 195, 2, 205);
  assert.deepEqual(read(), [{ x: 0, y: 0, w: 1, h: 1 }]);
});
