const { test } = require('node:test');
const assert = require('node:assert/strict');
const { detect } = require('../../src/analysis/panels.js');

function page(fill = 250, width = 300, height = 450) {
  const data = new Uint8ClampedArray(width * height * 4);
  function paint(x, y, w, h, v) {
    for (let i = y; i < y + h; i++)
      for (let j = x; j < x + w; j++) {
        const k = (i * width + j) * 4;
        data[k] = data[k + 1] = data[k + 2] = typeof v === 'function' ? v(j, i) : v;
        data[k + 3] = 255;
      }
  }
  paint(0, 0, width, height, fill);
  return { paint, read: (trace) => detect({ width, height, data }, trace) };
}

function floatingFrames(rectangles, landscape = false) {
  const texture = (x, y) => 20 + ((x * 37 + y * 17) % 115);
  const { paint, read } = page(texture, landscape ? 800 : 500, landscape ? 500 : 800);
  function line(x, y, w, h) {
    if (landscape) paint(y, x, h, w, 232);
    else paint(x, y, w, h, 232);
  }
  for (const [x, y, r, b] of rectangles) {
    line(x, y, r - x, 2);
    line(x, b, r - x, 2);
    line(x, y, 2, b - y);
    line(r, y, 2, b - y);
  }
  return { paint, read };
}

function assertFramedRow(read, expected, landscape = false) {
  const trace = {};
  const frames = read(trace);
  assert.equal(trace.compatibleWithLayout1, undefined);
  assert.equal(frames.length, expected.length);
  for (const [i, { x, y, w, h }] of frames.entries()) {
    const actual = landscape
      ? [y * 500, x * 800, (y + h) * 500, (x + w) * 800]
      : [x * 500, y * 800, (x + w) * 500, (y + h) * 800];
    actual.forEach((v, j) => assert.ok(Math.abs(v - expected[i][j]) <= 6, actual.join(',')));
  }
}

test('a staggered row of narrow frames keeps its own ends above textured artwork', () => {
  const row = [
    [6, 170, 90, 670],
    [90, 130, 170, 600],
    [170, 90, 255, 560],
    [255, 60, 340, 540],
    [340, 130, 410, 585],
    [410, 160, 495, 625],
  ];
  const { paint, read } = floatingFrames(row);
  paint(110, 150, 125, 45, 245);
  for (let x = 115; x < 230; x += 6) paint(x, 158, 3, 10, 28);
  assertFramedRow(read, row);
});

test('separated frames on a landscape page retain their gaps and reading order', () => {
  const row = [
    [10, 180, 95, 690],
    [117, 110, 240, 640],
    [262, 65, 481, 710],
  ];
  assertFramedRow(floatingFrames(row, true).read, row, true);
});

test('a framed row excludes its painted margins without turning captions into frames', () => {
  const row = [
    [10, 90, 140, 705],
    [140, 90, 270, 705],
    [270, 90, 395, 705],
    [395, 90, 490, 705],
  ];
  const { paint, read } = floatingFrames(row);
  paint(18, 320, 115, 28, 240);
  assertFramedRow(read, row);
  paint(10, 400, 385, 2, 235);
  assertFramedRow(read, [
    ...row.slice(0, 3).map(([x, y, r]) => [x, y, r, 400]),
    ...row.slice(0, 3).map(([x, , r, b]) => [x, 400, r, b]),
    row[3],
  ]);
});

test('a regular multi-row grid and open highlights still use the recursive detector', () => {
  const { paint, read } = page(100, 500, 800);
  for (const x of [40, 165, 325, 455]) paint(x, 200, 2, 400, 239);
  const trace = {};
  read(trace);
  assert.equal(trace.compatibleWithLayout1, true);
  paint(0, 0, 500, 800, 100);
  for (const x of [165, 325]) paint(x, 0, 5, 800, 245);
  for (const y of [265, 530]) paint(0, y, 500, 5, 245);
  const grid = {};
  assert.equal(read(grid).length, 9);
  assert.equal(grid.compatibleWithLayout1, true);
});

test('blank, full bleed and gradual sky have no confident cuts', () => {
  for (const fill of [255, 0, (x, y) => (x * 73 + y * 59) % 256, (x, y) => Math.floor(y / 2)]) {
    assert.deepEqual(page(fill).read(), [{ x: 0, y: 0, w: 1, h: 1 }]);
  }
});

