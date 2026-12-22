import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, statSync } from 'node:fs';

if (process.platform !== 'darwin') throw new Error('Use npm run dev for the web preview. The TONY app builds on macOS.');
const python = spawnSync(process.execPath, ['scripts/check-desktop-python.mjs'], { stdio: 'inherit' });
if (python.status !== 0) process.exit(python.status ?? 1);
if (!existsSync('backend/models/vosk-model-small-en-us-0.15/am/final.mdl')) {
  const wake = spawnSync('.venv/bin/python', ['scripts/prepare-wake-model.py'], { stdio: 'inherit' });
  if (wake.status !== 0) console.warn('The built-in Hey Tony model could not be prepared. Manual activation remains available.');
}
const resources = 'apps/desktop/src-tauri/binaries';
mkdirSync(resources + '/tony-backend', { recursive: true });
const library = resources + '/tony-workspace/skydive/libTonySkydive.dylib';
const sources = ['scripts/prepare-skydive.mjs', 'mac/skydive/TonySkydive.swift', 'mac/skydive/BrainConnection.swift'];
const upstream = '.jarvis/build/open-skydive/src';
const planner = spawnSync('.venv/bin/python', ['-c', 'import dotenv, openskydive.server'], {
  env: { ...process.env, PYTHONPATH: upstream }, stdio: 'ignore'
});
if (!existsSync(library) || planner.status !== 0 || sources.some(file => statSync(file).mtimeMs > statSync(library).mtimeMs)) {
  const result = spawnSync(process.execPath, ['scripts/prepare-skydive.mjs'], { stdio: 'inherit' });
  if (result.status !== 0) process.exit(result.status ?? 1);
}
const child = spawn('../../../node_modules/.bin/tauri', ['dev'], { cwd: 'apps/desktop/src-tauri', stdio: 'inherit' });
child.on('exit', code => { process.exitCode = code ?? 1; });
