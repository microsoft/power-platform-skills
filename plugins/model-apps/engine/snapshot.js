'use strict';
// The one owned copy of a request's untrusted input, taken at the start of run() before anything else looks at it. The shape check,
// the operation cell, the request policy, feature detection and the operation itself all read this copy and nothing else, so what is
// admitted is what is dispatched: an input whose getters answer one value to the policy and another to the build has no getters
// here, and a caller that changes its object after handing it over changes nothing the engine reads.
//
// The copy is engine/support/clone.js's (plain data only: no accessor, no custom prototype, no inherited property, no Map, Set, Date,
// class instance, function, undefined or cycle), frozen as it is made - one walk, no second pass. Bytes are refused before any
// copying: no operation's input takes any, and a frozen object cannot hold them (a typed array's elements cannot be frozen).
//
// The walk is iterative, so no depth overflows the stack; what bounds it is the profile's `limits` (engine/profiles/*.json):
// `inputNodes`, how many values the input may hold, and `inputDepth`, how deep it may nest (null: no depth bound). Past either,
// the input is refused as too-large or too-deep. What is not plain data stays out of `input`:
// the host's own values live in the ports (createEngine's first argument), the per-call facts in run()'s second argument, and the
// policy and rollout in createEngine's options.
//
// A host that MADE the input it hands over, of fresh plain objects and lists, and keeps no reference to it may have it adopted
// instead (`adopt`, clone.js ADOPTED): the same walk, the same refusals at the same paths and the same bounds, but the input is
// frozen in place rather than copied, so a large spec is held once, not twice. Only the local profile's Node host does
// (create-with-profile.js, `ownedInputs`); whatever else reaches the engine is copied.
//
// An operation that hands part of the input to code that may change it passes `copy(value)`, a mutable copy of its own, never the
// frozen snapshot. Every injected port is such code: what a host's implementation is handed is its own to change, as it always was
// (the build plan copies the spec and rebuilds its options - scripts/tests/engine-admission-pins.test.js; app.verify, spec.lint
// with an app directory and spec.render's doc view with an environment copy the spec for their ports). The engine's own code only
// reads, so an operation that reaches no port with the spec reads the snapshot as it is, since a second copy of a large spec
// doubles what a run holds; so does one whose port the local host named as its own read-only one (support/local-inputs.js - never
// a function the host was handed). Its answer is then made the caller's own with `copy.owned` (below). A snapshot answers its own
// `copy`, which knows the frozen values that snapshot made (clone.js MADE HERE) and so copies them without the brand probes; the
// set it keeps is the snapshot's, made with it and dropped with it, so nothing one run admits is known to another.

const { clonePlain, isObjectPrototype } = require('./support/clone.js');
const { LocalInputs } = require('./support/local-inputs.js');

// WeakSet's own methods, captured at load and called on the host's set by brand, so a set whose methods were replaced runs no code.
const WEAK_SET_HAS = WeakSet.prototype.has;
const WEAK_SET_DELETE = WeakSet.prototype.delete;

const REFUSALS = Object.freeze({
  SUPPORT_NOT_PLAIN_DATA: 'not-plain-data', SUPPORT_CYCLE: 'cycle', SUPPORT_TOO_DEEP: 'too-deep', SUPPORT_TOO_LARGE: 'too-large',
});

// A data property of a value the engine did not make, read without running its code: a getter or a Proxy trap that throws, or an
// accessor, reads as absent.
function ownData(value, key) {
  try {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return descriptor && 'value' in descriptor ? descriptor.value : undefined;
  } catch {
    return undefined;
  }
}

/**
 * @param {unknown} value the untrusted input
 * @param {{ inputNodes: number, inputDepth: number|null }} limits the profile's
 * @param {boolean} [adopt] the input is the host's own, made for this run: freeze it in place instead of copying it
 * @param {boolean} [handOff] with `adopt`, the input's `spec` is the command line's own parse (scripts/host/engine-node-core.js
 *   readOwnedPlanSpec), which no one else holds: the first `copy` of it hands back the adopted spec itself, frozen, rather than a copy
 * @returns {{ value: unknown, copy: (part: unknown) => unknown } | { refusal: { code: 'not-plain-data'|'cycle'|'too-deep'|'too-large', path: Array<string|number> } }}
 *   `path` is where the copy stopped, as clone.js reports it; it can hold a caller's keys, so a safe answer filters it (safe-envelope.js)
 */
