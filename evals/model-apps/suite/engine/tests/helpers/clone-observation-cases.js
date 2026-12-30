'use strict';
// The cases helpers/clone-observations.js observes engine/support/clone.js over: every refusal and every edge the module states
// (its header), hostile values read through Proxies and getters whose every step is logged, prototypes and globals planted for one
// case, the depth and node bounds at, under and over each limit, and the shared callers' own option shapes and routes (snapshot.js,
// native-views.js, the read-only session). Each `make` builds its value afresh; nothing here is shared between two observations.

const PLUGIN = '../../../../../../plugins/model-apps/engine';
const READ_BOUND = Object.freeze({ maxDepth: 1000, maxNodes: 5_000_000, ownRealm: true, nullPrototype: false });
const OPTIONS_BOUND = Object.freeze({ maxDepth: 8, maxNodes: 10_000, bytes: false, freeze: true, ownRealm: true });

function pluginModules() {
  return {
    ...require(`${PLUGIN}/support/clone.js`),
    ...require(`${PLUGIN}/snapshot.js`),
    ownedSuccess: require(`${PLUGIN}/native-views.js`).ownedSuccess,
    ...require(`${PLUGIN}/transport/read-only-session.js`),
  };
}

const nested = (depth) => {
  let value = [];
  for (let i = 1; i < depth; i += 1) value = [value];
  return value;
};
// A flat list of `nodes - 1` numbers: the list and its entries are `nodes` values.
const flat = (nodes) => new Array(nodes - 1).fill(7);
const plain = (value, options) => ({ value, options });
const cases = [];
const add = (name, make, extra = {}) => {
  if (cases.some((kase) => kase.name === name)) throw new Error(`two cases are named ${name}`);
  cases.push({ name, make, ...extra });
};

