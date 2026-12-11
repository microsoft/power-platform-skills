'use strict'; // @test area=support layer=unit kind=behaviour
// engine/support/clone.js. For plain data the copy must be what structuredClone gives (the Node call the engine cannot make), and the tests
// check that on seeded trees, on values made in another realm, and on the edges a JSON round trip would silently change (-0, NaN,
// Infinity, '__proto__' as a key, a Uint8Array). Where this module refuses what structuredClone would copy (undefined, a class instance,
// a Map, an accessor, a hole …), or keeps what it would change (an object with no prototype), the test says so case by case.

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { seeded, int, randomText, bareSupport } = require('./helpers/support-corpus.js');
const { clonePlain, DEFAULT_MAX_DEPTH, MAX_DEPTH_LIMIT } = require('../../../../../plugins/model-apps/engine/support/clone.js');

function randomTree(next, depth) {
  const r = next();
  if (depth <= 0 || r < 0.35) {
    const leaves = [null, true, false, 0, -0, 1.5, -7, NaN, Infinity, -Infinity, Number.MAX_SAFE_INTEGER, 5e-324, '', '__proto__', 'constructor'];
    if (next() < 0.5) return leaves[int(next, leaves.length)];
    return next() < 0.5 ? randomText(next, int(next, 12)) : next() * 1e6 - 5e5;
  }
  if (r < 0.6) return Array.from({ length: int(next, 5) }, () => randomTree(next, depth - 1));
  if (r < 0.65) return Uint8Array.from({ length: int(next, 9) }, () => int(next, 256));
  const obj = {};
  const keys = ['a', 'b', '__proto__', 'constructor', 'toString', '0', '10', '-1', 'é', '', 'hasOwnProperty'];
  for (let i = int(next, 5); i > 0; i -= 1) {
    Object.defineProperty(obj, next() < 0.5 ? keys[int(next, keys.length)] : randomText(next, 4), { value: randomTree(next, depth - 1), enumerable: true, writable: true, configurable: true });
  }
  return obj;
}

// Every object, array and byte array in `value`, so a copy can be checked to share none of them.
function containers(value, out = new Set()) {
  if (value && typeof value === 'object') {
    out.add(value);
    if (!(value instanceof Uint8Array)) for (const key of Object.keys(value)) containers(value[key], out);
  }
  return out;
}

test('a copy of plain data is what structuredClone gives, and shares nothing with its source', () => {
  const next = seeded(601);
  for (let i = 0; i < 3000; i += 1) {
    const value = randomTree(next, 6);
    const copy = clonePlain(value);
    assert.deepStrictEqual(copy, structuredClone(value));
    const mine = containers(copy);
    for (const original of containers(value)) assert.ok(!mine.has(original), 'a container was shared');
  }
});

test('values from another realm are copied into this one', () => {
  const foreign = vm.runInNewContext('({ a: [1, -0, { b: "x" }], c: Uint8Array.of(1, 2), d: null, e: NaN })');
  const copy = clonePlain(foreign);
  assert.deepStrictEqual(copy, structuredClone(foreign));
  assert.equal(Object.getPrototypeOf(copy), Object.prototype);
  assert.equal(Object.getPrototypeOf(copy.a), Array.prototype);
  assert.equal(Object.getPrototypeOf(copy.c), Uint8Array.prototype);
  assert.throws(() => clonePlain(vm.runInNewContext('new Map()')), { code: 'SUPPORT_NOT_PLAIN_DATA' });
});