function snapshot(value, limits, adopt = false, handOff = false) {
  let copy;
  const made = new WeakSet();
  const depth = limits.inputDepth === null ? {} : { maxDepth: limits.inputDepth };
  try {
    copy = clonePlain(value, { maxNodes: limits.inputNodes, ...depth, bytes: false, freeze: true, adopt, made });
  } catch (thrown) {
    // clone.js refuses with a coded SupportError; a Proxy's trap can throw anything at all, which is a refusal too.
    const isObject = thrown !== null && typeof thrown === 'object';
    const code = isObject ? REFUSALS[ownData(thrown, 'code')] : undefined;
    const details = isObject ? ownData(thrown, 'details') : undefined;
    const at = code && details !== null && typeof details === 'object' ? ownData(details, 'path') : undefined;
    const path = Array.isArray(at) ? at.filter((token) => typeof token === 'string' || Number.isSafeInteger(token)) : [];
    return { refusal: { code: code || 'not-plain-data', path } };
  }
  // The spec handed on as it is, once: app.plan's stock run reads it and its answer is made the caller's own (copy.owned) - so the
  // command line's offline plan holds the spec once, not three times. Every other part, and the spec asked for again, is copied.
  let kept = adopt === true && handOff === true && copy !== null && typeof copy === 'object' ? ownData(copy, 'spec') : undefined;
  const copyOf = (part) => {
    if (kept !== undefined && kept !== null && typeof kept === 'object' && part === kept) {
      kept = undefined;
      return part;
    }
    return clonePlain(part, { maxNodes: Number.MAX_SAFE_INTEGER, made });
  };
  copyOf.owned = ownedAnswer;
  return { value: copy, copy: Object.freeze(copyOf) };
}

// What an operation that read the snapshot as it is answers may hold pieces of it - a lint report's schemaVersion, a verification
// check named by an area's label object - frozen, and the engine's. `copy.owned(answer)` puts a mutable copy in place of each frozen
// plain object or list in the answer (one copy per piece, so two places that held one piece hold one copy), so the caller owns all
// of its answer, as when the operation worked on a copy of its own. It is told by being frozen and plain, not by where it came
// from: the snapshot records only its top values (clone.js MADE HERE), and a frozen plain value an operation's code put in its
// answer is owned by the caller the same way. Only plain objects and lists are walked, by their own data properties, so no getter
// runs; anything else (a frozen value of another kind, a function) is left as it is.
function ownedAnswer(answer) {
  const copies = new Map();
  const walked = new Set();
  const plainProto = (value) => {
    if (Array.isArray(value)) return Array.prototype;
    const proto = Object.getPrototypeOf(value);
    return proto === Object.prototype || proto === null ? proto : undefined;
  };
  const visit = (value) => {
    if (value === null || typeof value !== 'object') return value;
    if (copies.has(value)) return copies.get(value);
    if (walked.has(value)) return value;
    const proto = plainProto(value);
    if (proto === undefined) return value;
    if (Object.isFrozen(value)) {
      const own = proto === Array.prototype ? new Array(value.length) : Object.create(proto);
      copies.set(value, own);
      for (const key of Object.keys(value)) {
        const descriptor = Object.getOwnPropertyDescriptor(value, key);
        if (descriptor && 'value' in descriptor) Object.defineProperty(own, key, { value: visit(descriptor.value), writable: true, enumerable: true, configurable: true });
      }
      return own;
    }
    walked.add(value);
    for (const key of Object.keys(value)) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor || !('value' in descriptor) || !descriptor.writable) continue;
      const next = visit(descriptor.value);
      if (next !== descriptor.value) Object.defineProperty(value, key, { value: next });
    }
    return value;
  };
  return visit(answer);
}

