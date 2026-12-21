import { spawnSync } from 'node:child_process';

const python = '.venv/bin/python';
const setup = 'Create .venv with Python 3.12 and run .venv/bin/python -m pip install -r backend/requirements-lock.txt.';
const version = spawnSync(python, ['-c', 'import sys; print(f"{sys.version_info.major}.{sys.version_info.minor}")'], {
  encoding: 'utf8'
});
if (version.status !== 0 || version.stdout.trim() !== '3.12') {
  const found = version.stdout?.trim();
  console.error(found ? `TONY needs Python 3.12 in .venv. Found Python ${found}.` : 'TONY could not find a working .venv/bin/python.');
  console.error(setup);
  process.exit(1);
}

const backend = spawnSync(python, ['-c', 'import tony.server; import onnxruntime'], { stdio: 'inherit' });
if (backend.status !== 0) {
  console.error('TONY’s Python backend dependencies are incomplete. ' + setup);
  process.exit(1);
}
