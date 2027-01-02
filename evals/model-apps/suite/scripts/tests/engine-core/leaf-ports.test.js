'use strict'; // @test area=engine-core layer=unit kind=behaviour
// The engine halves of the impure leaves take their I/O as ports. A host that hands one without a port it needs is refused at once,
// with the port named, before anything is read: never a late TypeError after reads were made, never a missing port answered as a
// spec's error, a refused URL or an empty name. The Node bindings under scripts/lib hand every port, so the local route never meets
// these refusals; leaf-goldens.test.js holds its answers.

const test = require('node:test');
const assert = require('node:assert');

const { createContentHash } = require('../../../../../../plugins/model-apps/engine/state/content-hash.js');
const { hostAppSpec } = require('../../../../../../plugins/model-apps/engine/contract/app-spec-host.js');
const ai = require('../../../../../../plugins/model-apps/engine/features/app/ai-app-settings.js');
const commandState = require('../../../../../../plugins/model-apps/engine/contract/command-state-approvals.js');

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

// takePorts is requirePorts for a factory that keeps its ports: it reads each port and each named method once, and what it answers is
// what was read then — a getter that answers another port, or a method replaced later, is never met — bound to the port it came from.
test('required-ports: takePorts keeps what one read answered and refuses as requirePorts does', () => {
  const { takePorts, requirePorts } = require('../../../../../../plugins/model-apps/engine/support/required-ports.js');
  const files = { name: 'files', unlink() { return this.name; } };
  let reads = 0;
  const given = { get files() { reads += 1; return reads === 1 ? files : undefined; }, hash: { sha256Hex: 1 } };
  const kept = takePorts('factory', given, { files: ['unlink'] }, { hash: ['sha256Hex'] });
  files.unlink = () => 'replaced';
  assert.strictEqual(kept.files.unlink(), 'files');
  assert.strictEqual(reads, 1);
  assert.strictEqual(kept.hash, undefined, 'an optional port that is not whole is left out');
  assert.ok(Object.isFrozen(kept) && Object.isFrozen(kept.files));
  let hashReads = 0;
  const hash = { tag: 'h', sha256Hex() { return this.tag; } };
  const withHash = takePorts('factory', { files, get hash() { hashReads += 1; return hashReads === 1 ? hash : undefined; } }, { files: ['unlink'] }, { hash: ['sha256Hex'] });
  hash.sha256Hex = () => 'replaced';
  assert.strictEqual(withHash.hash.sha256Hex(), 'h', 'a whole optional port is kept as one read answered it, bound to its port');
  assert.strictEqual(hashReads, 1);
  assert.ok(Object.isFrozen(withHash.hash));
  assert.strictEqual(takePorts('factory', { files }, { files: ['unlink'] }, { hash: ['sha256Hex'] }).hash, undefined, 'an absent optional port is not refused');
  const spec = { files: ['unlink', 'join'], url: null };
  const refusal = (fn) => { try { fn(); } catch (e) { return [e.message, e.code, e.ports]; } return null; };
  assert.deepStrictEqual(refusal(() => takePorts('factory', { files }, spec)), refusal(() => requirePorts('factory', { files }, spec)));
  assert.throws(() => takePorts('factory', null, spec), missingPort('files.unlink', 'files.join', 'url'));
});

