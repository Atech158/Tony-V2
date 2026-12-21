import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { access, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { skydiveClient } from '../src/skydive.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const data = join(root, '.jarvis', 'runtime');
const checkout = join(data, 'openbot');
const revision = 'e0fd8e72519c9cd28cda3f15e1651a509e409dc2';
const tag = 'v1.2.25';
const lock = join(data, 'launch.lock');
const secret = () => randomBytes(32).toString('hex');
const baseEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
  /^(PATH|HOME|USER|TMPDIR|LANG|LC_.*|DOCKER_CONFIG|DOCKER_HOST|DOCKER_CONTEXT|XDG_RUNTIME_DIR|SSL_CERT_FILE)$/.test(name)));
let composeEnv, mcp, dashboard, shutdown, ownsLock = false, interrupted = false, stopOpenBot = false;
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

async function freePort() {
  const socket = createServer();
  const port = await new Promise((resolve, reject) => {
    socket.once('error', reject);
    socket.listen(0, '127.0.0.1', () => resolve(socket.address().port));
  });
  await new Promise(resolve => socket.close(resolve));
  return port;
}

async function state() {
  const path = join(data, 'openbot.json');
  if (await exists(path)) return JSON.parse(await readFile(path, 'utf8'));
  const result = {
    project: 'jarvis-' + randomBytes(6).toString('hex'),
    install: secret(), computer: secret(), tools: secret(), managed: secret(),
    encryption: randomBytes(32).toString('base64'), ports: {}
  };
  const servers = ['SERVER_PORT', 'POSTGRES_PORT', 'COMPUTER_PORT', 'LANGGRAPH_TS_PORT', 'ARTIFACTS_PORT'];
  for (const name of servers) {
    let port;
    do { port = await freePort(); } while (Object.values(result.ports).includes(port));
    result.ports[name] = port;
  }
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

function compose(args, signal) {
  return command('docker', ['compose', '--profile', 'openbot', '-f', 'docker-compose.yml', '-f', 'docker-compose.healthchecks.yml', '-f', join(root, 'scripts/openbot.jarvis.yml'), ...args], {
    cwd: checkout, env: composeEnv, signal
  });
}

async function waitUntil(check, message, timeout) {
  const end = Date.now() + timeout;
  while (Date.now() < end && !interrupted) {
    try { if (await check()) return; } catch { /* The dependencies may still be warming up. */ }
    await delay(750);
  }
  if (interrupted) throw new Error('Launch cancelled.');
  throw new Error(message);
}

async function launch() {
  if (process.platform !== 'darwin') throw new Error('The integrated Mac launcher requires macOS. Use npm run dev for the standalone dashboard.');
  const intelligence = process.env.CPK_INTELLIGENCE_API_KEY || process.env.INTELLIGENCE_API_KEY;
  if (!intelligence) throw new Error('Set CPK_INTELLIGENCE_API_KEY for the OpenBot Intelligence project before the first launch. See README.');
  const candidates = [process.env.OPENSKYDIVE_APP, '/Applications/OpenSkydive.app', join(homedir(), 'Applications/OpenSkydive.app')].filter(Boolean);
  let app, python;
  for (const candidate of candidates) {
    const executable = join(resolve(candidate), 'Contents/Resources/brain/python/bin/python3');
    if (await exists(executable)) { app = resolve(candidate); python = executable; break; }
  }
  if (!app) throw new Error('Install the OpenSkydive macOS release in Applications before the first launch.');
  const dockerReady = () => spawnSync('docker', ['info', '--format', '{{.ServerVersion}}'], {
    env: baseEnv, timeout: 4000, encoding: 'utf8'
  }).status === 0;
  if (!dockerReady()) {
    console.log('Waiting for Docker Desktop…');
    await finished(command('/usr/bin/open', ['-a', 'Docker'], { signal: lifetime.signal }));
    await waitUntil(dockerReady, 'Docker did not become ready. Finish its setup or select a working context.', 90000);
  }

  await mkdir(data, { recursive: true, mode: 0o700 });
  try { await mkdir(lock); ownsLock = true; }
  catch (error) {
    if (error.code === 'EEXIST') throw new Error('Jarvis is already launching or running. See README if a crash left a launch lock.');
    throw error;
  }
  const config = await state();
  await prepareCheckout();
  lifetime.signal.throwIfAborted();
  const openbotUrl = 'http://127.0.0.1:' + config.ports.SERVER_PORT;
  const botKey = process.env.OPENAI_API_KEY || process.env.OPENROUTER_API_KEY || process.env.GEMINI_API_KEY;
  const botBase = process.env.OPENBOT_MODEL_BASE_URL || (!process.env.OPENAI_API_KEY && (
    process.env.OPENROUTER_API_KEY ? 'https://openrouter.ai/api/v1' :
    process.env.GEMINI_API_KEY ? 'https://generativelanguage.googleapis.com/v1beta/openai/' : ''));
  composeEnv = {
    ...baseEnv, ...Object.fromEntries(Object.entries(config.ports).map(([name, port]) => [name, String(port)])),
    COMPOSE_PROJECT_NAME: config.project, OPENBOT_BACKEND_TAG: tag, OPENBOT_EDITION: 'personal',
    OPENBOT_SINGLE_USER: 'true', OPENBOT_ONE_COMPUTER_EACH: 'false', COMPUTER_SUPERVISOR_CONTAINER_URL: '',
    OPENBOT_INSTALL_TOKEN: config.install, COMPUTER_TOKEN: config.computer,
    AGENT_TOOL_TOKEN: config.tools, MANAGED_AGENT_TOKEN: config.managed,
    KEY_ENCRYPTION_KEY: config.encryption, SERVER_APP_PORT: '',
    JARVIS_MANAGED_OPENBOT_URL: openbotUrl, OPENBOT_GATEWAY_PROXY: 'on', OPENAI_API_KEY: botKey || '', OPENAI_BASE_URL: botBase || '',
    BOT_MODEL: process.env.OPENBOT_MODEL || '',
    INTELLIGENCE_API_KEY: intelligence,
    INTELLIGENCE_API_URL: process.env.INTELLIGENCE_API_URL || 'https://api.intelligence.copilotkit.ai',
    INTELLIGENCE_GATEWAY_WS_URL: process.env.INTELLIGENCE_GATEWAY_WS_URL || 'wss://realtime.intelligence.copilotkit.ai'
  };
  console.log('Starting the managed OpenBot backend…');
  stopOpenBot = true;
  await finished(compose(['up', '-d', '--build', '--wait', 'postgres', 'object-storage', 'agent-computer', 'agent-langgraph-ts'], lifetime.signal));
  await finished(compose(['run', '--rm', 'object-storage-init'], lifetime.signal));
  await finished(compose(['up', '-d', 'server'], lifetime.signal));
  await waitUntil(async () => {
    const response = await fetch(openbotUrl + '/api/v2/organizations/default/bots', {
      headers: { 'X-OpenBot-Install-Token': config.install },
      redirect: 'error', signal: AbortSignal.timeout(2000)
    });
    return response.ok && Array.isArray((await response.json()).bots);
  }, 'OpenBot did not answer its authenticated Bot API. Check the OpenBot startup logs and Intelligence setup.', 90000);

  lifetime.signal.throwIfAborted();
  console.log('Starting Open Skydive…');
  await finished(command('/usr/bin/open', ['-a', app], { signal: lifetime.signal }));
  const macPort = await freePort();
  const token = secret();
  const mcpUrl = 'http://127.0.0.1:' + macPort + '/mcp';
  const worker = skydiveClient({ url: mcpUrl, token });
  let workerFailure;
  mcp = command(python, ['-I', '-B', '-u', '-m', 'openskydive.cli', 'mcp', '--http', '127.0.0.1:' + macPort], {
    env: { ...baseEnv, OPENSKYDIVE_MCP_TOKEN: token }
  });
  let workerExited = false;
  const mcpDone = finished(mcp).catch(error => { workerFailure = error; }).finally(() => { workerExited = true; });
  await waitUntil(async () => {
    if (workerExited) return true;
    await worker.ready();
    return true;
  }, 'Open Skydive MCP did not become ready. Verify the installed release completed onboarding.', 15000);
  if (workerExited) throw workerFailure || new Error('Open Skydive MCP exited during startup.');
  lifetime.signal.throwIfAborted();

  dashboard = command(process.execPath, ['src/server.js'], {
    env: {
      ...baseEnv, PORT: process.env.PORT || '3000', OPENBOT_URL: openbotUrl, OPENBOT_ORG: 'default',
      JARVIS_OPENBOT_INSTALL_TOKEN: config.install,
      OPENSKYDIVE_MCP_URL: mcpUrl, OPENSKYDIVE_MCP_TOKEN: token,
      JARVIS_PROJECT_ROOT: process.env.JARVIS_PROJECT_ROOT || '',
      GEMINI_API_KEY: process.env.GEMINI_API_KEY || '',
      GEMINI_LIVE_MODEL: process.env.GEMINI_LIVE_MODEL || ''
    }
  });
  await Promise.race([finished(dashboard), mcpDone.then(() => {
    if (!interrupted) throw workerFailure || new Error('Open Skydive MCP stopped unexpectedly.');
  })]);
}

async function cleanup() {
  if (shutdown) return shutdown;
  shutdown = (async () => {
    dashboard?.kill('SIGTERM');
    mcp?.kill('SIGTERM');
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

for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => {
  interrupted = true;
  lifetime.abort();
  dashboard?.kill('SIGTERM');
  mcp?.kill('SIGTERM');
});

try { await launch(); }
catch (error) {
  if (!interrupted) { console.error(error.message); process.exitCode = 1; }
} finally { await cleanup(); }
