import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const staging = path.resolve('apps/desktop/src-tauri/binaries/tony-workspace');
const backends = path.resolve('.jarvis/build');
const upstream = path.join(backends, 'open-skydive');
const revision = '6dc228ca6352938b2599c2b9901977278c661e5c';
const target = path.join(staging, 'skydive');

function run(file, args, cwd = root) {
  const result = spawnSync(file, args, { cwd, stdio: 'inherit' });
  if (result.status !== 0) throw new Error(file + ' failed while preparing the embedded Mac engine.');
}
if (process.platform !== 'darwin') throw new Error('Building the embedded Mac engine requires macOS and Swift 6.');
fs.mkdirSync(backends, { recursive: true });
if (!fs.existsSync(upstream)) run('git', ['clone', '--depth', '1', '--branch', 'v0.1.4', 'https://github.com/Anil-matcha/open-skydive.git', upstream]);
const head = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: upstream, encoding: 'utf8' });
if (head.stdout?.trim() !== revision) throw new Error('Unexpected Open Skydive source revision.');
// Install the planner's dependencies into TONY's existing Python environment.
const dependencies = `
import pathlib, tomllib, subprocess, sys
upstream = pathlib.Path(sys.argv[1])
dependencies = tomllib.loads((upstream / "pyproject.toml").read_text())["project"]["dependencies"]
# These libraries are shared with Gemini Live. Keep TONY's tested pins.
shared = {"websockets": "16.1.1", "idna": "3.21"}
requirements = [name + "==" + shared[name] if (name := dep.split("==", 1)[0]) in shared else dep
                for dep in dependencies]
subprocess.run([sys.executable, "-m", "pip", "install", *requirements], check=True)
`;
run('.venv/bin/python', ['-c', dependencies, upstream]);
// Restore the exact upstream build file before applying the deterministic embedding additions.
const manifest = spawnSync('git', ['show', 'HEAD:app/Package.swift'], { cwd: upstream, encoding: 'utf8' });
if (manifest.status !== 0) throw new Error('Could not read the pinned Swift package.');
const packagePath = path.join(upstream, 'app');
const swiftTarget = path.join(packagePath, 'Sources/TonySkydive');
fs.mkdirSync(swiftTarget, { recursive: true });
fs.copyFileSync('mac/skydive/TonySkydive.swift', path.join(swiftTarget, 'TonySkydive.swift'));
fs.copyFileSync('mac/skydive/BrainConnection.swift', path.join(packagePath, 'Sources/OpenSkydiveClient/BrainConnection.swift'));
const upstreamClient = spawnSync('git', ['show', 'HEAD:app/Sources/OpenSkydiveClient/ClientSession.swift'], { cwd: upstream, encoding: 'utf8' });
if (upstreamClient.status !== 0) throw new Error('Could not read the pinned Swift client.');
const configAnchor = '    public var autoConfirm: Bool? = nil';
const replyAnchor = '        if let o = overlay {\n            o.model.requestConfirm(id: r.confirm_id, summary: r.summary,';
if (!upstreamClient.stdout.includes(configAnchor) || !upstreamClient.stdout.includes(replyAnchor)) {
  throw new Error('Pinned Open Skydive confirmation hook changed.');
}
const client = upstreamClient.stdout
  .replace(configAnchor, configAnchor + '\n    public var nativeConfirmation: ((ConfirmRequest, @escaping (Bool) -> Void) -> Void)?')
  .replace(replyAnchor, `        if let confirm = config.nativeConfirmation {
            confirm(r) { [weak self] approved in
                self?.send(EventType.confirmReply, ConfirmReply(confirmID: r.confirm_id, approved: approved))
            }
            return
        }
` + replyAnchor);
fs.writeFileSync(path.join(packagePath, 'Sources/OpenSkydiveClient/ClientSession.swift'), client);
const patched = manifest.stdout
  .replace('products: [', 'products: [\n        .library(name: "TonySkydive", type: .dynamic, targets: ["TonySkydive"]),')
  .replace('targets: [\n        // Pure Foundation', 'targets: [\n        .target(name: "TonySkydive", dependencies: ["OpenSkydiveClient", "OpenSkydiveCore"], swiftSettings: v5),\n        // Pure Foundation');
if (!patched.includes('.target(name: "TonySkydive"')) throw new Error('Pinned Swift package layout changed.');
fs.writeFileSync(path.join(packagePath, 'Package.swift'), patched);
run('swift', ['build', '-c', 'release', '--product', 'TonySkydive'], packagePath);
const output = spawnSync('swift', ['build', '-c', 'release', '--show-bin-path'], { cwd: packagePath, encoding: 'utf8' });
if (output.status !== 0) throw new Error('Could not locate the native library.');
fs.mkdirSync(target, { recursive: true });
fs.copyFileSync(path.join(output.stdout.trim(), 'libTonySkydive.dylib'), path.join(target, 'libTonySkydive.dylib'));
fs.copyFileSync(path.join(upstream, 'LICENSE'), path.join(target, 'LICENSE-OpenSkydive.txt'));
const identity = process.env.APPLE_SIGNING_IDENTITY || '';
run('codesign', ['--force', '--sign', identity || '-', path.join(target, 'libTonySkydive.dylib')]);
// Remove artifacts from source builds that previously used a standalone planner.
fs.rmSync(path.join(target, 'brain'), { recursive: true, force: true });
fs.rmSync(path.join(target, 'brain.py'), { force: true });