test('each edge is decided: kept where JSON would change it, refused where it is not plain data', () => {
  // Kept: -0, NaN and the infinities (JSON writes them as 0 and null); '__proto__' as an own key (an assignment would set the prototype).
  const edge = clonePlain({ z: -0, n: NaN, i: -Infinity, ['__proto__']: { x: 1 } });
  assert.ok(Object.is(edge.z, -0) && Number.isNaN(edge.n) && edge.i === -Infinity);
  assert.ok(Object.hasOwn(edge, '__proto__') && Object.getPrototypeOf(edge) === Object.prototype);
  assert.deepEqual(edge.__proto__, { x: 1 });
  // Kept: an object with no prototype stays one (structuredClone would give it Object.prototype).
  const bare = Object.assign(Object.create(null), { a: 1 });
  assert.equal(Object.getPrototypeOf(clonePlain(bare)), null);
  assert.equal(Object.getPrototypeOf(structuredClone(bare)), Object.prototype);
  // Copied twice: a value reached by two paths is two copies, as JSON would make it (structuredClone keeps one).
  const shared = { s: 1 };
  const twice = clonePlain([shared, shared]);
  assert.notEqual(twice[0], twice[1]);
  // A Buffer is copied as a plain Uint8Array of its own bytes.
  const buf = Buffer.from('abc');
  const bytes = clonePlain({ buf }).buf;
  assert.equal(Object.getPrototypeOf(bytes), Uint8Array.prototype);
  assert.deepEqual([...bytes], [0x61, 0x62, 0x63]);
  assert.equal(bytes.buffer.byteLength, 3);

  class Point { constructor() { this.x = 1; } }
  const accessor = Object.defineProperty({}, 'a', { get: () => 1, enumerable: true });
  const hidden = Object.defineProperty({}, 'a', { value: 1, enumerable: false });
  const extra = Object.assign([1, 2], { note: 'x' });
  const refused = {
    undefined, 'undefined in an object': { a: undefined }, 'undefined in an array': [undefined], function: () => 1, symbol: Symbol('s'),
    bigint: 1n, 'a class instance': new Point(), 'a Map': new Map(), 'a Date': new Date(0), 'a RegExp': /x/, 'a boxed string': Object('s'),
    'an Error': new Error('x'), 'a Uint16Array': new Uint16Array(1), 'an ArrayBuffer': new ArrayBuffer(1), 'a DataView': new DataView(new ArrayBuffer(1)),
    'an accessor': accessor, 'a non-enumerable property': hidden, 'a symbol key': { [Symbol('k')]: 1 }, 'a hole': [1, , 3], 'an extra array property': extra,
    'an Array subclass': new (class extends Array {})(), 'a Promise': Promise.resolve(), 'a WeakMap': new WeakMap(),
  };
  for (const [what, value] of Object.entries(refused)) assert.throws(() => clonePlain(value), { code: 'SUPPORT_NOT_PLAIN_DATA' }, what);
  assert.throws(() => clonePlain({ [Symbol('k')]: 1 }), (err) => err.code === 'SUPPORT_NOT_PLAIN_DATA' && Array.isArray(err.details.path));
});

test('a value that contains itself is refused, and so is nesting past the bound', () => {
  const loop = { a: [] };
  loop.a.push({ back: loop });
  assert.throws(() => clonePlain(loop), (err) => err.code === 'SUPPORT_CYCLE' && err.details.path.join('/') === 'a/0/back');
  let deep = 1;
  for (let i = 0; i < DEFAULT_MAX_DEPTH; i += 1) deep = [deep];
  assert.equal(JSON.stringify(clonePlain(deep)).length, JSON.stringify(deep).length, `${DEFAULT_MAX_DEPTH} levels are copied`);
  assert.throws(() => clonePlain([deep]), { code: 'SUPPORT_TOO_DEEP' });
  assert.throws(() => clonePlain([[[1]]], { maxDepth: 2 }), { code: 'SUPPORT_TOO_DEEP' });
  assert.deepEqual(clonePlain([[1]], { maxDepth: 2 }), [[1]]);
  for (const maxDepth of [0, -1, 1.5, '3', Infinity]) assert.throws(() => clonePlain(1, { maxDepth }), { code: 'SUPPORT_BAD_OPTION' });
});

