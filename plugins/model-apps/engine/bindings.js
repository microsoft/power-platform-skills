'use strict';
// What an admitted operation is handed: the port bindings it declared, read once and checked (pinPorts), and the frozen context its
// run() receives (operationContext) - exactly the views its descriptor declares and nothing else. Split from create-with-profile.js,
// which decides WHEN these are made (after admission, before dispatch); this file decides WHAT they hold.

const { requiredCapabilities, capabilityUnavailable, LEGACY } = require('./policy.js');
const { declared: declaresServices } = require('./services.js');

// The views an operation may declare in `uses`, beyond the input, `copy` and the declared ports, services and tokens.
// (The check of a descriptor, operations/registry.js, holds `uses` to this list through its generated copy, operations/index.js
// DECLARABLE, which the catalogue's --check keeps equal to it.)
const USES = Object.freeze(['warn', 'failure', 'safe', 'wrote', 'hosted', 'unsupported']);
// Every name operationContext can hand a run. The crossings ratchet (scripts/tests/helpers/architecture.js) accepts a run whose
// parameter destructures these names only, so a renamed or invented view cannot hide a port behind another name.
const CONTEXT_VIEWS = Object.freeze(['input', 'copy', 'ports', 'facts', 'tokens', 'warn', 'failure', 'CODES', 'safe', 'wrote', 'hosted', 'unsupported', 'stockBuildCliPlan']);

// The legacy port as an operation sees it: the members it declares and nothing else, frozen. Each member is read where the
// operation reaches it (`ports.legacy.<member>(...)`), as when the operation read the host's port itself, so a run that fails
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

// The methods this input's run calls on a capability's port. Apart from pinPorts, which must close over no `input`: the functions it makes live as
// long as the run and share one scope, so one that names the input would keep the whole request - a plan's spec - beside the operation's own copy.
const callsOf = (op, capability, input) => [
  ...((op.calls && op.calls[capability]) || []),
  ...(op.conditionalCalls || []).filter((c) => c.capability === capability && c.applies(input)).flatMap((c) => c.methods),
];

