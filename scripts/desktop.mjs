import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';

if (process.platform !== 'darwin') throw new Error('Use npm run dev for the web preview. The TONY app builds on macOS.');
const resources = 'apps/desktop/src-tauri/binaries';
mkdirSync(resources + '/tony-backend', { recursive: true });
if (!existsSync(resources + '/tony-workspace/skydive/libTonySkydive.dylib')) {
  const result = spawnSync(process.execPath, ['scripts/prepare-skydive.mjs'], { stdio: 'inherit' });
  if (result.status !== 0) process.exit(result.status ?? 1);
}
const child = spawn('../../../node_modules/.bin/tauri', ['dev'], { cwd: 'apps/desktop/src-tauri', stdio: 'inherit' });
child.on('exit', code => { process.exitCode = code ?? 1; });