test('a ruled title under full-bleed art stays on one page unless there is a lower scene', () => {
  const { paint, read } = page(255, 800, 615);
  const texture = (x, y) => 45 + ((x * 37 + y * 53) % 110);
  paint(0, 0, 800, 211, texture);
  paint(444, 309, 312, 1, 205);
  for (let x = 495; x < 700; x += 15) {
    paint(x, 339, 5, 29, 39);
    paint(x, 339, 11, 4, 39);
  }
  paint(444, 398, 312, 1, 229);
  assert.deepEqual(read(), [{ x: 0, y: 0, w: 1, h: 1 }]);

  // The same wide gap separates real artwork on a story page.
  paint(30, 309, 380, 270, texture);
  const frames = read();
  assert.equal(frames.length, 2);
  assert.ok(frames[0].h * 615 >= 211 && frames[1].y * 615 <= 309);
  assert.equal(frames[0].h, frames[1].y);
});

test('rows first, then independent columns for staggered panels', () => {
  const { paint, read } = page();
  paint(10, 10, 86, 136, 68);
  paint(104, 10, 186, 136, 99);
  paint(10, 154, 280, 142, 120);
  paint(10, 304, 186, 136, 80);
  paint(204, 304, 86, 136, 95);
  const frames = read();
  assert.deepEqual(
    frames.map((f) => [f.x * 300, f.y * 450]),
    [
      [0, 0],
      [100, 0],
      [0, 150],
      [0, 300],
      [200, 300],
    ],
  );
  assert.ok(Math.abs(frames.reduce((sum, f) => sum + f.w * f.h, 0) - 1) < 1e-8);
});

test('black, white and colored gaps between tall and stacked panels', () => {
  for (const fill of [4, 248, 172]) {
    const { paint, read } = page(fill);
    paint(6, 6, 140, 438, 85);
    paint(154, 6, 140, 215, 100);
    paint(154, 229, 140, 215, 90);
    assert.deepEqual(
      read().map((f) => [f.x, f.y]),
      [
        [0, 0],
        [0.5, 0],
        [0.5, 0.5],
      ],
    );
  }
});

test('lettering crosses the gutter', () => {
  const { paint, read } = page(84);
  paint(0, 220, 300, 10, 248);
  for (let i = 100; i < 160; i += 5) paint(i, 216, 3, 18, 0);
  assert.equal(read().length, 2);
});

test('angled ink dividers preserve both ends of a slanted panel', () => {
  const { paint, read } = page(136);
  for (let x = 0; x < 300; x++) paint(x, 200 + Math.round(0.1 * x), 1, 3, 7);
  const frames = read();
  assert.equal(frames.length, 2);
  assert.ok(frames[0].h * 450 >= 228);
  assert.ok(frames[1].y * 450 <= 202);
});

// Coordinates in the reference page, with a second run at the reader's
// downsampled size. Use textured artwork to avoid artificial uniform dividers.
function referencePage(height, overlay) {
  const width = Math.round((587 * height) / 903);
  const { paint, read } = page(255, width, height);
  function rect(x, y, w, h, fill) {
    const X = (n) => Math.round((n * width) / 587),
      Y = (n) => Math.round((n * height) / 903);
    paint(X(x), Y(y), X(x + w) - X(x), Y(y + h) - Y(y), fill);
  }
  function panel(x, y, w, h) {
    rect(x, y, w, h, 8);
    rect(x + 3, y + 3, w - 6, h - 6, (i, j) => 55 + ((i * 37 + j * 23) % 145));
  }
  panel(22, 24, 544, 154);
  panel(22, 188, 544, 285);
  panel(22, 484, 179, 396);
  panel(211, 484, 355, 203);
  panel(211, 697, 355, 183);
  if (overlay === 'inset') {
    rect(29, 116, 153, 245, 255);
    panel(39, 126, 133, 225);
  } else if (overlay === 'caption') {
    rect(39, 159, 140, 48, 8);
    rect(41, 161, 136, 44, 255);
    for (let i = 50; i < 166; i += 6) {
      rect(i, 170, 3, 9, 16);
      rect(i, 186, 3, 9, 16);
    }
  }
  return read().map(({ x, y, w, h }) =>
    [x * 587, y * 903, (x + w) * 587, (y + h) * 903].map(Math.round),
  );
}

function assertLayout(actual, expected) {
  assert.equal(actual.length, expected.length, JSON.stringify(actual));
  expected.forEach((box, i) => {
    for (let edge = 0; edge < 4; edge++) {
      assert.ok(
        Math.abs(actual[i][edge] - box[edge]) <= 26,
        `panel ${i + 1}: got ${actual[i]}, expected near ${box}`,
      );
    }
  });
}

const top = [22, 24, 566, 178],
  middle = [22, 188, 566, 473];
const bottom = [
  [22, 484, 201, 880],
  [211, 484, 566, 687],
  [211, 697, 566, 880],
];

