'use strict';
// Hands a port made in a hosted realm (helpers/hosted-realm.js) to a Node-realm test as if it were made here, so the SAME
// conformance modules the Node adapters pass (engine/tests/port-conformance/) can judge it unchanged — and hands the test's
// values to the realm WITHOUT any Node object reaching code there. The conformance modules compare answers with
// assert.deepStrictEqual, which also compares prototypes: a `{ kind: 'busy' }` made in the realm has the realm's
// Object.prototype, and a realm TypeError is not `instanceof TypeError` here.
//
// Unlike helpers/realm-bridge.js (a live Proxy membrane whose objects keep the far realm's prototypes, which is what the
// strict SDK checks need), this one COPIES data and WRAPS functions, in both directions:
//   - primitives cross as themselves (a symbol too: `Symbol.for` marks are one per isolate, so a mark stays the mark);
//   - bytes (any Uint8Array) as a copy;
//   - an array or plain object as a copy, its own string AND symbol keys, a null prototype kept null, frozen if the original was;
//   - an error as an error of the receiving realm's class of the same name, its message and own fields (symbol keys too) copied;
//   - a promise as a promise of the receiving realm that settles with the copied answer;
//   - a function as a wrapper whose `this` and arguments cross the other way and whose result (or throw) crosses back.
// Toward the realm, every value is BUILT by realm code (MAKER, evaluated in the realm): a test callback becomes a realm function
// that calls the test through a closure the realm's code cannot read, and returns or throws a realm copy of the answer. A Node
// value of any other kind (a Map, a Date, a class instance) is refused with a TypeError rather than handed over raw.
// Identity is kept both ways: the copy of a value crosses back as the original (a lease handle handed back to `borrow`, say),
// and the same original always gives the same copy. A copy is a snapshot: a later change to the original is not seen.

const MAKER = `(function () {
  'use strict';
  const then = Promise.prototype.then;
  const apply = Reflect.apply;
  const ERRORS = { Error, TypeError, RangeError, SyntaxError, ReferenceError, EvalError, URIError };
  return Object.freeze({
    object: function object(nullProto) { return nullProto ? Object.create(null) : {}; },
    array: function array() { return []; },
    bytes: function bytes(n) { return new Uint8Array(n); },
    freeze: function freeze(o) { return Object.freeze(o); },
    error: function error(name, message) {
      const Make = Object.prototype.hasOwnProperty.call(ERRORS, name) ? ERRORS[name] : Error;
      const made = new Make(message);
      if (made.name !== name) Object.defineProperty(made, 'name', { value: name, writable: true, configurable: true });
      return made;
    },
    deferred: function deferred() {
      let resolve;
      let reject;
      const promise = new Promise((ok, no) => { resolve = ok; reject = no; });
      return { promise, resolve, reject };
    },
    // \`call(self, args)\` is the test's; it answers through \`settle\` with what the wrapper returns or throws.
    wrap: function wrap(call) {
      return function wrapped(...args) {
        const box = { threw: false, value: undefined };
        call(this, args, function settle(threw, value) { box.threw = threw; box.value = value; });
        if (box.threw) throw box.value;
        return box.value;
      };
    },
    // The intrinsic then, captured before any code under test ran, with realm callbacks around the test's.
    observe: function observe(promise, ok, no) {
      apply(then, promise, [function fulfilled(value) { ok(value); }, function rejected(reason) { no(reason); }]);
    },
  });
})()`;

const tagOf = (value) => Object.prototype.toString.call(value);
// Enumerable string keys, and every symbol key: a mark (a `Symbol.for` brand an engine module stamps) is often non-enumerable.
const ownKeys = (value) => Reflect.ownKeys(value).filter((key) => typeof key === 'symbol' || Object.prototype.propertyIsEnumerable.call(value, key));