test('plain-ness is the value\'s internal brand, not its prototype: an exotic object with its prototype taken away is still refused', () => {
  const realm = vm.createContext({});
  const exotic = {
    'a Date': () => new Date(0), 'a Map': () => new Map([[1, 2]]), 'a Set': () => new Set([1]), 'a WeakMap': () => new WeakMap(),
    'a WeakSet': () => new WeakSet(), 'a RegExp': () => /x/g, 'an Error': () => new Error('x'), 'a boxed number': () => Object(1),
    'a boxed string': () => Object('s'), 'a boxed boolean': () => Object(true), 'a boxed symbol': () => Object(Symbol('s')),
    'a boxed bigint': () => Object(1n), 'an ArrayBuffer': () => new ArrayBuffer(2),
    'a DataView': () => new DataView(new ArrayBuffer(2)), 'a Uint16Array': () => new Uint16Array(2),
  };
  for (const [what, make] of Object.entries(exotic)) {
    const local = Object.setPrototypeOf(make(), null);
    assert.throws(() => clonePlain(local), { code: 'SUPPORT_NOT_PLAIN_DATA' }, `${what} with a null prototype`);
    assert.throws(() => clonePlain({ inside: [Object.setPrototypeOf(make(), Object.prototype)] }), { code: 'SUPPORT_NOT_PLAIN_DATA' }, `${what} with Object.prototype`);
    const foreign = vm.runInContext(`Object.setPrototypeOf((${make.toString()})(), null)`, realm);
    assert.throws(() => clonePlain(foreign), { code: 'SUPPORT_NOT_PLAIN_DATA' }, `a foreign ${what} with a null prototype`);
  }
  // A Date and a Map whose prototype was set to null after construction used to answer an empty null-prototype object.
  assert.throws(() => clonePlain(Object.setPrototypeOf(new Date(0), null)), { code: 'SUPPORT_NOT_PLAIN_DATA' });
  assert.throws(() => clonePlain(Object.setPrototypeOf(new Map([[1, 2]]), null)), { code: 'SUPPORT_NOT_PLAIN_DATA' });
  // A Uint8Array is bytes by brand too, whatever its prototype says.
  assert.deepEqual([...clonePlain(Object.setPrototypeOf(Uint8Array.of(1, 2), null))], [1, 2]);
});

// The engine may not name a global a bare ECMAScript host can lack, so these three are not probed: with its own prototype each is
// refused like any non-plain object, and with its prototype replaced it has no own property and is copied as an empty object, as the
// helper's stated limits say.
test('a SharedArrayBuffer, a WeakRef or a FinalizationRegistry is refused with its own prototype and copied as an empty object without it', () => {
  const unprobed = {
    'a SharedArrayBuffer': () => new SharedArrayBuffer(2), 'a WeakRef': () => new WeakRef({}),
    'a FinalizationRegistry': () => new FinalizationRegistry(() => {}),
  };
  for (const [what, make] of Object.entries(unprobed)) {
    assert.throws(() => clonePlain({ inside: [make()] }), { code: 'SUPPORT_NOT_PLAIN_DATA' }, `${what} with its own prototype`);
    const bare = clonePlain(Object.setPrototypeOf(make(), null));
    assert.deepStrictEqual([Object.getPrototypeOf(bare), Reflect.ownKeys(bare)], [null, []], `${what} with a null prototype`);
    assert.deepStrictEqual(clonePlain(Object.setPrototypeOf(make(), Object.prototype)), {}, `${what} with Object.prototype`);
  }
});

