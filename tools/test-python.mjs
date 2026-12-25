import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';

const windows = process.platform === 'win32';
const local = windows ? '.venv/Scripts/python.exe' : '.venv/bin/python';
const python = existsSync(local) ? local : windows ? 'python' : 'python3';
const result = spawnSync(python, ['-B', '-m', 'unittest', 'discover', '-s', 'translation'], {
  stdio: 'inherit',
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
