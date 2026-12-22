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