test('a bordered inset overlapping two wide panels is read between them', () => {
  for (const height of [903, 800]) {
    const frames = referencePage(height, 'inset');
    assertLayout(frames, [top, [39, 126, 172, 351], middle, ...bottom]);
    // The full inset spans both underlying panels.
    assert.ok(frames[1][1] < frames[0][3] && frames[1][3] > frames[2][1]);
  }
});

test('asymmetric lower grid has no extra inset or cut through the tall panel', () => {
  assertLayout(referencePage(800), [top, middle, ...bottom]);
});

test('a short bordered caption across the gutter is not a separate panel', () => {
  assertLayout(referencePage(800, 'caption'), [top, middle, ...bottom]);
});

test('strong vertical gutters keep six narrow portraits separate', () => {
  const { paint, read } = page(255, 520, 800);
  paint(20, 20, 480, 310, 88);
  for (let i = 0; i < 6; i++) paint(20 + i * 80, 340, 72, 320, 85 + i * 8);
  paint(20, 670, 480, 110, 110);
  const frames = read();
  assert.equal(frames.length, 8);
  for (let i = 0; i < 6; i++) {
    const box = frames[i + 1];
    const center = (60 + 80 * i) / 520;
    assert.ok(box.x < center && box.x + box.w > center);
    assert.ok(box.y < 0.5 && box.y + box.h > 0.8);
  }
});

test('a figure interrupting almost a third of a white gutter still allows a row cut', () => {
  const { paint, read } = page(86);
  paint(0, 218, 300, 14, 252);
  paint(135, 180, 88, 84, 38);
  const frames = read();
  assert.equal(frames.length, 2);
  assert.equal(frames[1].y, 0.5);
});

// The white background below the T looks like a continuation of the
// vertical gutter until the lower-right figure crosses it. A softened
// border can lose the thin dark ridge on the left side of the junction.
function lowerJunction(continues, edge) {
  const { paint, read } = page(255, 520, 800);
  const texture = (x, y) => 80 + ((x * 31 + y * 11) % 120);
  paint(20, 19, 480, 191, texture);
  paint(20, 216, 480, 184, texture);
  paint(20, 406, 321, 204, texture);
  paint(20, 610, 321, 2, 80);
  paint(20, 612, 321, 1, edge);
  paint(346, 406, 154, 207, texture);
  paint(346, 613, 154, 1, 15);
  paint(367, 614, 133, 167, texture);
  paint(330, 686, 78, 95, texture);
  paint(94, 662, 114, 119, texture);
  if (continues) paint(341, 614, 5, 167, 255);
  return read().map(({ x, y, w, h }) =>
    [x * 520, y * 800, (x + w) * 520, (y + h) * 800].map(Math.round),
  );
}

test('a vertical gutter ending at a softened T leaves the entire bottom scene intact', () => {
  for (const edge of [55, 75]) {
    const boxes = lowerJunction(false, edge);
    assert.equal(boxes.length, 5, JSON.stringify(boxes));
    const [top, middle, left, right, bottom] = boxes;
    assert.deepEqual(top, [0, 0, 520, 213]);
    assert.deepEqual(middle, [0, 213, 520, 403]);
    assert.ok(left[2] >= 341 && left[2] <= 346 && right[0] >= 341 && right[0] <= 346);
    assert.ok(left[3] >= 611 && left[3] <= 615 && right[3] >= 611 && right[3] <= 615);
    assert.ok(bottom[1] >= 611 && bottom[1] <= 615);
    assert.equal(bottom[0], 0);
    assert.equal(bottom[2], 520);
    assert.equal(bottom[3], 800);
  }
});

test('a vertical gutter continuing through the bottom artwork still divides the columns', () => {
  for (const edge of [55, 75]) {
    const bottom = lowerJunction(true, edge).filter((box) => box[3] === 800);
    assert.equal(bottom.length, 2, JSON.stringify(bottom));
    assert.ok(bottom[0][2] >= 341 && bottom[0][2] <= 346);
    assert.ok(bottom[1][0] >= 341 && bottom[1][0] <= 346);
  }
});

