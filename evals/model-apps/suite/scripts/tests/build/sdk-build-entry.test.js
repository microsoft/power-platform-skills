'use strict'; // @test area=build layer=unit kind=behaviour
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start

// The build's two entries (engine/build/entry-pair.js): the ambient prologue every caller uses today, and the engine pair whose
// `run` takes only operations its own `seal` saw for a lease that is still ready. Each refusal is decided before anything of the
// caller's is read, so the traps below count every read of a refused call's arguments: they must stay at zero.

require('../helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const { entriesOver, BUILD_ENTRY_CODES, ROOT_OWNED_OPTS } = require('../../../../../../plugins/model-apps/engine/build/entry-pair.js');
const sdkBuild = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');

const REFUSED = (e) => e && e.code === BUILD_ENTRY_CODES.REFUSED;

// An object every read of which is counted: get, has, own keys, descriptors, prototype. `hasOwnProperty` reads a descriptor, so
// `reads.descriptors` is NOT a read of a value; `reads.values` is.
function trapped(target = {}) {
  const reads = { values: 0, other: 0 };
  const proxy = new Proxy(target, {
    get(t, k, r) { reads.values += 1; return Reflect.get(t, k, r); },
    has(t, k) { reads.other += 1; return Reflect.has(t, k); },
    ownKeys(t) { reads.other += 1; return Reflect.ownKeys(t); },
    getOwnPropertyDescriptor(t, k) { reads.other += 1; return Reflect.getOwnPropertyDescriptor(t, k); },
    getPrototypeOf(t) { reads.other += 1; return Reflect.getPrototypeOf(t); },
  });
  return { proxy, reads };
}

function harness() {
  const calls = [];
  const body = async (spec, opts, ops) => { calls.push({ spec, opts, ops }); return { ok: true }; };
  return { calls, ...entriesOver(body) };
}

// Every lease the root seals carries its record for the body (build-root-leases.js); one that carries nothing is refused at `run`.
// It carries its own create port too, beside its SDKs.
const CREATES = Object.freeze({ run: async () => ({ outcome: 'created' }) });
function lease(state = 'ready') {
  const box = { state };
  return { box, ref: { state: () => box.state, sdk: { name: 'lease-sdk' }, provisionSdk: { name: 'lease-provision-sdk' }, creates: CREATES, bound: {} } };
}

test('ambient prologue: two arguments reach the body unchanged, as today', async () => {
  const h = harness();
  const spec = {};
  const opts = { apply: false, sdk: { name: 'caller-sdk' } };
  assert.deepEqual(await h.runSdkBuild(spec, opts), { ok: true });
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].spec, spec);
  assert.equal(h.calls[0].opts, opts, 'the same options object: the ambient route reads its SDK fields from it as before');
  assert.equal(h.calls[0].ops, undefined);
  await h.runSdkBuild(spec);
  assert.deepEqual(h.calls[1].opts, {}, 'opts defaults to {}');
});

test('ambient prologue: the body is handed exactly two arguments, never a third the engine route carries', async () => {
  const seen = [];
  const { runSdkBuild } = entriesOver(async (...args) => { seen.push(args.length); return { ok: true }; });
  await runSdkBuild({}, { apply: false });
  await runSdkBuild({});
  assert.deepEqual(seen, [2, 2]);
});

test('ambient prologue: a third argument is refused before any argument is read', async () => {
  const h = harness();
  const spec = trapped();
  const opts = trapped({ apply: true });
  const ops = trapped();
  await assert.rejects(h.runSdkBuild(spec.proxy, opts.proxy, ops.proxy), REFUSED);
  await assert.rejects(h.runSdkBuild(spec.proxy, opts.proxy, undefined), REFUSED, 'an explicit undefined third argument too');
  assert.deepEqual([spec.reads, opts.reads, ops.reads], [{ values: 0, other: 0 }, { values: 0, other: 0 }, { values: 0, other: 0 }]);
  assert.equal(h.calls.length, 0);
});

test('ambient prologue: an own `operations` is refused without running its getter; an inherited one is not the caller\'s option', async () => {
  const h = harness();
  let ran = 0;
  const opts = Object.defineProperty({ apply: true }, 'operations', { enumerable: true, get() { ran += 1; return {}; } });
  await assert.rejects(h.runSdkBuild({}, opts), REFUSED);
  await assert.rejects(h.runSdkBuild({}, { operations: undefined }), REFUSED, 'an own key, whatever its value');
  assert.equal(ran, 0);
  assert.equal(h.calls.length, 0);
  await h.runSdkBuild({}, Object.create({ operations: {} }));
  assert.equal(h.calls.length, 1);
});

test('the module\'s exported runSdkBuild is the ambient prologue, and createEngineEntry is exported beside it', async () => {
  await assert.rejects(sdkBuild.runSdkBuild({}, {}, {}), REFUSED);
  await assert.rejects(sdkBuild.runSdkBuild({}, { operations: {} }), REFUSED);
  const pair = sdkBuild.createEngineEntry();
  assert.ok(Object.isFrozen(pair));
  // `check` refuses, at the start of an invocation, the writer ports and members that invocation will use (engine/build/entry-pair.js);
  // `admit` runs an apply's read-only grant admission and answers a handle that only this pair's `run` turns back into the decision.
  // The pair has no other route to its body: the replay harness's route is the harness's own (helpers/grant-admission-for-test.js).
  assert.deepEqual(Object.keys(pair).sort(), ['admit', 'check', 'run', 'seal']);
});

