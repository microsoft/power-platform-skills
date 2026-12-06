'use strict';
// A test's stand-in for one SDK member (a failing `pushPrepared`, a hook before `pushArtifact`) must reach the SDK views the
// build derives from that SDK: a run sends through `view(sdk)` (engine/context/run-scope-gates.js scopedView, `sdk.withTransport`),
// a new SDK object that does not see an own property put on the one it was made from. `install(target)` is applied to the
// SDK and to every SDK later derived from it with `withTransport` (a view's own views too); state the stand-in keeps (a
// "failed once" flag) lives in the caller's closure, so it is shared by all of them, as it was by the one shared SDK.
function carryToViews(sdk, install) {
  install(sdk);
  const derive = sdk.withTransport;
  if (typeof derive === 'function') sdk.withTransport = (...args) => carryToViews(derive.apply(sdk, args), install);
  return sdk;
}

// `configure(sdk)` stands in for members of the SDK by assigning them (a stub that throws before transport, a fixed answer);
// each member it replaced is put on every SDK later derived from it too, so the run's view answers as the SDK does.
async function configureWithViews(sdk, configure) {
  const values = () => new Map(Object.getOwnPropertyNames(sdk).map((k) => [k, Object.getOwnPropertyDescriptor(sdk, k).value]));
  const before = values();
  await configure(sdk);
  const replaced = [...values()].filter(([k, v]) => before.get(k) !== v);
  carryToViews(sdk, (target) => { if (target !== sdk) for (const [k, v] of replaced) target[k] = v; });
}

// The scope a request sent through `view` carries (engine/context/request-scope.js scopeOf), for a test that hands a gate's
// `screen` the request it would see from the client: the gate reads the run from it (`screen({ ..., scope })`), as the
// plugin's HTTP client passes it.
function carriedBy(view) {
  let scope;
  view({ get: (_url, options) => { scope = require('../../../../../../plugins/model-apps/engine/context/request-scope.js').scopeOf(options); } }).get('scope');
  return scope;
}

// For a test that watches an SDK member on the context's SDK (a push, a version write): `install(target)` is applied to `sdk`
// and to every view derived from it (carryToViews), and the answer `scopeOf(target)` names the scope a view's requests carry,
// the facets its last derivation added (`{}` for `sdk` itself), where the ambient check `inConfigurationWrite()` used to be read.
function watchViews(sdk, install) {
  const scopes = new WeakMap();
  const watch = (target) => {
    install(target);
    const derive = target.withTransport;
    if (typeof derive === 'function') {
      target.withTransport = (transform, ...rest) => {
        const derived = Reflect.apply(derive, target, [transform, ...rest]);
        scopes.set(derived, carriedBy(transform) || {});
        return watch(derived);
      };
    }
    return target;
  };
  watch(sdk);
  return (target) => scopes.get(target) || {};
}

// While `fn` runs, every view made of `sdk` in `fn`'s own async flow also carries `view`'s scope. For a test whose own executor
// opens a run's view (host/managed-create-transport.js withManagedCreateSetView) around a body that is handed no view, only a
// grant, and sends on the views it makes of the context's SDK: the root hands such a body a set child of its own, this stands in
// for it. Two such runs interleaved on one SDK each keep their own view, so the flow is followed, not a member swapped.
const SENDING = new (require('node:async_hooks').AsyncLocalStorage)();
const SENDING_SDKS = new WeakSet();
function sendingIn(sdk, view, fn) {
  if (!SENDING_SDKS.has(sdk)) {
    SENDING_SDKS.add(sdk);
    const derive = sdk.withTransport;
    sdk.withTransport = (...args) => {
      const derived = Reflect.apply(derive, sdk, args);
      const sending = SENDING.getStore();
      return sending && sending.sdk === sdk ? sending.view(derived) : derived;
    };
  }
  return SENDING.run({ sdk, view }, fn);
}

module.exports = { carryToViews, configureWithViews, carriedBy, watchViews, sendingIn };
