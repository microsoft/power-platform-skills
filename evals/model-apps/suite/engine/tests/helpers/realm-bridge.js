'use strict';
// A membrane between two realms, for strict check (b) (engine/tests/strict-sdk.test.js). The engine runs in a strict realm of
// its own (helpers/strict-realm.js, mode 'throw': no bootstrap, no code from text) and the SDK core in another that has what
// the core needs; every value that crosses into the engine's realm — from the SDK realm, or from the test (the HTTP client and
// the workspace storage a host passes in) — crosses through this bridge and never as the raw object.
//
// INWARD (outer → engine). A primitive crosses as itself. An object or a function crosses as a Proxy made IN the engine's
// realm over a target made there too (`{}`, `[]` or `function () {}`), whose traps act on the real value and send every answer
// back through the bridge — property values, prototypes, results, thrown errors. So the engine holds no object whose
// prototype chain leads to the SDK realm's or Node's `Function`. Two things never cross:
//   - a property named `constructor`, read or described (`x.constructor.constructor` is a realm's Function, which makes code
//     from text): refused in the engine's realm as kind 'codegen', attributed to the engine frame that asked;
//   - a code-making function reached any other way — Function and the async, generator and async generator function
//     constructors of the SDK realm and of Node, and Node's `eval`: it crosses as a function that refuses the same way.
// Bytes (a Uint8Array) cross as a copy, in both directions.
// OUTWARD (engine → outer). An engine object crosses as a Proxy in this (Node's) realm over it. A value that came inward crosses
// back as the original, and the reverse, so identity holds both ways: the engine's `err instanceof core.SdkError` and the
// test's `toOuter(err) instanceof sdk.SdkError` are both true of an error the SDK made.
//
// Frames of this file are skipped when the engine's realm attributes an event (realm.passThrough), so an event is blamed on
// the engine code that crossed; in the outer realm they are registered as owner 'bridge', so an outer-realm event the bridge
// itself caused (rather than the SDK's own code) fails the check instead of passing as the SDK's.
// What the bridge says nothing about: the outer side. Code there is the SDK's, with the reach the test gives it.
//
// SUPPORTED SURFACE — what the engine sees of a value from outside its realm (pinned by "the bridge keeps receivers, …" in
// strict-sdk.test.js; anything not listed here is unsupported until a test pins it):
//   primitives       cross as themselves (strings, numbers, booleans, bigints, symbols, undefined, null).
//   plain objects    a proxy; property reads, writes, `in`, deletion, own keys and descriptors act on the real object
//                    and bring each answer across. Identity is stable (the same object gives the same proxy) and is
//                    restored on the way back (`toOuter(toInner(x)) === x`). Its prototype, when it is Node's or an
//                    outer realm's Object.prototype, is answered as the engine realm's Object.prototype (so the engine's
//                    plain-data checks hold); inherited members are still read on the real object.
//   functions        a callable proxy. The receiver is kept: `o.f()` runs f with `this` the real `o`. Arguments and
//                    results cross (an engine callback is an outward proxy, so the SDK may call it, re-entrantly, at any
//                    time later); a function returned later is a proxy like any other. `new` works.
//   thrown values    cross like any value: a sync throw and a rejection both reach the engine as the proxy of the SDK's
//                    error, so `e instanceof sdk.SdkError` (a bridged class) holds and `toOuter(e)` is the original. An
//                    error the language raises while the bridge performs the operation on the real value (a revoked
//                    proxy's trap, say) is a value of that side too and crosses the same way, as a proxy. If bringing a
//                    value across itself fails — an answer, a descriptor's value, getter or setter (the fixed-target
//                    branch included), a thrown value, or, the other way, an argument, receiver, written or defined
//                    value, prototype or new.target — the realm that asked gets a TypeError of its own, 'realm bridge: …
//                    could not cross', never the raw failure.
//   iteration        works through the proxy (`[...sdkArray]`, a generator object's `next`).
//   Uint8Array       a FRESH COPY native to the receiving realm, made each time it is read: `instanceof Uint8Array` holds,
//                    identity does not, and writes to the copy do not reach the original. Recognized by its internal
//                    slots, never by code of the value's.
// NOT PRESERVED (brands and prototypes that do not cross):
//   Promise          a promise is a thenable proxy: `await` and `.then` work; `instanceof Promise` is false and the
//                    engine realm's Promise statics do not recognize it as theirs.
//   Error            `instanceof Error` is false for an SDK error (its prototype is the SDK realm's, behind a proxy).
//   Array            `Array.isArray` is true, and so is `instanceof Array`: a plain array's prototype is answered as the
//                    engine realm's Array.prototype, as a plain object's is. `constructor` answers the engine realm's Array
//                    (the species the engine's own built-ins ask for) and is not reported as an own property. The array's
//                    methods are still read on the real array, so `a.map(…)` returns an SDK array (a proxy).
//   other typed arrays, ArrayBuffer, DataView, Map, Set, Date, RegExp: plain proxies without their internal slots —
//                    `ArrayBuffer.isView`, `Map.prototype.get.call`, … reject them. Pass bytes as a Uint8Array.
//   freezing         an inward proxy cannot be frozen or made non-extensible (preventExtensions answers false), and it
//                    reports every property it does not mirror as configurable.
// Never crossing: a `constructor` read or described on a non-array (refused as 'codegen'), and a code maker reached any
// other way (refused when called).

