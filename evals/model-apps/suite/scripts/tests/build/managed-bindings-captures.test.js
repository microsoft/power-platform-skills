'use strict'; // @test area=build layer=unit kind=pin
// What the managed binding store takes of the Node host, when, and with which receiver, is what it was before its rules moved into the
// engine and its file work behind the store port (fixtures/managed-bindings-captures.json, recorded from that code by
// helpers/managed-bindings-captures.js --write). An embedder that wraps a library export or replaces a global sees the same thing: the
// record lease's and the atomic write's exports are taken when the store's module loads, the clock when a handle opens, the file system,
// hashing, ids and URL parsing at each call; the folder and fingerprint helpers are called bare.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { captureTable, FIXTURE } = require('../helpers/managed-bindings-captures.js');

const PLUGIN = path.join(PLUGIN_ROOT);
const recorded = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
const now = captureTable(PLUGIN);

test('every library function and global the store reaches is taken at the same moment and called with the same receiver', () => {
  assert.deepEqual(now.table, recorded.table);
});

test('a lease wrapper installed before the store loads and refusing at the retirement: nothing is retired', () => {
  assert.equal(now.probe.withheldRetirement, 'refused by the wrapper');
  assert.equal(now.probe.retirementsAfterWithheld, 0);
});

test('the folder and fingerprint helpers, wrapped by strict functions, are called bare', () => {
  assert.deepEqual(now.probe.receivers, { environmentFingerprint: ['undefined'], workspaceRoot: ['undefined'] });
});

test('the clock replaced after a handle opened does not change the retirement\'s time; the lease keeps the release it took', () => {
  assert.deepEqual(now.probe.retiredAt, ['2020-01-01T00:00:00.000Z']);
  assert.equal(now.probe.replacedReleaseCalls, 0);
  assert.deepEqual(now.probe, recorded.probe);
});
