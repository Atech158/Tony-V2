import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, mock } from 'node:test';
import { projectFiles } from '../src/files.js';
import { openBotClient } from '../src/openbot.js';

test('project edits capture history, undo, and refuse stale or escaping changes', async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'jarvis-'));
  try {
    const root = join(scratch, 'project');
    await mkdir(root);
    const path = join(root, 'notes.txt');
    await writeFile(path, 'original');
    await writeFile(join(scratch, 'outside.txt'), 'private');
    await symlink(join(scratch, 'outside.txt'), join(root, 'linked.txt'));
    const files = await projectFiles(root, join(scratch, 'journal'));
    assert.equal((await files.read('notes.txt')).content, 'original');
    await assert.rejects(files.read('linked.txt'));
    await assert.rejects(files.read('../outside.txt'));
    const edit = await files.save('notes.txt', 'original', 'first edit');
    await assert.rejects(files.save('notes.txt', 'original', 'stale'), { status: 409 });
    await writeFile(path, 'manual update');
    await assert.rejects(files.undo(edit.id), { status: 409 });
    assert.equal(await readFile(path, 'utf8'), 'manual update');
    await writeFile(path, 'first edit');
    await files.undo(edit.id);
    assert.equal(await readFile(path, 'utf8'), 'original');
    await assert.rejects(files.undo(edit.id), { status: 409 });
    assert.equal((await files.history()).length, 2);
  } finally { await rm(scratch, { recursive: true, force: true }); }
});

test('OpenBot bearer authentication, pagination, and idempotency', async () => {
  const requests = [];
  mock.method(globalThis, 'fetch', async (url, options) => {
    requests.push({ url, ...options });
    if (options.method === 'POST') return Response.json({ bot: { id: 'third' } }, { status: 201 });
    if (url.searchParams.has('cursor')) return Response.json({ bots: [{ id: 'second' }], nextCursor: null });
    return Response.json({ bots: [{ id: 'first' }], nextCursor: 'next' });
  });
  try {
    const client = openBotClient({ url: 'http://localhost:3001', organization: 'default', key: 'obk_fixture' });
    assert.deepEqual(await client.list('bots'), [{ id: 'first' }, { id: 'second' }]);
    const response = await client.request('/bots', 'POST', { name: 'Third' });
    assert.equal(response.bot.id, 'third');
    assert.equal(requests[0].url.pathname, '/api/v2/organizations/default/bots');
    assert.equal(requests[0].headers.Authorization, 'Bearer obk_fixture');
    assert.equal(requests[2].redirect, 'error');
    assert.match(requests[2].headers['Idempotency-Key'], /^[a-f0-9-]{36}$/);
  } finally { mock.restoreAll(); }
});

test('managed OpenBot uses the install header only with a loopback HTTP origin', async () => {
  assert.throws(() => openBotClient({ url: 'https://example.com', installToken: 'fixture' }));
  mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url.origin, 'http://127.0.0.1:3011');
    assert.equal(options.headers['X-OpenBot-Install-Token'], 'fixture');
    assert.equal(options.headers.Authorization, undefined);
    return Response.json({ bots: [], nextCursor: null });
  });
  try {
    const client = openBotClient({ url: 'http://127.0.0.1:3011', installToken: 'fixture' });
    assert.deepEqual(await client.list('bots'), []);
  } finally { mock.restoreAll(); }
});
