const test = require('node:test');
const assert = require('node:assert/strict');
const { review, validate } = require('../../sync/jev-review.cjs');

const jpeg = Buffer.from('original');
const overlay = Buffer.from('outlined');
const full = { x: 0, y: 0, w: 1, h: 1 };
const split = [
  { ...full, w: 0.5 },
  { ...full, x: 0.5, w: 0.5 },
];
const cut = (seam, axis = 'x', name = 'A') => ({
  name,
  kind: 'split',
  axis,
  remove: [0],
  seam,
  jpeg,
});
const divide = cut([500, 0, 500, 1000]);
const option = (raw, proposals = []) => ({ raw, proposals, overlay });
function page(raw = [full], alternate, proposals = []) {
  const choices = { A: [] };
  if (alternate) choices.B = [];
  return { jpeg, base: 'A', choices, ...option(raw, proposals), alternates: { B: alternate } };
}
const vote = (choice, probabilities, confidence = 0.95) => ({ choice, probabilities, confidence });
const yes = vote('yes', { yes: 0.97, no: 0.03 });
const no = vote('no', { yes: 0.03, no: 0.97 });
const overview = {
  multiple: 0.95,
  tilted: 0.05,
  inset: 0.05,
  missing: 0.95,
  extra: 0.01,
  usable: 0.96,
  count: vote('two', { one: 0.01, two: 0.99 }),
};
const best = { ...overview, fitB: 0.99, layout: vote('B', { A: 0.1, B: 0.9 }) };
function inspect(input, answers, options = {}) {
  const calls = [];
  return review({
    page: input,
    detailed: true,
    ask: async (request) => {
      calls.push(request);
      assert.ok(answers.length, 'unexpected API call');
      return answers.shift();
    },
    ...options,
  }).then((result) => {
    assert.equal(answers.length, 0);
    return { result, calls };
  });
}

test('a lone detailed candidate is checked against the clean page even without crops', async () => {
  const { result, calls } = await inspect(page(), [overview]);
  assert.equal(calls[0].questions.layout, undefined);
  assert.equal(calls[0].assets[calls[0].state.original].data_base64, jpeg.toString('base64'));
  assert.equal(
    calls[0].assets[calls[0].questions.missing.instructions.map].data_base64,
    overlay.toString('base64'),
  );
  assert.deepEqual(result.panels, [full]);
  assert.ok(result.needsReview);
  assert.ok(result.reasons.includes('scene-disagreement'));
  assert.doesNotMatch(JSON.stringify(result), /base64|Buffer|jpeg|overlay/);
  await inspect(page(), [], { detailed: false });
});

test('ties, weak leads, rejected maps and contradictory scenes cannot replace a good base', async () => {
  const base = page(split, option([full]));
  const signals = { ...best, multiple: 0.05, missing: 0.01 };
  for (const change of [
    { layout: vote('B', { A: 0.5, B: 0.5 }) },
    { layout: vote('B', { A: 0.46, B: 0.54 }) },
    { layout: vote('B', { A: 0.03, B: 0.97 }, 0.79) },
    { usable: 0.01 },
    { usable: 0.51 },
    { multiple: 0.98 },
    { fitB: 0.7 },
  ]) {
    const { result } = await inspect(base, [{ ...signals, ...change }]);
    assert.deepEqual(result.panels, split);
    assert.ok(result.needsReview);
  }
  const { result } = await inspect(base, [{ ...signals, usable: 0.48 }], { before: [full] });
  assert.deepEqual(result.panels, [full]);
});

test('a disputed detailed result cannot replace a compatible earlier layout', async () => {
  for (const [raw, signals, before] of [
    [[full], overview, split],
    [split, { ...overview, multiple: 0.01, missing: 0.01, extra: 0.99 }, [full]],
  ]) {
    const { result } = await inspect(page(raw), [signals], {
      before,
      refine: async () => option(raw),
    });
    assert.deepEqual(result.panels, before);
    assert.ok(result.reasons.includes('scene-disagreement'));
    assert.ok(result.reasons.includes('retained-previous'));
  }
  const { result } = await inspect(page(split), [{ ...overview, usable: 0.55 }], {
    before: [full],
  });
  assert.deepEqual(result.panels, split);
});

test('ordinary review checks the selected alternative and keeps its exact slanted polygon', async () => {
  const first = {
    ...split[0],
    polygon: [
      [0, 0],
      [0.5, 0],
      [0.48321, 1],
      [0, 1],
    ],
  };
  const alternate = option(
    [first, split[1]],
    [{ ...cut([500, 500, 1000, 500], 'y'), remove: [1] }],
  );
  const { result, calls } = await inspect(page([full], alternate), [best, { A: yes }], {
    detailed: false,
  });
  assert.equal(result.choice, 'B');
  assert.equal(result.panels.length, 3);
  assert.deepEqual(result.panels[0], first);
  assert.equal(result.variants.B[0].polygon[2][0], 0.48321);
  assert.ok(result.reasons.includes('count-disagreement'));
  assert.ok(calls[0].assets[calls[0].questions.layout.criteria.B]);
  assert.ok(calls[1].questions.A.instructions.crop);
});

test('a confident single illustration vetoes a false cut, a count alone cannot cut it', async () => {
  const { result } = await inspect(page([full], null, [divide]), [
    { ...overview, multiple: 0.03 },
    { A: yes },
  ]);
  assert.deepEqual(result.panels, [full]);
  assert.ok(result.reasons.includes('conflicting-edit'));
  assert.ok(result.reasons.includes('count-disagreement'));
});

