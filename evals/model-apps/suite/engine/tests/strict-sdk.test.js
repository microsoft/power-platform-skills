'use strict'; // @test area=hosts layer=root kind=behaviour
// Strict check (b): the bundled engine handed the REAL vendored SDK core, with the SDK given nothing but its documented
// minimal host bootstrap (scripts/tests/helpers/sdk-host-bootstrap.js) — no Node adapters file, no Node loader, no `require`
// beyond the bare-context wiring that refuses every request.
//
// Two realms and a bridge:
//   - the ENGINE realm is check (a)'s (helpers/strict-realm.js, mode 'throw'): the allow-listed built-ins only, no bootstrap,
//     no code from text, and every function's `constructor` a trap. The engine and compat bundles are evaluated there.
//   - the SDK realm has the bootstrap installed, keeps `Function` and allows code from text — the core cannot load without
//     them (lodash finds its root with `Function('return this')()`) — keeps `globalThis` (its first XML parse installs the
//     XML library's globals there) and records instead of throwing (mode 'record'), because
//     the core probes host globals it may not have (`define`, `global`, `Buffer`, …) as any library does on a bare host.
//   - everything that reaches the engine — the SDK object, the HTTP client and the workspace storage a host passes in, the
//     host's URL parser — crosses through helpers/realm-bridge.js as engine-realm proxies; no raw object or function whose
//     prototype chain leads to the SDK realm's or Node's `Function` (`readText.constructor('…')()` was such a route), and a
//     `constructor` read through the bridge is refused.
// The steps:
//   1. the core's SHA-256 is checked against scripts/vendor/cds-maker-sdk.provenance.json BEFORE it is evaluated, and exactly the bytes
//      that were checked are evaluated (a tampered copy is refused and never runs);
//   2. the hand-over: the engine's compat layer (engine/transport/sdk-facade.js, today the one engine code that takes the SDK
//      object) is given the SDK and builds the connection, the session, every family and a transport view from it — with no
//      request sent — and its no-network refusals (a cross-origin link, a call after dispose) answer as they should;
//   3. everything check (a) drives runs again in the engine realm, after the hand-over, and answers as the engine under Node.
// Judging: the engine realm's record must be empty once its event loop is drained (whoever the frame); in the SDK realm every
// event must be the core's own frames' — one attributed to anything else (the bridge, a host function, code made from text,
// no frame at all) fails, and what the core's frames touch is pinned.
// What this proves: on the paths driven here — the hand-over and check (a)'s calls, none of which sends — the engine ASKS for
// nothing outside the allow-list, even when the SDK it is handed would give more. What it does not: a real host runs the
// engine and the SDK in ONE realm, where the SDK's needs (pinned below, and the bootstrap's own notes) are the host's to
// supply, and where the bridge's differences from one realm (listed in helpers/realm-bridge.js) do not exist; the run-time
// half sees only the paths driven here; `vm` realms are Node's V8, not a particular embedding engine; nothing about an
// operation that needs a transport — those are added at the marked place below, against helpers/strict-web-api.js; and the
// SDK realm's record is of the bootstrap globals the core READ (an installed getter records when it runs): a frame that only
// DESCRIBES one (`Object.getOwnPropertyDescriptor(globalThis, 'process')`) finds the getter without running it and records
// nothing, so the pinned touches are not every global the core inspected.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
// The planted values that cannot cross are bytes detached in each realm with ArrayBuffer.prototype.transfer, which V8 ships from
// Node 21 on. Node 20's V8 (11.3) has it behind a flag, which a vm context takes up only when it is set before the process makes
// its first one (set later, the planted test still met no transfer), so it is set here, before any realm, and only where missing.
if (typeof ArrayBuffer.prototype.transfer !== 'function') require('node:v8').setFlagsFromString('--harmony-rab-gsab-transfer');

const { bundleEngine } = require('../../../../../plugins/model-apps/scripts/host/bundle-engine.js');
const { compareWithNode } = require('./helpers/strict-driver.js');
const { createStrictWebApi } = require('./helpers/strict-web-api.js');
const { CORE, hostBootstrap, createManualScheduler, readVerifiedCore } = require('../../scripts/tests/helpers/sdk-host-bootstrap.js');
// The two realms, the bridge and the judge (settleThenJudge) are shared with the session proof (strict-sessions.test.js).
const { ORG, memoryStorage, sdkRealm, engineRealm, disposeSdkRealm, notTheCore, coreTouches, settleThenJudge } = require('./helpers/strict-sdk-realms.js');

