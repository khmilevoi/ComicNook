import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';

const windows = process.platform === 'win32';
const local = windows ? '.venv/Scripts/python.exe' : '.venv/bin/python';
const python = existsSync(local) ? local : windows ? 'python' : 'python3';
for (const directory of ['translation', 'tools']) {
  const result = spawnSync(python, ['-B', '-m', 'unittest', 'discover', '-s', directory], {
    stdio: 'inherit',
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exitCode = result.status ?? 1;
}