const vm = require('node:vm');

const KIT_FILE = 'realm-bridge-kit.js';
const KIT = `(function () {
  'use strict';
  return {
    target: (kind) => (kind === 'function' ? function () {} : kind === 'array' ? [] : {}),
    proxy: (target, handler) => new Proxy(target, handler),
    Array,
    plainPrototypes: [Object.prototype, Array.prototype],
    bytes: (source) => new Uint8Array(source),
    error: ((E) => (message) => new E(message))(TypeError),
  };
})`;
// The code-making constructors of a realm, reached as every function's prototype's `constructor` (so the realm's global need
// not still have `Function`, and no global is read).
const MAKERS = `(function () {
  'use strict';
  const p = Reflect.getPrototypeOf;
  return [p(function () {}).constructor, p(async function () {}).constructor, p(function* () {}).constructor, p(async function* () {}).constructor];
})()`;

// Bytes are plain data: a Uint8Array (any realm's — by brand) crosses as a copy made in the receiving realm, so the engine's
// byte-level code works on a real Uint8Array of its own and the other side on one of its own. The brand and the bytes are
// read through the %TypedArray% intrinsics' getters, which check internal slots and run no code of the value's: a plain
// object's `Symbol.toStringTag` getter (which `Object.prototype.toString` would call), a proxy's traps and a hostile
// `constructor[Symbol.species]` (which `.slice()` would consult) are never invoked.
const TypedArrayProto = Object.getPrototypeOf(Uint8Array.prototype);
const intrinsic = (key) => Object.getOwnPropertyDescriptor(TypedArrayProto, key).get;
const [tagOf, bufferOf, offsetOf, lengthOf] = [Symbol.toStringTag, 'buffer', 'byteOffset', 'byteLength'].map(intrinsic);
const isBytes = (v) => Reflect.apply(tagOf, v, []) === 'Uint8Array';
const copyOf = (bytes) => Array.from(new Uint8Array(Reflect.apply(bufferOf, bytes, []), Reflect.apply(offsetOf, bytes, []), Reflect.apply(lengthOf, bytes, [])));
const isObject = (v) => (typeof v === 'object' && v !== null) || typeof v === 'function';
const kindOf = (v) => (typeof v === 'function' ? 'function' : Array.isArray(v) ? 'array' : 'object');
const NODE_KIT = vm.runInThisContext(KIT, { filename: KIT_FILE })();
// A realm's two plain-data prototypes, read in that realm (its global need not still have `Object` or `Array`).
const PLAIN_PROTOTYPES = '[Reflect.getPrototypeOf({}), Reflect.getPrototypeOf([])]';

/**
 * @param {{ inner: object, outer?: object[], marshalsPlainData?: boolean }} options  `inner`: the engine's realm (createStrictRealm,
 *   mode 'throw'); `outer`: the other realms whose values may cross (their code makers are refused, their frames of this file are
 *   'bridge'); `marshalsPlainData` (default true): whether an outer plain prototype is answered as the engine's own (below) — false
 *   models an UNMARSHALLED port, whose live foreign object the engine must see as foreign (a control that it is refused)
 * @returns {{ toInner: (value: unknown) => unknown, toOuter: (value: unknown) => unknown }}
 */