const plant = require('./helpers/plant-engine.js').planter(test);

let engineSide = null;
const sharedEngine = () => (engineSide ||= engineRealm());

// Teardown: nothing the core scheduled may survive the file (the scheduler made no native timer in the first place).
test.after(disposeSdkRealm);

test('the core is refused before evaluation when its bytes differ from cds-maker-sdk.provenance.json', () => {
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'strict-sdk-'));
  try {
    const tampered = path.join(dir, 'core.cjs');
    fs.writeFileSync(tampered, `${fs.readFileSync(CORE, 'utf8')}\n;`);
    assert.throws(() => readVerifiedCore({ core: tampered }), /does not match cds-maker-sdk\.provenance\.json/);
    // The core is byte-exact (-text): its line endings converted is a different file, not the pinned one.
    fs.writeFileSync(tampered, fs.readFileSync(CORE, 'utf8').replace(/\n/g, '\r\n'));
    assert.throws(() => readVerifiedCore({ core: tampered }), /does not match cds-maker-sdk\.provenance\.json/);
    assert.strictEqual(typeof readVerifiedCore(), 'string');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the real SDK core loads in its realm under the documented bootstrap; what it touches is pinned', () => {
  const { realm, sdk, loadEvents } = sdkRealm();
  assert.strictEqual(typeof sdk.createDataverseConnection, 'function');
  assert.strictEqual(typeof sdk.SdkError, 'function');
  assert.deepStrictEqual(notTheCore(loadEvents), [], 'something other than the core\'s own frames touched the SDK realm');
  assert.deepStrictEqual(realm.newGlobals(), [], 'something created a global');
  // Reads of names the realm does not have are the core probing a bare host (and finding nothing); `installed` reads are of
  // the bootstrap and of `Function`. A change here is a change in what the vendored core needs from a host: look before re-pinning.
  // The core probes `window` and `self` and finds neither (the SDK's hosting steps make those probes optional); nothing reaches
  // `crypto` at load since its UUIDs come from the host's Web Crypto at first use.
  assert.deepStrictEqual(coreTouches(loadEvents), [
    'clock Date.now',
    'installed Function',
    'installed process',
    'read Buffer',
    'read __core-js_shared__',
    'read define',
    'read global',
    'read self',
    'read window',
  ]);
});