// Refused: what the header lists, in an object, in a list and at the top.
add('undefined at the top', () => plain(undefined));
add('undefined in an object', () => plain({ a: 1, b: undefined }));
add('undefined in a list', () => plain([1, undefined]));
add('a function', () => plain({ f() {} }));
add('a symbol', () => plain([Symbol('s')]));
add('a BigInt value', () => plain({ n: 1n }));
add('an accessor, never run', (ctx) => plain(Object.defineProperty({ a: 1 }, 'b', { enumerable: true, get: ctx.getter('b', 2) })));
add('an accessor index, never run', (ctx) => plain(Object.defineProperty([1, 2], '1', { enumerable: true, get: ctx.getter('1', 2) })));
add('a non-enumerable property', () => plain(Object.defineProperty({ a: 1 }, 'hidden', { value: 2 })));
add('a symbol key', () => plain({ a: 1, [Symbol('k')]: 2 }));
add('a hole', () => plain([1, , 3])); // eslint-disable-line no-sparse-arrays
add('a list with another property', () => plain(Object.assign([1], { extra: 2 })));
add('a sparse list read as an object', () => plain({ rows: Object.assign(new Array(3), { 1: 'x' }) }));
add('an Array subclass', () => plain({ rows: class Rows extends Array {}.from([1]) }));
add('a list whose prototype is another list', () => plain(Object.setPrototypeOf([1], Object.create(Array.prototype))));
add('a custom prototype', (ctx) => plain(Object.create(ctx.named('custom', { client: 1 }))));
add('a look-alike Object.prototype', (ctx) => {
  const lookalike = ctx.named('lookalike', Object.create(null));
  function Fake() {}
  lookalike.constructor = Fake;
  Fake.prototype = lookalike;
  return plain(Object.create(lookalike));
});
add('a class instance', () => plain(new (class Thing { constructor() { this.a = 1; } })()));
add('no prototype under nullPrototype: false', () => plain({ a: Object.create(null) }, READ_BOUND));
add('another realm under ownRealm', () => plain(realmValue('{"a":[1,{"b":2}]}'), { ownRealm: true }));
add('another realm\'s list under ownRealm', () => plain({ rows: realmValue('[1]') }, { ownRealm: true }));
for (const [what, make] of [
  ['Date', () => new Date(0)], ['Map', () => new Map([[1, 2]])], ['Set', () => new Set([1])], ['RegExp', () => /x/g], ['WeakMap', () => new WeakMap()],
  ['WeakSet', () => new WeakSet()], ['Number', () => Object(1)], ['String', () => Object('s')], ['Boolean', () => Object(true)],
  ['Symbol', () => Object(Symbol('s'))], ['BigInt', () => Object(1n)], ['ArrayBuffer', () => new ArrayBuffer(2)], ['DataView', () => new DataView(new ArrayBuffer(2))],
  ['Uint16Array', () => new Uint16Array(2)], ['Error', () => new Error('e')], ['arguments', function args() { return arguments; }], // eslint-disable-line prefer-rest-params
]) {
  add(`a ${what}`, () => plain({ v: make() }));
  add(`a ${what} made to look plain`, () => plain({ v: Object.setPrototypeOf(make(), Object.prototype) }));
  add(`a ${what} with no prototype`, () => plain([Object.setPrototypeOf(make(), null)]));
}
add('a Proxy of a Map made to look plain (no slot to find)', (ctx) => plain({ v: ctx.spy('P', Object.setPrototypeOf(new Map(), Object.prototype)) }));
add('a spoofed brand: constructor and tag as own data', () => plain({ constructor: 'Map', size: 1, toString: 'x' }));
add('detached bytes', () => {
  const bytes = new Uint8Array([1, 2]);
  structuredClone(bytes.buffer, { transfer: [bytes.buffer] });
  return plain({ bytes });
});
add('bytes under bytes: false', () => plain({ bytes: new Uint8Array([1]) }, { bytes: false }));
add('another realm\'s bytes under ownRealm', () => plain({ bytes: vmBytes() }, { ownRealm: true }));
for (const [label, options] of [
  ['maxDepth 0', { maxDepth: 0 }], ['maxDepth 1.5', { maxDepth: 1.5 }], ['maxDepth over the limit', { maxDepth: 100001 }], ['maxDepth as text', { maxDepth: '3' }],
  ['maxNodes 0', { maxNodes: 0 }], ['maxNodes -1', { maxNodes: -1 }], ['maxNodes 1.5', { maxNodes: 1.5 }], ['maxNodes NaN', { maxNodes: NaN }],
  ['bytes as text', { bytes: 'yes' }], ['freeze 1', { freeze: 1 }], ['ownRealm null', { ownRealm: null }], ['nullPrototype 0', { nullPrototype: 0 }], ['adopt as text', { adopt: 'y' }],
  ['adopt without freeze', { adopt: true, bytes: false }], ['adopt with bytes', { adopt: true, freeze: true }], ['unread not a function', { unread: 1 }],
  ['made not a WeakSet', { made: new Set() }], ['parsed not a WeakSet', { parsed: {} }],
]) add(`invalid option: ${label}`, () => plain({ a: 1 }, options));
add('invalid option: parsed as an own accessor, never run', (ctx) => plain({ a: 1 }, Object.defineProperty({}, 'parsed', { enumerable: true, get: ctx.getter('parsed', new WeakSet()) })));
add('an inherited parsed names nothing', (ctx) => plain({ a: 1 }, Object.create({ parsed: ctx.weakSet('inherited') })));

