'use strict'; // @test area=engine-core layer=unit kind=behaviour
// engine/support/canonical-equal.js equalsCanonical against what it replaces, node:util isDeepStrictEqual, over the canonical values the
// reviewed operation catalogue compares with (each descriptor and each four-key wire binding) and a corpus of odd inputs at every place
// in them: a structural copy, a copy from another realm, an extra key (enumerable or not, string or symbol), a missing or altered value,
// another prototype, an object with a hidden internal slot under Object.prototype, a proxy, a getter, a hole. The two must give the same
// answer to each, and the corpus must hold both answers. The catalogue itself (engine/contract/dataverse-operations.js) is then held to
// the decisions isDeepStrictEqual gave it, on the same corpus.
//
// Two shapes get a different answer from different Node versions, so for them the expected answer is Node 20's, fixed (see
// canonical-equal.js): a prototype that is not the canonical's but has the same constructor (Node 22+ accepts), and a slotted object
// re-prototyped to Object.prototype with an own Symbol.toStringTag of 'Object' (Node 26 refuses). Every other input is asked of the
// running Node, so the CI matrix (Node 20 and 22) checks both.
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { isDeepStrictEqual } = require('node:util');

const { equalsCanonical } = require('../../../../../../plugins/model-apps/engine/support/canonical-equal.js');
const ops = require('../../../../../../plugins/model-apps/engine/contract/dataverse-operations.js');

const thaw = (value) => structuredClone(value);
const plainProto = (value) => Object.setPrototypeOf(value, Object.prototype);

// The odd values whose answer differs across Node versions, each with Node 20's answer as a function of the canonical part it replaces.
// Everything else in the input is a copy of the canonical, so that answer is the whole input's answer.
const NODE20_ANSWER = new WeakMap();
const fixed = (value, answer) => {
  NODE20_ANSWER.set(value, answer);
  return value;
};
const isEmptyPlain = (part) => part !== null && typeof part === 'object' && !Array.isArray(part) && Object.keys(part).length === 0;
function expectedAnswer({ input, odd, part }, canonical) {
  return NODE20_ANSWER.has(odd) ? NODE20_ANSWER.get(odd)(part) : isDeepStrictEqual(input, canonical);
}

// Values to put in place of a part of a canonical value: each is something isDeepStrictEqual might be thought to treat as plain data.
function oddValues(original) {
  const out = [
    thaw(original), JSON.parse(JSON.stringify(original)), vm.runInNewContext(`(${JSON.stringify(original)})`),
    undefined, null, 0, -0, NaN, '', 'true', true, false, 1, 1n, Symbol('s'), () => {},
    Object.create(null), [], {}, [undefined], new Array(1), Object.assign([], { extra: 1 }),
    plainProto(new Map()), plainProto(new Set()), plainProto(new WeakMap()), plainProto(new WeakSet()), plainProto(new Date(0)),
    plainProto(new ArrayBuffer(0)), plainProto(new Uint8Array(0)), plainProto(new DataView(new ArrayBuffer(0))),
    plainProto(Object(1)), plainProto(Object('')), plainProto(Object(true)), plainProto(Object(Symbol('s'))), plainProto(Object(1n)),
    plainProto(new Error('x')), plainProto(/x/), plainProto(Promise.resolve()), plainProto(function f() {}),
    (function args() { return arguments; })(), new (class Box {})(), Object.defineProperty({}, Symbol.toStringTag, { value: 'Object' }),
    Object.defineProperty({}, Symbol.toStringTag, { value: 'Other' }), new Proxy({}, {}), new Proxy([], {}),
    fixed(Object.defineProperty(plainProto(new Map()), Symbol.toStringTag, { value: 'Object' }), isEmptyPlain),
    fixed(Object.defineProperty(plainProto(new Date(0)), Symbol.toStringTag, { value: 'Object' }), isEmptyPlain),
  ];
  if (typeof SharedArrayBuffer === 'function') out.push(plainProto(new SharedArrayBuffer(0)));
  if (original !== null && typeof original === 'object') {
    const base = () => thaw(original);
    out.push(new Proxy(base(), {}));
    out.push(Object.assign(base(), { extra: 1 }));
    out.push(Object.defineProperty(base(), 'extra', { value: 1, enumerable: false }));
    out.push(Object.assign(base(), { [Symbol('s')]: 1 }));
    out.push(Object.defineProperty(base(), Symbol('s'), { value: 1, enumerable: false }));
    out.push(Object.defineProperty(base(), Symbol.toStringTag, { value: 'Object', enumerable: false }));
    out.push(Object.setPrototypeOf(base(), null));
    out.push(fixed(Object.setPrototypeOf(base(), Object.create(Object.prototype)), () => false));
    const keys = Object.keys(original);
    for (const key of keys) {
      const missing = base();
      delete missing[key];
      out.push(missing);
      const hidden = base();
      Object.defineProperty(hidden, key, { value: hidden[key], enumerable: false });
      out.push(hidden);
      const getter = base();
      const value = getter[key];
      Object.defineProperty(getter, key, { get: () => value, enumerable: true });
      out.push(getter);
    }
    if (Array.isArray(original)) out.push([...thaw(original), undefined], Object.setPrototypeOf(thaw(original), Object.prototype));
  }
  return out;
}

