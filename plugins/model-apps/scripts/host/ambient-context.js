'use strict';
// The local route's ambient run context: the compatibility path of the seven library gates that carried a run's state in
// an AsyncLocalStorage of their own (lib/configuration-transport.js, lib/workflow-effect-context.js, lib/app-theme-reads.js,
// lib/creates-stable-build.js, lib/managed-create-transport.js, lib/managed-feature-contract.js, lib/publication-barrier.js).
//
// The run-scope contract (engine/context/request-scope.js) carries a run's state on its requests: the run builds one view of
// the shared maker, `maker.withTransport((t) => scopedClient(t, facets))`, and every transport hook reads its facet with
// `scopeOf(options)` / `facetOf(options, name)`. Each gate reads that facet first. But the command-line build still opens most
// gates around an SDK call it makes through the ONE shared SDK (`withConfigurationWrite(() => sdk.pushArtifact(...))`), and a
// plain argument cannot reach the requests the SDK sends by itself; until those callers hand their run a scoped view, the
// gate's state must follow the call's awaits, which on Node only AsyncLocalStorage does. So this file keeps exactly that
// behaviour for them, and it is the only place the seven gates reach `node:async_hooks`. It is removed with the last caller
// that enters an ambient store (a `run` of an `ambient.Store`).
//
// The gate constructs and calls the store itself (`new ambient.Store()`, `run`, `getStore`), exactly as it did the Node class:
// no frame of this file sits between the gate and its store, so a store is still made and read by the gate's own module.
//
// A host without async context (a bare V8 worker) loads this file too, and gets a store that holds nothing: `getStore()`
// answers `undefined`, exactly what a store that was never entered answers, and `run` throws RUN_SCOPE_MISSING — a run there
// must carry its state on its requests, and a gate that silently ran unscoped would send what it exists to stop.
// See: https://nodejs.org/api/async_context.html#class-asynclocalstorage

// Resolved once, as this module loads. A bare realm's `require` refuses a Node built-in by throwing; nothing else is caught.
let hooks = null;
try {
  hooks = require('node:async_hooks');
} catch {
  hooks = null;
}

class NoAmbientStore {
  getStore() { return undefined; }
  run() {
    throw Object.assign(new Error('run scope missing: this host has no async context, so a gate cannot open an ambient scope; the run must send through a scoped view that carries its facets'), { code: 'RUN_SCOPE_MISSING' });
  }
}

// One frozen object, not functions: a test recorder that wraps every exported FUNCTION of a first-party module (its calls
// counted, scripts/tests/helpers/op-closure.js) hands an object member back as it is, so `new ambient.Store()` constructs the
// store with no frame of anything else in between, exactly as `new AsyncLocalStorage()` did.
const ambient = Object.freeze({
  // Read when a gate constructs its store, so a test that puts its own subclass in place first
  // (scripts/tests/helpers/als-census.js) sees every store made after it did.
  get Store() { return hooks && typeof hooks.AsyncLocalStorage === 'function' ? hooks.AsyncLocalStorage : NoAmbientStore; },
  // False on a host without async context: an ambient enter there throws.
  get available() { return Boolean(hooks && typeof hooks.AsyncLocalStorage === 'function'); },
});

module.exports = { ambient };