function createBridge({ inner, outer = [], marshalsPlainData = true }) {
  inner.passThrough(__filename);
  for (const realm of outer) realm.register(__filename, 'bridge');
  const innerKit = inner.evaluate(KIT, { filename: KIT_FILE, owner: 'bridge' })();
  const makers = new Set([...vm.runInThisContext(MAKERS), eval, ...outer.flatMap((realm) => [...vm.runInContext(MAKERS, realm.context)])]);
  // Plain data keeps its brand across: an outer realm's Object.prototype / Array.prototype is answered, to the engine, as
  // the engine realm's own. A host that marshals the SDK's answers hands the engine plain data of its own realm (the hosting
  // contract's realm rule), and the engine's readers check for exactly that (engine/transport/push-result-reading.js ownData
  // refuses an object whose prototype is not the engine's Object.prototype, or null) — so a membrane that answered the
  // outer prototype would make every typed SDK answer "not plain data". The mapping is of the prototype only: reads still
  // act on the real object, so an inherited member (`o.hasOwnProperty`, `a.map`) is still the outer realm's, crossed.
  const plainPrototype = new Map(!marshalsPlainData ? [] : [vm.runInThisContext(PLAIN_PROTOTYPES), ...outer.map((realm) => vm.runInContext(PLAIN_PROTOTYPES, realm.context))]
    .flatMap(([object, array]) => [[object, innerKit.plainPrototypes[0]], [array, innerKit.plainPrototypes[1]]]));

  const inward = new WeakMap(); // outer value → its engine-realm proxy
  const outward = new WeakMap(); // engine value → its outer proxy
  const original = new WeakMap(); // a proxy (either way) → the value it stands for

  function toInner(value) {
    if (!isObject(value)) return value;
    if (isBytes(value) && !original.has(value)) return innerKit.bytes(copyOf(value));
    if (original.has(value) && outward.get(original.get(value)) === value) return original.get(value);
    if (!inward.has(value)) {
      const kind = kindOf(value);
      let self = null;
      const traps = membrane(value, () => self, toInner, toOuter, { guarded: true, maker: makers.has(value) });
      self = innerKit.proxy(innerKit.target(kind), traps);
      inward.set(value, self);
      original.set(self, value);
    }
    return inward.get(value);
  }
  function toOuter(value) {
    if (!isObject(value)) return value;
    if (isBytes(value) && !original.has(value)) return new Uint8Array(copyOf(value));
    if (original.has(value) && inward.get(original.get(value)) === value) return original.get(value);
    if (!outward.has(value)) {
      let self = null;
      self = NODE_KIT.proxy(NODE_KIT.target(kindOf(value)), membrane(value, () => self, toOuter, toInner, { guarded: false, maker: false }));
      outward.set(value, self);
      original.set(self, value);
    }
    return outward.get(value);
  }

  // The traps of a proxy standing for `real`: `here` brings a value from real's side to the proxy's, `there` the reverse.
  // `guarded`: the proxy lives in the engine's realm, so `constructor` and code makers are refused.
  function membrane(real, self, here, there, { guarded, maker }) {
    // Bringing a value across can itself fail (a revoked proxy throws on Array.isArray). Such a failure is answered with an
    // error made in the receiving realm and nothing of the value: rethrowing it would hand the engine a raw error of this
    // realm, whose `.constructor.constructor` is Node's Function.
    const fail = (what) => (guarded ? innerKit : NODE_KIT).error(`realm bridge: ${what} could not cross`);
    // `bring` converts toward the proxy's side (answers: values, descriptors, thrown values), `send` toward the real
    // value's side (arguments, receivers, written values, prototypes). Every crossing a trap makes goes through one of the
    // two, and `send` runs before the operation, outside `across` / `plain`, so its failure is not mistaken for a value
    // the real side threw.
    const bring = (value, what) => { try { return here(value); } catch { throw fail(what); } };
    const send = (value, what) => { try { return there(value); } catch { throw fail(what); } };
    // The trap's argument list is a fresh array of the proxy's realm; copying it by index runs none of that realm's
    // (possibly replaced) iterator code inside the bridge.
    const sendAll = (args) => { const out = []; for (let i = 0; i < args.length; i += 1) out.push(send(args[i], 'an argument')); return out; };
    const across = (fn) => { let out; try { out = fn(); } catch (error) { throw bring(error, 'a thrown value'); } return bring(out, 'a value'); };
    const plain = (fn) => { try { return fn(); } catch (error) { throw bring(error, 'a thrown value'); } };
    const refused = (key) => guarded && key === 'constructor' && (inner.refuse('codegen', '.constructor of a value from outside the realm'), true);
    // An array's species: the engine realm's own built-ins read `constructor` of anything Array.isArray says is an array
    // (`map`, `slice`, `concat` …), and the answer the language gives for another realm's array is "an array of mine".
    // Array.isArray throws (a Node error) on a proxy revoked after it crossed; such a value is not known to be an array,
    // so its `constructor` is refused like any other.
    const isArray = (v) => { try { return Array.isArray(v); } catch { return false; } };
    const arraySpecies = (key) => guarded && key === 'constructor' && isArray(real);
    const receiver = (r) => (r === self() ? real : send(r, 'a receiver'));
    const pinned = (t, key) => { const d = Reflect.getOwnPropertyDescriptor(t, key); return d && !d.configurable ? d : null; };
    return {
      get(t, key, r) {
        if (arraySpecies(key)) return innerKit.Array;
        if (refused(key)) return undefined;
        const on = receiver(r);
        return across(() => Reflect.get(real, key, on));
      },
      set(t, key, value, r) {
        const v = send(value, 'a written value');
        const on = receiver(r);
        return plain(() => Reflect.set(real, key, v, on));
      },
      has(t, key) { return plain(() => Reflect.has(real, key)) || Boolean(pinned(t, key)); },
      deleteProperty(t, key) { return !pinned(t, key) && plain(() => Reflect.deleteProperty(real, key)); },
      ownKeys(t) {
        const keys = plain(() => [...Reflect.ownKeys(real)]);
        // A proxy must list its target's non-configurable keys (a function target's `prototype`, an array's `length`).
        for (const key of Reflect.ownKeys(t)) if (pinned(t, key) && !keys.includes(key)) keys.push(key);
        return keys;
      },
      getOwnPropertyDescriptor(t, key) {
        // An array's `constructor` is inherited, so it has no own descriptor; an array that does own one is refused like
        // any other `constructor` (its value could be anything, a code maker included).
        if (arraySpecies(key) && !plain(() => Reflect.getOwnPropertyDescriptor(real, key))) return undefined;
        if (refused(key)) return undefined;
        const d = plain(() => Reflect.getOwnPropertyDescriptor(real, key));
        const fixed = pinned(t, key);
        // A key non-configurable on the target is reported as the target has it (the proxy invariants), with the real value.
        if (fixed) return { ...fixed, ...(d && 'value' in d && fixed.writable ? { value: bring(d.value, 'a property value') } : {}) };
        if (!d) return undefined;
        const out = 'value' in d
          ? { value: bring(d.value, 'a property value'), writable: d.writable }
          : { get: bring(d.get, 'a getter'), set: bring(d.set, 'a setter') };
        return { ...out, enumerable: d.enumerable, configurable: true };
      },
      defineProperty(t, key, d) {
        const out = {};
        for (const f of ['value', 'get', 'set']) if (Object.hasOwn(d, f)) out[f] = send(d[f], `a descriptor's ${f}`);
        for (const f of ['writable', 'enumerable', 'configurable']) if (Object.hasOwn(d, f)) out[f] = d[f];
        return plain(() => Reflect.defineProperty(real, key, out)) && (d.configurable !== false || Reflect.defineProperty(t, key, d));
      },
      getPrototypeOf() {
        const proto = plain(() => Reflect.getPrototypeOf(real));
        return guarded && plainPrototype.has(proto) ? plainPrototype.get(proto) : bring(proto, 'a value');
      },
      setPrototypeOf(t, proto) { const p = send(proto, 'a prototype'); return plain(() => Reflect.setPrototypeOf(real, p)); },
      isExtensible(t) { return Reflect.isExtensible(t); },
      preventExtensions() { return false; },
      apply(t, self_, args) {
        if (maker) return inner.refuse('codegen', `${real.name || 'a code maker'} from outside the realm`);
        const on = send(self_, 'a receiver');
        const list = sendAll(args);
        return across(() => Reflect.apply(real, on, list));
      },
      construct(t, args, newTarget) {
        if (maker) { inner.refuse('codegen', `${real.name || 'a code maker'} from outside the realm`); return {}; }
        const list = sendAll(args);
        const target = newTarget === self() ? real : send(newTarget, 'new.target');
        return across(() => Reflect.construct(real, list, target));
      },
    };
  }

  return { toInner, toOuter };
}

module.exports = { createBridge };