/**
 * A mutable copy of (part of) a snapshot, for code that may change what it is handed. The snapshot was bounded when it was taken,
 * so this copy needs no bound of its own: maxNodes alone lifts the default depth bound (clone.js).
 * @template T @param {T} value @returns {T}
 */
function copy(value) {
  return clonePlain(value, { maxNodes: Number.MAX_SAFE_INTEGER });
}

// The copy a run is handed when there was no input to take a snapshot of (create-with-profile.js).
const copyWithoutSnapshot = Object.freeze(Object.assign((value) => copy(value), { owned: ownedAnswer }));

// The facts every run is handed: the services', and, from the command line's own host alone, its decoder and the names of its
// read-only port methods (support/local-inputs.js), carried by the set of inputs it made, so no option is read for them.
function runFacts(ownedInputs, facts) {
  const local = LocalInputs.extrasOf(ownedInputs);
  return local ? Object.freeze({ ...facts, decodeReplace: local.decodeReplace, readOnlyPorts: local.readOnlyPorts }) : facts;
}

/**
 * The local host's set of the inputs it made for its runs (createEngine's `ownedInputs`), checked once when the engine is made.
 * @param {unknown} ownedInputs @param {string} profileName @returns {WeakSet<object>|null}
 */
function readOwnedInputs(ownedInputs, profileName) {
  if (ownedInputs === undefined) return null;
  // Only the command line's Node host makes its requests itself (engine-node-core.js); a service's engine copies whatever it is
  // handed, so the option is a local-host choice only, as full diagnostics are.
  if (profileName !== 'local') throw new TypeError(`createEngine: ownedInputs is a local-host choice only; the '${profileName}' profile copies every input`);
  try {
    Reflect.apply(WEAK_SET_HAS, ownedInputs, [{}]);
  } catch {
    throw new TypeError('createEngine: ownedInputs must be a WeakSet');
  }
  return ownedInputs;
}

// Whether an input is one the host made for this run (snapshot's `adopt`): taken out of the set as it is admitted, so no later run
// can name it.
const takeOwned = (ownedInputs, input) => ownedInputs !== null && input !== null && typeof input === 'object'
  && Reflect.apply(WEAK_SET_DELETE, ownedInputs, [input]);

// The snapshot handed on to the operation's context, and the admission's own reference to it dropped as it is (create-with-profile.js
// dispatch). The operation's context is then what holds the snapshot, for as long as the operation keeps it: an app.plan run, for
// one, ends as its delegate starts, so the delegate's mutable copy is the only spec live while it plans. No engine code reads the
// input after the operation is called, so nothing it does changes.
function handOver(admitted) {
  const { input } = admitted;
  admitted.input = null;
  return input;
}

// The request around the input: a plain object (in any realm) whose own properties are all data properties; its `input` value, or
// the refusal code and where. Only the request's own keys are looked at here - the input's values are the snapshot's to copy.
// It is classified from what reading it cannot run: not a list, a prototype that is null or some realm's Object.prototype (by
// identity, support/clone.js isObjectPrototype), and own properties read as descriptors. Object.prototype.toString is not used: it
// reads Symbol.toStringTag, own or inherited, through any getter there, so a request could run code before it was refused.
function requestShell(request) {
  try {
    const proto = Object.getPrototypeOf(request);
    if (Array.isArray(request) || (proto !== null && !isObjectPrototype(proto))) return { refusal: 'not-plain-data', path: [] };
    for (const key of Reflect.ownKeys(request)) {
      const descriptor = Object.getOwnPropertyDescriptor(request, key);
      if (!('value' in descriptor)) return { refusal: 'not-plain-data', path: typeof key === 'string' ? [key] : [] };
    }
    const descriptor = Object.getOwnPropertyDescriptor(request, 'input');
    return { input: descriptor ? descriptor.value : undefined };
  } catch {
    // A Proxy's trap that throws: the request is not plain data.
    return { refusal: 'not-plain-data', path: [] };
  }
}

module.exports = { snapshot, copy, copyWithoutSnapshot, readOwnedInputs, takeOwned, runFacts, handOver, requestShell };
