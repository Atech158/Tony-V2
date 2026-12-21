import assert from 'node:assert/strict';
import { test } from 'node:test';
import { skydiveClient } from '../src/skydive.js';
import { macApprovals } from '../src/mac-approvals.js';

test('initializes MCP and sends a verified Background task over loopback', async () => {
  const calls = [];
  const client = skydiveClient({
    url: 'http://127.0.0.1:8766/mcp', token: 'a'.repeat(32),
    transport: async (url, options) => {
      assert.equal(url.hostname, '127.0.0.1');
      assert.equal(options.redirect, 'error');
      assert.equal(options.headers.Authorization, 'Bearer ' + 'a'.repeat(32));
      const command = JSON.parse(options.body);
      calls.push(command);
      if (!command.id) return new Response(null, { status: 202 });
      const result = command.method === 'initialize' ? { protocolVersion: '2025-03-26' }
        : { content: [{ type: 'text', text: '{"task_id":42,"state":"pending"}' }] };
      return new Response('event: message\r\ndata: ' + JSON.stringify({ jsonrpc: '2.0', id: command.id, result }) + '\r\n\r\n', {
        headers: { 'Content-Type': 'text/event-stream' }
      });
    }
  });
  assert.throws(() => skydiveClient({ url: 'https://example.com/mcp', token: 'a'.repeat(32) }));
  assert.equal((await client.start('Open Calculator')).task_id, 42);
  assert.deepEqual(calls.map(call => call.method), ['initialize', 'notifications/initialized', 'tools/call']);
  assert.deepEqual(calls[2].params, {
    name: 'openskydive_run_task', arguments: { text: 'Open Calculator', mode: 'background', check_steps: true }
  });
});

test('approval is single-use and Stop during dispatch waits for acknowledgment', async () => {
  const events = [];
  let completeStart;
  const service = macApprovals({
    start: text => {
      events.push(text);
      return new Promise(resolve => { completeStart = resolve; });
    },
    stop: async () => { events.push('stop'); return { stopped: true }; }
  });
  const denied = service.request('Open Notes');
  assert.equal(service.cancel(denied.id).state, 'cancelled');
  await assert.rejects(service.approve(denied.id), { status: 409 });
  const approved = service.request('Open Calculator');
  assert.deepEqual(events, []);
  await assert.rejects(service.approve('wrong-id'), { status: 409 });
  const started = service.approve(approved.id);
  await assert.rejects(service.approve(approved.id), { status: 409 });
  assert.equal((await service.stop(approved.id)).state, 'starting');
  completeStart({ task_id: 42 });
  assert.equal((await started).state, 'stopped');
  assert.deepEqual(events, ['Open Calculator', 'stop']);
});

test('uncertain dispatch blocks new approvals until Stop is confirmed', async () => {
  let stop = false;
  const service = macApprovals({
    start: async () => { throw new Error('Disconnected'); },
    stop: async () => ({ stopped: stop })
  });
  const task = service.request('Open Notes');
  assert.equal((await service.approve(task.id)).state, 'uncertain');
  assert.throws(() => service.request('Open Calculator'), { status: 409 });
  assert.equal((await service.stop(task.id)).state, 'uncertain');
  stop = true;
  assert.equal((await service.stop(task.id)).state, 'stopped');
  assert.equal(service.request('Open Calculator').state, 'pending');
});
