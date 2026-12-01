'use strict'; // @test area=engine-core layer=unit kind=behaviour
// The engine halves of the impure leaves take their I/O as ports. A host that hands one without a port it needs is refused at once,
// with the port named, before anything is read: never a late TypeError after reads were made, never a missing port answered as a
// spec's error, a refused URL or an empty name. The Node bindings under scripts/lib hand every port, so the local route never meets
// these refusals; leaf-goldens.test.js holds its answers.

const test = require('node:test');
const assert = require('node:assert');

const { createContentHash } = require('../../engine/state/content-hash.js');
const { hostAppSpec } = require('../../engine/contract/app-spec-host.js');
const ai = require('../../engine/features/app/ai-app-settings.js');
const commandState = require('../../engine/contract/command-state-approvals.js');

// The refusal a missing port is the engine's one entry check (engine/support/required-ports.js): a TypeError with the code
// PORT_MISSING, naming every missing port — or the missing method of a port, as `url.parse` — in `ports` and in the message.
const missingPort = (...ports) => (error) => {
  assert.strictEqual(error.code, 'PORT_MISSING', String(error && error.stack));
  assert.ok(error instanceof TypeError);
  assert.deepStrictEqual(error.ports, ports);
  for (const port of ports) assert.ok(error.message.includes(port), error.message);
  return true;
};

// A port that records every call made on it, so a test can say "nothing was read".
function recorder() {
  const calls = [];
  const fn = (...args) => { calls.push(args); throw new Error('a refused host must not be called'); };
  return { calls, fn };
}

test('content-hash: a missing or non-function sha256 / resolveAppSource is refused when the half is made, nothing called', () => {
  const hash = recorder();
  const resolve = recorder();
  assert.throws(() => createContentHash({ resolveAppSource: resolve.fn }), missingPort('sha256'));
  assert.throws(() => createContentHash({ sha256: 'sha', resolveAppSource: resolve.fn }), missingPort('sha256'));
  assert.throws(() => createContentHash({ sha256: hash.fn }), missingPort('resolveAppSource'));
  assert.throws(() => createContentHash({ sha256: hash.fn, resolveAppSource: null }), missingPort('resolveAppSource'));
  assert.throws(() => createContentHash(), missingPort('sha256', 'resolveAppSource'));
  assert.deepStrictEqual([hash.calls, resolve.calls], [[], []]);
});

test('app-spec-host: a missing readPluginVersion / parseUrl is refused when the host is made, the manifest unread', () => {
  const read = recorder();
  const parse = recorder();
  assert.throws(() => hostAppSpec({ parseUrl: parse.fn }), missingPort('readPluginVersion'));
  assert.throws(() => hostAppSpec({ readPluginVersion: read.fn }), missingPort('parseUrl'));
  assert.throws(() => hostAppSpec({ readPluginVersion: read.fn, parseUrl: {} }), missingPort('parseUrl'));
  assert.throws(() => hostAppSpec(), missingPort('readPluginVersion', 'parseUrl'));
  assert.deepStrictEqual([read.calls, parse.calls], [[], []]);
});

test('ai-app-settings: proveAppOverride without its wait port is refused before the first read, retried or not', async () => {
  const reads = [];
  const read = { queryRecords: async (...args) => { reads.push(args); return []; } };
  for (const opts of [undefined, {}, { attempts: 1 }, { attempts: 3, delayMs: 500 }, { attempts: 3, delayMs: 0 }]) {
    await assert.rejects(ai.proveAppOverride(read, '00000000-0000-4000-8000-000000000001', 'Setting', opts), missingPort('wait'));
    await assert.rejects(ai.proveAppOverride(read, '00000000-0000-4000-8000-000000000001', 'Setting', opts, 'later'), missingPort('wait'));
  }
  assert.deepStrictEqual(reads, []);
});

test('command-state: the origin and both approval keys without a url port are refused, naming it', () => {
  const fields = { origin: 'https://contoso.crm.dynamics.com', appId: null, tableId: null, entity: 'account', location: 0, rowId: null, ifMatch: 'W/"1"', desired: {} };
  assert.throws(() => commandState.canonicalOrigin('https://contoso.crm.dynamics.com'), missingPort('url.parse'));
  assert.throws(() => commandState.canonicalOrigin('https://contoso.crm.dynamics.com', { parse: 'no' }), missingPort('url.parse'));
  assert.throws(() => commandState.commandStateApprovalKey(fields), missingPort('url.parse'));
  assert.throws(() => commandState.commandTablePublishApprovalKey(fields), missingPort('url.parse'));
});
