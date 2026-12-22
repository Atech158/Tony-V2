import { createServer } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openBotClient } from './openbot.js';
import { projectFiles } from './files.js';
import { skydiveClient } from './skydive.js';
import { openMacTarget, safeMacOpen } from './safe-mac.js';
import { macApprovals } from './mac-approvals.js';

export async function startDashboard({ transport, openbotAvailable, macWorker } = {}) {
  const port = Number(process.env.PORT || 3000);
  const sessionToken = process.env.JARVIS_DESKTOP_SESSION;
  const openbot = openBotClient({ url: process.env.OPENBOT_URL, key: process.env.OPENBOT_API_KEY, organization: process.env.OPENBOT_ORG, installToken: process.env.JARVIS_OPENBOT_INSTALL_TOKEN, transport });
  const files = await projectFiles(process.env.JARVIS_PROJECT_ROOT, process.env.JARVIS_HISTORY_DIR || resolve('.jarvis', 'history'));
  const mac = macWorker ? macApprovals(macWorker) : process.platform === 'darwin' && process.env.OPENSKYDIVE_MCP_TOKEN
    ? macApprovals(skydiveClient({
      url: process.env.OPENSKYDIVE_MCP_URL || 'http://127.0.0.1:8766/mcp',
      token: process.env.OPENSKYDIVE_MCP_TOKEN
    }))
    : null;
  const model = process.env.GEMINI_LIVE_MODEL || 'gemini-2.5-flash-native-audio-preview-12-2025';
  const assets = new Map([
    ['/', ['index.html', 'text/html']], ['/app.js', ['app.js', 'text/javascript']],
    ['/voice.js', ['voice.js', 'text/javascript']], ['/audio-worklet.js', ['audio-worklet.js', 'text/javascript']],
    ['/style.css', ['style.css', 'text/css']]
  ]);

  function error(status, message) { return Object.assign(new Error(message), { status }); }
  function field(value, name, max = 200) {
    if (typeof value !== 'string' || !value.trim() || value.length > max) throw error(400, 'Invalid ' + name + '.');
    return value.trim();
  }
  async function jsonBody(req) {
    if (req.headers['content-type'] !== 'application/json') throw error(415, 'Expected JSON.');
    const parts = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 4 * 1024 * 1024) throw error(413, 'Request is too large.');
      parts.push(chunk);
    }
    try {
      const body = JSON.parse(Buffer.concat(parts));
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error();
      return body;
    } catch { throw error(400, 'Invalid JSON object.'); }
  }

  async function voiceToken() {
    if (!process.env.GEMINI_API_KEY) throw error(503, 'Set GEMINI_API_KEY to enable Live voice.');
    const response = await fetch('https://generativelanguage.googleapis.com/v1alpha/auth_tokens', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': process.env.GEMINI_API_KEY },
      body: JSON.stringify({ uses: 1, newSessionExpireTime: new Date(Date.now() + 60000).toISOString() }),
      signal: AbortSignal.timeout(10000)
    });
    if (!response.ok) throw error(502, 'Gemini token request failed (HTTP ' + response.status + ').');
    const { name } = await response.json();
    if (!name) throw error(502, 'Gemini returned no session token.');
    return { token: name, model, macTools: Boolean(mac) };
  }

  async function api(method, path, req) {
    const botsAvailable = openbotAvailable ? openbotAvailable() : openbot.configured;
    if (method === 'GET') {
      if (path === '/api/status') return { openbot: botsAvailable, voice: Boolean(process.env.GEMINI_API_KEY), files: Boolean(files), mac: Boolean(mac) };
      if (path === '/api/mac/task' && mac) return { task: await mac.status() };
      if (path === '/api/bots' && botsAvailable) return { bots: await openbot.list('bots') };
      if (path === '/api/routines' && botsAvailable) return { routines: await openbot.list('routines') };
      if (path === '/api/history' && files) return { edits: await files.history() };
    }
    if (method !== 'POST') throw error(404, 'Unknown route.');
    const body = await jsonBody(req);
    const request = (...args) => {
      if (!botsAvailable) throw error(503, 'OpenBot is not connected. Mac control is available separately.');
      return openbot.request(...args);
    };
    const botId = () => field(body.botId, 'Bot');
    const conversation = () => '/conversations/' + encodeURIComponent(field(body.conversationId, 'conversation'));
    switch (path) {
      case '/api/bots':
        return request('/bots', 'POST', { name: field(body.name, 'name'), title: '', roleDescription: field(body.instructions, 'instructions', 8000), visibility: 'private' });
      case '/api/conversations':
        return request('/conversations', 'POST', { botIds: [botId()] });
      case '/api/messages':
        return request(conversation() + '/messages', 'POST', { id: field(body.id, 'message ID', 160), text: field(body.text, 'message', 16000), botId: botId() });
      case '/api/transcript':
        return request(conversation() + '/messages?botId=' + encodeURIComponent(botId()));
      case '/api/stop':
        return request(conversation() + '/runs/' + encodeURIComponent(field(body.runId, 'run ID', 200)) + '/stop', 'POST');
      case '/api/browser':
        return request('/computers/' + encodeURIComponent(botId()) + '/browser');
      case '/api/routines':
        return request('/routines', 'POST', {
          botId: botId(), conversationId: field(body.conversationId, 'conversation'), title: field(body.title, 'title'),
          instruction: field(body.instruction, 'instruction', 8000), cron: field(body.cron, 'cron'),
          timezone: field(body.timezone, 'time zone')
        });
      case '/api/mac/request':
        if (mac) {
          const app = process.platform === 'darwin' && safeMacOpen(body.text);
          if (app) return { task: await mac.launchApp(body.text, () => openMacTarget(app)) };
          if (macWorker) {
            try { await macWorker.ready(); }
            catch { throw error(503, 'Mac control is unavailable. Grant TONY permissions, then reopen Workspace.'); }
          }
          return { task: macWorker ? await mac.runRequestedTask(body.text) : mac.request(body.text) };
        }
        break;
      case '/api/mac/approve':
        if (mac) return { task: await mac.approve(body.id) };
        break;
      case '/api/mac/cancel':
        if (mac) return { task: mac.cancel(body.id) };
        break;
      case '/api/mac/stop':
        if (mac) return { task: await mac.stop(body.id) };
        break;
      case '/api/voice/token':
        return voiceToken();
      case '/api/files/read':
        if (files) return files.read(body.path);
        break;
      case '/api/files/save':
        if (files) return files.save(body.path, body.expected, body.content);
        break;
      case '/api/files/undo':
        if (files) return files.undo(body.id);
        break;
    }
    throw error(404, 'Feature is unavailable.');
  }

  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'self'; connect-src 'self' wss://generativelanguage.googleapis.com; frame-ancestors 'none'; form-action 'self'; base-uri 'none'");
    try {
      const hosts = ['localhost', '127.0.0.1'].map(host => host + ':' + server.address().port);
      if (!hosts.includes(req.headers.host) || (req.headers.origin && req.headers.origin !== 'http://' + req.headers.host)) {
        throw error(403, 'Open Jarvis from localhost.');
      }
      const { pathname } = new URL(req.url, 'http://localhost');
      if (sessionToken && pathname.startsWith('/api/')) {
        const expected = Buffer.from(sessionToken);
        const supplied = Buffer.from(req.headers['x-tony-workspace-session'] || '');
        if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
          throw error(403, 'Open Workspace in the TONY desktop app.');
        }
      }
      if (req.method === 'POST' && pathname.startsWith('/api/mac/') && req.headers.origin !== 'http://' + req.headers.host) {
        throw error(403, 'Mac actions require the local Jarvis page.');
      }
      const asset = assets.get(pathname);
      if (req.method === 'GET' && asset) {
        res.setHeader('Content-Type', asset[1] + '; charset=utf-8');
        res.end(await readFile(new URL('../public/' + asset[0], import.meta.url)));
        return;
      }
      const result = await api(req.method, pathname, req);
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify(result));
    } catch (caught) {
      res.statusCode = caught.status || (caught.code === 'ENOENT' ? 404 : 500);
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify({ error: caught.status ? caught.message : res.statusCode === 404 ? 'File does not exist.' : 'The operation failed.' }));
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  console.log('Jarvis listening at http://127.0.0.1:' + server.address().port);
  return {
    close: async () => {
      const task = mac?.snapshot();
      if (task && ['starting', 'running', 'uncertain'].includes(task.state)) {
        await mac.stop(task.id).catch(() => {});
      }
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    }
  };
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await startDashboard();