// Page 133 has a tilted T junction. Two balloons cover most of the
// horizontal gutter. The negative control retains the snow ridge and text.
function mountainPage(height, dividers) {
  const width = Math.round((587 * height) / 903);
  const balloons = [
    [287.5, 709.5, 137.5, 45.5],
    [502.5, 744, 32.5, 26],
  ];
  return page(
    (i, j) => {
      const x = (i * 587) / width,
        y = (j * 903) / height;
      if (y >= 664 && y <= 770)
        for (const [cx, cy, rx, ry] of balloons) {
          const d = ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2;
          if (d < 1) {
            if (d > 0.92) return 16;
            return d < 0.65 && j % 13 < 8 && i % 6 < 3 ? 30 : 252;
          }
        }
      const row = 687 + (68 * x) / 587,
        col = 197 - (66 * y) / 699;
      const grain = (i * 17 + j * 11) % 34;
      if (dividers) {
        if (Math.abs(y - row) < 5 || (y < row && Math.abs(x - col) < 5)) return 254;
        if (y > row) return 80 + grain;
        if (x < col) return 115 + grain;
      }
      const ridge = 245 + 0.7 * Math.abs(x - 381) + 9 * Math.sin(x / 16);
      if (y < ridge) return 155 + grain;
      if (y < ridge + 16) return 248;
      return 65 + grain;
    },
    width,
    height,
  ).read();
}

test('tilted T under speech balloons yields left, mountain, bottom in reading order', () => {
  for (const height of [903, 800]) {
    const frames = mountainPage(height, true);
    assert.equal(frames.length, 3, JSON.stringify(frames));
    const joint = [131, 702];
    const vertices = [
      [[0, 0], [197, 0], joint, [0, 687]],
      [[197, 0], [587, 0], [587, 755], joint],
      [
        [0, 687],
        [587, 755],
        [587, 903],
        [0, 903],
      ],
    ];
    frames.forEach(({ polygon }, index) => {
      assert.ok(polygon, `panel ${index + 1} needs an angled clip`);
      for (const [x, y] of vertices[index]) {
        assert.ok(
          polygon.some(([u, v]) => Math.hypot(u * 587 - x, v * 903 - y) < 16),
          `panel ${index + 1} missing corner near ${x},${y}: ${JSON.stringify(polygon)}`,
        );
      }
    });
  }
});

test('a snow ridge and overlaid speech balloons alone do not split the artwork', () => {
  assert.deepEqual(mountainPage(800, false), [{ x: 0, y: 0, w: 1, h: 1 }]);
});

// The portrait in the unframed second row touches both sloping borders.
// Downsampling can soften one or both ink rules against the white paper.
function portraitRow(height, thirdEdge) {
  const width = Math.round((587 * height) / 903);
  const { paint, read } = page(255, width, height);
  const X = (n) => Math.round((n * width) / 587),
    Y = (n) => Math.round((n * height) / 903);
  function rect(x, y, w, h, fill) {
    paint(X(x), Y(y), X(x + w) - X(x), Y(y + h) - Y(y), fill);
  }
  const texture = (i, j) => 55 + ((i * 37 + j * 23) % 145);
  function panel(x, y, w, h, top, bottom, edge) {
    for (let i = 0; i < w; i++) {
      const lo = y + Math.round((top * i) / w),
        hi = y + h + Math.round((bottom * i) / w);
      rect(x + i, lo, 1, hi - lo, edge);
      if (i >= 2 && i < w - 2) rect(x + i, lo + 2, 1, hi - lo - 4, texture);
    }
  }
  panel(22, 19, 543, 247, 1, 3, 70);
  panel(4, 411, 578, 240, 4, -1, thirdEdge);
  panel(15, 658, 557, 222, 1, 1, 10);
  for (let j = 264; j < 414; j++) {
    const left = 141 + Math.round(25 * Math.sin(j / 31));
    rect(left, j, 337 - left, 1, texture);
  }
  for (let y = 297; y < 390; y += 14) {
    for (let x = 352 + (y % 23); x < 529 - (y % 39); x += 5 + ((x * y) % 4)) rect(x, y, 3, 8, 24);
  }
  return read();
}

test('an unframed portrait between sloping panels keeps its own full-width reading step', () => {
  for (const height of [903, 800])
    for (const thirdEdge of [10, 70]) {
      const frames = portraitRow(height, thirdEdge);
      assert.equal(frames.length, 4, JSON.stringify({ height, thirdEdge, frames }));
      const edges = [0, 268, 413, 655, 903];
      frames.forEach(({ x, y, w, h }, i) => {
        assert.equal(x, 0);
        assert.equal(w, 1);
        assert.ok(Math.abs(y * 903 - edges[i]) <= 7, JSON.stringify(frames));
        assert.ok(Math.abs((y + h) * 903 - edges[i + 1]) <= 7, JSON.stringify(frames));
      });
    }
});

