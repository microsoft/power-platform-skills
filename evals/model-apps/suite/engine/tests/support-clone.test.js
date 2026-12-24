'use strict'; // @test area=support layer=unit kind=behaviour
// engine/support/clone.js. For plain data the copy must be what structuredClone gives (the Node call the engine cannot make), and the tests
// check that on seeded trees, on values made in another realm, and on the edges a JSON round trip would silently change (-0, NaN,
// Infinity, '__proto__' as a key, a Uint8Array). Where this module refuses what structuredClone would copy (undefined, a class instance,
// a Map, an accessor, a hole …), or keeps what it would change (an object with no prototype), the test says so case by case.

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { seeded, int, randomText, bareSupport } = require('./helpers/support-corpus.js');
const { clonePlain, markParsed, DEFAULT_MAX_DEPTH, MAX_DEPTH_LIMIT, READ_RESULT_LIMITS } = require('../../../../../plugins/model-apps/engine/support/clone.js');
const { thrownDuring } = require('./helpers/thrown-count.js');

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

// PARSED HERE in clone.js: a caller that saw JSON.parse make a value marks it (markParsed), and a copy given the same set skips the
// brand probes for each marked object — never for one put in its place afterwards. What the copy gives and refuses must not change.
const PARSED_TEXT = '{"value":[{"a":1,"n":null,"s":"x","o":{"k":[true,2.5]}},{"__proto__":{"kept":1},"b":[]}],"@odata.nextLink":"x"}';

test('a copy given a parsed set is the copy the full checks make, and skips the probes only for the objects in the set', () => {
  const value = JSON.parse(PARSED_TEXT);
  const set = new WeakSet();
  assert.equal(markParsed(set, value), value, 'the value itself is answered');
  // Every object is marked, own members only ('__proto__' read as the own key JSON.parse defined); a list is walked, never marked.
  assert.deepEqual([value, value.value[0], value.value[0].o, value.value[1], value.value[1]['__proto__']].map((v) => set.has(v)), [true, true, true, true, true]);
  assert.deepEqual([value.value, value.value[0].o.k, value.value[1].b, Object.prototype, Array.prototype].map((v) => set.has(v)), [false, false, false, false, false]);
  const marked = clonePlain(value, { parsed: set });
  assert.deepEqual(marked, clonePlain(value));
  assert.deepEqual(marked, structuredClone(value));
  assert.ok(Object.hasOwn(marked.value[1], '__proto__') && Object.getPrototypeOf(marked.value[1]) === Object.prototype);
  // An owned copy in both directions: no object of the copy is one of the value's.
  marked.value[0].o.k.push(3);
  value.value[0].a = 9;
  assert.deepEqual([value.value[0].o.k.length, marked.value[0].a], [2, 1]);
  // A member put in place of a parsed one after the parse is probed as any other: an exotic object whose prototype was replaced is
  // refused at its path, as it is with no set.
  for (const exotic of [Object.setPrototypeOf(new Map([[1, 2]]), Object.prototype), Object.setPrototypeOf(new Date(0), Object.prototype)]) {
    const fresh = JSON.parse(PARSED_TEXT);
    markParsed(set, fresh);
    fresh.value[0].o = exotic;
    assert.throws(() => clonePlain(fresh, { parsed: set }), (err) => err.code === 'SUPPORT_NOT_PLAIN_DATA' && err.details.path.join('/') === 'value/0/o');
  }
  // Skipping the probes skips nothing else: a getter, a symbol key, a replaced prototype and the bounds are refused on a marked object.
  const checks = {
    getter: (v) => Object.defineProperty(v.value[0], 'g', { enumerable: true, get: () => 1 }),
    'symbol key': (v) => { v.value[0][Symbol('s')] = 1; },
    prototype: (v) => Object.setPrototypeOf(v.value[0], { inherited: 1 }),
    undefined: (v) => { v.value[0].u = undefined; },
  };
  for (const [label, spoil] of Object.entries(checks)) {
    const fresh = JSON.parse(PARSED_TEXT);
    markParsed(set, fresh);
    spoil(fresh);
    assert.throws(() => clonePlain(fresh, { parsed: set }), { code: 'SUPPORT_NOT_PLAIN_DATA' }, label);
  }
  assert.throws(() => clonePlain(value, { parsed: set, maxNodes: 5 }), { code: 'SUPPORT_TOO_LARGE' });
  assert.throws(() => clonePlain(markParsed(set, JSON.parse('{"a":{}}')), { parsed: set, nullPrototype: false, ownRealm: true, maxDepth: 1 }), { code: 'SUPPORT_TOO_DEEP' });
  assert.throws(() => clonePlain(markParsed(set, vm.runInNewContext('JSON.parse(\'{"a":1}\')')), { parsed: set, ownRealm: true }), { code: 'SUPPORT_NOT_PLAIN_DATA' }, 'another realm\'s, marked, is still refused by ownRealm');
  // A primitive marks nothing; a set that is not a WeakSet (or a look-alike) is refused before anything is read.
  assert.equal(markParsed(set, 'text'), 'text');
  for (const parsed of [{}, new Set(), new WeakMap(), { has: () => true }, null, 1]) assert.throws(() => clonePlain(value, { parsed }), (err) => err.code === 'SUPPORT_BAD_OPTION' && /parsed must be a WeakSet/.test(err.message), String(parsed));
});