// A capability the host declared (its inert metadata, checked by gate()) must also be bound: a port by that name that is an object
// or a function, with every method the operation calls on it (op.calls, and the op.conditionalCalls this input adds) a function. This is the first read of a capability's port,
// made only once the request is admitted and before anything is dispatched, so a declaration the host's bindings do not back is
// refused as unavailable - never a late OPERATION_FAILED from inside the operation. Each port and each listed method is read ONCE
// and the operation is handed exactly those values (a port's method still called on its port), so a getter that answers differently
// the second time cannot make what was checked differ from what is called. A capability with no listed method is presence only (a
// marker such as 'files', which the delegates use themselves): its bound value is handed on as it is. `legacy`, the implementation
// port, is read once too, and only for an operation that lists the members it delegates to (op.legacy); it is handed those members
// only (pinLegacy), so what the crossings ratchet records is all it can reach. A native operation never has the port read.
//
// A read that THROWS is not a missing binding: the binding is there and failed to initialize (a lazy adapter whose loader throws).
// That is the operation's own failure, as it was when the operation read the port itself, so its exception is kept (`thrown`) and
// settled through the usual failure path at the point the operation would have started - never reported as CAPABILITY_UNAVAILABLE.
// Only an absent or mistyped value is unavailable. A capability refusal still wins: it is checked for every capability first.
//
// The legacy port an operation delegates to is judged after the capabilities, from the one read already made of it: a host that
// bound none (absent, null, not an object or a function) is refused as lacking the delegates - nothing of the operation has run -
// rather than failing inside it on `undefined.<member>`. `checkMembers` (every profile but the command line's) also reads each
// listed member once, here, refuses one that is not a function, and hands the run those very functions. The command line keeps the
// lazy members of pinLegacy: its host always binds them, and when a run reads which member decides which failure it answers.
//
// Every read made here is contact, told to `touch` before it is made: the port set and each member are the host's values, and a read
// of one can run the host's code - a getter, a Proxy's trap - which nothing the engine can ask, without running more of the host's code,
// rules out (a descriptor is itself a trap on a Proxy). A failure that says only that what changed is not known is 'nothing' when no
// such contact was made (create-with-profile.js conclude); a refusal made here says 'nothing' itself, as it always has.
function pinPorts(ports, op, input, checkMembers = false, touch = () => {}) {
  let thrown = null;
  // Every throw is counted, and only the first is kept: a read is judged by whether IT threw (the count moved), so a later
  // throwing read is not taken for an absent binding because an earlier throw is already the run's failure.
  let throws = 0;
  const read = (target, name) => {
    touch();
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
  const refused = (refusal) => ({ refusal });
  for (const capability of requiredCapabilities(op, input)) {
    const before = throws;
    const bound = read(ports, capability);
    if (throws !== before) continue;
    if (bound === null || (typeof bound !== 'object' && typeof bound !== 'function')) {
      return refused(capabilityUnavailable(op, capability, 'which this host declared but did not bind'));
    }
    const methods = callsOf(op, capability, input);
    if (methods.length === 0) {
      pinned[capability] = bound;
      continue;
    }
    const port = {};
    for (const method of methods) {
      const failedBefore = throws;
      const fn = read(bound, method);
      if (throws !== failedBefore) continue;
      if (typeof fn !== 'function') return refused(capabilityUnavailable(op, capability, `which this host bound without a ${method} method`));
      port[method] = (...args) => Reflect.apply(fn, bound, args);
    }
    pinned[capability] = Object.freeze(port);
  }
  if (op.legacy && legacyPortRead) {
    const unbound = (why) => refused(capabilityUnavailable(op, LEGACY, why));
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
 * The run's facts (services.js, snapshot.js runFacts) with each function among them - the host's URL parser, its decoder - counted as
 * contact (`touch`) when called, as a port's are: the values are the host's, so calling one runs code the engine does not own.
 */
function countedFacts(facts, touch) {
  const counted = { ...facts };
  for (const [name, value] of Object.entries(facts)) {
    if (typeof value === 'function') counted[name] = (...args) => { touch(); return value(...args); };
  }
  return Object.freeze(counted);
}

/**
 * Whether this run of `op` does credential work: the operation declares that its tokens go to one capability's port (`op.tokens`),
 * and this input needs that port. Only such a run reads the token source, snapshots the identity, or reads the host's redactor; any
 * other run - every inline author's - never touches them, so a broken credential setup cannot fail work that sends nothing.
 */
const usesTokens = (op, input) => typeof op.tokens === 'string' && requiredCapabilities(op, input).includes(op.tokens);

/**
 * The context an operation's run() is handed: frozen, and holding only what its descriptor declares - so no operation can reach a
 * view (the services' facts, the run's tokens, the warning sink) it did not say it needs, and the crossings ratchet sees each one.
 *   input, copy - always;  ports - when it declares a capability or legacy members;  facts - when it declares a service;
 *   tokens      - when this run does credential work (usesTokens) and the host gave a token source;
 *   warn, failure (with CODES), safe, wrote, hosted, unsupported - when listed in `uses`.
 */
function operationContext(op, views) {
  const uses = op.uses || [];
  // Only app.plan, and only on the stock build CLI's own engine (create-with-profile.js), is told its spec copy is the command line's own.
  // It always holds its own boolean, false included, so its run never reads one a prototype supplies.
  const context = { input: views.input, copy: views.copy, ...(op.id === 'app.plan' ? { stockBuildCliPlan: views.stockBuildCliPlan === true } : {}) };
  // A native operation is handed the views over its invocation ports (native-views.js) in their place.
  if (op.native || op.legacy || op.capabilities.length || op.conditionalCapabilities.length) context.ports = views.ports;
  if (declaresServices(op)) context.facts = views.facts;
  if (views.tokens) context.tokens = views.tokens;
  if (uses.includes('warn')) context.warn = views.warn;
  if (uses.includes('failure')) Object.assign(context, { failure: views.failure, CODES: views.CODES });
  if (uses.includes('safe')) context.safe = views.safe;
  // An operation that changes no environment but writes a file says so here once it asked for a write it cannot show was refused
  // before writing: a failure after that, an identity change included, says what changed is not known (create-with-profile.js).
  if (uses.includes('wrote')) context.wrote = views.wrote;
  // Whether the run is hosted - decided from the profile when the engine was made, never by the caller - with the host's clock:
  // false on a local run. The general Web API answer (transport/web-api-request.js) reads it to decide what it answers.
  if (uses.includes('hosted')) context.hosted = views.hosted;
  // The early check of an authoring operation: a function that answers what in the input's spec a build would be refused for
  // (contract/unsupported-items.js). Null from an engine that makes no such check, whose runs have no such member: the command line's.
  if (uses.includes('unsupported') && views.unsupported !== null) context.unsupported = views.unsupported;
  return Object.freeze(context);
}

// Whether a run is hosted is the profile's (create-with-profile.js passes `profile.name !== 'local'`), never the caller's.
// The schema a run's successful answer is assembled from: on a hosted engine the operation's hosted result schema where it declares
// one (operations/registry.js hostedResult), else - and always on the command line - the one it always had.
const resultSchema = (op, hosted) => (hosted && op.hostedResult !== undefined ? op.hostedResult : op.result);
// The same with the early check's list, for a run that makes the check. The engine adds it, not the operation: a descriptor states only the
// answer every engine gives, and loads nothing for a list the command line never answers.
const answerSchema = (schema, early) => (early ? { ...schema, fields: { ...schema.fields, unsupported: early.UNSUPPORTED_RESULT }, always: [...(schema.always || []), 'unsupported'] } : schema);
// The `hosted` view: false on a local run, which so reads no clock for it; hosted, the host's clock as its token source keeps it,
// read only when asked (`now`), and none when the run has no token source.
const hostedView = (hosted, source) => (hosted ? Object.freeze({ now: source ? () => source.now() : null }) : false);
// The input an engine takes: the operation's own, less what only a hosted engine takes (operations/registry.js hostedInputs) on the
// command line - so what that one is described with, takes and refuses is what it was before there was such a property.
function inputOf(op, hosted) {
  if (hosted || op.hostedInputs === undefined) return op.input;
  return { ...op.input, properties: Object.fromEntries(Object.entries(op.input.properties).filter(([name]) => !op.hostedInputs.includes(name))) };
}
// What describe() hands out of an operation's input: a JSON copy of it, as it always did. On a hosted engine a property the operation
// describes in other words there (operations/registry.js hostedInputDescriptions, checked with the descriptor) takes those words, as
// its answer takes the hosted result schema (resultSchema above); the command line's description is the one it always had.
function describedInput(op, hosted) {
  const input = JSON.parse(JSON.stringify(inputOf(op, hosted)));
  if (!hosted || op.hostedInputDescriptions === undefined) return input;
  for (const name of Object.keys(op.hostedInputDescriptions)) input.properties[name].description = op.hostedInputDescriptions[name];
  return input;
}

module.exports = { USES, CONTEXT_VIEWS, pinLegacy, pinPorts, countedFacts, usesTokens, operationContext, resultSchema, answerSchema, hostedView, describedInput, inputOf };
