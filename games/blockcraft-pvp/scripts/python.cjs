'use strict';
const { spawnSync } = require('node:child_process');
const choices = process.env.BC_PYTHON ? [[process.env.BC_PYTHON]] :
  process.platform === 'win32' ? [['py', '-3'], ['python']] : [['python3'], ['python']];
for (const [exe, ...args] of choices) {
  const check = spawnSync(exe, [...args, '-B', '-c', 'import sqlite3,sys;sys.exit(sys.version_info < (3,10))'],
    { windowsHide: true, timeout: 10000 });
  if (check.status !== 0) continue;
  const run = spawnSync(exe, [...args, '-B', ...process.argv.slice(2)], { stdio: 'inherit' });
  if (run.error) throw run.error;
  process.exitCode = run.status ?? 1;
  process.exit(process.exitCode);
}
console.error('需要 Python 3.10+（含 SQLite）。可用 BC_PYTHON 指定 python.exe 的完整路径。');
process.exitCode = 1;