test('hand-over: the engine\'s compat layer builds a whole SDK from the core, across the bridge, and sends nothing', async () => {
  const { realm: outer, sdk, scheduler } = sdkRealm();
  const { realm, bridge, compat, parseUrl } = sharedEngine();
  const outerMark = outer.events.length;
  const api = createStrictWebApi({ origin: ORG });
  const createMakerSdk = compat.createMakerSdkFactory(bridge.toInner(sdk), { parseUrl });
  const storageTrail = [];
  const maker = createMakerSdk(bridge.toInner({ instanceUrl: ORG, httpClient: api.httpClient, solutionUniqueName: 'ContosoCore', workspaceStorage: memoryStorage(storageTrail) }));
  // Every retired-SDK member the facade places is there: each family the core made has the member it is mapped to.
  const placed = Object.values(compat.PLACEMENT).flat();
  assert.deepStrictEqual(placed.filter((member) => typeof maker[member] !== 'function'), []);
  assert.ok(placed.length > 100);
  assert.strictEqual(maker.dataverse.apiUrl('WhoAmI'), `${ORG}/api/data/v9.0/WhoAmI`);

  const wrapped = [];
  const view = maker.withTransport(bridge.toInner((transport) => { wrapped.push(1); return transport; }));
  assert.strictEqual(typeof view.getRecord, 'function');
  assert.ok(wrapped.length >= 2, 'the view wraps the session\'s and the families\' transports');

  // No-network refusals, decided by engine code over the SDK: a server link to another origin, then a call after dispose.
  // getAbsolute refuses synchronously, before any send is attempted. What the engine throws is the core's error as it crossed
  // inward; across the bridge back it is the core's own object again.
  let crossOrigin = null;
  try { maker.dataverse.getAbsolute('https://elsewhere.example.com/api/data/v9.0/accounts'); } catch (e) { crossOrigin = bridge.toOuter(e); }
  assert.ok(crossOrigin instanceof sdk.InvalidArgumentError, String(crossOrigin));
  assert.match(crossOrigin.message, /cross-origin link/);
  await maker.dispose();
  const afterDispose = bridge.toOuter(await maker.getRecord('account', '11111111-1111-1111-1111-111111111111', ['name']).then(() => null, (e) => e));
  assert.ok(afterDispose instanceof sdk.SdkError);
  assert.strictEqual(afterDispose.code, 'SESSION_DISPOSED');

  const verdict = await settleThenJudge({ engine: realm, sdk: outer, sdkMark: outerMark, scheduler, api, storageTrail });
  assert.deepStrictEqual(verdict.problems, [], 'the hand-over sent, touched or read something');
  // Building the connection parses the instance URL with the bootstrap's `URL` (the one hosting obligation the load does not
  // show: dropping it fails here, not at load).
  assert.deepStrictEqual(verdict.coreTouches, ['installed URL']);

  // ── TRANSPORT OPERATIONS GO HERE ── (copy this shape; keep its order)
  //   const api = createStrictWebApi({ origin: ORG });          // a fresh fake; its header describes request and outcome shapes
  //   api.expect({ method, path, …, reply });                     // every request the operation may send, in order
  //   const sdkMark = outer.events.length;                        // judge only this operation's SDK-realm events
  //   …build the SDK over bridge.toInner({ …, httpClient: api.httpClient, workspaceStorage }), run the operation…
  //   const verdict = await settleThenJudge({ engine: realm, sdk: outer, sdkMark, scheduler, api, storageTrail, expectedStorage });
  //   assert.deepStrictEqual(verdict.problems, []);              // drained FIRST, then graded: see settleThenJudge
  //   assert.deepStrictEqual(verdict.coreTouches, [ …pinned… ]);
  // Do not grade `api` or the realms before settleThenJudge has drained: a request sent a turn late passes an early grade.
});

test('after the hand-over the bundled engine answers every check (a) call as the engine under Node does', async () => {
  const { realm, engineApi } = sharedEngine();
  const { total, differ, kinds, missingKinds } = await compareWithNode(realm, { engineApi });
  assert.deepStrictEqual(await realm.drain(), []);
  assert.deepStrictEqual(realm.leaks(), [], 'the engine or the driver touched something outside the allow-list');
  assert.deepStrictEqual(differ.slice(0, 3), [], `${differ.length} of ${total} answers differ`);
  assert.deepStrictEqual(missingKinds, [], `answer kinds never reached (saw: ${[...kinds].join(', ')})`);
});

test('bytes cross the bridge as a copy native to the receiving realm', () => {
  const { realm, bridge } = engineRealm({ bundles: false });
  const inner = bridge.toInner(new Uint8Array([1, 2, 3]));
  assert.strictEqual(vm.runInContext('(b) => b instanceof Uint8Array && b.length', realm.context)(inner), 3);
  const outer = bridge.toOuter(vm.runInContext('new Uint8Array([4, 5])', realm.context));
  assert.ok(outer instanceof Uint8Array);
  assert.deepStrictEqual([...outer], [4, 5]);
  assert.deepStrictEqual(realm.leaks(), []);
});