// Kept: the edges a JSON round trip would change, aliases, bytes, freeze, adopt, made and parsed.
add('numbers JSON would change', () => plain([-0, NaN, Infinity, -Infinity, 1e308, 2 ** 53 + 1, 5e-324, 0]));
add('reserved keys, defined never assigned', () => plain(JSON.parse('{"__proto__":{"a":1},"constructor":1,"toString":2,"hasOwnProperty":3,"":4}')));
add('a duplicate JSON key keeps its last value', () => plain(JSON.parse('{"a":1,"b":2,"a":3}')));
add('key order', () => plain({ b: 1, 2: 1, a: 1, 1: 1, '-1': 1, '01': 1, 4294967295: 1 }));
add('no prototype, kept', () => plain({ table: Object.assign(Object.create(null), { constructor: 1 }) }));
add('aliases become independent copies', (ctx) => {
  const shared = ctx.named('shared', { x: 1, list: [1] });
  return { value: { a: shared, b: shared, c: [shared, shared] }, mutate: () => { shared.x = 2; shared.list.push(2); } };
});
add('another realm\'s plain data, copied', () => plain(realmValue('{"a":[1,{"b":null}],"c":"d"}')));
add('viewed bytes', (ctx) => {
  const buffer = ctx.named('buffer', new ArrayBuffer(8));
  new Uint8Array(buffer).set([1, 2, 3, 4, 5, 6, 7, 8]);
  const view = new Uint8Array(buffer, 2, 3);
  return { value: { view, again: view }, mutate: () => { view[0] = 99; } };
});
add('a Buffer', () => plain([Buffer.from('abc')]));
add('another realm\'s bytes', () => plain({ bytes: vmBytes() }));
add('bytes at the top', () => plain(new Uint8Array([9])));
add('freeze', () => plain({ a: { b: [1, { c: 2 }] }, d: new Uint8Array([1]) }, { freeze: true }));
add('adopt: frozen in place', (ctx) => plain(ctx.named('input', { a: ctx.named('inner', { b: [1] }) }), { adopt: true, freeze: true, bytes: false }));
add('adopt: a hole is still refused', () => plain({ a: [1, , 2] }, { adopt: true, freeze: true, bytes: false })); // eslint-disable-line no-sparse-arrays
add('adopt with made', (ctx) => plain(ctx.named('input', { a: ctx.named('inner', { b: 1 }), c: ctx.named('list', [ctx.named('row', {})]) }), { adopt: true, freeze: true, bytes: false, made: ctx.weakSet('made') }));
add('made: a frozen copy\'s top and members are recorded', (ctx) => plain({ a: { b: 1 }, c: [{}], d: new Uint8Array(1) }, { freeze: true, made: ctx.weakSet('made') }));
add('made: a copy of what was made skips the probes', (ctx, m) => {
  const made = ctx.weakSet('made');
  const first = m.clonePlain({ a: { b: { c: 1 } }, d: [{ e: 1 }] }, { freeze: true, made });
  ctx.named('first.a', first.a);
  return plain(first.a, { made });
});
add('made: a value not in the set is probed', (ctx) => plain({ a: { b: 1 } }, { made: ctx.weakSet('made') }));
add('parsed: marked objects skip the probes, one by one', (ctx, m) => {
  const parsed = ctx.weakSet('parsed');
  const value = m.markParsed(parsed, JSON.parse('{"rows":[{"a":1},{"b":{"c":[1,{"d":2}]}}],"n":null}'));
  ctx.named('rows[0]', value.rows[0]);
  value.rows.push(Object.setPrototypeOf(new Map(), Object.prototype));
  return plain(value, { ...READ_BOUND, parsed });
});
add('parsed: a member put in after the parse is probed', (ctx, m) => {
  const parsed = ctx.weakSet('parsed');
  const value = m.markParsed(parsed, JSON.parse('{"a":{"b":1}}'));
  value.a = Object.setPrototypeOf(new Date(0), Object.prototype);
  return plain(value, { parsed });
});
add('parsed: an inherited tag still refuses a parsed object', (ctx, m) => {
  const parsed = ctx.weakSet('parsed');
  const value = m.markParsed(parsed, JSON.parse('{"a":1}'));
  // On the parsed object's own prototype, so the tag decision a parse mark does not skip reads it.
  ctx.plant(Object.prototype, Symbol.toStringTag, { get: ctx.getter('tag', 'Date') });
  return plain(value, { parsed, freeze: true });
});

