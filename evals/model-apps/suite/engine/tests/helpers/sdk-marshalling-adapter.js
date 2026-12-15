'use strict';
// A HOST'S SDK ADAPTER for an engine whose realm is not the SDK's: what the sdk port hands the engine when the two cannot share
// live objects. The hosting contract's realm rule for the sdk port admits two things only — an SDK evaluated in the engine's own
// realm, or results the HOST has marshalled into plain data of the engine's realm before the engine sees them — and never a live
// object graph of another realm (the engine's clone, support/clone.js, refuses one by design). The strict realms of check (b)
// (helpers/strict-sdk-realms.js) keep the core in a realm of its own, so a test that drives a read through them composes this
// adapter between the core and the engine, as a host with two engines would. The engine's code is the same either way.
//
//   createSdkAdapter({ realm, bridge, core, sdkContext }) → { core }   `core` is an object of the engine's realm, given as the
//                                                                        sdk port's `core`
//
// WHAT IT OFFERS is exactly what the read-only facade and the themed child scope use (engine/transport/read-only-session.js
// READ_MODEL_APP_SURFACE and THEMED_READ_SURFACE, placed in their SDK families by engine/transport/sdk-facade.js PLACEMENT), plus
// what the compat layer needs to build a session over them: the connection, solution and transport factories (answered as
// opaque handles), the authoring session and each API family (answered as objects with only the placed read members, and the
// session's `dispose`), and the SDK's three error classes the engine constructs and tests (SdkError, ConnectionError,
// InvalidArgumentError), with WorkspaceManifestNotRecordedError beside them when the core offers it (errorClassesOf). Anything
// else is absent.
//
// WHAT CROSSES, AND HOW (the rule is "data, or a handle"):
//   SDK → engine   a member's answer, and every argument the SDK passes to a host function the engine gave it (its HttpClient,
//                  the workspace storage, a `withTransport` wrap), is encoded HERE, in the host's realm, by reading own
//                  descriptors only (no getter runs, no SDK code is called) and rebuilt in the engine's realm from that encoding:
//                  plain objects and arrays (a null or the SDK realm's own prototype only), text, numbers (-0, NaN and ±Infinity
//                  kept), booleans, null, undefined (the engine's clone judges it, as under Node), bytes as a fresh Uint8Array of
//                  the viewed range, and an array's own extra data properties (queryRecords' non-enumerable `hasMore`). A function,
//                  an accessor, a symbol key, a class instance (a Date, a Map, a Proxy, anything with another prototype), an array
//                  with a hole, or a cycle is REFUSED here, with a TypeError of this adapter: it never reaches the engine. A handle
//                  the adapter made (a connection, a session, a family) is answered as the engine's own token for it.
//   errors         an SDK error reaches the engine as an object of the engine's realm with the error's own PRIMITIVE data
//                  properties (code, message, name, statusCode, url, …, with their attributes; `stack` is an accessor and is
//                  not copied) and the prototype of the matching adapter class, so `instanceof core.SdkError` holds. The engine's
//                  `new core.ConnectionError(…)` is made by the real constructor on the host side and handed over the same way.
//                  Each such error is a twin of the real one: when the engine throws it back into the SDK (its transport's
//                  failure), the SDK gets the real error, so the SDK's own pass-through of an SdkError is unchanged; an SDK error
//                  the engine already holds comes back as the same object. A thrown text is handed over as the text.
//   engine → SDK   what the engine passes to the SDK crosses outward (helpers/realm-bridge.js) wrapped so that each function in
//                  it, called by the SDK, takes its arguments as above, and answers the SDK with the real error twin on failure.
//                  The engine's handles go back as the real objects they stand for.
// What this is not: a sandbox (the outward wrapping is a convenience for the SDK, not a defence of the host), or a proof about a
// particular embedding.

const util = require('node:util');
const vm = require('node:vm');
const { READ_MODEL_APP_SURFACE, THEMED_READ_SURFACE, TEARDOWN_PLAN_SURFACE } = require('../../../../../../plugins/model-apps/engine/transport/read-only-session.js');
const { PLACEMENT } = require('../../../../../../plugins/model-apps/engine/transport/sdk-facade.js');

