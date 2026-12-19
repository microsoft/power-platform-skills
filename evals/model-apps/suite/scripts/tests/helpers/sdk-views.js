'use strict';
const { FAMILIES, mapFamilies } = require('../../../../../../plugins/model-apps/engine/support/sdk-families.js');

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

// The plugin reads an SDK's members where the SDK places them (engine/support/sdk-families.js familiesOf): a stand-in assigned by
// name only would be passed by, and a stand-in that refuses a read ("nothing reads the shared SDK") would then pass without testing
// anything. `placeInFamilies(sdk, names)` puts each named member's current own value in the family that holds that member, on this
// SDK only: its families are copied, never changed, so another view of the same session keeps its own. An SDK with no families (a
// test double) is left as it is: the plugin reads its members by name. An SDK made from another by prototype (`Object.create(sdk)`
// with a member replaced) inherits the families of the one it was made from: it gets an own copy, so the replaced member is placed
// on it alone.
function placeInFamilies(sdk, names) {
  let own;
  for (let owner = sdk; owner && !own; owner = Object.getPrototypeOf(owner)) own = Object.getOwnPropertyDescriptor(owner, FAMILIES);
  if (!own || own.value === null || typeof own.value !== 'object') return sdk;
  const copy = {};
  for (const [family, members] of Object.entries(own.value)) {
    const next = { ...members };
    for (const name of names) if (Object.prototype.hasOwnProperty.call(members, name)) next[name] = sdk[name];
    copy[family] = Object.freeze(next);
  }
  Object.defineProperty(sdk, FAMILIES, { ...own, value: Object.freeze(copy) });
  return sdk;
}

// A test's stand-in for members of an SDK: each assigned by name and placed in its family, so a caller reaching it either way gets it.
function standIn(sdk, members) {
  for (const [name, value] of Object.entries(members)) sdk[name] = value;
  return placeInFamilies(sdk, Object.keys(members));
}

// For a Proxy stand-in that answers some members by name: the families `sdk` carries, with each of `members` in place of the SDK's
// own in the family that holds it (a member given as `undefined` is absent, as the Proxy's `undefined` by name makes it). The Proxy
// answers these under FAMILIES, so a caller reaching a member where the SDK places it gets the stand-in too. An SDK with no families
// gets none (`undefined`): the plugin then reads the Proxy by name.
function familiesWith(sdk, members) {
  const families = sdk[FAMILIES];
  if (families === null || typeof families !== 'object') return undefined;
  const copy = {};
  for (const [family, own] of Object.entries(families)) {
    const next = { ...own };
    for (const [name, value] of Object.entries(members)) {
      if (!Object.prototype.hasOwnProperty.call(own, name)) continue;
      if (value === undefined) delete next[name];
      else next[name] = value;
    }
    copy[family] = Object.freeze(next);
  }
  return Object.freeze(copy);
}

// For a Proxy that notes each member it answers by name (a recording view of an SDK): the families `sdk` carries, each member answered as
// `wrap(name, member)`, so a member reached where the SDK places it is noted too. Each family is a Proxy over nothing, as a lease's fence
// is (engine/gates/build-ports.js): a family may be frozen, or itself a Proxy with no members of its own to copy. An SDK with no families
// gets none (`undefined`): the plugin then reads the Proxy by name.
function familiesThrough(sdk, wrap) {
  return mapFamilies(sdk, (family) => new Proxy(Object.create(null), {
    get: (_, key) => { const v = family[key]; return typeof v === 'function' ? wrap(String(key), v) : v; },
    has: (_, key) => key in family,
  }));
}

// The plugin finds a holder's families only as its OWN data (engine/support/sdk-families.js: a getter is never asked, nothing
// inherited is read), so a Proxy stand-in that answers FAMILIES from its `get` (familiesWith, familiesThrough) must answer the own-data
// lookup the same: `new Proxy(sdk, ownFamilies({ get }))`. Where its `get` answers no families object, the target's own are reported.
function ownFamilies(handler) {
  return {
    ...handler,
    getOwnPropertyDescriptor(target, key) {
      if (key !== FAMILIES) return handler.getOwnPropertyDescriptor ? handler.getOwnPropertyDescriptor(target, key) : Reflect.getOwnPropertyDescriptor(target, key);
      const value = handler.get(target, key, target);
      return value === null || typeof value !== 'object' ? Reflect.getOwnPropertyDescriptor(target, key) : { value, writable: false, enumerable: false, configurable: true };
    },
  };
}

// `configure(sdk)` stands in for members of the SDK by assigning them (a stub that throws before transport, a fixed answer);
// each member it replaced is placed in its family (placeInFamilies) and put on every SDK later derived from it too, so the run's
// view answers as the SDK does.
async function configureWithViews(sdk, configure) {
  const values = () => new Map(Object.getOwnPropertyNames(sdk).map((k) => [k, Object.getOwnPropertyDescriptor(sdk, k).value]));
  const before = values();
  await configure(sdk);
  const replaced = [...values()].filter(([k, v]) => before.get(k) !== v);
  const names = replaced.map(([k]) => k);
  carryToViews(sdk, (target) => {
    if (target !== sdk) for (const [k, v] of replaced) target[k] = v;
    placeInFamilies(target, names);
  });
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

module.exports = { carryToViews, configureWithViews, carriedBy, watchViews, sendingIn, placeInFamilies, standIn, familiesWith, familiesThrough, ownFamilies, FAMILIES };