// Every input made by putting each odd value at each place (the root and each nested path) of `canonical`, with the odd value and the
// canonical part it replaced.
function corpus(canonical) {
  const inputs = [];
  const visit = (node, path) => {
    for (const odd of oddValues(node)) inputs.push({ input: path.length ? withAt(canonical, path, odd) : odd, odd, part: node });
    if (node !== null && typeof node === 'object') for (const key of Object.keys(node)) visit(node[key], [...path, key]);
  };
  visit(canonical, []);
  return inputs;
}
function withAt(canonical, path, value) {
  const root = thaw(canonical);
  let at = root;
  for (const key of path.slice(0, -1)) at = at[key];
  at[path[path.length - 1]] = value;
  return root;
}

const CANONICALS = [
  ...ops.getDataverseOperationCatalogue().operations,
  ...ops.getDataverseOperationCatalogue().operations.map((op) => ops.toActionBinding(op)),
  { a: 0, b: [1, null, 'x', true], c: { d: -0, e: NaN }, f: [] },
];

test('equalsCanonical answers what isDeepStrictEqual answers, on every odd input at every place of each canonical value', () => {
  const seen = { true: 0, false: 0 };
  for (const canonical of CANONICALS) {
    for (const entry of corpus(canonical)) {
      const expected = expectedAnswer(entry, canonical);
      assert.equal(equalsCanonical(entry.input, canonical), expected, `${JSON.stringify(canonical).slice(0, 60)} <- ${describe(entry.input)}`);
      seen[expected] += 1;
    }
  }
  assert.ok(seen.true > 20 && seen.false > 200, `the corpus holds both answers: ${JSON.stringify(seen)}`);
});

test('a getter that throws throws from both, and a revoked proxy is refused by both', () => {
  const canonical = { a: 1 };
  const throwing = Object.defineProperty({}, 'a', { get() { throw new Error('read'); }, enumerable: true });
  assert.throws(() => isDeepStrictEqual(throwing, canonical), /read/);
  assert.throws(() => equalsCanonical(throwing, canonical), /read/);
  const { proxy, revoke } = Proxy.revocable({ a: 1 }, {});
  revoke();
  assert.throws(() => isDeepStrictEqual(proxy, canonical), TypeError);
  assert.throws(() => equalsCanonical(proxy, canonical), TypeError);
});

// The catalogue's two structural judgments, each held to the decision isDeepStrictEqual made for it before the catalogue moved into the
// engine: a descriptor toActionBinding accepts, and a wire entry validateReviewedDataverseBinding accepts.
test('the catalogue accepts exactly the descriptors and wire entries isDeepStrictEqual calls equal to its own', () => {
  const seen = { accepted: 0, refused: 0 };
  for (const op of ops.getDataverseOperationCatalogue().operations) {
    const wire = ops.toActionBinding(op);
    for (const entry of corpus(op)) {
      const { input } = entry;
      const plainNamed = input !== null && typeof input === 'object' && !Array.isArray(input) && typeof input.name === 'string' && ops.getReviewedDataverseOperation(input.name);
      if (!plainNamed) continue;
      const expected = expectedAnswer(entry, op);
      let accepted;
      try {
        ops.toActionBinding(input);
        accepted = true;
      } catch (error) {
        assert.equal(error.code, 'invalid_operation_contract', describe(input));
        accepted = false;
      }
      assert.equal(accepted, expected, describe(input));
      seen[accepted ? 'accepted' : 'refused'] += 1;
    }
    for (const entry of corpus(wire)) {
      const { input } = entry;
      const plainNamed = input !== null && typeof input === 'object' && !Array.isArray(input) && typeof input.name === 'string' && ops.getReviewedDataverseOperation(input.name);
      if (!plainNamed) continue;
      assert.equal(ops.validateReviewedDataverseBinding(input).ok, expectedAnswer(entry, wire), describe(input));
    }
  }
  assert.ok(seen.accepted > 5 && seen.refused > 50, `the corpus holds both decisions: ${JSON.stringify(seen)}`);
});

function describe(value) {
  try {
    return `${Object.prototype.toString.call(value)} ${JSON.stringify(value, (k, v) => (typeof v === 'bigint' ? `${v}n` : v))}`.slice(0, 200);
  } catch {
    return Object.prototype.toString.call(value);
  }
}