// Two offset caption boxes cover most of a narrow column. The white
// space between their lines can look like a short horizontal gutter.
function captionColumn(gutter) {
  const { paint, read } = page(255, 520, 800);
  const scale = (n) => Math.round((n * 2) / 3);
  function rect(x, y, w, h, fill) {
    paint(scale(x), scale(y), scale(x + w) - scale(x), scale(y + h) - scale(y), fill);
  }
  function panel(x, y, w, h) {
    rect(x, y, w, h, 7);
    rect(x + 2, y + 2, w - 4, h - 4, (i, j) => 55 + ((i * 37 + j * 23) % 145));
  }
  panel(22, 33, 248, 484);
  panel(277, 33, 233, 484);
  panel(517, 33, 241, 484);
  panel(22, 525, 736, 205);
  panel(22, 738, 736, 262);
  panel(22, 1007, 736, 162);
  rect(40, 217, 120, 67, 15);
  rect(41, 218, 118, 65, 252);
  rect(153, 237, 86, 58, 15);
  rect(154, 238, 84, 56, 252);
  rect(146, 240, 16, 42, 252);
  for (const [x, y, w, n] of [
    [49, 224, 103, 5],
    [164, 246, 66, 4],
  ]) {
    for (let i = 0; i < n; i++) {
      const length = w - (i === n - 1 ? 17 : 0);
      for (let j = 0; j < length; j += 5) {
        rect(x + j, y + i * 11, 3, 7, 23);
        rect(x + j, y + i * 11, 4, 2, 23);
      }
    }
  }
  if (gutter) {
    rect(22, 260, 248, 2, 5);
    rect(22, 262, 248, 9, 255);
    rect(22, 271, 248, 2, 5);
  }
  return read().map(({ x, y, w, h }) =>
    [x * 520, y * 800, (x + w) * 520, (y + h) * 800].map(Math.round),
  );
}

test('line spacing inside a caption leaves the first of three portraits intact', () => {
  assert.deepEqual(captionColumn(false), [
    [0, 0, 183, 348],
    [183, 0, 343, 348],
    [343, 0, 520, 348],
    [0, 348, 520, 490],
    [0, 490, 520, 669],
    [0, 669, 520, 800],
  ]);
});

test('a bordered gutter through the same caption still splits the first portrait', () => {
  const frames = captionColumn(true);
  assert.equal(frames.length, 7);
  assert.deepEqual(frames.slice(0, 2), [
    [0, 0, 183, 178],
    [0, 178, 183, 348],
  ]);
});

// The caption rims and two sloping details inside the artwork resemble
// short dividers when each full-height strip is analysed on its own.
function tallColumns(rule) {
  const { paint, read } = page(7, 520, 800);
  paint(16, 18, 488, 760, 253);
  for (const [x, w] of [
    [20, 119],
    [144, 116],
    [264, 117],
    [386, 113],
  ]) {
    paint(x, 24, w, 750, 7);
    paint(x + 2, 26, w - 4, 746, (i, j) => 90 + ((i * 17 + j * 11) % 65));
  }
  paint(33, 101, 89, 69, 181);
  paint(33, 169, 89, 1, 243);
  for (let i = 147; i < 244; i++) paint(i, 248 - Math.round((i - 147) / 12), 1, 1, 16);
  for (let i = 156; i < 246; i++) paint(i, 688 - Math.round((i - 156) * 0.12), 1, 1, 16);
  paint(291, 79, 74, 45, 185);
  paint(291, 79, 74, 1, 250);
  if (rule) paint(146, 395, 112, 1, 5);
  return read().map(({ x, y, w, h }) =>
    [x * 520, y * 800, (x + w) * 520, (y + h) * 800].map(Math.round),
  );
}

test('caption rims and sloping artwork leave four tall columns intact', () => {
  assert.deepEqual(tallColumns(false), [
    [0, 0, 142, 800],
    [142, 0, 262, 800],
    [262, 0, 384, 800],
    [384, 0, 520, 800],
  ]);
});

test('a thin rule spanning the second column still divides it between sloping details', () => {
  const frames = tallColumns(true);
  assert.equal(frames.length, 5, JSON.stringify(frames));
  const cut = frames[1][3];
  assert.ok(Math.abs(cut - 395) <= 1);
  assert.deepEqual(frames, [
    [0, 0, 142, 800],
    [142, 0, 262, cut],
    [142, cut, 262, 800],
    [262, 0, 384, 800],
    [384, 0, 520, 800],
  ]);
});

// In a shallow strip, a short vertical contour can resemble a panel rule.
function wideRows(rule) {
  const { paint, read } = page(255, 520, 800);
  for (const [top, bottom] of [
    [35, 182],
    [186, 330],
    [334, 475],
    [479, 624],
    [628, 775],
  ]) {
    paint(22, top, 468, bottom - top, 6);
    paint(24, top + 2, 464, bottom - top - 4, (i, j) => 90 + ((i * 17 + j * 11) % 65));
  }
  if (rule) paint(413, 188, 1, 140, 13);
  else paint(413, 213, 1, 93, 13);
  return read().map(({ x, y, w, h }) =>
    [x * 520, y * 800, (x + w) * 520, (y + h) * 800].map(Math.round),
  );
}