// The bridge's supported surface (see the header of helpers/realm-bridge.js), pinned so that what differs from one realm is
// known before transport operations rely on it: what holds, and what does not.
test('the bridge keeps receivers, re-entry, iteration, callbacks and error identity; Promise, Error, Array and typed-array brands do not cross', async () => {
  const { realm: outer } = sdkRealm();
  const { realm, bridge } = engineRealm({ bundles: false });
  const box = outer.evaluate(`(function () {
    class SdkError extends Error {}
    const box = {
      n: 2, read() { return this.n; }, isSelf() { return this === box; }, twice(cb) { return cb(this); },
      later() { return (x) => x + this.n; }, list() { return ['a', 'b']; }, *gen() { yield 1; yield 2; },
      fail() { throw new SdkError('sync'); }, async reject() { throw new SdkError('async'); },
      promise() { return Promise.resolve(7); }, error() { return new Error('e'); }, arr() { return [1]; },
      u16() { return new Uint16Array([1]); }, u8: new Uint8Array([9]), SdkError,
    };
    return box;
  })()`, { filename: 'sdk-surface.js', owner: 'sdk' });
  const probe = realm.evaluate(`(async function (o) {
    'use strict';
    const out = {};
    let caught = null;
    out.receiver = o.read();
    out.self = o.isSelf();
    out.reentry = o.twice((p) => p.read() + 1);
    out.later = o.later()(1);
    out.iterate = [...o.list()].join();
    out.generator = [...o.gen()].join();
    try { o.fail(); } catch (e) { caught = e; out.throwBrand = e instanceof o.SdkError; out.throwMessage = e.message; }
    try { await o.reject(); } catch (e) { out.rejectBrand = e instanceof o.SdkError; }
    const p = o.promise();
    out.promiseIsPromise = p instanceof Promise;
    out.promiseAwaits = await p;
    out.errorIsError = o.error() instanceof Error;
    const a = o.arr();
    out.arrayIsArray = Array.isArray(a);
    out.arrayInstanceof = a instanceof Array;
    out.u16IsView = ArrayBuffer.isView(o.u16());
    const b = o.u8;
    out.u8Native = b instanceof Uint8Array;
    out.u8Same = b === o.u8;
    b[0] = 1;
    return [JSON.stringify(out), caught];
  })`, { filename: 'bridge-surface-probe.js', owner: 'engine' });
  const [json, caught] = await probe(bridge.toInner(box));
  assert.deepStrictEqual(JSON.parse(json), {
    receiver: 2, self: true, reentry: 3, later: 3, iterate: 'a,b', generator: '1,2',
    throwBrand: true, throwMessage: 'sync', rejectBrand: true,
    promiseIsPromise: false, promiseAwaits: 7, // a thenable, not the engine realm's Promise: `await` works, `instanceof` does not
    errorIsError: false, // an SDK Error is not the engine realm's Error
    arrayIsArray: true, arrayInstanceof: true, // the brand Array.isArray reads crosses, and a plain array's prototype maps to the engine's
    u16IsView: false, // only a Uint8Array is copied; any other typed array crosses as a plain proxy
    u8Native: true, u8Same: false, // a Uint8Array crosses as a fresh copy native to the engine realm, each time it is read
  });
  assert.strictEqual(box.u8[0], 9, 'a write to the copy reached the SDK\'s bytes');
  assert.strictEqual(bridge.toOuter(caught) instanceof box.SdkError, true);
  assert.deepStrictEqual(realm.leaks(), []);
});

// ── Planted failures: each must make the check fail ──

test('planted: what the SDK throws or returns reaches the engine through the bridge, even when converting it would run SDK code or fail', () => {
  const { realm: outer } = sdkRealm();
  const { realm, bridge } = engineRealm({ bundles: false });
  const sdk = outer.evaluate(`(function () {
    const inner = new Error('from a getter');
    const tagged = { get [Symbol.toStringTag]() { throw inner; } };
    const { proxy: revoked, revoke } = Proxy.revocable({}, {});
    revoke();
    return { inner, tagged, tagThrows() { throw tagged; }, revokedThrows() { throw revoked; }, revokedReturns() { return revoked; } };
  })()`, { filename: 'sdk-throws.js', owner: 'sdk' });
  const probe = realm.evaluate(`(function (o) {
    'use strict';
    const caught = (f) => { try { f(); return 'no throw'; } catch (e) { return e; } };
    return [caught(() => o.tagThrows()), caught(() => o.revokedThrows()), caught(() => o.revokedReturns())];
  })`, { filename: 'bridge-throw-probe.js', owner: 'engine' });
  const [tagged, revokedThrown, revokedReturned] = probe(bridge.toInner(sdk));
  assert.notStrictEqual(tagged, sdk.inner, 'the engine caught a raw SDK-realm Error');
  assert.strictEqual(bridge.toOuter(tagged), sdk.tagged);
  const engineTypeError = vm.runInContext('TypeError.prototype', realm.context);
  for (const [label, e] of [['thrown', revokedThrown], ['returned', revokedReturned]]) {
    assert.strictEqual(Object.getPrototypeOf(e), engineTypeError, `a revoked proxy ${label}: not an engine-realm TypeError`);
    assert.match(e.message, /^realm bridge: .* could not cross/);
  }
  assert.deepStrictEqual(realm.leaks(), []);
});