test('markParsed reads own members only: an object Object.prototype carries is never marked', () => {
  const planted = Object.setPrototypeOf(new Map(), Object.prototype);
  Object.defineProperty(Object.prototype, 'plantedForTheTest', { value: planted, enumerable: true, configurable: true, writable: true });
  try {
    const set = new WeakSet();
    const value = markParsed(set, JSON.parse('{"a":{"b":[{}]}}'));
    assert.equal(set.has(planted), false);
    // Reached through a member it was planted under afterwards, it is still probed and refused.
    value.a.b[0] = { inner: planted };
    assert.throws(() => clonePlain(value, { parsed: set }), (err) => err.code === 'SUPPORT_NOT_PLAIN_DATA' && err.details.path.join('/') === 'a/b/0/inner');
  } finally {
    delete Object.prototype.plantedForTheTest;
  }
});

// The cost the set removes, counted rather than timed: each brand probe that finds no slot throws a TypeError, caught inside clone.js.
// A marked object throws none; an unmarked one, all thirteen.
test('a marked object costs no thrown exception; the same object unmarked costs thirteen', () => {
  const text = JSON.stringify({ value: Array.from({ length: 50 }, (_, i) => ({ i, label: { text: `row ${i}` } })) });
  const objects = 1 + 50 * 2;
  const set = new WeakSet();
  const value = markParsed(set, JSON.parse(text));
  const marked = thrownDuring(() => clonePlain(value, { parsed: set }));
  const unmarked = thrownDuring(() => clonePlain(value));
  assert.deepEqual(marked.value, unmarked.value);
  assert.equal(marked.thrown, 0, 'no probe ran on a marked object');
  assert.equal(unmarked.thrown, 13 * objects, 'the control: thirteen probes on each object');
});

// Planted on Object.prototype for one case, then removed: what every options object inherits.
function withInherited(key, descriptor, fn) {
  Object.defineProperty(Object.prototype, key, { configurable: true, ...descriptor });
  try {
    return fn();
  } finally {
    delete Object.prototype[key];
  }
}

test('a parsed record is read only as an own data property of the options: an inherited one names nothing, and no getter runs', () => {
  const crafted = () => Object.setPrototypeOf(new Map([[1, 2]]), Object.prototype);
  // A frozen bound with no `parsed` of its own, as a read session's NOT_RAW copy passes (read-only-session.js RESULT_BOUND).
  const bound = Object.freeze({ maxDepth: 1000, maxNodes: 5_000_000, ownRealm: true, nullPrototype: false });
  const exotic = crafted();
  const genuine = new WeakSet([exotic]);
  const inherited = {
    'a string': { value: 'irrelevant', writable: true },
    'a genuine WeakSet holding the value': { value: genuine, writable: true },
    'a throwing getter': { get() { throw new Error('parsed was read through the prototype'); } },
  };
  for (const [label, descriptor] of Object.entries(inherited)) {
    withInherited('parsed', descriptor, () => {
      assert.deepEqual(clonePlain(JSON.parse(PARSED_TEXT), bound), JSON.parse(PARSED_TEXT), `${label}: an ordinary value is copied`);
      assert.throws(() => clonePlain(exotic, bound), (err) => err.code === 'SUPPORT_NOT_PLAIN_DATA' && /a Map/.test(err.message), `${label}: still probed`);
      assert.throws(() => clonePlain(exotic), { code: 'SUPPORT_NOT_PLAIN_DATA' }, `${label}: no options at all`);
    });
  }
  // An own accessor is no WeakSet: refused before anything is read, its getter never run.
  let ran = 0;
  const accessor = Object.defineProperty({}, 'parsed', { enumerable: true, get() { ran += 1; return genuine; } });
  assert.throws(() => clonePlain(exotic, accessor), (err) => err.code === 'SUPPORT_BAD_OPTION' && /parsed must be a WeakSet/.test(err.message));
  assert.equal(ran, 0);
});