test('a short vertical contour leaves the second of five wide rows intact', () => {
  assert.deepEqual(wideRows(false), [
    [0, 0, 520, 184],
    [0, 184, 520, 332],
    [0, 332, 520, 477],
    [0, 477, 520, 626],
    [0, 626, 520, 800],
  ]);
});

test('a thin vertical rule joining both borders still splits the second row', () => {
  const frames = wideRows(true);
  assert.equal(frames.length, 6, JSON.stringify(frames));
  const cut = frames[1][2];
  assert.ok(Math.abs(cut - 413) <= 1);
  assert.deepEqual(frames, [
    [0, 0, 520, 184],
    [0, 184, cut, 332],
    [cut, 184, 520, 332],
    [0, 332, 520, 477],
    [0, 477, 520, 626],
    [0, 626, 520, 800],
  ]);
});

// A narrow balloon tail interrupts the sloping trim on the doorway.
// In the control the same slope belongs to a continuous panel border.
function doorwayColumns(rule) {
  const { paint, read } = page(255, 520, 800);
  for (const [x, w] of [
    [19, 119],
    [141, 116],
    [261, 116],
    [380, 120],
  ]) {
    paint(x, 22, w, 756, 7);
    paint(x + 2, 24, w - 4, 752, (i, j) => 90 + ((i * 17 + j * 11) % 65));
  }
  if (!rule) paint(143, 240, 112, 50, 14);
  for (let i = 143; i < 255; i++) {
    const y = 278 + Math.round((i - 200) * 0.036);
    if (rule) paint(i, y, 1, 1, 14);
    else {
      paint(i, y - 4, 1, 2, 146);
      paint(i, y + 3, 1, 2, 146);
    }
  }
  if (!rule) paint(212, 230, 6, 90, 253);
  return read().map(({ x, y, w, h }) =>
    [x * 520, y * 800, (x + w) * 520, (y + h) * 800].map(Math.round),
  );
}

test('sloping doorway trim behind a balloon tail does not split a tall column', () => {
  assert.deepEqual(doorwayColumns(false), [
    [0, 0, 140, 800],
    [140, 0, 259, 800],
    [259, 0, 379, 800],
    [379, 0, 520, 800],
  ]);
});

test('a continuous sloping border divides the same column and preserves both endpoints', () => {
  const frames = doorwayColumns(true);
  assert.equal(frames.length, 5, JSON.stringify(frames));
  const bottom = frames[1][3],
    top = frames[2][1];
  assert.ok(bottom >= 280 && bottom <= 282 && top >= 274 && top <= 276);
  assert.deepEqual(frames, [
    [0, 0, 140, 800],
    [140, 0, 259, bottom],
    [140, top, 259, 800],
    [259, 0, 379, 800],
    [379, 0, 520, 800],
  ]);
});

// Two wider strips overlap the coloured outer frame. Dark artwork below
// the second strip obscures its lower border above the last two columns.
function extendedRows(continuous, edge) {
  const { paint, read } = page(255, 520, 800);
  const texture = (i, j) => 90 + ((i * 17 + j * 11) % 65);
  paint(57, 12, 403, 775, 8);
  paint(58, 13, 401, 773, 108);
  paint(62, 19, 393, 193, 9);
  paint(63, 20, 391, 191, texture);
  for (const [x, w] of [
    [62, 131],
    [197, 125],
    [325, 130],
  ]) {
    paint(x, 500, w, 282, 9);
    paint(x + 1, 501, w - 2, 280, texture);
  }
  paint(326, 503, 128, 45, 8);
  paint(217, 503, 86, 45, 13);
  for (let x = 14; x < 506; x++) {
    const shift = Math.round((x - 14) / 170);
    paint(x, 202 + shift, 1, 152, 8);
    paint(x, 204 + shift, 1, 148, texture);
    paint(x, 358 + shift, 1, 150, 8);
    paint(x, 360 + shift, 1, 146, texture);
  }
  if (edge) {
    paint(454, 511, 1, 271, texture);
    paint(455, 511, 2, 271, 8);
    paint(457, 511, 63, 275, 255);
    if (edge === 'scene') paint(458, 511, 58, 271, texture);
  }
  if (continuous) {
    paint(14, 504, 492, 9, texture);
    for (const [x, w] of [
      [193, 4],
      [322, 3],
    ]) {
      paint(x - 1, 358, w + 2, 170, 9);
      paint(x, 358, w, 170, 108);
    }
  }
  return read().map(({ x, y, w, h }) =>
    [x * 520, y * 800, (x + w) * 520, (y + h) * 800].map(Math.round),
  );
}