test('engine run: a genuine token of this pair, for a ready lease, runs the body over frozen opts carrying the lease\'s SDKs', async () => {
  const h = harness();
  const { seal, run } = h.createEngineEntry();
  const ops = Object.freeze({ configuration: {} });
  const { ref } = lease();
  const sealed = seal(ops, ref);
  const opts = { apply: true, env: 'https://contoso.crm.dynamics.com' };
  await run({ s: 1 }, opts, sealed);
  const [{ opts: got, ops: gotOps }] = h.calls;
  assert.ok(Object.isFrozen(got));
  assert.notEqual(got, opts, 'the caller\'s object is not handed on');
  assert.equal(got.env, opts.env);
  assert.equal(got.sdk, ref.sdk);
  assert.equal(got.provisionSdk, ref.provisionSdk);
  assert.equal(gotOps, ops);
  assert.deepEqual(Object.keys(opts).sort(), ['apply', 'env'], 'the caller\'s options are not changed');
});

test('engine run: fake, copied, foreign and retired tokens are refused before any read of the token, the options or the spec', async () => {
  const h = harness();
  const mine = h.createEngineEntry();
  const theirs = h.createEngineEntry();
  const ops = Object.freeze({});
  const live = lease();
  const genuine = mine.seal(ops, live.ref);
  const foreign = theirs.seal(ops, lease().ref);
  const retiredLease = lease();
  const retired = mine.seal(ops, retiredLease.ref);
  retiredLease.box.state = 'finished-ok';
  const fake = trapped(Object.create(null));
  const copy = trapped({ ...genuine });
  const wrapped = trapped(genuine);
  const cases = [['fake', fake.proxy], ['copied', copy.proxy], ['proxied genuine', wrapped.proxy], ['foreign', foreign], ['retired', retired], ['missing', undefined], ['primitive', 'sealed']];
  for (const [name, token] of cases) {
    const spec = trapped();
    const opts = trapped({ apply: true });
    await assert.rejects(mine.run(spec.proxy, opts.proxy, token), REFUSED, name);
    assert.deepEqual([spec.reads, opts.reads], [{ values: 0, other: 0 }, { values: 0, other: 0 }], `${name}: nothing of the caller's was read`);
  }
  assert.deepEqual([fake.reads, copy.reads, wrapped.reads], [{ values: 0, other: 0 }, { values: 0, other: 0 }, { values: 0, other: 0 }], 'and no trap of a token ran');
  assert.equal(h.calls.length, 0);
  await mine.run({}, {}, genuine);
  assert.equal(h.calls.length, 1, 'the genuine token of the same pair still runs');
});

test('engine run: a lease that stops being ready, or whose state cannot be read, retires its token', async () => {
  const h = harness();
  const { seal, run } = h.createEngineEntry();
  const l = lease();
  const sealed = seal(Object.freeze({}), l.ref);
  await run({}, {}, sealed);
  for (const state of ['finishing', 'finished-ok', 'ended']) {
    l.box.state = state;
    await assert.rejects(run({}, {}, sealed), REFUSED, state);
  }
  const throwing = seal(Object.freeze({}), { state: () => { throw new Error('unreadable'); } });
  await assert.rejects(run({}, {}, throwing), REFUSED);
  assert.equal(h.calls.length, 1);
});

test('engine run: every root-owned option is refused by its own key, its getter never run', async () => {
  const h = harness();
  const { seal, run } = h.createEngineEntry();
  const sealed = seal(Object.freeze({}), lease().ref);
  for (const key of ROOT_OWNED_OPTS) {
    let ran = 0;
    const opts = Object.defineProperty({ apply: true }, key, { enumerable: true, get() { ran += 1; return {}; } });
    await assert.rejects(run({}, opts, sealed), (e) => REFUSED(e) && e.message.includes(key), key);
    assert.equal(ran, 0, key);
  }
  await assert.rejects(run({}, null, sealed), REFUSED, 'options that are not an object');
  assert.equal(h.calls.length, 0);
});