// The tag decision is no probe (it throws nothing), and it also answers what an object's prototype chain says of it: a parsed row
// can be made to say 'Date' after the parse, its identity and prototype unchanged. Only the thirteen slot probes are skipped for it.
test('a marked object still gets the tag decision: a parsed row whose prototype chain tags it a Date is refused as the full copy refuses it', () => {
  const set = new WeakSet();
  const value = markParsed(set, JSON.parse(PARSED_TEXT));
  const row = value.value[0];
  withInherited(Symbol.toStringTag, { get() { return this === row ? 'Date' : undefined; } }, () => {
    for (const options of [{}, { parsed: set }]) {
      assert.throws(() => clonePlain(value, options), (err) => err.code === 'SUPPORT_NOT_PLAIN_DATA' && /a Date/.test(err.message) && err.details.path.join('/') === 'value/0', JSON.stringify(Object.keys(options)));
    }
  });
  assert.equal(thrownDuring(() => clonePlain(value, { parsed: set })).thrown, 0, 'the tag decision costs no thrown exception');
});

// With both options, a parse mark changes only the thirteen slot probes: the tag decision a marked object still gets is an observation
// like any other, so one that throws is told to `unread` before it escapes, and a tag that answers is the ordinary refusal, not a throw.
test('both options: a marked row\'s tag read that throws is told to unread once, before the same throw escapes; nothing is copied', () => {
  const set = new WeakSet();
  const value = markParsed(set, JSON.parse(PARSED_TEXT));
  const row = value.value[0];
  const sentinel = new Error('the tag getter threw');
  const events = [];
  // Inherited: an own Symbol.toStringTag is a symbol key, refused before the tag decision is reached.
  withInherited(Symbol.toStringTag, { get() { if (this !== row) return undefined; events.push('tag read'); throw sentinel; } }, () => {
    let copy;
    try {
      copy = clonePlain(value, { parsed: set, unread: () => events.push('unread') });
    } catch (thrown) {
      events.push(thrown === sentinel ? 'the same throw escaped' : `another throw: ${thrown && thrown.message}`);
    }
    assert.equal(copy, undefined, 'no copy');
  });
  assert.deepEqual(events, ['tag read', 'unread', 'the same throw escaped']);
});

test('both options: a marked row\'s tag read that answers "Date" is the ordinary refusal at its path, and unread is told nothing', () => {
  const set = new WeakSet();
  const value = markParsed(set, JSON.parse(PARSED_TEXT));
  const row = value.value[0];
  let unread = 0;
  withInherited(Symbol.toStringTag, { get() { return this === row ? 'Date' : undefined; } }, () => {
    assert.throws(() => clonePlain(value, { parsed: set, unread: () => { unread += 1; } }),
      (err) => err.code === 'SUPPORT_NOT_PLAIN_DATA' && /a Date/.test(err.message) && err.details.path.join('/') === 'value/0');
  });
  assert.equal(unread, 0);
});

test('both options: a marked object costs no thrown exception and an unmarked one thirteen, unread is told nothing, and a replaced child is fully checked', () => {
  const text = JSON.stringify({ value: Array.from({ length: 50 }, (_, i) => ({ i, label: { text: `row ${i}` } })) });
  const objects = 1 + 50 * 2;
  const set = new WeakSet();
  const value = markParsed(set, JSON.parse(text));
  let unread = 0;
  const options = { parsed: set, unread: () => { unread += 1; } };
  const marked = thrownDuring(() => clonePlain(value, options));
  const unmarked = thrownDuring(() => clonePlain(value, { unread: options.unread }));
  assert.deepEqual(marked.value, unmarked.value);
  assert.deepEqual([marked.thrown, unmarked.thrown, unread], [0, 13 * objects, 0]);
  // A child put in place under a marked row is not marked by its parent: all thirteen probes run on it, and nothing else.
  value.value[7].label = { text: 'replaced' };
  const replaced = thrownDuring(() => clonePlain(value, options));
  assert.deepEqual([replaced.thrown, unread], [13, 0]);
});
// Bounded as the read session's copy is (READ_RESULT_LIMITS): an object that copy would never reach is never marked, and the copy
// refuses the value as it did with no marks.
test('the marking walk stops where the read copy stops: deeper than its depth, or past its count, nothing is marked', () => {
  const bound = { ...READ_RESULT_LIMITS, ownRealm: true, nullPrototype: false };
  // 1,002 nested arrays above 20,000 empty objects: the copy stops at the depth limit without reaching one of them.
  const deep = JSON.parse(`${'['.repeat(1002)}${Array(20000).fill('{}').join(',')}${']'.repeat(1002)}`);
  const set = new WeakSet();
  markParsed(set, deep);
  let innermost = deep;
  for (let i = 1; i < 1002; i += 1) innermost = innermost[0];
  assert.equal(innermost.length, 20000);
  assert.equal(innermost.some((object) => set.has(object)), false, 'no object below the depth bound is marked');
  const unmarked = (() => { try { clonePlain(deep, bound); return null; } catch (err) { return err; } })();
  assert.throws(() => clonePlain(deep, { ...bound, parsed: set }), (err) => err.code === unmarked.code && err.message === unmarked.message);
  assert.equal(unmarked.code, 'SUPPORT_TOO_DEEP');
  // One object at depth 999 (the deepest the copy enters) is marked, one at depth 1000 is not.
  const edge = JSON.parse(`${'['.repeat(999)}{"in":{}}${']'.repeat(999)}`);
  markParsed(set, edge);
  let at = edge;
  for (let i = 0; i < 999; i += 1) at = at[0];
  assert.deepEqual([set.has(at), set.has(at.in)], [true, false]);
  // Past the copy's count: the object after READ_RESULT_LIMITS.maxNodes values is not marked, and the copy refuses as before.
  const wide = JSON.parse(`[${Array(READ_RESULT_LIMITS.maxNodes - 2).fill('0').join(',')},{},{}]`);
  markParsed(set, wide);
  assert.deepEqual([set.has(wide[wide.length - 2]), set.has(wide[wide.length - 1])], [true, false]);
  assert.throws(() => clonePlain(wide, { ...bound, parsed: set }), { code: 'SUPPORT_TOO_LARGE' });
});