test('a wider strip above three columns with coloured gutters remains a full-width scene', () => {
  const frames = extendedRows(false);
  assert.equal(frames.length, 6, JSON.stringify(frames));
  const [first, second, third, left, middle, right] = frames;
  assert.deepEqual(first, [0, 0, 520, 204]);
  assert.deepEqual(second, [0, 204, 520, 354]);
  assert.deepEqual(third.slice(0, 3), [0, 354, 520]);
  assert.ok(Math.abs(third[3] - 508) <= 5);
  assert.equal(left[0], 0);
  assert.equal(right[2], 520);
  assert.ok(Math.abs(left[2] - 195) <= 5 && Math.abs(middle[0] - 195) <= 5);
  assert.ok(Math.abs(middle[2] - 324) <= 5 && Math.abs(right[0] - 324) <= 5);
  for (const box of [left, middle, right]) {
    assert.ok(Math.abs(box[1] - 508) <= 5);
    assert.equal(box[3], 800);
  }
});

test('continuous coloured gutters divide the lower strips without a false junction', () => {
  assert.deepEqual(extendedRows(true), [
    [0, 0, 520, 204],
    [0, 204, 520, 354],
    [0, 354, 195, 800],
    [195, 354, 324, 800],
    [324, 354, 520, 800],
  ]);
});

test('a dark outer border does not turn the white margin into a seventh frame', () => {
  const frames = extendedRows(false, 'margin');
  assert.equal(frames.length, 6);
  assert.deepEqual(frames.at(-1), [324, 506, 520, 800]);
});

test('a narrow scene beyond the same dark border remains a separate frame', () => {
  const frames = extendedRows(false, 'scene');
  assert.equal(frames.length, 7);
  assert.deepEqual(frames.slice(-2), [
    [324, 506, 456, 800],
    [456, 506, 520, 800],
  ]);
});

function blackMargins(scene, offset = 0) {
  const { paint, read } = page(7, 520, 800);
  const texture = (x, y) => 80 + ((x * 7 + y * 11) % 100);
  paint(63 + offset, 10, 394, 780, 245);
  paint(67 + offset, 14, 386, 251, texture);
  for (let i = 0; i < 4; i++) paint(67 + offset + i * 98, 269, 92, 517, texture);
  if (scene) {
    paint(6, 14, 57 + offset, 772, (x, y) => 5 + ((x * 7 + y * 11) % 30));
    if (scene === 'highlights') {
      // Both bright details together occupy less than 3% of the left strip.
      paint(14, 330, 30, 30, 193);
      paint(18, 580, 22, 10, 195);
    }
  }
  return read().map(({ x, y, w, h }) =>
    [x * 520, y * 800, (x + w) * 520, (y + h) * 800].map(Math.round),
  );
}

test('black margins leave one wide scene above four portraits', () => {
  assert.deepEqual(blackMargins(false), [
    [0, 0, 520, 267],
    [0, 267, 162, 800],
    [162, 267, 260, 800],
    [260, 267, 358, 800],
    [358, 267, 520, 800],
  ]);
});

test('asymmetric black margins keep the grid in page coordinates', () => {
  for (const dx of [-3, 4]) {
    assert.deepEqual(blackMargins(false, dx), [
      [0, 0, 520, 267],
      [0, 267, 162 + dx, 800],
      [162 + dx, 267, 260 + dx, 800],
      [260 + dx, 267, 358 + dx, 800],
      [358 + dx, 267, 520, 800],
    ]);
  }
});

for (const scene of ['highlights', 'texture only']) {
  test(`a dark portrait survives beside the framed grid (${scene})`, () => {
    assert.deepEqual(blackMargins(scene), [
      [0, 0, 65, 800],
      [65, 0, 520, 267],
      [65, 267, 162, 800],
      [162, 267, 260, 800],
      [260, 267, 358, 800],
      [358, 267, 520, 800],
    ]);
  });
}

test('a character guide with seven small portraits on black stays on one page', () => {
  const { paint, read } = page(7, 520, 800);
  const texture = (x, y) => 80 + ((x * 7 + y * 11) % 100);
  for (let i = 110; i < 410; i += 10) paint(i, 50, 5, 17, 245);
  for (const [x, y] of [
    [149, 180],
    [293, 180],
    [76, 374],
    [219, 374],
    [366, 374],
    [149, 573],
    [293, 573],
  ]) {
    paint(x, y, 83, 83, 245);
    paint(x + 2, y + 2, 79, 79, texture);
    for (let i = x - 5; i < x + 88; i += 6) paint(i, y + 91, 3, 10, 245);
    for (let i = x + 14; i < x + 65; i += 5) paint(i, y + 105, 2, 9, 245);
  }
  assert.deepEqual(read(), [{ x: 0, y: 0, w: 1, h: 1 }]);
});