// Every trap converts what it hands on — a descriptor's value, getter and setter (the fixed-target branch included), an
// argument, a receiver, a new prototype — through the bridge's guarded conversion, so a value that cannot cross is answered
// with an error of the realm that asked, whichever trap carried it.
test('planted: a value that cannot cross gives an engine-realm TypeError on every trap, descriptors included', () => {
  const { realm: outer } = sdkRealm();
  const { realm, bridge } = engineRealm({ bundles: false });
  const sdk = outer.evaluate(`(function () {
    const detached = new Uint8Array(4);
    detached.buffer.transfer();
    const { proxy: revoked, revoke } = Proxy.revocable({}, {});
    revoke();
    const o = { detached, revoked, take() { return 'took'; } };
    const fd = function () {}; fd.prototype = detached;
    const fr = function () {}; fr.prototype = revoked;
    return { o, fd, fr };
  })()`, { filename: 'sdk-cannot-cross.js', owner: 'sdk' });
  const probe = realm.evaluate(`(function (bridged) {
    'use strict';
    const { o, fd, fr } = bridged;
    const caught = (f) => { try { f(); return 'no throw'; } catch (e) { return e; } };
    const detached = new Uint8Array(4);
    detached.buffer.transfer();
    const { proxy: revoked, revoke } = Proxy.revocable({}, {});
    revoke();
    return {
      'read detached': caught(() => o.detached),
      'describe detached': caught(() => Object.getOwnPropertyDescriptor(o, 'detached')),
      'describe revoked': caught(() => Object.getOwnPropertyDescriptor(o, 'revoked')),
      'describe fixed prototype, detached': caught(() => Object.getOwnPropertyDescriptor(fd, 'prototype')),
      'describe fixed prototype, revoked': caught(() => Object.getOwnPropertyDescriptor(fr, 'prototype')),
      'pass detached bytes': caught(() => o.take(detached)),
      'pass a revoked proxy': caught(() => o.take(revoked)),
      'call with a revoked receiver': caught(() => Reflect.apply(o.take, revoked, [])),
      'read with a revoked receiver': caught(() => Reflect.get(o, 'take', revoked)),
      'write detached bytes': caught(() => { o.later = detached; }),
      'define detached bytes': caught(() => Object.defineProperty(o, 'later', { value: detached, configurable: true })),
      'set a revoked prototype': caught(() => Object.setPrototypeOf(o, revoked)),
      'construct with detached bytes': caught(() => new fd(detached)),
    };
  })`, { filename: 'bridge-cannot-cross-probe.js', owner: 'engine' });
  const engineTypeError = vm.runInContext('TypeError.prototype', realm.context);
  const outcomes = Object.entries(probe(bridge.toInner(sdk))).map(([label, e]) =>
    [label, e === 'no throw' ? e : Object.getPrototypeOf(e) === engineTypeError && /^realm bridge: .* could not cross/.test(e.message) ? 'engine TypeError' : 'not the engine realm\'s TypeError']);
  assert.deepStrictEqual(outcomes.filter(([, what]) => what !== 'engine TypeError'), []);
  assert.deepStrictEqual(realm.leaks(), []);
});

// A value that crossed and was revoked afterwards: the array-species test the bridge makes for `constructor` cannot tell,
// so the read is refused like any other `constructor`, as the engine realm's own error.
test('planted: `constructor` of a value revoked after it crossed is refused as the engine realm\'s error', () => {
  const { realm: outer } = sdkRealm();
  const { realm, bridge } = engineRealm({ bundles: false });
  const sdk = outer.evaluate(`(function () {
    const later = Proxy.revocable([], {});
    return { later: later.proxy, revoke: later.revoke };
  })()`, { filename: 'sdk-revoked-later.js', owner: 'sdk' });
  const probe = realm.evaluate(`(function (o) {
    'use strict';
    const p = o.later;
    o.revoke();
    const caught = (f) => { try { f(); return 'no throw'; } catch (e) { return e; } };
    return [caught(() => p.constructor), caught(() => Object.getOwnPropertyDescriptor(p, 'constructor'))];
  })`, { filename: 'bridge-revoked-later-probe.js', owner: 'engine' });
  const engineTypeError = vm.runInContext('TypeError.prototype', realm.context);
  for (const e of probe(bridge.toInner(sdk))) assert.strictEqual(e !== 'no throw' && Object.getPrototypeOf(e), engineTypeError);
  const leaks = realm.leaks();
  assert.ok(leaks.length > 0 && leaks.every((l) => /^codegen \.constructor of a value from outside the realm at bridge-revoked-later-probe\.js:\d+ \(engine\)$/.test(l)), leaks.join('\n'));
});