test('an object that only looks like Object.prototype is not one: the constructor loop', () => {
  const p = Object.create(null);
  function F() {}
  F.prototype = p;
  p.constructor = F;
  assert.throws(() => clonePlain(Object.create(p)), { code: 'SUPPORT_NOT_PLAIN_DATA' });
  // The same with a frozen, non-writable prototype link and a native-looking constructor.
  const q = Object.create(null);
  const G = Object.defineProperty(function Object() {}, 'prototype', { value: q, writable: false });
  q.constructor = G;
  assert.throws(() => clonePlain(Object.create(q)), { code: 'SUPPORT_NOT_PLAIN_DATA' });
  const bound = Object.defineProperty(Object.bind(null), 'prototype', { value: Object.create(null), writable: false });
  bound.prototype.constructor = bound;
  assert.throws(() => clonePlain(Object.create(bound.prototype)), { code: 'SUPPORT_NOT_PLAIN_DATA' });
  // An array whose prototype is an array that is not an Array.prototype is a subclass in all but name.
  const fakeArrayProto = Object.setPrototypeOf([], Object.prototype);
  assert.throws(() => clonePlain(Object.setPrototypeOf([1], fakeArrayProto)), { code: 'SUPPORT_NOT_PLAIN_DATA' });
  // The real prototypes of this realm and of another are still recognised.
  assert.deepEqual(clonePlain(vm.runInNewContext('({ a: [1, { b: 2 }] })')), { a: [1, { b: 2 }] });
});

test('the traversal is iterative: any depth the option allows is copied without a stack overflow, and the option is capped', () => {
  const depth = 15000;
  let deep = [1];
  for (let i = 1; i < depth; i += 1) deep = [deep];
  let copy = clonePlain(deep, { maxDepth: depth + 1 });
  let levels = 0;
  for (let at = deep; Array.isArray(copy); levels += 1) {
    assert.notEqual(copy, at);
    copy = copy[0];
    at = at[0];
  }
  assert.equal(levels, depth, 'every level copied');
  assert.equal(copy, 1);
  assert.throws(() => clonePlain(deep, { maxDepth: depth - 1 }), (err) => err.code === 'SUPPORT_TOO_DEEP' && err.details.path.length === depth - 1);
  assert.throws(() => clonePlain(1, { maxDepth: MAX_DEPTH_LIMIT + 1 }), { code: 'SUPPORT_BAD_OPTION' });
  assert.equal(clonePlain(1, { maxDepth: MAX_DEPTH_LIMIT }), 1);
});

test('maxNodes is a budget on the number of values, the only bound when given alone, so depth within it is copied', () => {
  // Every object, array and leaf counts one: { a: [1, 2] } holds four values.
  assert.deepEqual(clonePlain({ a: [1, 2] }, { maxNodes: 4 }), { a: [1, 2] });
  assert.throws(() => clonePlain({ a: [1, 2] }, { maxNodes: 3 }), (err) => err.code === 'SUPPORT_TOO_LARGE' && err.details.path.join('/') === 'a/1');
  // Deeper than DEFAULT_MAX_DEPTH, within the budget: no depth bound unless one is asked for too.
  let deep = 'leaf';
  for (let i = 0; i < DEFAULT_MAX_DEPTH * 3; i += 1) deep = [deep];
  assert.doesNotThrow(() => clonePlain(deep, { maxNodes: 1000 }));
  assert.throws(() => clonePlain(deep, { maxNodes: 1000, maxDepth: DEFAULT_MAX_DEPTH }), { code: 'SUPPORT_TOO_DEEP' });
  assert.throws(() => clonePlain(deep), { code: 'SUPPORT_TOO_DEEP' }, 'the default bound is unchanged');
  for (const maxNodes of [0, 1.5, -1, '10', null]) assert.throws(() => clonePlain(1, { maxNodes }), { code: 'SUPPORT_BAD_OPTION' }, String(maxNodes));
});

test('bytes: false refuses a Uint8Array before copying it, and freeze: true freezes the copy as it is made', () => {
  assert.throws(() => clonePlain({ a: { b: Uint8Array.of(1) } }, { bytes: false }), (err) => err.code === 'SUPPORT_NOT_PLAIN_DATA' && err.details.path.join('/') === 'a/b');
  assert.deepEqual([...clonePlain({ b: Uint8Array.of(1) }).b], [1], 'bytes are kept by default');
  const frozen = clonePlain({ a: [{ b: 1 }], c: 'x' }, { freeze: true });
  for (const part of [frozen, frozen.a, frozen.a[0]]) assert.ok(Object.isFrozen(part));
  assert.ok(!Object.isFrozen(clonePlain({ a: [] }).a), 'not frozen by default');
  for (const key of ['bytes', 'freeze']) assert.throws(() => clonePlain(1, { [key]: 'yes' }), { code: 'SUPPORT_BAD_OPTION' }, key);
});

