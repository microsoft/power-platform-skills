'use strict';
// Functions of a module that load the module on their first call. An entry script names what it calls from a heavy module as it
// always has — `const { a, b } = lazyFunctions(() => require('./x.js'));` — but the module, and everything it requires, loads only
// when one of them is first called, so `--help` and a usage refusal load none of it. The `require` stays a literal inside the arrow,
// so the architecture graph and the hosted bundle still follow it.
//
// Only FUNCTIONS may be taken this way: every name read yields a function that calls the module's export of that name, so a constant
// or a class taken through it would silently become a function. scripts/tests/lazy-functions.test.js reads every use in the plugin and
// fails on a name whose export is not a plain function. The export is called as a plain function (no `this`), exactly as a destructured
// binding is, and a module that fails to load throws its own error at that first call — and again at the next, as Node does not cache
// a module whose evaluation threw.
function lazyFunctions(load) {
  const made = new Map();
  return new Proxy(Object.create(null), {
    get(_, name) {
      if (typeof name !== 'string') return undefined;
      if (!made.has(name)) {
        // The object literal names the forwarder after the export, so a stack trace or `fn.name` reads as the export's own name.
        const forward = { [name]: (...args) => { const fn = load()[name]; return fn(...args); } }[name];
        made.set(name, forward);
      }
      return made.get(name);
    },
  });
}

module.exports = { lazyFunctions };