function centeredScene(sidePanels) {
  const { paint, read } = page(255, 520, 800);
  const texture = (x, y) => 80 + ((x * 7 + y * 11) % 100);
  function box(x, w) {
    paint(x, 442, w, 104, 7);
    paint(x + 2, 444, w - 4, 100, texture);
  }
  paint(18, 16, 485, 208, texture);
  paint(18, 234, 239, 198, texture);
  paint(266, 234, 237, 198, texture);
  box(99, 324);
  paint(10, 558, 493, 227, texture);
  if (sidePanels) {
    box(14, 78);
    box(430, 77);
  } else {
    // Two lines of speech on the white margin and a tail crossing the frame.
    for (let x = 40; x < 87; x += 5) {
      paint(x, 460, 2, 6, 9);
      paint(x, 469, 2, 6, 9);
    }
    for (let i = 0; i < 60; i++) paint(63 + i, 478 + i, 2, 1, 7);
  }
  return read().map(({ x, y, w, h }) =>
    [x * 520, y * 800, (x + w) * 520, (y + h) * 800].map(Math.round),
  );
}

test('a centered scene keeps speech in its left margin and the blank right margin', () => {
  assert.deepEqual(centeredScene(false), [
    [0, 0, 520, 229],
    [0, 229, 262, 437],
    [262, 229, 520, 437],
    [0, 437, 520, 552],
    [0, 552, 520, 800],
  ]);
});

test('illustrated panels on either side of the centered scene remain separate', () => {
  const frames = centeredScene(true);
  assert.equal(frames.length, 7);
  assert.deepEqual(frames.slice(3, 6), [
    [0, 437, 96, 552],
    [96, 437, 427, 552],
    [427, 437, 520, 552],
  ]);
});

test('faint pencilled frames keep row order and a borderless panel between two portraits', () => {
  const { paint, read } = page(252, 400, 600);
  function frame(x, y, w, h) {
    paint(x, y, w, h, 220);
    paint(x + 1, y + 1, w - 2, h - 2, 252);
  }
  for (const x of [10, 140, 270]) frame(x, 12, 120, 282);
  for (const x of [10, 270]) frame(x, 306, 120, 282);
  paint(140, 392, 120, 70, 50);
  const frames = read();
  assert.equal(frames.length, 6);
  assert.ok(frames[2].x > 0.6 && frames[2].y === 0);
  assert.ok(frames[3].x === 0 && frames[3].y >= 0.49);
});

test('paired dark rims separate inset panels over uneven art below a shared edge', () => {
  const { paint, read } = page((x, y) => 105 + ((x * 37 + y * 31) % 70), 400, 300);
  paint(0, 149, 400, 1, 25);
  paint(0, 150, 400, 150, 198);
  paint(196, 150, 9, 150, (x, y) => 110 + ((x * 37 + y * 31) % 75));
  for (const x of [195, 205]) paint(x, 150, 1, 150, 72);
  const frames = read();
  assert.equal(frames.length, 3);
  assert.equal(frames[0].w, 1);
  assert.ok(Math.abs(frames[2].x - 0.5) <= 0.01);
});

test('a white seam between stacked rows stops at the neighbouring tall portrait', () => {
  const { paint, read } = page(255, 400, 600);
  paint(32, 0, 336, 600, 87);
  paint(122, 0, 4, 200, 255);
  paint(125, 200, 4, 200, 255);
  paint(128, 400, 4, 200, 255);
  paint(122, 196, 246, 8, 255);
  paint(122, 396, 246, 8, 255);
  const frames = read();
  assert.equal(frames.length, 4);
  assert.equal(frames[0].h, 1);
  assert.ok(frames[0].x > 0.06);
  assert.ok(frames[0].x + frames[0].w > 0.3);
  paint(3, 80, 14, 14, 12);
  assert.equal(read()[0].x, 0);
});

test('a vertical paper gutter ends at the wide foot of an L-shaped scene', () => {
  const { paint, read } = page(100, 400, 600);
  paint(260, 0, 7, 500, 255);
  paint(0, 246, 260, 7, 255);
  paint(0, 496, 260, 7, 255);
  const frames = read();
  assert.equal(frames.length, 4);
  assert.ok(frames[2].x > 0.6 && frames[2].h < 0.86);
  assert.equal(frames[3].w, 1);
  assert.ok(frames[3].y > 0.8);
});