test('planted: an array from the SDK realm has no own constructor in the engine realm unless it really has one', () => {
  const { realm: outer } = sdkRealm();
  const { realm, bridge } = engineRealm({ bundles: false });
  const probe = realm.evaluate(`(function (a) {
    'use strict';
    // The engine realm's own map reads the species (its constructor) and builds an engine array; the array's own map is the
    // SDK realm's, which builds an SDK array that crosses back as a proxy.
    const mine = Array.prototype.map.call(a, (x) => x * 2);
    const theirs = a.map((x) => x * 3);
    return JSON.stringify([Object.getOwnPropertyDescriptor(a, 'constructor') === undefined, Object.hasOwn(a, 'constructor'), a.constructor === Array, mine instanceof Array, mine.join(), theirs instanceof Array, theirs.join()]);
  })`, { filename: 'bridge-array-probe.js', owner: 'engine' });
  // `theirs` is still the SDK realm's array (a proxy); `instanceof Array` holds because a plain array's prototype is answered
  // as the engine realm's Array.prototype (realm-bridge.js SUPPORTED SURFACE).
  assert.deepStrictEqual(JSON.parse(probe(bridge.toInner(outer.evaluate('[1, 2]', { filename: 'sdk-array.js', owner: 'sdk' })))), [true, false, true, true, '2,4', true, '3,6']);
  assert.deepStrictEqual(realm.leaks(), []);
});

test('planted: an engine read of Function or process fails — the engine realm has neither, whatever the SDK realm keeps', () => {
  const { realm } = engineRealm({ bundles: false });
  const bundle = bundleEngine({ root: plant({
    'index.js': "'use strict';\nexports.make = () => Function;\nexports.home = () => typeof process === 'object' && process.env;\n",
  }) });
  const engine = realm.evaluate(bundle.code, { filename: 'planted.bundle.js', owner: 'engine', modules: bundle.modules });
  assert.throws(() => engine.make(), /strict realm: a read of the global 'Function' at engine\/index\.js:2/);
  assert.throws(() => engine.home(), /strict realm: a read of the global 'process' at engine\/index\.js:3/);
  assert.deepStrictEqual(realm.leaks(), ['read Function at engine/index.js:2 (engine)', 'read process at engine/index.js:3 (engine)']);
});

test('planted: code from text via [].constructor.constructor, in an engine callback the SDK awaits, fails and is the engine\'s', async () => {
  const { realm: outer } = sdkRealm();
  const { realm, bridge } = engineRealm({ bundles: false });
  const bundle = bundleEngine({ root: plant({ 'index.js': "'use strict';\nexports.cb = () => [].constructor.constructor('return process.env.flag')();\n" }) });
  const engine = realm.evaluate(bundle.code, { filename: 'planted-cb.bundle.js', owner: 'engine', modules: bundle.modules });
  // An SDK-realm script (labelled as the core's) that calls the engine's callback after an `await`, as the core calls a
  // host-supplied function: the callback crosses outward through the bridge, and runs in the engine realm.
  const later = outer.evaluate('(function (cb) { return (async () => { await 0; return cb(); })(); })', { filename: 'sdk-caller.js', owner: 'sdk' });
  const outcome = await later(bridge.toOuter(engine.cb)).then(() => 'ran', (e) => `refused: ${e.message}`);
  assert.match(outcome, /^refused: strict realm: a reach for code from text through 'Function' at engine\/index\.js:2/);
  assert.deepStrictEqual(realm.leaks(), ['codegen Function at engine/index.js:2 (engine)']);
});