// The core's members the compat layer calls to build a read session, and what each answers: an opaque handle, or one family.
const FACTORIES = Object.freeze({
  createDataverseConnection: null, withSolution: null, withTransport: null,
  createAuthoringSession: 'session', withSessionTransport: 'session',
  createSchemaApi: 'schema', createRecordsApi: 'records', createSecurityApi: 'security', createWebResourcesApi: 'webResources',
  createAppSettingsApi: 'appSettings', createSolutionsApi: 'solutions', createDiscoveryApi: 'discovery',
  createConnectivityApi: 'connectivity', createInspectionApi: 'inspection', createPromotionApi: 'promotion',
});
const ERROR_CLASSES = Object.freeze([['SdkError', null], ['ConnectionError', 'SdkError'], ['InvalidArgumentError', 'SdkError']]);
// The one class the engine reads only to learn which SDK it holds: a bundle that offers WorkspaceManifestNotRecordedError answers typed
// push outcomes and guards its deletes (engine/transport/push-result.js answersTypedOutcomes), and app.teardown.plan orders its plan by
// that (the page manifest after the last step). A host that hid it would make the engine plan as on the older bundle, so it is offered
// exactly when the core offers it: an older core has none, and the adapter then offers the three above alone.
const TYPED_ERROR_CLASS = Object.freeze(['WorkspaceManifestNotRecordedError', 'SdkError']);
const errorClassesOf = (core) => Object.freeze(typeof core.WorkspaceManifestNotRecordedError === 'function' ? [...ERROR_CLASSES, TYPED_ERROR_CLASS] : ERROR_CLASSES);

// Each family's members the read surfaces use (app.read's, a theme capture's, app.teardown.plan's), where PLACEMENT puts them; the session also keeps the two the session root
// calls itself (engine/gates/session-root.js): `initWorkspace`, which opens the workspace, and `dispose`, which ends its lifetime.
function familyMembers() {
  const used = new Set([READ_MODEL_APP_SURFACE, THEMED_READ_SURFACE, TEARDOWN_PLAN_SURFACE].flatMap((surface) => surface.members));
  const out = Object.fromEntries(Object.keys(PLACEMENT).map((family) => [family, PLACEMENT[family].filter((m) => used.has(m))]));
  out.session = [...new Set([...out.session, 'initWorkspace', 'dispose'])];
  const placed = new Set(Object.values(out).flat());
  for (const member of used) if (!placed.has(member)) throw new Error(`sdk adapter: ${member} has no family in PLACEMENT`);
  return out;
}

