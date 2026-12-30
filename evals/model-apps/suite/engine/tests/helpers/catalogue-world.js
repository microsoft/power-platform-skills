'use strict';
// The recording world the catalogue-wide tests drive every operation over (no-contact-nothing.test.js, thrown-error-access.test.js):
// ports, hooks, the maker SDK and the URL service whose every member read and call is recorded, the refusals each operation is driven
// through, and the profile with every operation on. Nothing here names an operation: the tests enumerate the registry themselves.
const { SERVICES } = require('./node-url-facts.js');
const PROFILES = require('../../../../../../plugins/model-apps/engine/profiles/index.js');
const { policyOnlyIn } = require('../../../../../../plugins/model-apps/engine/contract/request-policy.js');

// The host call points tried, from the first: past these, a run on the recording host has long been answered by its own failure.
const MAX_CALL_POINTS = 8;

// The local profile with every operation cell on, so each operation is dispatched rather than refused by its cell.
const PROFILE = (() => {
  const profile = JSON.parse(JSON.stringify(PROFILES.local));
  const policyOnly = policyOnlyIn('local');
  for (const id of Object.keys(profile.operations)) {
    if (policyOnly.includes(id)) continue;
    profile.operations[id] = 'on';
    if (profile.reasons) delete profile.reasons[id];
  }
  return profile;
})();

// An error a host function throws, as a Proxy over it that records on `errorLog` each access made to it, in order: a member read, an
// `in`, a descriptor read, its keys, its prototype, a define, a set, a delete — each with the member's name, and a write with the
// value written. Every trap answers by Reflect, so a frozen or sealed error keeps its invariants.
const shown = (value) => (value === null || (typeof value !== 'object' && typeof value !== 'function') ? JSON.stringify(value) ?? String(value) : typeof value);
function recordingError(error, who, errorLog) {
  return new Proxy(error, {
    get(target, key, receiver) {
      errorLog.push(`${who} get ${String(key)}`);
      return Reflect.get(target, key, receiver);
    },
    has(target, key) {
      errorLog.push(`${who} has ${String(key)}`);
      return Reflect.has(target, key);
    },
    getOwnPropertyDescriptor(target, key) {
      errorLog.push(`${who} describe ${String(key)}`);
      return Reflect.getOwnPropertyDescriptor(target, key);
    },
    ownKeys(target) {
      errorLog.push(`${who} keys`);
      return Reflect.ownKeys(target);
    },
    getPrototypeOf(target) {
      errorLog.push(`${who} prototype`);
      return Reflect.getPrototypeOf(target);
    },
    isExtensible(target) {
      errorLog.push(`${who} extensible?`);
      return Reflect.isExtensible(target);
    },
    defineProperty(target, key, descriptor) {
      errorLog.push(`${who} define ${String(key)}=${shown(descriptor.value)}`);
      return Reflect.defineProperty(target, key, descriptor);
    },
    set(target, key, value, receiver) {
      errorLog.push(`${who} set ${String(key)}=${shown(value)}`);
      return Reflect.set(target, key, value, receiver);
    },
    deleteProperty(target, key) {
      errorLog.push(`${who} delete ${String(key)}`);
      return Reflect.deleteProperty(target, key);
    },
    preventExtensions(target) {
      errorLog.push(`${who} preventExtensions`);
      return Reflect.preventExtensions(target);
    },
    setPrototypeOf(target, proto) {
      errorLog.push(`${who} setPrototype`);
      return Reflect.setPrototypeOf(target, proto);
    },
  });
}

// Every value this world hands is a callable recording, so what an operation passes on to a port here is no function it lent:
// the suite's watch of lent functions (scripts/tests/helpers/port-roles-preload.js) is told so, for this process.
delete process.env.MODEL_APPS_PORT_ROLES_LOG;

