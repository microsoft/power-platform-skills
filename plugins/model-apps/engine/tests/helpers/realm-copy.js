'use strict';
// Hands a bare-V8 port (helpers/bare-vm.js) to a Node-realm test as if it were made here, so the SAME conformance modules the
// Node adapters pass (engine/tests/port-conformance/) can judge it unchanged. Those modules compare answers with
// assert.deepStrictEqual, which also compares prototypes: a `{ kind: 'busy' }` made in the bare context has the bare context's
// Object.prototype and is "not reference-equal" to one made here, and a bare TypeError is not `instanceof TypeError` here.
//
// Unlike helpers/realm-bridge.js (a live Proxy membrane whose objects keep the far realm's prototypes, which is what the
// strict SDK checks need), this one COPIES data and WRAPS functions:
//   - primitives cross as themselves; bytes (any Uint8Array) as a copy;
//   - an array or plain object as a copy in the receiving realm's terms, frozen if the original was;
//   - an error as an error of the receiving realm's class of the same name, its message and own enumerable fields copied;
//   - a promise as a promise of the receiving realm that settles with the copied answer;
//   - a function as a wrapper whose arguments cross the other way and whose result crosses back.
// Identity is kept both ways: the copy of a value crosses back as the original (a lease handle handed back to `borrow`, say),
// and the same original always gives the same copy. A copy is a snapshot: a later change to the original is not seen.
// Only the toward-bare direction leaves host values as they are (the bare code reads their fields): the engine's shape checks
// accept host Uint8Arrays and objects, which the conformance runs prove.

const tagOf = (value) => Object.prototype.toString.call(value);

function createRealmCopy() {
  const hostOf = new WeakMap(); // bare original → its host copy
  const bareOf = new WeakMap(); // host copy → its bare original
  const wrappedOf = new WeakMap(); // host function → the wrapper handed to bare code

  function remember(original, copy) {
    hostOf.set(original, copy);
    bareOf.set(copy, original);
    return copy;
  }

  function toHost(value) {
    if (value === null || (typeof value !== 'object' && typeof value !== 'function')) return value;
    if (bareOf.has(value)) return value; // already a host copy
    if (hostOf.has(value)) return hostOf.get(value);
    // A host value that went in and comes back (a lease body's answer, say) is returned as itself: `instanceof Object` is true
    // only of this realm's objects and functions.
    if (value instanceof Object) return value;
    const tag = tagOf(value);
    if (tag === '[object Promise]') {
      return remember(value, new Promise((resolve, reject) => value.then((v) => resolve(toHost(v)), (e) => reject(toHost(e)))));
    }
    if (tag === '[object Error]') {
      const Make = typeof globalThis[value.name] === 'function' && /Error$/.test(value.name) ? globalThis[value.name] : Error;
      const copy = remember(value, new Make(value.message));
      for (const key of Object.keys(value)) copy[key] = toHost(value[key]);
      return copy;
    }
    if (tag === '[object Uint8Array]') return remember(value, new Uint8Array(value));
    if (typeof value === 'function') {
      const fn = value;
      return remember(value, function hosted(...args) { return toHost(fn.apply(toBare(this), args.map(toBare))); });
    }
    const copy = remember(value, Array.isArray(value) ? [] : {});
    for (const key of Object.keys(value)) copy[key] = toHost(value[key]);
    if (Object.isFrozen(value)) Object.freeze(copy);
    return copy;
  }

  function toBare(value) {
    if (value === null || (typeof value !== 'object' && typeof value !== 'function')) return value;
    if (bareOf.has(value)) return bareOf.get(value);
    // A host callback (a lease's body, say) is called by bare code with bare values: its arguments cross to the host and
    // its answer back, so the callback sees host copies and the bare code sees its own originals again.
    if (typeof value === 'function') {
      if (!wrappedOf.has(value)) {
        const fn = value;
        wrappedOf.set(value, function bared(...args) { return toBare(fn.apply(toHost(this), args.map(toHost))); });
      }
      return wrappedOf.get(value);
    }
    if (tagOf(value) === '[object Object]' && Object.getPrototypeOf(value) === Object.prototype) {
      // A host options object may carry a host copy (a lease handle) or a callback: cross its fields, not the object.
      const out = {};
      for (const key of Object.keys(value)) out[key] = toBare(value[key]);
      return Object.isFrozen(value) ? Object.freeze(out) : out;
    }
    return value;
  }

  return { toHost, toBare };
}

module.exports = { createRealmCopy };