// Read through Proxies: every trap logged in order; a trap that throws, or answers differently the second time.
add('a Proxy object, every trap in order', (ctx) => plain({ outer: ctx.spy('P', { a: 1, b: [2], c: { d: 3 } }) }, { unread: ctx.unread }));
add('a Proxy list, every trap in order', (ctx) => plain(ctx.spy('L', [1, { a: 2 }, [3]]), { unread: ctx.unread }));
add('a Proxy under the read bound', (ctx) => plain([ctx.spy('P', { a: 1 }), ctx.spy('L', [1])], READ_BOUND));
for (const trap of ['getPrototypeOf', 'ownKeys', 'getOwnPropertyDescriptor', 'get']) {
  for (const unread of [true, false]) {
    add(`a ${trap} trap that throws${unread ? ', told to unread' : ''}`, (ctx) => {
      const target = trap === 'get' ? [1, 2] : { a: 1, b: 2 };
      return plain({ first: 1, p: ctx.spy('P', target, { [trap]: () => ctx.fail(`${trap} failed`) }) }, unread ? { unread: ctx.unread } : undefined);
    });
  }
}
add('a trap that throws on its second call', (ctx) => plain([ctx.spy('P', { a: 1, b: 2 }, { getOwnPropertyDescriptor: (n, t, k) => (n === 2 ? ctx.fail('second') : Reflect.getOwnPropertyDescriptor(t, k)) })], { unread: ctx.unread }));
add('a Proxy whose keys change', (ctx) => plain({ p: ctx.spy('P', { a: 1 }, { ownKeys: (n) => (n === 1 ? ['a'] : ['a', 'b']) }) }));
add('a Proxy answering a key it does not have', (ctx) => plain({ p: ctx.spy('P', { a: 1 }, { ownKeys: () => ['a', 'ghost'], getOwnPropertyDescriptor: (n, t, k) => (k === 'ghost' ? undefined : Reflect.getOwnPropertyDescriptor(t, k)) }) }));
add('a Proxy answering an accessor', (ctx) => plain({ p: ctx.spy('P', { a: 1 }, { getOwnPropertyDescriptor: (n, t, k) => ({ get: ctx.getter('a', 1), enumerable: true, configurable: true }) }) }));
add('a Proxy hiding its prototype', (ctx) => plain({ p: ctx.spy('P', new Date(0), { getPrototypeOf: () => Object.prototype }) }));
add('a Proxy of a list claiming another length', (ctx) => plain(ctx.spy('L', [1, 2], { get: (n, t, k, r) => (k === 'length' ? 3 : Reflect.get(t, k, r)) })));
add('a revoked Proxy', () => {
  const { proxy, revoke } = Proxy.revocable({}, {});
  revoke();
  return plain({ p: proxy });
});
add('a Proxy met twice: two copies, read twice', (ctx) => {
  const p = ctx.spy('P', { a: 1 });
  return plain({ x: p, y: [p] });
});
add('a cycle through a Proxy', (ctx) => {
  const target = { a: 1 };
  const p = ctx.spy('P', target);
  target.self = p;
  return plain({ p }, { unread: ctx.unread });
});
add('a cycle', () => {
  const a = { b: { c: [] } };
  a.b.c.push(a.b);
  return plain(a);
});
add('a value met twice is no cycle', () => {
  const leaf = [1];
  return plain([leaf, [leaf, { leaf }]]);
});

