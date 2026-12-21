import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { access, cp, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { localSkydive } from '../src/skydive-local.js';
import { internalOpenBot } from '../src/openbot-transport.js';
import { openBotClient } from '../src/openbot.js';
import { startDashboard } from '../src/server.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const data = process.env.JARVIS_RUNTIME_DIR || join(root, '.jarvis', 'runtime');
const checkout = join(data, 'openbot');
const revision = 'e0fd8e72519c9cd28cda3f15e1651a509e409dc2';
const tag = 'v1.2.25';
const lock = join(data, 'launch.lock');
const secret = () => randomBytes(32).toString('hex');
const baseEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
  /^(PATH|HOME|USER|TMPDIR|LANG|LC_.*|DOCKER_CONFIG|DOCKER_HOST|DOCKER_CONTEXT|XDG_RUNTIME_DIR|SSL_CERT_FILE)$/.test(name)));
if (process.platform === 'darwin') {
  baseEnv.PATH = [
    baseEnv.PATH || '/usr/bin:/bin:/usr/sbin:/sbin',
    '/usr/local/bin', '/opt/homebrew/bin', join(homedir(), '.docker/bin'),
    '/Applications/Docker.app/Contents/Resources/bin'
  ].join(':');
}
let composeEnv, brain, bridge, openbotStartup, openbotReady = false, dashboard, socketDirectory, shutdown, ownsLock = false, interrupted = false, stopOpenBot = false;
const lifetime = new AbortController();

function command(file, args, { cwd = root, env = baseEnv, stdio = 'inherit', signal } = {}) {
  return spawn(file, args, { cwd, env, stdio, signal });
}

function finished(child) {
  return new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (code, signal) => {
      if (code === 0 || signal === 'SIGTERM' || signal === 'SIGINT') resolve();
      else reject(new Error('A runtime process exited with ' + (code ?? signal) + '.'));
    });
  });
}

async function exists(path) {
  try { await access(path); return true; }
  catch { return false; }
}

async function state() {
  const path = join(data, 'openbot.json');
  if (await exists(path)) return JSON.parse(await readFile(path, 'utf8'));
  const result = {
    project: 'jarvis-' + randomBytes(6).toString('hex'),
    install: secret(), computer: secret(), tools: secret(), managed: secret(),
    encryption: randomBytes(32).toString('base64')
  };
  const temporary = path + '.' + process.pid;
  await writeFile(temporary, JSON.stringify(result), { mode: 0o600, flag: 'wx' });
  await rename(temporary, path);
  return result;
}

async function prepareCheckout() {
  const head = () => spawnSync('git', ['rev-parse', 'HEAD'], { cwd: checkout, env: baseEnv, encoding: 'utf8' }).stdout?.trim();
  if (head() === revision) return;
  if (await exists(checkout)) throw new Error('Jarvis’s managed OpenBot checkout has an unexpected revision.');
  const temporary = checkout + '-' + process.pid;
  try {
    await finished(command('git', ['clone', '--depth', '1', '--branch', tag, 'https://github.com/CopilotKit/openbot.git', temporary], { signal: lifetime.signal }));
    const cloned = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: temporary, env: baseEnv, encoding: 'utf8' });
    if (cloned.stdout?.trim() !== revision) throw new Error('The OpenBot release revision did not match the pinned revision.');
    await rename(temporary, checkout);
  } finally { await rm(temporary, { recursive: true, force: true }); }
}

function compose(args, signal, stdio) {
  return command('docker', ['compose', '--profile', 'openbot', '-f', 'docker-compose.yml', '-f', 'docker-compose.healthchecks.yml', '-f', join(root, 'scripts/openbot.jarvis.yml'), ...args], {
    cwd: checkout, env: composeEnv, signal, stdio
  });
}

async function waitUntil(check, message, timeout) {
  const end = Date.now() + timeout;
  while (Date.now() < end && !lifetime.signal.aborted) {
    try { if (await check()) return; } catch { /* The dependencies may still be warming up. */ }
    await delay(750);
  }
  lifetime.signal.throwIfAborted();
  throw new Error(message);
}

