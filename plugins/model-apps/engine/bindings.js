'use strict';
// What an admitted operation is handed: the port bindings it declared, read once and checked (pinPorts), and the frozen context its
// run() receives (operationContext) — exactly the views its descriptor declares and nothing else. Split from create-with-profile.js,
// which decides WHEN these are made (after admission, before dispatch); this file decides WHAT they hold.

const { requiredCapabilities, capabilityUnavailable, LEGACY } = require('./policy.js');
const { declared: declaresServices } = require('./services.js');

// The views an operation may declare in `uses`, beyond the input, `copy` and the declared ports, services and tokens.
const USES = Object.freeze(['warn', 'failure', 'safe']);
// Every name operationContext can hand a run. The crossings ratchet (scripts/tests/helpers/architecture.js) accepts a run whose
// parameter destructures these names only, so a renamed or invented view cannot hide a port behind another name.
const CONTEXT_VIEWS = Object.freeze(['input', 'copy', 'ports', 'facts', 'tokens', 'warn', 'failure', 'CODES', 'safe']);

// The legacy port as an operation sees it: the members it declares and nothing else, frozen. Each member is read where the
// operation reaches it (`ports.legacy.planBuild(…)`), as when the operation read the host's port itself, so a run that fails
// early never reads a later member and which failure it answers is unchanged; a function is still called on the host's object (its
// `this` unchanged). A port or member that is not callable is handed on as read, so it fails as it did.
const pinLegacy = (legacy, members) => {
  if (legacy === null || (typeof legacy !== 'object' && typeof legacy !== 'function')) return legacy;
  const pinned = {};
  for (const member of members) {
    Object.defineProperty(pinned, member, {
      enumerable: true,
      get() {
        const value = legacy[member];
        return typeof value === 'function' ? (...args) => Reflect.apply(value, legacy, args) : value;
      },
    });
  }
  return Object.freeze(pinned);
};

// A capability the host declared (its inert metadata, checked by gate()) must also be bound: a port by that name that is an object
// or a function, with every method the operation calls on it (op.calls) a function. This is the first read of a capability's port,
// made only once the request is admitted and before anything is dispatched, so a declaration the host's bindings do not back is
// refused as unavailable — never a late OPERATION_FAILED from inside the operation. Each port and each listed method is read ONCE
// and the operation is handed exactly those values (a port's method still called on its port), so a getter that answers differently
// the second time cannot make what was checked differ from what is called. A capability with no listed method is presence only (a
// marker such as 'files', which the delegates use themselves): its bound value is handed on as it is. `legacy`, the implementation
// port, is read once too, and only for an operation that lists the members it delegates to (op.legacy); it is handed those members
// only (pinLegacy), so what the crossings ratchet records is all it can reach. A native operation never has the port read.
//
// A read that THROWS is not a missing binding: the binding is there and failed to initialize (a lazy adapter whose loader throws).
// That is the operation's own failure, as it was when the operation read the port itself, so its exception is kept (`thrown`) and
// settled through the usual failure path at the point the operation would have started — never reported as CAPABILITY_UNAVAILABLE.
// Only an absent or mistyped value is unavailable. A capability refusal still wins: it is checked for every capability first.
//
// The legacy port an operation delegates to is judged after the capabilities, from the one read already made of it: a host that
// bound none (absent, null, not an object or a function) is refused as lacking the delegates — nothing of the operation has run —
// rather than failing inside it on `undefined.planBuild`. `checkMembers` (every profile but the command line's) also reads each
// listed member once, here, refuses one that is not a function, and hands the run those very functions. The command line keeps the
// lazy members of pinLegacy: its host always binds them, and when a run reads which member decides which failure it answers.
function pinPorts(ports, op, input, checkMembers = false) {
  let thrown = null;
  // Every throw is counted, and only the first is kept: a read is judged by whether IT threw (the count moved), so a later
  // throwing read is not taken for an absent binding because an earlier throw is already the run's failure.
  let throws = 0;
  const read = (target, name) => {
    try {
      return target[name];
    } catch (cause) {
      throws += 1;
      if (!thrown) thrown = { cause };
      return undefined;
    }
  };
  const legacy = op.legacy ? read(ports, LEGACY) : undefined;
  const legacyPortRead = throws === 0;
  const pinned = op.legacy ? { legacy: pinLegacy(legacy, op.legacy) } : {};
  for (const capability of requiredCapabilities(op, input)) {
    const before = throws;
    const bound = read(ports, capability);
    if (throws !== before) continue;
    if (bound === null || (typeof bound !== 'object' && typeof bound !== 'function')) {
      return { refusal: capabilityUnavailable(op, capability, 'which this host declared but did not bind') };
    }
    const methods = (op.calls && op.calls[capability]) || [];
    if (methods.length === 0) {
      pinned[capability] = bound;
      continue;
    }
    const port = {};
    for (const method of methods) {
      const failedBefore = throws;
      const fn = read(bound, method);
      if (throws !== failedBefore) continue;
      if (typeof fn !== 'function') return { refusal: capabilityUnavailable(op, capability, `which this host bound without a ${method} method`) };
      port[method] = (...args) => Reflect.apply(fn, bound, args);
    }
    pinned[capability] = Object.freeze(port);
  }
  if (op.legacy && legacyPortRead) {
    const unbound = (why) => ({ refusal: capabilityUnavailable(op, LEGACY, why) });
    if (legacy === null || (typeof legacy !== 'object' && typeof legacy !== 'function')) return unbound('which this host did not bind');
    if (checkMembers) {
      const members = {};
      for (const member of op.legacy) {
        const failedBefore = throws;
        const fn = read(legacy, member);
        if (throws !== failedBefore) continue;
        if (typeof fn !== 'function') return unbound(`which this host bound without a ${member} function`);
        members[member] = (...args) => Reflect.apply(fn, legacy, args);
      }
      pinned.legacy = Object.freeze(members);
    }
  }
  return { ports: Object.freeze(pinned), thrown };
}

