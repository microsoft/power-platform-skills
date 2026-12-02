'use strict';
// The inputs that pin what the command line's engine admits, and what the operation is handed, for engine-admission-pins.test.js.
// The cases are SOURCE TEXT, evaluated in the realm a proof runs in (Node's own, or a bare V8 context), so each value is made of
// that realm's objects, as a request read from a file or built by the command line would be. `foreign(text)` evaluates text in
// another realm, for the cases that cross one.
//
// Each case is [label, make], `make()` building a fresh value: a proof that mutates its value after the call gets one of its own.

const CASES_SOURCE = `(function (foreign) {
  'use strict';
  const counter = { reads: 0 };
  const accessorObject = () => { const o = { a: 1 }; Object.defineProperty(o, 'b', { get() { counter.reads += 1; return 2; }, enumerable: true }); return o; };
  const accessorList = () => { const l = [1, 2]; Object.defineProperty(l, 1, { get() { counter.reads += 1; return 2; }, enumerable: true }); return l; };
  const deep = (n) => { let v = 0; for (let i = 0; i < n; i += 1) v = i % 2 ? [v] : { v }; return v; };
  class Thing { constructor() { this.a = 1; } }
  class List extends Array {}
  const cases = [
    ['plain nested data', () => ({ a: 1, b: [1, 'x', null, true, { c: [] }], s: 'text' })],
    ['an undefined property', () => ({ a: undefined, b: 1 })],
    ['an undefined list entry', () => [1, undefined]],
    ['a list hole', () => [1, , 3]],
    ['NaN, the infinities and -0', () => ({ n: NaN, i: Infinity, m: -Infinity, z: -0 })],
    ['a Date', () => ({ d: new Date(0) })],
    ['a Uint8Array', () => ({ u: new Uint8Array([1, 2]) })],
    ['an Int32Array', () => ({ u: new Int32Array(2) })],
    ['an accessor property', accessorObject],
    ['a list with an accessor entry', accessorList],
    ['a non-enumerable property', () => Object.defineProperty({ a: 1 }, 'h', { value: 2, enumerable: false })],
    ['a symbol key', () => ({ a: 1, [Symbol('k')]: 2 })],
    ['an own "__proto__" key', () => JSON.parse('{"a":1,"__proto__":{"x":1}}')],
    ['an object with no prototype', () => Object.assign(Object.create(null), { a: 1, b: { c: 2 } })],
    ['a deeply frozen value', () => Object.freeze({ a: Object.freeze([1, Object.freeze({ b: 2 })]) })],
    ['an object that contains itself', () => { const o = { a: { b: 1 } }; o.a.self = o; return o; }],
    ['a list that contains itself', () => { const l = [1]; l.push({ back: l }); return l; }],
    ['one value reached twice', () => { const shared = { x: 1 }; return { a: shared, b: [shared] }; }],
    ['a Set', () => ({ s: new Set(['x']) })],
    ['a Map', () => ({ m: new Map([['k', 1]]) })],
    ['a class instance', () => ({ t: new Thing() })],
    ['an Array subclass', () => ({ l: List.from([1, 2]) })],
    ['an object of another realm', () => ({ o: foreign('({ a: 1, b: [2] })') })],
    ['a list of another realm', () => ({ l: foreign('[1, { a: 2 }]') })],
    ['a Map whose prototype was replaced', () => ({ m: Object.setPrototypeOf(new Map([['k', 1]]), Object.prototype) })],
    ['a Date whose prototype was replaced', () => ({ d: Object.setPrototypeOf(new Date(0), Object.prototype) })],
    ['a list with a named key', () => Object.assign([1, 2], { named: 3 })],
    ['a proxy of plain data', () => ({ p: new Proxy({ a: 1, b: [2] }, {}) })],
    ['a proxy whose ownKeys trap throws', () => ({ p: new Proxy({ a: 1 }, { ownKeys() { throw new Error('trap'); } }) })],
    ['a function', () => ({ f() {} })],
    ['a BigInt', () => ({ b: 1n })],
    ['a symbol value', () => ({ s: Symbol('v') })],
    ['an Error', () => ({ e: new Error('x') })],
    ['a non-enumerable list index', () => Object.defineProperty([1, 2], 0, { value: 9, enumerable: false })],
    ['nesting 600 deep', () => deep(600)],
    ['a wide list', () => Array.from({ length: 5000 }, (_, i) => ({ i, t: 'row' + i }))],
  ];
  return { cases, counter };
})`;

// A value as text that tells apart what JSON would merge: each object's prototype (Object, null, Array, other), -0, NaN, a hole,
// undefined, and whether it is frozen. `realm` names the prototypes that read as Object and Array (a bare V8 context has its own).
function describeValue(value, realm = { object: Object.prototype, array: Array.prototype }, seen = new Set()) {
  if (value === undefined) return 'undefined';
  if (typeof value === 'number') return Object.is(value, -0) ? '-0' : String(value);
  if (value === null || typeof value !== 'object') return `${typeof value}:${String(value)}`;
  if (seen.has(value)) return '<cycle>';
  seen.add(value);
  const proto = Object.getPrototypeOf(value);
  const kind = value instanceof Set ? 'Set' : value instanceof Map ? 'Map'
    : proto === null ? 'null' : proto === realm.object ? 'Object' : proto === realm.array ? 'Array' : 'other';
  const frozen = Object.isFrozen(value) ? '!' : '';
  let body;
  if (kind === 'Set') body = [...value].map((v) => describeValue(v, realm, seen)).join(',');
  else if (kind === 'Map') body = [...value].map(([k, v]) => `${describeValue(k, realm, seen)}=>${describeValue(v, realm, seen)}`).join(',');
  else body = Reflect.ownKeys(value).filter((k) => !(Array.isArray(value) && k === 'length'))
    .map((k) => `${String(k)}:${Object.prototype.hasOwnProperty.call(value, k) ? describeValue(value[k], realm, seen) : '<hole>'}`).join(',');
  seen.delete(value);
  return `${kind}${frozen}{${body}}`;
}

module.exports = { CASES_SOURCE, describeValue };