// The engine's half, evaluated in its realm from this text: it closes over nothing but `host` (the adapter's host half, which
// crosses the bridge) and builds every value it answers with the engine realm's own literals, JSON.parse and Object.create.
const INNER = `(function (host, configText) {
  'use strict';
  const config = JSON.parse(configText);
  const objects = new Map(); // handle id → the engine's token or family object
  const errors = new Map(); // error id → the engine's twin
  const classes = Object.create(null);
  const decode = (node, bytesId) => {
    if (node === null || typeof node !== 'object') return node;
    const tag = node[0];
    if (tag === 'u') return undefined;
    if (tag === 'n') return node[1] === '-0' ? -0 : Number(node[1]);
    if (tag === 'b') return host.takeBytes(bytesId, node[1]);
    if (tag === 'f') return fn(node[1]);
    if (tag === 'r') return host.takeBytes(bytesId, node[1]);
    if (tag === 'h') return objects.get(node[1]);
    if (tag === 'o') {
      const out = {};
      for (const [key, value, enumerable] of node[1]) Object.defineProperty(out, key, { value: decode(value, bytesId), writable: true, enumerable, configurable: true });
      return out;
    }
    const out = [];
    for (const item of node[1]) out.push(decode(item, bytesId));
    for (const [key, value, enumerable] of node[2]) Object.defineProperty(out, key, { value: decode(value, bytesId), writable: true, enumerable, configurable: true });
    return out;
  };
  const twin = (info) => {
    if (Object.hasOwn(info, 'known')) return errors.get(info.known);
    if (Object.hasOwn(info, 'text')) return info.text;
    const out = Object.create(info.cls ? classes[info.cls].prototype : Error.prototype);
    for (const [key, value, enumerable, writable, configurable] of info.fields) Object.defineProperty(out, key, { value: decode(value, null), enumerable, writable, configurable });
    errors.set(info.id, out);
    host.bindError(info.id, out);
    return out;
  };
  const fns = new Map(); // function id → the engine's function for an SDK function handed to an engine callback
  const fn = (id) => {
    if (!fns.has(id)) fns.set(id, (...args) => settle(host.callFunction(id, args)));
    return fns.get(id);
  };
  const handle = (id, members) => {
    if (objects.has(id)) return objects.get(id);
    const out = Object.create(null);
    if (members) for (const name of members) out[name] = (...args) => settle(host.call(id, name, args));
    Object.freeze(out);
    objects.set(id, out);
    host.bind(id, out);
    return out;
  };
  const open = (text) => {
    const answer = JSON.parse(text);
    if (Object.hasOwn(answer, 'error')) throw twin(answer.error);
    if (Object.hasOwn(answer, 'handle')) return handle(answer.handle, answer.members);
    return decode(answer.value, answer.bytes);
  };
  // A member the SDK answers at once is answered at once; one it answers with a promise is answered with a promise of this realm.
  const settle = (answer) => (typeof answer === 'string' ? open(answer) : new Promise((resolve, reject) => {
    answer.then((text) => { try { resolve(open(text)); } catch (error) { reject(error); } });
  }));
  const core = Object.create(null);
  for (const name of config.factories) core[name] = (...args) => settle(host.call('core', name, args));
  for (const [name, base] of config.errors) {
    const made = function (...args) { return twin(JSON.parse(host.construct(name, args)).error); };
    made.prototype = Object.create(base ? classes[base].prototype : Error.prototype);
    Object.defineProperty(made, 'name', { value: name });
    classes[name] = made;
    core[name] = made;
  }
  return Object.freeze({
    core: Object.freeze(core),
    value: (text) => open(text),
    handleOf: (id) => objects.get(id),
    errorOf: (id) => errors.get(id),
  });
})`;

/**
 * @param {{ realm: object, bridge: { toInner: Function, toOuter: Function }, core: object, sdkContext: object }} parts
 *   `realm` the engine's (helpers/strict-realm.js), `bridge` into it (helpers/realm-bridge.js), `core` the SDK core as its own
 *   realm evaluated it, `sdkContext` that realm's vm context (for its intrinsic prototypes)
 * @returns {{ core: object }}
 */