async function startOpenBot(intelligence) {
  const dockerReady = () => spawnSync('docker', ['info', '--format', '{{.ServerVersion}}'], {
    env: baseEnv, timeout: 4000, encoding: 'utf8'
  }).status === 0;
  if (!dockerReady()) {
    console.log('Waiting for Docker Desktop…');
    await finished(command('/usr/bin/open', ['-a', 'Docker'], { signal: lifetime.signal }));
    await waitUntil(dockerReady, 'Docker did not become ready. Finish its setup or select a working context.', 90000);
  }

  const config = await state();
  await prepareCheckout();
  lifetime.signal.throwIfAborted();
  const botKey = process.env.OPENAI_API_KEY || process.env.OPENROUTER_API_KEY || process.env.GEMINI_API_KEY;
  const botBase = process.env.OPENBOT_MODEL_BASE_URL || (!process.env.OPENAI_API_KEY && (
    process.env.OPENROUTER_API_KEY ? 'https://openrouter.ai/api/v1' :
    process.env.GEMINI_API_KEY ? 'https://generativelanguage.googleapis.com/v1beta/openai/' : ''));
  const tenant = join(data, 'personal-tenant');
  await cp(join(checkout, 'examples', 'personal'), tenant, { recursive: true });
  const model = process.env.OPENBOT_MODEL || (process.env.OPENAI_API_KEY ? 'gpt-5.6-terra' :
    process.env.OPENROUTER_API_KEY ? 'google/gemini-2.5-flash-lite' : 'gemini-3.5-flash-lite');
  // JSON is also valid YAML. Keep the upstream personal-edition tenant and
  // choose its seed model to match the credential passed into the container.
  await writeFile(join(tenant, 'model.yaml'), JSON.stringify({
    model: { provider: 'openai', credential_secret_ref: 'openai-api-key', default_model: model }
  }), { mode: 0o600 });
  composeEnv = {
    ...baseEnv,
    COMPOSE_PROJECT_NAME: config.project, OPENBOT_BACKEND_TAG: tag, OPENBOT_EDITION: 'personal',
    OPENBOT_SINGLE_USER: 'true', OPENBOT_ONE_COMPUTER_EACH: 'false', COMPUTER_SUPERVISOR_CONTAINER_URL: '',
    OPENBOT_INSTALL_TOKEN: config.install, COMPUTER_TOKEN: config.computer,
    AGENT_TOOL_TOKEN: config.tools, MANAGED_AGENT_TOKEN: config.managed,
    KEY_ENCRYPTION_KEY: config.encryption, SERVER_APP_PORT: '',
    JARVIS_OPENBOT_BRIDGE_SCRIPT: join(root, 'scripts/openbot-bridge.cjs'), JARVIS_OPENBOT_TENANT: tenant, OPENBOT_GATEWAY_PROXY: 'on', OPENAI_API_KEY: botKey || '', OPENAI_BASE_URL: botBase || '',
    BOT_MODEL: model,
    INTELLIGENCE_API_KEY: intelligence,
    INTELLIGENCE_API_URL: process.env.INTELLIGENCE_API_URL || 'https://api.intelligence.copilotkit.ai',
    INTELLIGENCE_GATEWAY_WS_URL: process.env.INTELLIGENCE_GATEWAY_WS_URL || 'wss://realtime.intelligence.copilotkit.ai'
  };
  console.log('Starting the managed OpenBot backend…');
  stopOpenBot = true;
  await finished(compose(['up', '-d', '--build', '--wait', 'postgres', 'object-storage', 'agent-computer', 'agent-langgraph-ts'], lifetime.signal));
  await finished(compose(['run', '--rm', 'object-storage-init'], lifetime.signal));
  await finished(compose(['up', '-d', 'server'], lifetime.signal));
  const bridgeProcess = compose(['run', '--rm', '-T', 'jarvis-bridge'], undefined, ['pipe', 'pipe', 'inherit']);
  bridge = internalOpenBot(bridgeProcess);
  const openbot = openBotClient({ transport: bridge.transport });
  await waitUntil(async () => Array.isArray(await openbot.list('bots')),
    'OpenBot did not answer on its internal channel. Check Docker and the Intelligence credential.', 90000);

}