/** @param {{ realm: { evaluate: Function } }} options  the strict realm (helpers/strict-realm.js) the ports were made in */
function createRealmCopy({ realm }) {
  const make = realm.evaluate(MAKER, { filename: 'realm-copy-maker.js', owner: 'harness' });
  const hostOf = new WeakMap(); // realm original → its host copy
  const bareOf = new WeakMap(); // host copy → its realm original
  const wrappedOf = new WeakMap(); // host function → the realm wrapper handed to realm code

  function remember(original, copy) {
    hostOf.set(original, copy);
    bareOf.set(copy, original);
    return copy;
  }

  function copyFields(from, to, cross) {
    for (const key of ownKeys(from)) to[key] = cross(from[key]);
    return to;
  }

  function toHost(value) {
    if (value === null || (typeof value !== 'object' && typeof value !== 'function')) return value;
    if (bareOf.has(value)) return value; // already a host copy
    if (hostOf.has(value)) return hostOf.get(value);
    // A host value that went in and comes back is returned as itself: `instanceof Object` is true only of this realm's objects.
    if (value instanceof Object) return value;
    const tag = tagOf(value);
    if (tag === '[object Promise]') {
      return remember(value, new Promise((resolve, reject) => make.observe(value, (v) => resolve(toHost(v)), (e) => reject(toHost(e)))));
    }
    if (tag === '[object Error]') {
      const Make = typeof globalThis[value.name] === 'function' && /Error$/.test(value.name) ? globalThis[value.name] : Error;
      const copy = remember(value, new Make(value.message));
      if (copy.name !== value.name) Object.defineProperty(copy, 'name', { value: value.name, writable: true, configurable: true });
      return copyFields(value, copy, toHost);
    }
    if (tag === '[object Uint8Array]') return remember(value, new Uint8Array(value));
    if (typeof value === 'function') {
      const fn = value;
      return remember(value, function hosted(...args) {
        let answer;
        try {
          answer = Reflect.apply(fn, toBare(this), args.map(toBare));
        } catch (error) {
          throw toHost(error);
        }
        return toHost(answer);
      });
    }
    const copy = remember(value, Array.isArray(value) ? [] : Object.getPrototypeOf(value) === null ? Object.create(null) : {});
    copyFields(value, copy, toHost);
    if (Object.isFrozen(value)) Object.freeze(copy);
    return copy;
  }

  function toBare(value) {
    if (value === null || (typeof value !== 'object' && typeof value !== 'function')) return value;
    if (bareOf.has(value)) return bareOf.get(value);
    if (!(value instanceof Object) && Object.getPrototypeOf(value) !== null) return value; // the realm's own value
    if (typeof value === 'function') {
      if (!wrappedOf.has(value)) {
        const fn = value;
        wrappedOf.set(value, make.wrap((self, args, settle) => {
          let answer;
          try {
            answer = toBare(fn.apply(toHost(self), Array.from(args, toHost)));
          } catch (error) {
            settle(true, toBare(error));
            return;
          }
          settle(false, answer);
        }));
      }
      return wrappedOf.get(value);
    }
    const tag = tagOf(value);
    if (tag === '[object Uint8Array]') {
      const out = make.bytes(value.length);
      for (let i = 0; i < value.length; i += 1) out[i] = value[i];
      return out;
    }
    if (tag === '[object Error]') return copyFields(value, make.error(String(value.name), String(value.message)), toBare);
    if (tag === '[object Promise]') {
      const settled = make.deferred();
      value.then((v) => settled.resolve(toBare(v)), (e) => settled.reject(toBare(e)));
      return settled.promise;
    }
    const proto = Object.getPrototypeOf(value);
    if (Array.isArray(value) || proto === Object.prototype || proto === null) {
      // A host options object may carry a host copy (a lease handle) or a callback: its fields cross, never the object.
      const out = copyFields(value, Array.isArray(value) ? make.array() : make.object(proto === null), toBare);
      return Object.isFrozen(value) ? make.freeze(out) : out;
    }
    throw new TypeError(`realm copy: a ${tag} cannot be handed to the realm (data, bytes, errors, promises and functions only)`);
  }

  return { toHost, toBare };
}

module.exports = { createRealmCopy };
