'use strict';
// The operation registry: the one list of what the engine can do. Each entry declares
//   id                       — stable name ('area.verb'); hosts, profiles and generated tool definitions key on it;
//   summary                  — one sentence, written for the person or agent choosing an operation;
//   input                    — the JSON-schema-like shape of its input (input-shape.js checks it);
//   mutates                  — whether it can change an environment;
//   publishes                — true when it writes files into a folder the caller owns (an App Spec, a page tree), replacing what
//                              is there, through the publication the engine opens for it (native views 'staging.*'). Apart from
//                              `mutates` so a host can tell "asks before it writes your files" from "changes the environment"; a
//                              failed run's outcome is read from that publication's evidence, so it is not blind as a mutation is;
//   capabilities             — the optional ports it always needs; conditionalCapabilities — those a given input adds
//                              ({ capability, when, applies(input) }: `when` is the condition in words, for the catalogue);
//   calls                    — the methods run() calls on a capability's port ({ capability: [method, …] }); a capability with
//                              none listed is presence only. The engine reads each needed port and each listed method once, checks
//                              them, and hands run() those pinned bindings — so what was checked is what is called;
//   legacy                   — the members of the legacy port run() still delegates to while its logic lives in scripts/ (a
//                              migration seam, not a capability); an operation that lists none is never handed the port;
//   native                   — true when its work runs in the engine over the host's per-call invocation ports (native-views.js)
//                              rather than a legacy port: it is admitted on what that invocation offers and handed views over it;
//   views                    — a native operation's views ('<group>.<member>', contract/native-views.js): the members of the views it
//                              is handed, and the only ones — a view it does not list is not there to call. Checked at load;
//   services                 — the engine services (services.js: 'url', 'facts') it always needs; conditionalServices — those a
//                              given input adds ({ services, when, applies(input) }). A run that needs one the host did not give
//                              is refused at admission (SERVICE_UNAVAILABLE), and describe() offers no operation whose own are absent;
//   uses                     — the views beyond its input, ports and services that run() is handed: 'warn', 'failure' (with
//                              CODES), 'safe' (bindings.js operationContext);
//   tokens                   — the capability whose port its run's tokens go to; only a run whose input needs that port reads the
//                              token source, the identity or the redactor (bindings.js usesTokens);
//   features                 — 'spec' when every App Spec feature the input spec uses must be allowed, 'none' when it only reads;
//   run(ctx)                 — the work, handed a frozen context of exactly what it declares — never the mode name;
//   result                   — the schema of its successful answer (result-schema.js): each field's type and text class, from which a
//                              safe answer is assembled. Checked here, at load: an operation without one, or with a broken one, is
//                              the engine's defect and stops the engine loading rather than a run.
// Order is the catalogue order. The list itself is generated (./index.js) from one declaration file per operation,
// engine/operations/catalog/<id>.json, so registering an operation edits only that operation's own files.

const { checkSchema } = require('../contract/result-schema.js');
const { viewsProblem } = require('../contract/native-views.js');
const { REQUEST_OPERATIONS, POLICY_ONLY_OPERATIONS } = require('../contract/request-policy.js');

const { OPERATIONS, IMPLEMENTATIONS } = require('./index.js');

/**
 * A descriptor's defects, thrown: the engine's own, so it stops loading rather than failing a run.
 * @param {object} op
 */
function checkDescriptor(op) {
  checkSchema(op.result, op.id);
  // A method listed for a capability the operation never needs could not be checked before the call it names, so it is a defect here.
  const needed = [...op.capabilities, ...op.conditionalCapabilities.map((c) => c.capability)];
  for (const [capability, methods] of Object.entries(op.calls || {})) {
    if (!needed.includes(capability) || !Array.isArray(methods) || !methods.every((m) => typeof m === 'string')) {
      throw new TypeError(`operation '${op.id}': calls.${capability} must list method names of a capability it needs`);
    }
  }
  if (op.legacy !== undefined && !(Array.isArray(op.legacy) && op.legacy.length && op.legacy.every((m) => typeof m === 'string'))) {
    throw new TypeError(`operation '${op.id}': legacy must list the legacy members it calls`);
  }
  if (op.publishes !== undefined && !(op.publishes === true && op.native === true && (op.views || []).includes('staging.open'))) {
    throw new TypeError(`operation '${op.id}': publishes is true only for a native operation handed the staging views it publishes through`);
  }
  const views = viewsProblem(op);
  if (views) throw new TypeError(`operation '${op.id}': ${views}`);
}

for (const op of OPERATIONS) checkDescriptor(op);

// Callable (registered here) and policy only are the two halves of the policy's request names: a name in both, or in neither, would
// make describe() and the OPERATION_NOT_CALLABLE refusal say something the engine does not do.
const misfiled = REQUEST_OPERATIONS.filter((id) => OPERATIONS.some((op) => op.id === id) === POLICY_ONLY_OPERATIONS.includes(id));
if (misfiled.length) throw new TypeError(`engine: request operations neither registered nor policy only, or both, in contract/request-policy.js: ${misfiled.join(', ')}`);

// The generated index lists each registered operation's implementation (and only theirs): a missing or stray entry is the generator
// out of date, which would run an operation without first loading what it needs.
const implementationIds = Object.keys(IMPLEMENTATIONS);
if (implementationIds.length !== OPERATIONS.length || OPERATIONS.some((op) => !Object.prototype.hasOwnProperty.call(IMPLEMENTATIONS, op.id))) {
  throw new TypeError('engine: engine/operations/index.js IMPLEMENTATIONS does not list exactly the registered operations; regenerate it');
}

/** @param {string} id */
function findOperation(id) {
  return OPERATIONS.find((op) => op.id === id);
}

/**
 * Loads what a registered operation needs only to run (index.js IMPLEMENTATIONS), before its run. Before this, every operation's
 * implementation was loaded with the registry, so any process that created an engine loaded and held all of them. A module that
 * fails to load throws here what it threw at engine creation before: the same error (message and code), now at the operation's
 * runs rather than at creation. Node keeps no module whose evaluation threw, so each later run tries it again and fails alike, and
 * the other operations keep running. Once loaded, a module is in the require cache and this is a lookup.
 * @param {object} op a registered operation
 */
function loadImplementation(op) {
  IMPLEMENTATIONS[op.id]();
}

module.exports = { OPERATIONS, findOperation, checkDescriptor, loadImplementation };