async function launch() {
  if (process.platform !== 'darwin') throw new Error('The integrated Mac launcher requires macOS. Use npm run workspace:dev for the standalone dashboard.');
  const intelligence = process.env.CPK_INTELLIGENCE_API_KEY || process.env.INTELLIGENCE_API_KEY;
  if (process.env.JARVIS_PARENT_PIPE !== '1') throw new Error('Open the Workspace from the TONY desktop app.');
  const skydive = process.env.JARVIS_SKYDIVE_DIR || join(root, 'skydive');
  const python = join(skydive, 'brain', 'python', 'bin', 'python3');
  if (!await exists(python)) throw new Error('The embedded Mac engine is missing. Run the desktop preparation step or install a complete TONY release.');
  await mkdir(data, { recursive: true, mode: 0o700 });
  try { await mkdir(lock); ownsLock = true; }
  catch (error) {
    if (error.code === 'EEXIST') throw new Error('Jarvis is already launching or running. See README if a crash left a launch lock.');
    throw error;
  }

  lifetime.signal.throwIfAborted();
  socketDirectory = await mkdtemp('/tmp/tony-v2-');
  const worker = localSkydive(join(socketDirectory, 'c'));
  brain = command(python, ['-I', '-B', '-u', join(skydive, 'brain.py'), socketDirectory], {
    env: {
      ...baseEnv,
      GEMINI_API_KEY: process.env.GEMINI_API_KEY || '',
      OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY || '',
      TONY_SKYDIVE_PROVIDER: process.env.TONY_SKYDIVE_PROVIDER ||
        (process.env.OPENROUTER_API_KEY && !process.env.GEMINI_API_KEY
          ? 'openrouter:google/gemini-2.5-flash-lite' : 'gemini:gemini-3.5-flash-lite')
    },
    stdio: ['ignore', 'ignore', 'inherit']
  });
  const brainDone = finished(brain);
  // Attach the exit listener before awaiting socket setup.
  const nativeSocket = join(socketDirectory, 's');
  await Promise.race([
    waitUntil(() => exists(nativeSocket), 'The embedded Mac engine did not start.', 15000),
    brainDone.then(() => { throw new Error('The embedded Mac engine exited during startup.'); })
  ]);
  console.log('TONY native session ' + nativeSocket);
  lifetime.signal.throwIfAborted();
  dashboard = await startDashboard({
    transport: intelligence ? (url, options) => bridge.transport(url, options) : undefined,
    openbotAvailable: () => openbotReady,
    macWorker: worker
  });
  if (intelligence) openbotStartup = startOpenBot(intelligence).then(() => {
    openbotReady = true;
  }).catch(() => {
    if (!interrupted) console.error('OpenBot startup failed. Mac control is still available.');
  });
  await Promise.race([
    new Promise(resolve => {
      if (interrupted) resolve();
      else lifetime.signal.addEventListener('abort', resolve, { once: true });
    }),
    brainDone.then(() => {
      if (!interrupted) throw new Error('The embedded Mac engine exited.');
    })
  ]);
}

async function cleanup() {
  if (shutdown) return shutdown;
  shutdown = (async () => {
    await dashboard?.close();
    lifetime.abort();
    await openbotStartup;
    brain?.kill('SIGTERM');
    bridge?.close();
    if (socketDirectory) await rm(socketDirectory, { recursive: true, force: true });
    if (stopOpenBot) {
      try {
        const child = compose(['stop']);
        const timer = setTimeout(() => child.kill('SIGTERM'), 30000);
        try { await finished(child); }
        finally { clearTimeout(timer); }
      } catch { console.error('Could not stop the managed OpenBot stack. Check Docker Desktop.'); }
    }
    if (ownsLock) await rm(lock, { recursive: true, force: true });
  })();
  return shutdown;
}

function interrupt() {
  interrupted = true;
  lifetime.abort();
}
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, interrupt);
if (process.env.JARVIS_PARENT_PIPE === '1') {
  process.stdin.on('end', interrupt);
  process.stdin.resume();
}

try { await launch(); }
catch (error) {
  if (!interrupted) { console.error('TONY startup: ' + error.message); process.exitCode = 1; }
} finally { await cleanup(); }

process.stdin.pause();