// Planted on a prototype or a global for one case: Object.prototype, Array.prototype and the globals the copy calls.
add('Object.prototype.value planted', (ctx) => {
  ctx.plant(Object.prototype, 'value', { writable: true, value: 'planted' });
  return plain(Object.defineProperty({ a: 1 }, 'b', { enumerable: true, get: ctx.getter('b', 2) }));
});
add('Object.prototype.enumerable planted', (ctx) => {
  ctx.plant(Object.prototype, 'enumerable', { writable: true, value: true });
  return plain(Object.defineProperty({ a: 1 }, 'hidden', { value: 2 }));
});
add('Object.prototype.get planted: no key can be defined', (ctx) => {
  ctx.plant(Object.prototype, 'get', { writable: true, value: function planted() { return 1; } });
  return plain({ a: 1, b: [2] });
});
add('Object.prototype.set as a getter that sees each descriptor', (ctx) => {
  ctx.plant(Object.prototype, 'set', { get() { ctx.note(`set read on ${shapeOf(this)}`); return undefined; } });
  return plain({ a: 1, b: 2 });
});
add('Object.prototype.writable planted false', (ctx) => {
  ctx.plant(Object.prototype, 'writable', { writable: true, value: false });
  return plain({ a: { b: 1 } }, { freeze: true });
});
add('an inherited tag of Date on Object.prototype', (ctx) => {
  ctx.plant(Object.prototype, Symbol.toStringTag, { get: ctx.getter('tag', 'Date') });
  return plain({ a: [1] });
});
add('Array.prototype index accessors', (ctx) => {
  ctx.plant(Array.prototype, '0', { get: ctx.getter('Array.prototype[0]', 'from the prototype'), set(v) { ctx.note(`set Array.prototype[0] ${shapeOf(v)}`); } });
  return plain({ rows: [1, 2] });
});
add('Array.prototype iterator replaced', (ctx) => {
  const real = Array.prototype[Symbol.iterator];
  ctx.plant(Array.prototype, Symbol.iterator, { writable: true, value: function iterator() { ctx.note(`iterate ${this.length}`); return Reflect.apply(real, this, []); } });
  return plain({ a: { b: [1] } });
});
add('Array.prototype.some replaced', (ctx) => {
  ctx.wrap(Array.prototype, 'some', 'some');
  return plain({ a: { b: 1 } });
});
add('Array.prototype push and pop replaced', (ctx) => {
  ctx.wrap(Array.prototype, 'push', 'push');
  ctx.wrap(Array.prototype, 'pop', 'pop');
  return plain({ a: [1, { b: 2 }] });
});
add('WeakSet methods replaced', (ctx, m) => {
  const parsed = ctx.weakSet('parsed');
  const value = m.markParsed(parsed, JSON.parse('{"a":{"b":1}}'));
  ctx.wrap(WeakSet.prototype, 'has', 'WeakSet.has');
  ctx.wrap(WeakSet.prototype, 'add', 'WeakSet.add');
  return plain(value, { parsed, freeze: true, made: ctx.weakSet('made') });
});
add('the globals the copy calls, replaced', (ctx) => {
  for (const [owner, key, label] of [[Object, 'getOwnPropertyDescriptor', 'gOPD'], [Object, 'getPrototypeOf', 'getPrototypeOf'], [Reflect, 'ownKeys', 'ownKeys'],
    [Array, 'isArray', 'isArray'], [Object, 'hasOwn', 'hasOwn'], [Object, 'defineProperty', 'defineProperty'], [Object, 'freeze', 'freeze'], [Object, 'create', 'create'], [Object, 'keys', 'keys']]) {
    ctx.wrap(owner, key, label);
  }
  return plain({ a: [1, { b: null }], c: Object.create(null) }, { freeze: true, made: ctx.weakSet('made') });
});

// The bounds, at, under and over each limit.
for (const depth of [999, 1000, 1001]) add(`depth ${depth} under the read bound`, () => plain(nested(depth), READ_BOUND), { big: true });
for (const depth of [63, 64, 65]) add(`depth ${depth} under the default bound`, () => plain(nested(depth)), { big: true });
for (const depth of [2, 3, 4]) add(`depth ${depth} under maxDepth 3`, () => plain(nested(depth), { maxDepth: 3 }));
add('depth 5000 under maxNodes alone', () => plain(nested(5000), { maxNodes: 5000 }), { big: true });
add('depth 5000 over maxNodes alone', () => plain(nested(5000), { maxNodes: 4999 }), { big: true });
add('maxNodes 3: three values', () => plain([1, 2], { maxNodes: 3 }));
add('maxNodes 3: four values', () => plain([1, [2]], { maxNodes: 3 }));
for (const nodes of [9_999, 10_000, 10_001]) add(`${nodes} values under maxNodes 10000`, () => plain(flat(nodes), { maxNodes: 10_000 }), { big: true });
for (const nodes of [4_999_999, 5_000_000, 5_000_001]) add(`${nodes} values under the read bound`, () => plain(flat(nodes), READ_BOUND), { big: true });

