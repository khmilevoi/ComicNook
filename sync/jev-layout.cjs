'use strict';

const { execFile } = require('node:child_process');
const { existsSync, readFileSync } = require('node:fs');
const { join } = require('node:path');

// Run the same detector as the browser outside the HTTP server's event loop.
// Only bounded, downsampled rasters cross this pipe.
function detectRasters(bytes, detailed) {
  const { detect } = require(
    existsSync(join(__dirname, 'panels.js')) ? './panels.js' : '../src/panels.js',
  );
  let offset = 0;
  const limits = detailed ? [1536, 1088, 800, 576] : [800, 1088, 576];
  return limits.map((limit) => {
    const width = bytes.readUInt32LE(offset),
      height = bytes.readUInt32LE(offset + 4);
    offset += 8;
    const end = offset + width * height * 4;
    if (!width || !height || Math.max(width, height) > limit || end > bytes.length)
      throw new Error('Invalid raster');
    const data = bytes.subarray(offset, end);
    offset = end;
    const trace = {};
    const panels = detect({ width, height, data }, trace);
    return { panels, compatibleWithLayout1: trace.compatibleWithLayout1 === true };
  });
}

function prepare(imageBytes, signal, detailed = false) {
  const python =
    process.env.PANEL_TRANSLATION_PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
  const args = ['-B', join(__dirname, 'jev-layout.py'), process.execPath, __filename];
  if (detailed) args.push('--detailed');
  const env = { OPENBLAS_NUM_THREADS: '1', OMP_NUM_THREADS: '1' };
  for (const name of [
    'PATH',
    'SystemRoot',
    'TEMP',
    'TMP',
    'LANG',
    'HOME',
    'USERPROFILE',
    'APPDATA',
    'LOCALAPPDATA',
  ]) {
    if (process.env[name]) env[name] = process.env[name];
  }
  return new Promise((resolve, reject) => {
    const failed = () => reject(new Error('Layout preparation failed'));
    const child = execFile(
      python,
      args,
      { signal, timeout: 60000, maxBuffer: (detailed ? 24 : 8) * 1024 * 1024, env, windowsHide: true },
      (err, output) => {
        if (err) return failed();
        try {
          const layout = JSON.parse(output);
          layout.jpeg = Buffer.from(layout.jpeg, 'base64');
          for (const option of [layout, ...Object.values(layout.alternates || {})]) {
            for (const p of option.proposals) p.jpeg = Buffer.from(p.jpeg, 'base64');
          }
          resolve(layout);
        } catch {
          failed();
        }
      },
    );
    if (child.stdin) {
      child.stdin.on('error', failed);
      child.stdin.end(imageBytes);
    }
  });
}

function accepts(proposal, answer) {
  const { choice, confidence, probabilities } = answer || {};
  const { yes, no } = probabilities || {};
  if (
    ![yes, no, confidence].every((n) => Number.isFinite(n) && n >= 0 && n <= 1) ||
    confidence < 0.8 ||
    yes === no ||
    Math.abs(yes + no - 1) > 0.01
  )
    return false;
  return proposal.kind === 'split'
    ? choice === 'yes' && yes > no
    : proposal.kind === 'merge' && choice === 'no' && no > yes;
}

function apply({ raw, choices, base, proposals }, { choice = base, answers = {} } = {}) {
  if (choice !== base) {
    if (!Object.hasOwn(choices, choice)) return raw;
    return choices[choice].map(([l, t, r, b]) => ({
      x: l / 1000,
      y: t / 1000,
      w: (r - l) / 1000,
      h: (b - t) / 1000,
    }));
  }
  // Crop questions only refer to the unrounded original. Apply disjoint
  // edits at their original indices, in the detector's reading order.
  const replace = new Map();
  for (const p of proposals
    .filter((p) => accepts(p, answers?.[p.name]))
    .sort(
      (a, b) =>
        answers[b.name].confidence - answers[a.name].confidence || a.name.localeCompare(b.name),
    )) {
    if (p.remove.some((i) => replace.has(i))) continue;
    for (const i of p.remove) replace.set(i, []);
    replace.set(Math.min(...p.remove), p.insert);
  }
  return raw.flatMap((box, i) => replace.get(i) ?? [box]);
}

if (require.main === module) {
  const result = detectRasters(readFileSync(0), process.argv[2] === '--detailed');
  process.stdout.write(JSON.stringify(result));
}

module.exports = { prepare, apply };