function createSdkAdapter({ realm, bridge, core, sdkContext }) {
  const families = familyMembers();
  const errorClasses = errorClassesOf(core);
  const [sdkObject, sdkArray] = vm.runInContext('[Object.prototype, Array.prototype]', sdkContext);
  const OBJECT_PROTOS = new Set([null, sdkObject, Object.prototype]);
  const ARRAY_PROTOS = new Set([sdkArray, Array.prototype]);
  const refuse = (what) => new TypeError(`sdk adapter: ${what} is not plain data, and is not handed to the engine`);

  let nextId = 1;
  const realById = new Map(); // handle id → the SDK's object, and its family
  const idOfReal = new WeakMap(); // the SDK's object → handle id
  const realOfHandle = new WeakMap(); // the engine's token, as it crosses outward → the SDK's object
  const errorIdOfReal = new WeakMap(); // the SDK's error → error id
  const realError = new Map(); // error id → the SDK's error
  const realOfTwin = new WeakMap(); // the engine's twin, as it crosses outward → the SDK's error
  const pendingBytes = new Map(); // bytes id → [Uint8Array]
  let inner = null;

  // ENCODING, in this realm, of a value of the SDK's (see the header): own descriptors only, so nothing of the SDK's runs.
  function encode(value, stack, bytes, live) {
    if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
    if (value === undefined) return ['u'];
    if (typeof value === 'number') return Number.isFinite(value) && !Object.is(value, -0) ? value : ['n', Object.is(value, -0) ? '-0' : String(value)];
    if (live && (typeof value === 'object' || typeof value === 'function')) {
      if (engineOf.has(value)) { bytes.push(engineOf.get(value)); return ['r', bytes.length - 1]; }
      if (idOfReal.has(value)) return ['h', idOfReal.get(value)];
      if (typeof value === 'function') return ['f', functionId(value)];
    }
    if (typeof value !== 'object') throw refuse(`a ${typeof value}`);
    // A value the engine gave the SDK and the SDK hands back (a page of rows it marked) is read as data through this adapter's
    // own view of it; any other Proxy is refused.
    if (util.types.isProxy(value) && !engineOf.has(value)) throw refuse('a Proxy');
    if (stack.has(value)) throw refuse('a cycle');
    if (util.types.isUint8Array(value)) {
      bytes.push(Uint8Array.from(new Uint8Array(value.buffer, value.byteOffset, value.byteLength)));
      return ['b', bytes.length - 1];
    }
    const proto = Object.getPrototypeOf(value);
    stack.add(value);
    try {
      const own = (key) => {
        if (typeof key === 'symbol') throw refuse('a symbol key');
        const d = Object.getOwnPropertyDescriptor(value, key);
        if (!('value' in d)) throw refuse(`an accessor ('${key}')`);
        return d;
      };
      if (Array.isArray(value)) {
        if (!ARRAY_PROTOS.has(proto)) throw refuse('an Array subclass');
        const items = [];
        const extra = [];
        const { length } = value;
        for (let i = 0; i < length; i += 1) {
          if (!Object.hasOwn(value, String(i))) throw refuse('an array with a hole');
          items.push(encode(own(String(i)).value, stack, bytes, live));
        }
        for (const key of Reflect.ownKeys(value)) {
          if (key === 'length' || (typeof key === 'string' && /^(0|[1-9]\d*)$/.test(key) && Number(key) < length)) continue;
          const d = own(key);
          extra.push([key, encode(d.value, stack, bytes, live), d.enumerable]);
        }
        return ['a', items, extra];
      }
      if (!OBJECT_PROTOS.has(proto)) throw refuse('a class instance');
      return ['o', Reflect.ownKeys(value).map((key) => { const d = own(key); return [key, encode(d.value, stack, bytes, live), d.enumerable]; })];
    } finally {
      stack.delete(value);
    }
  }
  // `live`: what the SDK hands an engine callback may hold a function of the SDK's (a transport it made: it crosses as a
  // function handle, whose calls are answered like a member's), or an object of the engine's or a handle (each crosses as
  // itself). A member's answer never does: it is data only.
  const fnById = new Map();
  const fnId = new WeakMap();
  const functionId = (fn) => {
    if (!fnId.has(fn)) { const id = nextId++; fnId.set(fn, id); fnById.set(id, fn); }
    return fnId.get(fn);
  };
  const valueText = (value, live = false) => {
    const bytes = [];
    const node = encode(value, new Set(), bytes, live);
    const id = bytes.length ? nextId++ : null;
    if (id !== null) pendingBytes.set(id, bytes);
    return JSON.stringify({ value: node, bytes: id });
  };
  // An SDK error (or anything thrown) as the engine's twin is made from it: its own primitive data properties, with their
  // attributes, and the most specific of the three classes it is an instance of.
  function errorInfo(error) {
    if (typeof error === 'string') return { text: error };
    if (error !== null && typeof error === 'object' && errorIdOfReal.has(error)) return { known: errorIdOfReal.get(error) };
    if (error === null || typeof error !== 'object') return { text: 'The SDK failed.' };
    const id = nextId++;
    errorIdOfReal.set(error, id);
    realError.set(id, error);
    const cls = [...errorClasses].reverse().map(([name]) => name).find((name) => error instanceof core[name]) || null;
    const fields = [];
    for (const key of Object.getOwnPropertyNames(error)) {
      if (key === 'stack') continue;
      const d = Object.getOwnPropertyDescriptor(error, key);
      if (!('value' in d) || (d.value !== null && typeof d.value === 'object') || typeof d.value === 'function' || typeof d.value === 'symbol' || typeof d.value === 'bigint') continue;
      fields.push([key, encode(d.value, new Set(), []), d.enumerable, d.writable, d.configurable]);
    }
    return { id, cls, fields };
  }
  const errorText = (error) => JSON.stringify({ error: errorInfo(error) });
  const handleText = (real, family) => {
    let id = idOfReal.get(real);
    if (id === undefined) {
      id = nextId++;
      idOfReal.set(real, id);
      realById.set(id, { real, family });
    }
    return JSON.stringify({ handle: id, members: family ? families[family] : null });
  };

  // ENGINE → SDK: what the engine passes, as the SDK is handed it.
  const sdkView = new WeakMap(); // an engine value, as it crosses outward → the SDK's view of it
  const engineOf = new WeakMap(); // the SDK's view → the engine value
  function toSdk(value) {
    if (value === null || (typeof value !== 'object' && typeof value !== 'function')) return value;
    if (realOfHandle.has(value)) return realOfHandle.get(value);
    if (realOfTwin.has(value)) return realOfTwin.get(value);
    if (ArrayBuffer.isView(value)) return value;
    if (sdkView.has(value)) return sdkView.get(value);
    // What the SDK writes onto a value the engine gave it (queryRecords marks a page it returns with `hasMore`) lands on the
    // view's own target, which shadows the engine's value: the SDK sees its write, and the engine's object is not changed by it.
    const isArray = Array.isArray(value);
    const shadowed = (target, key) => !(isArray && key === 'length') && Object.hasOwn(target, key);
    const view = typeof value === 'function' ? callable(value) : new Proxy(isArray ? [] : {}, {
      get: (target, key) => (shadowed(target, key) ? target[key] : toSdk(Reflect.get(value, key))),
      has: (target, key) => Reflect.has(target, key) || Reflect.has(value, key),
      ownKeys: (target) => [...new Set([...Reflect.ownKeys(value), ...Reflect.ownKeys(target)])],
      getOwnPropertyDescriptor: (target, key) => {
        if (isArray && key === 'length') return { value: value.length, writable: true, enumerable: false, configurable: false };
        if (shadowed(target, key)) return Reflect.getOwnPropertyDescriptor(target, key);
        const d = Reflect.getOwnPropertyDescriptor(value, key);
        if (!d) return undefined;
        return 'value' in d ? { value: toSdk(d.value), writable: true, enumerable: d.enumerable, configurable: true } : { get: () => toSdk(Reflect.get(value, key)), set: undefined, enumerable: d.enumerable, configurable: true };
      },
      getPrototypeOf: () => (isArray ? Array.prototype : Object.prototype),
      set: (target, key, v) => Reflect.defineProperty(target, key, { value: v, writable: true, enumerable: true, configurable: true }),
      defineProperty: (target, key, d) => Reflect.defineProperty(target, key, d),
      deleteProperty: (target, key) => Reflect.deleteProperty(target, key),
    });
    sdkView.set(value, view);
    engineOf.set(view, value);
    return view;
  }
  // A value of the SDK's, as an engine function is handed it.
  function toEngine(value) {
    if (value === null || (typeof value !== 'object' && typeof value !== 'function')) return value;
    if (engineOf.has(value)) return engineOf.get(value);
    if (idOfReal.has(value)) return inner.handleOf(idOfReal.get(value));
    if (errorIdOfReal.has(value)) return inner.errorOf(errorIdOfReal.get(value));
    return inner.value(valueText(value, true));
  }
  // The real error for the engine's twin; the cause the engine gave its twin (compat's transport failure) is given to the real
  // one too, as the engine set it, when the real one has none.
  function sdkError(error) {
    if (error === null || typeof error !== 'object' || !realOfTwin.has(error)) return error;
    const real = realOfTwin.get(error);
    const cause = Reflect.getOwnPropertyDescriptor(error, 'cause');
    const has = Object.getOwnPropertyDescriptor(real, 'cause');
    if (cause && 'value' in cause && cause.value !== undefined && (!has || (has.value === undefined && has.configurable))) {
      Object.defineProperty(real, 'cause', { value: toSdk(cause.value), enumerable: false, writable: false, configurable: true });
    }
    return real;
  }
  function callable(fn) {
    return function engineFunction(...args) {
      const self = engineOf.has(this) ? engineOf.get(this) : undefined;
      const given = args.map(toEngine);
      let out;
      try {
        out = Reflect.apply(fn, self, given);
      } catch (error) {
        throw sdkError(error);
      }
      if (out !== null && (typeof out === 'object' || typeof out === 'function') && typeof out.then === 'function') {
        return new Promise((resolve, reject) => { out.then((v) => resolve(toSdk(v)), (e) => reject(sdkError(e))); });
      }
      return toSdk(out);
    };
  }

  // THE HOST HALF the engine's half calls, across the bridge: primitives and text out, the engine's own values in.
  const host = {
    call(target, member, args) {
      let fn;
      let self;
      let family;
      if (target === 'core') {
        if (!Object.hasOwn(FACTORIES, member)) throw new TypeError(`sdk adapter: the core offers no ${member}`);
        fn = core[member];
        self = core;
        family = FACTORIES[member];
      } else {
        const held = realById.get(target);
        if (!held || !held.family || !families[held.family].includes(member)) throw new TypeError(`sdk adapter: no ${member} here`);
        fn = held.real[member];
        self = held.real;
      }
      const answer = (value) => (target === 'core' ? handleText(value, family) : valueText(value));
      const sdkArgs = Array.from({ length: args.length }, (_, i) => toSdk(args[i]));
      let out;
      try {
        out = Reflect.apply(fn, self, sdkArgs);
      } catch (error) {
        return errorText(error);
      }
      if (out !== null && typeof out === 'object' && typeof out.then === 'function') {
        return new Promise((resolve) => {
          out.then((value) => { try { resolve(answer(value)); } catch (error) { resolve(errorText(error)); } }, (error) => resolve(errorText(error)));
        });
      }
      try {
        return answer(out);
      } catch (error) {
        return errorText(error);
      }
    },
    callFunction(id, args) {
      const fn = fnById.get(id);
      let out;
      try {
        out = Reflect.apply(fn, undefined, Array.from({ length: args.length }, (_, i) => toSdk(args[i])));
      } catch (error) {
        return errorText(error);
      }
      if (out !== null && typeof out === 'object' && typeof out.then === 'function') {
        return new Promise((resolve) => {
          out.then((value) => { try { resolve(valueText(value)); } catch (error) { resolve(errorText(error)); } }, (error) => resolve(errorText(error)));
        });
      }
      try {
        return valueText(out);
      } catch (error) {
        return errorText(error);
      }
    },
    construct(name, args) {
      const made = new core[name](...Array.from({ length: args.length }, (_, i) => toSdk(args[i])));
      return errorText(made);
    },
    takeBytes(id, index) {
      const bytes = pendingBytes.get(id);
      const out = bytes[index];
      bytes[index] = null;
      if (bytes.every((b) => b === null)) pendingBytes.delete(id);
      return out;
    },
    bind(id, token) { realOfHandle.set(token, realById.get(id).real); },
    bindError(id, twin) { realOfTwin.set(twin, realError.get(id)); },
  };
  const config = JSON.stringify({ factories: Object.keys(FACTORIES), errors: errorClasses });
  const made = realm.evaluate(INNER, { filename: 'sdk-marshalling-adapter.inner.js', owner: 'host' })(bridge.toInner(host), config);
  inner = bridge.toOuter(made);
  return { core: made.core };
}

module.exports = { createSdkAdapter, FACTORIES, ERROR_CLASSES, familyMembers };