// The shared callers' option shapes and routes.
add('the read session\'s options bound', () => plain({ a: [1, { b: 'c' }] }, OPTIONS_BOUND));
add('the read session\'s options bound: too deep', () => plain(nested(9), OPTIONS_BOUND));
add('build-operations: freeze', () => plain({ a: [1, { b: 2 }] }, { freeze: true }));
add('native-views: unread, a throwing trap', (ctx, m) => ({ value: { publication: { state: 'none' }, p: ctx.spy('P', {}, { ownKeys: () => ctx.fail('keys') }) } }), { call: (made, m, ctx) => m.ownedSuccess(made.value, null, ctx.unread) });
add('native-views: a plain answer', () => ({ value: { publication: { state: 'none' }, rows: [{ a: 1 }] } }), { call: (made, m, ctx) => m.ownedSuccess(made.value, null, ctx.unread) });
add('snapshot: adopted input, then a mutable copy of a part', (ctx) => ({ value: ctx.named('input', { spec: { rows: [{ a: 1 }] }, n: 1 }) }), {
  call: (made, m) => {
    const taken = m.snapshot(made.value, { inputNodes: 100, inputDepth: 10 }, true);
    return { taken: taken.value, part: taken.copy(taken.value.spec) };
  },
});
add('snapshot: refused over its node bound', () => ({ value: { rows: [1, 2, 3] } }), { call: (made, m) => m.snapshot(made.value, { inputNodes: 3, inputDepth: null }) });
add('snapshot: a copy', () => ({ value: { a: [1, { b: 2 }] } }), { call: (made, m) => m.copy(made.value) });

// Through the read-only session: a page with its mark, a refusal, bytes, a refused Proxy.
for (const [name, answer, member] of [
  ['session: a page keeps its mark', () => Object.defineProperty([{ id: 1 }, { id: 2 }], 'hasMore', { value: true, enumerable: false }), 'queryRecords'],
  ['session: depth 1001 is refused', () => nested(1001), 'getSolution'],
  ['session: depth 1000 is handed over', () => nested(1000), 'getSolution'],
  ['session: no prototype is refused', () => ({ a: Object.create(null) }), 'getSolution'],
  ['session: a Proxy whose trap throws is refused', () => new Proxy({}, { ownKeys: () => { throw new Error('trap'); } }), 'getSolution'],
]) {
  add(name, () => ({ value: answer() }), {
    async: true,
    call: async (made, m) => {
      const sdk = sessionSdk(m, member, made.value);
      const { facade } = m.readOnlyFacade(sdk, { makeError: (code, message) => Object.assign(new Error(message), { code }) });
      try {
        const got = await facade[member]('x');
        return describeLater(got);
      } catch (error) {
        return { refused: error.code, message: error.message };
      }
    },
  });
}

function sessionSdk(m, member, answer) {
  const httpClient = { get: async () => ({}) };
  const dataverse = { get: async () => ({}), getAbsolute: async () => ({}), apiUrl: (p) => p, post: async () => {}, postBatch: async () => {}, httpClient };
  const sdk = { dataverse, withTransport: () => sdk, dispose: () => {}, initWorkspace: async () => {}, pushArtifact: async () => {}, httpClient };
  for (const name of m.READ_MODEL_APP_SURFACE.members) sdk[name] = async () => name;
  sdk[member] = async () => answer;
  return sdk;
}
// A session answer is described by the observer like any result; a page's mark is a non-enumerable own key, so it shows there.
const describeLater = (value) => value;
function shapeOf(value) {
  if (value === null || typeof value !== 'object') return typeof value;
  return `${Array.isArray(value) ? 'array' : 'object'}{${Object.keys(value).join(',')}}`;
}
function realmValue(text) {
  return require('./clone-observations.js').realm.make(text);
}
function vmBytes() {
  const { realm } = require('./clone-observations.js');
  return new realm.Uint8Array([4, 5]);
}

module.exports = { CASES: Object.freeze(cases), pluginModules, READ_BOUND };