// The body publishes, settles and reports through the run's publication barrier, the one the root's write parts screen the transport
// with and the root reports from as it ends (build-root-leases.js): sealed beside the SDKs, never a caller's.
test('engine run: the lease\'s publication barrier reaches the body from the seal\'s record and a caller\'s is refused unread; a lease that names none leaves the body its own', async () => {
  const h = harness();
  const { seal, run } = h.createEngineEntry();
  const barrier = Object.freeze({ name: 'run-barrier' });
  const sealed = seal(Object.freeze({}), { ...lease().ref, publicationBarrier: barrier });
  assert.ok(ROOT_OWNED_OPTS.includes('publicationBarrier'));
  let ran = 0;
  const own = Object.defineProperty({ apply: true }, 'publicationBarrier', { enumerable: true, get() { ran += 1; return {}; } });
  await assert.rejects(run({}, own, sealed), (e) => REFUSED(e) && /publicationBarrier is the root's/.test(e.message));
  assert.deepEqual([ran, h.calls.length], [0, 0]);
  await run({}, Object.create({ publicationBarrier: {} }), sealed);
  assert.equal(h.calls[0].opts.publicationBarrier, barrier, 'the sealed barrier, never an inherited one');
  for (const ref of [lease().ref, { ...lease().ref, publicationBarrier: null }]) await run({}, {}, seal(Object.freeze({}), ref));
  assert.deepEqual(h.calls.slice(1).map((c) => Object.hasOwn(c.opts, 'publicationBarrier')), [false, false]);
  for (const given of [{ ...lease().ref, publicationBarrier: 'barrier' }, Object.defineProperty({ ...lease().ref }, 'publicationBarrier', { enumerable: true, get() { ran += 1; return barrier; } })]) {
    assert.throws(() => seal(Object.freeze({}), given), (e) => REFUSED(e) && /publication barrier/.test(e.message));
  }
  assert.equal(ran, 0, 'no getter of the lease is run');
});

// The theme set, field security profiles and form page embeds create through `opts.creates`: on the engine route that is the lease's
// own port, sealed by the root, and a caller's (the command's plain pass-through among them) never stands in for it.
test('engine run: the lease\'s create port reaches the body from the seal\'s own record; an own `creates` is refused unread in every form, an inherited one never copied', async () => {
  const h = harness();
  const { seal, run } = h.createEngineEntry();
  const sealed = seal(Object.freeze({}), lease().ref);
  let ran = 0;
  const port = Object.freeze({ run() { ran += 1; } });
  const forms = [
    { creates: port },
    { creates: undefined },
    Object.defineProperty({}, 'creates', { value: port, enumerable: false }),
    Object.defineProperty({}, 'creates', { enumerable: true, get() { ran += 1; return port; } }),
  ];
  for (const opts of forms) await assert.rejects(run({}, opts, sealed), (e) => REFUSED(e) && /creates is the root's/.test(e.message));
  assert.deepEqual([ran, h.calls.length], [0, 0]);
  await run({}, Object.create({ creates: port }), sealed);
  assert.equal(h.calls[0].opts.creates, CREATES, 'the sealed port, never the inherited one');
  // The ambient entry does not read the list: today's callers hand their port as they always did.
  await h.runSdkBuild({}, { creates: port });
  assert.equal(h.calls[1].opts.creates, port);
  assert.equal(ran, 0);
});

test('engine seal: the lease\'s create port is kept as sealed, a frozen object with its own `run` function given as values; without one the run is refused before the body', async () => {
  const h = harness();
  const { seal, run } = h.createEngineEntry();
  const { creates, ...bare } = lease().ref;
  assert.equal(creates, CREATES);
  const opts = trapped({ apply: true });
  await assert.rejects(run({}, opts.proxy, seal(Object.freeze({}), bare)), (e) => REFUSED(e) && /no create port/.test(e.message));
  assert.deepEqual(opts.reads, { values: 0, other: 0 }, 'refused from the record alone');
  let ran = 0;
  const fn = () => {};
  const malformed = [
    Object.defineProperty({ ...bare }, 'creates', { enumerable: true, get() { ran += 1; return CREATES; } }),
    { ...bare, creates: undefined },
    { ...bare, creates: null },
    { ...bare, creates: { run: fn } },
    { ...bare, creates: Object.freeze(Object.create({ run: fn })) },
    { ...bare, creates: Object.freeze(Object.defineProperty({}, 'run', { enumerable: true, get() { ran += 1; return fn; } })) },
    { ...bare, creates: Object.freeze({ run: 'run' }) },
  ];
  for (const given of malformed) assert.throws(() => seal(Object.freeze({}), given), (e) => REFUSED(e) && /create port/.test(e.message));
  assert.equal(ran, 0, 'no getter of the lease or its port is run');
  const later = { ...lease().ref };
  const sealed = seal(Object.freeze({}), later);
  later.creates = Object.freeze({ run: fn });
  await run({}, {}, sealed);
  assert.deepEqual([h.calls.length, h.calls[0].opts.creates], [1, CREATES], 'a port swapped on the lease after its seal is not the one handed');
});

test('engine seal: only frozen operations, only for a lease that can say whether it is ready', () => {
  const { seal } = harness().createEngineEntry();
  assert.throws(() => seal({}, lease().ref), REFUSED, 'unfrozen operations');
  assert.throws(() => seal(null, lease().ref), REFUSED);
  assert.throws(() => seal(Object.freeze({}), {}), REFUSED, 'a lease with no state reader');
  const a = seal(Object.freeze({}), lease().ref);
  const b = seal(Object.freeze({}), lease().ref);
  assert.notEqual(a, b, 'one token per seal');
  assert.ok(Object.isFrozen(a));
  assert.equal(Object.getPrototypeOf(a), null);
  assert.deepEqual(Reflect.ownKeys(a), [], 'the token carries nothing a caller can read');
});

// What the root carries to the build body beside the operations (today the opener of the lease's workspace coordinators) travels
// only in the sealer's private record: the body is handed it as its own argument, never inside the operations, the options or
// anything the caller names, and each seal keeps its own copy, so another pair's or another seal's never answers for it.
function carrierHarness() {
  const calls = [];
  return { calls, ...entriesOver(async (...args) => { calls.push(args); return { ok: true }; }) };
}

test('engine run: what the root carries reaches the body from the seal\'s own record, never through the operations or the options', async () => {
  const h = carrierHarness();
  const { seal, run } = h.createEngineEntry();
  const ops = Object.freeze({ publication: Object.freeze(() => undefined) });
  const workspaces = () => 'coordinator';
  const given = { workspaces };
  const sealed = seal(ops, { ...lease().ref, bound: given });
  given.workspaces = () => 'swapped';
  await run({}, { apply: true }, sealed);
  const [[, opts, gotOps, bound]] = h.calls;
  assert.equal(gotOps, ops, 'the operations are handed as sealed');
  assert.ok(Object.isFrozen(bound) && bound !== given, 'the body is handed the seal\'s own frozen copy');
  assert.deepEqual(Reflect.ownKeys(bound), ['workspaces']);
  assert.equal(bound.workspaces, workspaces, 'as it was at the seal');
  for (const key of ['bound', 'workspaces']) {
    assert.equal(Object.hasOwn(gotOps, key) || Object.hasOwn(opts, key), false, `${key} is in neither the operations nor the options`);
  }
  await run({}, {}, seal(ops, lease().ref));
  // The body is handed the invocation it runs in (a decision binds only to the invocation that minted it), with no ports.
  assert.deepEqual(h.calls[1].length, 6);
  assert.equal(h.calls[1][4], undefined);
  assert.deepEqual(Reflect.ownKeys(h.calls[1][3]), [], 'an empty carrier hands an empty frozen copy');
  assert.ok(Object.isFrozen(h.calls[1][3]));
});

// The body's engine-only work reads the carrier (sdk-build.js createCallInputs keeps `bound` only when one is handed): without one,
// its stable creates are made with no lease runner or creation port, as today's route makes them, outside the lease.
test('engine run: operations sealed for a lease that carries nothing for the body are refused before anything of the caller\'s is read', async () => {
  const h = carrierHarness();
  const { seal, run } = h.createEngineEntry();
  const { bound, ...bare } = lease().ref;
  const sealed = seal(Object.freeze({}), bare);
  const spec = trapped();
  const opts = trapped({ apply: true });
  await assert.rejects(run(spec.proxy, opts.proxy, sealed), (e) => REFUSED(e) && /carries nothing/.test(e.message));
  assert.deepEqual([spec.reads, opts.reads], [{ values: 0, other: 0 }, { values: 0, other: 0 }]);
  assert.equal(h.calls.length, 0);
});

test('engine run: two seals of one set of operations, in this pair or another, each hand the body their own carrier', async () => {
  const h = carrierHarness();
  const mine = h.createEngineEntry();
  const theirs = h.createEngineEntry();
  const ops = Object.freeze({});
  const [first, second, other] = [() => 1, () => 2, () => 3];
  const a = mine.seal(ops, { ...lease().ref, bound: { workspaces: first } });
  const b = mine.seal(ops, { ...lease().ref, bound: { workspaces: second } });
  const c = theirs.seal(ops, { ...lease().ref, bound: { workspaces: other } });
  await mine.run({}, {}, a);
  await mine.run({}, {}, b);
  await assert.rejects(mine.run({}, {}, c), REFUSED, 'another pair\'s record is foreign');
  await theirs.run({}, {}, c);
  assert.deepEqual(h.calls.map((args) => args[3].workspaces), [first, second, other]);
});

test('engine run: a caller that names a carried key is refused before its getter runs; a carrier the seal cannot own is refused', async () => {
  const h = carrierHarness();
  const { seal, run } = h.createEngineEntry();
  const sealed = seal(Object.freeze({}), { ...lease().ref, bound: { workspaces: () => undefined } });
  for (const key of ['bound', 'workspaces']) {
    assert.ok(ROOT_OWNED_OPTS.includes(key), `${key} is the root's`);
    let ran = 0;
    const opts = Object.defineProperty({ apply: true }, key, { enumerable: true, get() { ran += 1; return {}; } });
    await assert.rejects(run({}, opts, sealed), (e) => REFUSED(e) && e.message.includes(key), key);
    assert.equal(ran, 0, key);
  }
  let ran = 0;
  const getter = Object.defineProperty({}, 'workspaces', { enumerable: true, get() { ran += 1; return () => undefined; } });
  for (const [what, bound] of [['not an object', 'workspaces'], ['an unknown member', { workspaces: () => undefined, owner: () => undefined }], ['a member that is not a function', { workspaces: {} }], ['a member given by a getter', getter]]) {
    assert.throws(() => seal(Object.freeze({}), { ...lease().ref, bound }), REFUSED, what);
  }
  assert.equal(ran, 0, 'a carried member is never read through a getter');
  assert.equal(h.calls.length, 0);
});

test('the build body keeps what the root carries in its call inputs only when it is carried: today\'s route has no such member', () => {
  const bound = Object.freeze({ workspaces: () => undefined });
  const opts = { sdk: {} };
  assert.equal(sdkBuild.createCallInputs({}, opts, bound).bound, bound);
  assert.equal(Object.hasOwn(sdkBuild.createCallInputs({}, opts), 'bound'), false);
  assert.equal(Object.hasOwn(sdkBuild.createCallInputs({}, opts, undefined), 'bound'), false);
});
// The entry pair is engine code (engine/build/entry-pair.js): it loads in a V8 context with no Node built-in, and there it hands the
// body its ports taken once, the invocation's latches and the composition's default makers (taken once for each entry, like the ports),
// on both entries.
test('in a bare V8 context too, both entries hand the body the ports taken once, one invocation\'s latches and the default makers', async () => {
  const { loadBare } = require('../../../engine/tests/helpers/bare-vm.js');
  const { createMemoryWriterPorts } = require('../helpers/memory-writer-ports.js');
  const { exports } = loadBare({ pair: 'build/entry-pair.js', writer: 'ports/writer.js' });
  // One maker per member of the contract, in its shape (a function, or a group of functions): helpers/writer-defaults-of.js.
  const { WRITER_DEFAULTS } = require('../../../../../../plugins/model-apps/engine/ports/writer.js');
  const { madeFor, defaultsFor, assertMakes } = require('../helpers/writer-defaults-of.js');
  const made = madeFor(WRITER_DEFAULTS);
  const defaults = defaultsFor(WRITER_DEFAULTS, made);
  const seen = [];
  const body = async (spec, opts, ops, bound, ports, invocation, given) => {
    seen.push([ports, invocation, given]);
    exports.writer.takeWriterDefaults('probe', given);
    return { ok: true };
  };
  const pair = exports.pair.entriesOver(body, { portsOf: () => createMemoryWriterPorts().ports, defaults });
  await pair.runSdkBuild({}, {});
  await pair.runSdkBuild({}, {});
  const entry = pair.createEngineEntry();
  const sealed = entry.seal(Object.freeze({}), { state: () => 'ready', creates: Object.freeze({ run: async () => ({}) }), bound: {} });
  await entry.run({}, {}, sealed);
  assert.equal(seen.length, 3);
  assert.equal(seen[0][0], seen[1][0], 'the ambient entry\'s ports are taken once');
  assert.equal(seen[0][1], seen[1][1], 'and its attempts share one invocation');
  assert.notEqual(seen[2][1], seen[0][1], 'the engine pair is an invocation of its own');
  assert.equal(seen[0][2], seen[1][2], 'the ambient entry\'s default makers are taken once');
  assert.notEqual(seen[2][2], seen[0][2], 'and the engine pair takes its own');
  for (const [, , given] of seen) {
    assert.ok(given !== defaults && Object.isFrozen(given), 'a frozen copy of what the composition gave');
    assertMakes(WRITER_DEFAULTS, given, made, 'bare V8');
  }
  assert.ok(Object.isFrozen(seen[0][0]) && Object.isFrozen(seen[2][0]));
});
// The connection inventory's refusal brand has one owner (host/connection-inventory-refusals.js), one WeakSet: an error it marked is
// told as a refusal, and an error that only looks like one is not.
test('the connection inventory\'s refusal brand tells an error it marked from a look-alike', () => {
  const brand = require('../../../../../../plugins/model-apps/scripts/host/connection-inventory-refusals.js');
  const marked = brand.inventoryRefusal(new Error('the lease ended'));
  assert.ok(brand.isInventoryRefusal(marked), 'an error the owner marked is a refusal');
  const lookalike = Object.assign(new Error('the lease ended'), { code: marked.code });
  assert.ok(!brand.isInventoryRefusal(lookalike), 'a look-alike is not a refusal');
});

// WHY this pin, and what it does NOT protect. The order in which modules load is not itself a behaviour the build keeps: a change that
// makes loading lazier may move modules on purpose. What is protected is the order of observable effects — requests, output, files,
// signals — which the effect-order pins of the entry and the recorders (route-oracle, schedule-replays) hold. The assertions by name
// below are the part of loading that can reach such an effect: the publication barrier is loaded before the command states (it is the
// one authority over what a run may publish, so nothing the command states set up may come first); the refusal brand is not loaded by
// a run that marks no refusal; the theme's reads (their write guard and per-SDK runs) are loaded by an apply only. The comparison of the
// whole order against the reference is a tripwire for an UNINTENDED change while modules move between folders: a change to loading
// made on purpose re-records the reference (record-entry-load-order.js) and keeps the named assertions, rather than being refused here.
// What a command loads at start, and in what order, is what it loaded before: every module a help, a dry run and an apply on each route
// load (helpers/entry-load-order.js, each command in an OS process of its own) is loaded in the order the reference checkout loaded it
// (fixtures/entry-load-order.json, recorded from that checkout by record-entry-load-order.js), counting every module both load. Two are
// exempt, by name: the pages part and the first module it requires. The part loaded the page backend's module (host/genpage-sdk.js)
// itself while it was a library module; the engine's part loads no Node module, so the command loads that module just before the part
// (host/build-writer/steps.js), and the part, with its first require, now comes after the backend's module rather than before it. Every
// other module keeps its place: the publication barrier before the command states and the backend's module before both, the refusal
// brand never loaded (no refusal is marked or told here), the theme's reads by an apply only. The reference was re-recorded when the
// entries and the engine's operations started loading what they need at the point of use: a help now loads no writer, barrier or
// engine, and a dry run or an apply loads an operation's implementation at its first run rather than when the engine is created.
// Exempt too, by name: the stateless engine modules a feature part read through the library binding of a managed settlement (engine/ports/writer.js WRITER_DEFAULTS), and the
// bindings it loaded its engine modules through. The part loaded the binding while it was a library module, and the binding the engine
// module; the engine's part requires that engine module itself and is handed the settlement, so the module now comes with the part, and
// the command loads the binding just after the part (host/sdk-build.js, engine/build/writer/steps.js), after the engine module, not before.
// The dashboards part is exempt the other way: its two bindings load much of the contract, so the command loads them just before the
// part, which keeps each of those modules in its place and moves the part alone, to just after them.
// Exempt too, by name, since the writer's steps, entry and run moved into the engine: those three, which loaded library modules while
// they were library modules, and the page backend's module with the modules it loads first. An engine module loads no library module,
// so the command loads each of those library modules (host/sdk-build.js) just after the steps, the page backend's first: the barrier,
// the command states, the app settings and the configuration runtime keep their places and the entry, its command states and its run
// move alone, to just after them, with the modules the entry and the command states loaded first (the ports' two contracts, the command
// states' transport) and the library binding the run's feature state loaded its passthrough through; the page backend's module, which
// the steps loaded just before the pages part, now comes after every part, with the modules it loads first, and the two of those the
// pages part requires itself (with the one module the first of them loads first) now come with the part. The backend is still loaded
// before the barrier, which is still loaded before the command states. Since the engine's operations load at their first run, the
// input contract (engine/contract/operation-inputs.js) is first loaded by the pages part's solution module, which the page backend's
// module loaded first while the steps lived in the library: it now comes with the part too.
// Exempt too, by name, since the managed binding store was cut into its rules (engine) and its file store (host): the rules' engine
// dependencies, which the store module required after its file helpers and now come where the rules are first made (before the file
// helpers on one route, after them on another), and the record lease's library
// binding, which the store module required at load and the file store does not (it takes the engine lease over the Node ports), so
// the binding now comes where its next requirer loads it; and the store's library binding itself, which the build's binding-group
// openers required and no longer do (they make the rules over the writer's `stores.managedBindings` file store), so on a dry run it
// too comes where its next requirer loads it.
// Exempt last, by name: the ambient carrier the gates once made their stores through (scripts/host/ambient-context.js), and the gates'
// shared refusals (engine/context/run-scope-gates.js). No gate keeps a store now, so nothing loads the carrier; and the publication
// barrier, which now takes its refusing enter from those refusals, loads them earlier than the first gate that loaded them before.
// The dry run's order was re-recorded alone when its writer came to load as its plan begins, after the engine and the plan host, and no longer before them:
// main() took from the writer's facade only the function that names the app, and takes it from that function's own module now (scripts/build-model-app.js).
// Nothing a run does shows the order: what it prints, the variables it looks up, the files it opens and writes and the programs it starts were the same,
// in the same order, before and after.
test('a help, a dry run and an apply load every module they loaded before, in the same order', async () => {
  const { loadOrders, sharedOrder } = require('../helpers/entry-load-order.js');
  const reference = require('../fixtures/entry-load-order.json');
  const MOVED_WITH_THE_PAGES_PART = new Set(['writer/pages.js', 'engine/support/left-on-disk.js', 'engine/features/app/form-page-embeds.js',
    'engine/contract/phase-diff.js', 'engine/features/pages/solution.js']);
  const HANDED_SETTLEMENT_BINDINGS = new Set(['scripts/host/form-layout-reconcile.js', 'engine/managed/bound-runner.js', 'writer/dashboards.js']);
  const MOVED_WITH_THE_TAIL = new Set(['writer/entry.js', 'writer/command-states.js', 'writer/run.js', 'scripts/host/genpage-sdk.js',
    'engine/transport/workspace-storage-guard.js', 'scripts/host/app-component-scope.js', 'scripts/host/page-bindings.js',
    'engine/support/page-nesting.js', 'engine/features/pages/typed-push.js', 'engine/features/forms/page-reference-guard.js',
    'engine/managed/systemform-inventory.js', 'scripts/host/page-turn-intent.js', 'engine/features/pages/page-turn-intent.js',
    'scripts/host/page-turn-store.js', 'engine/features/pages/page-turn-store.js', 'engine/read/genpage-view.js',
    'scripts/host/genpage-compiler-identity.js', 'engine/features/pages/compiler-identity.js', 'engine/ports/writer.js',
    'engine/ports/leases.js', 'engine/features/commands/command-state-transport.js', 'scripts/host/creates-passthrough.js',
    'engine/contract/operation-inputs.js']);
  // Exempt too, by name, since the app component limit's logic moved into the engine (engine/features/app/app-component-scope.js): the
  // Node ports and engine support its library binding (host/app-component-scope.js) now loads first, when the page backend's module loads
  // it. They were loaded later, by other modules; the limit's binding, the backend and every other module keep their places.
  const LOADED_BY_THE_APP_LIMIT = new Set(['scripts/host/node/ports/hostBytes.js', 'scripts/host/node/url.js', 'engine/support/required-ports.js',
    'engine/support/utf8.js', 'engine/support/errors.js', 'engine/support/bytes.js']);
  // Exempt too, by name, since the page backend's logic moved out of its module (host/genpage-sdk.js, now its Node binding) into
  // engine/features/app/genpage-backend.js: the binding takes the library bindings it hands the backend first and then loads the backend, so the engine
  // modules the backend requires itself, which the module loaded at its top, now load after those bindings, and the Node ports the
  // page turn binding loads come before them. Every other module, the binding and the backend's place before the barrier keep theirs.
  const LOADED_AFTER_THE_BACKEND_BINDINGS = new Set(['engine/features/app/genpage-subarea.js', 'engine/support/hash.js', 'engine/support/sha256.js',
    'engine/support/hash-blocks.js', 'engine/features/pages/content.js', 'engine/pages/utf8.js', 'engine/contract/page-content.js',
    'engine/features/pages/page-folder.js', 'engine/features/app/genpage-sdk.js', 'engine/transport/throttle-budget.js',
    'scripts/host/node/ports.js', 'scripts/host/node/ports/url.js']);
  const AMBIENT_CARRIER = new Set(['scripts/host/ambient-context.js', 'engine/context/run-scope-gates.js']);
  const CUT_WITH_THE_BINDING_STORE = new Set(['engine/managed/binding-facts.js', 'engine/contract/declared-reconcile.js',
    'engine/support/unsynced-edits.js', 'scripts/host/record-lease.js', 'scripts/host/managed-bindings.js']);
  // Exempt too, by name, since the verify pass moved into the engine (engine/verify/, its library module now its Node binding): the
  // library bindings the pass loaded at its top and its engine modules do not (the App Spec binding, with the host and the version
  // module it loads first), which now come where their next requirer loads them; the page-reference binding, which the binding takes
  // after the engine modules; and the two feature modules the family modules now load in their own order (view assignment before
  // the charts and tiles, the app diff after them). Every other module, and the binding's own place, keep theirs.
  const SPLIT_WITH_THE_VERIFY_PASS = new Set(['scripts/host/app-spec.js', 'engine/contract/app-spec-host.js', 'scripts/host/plugin-version.js',
    'scripts/host/pageref-resolver.js', 'engine/features/views/assignment.js', 'engine/features/app/op-diff.js']);
  // Exempt too, by name, since the verify command's reader rules moved out of it (engine/verify/verify-reader.js, required by the command
  // after its Node modules): the engine modules the command required at its top for those rules now load where the command requires the
  // reader, after the command's Node modules rather than before them; the app's roles, which the command still requires itself, now
  // come before them. The organisation's language read moved out of the navigation labels' module (engine/features/tables/org-language.js),
  // so the reader no longer loads that module: it now comes where the build first loads it. Every other module keeps its place.
  const MOVED_WITH_THE_VERIFY_READER = new Set(['engine/features/tables/relationship-metadata.js', 'engine/contract/odata.js',
    'engine/support/map-limit.js', 'engine/support/push-facts.js', 'engine/features/security/role-privileges.js',
    'engine/contract/compare-text.js', 'engine/features/app/app-roles.js', 'engine/verify/component-targets.js', 'engine/support/unique-keys.js',
    'engine/read/navigation-language.js']);
  // Exempt too, by name, since the app's role associations are read to their last page (engine/managed/later-pages.js, which the role
  // read requires): the continuation-link rules that pager requires now load when the verify reader loads the roles, before the gates
  // that loaded them first. A module of pure functions, so its place changes nothing; every other module keeps its place.
  const LOADED_BY_THE_ROLE_PAGER = new Set(['engine/support/continuation-link.js']);
  // Exempt too, by name, since the build journal and the app's component reads take a token's shape and a URL's query out of what they
  // record and quote (engine/contract/token-shapes.js): the token spellings and the base64 helper that rule requires now load when the
  // first of those loads, before output redaction's binding that loaded them first. Modules of pure functions, so their place changes
  // nothing; every other module keeps its place.
  const LOADED_BY_THE_SHAPE_RULE = new Set(['engine/contract/token-spellings.js', 'engine/support/base64.js']);
  // Exempt too, by name, since the label reads (engine/features/tables/lookup-labels.js) send a table's name only when it has a table
  // name's shape: the table-name contract they take it from now loads with them, before the managed reads that loaded it first. A
  // module of data only (it requires nothing), so its place changes nothing; every other module keeps its place.
  const LOADED_BY_THE_LABEL_READS = new Set(['engine/contract/table-types.js']);
  // Exempt too, by name, since a read session marks what its client parsed (engine/transport/run-transport.js, with markParsed): the
  // plain-data copy it takes that from now loads with the run transport, before the read-only session that loaded it first. A module
  // of pure functions whose own requires were already loaded, so its place changes nothing; every other module keeps its place.
  const LOADED_BY_THE_RUN_TRANSPORT = new Set(['engine/support/clone.js']);
  // Exempt too, by name, since the modules that read the SDK take their family selector (engine/support/sdk-families.js familiesOf)
  // at its first call, through lazyFunctions, so a usage answer loads no selector: the lazy loader now loads with the first of them,
  // before the module that loaded it first. A module that requires nothing, so its place changes nothing; every other module keeps
  // its place.
  const LOADED_BY_THE_LAZY_SELECTOR = new Set(['engine/support/lazy-functions.js']);
  // Exempt too, since only a build that can verify loads the verify command (scripts/build-model-app.js loadVerifyCli): what the command loaded first
  // while it loaded with every build - in the reference, all from it to the next module the entry requires - now comes where its next requirer loads it, or
  // not at all. None of these commands verifies, so none loads the command. Every other module keeps its place.
  const firstByTheVerifyCommand = (order) => new Set(order.slice(order.indexOf('scripts/verify-model-app.js'), order.indexOf('scripts/host/engine-build-deps.js')));
  const orders = await loadOrders();
  assert.deepStrictEqual(Object.keys(orders), Object.keys(reference.orders));
  for (const [what, names] of Object.entries(orders)) {
    const BY_VERIFY = firstByTheVerifyCommand(reference.orders[what]);
    assert.ok(BY_VERIFY.has('engine/verify/verify-run.js') && !BY_VERIFY.has('scripts/host/node-transport.js'), `${what}: the verify command's own stretch of the reference (control)`);
    assert.ok(!names.includes('scripts/verify-model-app.js'), `${what}: the verify command was not loaded`);
    const kept = (list) => list.filter((name) => !MOVED_WITH_THE_PAGES_PART.has(name) && !HANDED_SETTLEMENT_BINDINGS.has(name) && !MOVED_WITH_THE_TAIL.has(name)
      && !LOADED_BY_THE_APP_LIMIT.has(name) && !LOADED_AFTER_THE_BACKEND_BINDINGS.has(name)
      && !AMBIENT_CARRIER.has(name) && !CUT_WITH_THE_BINDING_STORE.has(name) && !SPLIT_WITH_THE_VERIFY_PASS.has(name) && !MOVED_WITH_THE_VERIFY_READER.has(name) && !LOADED_BY_THE_ROLE_PAGER.has(name)
      && !LOADED_BY_THE_SHAPE_RULE.has(name) && !LOADED_BY_THE_LABEL_READS.has(name) && !LOADED_BY_THE_RUN_TRANSPORT.has(name) && !LOADED_BY_THE_LAZY_SELECTOR.has(name) && !BY_VERIFY.has(name));
    const [was, now] = sharedOrder(kept(reference.orders[what]), kept(names));
    assert.deepStrictEqual(now, was, `${what}: the modules both load, in the reference's order`);
    const at = (name) => names.indexOf(name);
    if (what === 'help') {
      // A help prints its usage before the entry requires the writer, the barrier or the engine (each where a build uses it), so it
      // loads none of them; entry-help-lazy.test.js guards the same for every entry.
      assert.deepEqual(names.filter((name) => name.startsWith('writer/')), [], 'help: no writer module was loaded');
      assert.equal(at('scripts/host/publication-barrier.js'), -1, 'help: the barrier was not loaded');
      assert.equal(at('scripts/host/connection-inventory-refusals.js'), -1, 'help: the refusal brand was not loaded');
      continue;
    }
    assert.ok(at('writer/command-states.js') > 0, `${what}: the writer was loaded (control)`);
    assert.equal(at('scripts/host/connection-inventory-refusals.js'), -1, `${what}: the refusal brand was not loaded`);
    assert.ok(at('scripts/host/genpage-sdk.js') > 0 && at('scripts/host/genpage-sdk.js') < at('scripts/host/publication-barrier.js'), `${what}: the page backend's module before the barrier`);
    assert.ok(at('scripts/host/publication-barrier.js') < at('scripts/host/command-state-run.js'), `${what}: the barrier before the command states`);
    // The theme's reads are the policy (engine/features/app/app-theme-reads.js) or its Node binding (host/app-theme-reads.js): the engine
    // route's lease ports take the policy's runs from the policy itself, so its apply loads the policy and not, through them, the binding.
    const themeReads = Math.max(at('scripts/host/app-theme-reads.js'), at('engine/features/app/app-theme-reads.js'));
    assert.equal(themeReads > 0, what.endsWith('apply'), `${what}: the theme's reads are loaded by an apply only`);
  }
});
// The makers of an attempt's defaults are read once per entry, as its ports are: the ambient entry at its first call, an engine pair at
// its first run, and every attempt after runs on what was read then — a host whose makers changed between attempts would otherwise hand
// a retry other makers than the first attempt had. The body takes them again, from that frozen copy.
test('both entries read the default makers once, and hand every attempt the same frozen copy', async () => {
  const { takeWriterDefaults, WRITER_DEFAULTS } = require('../../../../../../plugins/model-apps/engine/ports/writer.js');
  const { defaultsFor } = require('../helpers/writer-defaults-of.js');
  const reads = [];
  const defaults = {};
  const handed = defaultsFor(WRITER_DEFAULTS);
  for (const name of Object.keys(WRITER_DEFAULTS)) Object.defineProperty(defaults, name, { enumerable: true, get() { reads.push(name); return handed[name]; } });
  const seen = [];
  const body = async (spec, opts, ops, bound, ports, invocation, given) => { seen.push(given); takeWriterDefaults('probe', given); return { ok: true }; };
  const pair = entriesOver(body, { portsOf: sdkBuild.nodeWriterPorts, defaults });
  await pair.runSdkBuild({}, {});
  await pair.runSdkBuild({}, {});
  const entry = pair.createEngineEntry();
  const sealed = entry.seal(Object.freeze({}), lease().ref);
  await entry.run({}, {}, sealed);
  await entry.run({}, {}, sealed);
  const names = Object.keys(WRITER_DEFAULTS);
  assert.deepEqual(reads, [...names, ...names], 'each maker read once by the ambient entry and once by the engine pair');
  assert.ok(seen[0] === seen[1] && seen[2] === seen[3] && seen[0] !== seen[2], 'one copy per entry');
  assert.ok(seen.every((given) => Object.isFrozen(given) && given !== defaults));
});

// The build's load order (fixtures/entry-load-order.json) covers the build command only. The AI preflight loads the SDK's compatibility
// entry before its host (scripts/ai-preflight.js, then scripts/host/maker-sdk.js), and the entry's transport modules come in the order they
// always did there too: the request scope, the push results, the request port and the write outcome, all before the host's TypeScript
// compiler. Each module is named by its path from the plugin root; the order is read in a process of its own, so nothing this file
// loaded first can hide a change.
test('the AI preflight loads the SDK entry\'s transport modules before the host\'s TypeScript compiler, in the order it always did', () => {
  const { spawnSync } = require('node:child_process');
  const path = require('node:path');
  const plugin = path.resolve(SORTED_TESTS_DIR, '../../../../../plugins/model-apps');
  const probe = [
    'const path = require("node:path");',
    'const root = process.argv[1];',
    'require(path.join(root, "scripts", "ai-preflight.js"));',
    'require(path.join(root, "scripts", "host", "maker-sdk.js"));',
    'process.stdout.write(JSON.stringify(Object.keys(require.cache).map((file) => path.relative(root, file).split(path.sep).join("/"))));',
  ].join('\n');
  const run = spawnSync(process.execPath, ['-e', probe, plugin], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  const loaded = JSON.parse(run.stdout);
  const order = ['engine/context/request-scope.js', 'engine/transport/push-result.js', 'engine/transport/request-port.js',
    'engine/transport/write-outcome.js', 'scripts/host/typescript-compiler.js'];
  assert.deepEqual(loaded.filter((name) => order.includes(name)), order);
});
