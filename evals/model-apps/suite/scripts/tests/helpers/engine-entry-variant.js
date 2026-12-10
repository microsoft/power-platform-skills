'use strict';
// Preloaded (`--require`) into a run of the stock command line (scripts/build-model-app.js, run as the process's main module by
// helpers/memory-budget.js measure()) to replace the command line's engine-entry adapter (scripts/host/sdk-build.js
// commandLineEngineEntry, which main()'s apply calls with its private token and the admission binding engine/build/apply-run.js
// builds) by one broken variant, named by ENGINE_ENTRY_VARIANT. Each variant still opens a real pair of the stock composition; only
// what the adapter hands it changes, so a control can show what the command does when its adapter does that:
//   bogus-token      a token the command line did not mint, with the invocation's own binding;
//   no-binding       the genuine token, and no binding (the adapter drops it);
//   foreign-decision the genuine token and binding, but `admit` answered by another pair opened over the same binding, so the
//                    pair that runs the build is handed a decision it did not mint;
//   ambient-pages    the binding forwarded to the ambient apply opener, so the pair admits but checks pages as every programmatic
//                    build does, not as the command line's own route does.
// The adapter is replaced in place on the module's exports when it is first loaded: the entry takes it through lazyFunctions
// (engine/support/lazy-functions.js), which reads it off the module at its first call, after this has run.
const Module = require('node:module');
const path = require('node:path');

const variant = process.env.ENGINE_ENTRY_VARIANT;
const VARIANTS = new Set(['bogus-token', 'no-binding', 'foreign-decision', 'ambient-pages']);
if (!VARIANTS.has(variant)) throw new Error(`engine-entry-variant: ENGINE_ENTRY_VARIANT must be one of ${[...VARIANTS].join(', ')}`);

// The ambient apply opener: openApplyEntry where the module has one, else the factory that took a binding before it did.
const ambientOpener = (exported) => (typeof exported.openApplyEntry === 'function' ? exported.openApplyEntry : exported.createEngineEntry);

const realLoad = Module._load;
let wrapped = false;
Module._load = function load(request, parent, isMain) {
  const exported = realLoad.apply(this, arguments);
  if (wrapped) return exported;
  let resolved;
  try { resolved = Module._resolveFilename(request, parent, isMain); } catch { return exported; }
  if (!resolved.split(path.sep).join('/').endsWith('/scripts/host/sdk-build.js')) return exported;
  wrapped = true;
  const real = exported.commandLineEngineEntry;
  exported.commandLineEngineEntry = {
    'bogus-token': (token, binding) => real(Object.freeze(Object.create(null)), binding),
    'no-binding': (token) => real(token),
    'foreign-decision': (token, binding) => {
      const pair = real(token, binding);
      const other = ambientOpener(exported)(binding);
      return Object.freeze({ ...pair, admit: (spec, asked) => other.admit(spec, asked) });
    },
    'ambient-pages': (token, binding) => ambientOpener(exported)(binding),
  }[variant];
  return exported;
};