/**
 * Whether this run of `op` does credential work: the operation declares that its tokens go to one capability's port (`op.tokens`),
 * and this input needs that port. Only such a run reads the token source, snapshots the identity, or reads the host's redactor; any
 * other run — every inline author's — never touches them, so a broken credential setup cannot fail work that sends nothing.
 */
const usesTokens = (op, input) => typeof op.tokens === 'string' && requiredCapabilities(op, input).includes(op.tokens);

/**
 * The context an operation's run() is handed: frozen, and holding only what its descriptor declares — so no operation can reach a
 * view (the services' facts, the run's tokens, the warning sink) it did not say it needs, and the crossings ratchet sees each one.
 *   input, copy — always;  ports — when it declares a capability or legacy members;  facts — when it declares a service;
 *   tokens      — when this run does credential work (usesTokens) and the host gave a token source;
 *   warn, failure (with CODES), safe — when listed in `uses`.
 */
function operationContext(op, views) {
  const uses = op.uses || [];
  const context = { input: views.input, copy: views.copy };
  // A native operation is handed the views over its invocation ports (native-views.js) in their place.
  if (op.native || op.legacy || op.capabilities.length || op.conditionalCapabilities.length) context.ports = views.ports;
  if (declaresServices(op)) context.facts = views.facts;
  if (views.tokens) context.tokens = views.tokens;
  if (uses.includes('warn')) context.warn = views.warn;
  if (uses.includes('failure')) Object.assign(context, { failure: views.failure, CODES: views.CODES });
  if (uses.includes('safe')) context.safe = views.safe;
  return Object.freeze(context);
}

/** Load-time check of the registry's declarations for what an operation is handed. */
function assertContextDeclarations(operations) {
  for (const op of operations) {
    if (op.uses !== undefined && !(Array.isArray(op.uses) && op.uses.every((u) => USES.includes(u)))) {
      throw new TypeError(`operation '${op.id}': uses must list views among ${USES.join(', ')}`);
    }
    const needed = [...op.capabilities, ...op.conditionalCapabilities.map((c) => c.capability)];
    if (op.tokens !== undefined && !needed.includes(op.tokens)) throw new TypeError(`operation '${op.id}': tokens must name a capability it needs`);
  }
}

module.exports = { USES, CONTEXT_VIEWS, pinLegacy, pinPorts, usesTokens, operationContext, assertContextDeclarations };
