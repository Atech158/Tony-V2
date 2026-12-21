import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { internalOpenBot } from '../src/openbot-transport.js';
import { openBotClient } from '../src/openbot.js';
import { localSkydive } from '../src/skydive-local.js';

test('OpenBot requests pass through the internal bridge without a renderer credential', async () => {
  const child = new EventEmitter();
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  const requests = createInterface({ input: child.stdin });
  requests.on('line', line => {
    const request = JSON.parse(line);
    assert.equal(request.path, '/api/v2/organizations/default/bots');
    assert.equal(request.method, 'GET');
    assert.equal(request.token, undefined);
    child.stdout.write(JSON.stringify({
      id: request.id, status: 200, body: '{"bots":[{"id":"bot"}],"nextCursor":null}'
    }) + '\n');
  });
  const bridge = internalOpenBot(child);
  try {
    assert.deepEqual(await openBotClient({ transport: bridge.transport }).list('bots'), [{ id: 'bot' }]);
    bridge.close();
    await assert.rejects(openBotClient({ transport: bridge.transport }).list('bots'), /Could not reach/);
  } finally {
    bridge.close();
    requests.close();
    child.stdout.destroy();
  }
});

test('Mac task requests use the private Unix control protocol', { skip: process.platform === 'win32' }, async () => {
  const directory = await mkdtemp('/tmp/tony-test-');
  const path = join(directory, 'engine');
  const received = [];
  const server = createServer(socket => {
    const lines = createInterface({ input: socket });
    lines.once('line', line => {
      const command = JSON.parse(line);
      received.push(command);
      socket.end(JSON.stringify({
        value: command.op === 'run_task' ? { task_id: 42 } : command.op === 'stop' ? { stopped: true } : []
      }) + '\n');
    });
  });
  try {
    server.listen(path);
    await once(server, 'listening');
    const worker = localSkydive(path);
    assert.deepEqual(await worker.ready(), []);
    assert.equal((await worker.start('Open Calculator')).task_id, 42);
    assert.deepEqual(await worker.stop(), { stopped: true });
    assert.deepEqual(received, [
      { op: 'tasks' },
      { op: 'run_task', text: 'Open Calculator', mode: 'background', check_steps: true },
      { op: 'stop' }
    ]);
  } finally {
    if (server.listening) await new Promise(resolve => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  }
});