// Marking stops at the first object or array it cannot enter: no later sibling is marked, so the copy judges all of them with every
// probe, and refuses the value as it did with no marks.
test('the marking walk stops at the first thing it cannot enter: a later sibling is not marked, and the copy refuses as before', () => {
  const bound = { ...READ_RESULT_LIMITS, ownRealm: true, nullPrototype: false };
  const value = JSON.parse(`{"first":${'['.repeat(1000)}0${']'.repeat(1000)},"later":{}}`);
  const set = new WeakSet();
  assert.equal(markParsed(set, value), value);
  assert.deepEqual([set.has(value), set.has(value.later)], [true, false], 'the root is marked, the later sibling is not');
  const unmarked = (() => { try { clonePlain(value, bound); return null; } catch (err) { return err; } })();
  assert.equal(unmarked.code, 'SUPPORT_TOO_DEEP');
  assert.equal(unmarked.details.path[0], 'first');
  assert.throws(() => clonePlain(value, { ...bound, parsed: set }), (err) => err.code === unmarked.code && err.message === unmarked.message
    && err.details.path.join('/') === unmarked.details.path.join('/'));
});

// The walk's own stacks are kept without a call through a prototype a caller can replace after the module loaded: counting wrappers
// on Array.prototype's push and pop, and accessors on the first index of Array.prototype and Object.prototype, see nothing.
test('the marking walk calls nothing a caller can replace: push, pop and an index accessor on a prototype are never reached', () => {
  const set = new WeakSet();
  let seen = '';
  const { push, pop } = Array.prototype;
  const index = { configurable: true, get() { seen += 'get 0;'; return undefined; }, set() { seen += 'set 0;'; } };
  const replaced = {
    'push and pop': [() => {
      Array.prototype.push = function countedPush(...items) { seen += 'push;'; return Reflect.apply(push, this, items); };
      Array.prototype.pop = function countedPop() { seen += 'pop;'; return Reflect.apply(pop, this, []); };
    }, () => { Array.prototype.push = push; Array.prototype.pop = pop; }],
    'an index accessor': [() => {
      Object.defineProperty(Array.prototype, '0', index);
      Object.defineProperty(Object.prototype, '0', index);
    }, () => { delete Array.prototype[0]; delete Object.prototype[0]; }],
  };
  for (const [label, [replace, restore]] of Object.entries(replaced)) {
    const value = JSON.parse('{"a":[{}]}');
    seen = '';
    replace();
    try {
      markParsed(set, value);
    } finally {
      restore();
    }
    assert.equal(seen, '', label);
    assert.deepEqual([set.has(value), set.has(value.a), set.has(value.a[0])], [true, false, true], `${label}: objects marked, the list walked`);
  }
});

// The copy's descriptor checks are the base's own: a Proxy that lists a key it has no descriptor for fails in the base's words.
test('a key listed with no descriptor fails the copy in the base\'s words', () => {
  const listed = new Proxy({}, { ownKeys: () => ['gone'], getOwnPropertyDescriptor: () => undefined });
  assert.throws(() => clonePlain(listed), { name: 'TypeError', message: "Cannot use 'in' operator to search for 'value' in undefined" });
});

test('the clone helper runs in a bare V8 context with no Node global', () => {
  const { module } = bareSupport('clone');
  const copy = module.clonePlain({ a: [1, -0, 'x'], b: Uint8Array.of(9) });
  assert.ok(Object.is(copy.a[1], -0));
  assert.deepEqual([...copy.b], [9]);
  assert.throws(() => module.clonePlain({ a: undefined }), { code: 'SUPPORT_NOT_PLAIN_DATA' });
});