test('two additional passes at most, scoped to changed fragments with previous seams excluded', async () => {
  const settings = [];
  const { result } = await inspect(
    page([full], null, [divide]),
    [overview, { A: yes }, { A: yes }, { A: yes }],
    {
      refine: async (input) => {
        settings.push(structuredClone(input));
        const y = settings.length === 1 ? 500 : 250;
        return option(input.raw, [cut([0, y, 500, y], 'y')]);
      },
    },
  );
  assert.equal(result.panels.length, 4);
  assert.equal(settings.length, 2);
  assert.deepEqual(settings[0].excluded, [divide.seam]);
  assert.deepEqual(settings[0].focus, [0, 1]);
  assert.deepEqual(settings[1].focus, [0, 1]);
  assert.deepEqual(
    result.boundaries.map((b) => b.pass),
    [0, 1, 2],
  );
});

test('targeted search starts after an empty initial pass and stops at unchanged or repeated layouts', async () => {
  for (const repeat of [true, false]) {
    let runs = 0;
    const { result } = await inspect(page(), [overview, { A: yes }, { A: repeat ? no : yes }], {
      refine: async ({ raw }) =>
        option(raw, [
          ++runs === 1 ? divide : { ...divide, kind: 'merge', remove: [0, 1], insert: [full] },
        ]),
    });
    assert.equal(runs, 2);
    assert.deepEqual(result.panels, split);
    assert.equal(result.reasons.includes('cycle'), repeat);
  }
  let runs = 0;
  await inspect(page(), [overview], {
    refine: async ({ raw }) => {
      runs++;
      return option(raw);
    },
  });
  assert.equal(runs, 1);
});

test('Box is a hint for one inset, not a frame until Noul and the local edges both agree', async () => {
  const box = { x: 0.2, y: 0.2, w: 0.3, h: 0.3 };
  const verified = { ...box, x: 0.21 };
  const signals = { ...overview, inset: 0.97 };
  for (const [present, confidence, edges, accepted] of [
    [0.95, null, true, true],
    [0.96, 0.79, true, false],
    [0.4, 0.95, true, false],
    [0.95, 0.96, false, false],
  ]) {
    const { result, calls } = await inspect(
      page(),
      [signals, { present, locate: { confidence, box } }],
      {
        refine: async ({ raw, box: hint }) => ({
          ...option(raw),
          inset: hint && edges ? verified : undefined,
        }),
      },
    );
    assert.equal(Object.keys(calls[1].assets).length, 1);
    assert.equal(calls[1].questions.present.type, 'noul');
    assert.equal(calls[1].questions.locate.type, 'box');
    assert.deepEqual(result.panels, accepted ? [full, verified] : [full]);
    if (!accepted) assert.ok(result.needsReview);
  }
  await inspect(page(), [signals], { detailed: false, page: page([full], option(split)) });
});

test('all maps may be rejected while a locally verified new split survives a forced tie', async () => {
  const signals = { ...best, usable: 0.02, fitB: 0.02, layout: vote('B', { A: 0.5, B: 0.5 }) };
  const { result } = await inspect(page([full], option(split)), [signals, { A: yes }], {
    refine: async ({ raw }) => option(raw, raw.length === 1 ? [cut([0, 500, 1000, 500], 'y')] : []),
  });
  assert.equal(result.choice, 'A');
  assert.deepEqual(result.panels, [
    { ...full, h: 0.5 },
    { ...full, y: 0.5, h: 0.5 },
  ]);
  assert.ok(result.reasons.includes('no-clear-fit'));
});

test('Box is mapped back to the original page and cannot select the padding', async () => {
  const input = { ...page(), viewport: { x: 0.25, y: 0, w: 0.5, h: 1 } };
  for (const x of [0.375, 0.125]) {
    const box = { x, y: 0.25, w: 0.125, h: 0.25 };
    const { result, calls } = await inspect(
      input,
      [
        { ...overview, inset: 0.99 },
        { present: 0.99, locate: { box, confidence: 0.9 } },
      ],
      {
        refine: async ({ raw, box }) => ({ ...option(raw), inset: box }),
      },
    );
    assert.deepEqual(calls[1].state.rectangles, [[0.25, 0, 0.75, 1]]);
    assert.deepEqual(
      result.panels,
      x === 0.375 ? [full, { x: 0.25, y: 0.25, w: 0.25, h: 0.25 }] : [full],
    );
  }
});

test('typed Noul and Box responses reject malformed probabilities and coordinates', () => {
  const questions = { present: { type: 'noul' }, locate: { type: 'box' } };
  const present = { type: 'noul', noul: 0.97 };
  const locate = {
    type: 'box',
    confidence: null,
    box: { left: 0.25, top: 0.5, right: 0.75, bottom: 0.75 },
  };
  assert.deepEqual(validate({ present, locate }, questions), {
    present: 0.97,
    locate: { box: { x: 0.25, y: 0.5, w: 0.5, h: 0.25 }, confidence: null },
  });
  for (const invalid of [
    { ...present, noul: NaN },
    { ...present, noul: 1.1 },
    { ...present, type: 'choice' },
  ])
    assert.throws(() => validate({ present: invalid, locate }, questions));
  for (const invalid of [
    { ...locate, confidence: -1 },
    { ...locate, box: { ...locate.box, left: -0.2 } },
  ])
    assert.throws(() => validate({ present, locate: invalid }, questions));
});
