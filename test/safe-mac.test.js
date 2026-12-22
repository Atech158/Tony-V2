import assert from 'node:assert/strict';
import { test } from 'node:test';
import { safeMacApp, safeMacOpen } from '../src/safe-mac.js';
import { macApprovals } from '../src/mac-approvals.js';

test('only exact launches of recognized apps use the automatic path', () => {
  assert.equal(safeMacApp('Open the Calculator app.'), 'com.apple.calculator');
  assert.equal(safeMacApp('Open Finder'), 'com.apple.finder');
  for (const fullTask of ['Open Calculator and delete a file', 'Open Safari to example.com',
    'Open Calculator; rm something', 'Open Calculator\nthen erase data', 'Open Terminal']) {
    assert.equal(safeMacApp(fullTask), null);
  }
});

test('automatic app launch records its outcome, while generic tasks still await approval', async () => {
  const worker = { start: () => assert.fail('Planner must not run without approval') };
  const mac = macApprovals(worker);
  let launched = 0;
  assert.equal((await mac.launchApp('Open Calculator', async () => { launched++; })).state, 'done');
  assert.equal(launched, 1);
  assert.equal(mac.request('Open Finder and move files').state, 'pending');
  assert.equal(launched, 1);
});

test('only fixed Finder folder navigation can open a path automatically', () => {
  assert.deepEqual(safeMacOpen('Show the Downloads folder in Finder'), {
    bundle: 'com.apple.finder', folder: 'Downloads'
  });
  assert.equal(safeMacOpen('Open Downloads and remove the oldest item'), null);
  assert.equal(safeMacOpen('Open /tmp/Downloads'), null);
});

test('a user-requested embedded task reaches the guarded worker without a blanket approval', async () => {
  const seen = [];
  const mac = macApprovals({
    async start(text) { seen.push(text); return { task_id: 12 }; },
    async status(id) { return { task_id: id, state: 'running' }; }
  });
  assert.equal((await mac.runRequestedTask('Type hello into the current draft')).state, 'running');
  assert.deepEqual(seen, ['Type hello into the current draft']);
  await assert.rejects(mac.runRequestedTask('Type it again'), { status: 409 });
});

test('Chrome launches directly and compound Chrome tasks stay with the guarded worker', () => {
  assert.equal(safeMacApp('Open Google Chrome'), 'com.google.Chrome');
  assert.equal(safeMacApp('Open Chrome'), 'com.google.Chrome');
  assert.equal(safeMacApp('Open Google Chrome and close all tabs'), null);
});

test('new tasks reconcile a finished worker even if Workspace never polled', async () => {
  let nextId = 0;
  const mac = macApprovals({
    async start() { return { task_id: ++nextId }; },
    async status(id) { return { task_id: id, state: 'done' }; }
  });
  await mac.runRequestedTask('Type the first line');
  assert.equal((await mac.runRequestedTask('Type the second line')).state, 'running');
  assert.equal(nextId, 2);
  let opened = false;
  assert.equal((await mac.launchApp('Open Chrome', async () => { opened = true; })).state, 'done');
  assert.equal(opened, true);
});