// One invocation's world: ports, hooks, the SDK and the URL service, every member read and every call of each recorded on `log`.
// The `throwAt`-th call throws (after recording an effect when `effect`), an error that cannot be marked when `seal` names how it is
// closed; every other call answers undefined. With `recordErrors`, every error a host function throws (the projector's too) is a
// recording Proxy over it (`recordingError`), each access the engine makes to it logged on `errorLog`.
function world({ throwAt = 0, effect = false, seal = null, projector = 'answers', unbound = null, recordErrors = false } = {}) {
  const log = [];
  const hookLog = [];
  const errorLog = [];
  const effects = [];
  let calls = 0;
  class SdkError extends Error {}
  const closed = { frozen: Object.freeze, sealed: Object.seal, 'non-extensible': Object.preventExtensions };
  const watched = (error, who) => (recordErrors ? recordingError(error, who, errorLog) : error);
  const call = (name) => {
    (name.startsWith('hooks.') ? hookLog : log).push(`call ${name}`);
    calls += 1;
    if (calls !== throwAt) return undefined;
    if (effect) effects.push(name);
    const error = effect ? new SdkError(`${name} failed after its effect`) : new Error(`${name} failed`);
    throw watched(seal ? closed[seal](error) : error, 'thrown');
  };
  // A host value: any member read answers another such value, and a call answers undefined (or throws, above).
  const recorded = (name) => new Proxy(() => {}, {
    get(_, key) {
      if (typeof key !== 'string') return undefined;
      log.push(`read ${name}.${key}`);
      return key === 'then' ? undefined : recorded(`${name}.${key}`);
    },
    has(_, key) {
      log.push(`has ${name}.${String(key)}`);
      return false;
    },
    getOwnPropertyDescriptor(target, key) {
      log.push(`describe ${name}.${String(key)}`);
      return Reflect.getOwnPropertyDescriptor(target, key);
    },
    ownKeys(target) {
      log.push(`keys ${name}`);
      return Reflect.ownKeys(target);
    },
    getPrototypeOf(target) {
      log.push(`prototype ${name}`);
      return Reflect.getPrototypeOf(target);
    },
    apply(_, __, args) {
      return call(name, args);
    },
  });
  const ports = new Proxy({}, {
    get(_, key) {
      if (typeof key !== 'string') return undefined;
      log.push(`read ports.${key}`);
      // This host hands no redactor of its own: the read is recorded, as any member's is, and answers nothing. (A recorded value
      // called answers undefined, which no redactor may: redaction-engine-rule.test.js drives a host's redactor, one that fails too.)
      return key === unbound || key === 'redact' ? undefined : recorded(key);
    },
  });
  // The caller's hooks: a listener, no kinds, and — for a native operation — an invocation of recorded ports.
  const hookValues = { onWarning: (message) => call('hooks.onWarning', [message]), invocation: recorded('invocation') };
  const hooks = new Proxy({}, {
    get(_, key) {
      hookLog.push(`read hooks.${String(key)}`);
      return hookValues[key];
    },
    getOwnPropertyDescriptor(_, key) {
      hookLog.push(`describe hooks.${String(key)}`);
      return Object.prototype.hasOwnProperty.call(hookValues, key) ? { value: hookValues[key], writable: true, enumerable: true, configurable: true } : undefined;
    },
    has(_, key) {
      hookLog.push(`has hooks.${String(key)}`);
      return Object.prototype.hasOwnProperty.call(hookValues, key);
    },
    ownKeys() {
      hookLog.push('keys hooks');
      return Object.keys(hookValues);
    },
  });
  const sdkObject = {
    SdkError,
    toSafeError() {
      log.push('call sdk.toSafeError');
      if (projector === 'throws') throw watched(new Error('the projector failed'), 'projector');
      if (projector === 'effect') effects.push('sdk.toSafeError');
      return { code: 'NOT_PINNED' };
    },
  };
  const sdk = new Proxy(sdkObject, {
    get(target, key) {
      if (typeof key === 'string') log.push(`read sdk.${key}`);
      return target[key];
    },
  });
  const url = { parse: (text, base) => { log.push('call url.parse'); return SERVICES.url.parse(text, base); } };
  return { log, hookLog, errorLog, effects, ports, hooks, sdk, services: { url, facts: SERVICES.facts }, calls: () => calls };
}

// The ports and services an operation's input needs (as capability-object.test.js names them).
function needs(op, input) {
  const ports = [...(op.legacy && op.legacy.length ? ['legacy'] : []), ...op.capabilities,
    ...op.conditionalCapabilities.filter((c) => c.applies(input)).map((c) => c.capability)];
  const services = [...op.services, ...op.conditionalServices.filter((c) => c.applies(input)).flatMap((c) => c.services)];
  return { ports: [...new Set(ports)], url: services.includes('url') };
}

const wrongTyped = (schema) => {
  const type = schema && schema.type;
  if (type === 'string') return 42;
  if (type === 'boolean' || type === 'number' || type === 'integer' || type === 'array' || type === 'object') return 'not this type';
  return () => {};
};

// Every refusal driven for one input, beside the run as given and each host call point throwing (added once the call count is known).
function inputRefusals(op, input) {
  const list = [];
  const properties = (op.input && op.input.properties) || {};
  for (const [field, schema] of Object.entries(properties)) list.push({ name: `invalid ${field}`, input: { ...input, [field]: wrongTyped(schema) } });
  for (const field of (op.input && op.input.required) || []) {
    const rest = { ...input };
    delete rest[field];
    list.push({ name: `without ${field}`, input: rest });
  }
  const needed = needs(op, input);
  for (const port of needed.ports) {
    list.push({ name: `${port} undeclared`, undeclared: port });
    list.push({ name: `${port} bound to nothing`, unbound: port });
  }
  if (needed.url) list.push({ name: 'without the url service', noUrl: true });
  return list;
}

// Each host call point of a run that made `calls` calls, throwing: plainly, after its effect, and each of those with an error that
// cannot be marked (frozen, sealed, not extensible); and the SDK's projector throwing, or recording an effect of its own.
function callPointRefusals(calls) {
  const list = [];
  for (let at = 1; at <= Math.min(calls, MAX_CALL_POINTS); at++) {
    for (const seal of [null, 'frozen', 'sealed', 'non-extensible']) {
      const closed = seal ? ` a ${seal} error` : '';
      list.push({ name: `call ${at} throws${closed}`, throwAt: at, seal }, { name: `call ${at} throws${closed} after its effect`, throwAt: at, effect: true, seal });
    }
  }
  list.push({ name: 'the projector throws', throwAt: 1, effect: true, projector: 'throws' });
  list.push({ name: 'the projector records an effect', throwAt: 1, effect: true, projector: 'effect' });
  return list;
}

module.exports = { PROFILE, MAX_CALL_POINTS, recordingError, world, needs, inputRefusals, callPointRefusals };
