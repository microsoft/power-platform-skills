'use strict'; // @test area=hosts layer=unit kind=behaviour
// The shared Node ports factory (scripts/host/node/ports.js) as its callers see it: which keys it hands out and in what order, that
// a set of ports keeps each port it gave, which reads it makes when a port is called rather than when it is made (tests replace
// the clock, the entropy and the scrub), and how its two options change the file and lock ports. The bindings that take their scratch
// folder from the Node host keep their exports, in order.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

const { nodePorts } = require('../host/node/ports.js');

test('the factory hands out its keys in one order, a fresh frozen set per call, and the same port on every read of a set', () => {
  const a = nodePorts();
  const b = nodePorts();
  assert.deepEqual(Object.keys(a), ['clock', 'entropy', 'url', 'hash', 'redact', 'files', 'locks']);
  assert.ok(Object.isFrozen(a) && a !== b);
  for (const key of Object.keys(a)) {
    assert.equal(a[key], a[key], `${key}: one port per set`);
    assert.notEqual(a[key], b[key], `${key}: each set makes its own`);
    assert.ok(Object.isFrozen(a[key]), `${key} is frozen`);
  }
  assert.deepEqual({ ...a }, Object.fromEntries(Object.keys(a).map((k) => [k, a[k]])), 'a spread copies the same ports');
});

test('the clock, the entropy and the scrub are looked up when they are called, not when the ports are made', (t) => {
  const ports = nodePorts();
  t.mock.method(Date, 'now', () => 1234);
  assert.equal(ports.clock.now(), 1234);
  t.mock.method(crypto, 'randomUUID', () => 'stubbed-id');
  assert.equal(ports.entropy.uuid(), 'stubbed-id');
  assert.throws(() => ports.entropy.bytes(-1), { name: 'TypeError', message: 'entropy.bytes: n is a whole number, 0 or more' });
  assert.equal(ports.entropy.bytes(3).length, 3);
  const redaction = require('../lib/output-redaction.js');
  t.mock.method(redaction, 'redactOutput', (text) => `scrubbed:${text}`);
  assert.equal(ports.redact.text('x'), 'scrubbed:x');
  assert.equal(ports.hash.sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  assert.deepEqual({ ...ports.url.parse('https://contoso.crm.dynamics.com/x') }.host, 'contoso.crm.dynamics.com');
});

test('beside a caller\'s own fs the files port reads through it and the locks port refuses; null is taken as given', () => {
  const seen = [];
  const own = { readFileSync: (file, enc) => { seen.push([file, enc]); return 'text'; } };
  const ports = nodePorts({ fs: own });
  assert.equal(ports.files.readText('a.json'), 'text');
  assert.deepEqual(seen, [['a.json', 'utf8']]);
  assert.throws(() => ports.locks.takeRecordLock('r', 'r.lock', {}), { name: 'TypeError', code: 'PORT_UNSUPPORTED' });
  assert.throws(() => nodePorts({ fs: null }).files.readText('a.json'), { name: 'TypeError', message: "Cannot read properties of null (reading 'readFileSync')" });
  assert.equal(typeof nodePorts({ leaseHelpersNow: true }).locks.takeRecordLock, 'function');
});

test('the bindings that make a throwaway folder keep their exports, in order', () => {
  assert.deepEqual(Object.keys(require('../lib/throwaway-sdk.js')), ['withThrowawaySdk']);
  assert.deepEqual(Object.keys(require('../lib/sdk-first.js')), ['sdkFirst', 'connectivity', 'connectivityRefusal', 'connectivityCloudOf',
    'connectivityRouteRefusal', 'connectivityPreflight', 'powerAppsPreflight', 'CONNECTIVITY_REFUSALS']);
});