test('a copy of a frozen copy made here, or of one of its members, is the copy the full checks make', () => {
  // The second copy, given the same `made` set, skips the brand probes (MADE HERE in clone.js); what it gives and refuses must not
  // change. A fresh tree of the same shape, never copied, is the reference: it takes every check.
  const tree = () => ({ spec: { rows: [{ a: 1, n: -0 }, { b: [NaN, 'x', null] }], [`__proto__`]: { kept: true }, bare: Object.assign(Object.create(null), { k: 2 }) }, list: [[], {}] });
  const reference = clonePlain(tree());
  const set = new WeakSet();
  const frozen = clonePlain(tree(), { freeze: true, made: set });
  // The top value and its own members are recorded in the caller's set, nothing deeper; a copy that is not frozen records nothing.
  assert.deepEqual([frozen, frozen.spec, frozen.list, frozen.spec.rows].map((v) => set.has(v)), [true, true, true, false]);
  const loose = clonePlain(tree(), { made: set });
  assert.ok(!set.has(loose) && !set.has(loose.spec));
  for (const made of [frozen, frozen.spec, frozen.list]) {
    const again = clonePlain(made, { made: set });
    assert.deepEqual(clonePlain(made, { made: new WeakSet() }), again, 'a set that did not see the copy takes every check, to the same copy');
    const key = made === frozen ? null : made === frozen.spec ? 'spec' : 'list';
    assert.deepEqual(again, key ? reference[key] : reference);
    assert.deepEqual(Reflect.ownKeys(again), Reflect.ownKeys(key ? reference[key] : reference), 'key order');
    assert.ok(!Object.isFrozen(again) && again !== made, 'a mutable copy of its own');
  }
  assert.equal(Object.getPrototypeOf(clonePlain(frozen.spec, { made: set }).bare), null);
  assert.ok(Object.hasOwn(clonePlain(frozen.spec, { made: set }), '__proto__'));
  // The options still apply under it, with the same refusals at the same paths.
  assert.throws(() => clonePlain(frozen, { nullPrototype: false, made: set }), (err) => err.code === 'SUPPORT_NOT_PLAIN_DATA' && err.details.path.join('/') === 'spec/bare');
  assert.throws(() => clonePlain(frozen.spec, { maxNodes: 3, made: set }), { code: 'SUPPORT_TOO_LARGE' });
  assert.throws(() => clonePlain(frozen, { maxDepth: 2, made: set }), (err) => err.code === 'SUPPORT_TOO_DEEP' && err.details.path.join('/') === 'spec/rows');
  // An exotic object is still refused where it was never part of such a copy.
  const date = Object.setPrototypeOf(new Date(0), Object.prototype);
  assert.throws(() => clonePlain({ spec: date }, { made: set }), { code: 'SUPPORT_NOT_PLAIN_DATA' });
  assert.throws(() => clonePlain(clonePlain({ spec: { d: date } }, { freeze: true, made: set }), { made: set }), { code: 'SUPPORT_NOT_PLAIN_DATA' }, 'refused when the frozen copy is taken');
  for (const made of [{}, new Set(), null, 1]) assert.throws(() => clonePlain(1, { made }), { code: 'SUPPORT_BAD_OPTION' }, 'made must be a WeakSet');
});

test('the clone helper runs in a bare V8 context with no Node global', () => {
  const { module } = bareSupport('clone');
  const copy = module.clonePlain({ a: [1, -0, 'x'], b: Uint8Array.of(9) });
  assert.ok(Object.is(copy.a[1], -0));
  assert.deepEqual([...copy.b], [9]);
  assert.throws(() => module.clonePlain({ a: undefined }), { code: 'SUPPORT_NOT_PLAIN_DATA' });
});
