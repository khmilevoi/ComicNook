'use strict';

const { execFile } = require('node:child_process');
const { existsSync, readFileSync } = require('node:fs');
const { join } = require('node:path');
const { edit, valid } = require('./jev-geometry.cjs');

// Run the same detector as the browser outside the HTTP server's event loop.
// Only bounded, downsampled rasters cross this pipe.
function detectRasters(bytes, detailed) {
  const { detect } = require(
    existsSync(join(__dirname, 'panels.js')) ? './panels.js' : '../src/analysis/panels.js',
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
  const args = [process.execPath, __filename];
  if (detailed) args.push('--detailed');
  return runLayout(imageBytes, signal, args, detailed ? 24 : 8);
}

async function refine(imageBytes, signal, settings) {
  // Длина JSON в байтах отделяет настройки от бинарного оригинала.
  const metadata = Buffer.from(JSON.stringify(settings));
  if (metadata.length > 1024 * 1024) throw new Error('Invalid refinement settings');
  const header = Buffer.alloc(4);
  header.writeUInt32LE(metadata.length);
  return runLayout(imageBytes, signal, ['--refine'], 8, [header, metadata]);
}

function runLayout(imageBytes, signal, args, limitMiB, prefix = []) {
  const python =
    process.env.PANEL_TRANSLATION_PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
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
      ['-B', join(__dirname, 'jev-layout.py'), ...args],
      { signal, timeout: 60000, maxBuffer: limitMiB * 1024 * 1024, env, windowsHide: true },
      (err, output) => {
        if (err) return failed();
        try {
          const layout = JSON.parse(output);
          if (!prefix.length) layout.jpeg = Buffer.from(layout.jpeg, 'base64');
          for (const option of [layout, ...Object.values(layout.alternates || {})]) {
            option.overlay = Buffer.from(option.overlay, 'base64');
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
      for (const bytes of prefix) child.stdin.write(bytes);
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
    Math.abs(yes - no) + Number.EPSILON < 0.2 ||
    Math.abs(yes + no - 1) > 0.01
  )
    return false;
  return proposal.kind === 'split'
    ? choice === 'yes' && yes > no
    : proposal.kind === 'merge' && choice === 'no' && no > yes;
}

function evaluate({ raw, proposals = [] }, answers = {}) {
  const accepted = proposals
    .filter((p) => accepts(p, answers?.[p.name]))
    .sort(
      (a, b) =>
        answers[b.name].confidence - answers[a.name].confidence || a.name.localeCompare(b.name),
    );
  return edit(raw, accepted);
}

function apply(layout, { choice = layout.base, answers } = {}) {
  // Координаты в тысячных служат только для сравнения вариантов.
  const selected = choice === layout.base ? layout : layout.alternates?.[choice];
  if (!valid(selected?.raw)) return layout.raw;
  return evaluate(selected, answers).panels;
}

if (require.main === module) {
  const result = detectRasters(readFileSync(0), process.argv[2] === '--detailed');
  process.stdout.write(JSON.stringify(result));
}

module.exports = { prepare, refine, evaluate, apply };