// A port function is taken without reading anything of it but itself: not its `name` or `length` (Function.prototype.bind reads both,
// so a getter there, or a Proxy's trap, threw its own raw error out of the check). The function taken calls the port with the same
// `this` (the port set, or the port the method came from) and the same arguments, and answers or throws what it does. A port whose
// shape cannot be asked (a revoked Proxy, from Array.isArray) is refused by the typed refusal, never by a raw error. The refusals
// keep their words.
test('required-ports: takePorts reads nothing of a port function, keeps its receiver and arguments, and refuses only with PORT_MISSING', () => {
  const { takePorts, requirePorts, PORT_MISSING } = require('../../../../../../plugins/model-apps/engine/support/required-ports.js');
  const metadata = (fn) => Object.defineProperties(fn, {
    name: { get() { throw new Error('name was read'); } },
    length: { get() { throw new Error('length was read'); } },
  });
  const trapped = [];
  const proxied = (target) => new Proxy(target, {
    get(t, k) { trapped.push(`get ${String(k)}`); throw new Error(`${String(k)} was read`); },
    getOwnPropertyDescriptor(t, k) { trapped.push(`own ${String(k)}`); throw new Error(`${String(k)} was asked`); },
    has(t, k) { trapped.push(`has ${String(k)}`); throw new Error(`${String(k)} was asked`); },
  });
  const seen = [];
  const ports = { loadMakerSdk: metadata(function loadMakerSdk(...args) { seen.push([this, args]); return 'sdk'; }) };
  const scratch = { make: proxied(function make(...args) { seen.push([this, args]); return 'made'; }), remove: metadata(function remove() { throw new Error('removal failed'); }) };
  ports.scratch = scratch;
  const kept = takePorts('withThrowawaySdk', ports, { scratch: ['make', 'remove'], loadMakerSdk: null });
  assert.deepStrictEqual(trapped, [], 'nothing of a port function is read when it is taken');
  assert.strictEqual(kept.loadMakerSdk('a', 2), 'sdk');
  assert.strictEqual(kept.scratch.make('b'), 'made');
  assert.throws(() => kept.scratch.remove(), /removal failed/);
  assert.strictEqual(seen.length, 2);
  assert.strictEqual(seen[0][0], ports, 'a function port is called on the port set');
  assert.deepStrictEqual(seen[0][1], ['a', 2]);
  assert.strictEqual(seen[1][0], scratch, 'a method is called on its port');
  assert.deepStrictEqual(seen[1][1], ['b']);
  assert.deepStrictEqual(trapped, [], 'a call reads nothing of the port function either');
  const optional = takePorts('factory', { files: { unlink() {} }, hash: { sha256Hex: metadata(function sha256Hex(x) { return `${this.tag}:${x}`; }), tag: 'h' } }, { files: ['unlink'] }, { hash: ['sha256Hex'] });
  assert.strictEqual(optional.hash.sha256Hex('x'), 'h:x', 'an optional port is taken the same way');

  // Each refusal, word for word, and only ever the typed one.
  const refusal = (fn) => { try { fn(); } catch (e) { return [e instanceof TypeError, e.code, e.message, [...e.ports]]; } return null; };
  const { proxy: revoked, revoke } = Proxy.revocable({}, {});
  revoke();
  let flips = 0;
  const cases = [
    [undefined, { scratch: ['make', 'remove'], loadMakerSdk: null }, 'w: the host must supply scratch.make, scratch.remove, loadMakerSdk', ['scratch.make', 'scratch.remove', 'loadMakerSdk']],
    [{ scratch: null, loadMakerSdk: null }, { scratch: ['make'], loadMakerSdk: null }, 'w: the host must supply scratch.make, loadMakerSdk', ['scratch.make', 'loadMakerSdk']],
    [{ get scratch() { throw new Error('getter'); }, loadMakerSdk() {} }, { scratch: ['make'], loadMakerSdk: null }, 'w: the host must supply scratch.make', ['scratch.make']],
    [{ scratch: { get make() { throw new Error('getter'); } } }, { scratch: ['make'] }, 'w: the host must supply scratch.make', ['scratch.make']],
    [{ get loadMakerSdk() { flips += 1; return flips === 1 ? 'not a function' : () => {}; } }, { loadMakerSdk: null }, 'w: the host must supply loadMakerSdk', ['loadMakerSdk']],
    [{ stores: { pageOwnership: {} } }, { 'stores.pageOwnership': ['readPageOwnership'], 'stores.lock': null }, 'w: the host must supply stores.pageOwnership.readPageOwnership, stores.lock', ['stores.pageOwnership.readPageOwnership', 'stores.lock']],
    [{ stores: 'not a group' }, { 'stores.lock': null }, 'w: the host must supply stores.lock', ['stores.lock']],
    [{ env: () => {} }, { env: [] }, 'w: the host must supply env', ['env']],
    [{ env: [] }, { env: [] }, 'w: the host must supply env', ['env']],
    [{ env: revoked }, { env: [] }, 'w: the host must supply env', ['env']],
    [{ env: revoked }, { env: ['get'] }, 'w: the host must supply env.get', ['env.get']],
  ];
  for (const [given, spec, message, missing] of cases) {
    for (const entry of [takePorts, requirePorts]) {
      flips = 0;
      assert.deepStrictEqual(refusal(() => entry('w', given, spec)), [true, PORT_MISSING, message, missing], message);
      if (given === cases[4][0]) assert.strictEqual(flips, 1, 'a member that changes between reads is read once');
    }
  }
  const env = { A: '1' };
  assert.strictEqual(takePorts('w', { env }, { env: [] }).env, env, 'a port with no methods is itself');
  const grouped = takePorts('w', { stores: { lock() { return this; } } }, { 'stores.lock': null });
  assert.ok(Object.isFrozen(grouped.stores) && typeof grouped.stores.lock === 'function');
});