test('planted: a host function handed over gives no route to Node through .constructor, by name or computed', () => {
  const { realm, bridge } = engineRealm({ bundles: false });
  const bundle = bundleEngine({ root: plant({
    'index.js': "'use strict';\n"
      + "exports.a = (o) => o.workspaceStorage.readText.constructor('return typeof Buffer')();\n"
      + "exports.b = (o) => o.workspaceStorage.readText[['constr', 'uctor'].join('')]('return typeof Buffer')();\n"
      + "exports.c = (o) => Object.getOwnPropertyDescriptor(Object.getPrototypeOf(o.workspaceStorage.readText), ['constr', 'uctor'].join(''));\n",
  }) });
  const engine = realm.evaluate(bundle.code, { filename: 'planted-ws.bundle.js', owner: 'engine', modules: bundle.modules });
  const options = bridge.toInner({ workspaceStorage: memoryStorage([]) });
  const answers = [engine.a, engine.b, engine.c].map((f) => { try { return f(options); } catch (e) { return `refused: ${e.message}`; } });
  assert.deepStrictEqual(answers.map((a) => String(a).replace(/ at .*/, '')), Array(3).fill('refused: strict realm: a reach for code from text through \'.constructor of a value from outside the realm\''));
  assert.deepStrictEqual(realm.leaks(), [2, 3, 4].map((n) => `codegen .constructor of a value from outside the realm at engine/index.js:${n} (engine)`));
  // And the static half: the scan flags the plain `.constructor` member whether or not a driver runs it.
  const { scanBundle } = require('./helpers/strict-realm.js');
  assert.ok(scanBundle(bundle).some((f) => f.kind === 'codegen' && f.line === 2), JSON.stringify(scanBundle(bundle)));
});

test('planted: code an SDK-realm script makes from text is not passed as the core\'s own', () => {
  const { realm: outer } = sdkRealm();
  const mark = outer.events.length;
  outer.evaluate("Function('return process')()", { filename: 'sdk-maker.js', owner: 'sdk' });
  assert.deepStrictEqual(notTheCore(outer.events.slice(mark)), ['installed process at (code made from text):0 (generated)']);
});

test('planted: a request an SDK-side chain sends 32 turns after the call returned is graded, because the judge drains first', async () => {
  const { realm: outer, scheduler } = sdkRealm();
  const { realm } = engineRealm({ bundles: false });
  const sdkMark = outer.events.length;
  const api = createStrictWebApi({ origin: ORG });
  const detach = outer.evaluate(`(function (http) {
    (async () => { for (let i = 0; i < 32; i += 1) await 0; try { await http.get('${ORG}/api/data/v9.2/accounts'); } catch (e) { /* swallowed */ } })();
  })`, { filename: 'sdk-detached.js', owner: 'sdk' });
  detach(api.httpClient);
  assert.deepStrictEqual([api.sent.length, api.problems()], [0, []], 'when the call returns nothing has been sent: a grade taken now passes');
  const verdict = await settleThenJudge({ engine: realm, sdk: outer, sdkMark, scheduler, api, storageTrail: [] });
  assert.deepStrictEqual(verdict.problems, [`unexpected I/O: GET ${ORG}/api/data/v9.2/accounts: nothing (more) expected for this resource`]);
});

test('planted: the judge refuses to grade while a timer the test owns is pending', async () => {
  const { realm: outer } = sdkRealm();
  const { realm } = engineRealm({ bundles: false });
  const scheduler = createManualScheduler();
  hostBootstrap({ scheduler }).setTimeout(() => {}, 25);
  const verdict = await settleThenJudge({ engine: realm, sdk: outer, sdkMark: outer.events.length, scheduler, api: createStrictWebApi({ origin: ORG }), storageTrail: [] });
  assert.deepStrictEqual(verdict.problems, ['a timer still pending (due at 25 ms on the test\'s clock)']);
  scheduler.dispose();
});

test('planted: the bootstrap\'s timers are the test\'s own: no native timer, fired and cleared handles forgotten', () => {
  const scheduler = createManualScheduler();
  const host = hostBootstrap({ scheduler });
  const before = process.getActiveResourcesInfo().filter((r) => r === 'Timeout').length;
  const fired = [];
  const a = host.setTimeout((x) => fired.push(x), 10, 'a');
  const b = host.setTimeout((x) => fired.push(x), 5, 'b');
  host.setTimeout((x) => fired.push(x), 50, 'c');
  host.clearTimeout(a);
  assert.strictEqual(process.getActiveResourcesInfo().filter((r) => r === 'Timeout').length, before, 'a native timer was made');
  scheduler.advance(20);
  assert.deepStrictEqual(fired, ['b']);
  assert.deepStrictEqual(scheduler.pending().map((p) => p.at), [50], 'a fired or cleared handle is still held');
  assert.ok(Number.isInteger(b));
  assert.strictEqual(scheduler.dispose(), 1);
  assert.deepStrictEqual(scheduler.pending(), []);
});
