'use strict';
// Functions of a module that load the module at the first call of any of them. A caller names what it calls from a heavy module as
// it would with a destructuring require - `const { a, b } = lazyFunctions(() => require('./x.js'));` - but the module, and
// everything it requires, loads only when one of the names is first called: an entry script's `--help` and an engine operation's
// descriptor load none of it. The `require` stays a literal inside the arrow, so the architecture graph and the hosted bundle
// (scripts/host/bundle-engine.js resolves a literal require wherever it is) still follow it.
//
// Semantics kept from the destructuring require it replaces (scripts/tests/lazy-functions.test.js pins each):
// - each name's function is read off the module ONCE, at the first call of any name of the group (all names the caller took are
//   captured together), and every later call goes to that same function, even if the module's export is replaced afterwards;
// - it is called bare (`this` undefined), as a destructured binding is;
// - a module that fails to load throws its own error at that first call, and again at the next (Node keeps no module whose
//   evaluation threw), so nothing is captured from a failed load.
// - the group's PREPARE (`const { a, [PREPARE]: loadA } = lazyFunctions(...)`) loads the module and captures every name taken so far,
//   as a first call would, and then does nothing more; a load that throws captures nothing, so the next prepare or call tries again.
//   A read that is acquired ahead of its first call (an export taken off its module) calls it then, so the read itself loads nothing
//   while it runs: a `require` resolves and reads the module's file, which a host with no disk refuses. Each group has its own
//   prepare, and preparing one loads no other.
// Only FUNCTIONS may be taken this way: a constant or a class read through it would silently become a forwarder. A function that
// is EXPORTED again (whose identity, arity or constructibility a caller can see) must not be taken through it either: export it with
// a getter that returns the module's own function.
// The key a group's prepare is taken by: a symbol, so it can never be the name of a function the module exports.
const PREPARE = Symbol('lazyFunctions.prepare');

function lazyFunctions(load) {
  const forwarders = new Map();
  let captured = null;
  const capture = () => {
    if (captured === null) {
      const loaded = load();
      const fns = new Map();
      for (const name of forwarders.keys()) fns.set(name, loaded[name]);
      captured = fns;
    }
    return captured;
  };
  const prepare = () => {
    capture();
  };
  return new Proxy(Object.create(null), {
    get(_, name) {
      if (name === PREPARE) return prepare;
      if (typeof name !== 'string') return undefined;
      if (!forwarders.has(name)) {
        // The object literal names the forwarder after the export, so a stack trace or `fn.name` reads as the export's own name.
        const forward = { [name]: (...args) => {
          const fns = capture();
          if (!fns.has(name)) fns.set(name, load()[name]);
          const fn = fns.get(name);
          return fn(...args);
        } }[name];
        forwarders.set(name, forward);
      }
      return forwarders.get(name);
    },
  });
}

// An export of an entry script that passes a library function on, loading the library when a caller first reads it: the caller gets
// THE library function (same identity, arity and constructibility), not a forwarder. Write the name in the entry's export literal
// with an `undefined` placeholder (`module.exports = { a, name: undefined, b }`) so the key keeps its place and Node's ESM named-export
// detection still finds it, then hand it here. The first successful read turns the key into the ordinary writable property a plain
// export is, holding what was read then: a library export replaced afterwards does not change it, as it does not change a plain
// export. A read that throws leaves the getter in place, so the next read tries again. Assigning the export replaces it, as for a
// plain export.
function lazyExport(target, name, read) {
  const settle = (value) => Object.defineProperty(target, name, { value, writable: true, enumerable: true, configurable: true });
  Object.defineProperty(target, name, {
    enumerable: true,
    configurable: true,
    get: () => {
      const value = read();
      settle(value);
      return value;
    },
    set: settle,
  });
}

module.exports = { lazyFunctions, lazyExport, PREPARE };
