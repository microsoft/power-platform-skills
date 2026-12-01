'use strict';

// workflow-effect-context.js — the transport side of a declared business rule's or process flow's workflow write.
//
// A workflow write cannot be told apart by its URL: a rule body update is
//   POST /api/data/v9.2/workflows(00000000-0000-0000-0000-000000000000)/Microsoft.Dynamics.CRM.UpdateProcessWithWfomJson
// whatever the rule, and the row it changes is `body.Entity.workflowid`. So the write is identified by the effect it
// carries out, not by a URL: lib/managed-feature-contract.js `withWorkflowEffect` persists one effect record
// (lib/managed-bindings.js `workflowEffects`) as definitely-unsent and runs the write inside an ambient (scripts/host/ambient-context.js)
// context that holds that record. The client (lib/sdk-http-client.js, `deps.workflowEffectGate`) asks the gate this
// module builds before every request:
//   - a read (GET, HEAD) always passes with its ordinary retry and spends nothing, even for a row whose earlier
//     write is uncertain: the fresh proof that settles an uncertain write needs those reads;
//   - inside a context, the one mutation that matches the effect (shape, row, body hash or state, `If-Match`) is sent
//     exactly once, marked dispatching before it leaves; any other mutation is refused unsent. The match is against
//     the persisted record, which the context must equal and whose attempt must still own it and be rooted at its
//     row: a context that is not the record sends nothing;
//   - a `$batch` is read whole (parseBatch); one the gate cannot read is refused inside a context;
//   - outside a context, a mutation passes as it always did, unless it targets a row whose persisted effect may have
//     been sent and is not yet confirmed (then an unreadable `$batch` is refused too, as it may target that row).
// Nothing builds a gate or opens a context until a rule or process flow is declared, so no request changes before then.
//
// The rules live in engine/context/workflow-effect-gate.js, where the context is passed explicitly (a request's scope
// carries it as its `workflowEffect` facet). This module is the Node host's adapter: it supplies Node's hashing, tokens,
// byte decoding and URL parsing, and keeps the ambient context for callers that still open one with `runWithWorkflowEffect`
// (scripts/host/ambient-context.js, the compatibility path, until they send through a view built with
// `workflowEffectFacets(effect)`). Precedence is strict (lib/run-scope-gates.js): a request that carries a scope is judged
// by that scope's context alone (none, when the scope names none: then as a write outside every context), and the ambient
// context is read only for a request that carries no scope, exactly as before.

const crypto = require('node:crypto');
const engine = require('../../engine/context/workflow-effect-gate.js');
const { ambient } = require('../host/ambient-context.js');
const { Lifetime, gateFacet, refuseUnusable, missingScope, liveAfterMark, liveAtLeave, runScoped, scopedView } = require('./run-scope-gates.js');

const { MISMATCH, WORKFLOW_STATES, headerValue, openWorkflowEffect } = engine;

const kit = engine.createWorkflowEffectKit({
  sha256Hex: (text) => crypto.createHash('sha256').update(text, 'utf8').digest('hex'),
  newToken: () => crypto.randomUUID(),
  decodeText: (raw) => (Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw)),
  pathnameOf: (url) => {
    try { return new URL(url, 'https://contoso.crm.dynamics.com').pathname; } catch { return null; }
  },
});

const als = new ambient.Store();

/** The effect record of the context the caller runs in, or null. */
function currentWorkflowEffect() {
  const ctx = als.getStore();
  return ctx ? ctx.effect : null;
}

/** The ambient context itself (`{ effect, … }`, openWorkflowEffect), or undefined: the deferred gate's strict-precedence read. */
const currentWorkflowContext = () => als.getStore();

/** Run `fn` inside the context of the persisted effect `effect` (a workflowEffects record). */
function runWithWorkflowEffect(effect, fn) {
  return als.run(openWorkflowEffect(effect), fn);
}

/**
 * The gate the client asks before each request (`deps.workflowEffectGate` of createAzHttpClient). `store` is the
 * managed binding handle (lib/managed-bindings.js) that holds the effects.
 */
function createWorkflowEffectGate({ store } = {}) {
  // The kit's gate is made WITHOUT its ambient fallback (it would read the ambient context for a scoped request that names
  // none); this screen decides which context the request is judged in, then hands the kit exactly that one.
  const gate = kit.createWorkflowEffectGate({ store });
  const screened = Object.create(gate);
  screened.screen = (req = {}) => {
    const context = contextScope(req);
    const handle = gate.screen({ ...req, scope: context });
    // A run's own context (a view's facet) is checked again once its dispatch mark has been waited for: the run may end while
    // the write waits there, and the write must then not leave. The ambient context has no end of its own (an async
    // descendant of runWithWorkflowEffect keeps it, as it always did), so today's route is screened exactly as before.
    const own = context && Lifetime.marked(context.workflowEffect) ? context.workflowEffect : null;
    if (!own || !handle || typeof handle.dispatching !== 'function') return handle;
    const m = String(req.method || 'GET').toUpperCase();
    const checked = Object.create(handle);
    checked.dispatching = () => liveAfterMark(() => handle.dispatching(), own, `a ${m} of a workflow`);
    // And once more in the turn the client hands it over (engine/transport/send-hooks.js `leaving`): the run may end after the
    // mark's check and before the client resumes.
    checked.leaving = liveAtLeave(own, `a ${m} of a workflow`);
    return checked;
  };
  return screened;
}

// The scope the kit judges `req` in: its own context when it carries a scope (an ended one refuses a write unsent: the
// operation that opened it is over, so the send-once it counted is no longer watched), else the ambient context. A scoped
// write that names no context while it runs inside an ambient one is refused unsent (lib/run-scope-gates.js `missing`).
function contextScope(req) {
  const { scoped, value, missing } = gateFacet(req.scope, 'workflowEffect', als.getStore() || undefined);
  const m = String(req.method || 'GET').toUpperCase();
  if (missing && m !== 'GET' && m !== 'HEAD') throw missingScope(`a ${m} of a workflow`, 'workflow effect');
  if (scoped && value !== undefined && m !== 'GET' && m !== 'HEAD') refuseUnusable(value, () => true, `a ${m} of a workflow`);
  return value === undefined ? null : { workflowEffect: value };
}

/**
 * The facets a run's view is built with (engine/context/request-scope.js scopedClient): every request sent through the view
 * is judged in the context of the persisted effect `effect`, as runWithWorkflowEffect judges the requests of its call, and
 * the operation's `end()`, called when the write settles, by value or by throw (lib/run-scope-gates.js runScoped): a write
 * sent later through the view is refused unsent, as one sent after runWithWorkflowEffect returned has no context.
 */
function workflowEffectFacets(effect) {
  const context = Lifetime.open(openWorkflowEffect(effect));
  return Object.freeze({ facets: Object.freeze({ workflowEffect: context }), end: () => Lifetime.end(context) });
}

/**
 * runWithWorkflowEffect over a view: `fn(view)` runs with the effect's facets open, and `view(target)` (lib/run-scope-gates.js
 * scopedView: a client, or an SDK whose every derived SDK, solution-bound included, keeps them) sends inside its context. The
 * facets end when `fn` settles, so a write sent later through the view is refused unsent.
 */
function withWorkflowEffectView(effect, fn) {
  const run = workflowEffectFacets(effect);
  return runScoped(run, fn, (target) => scopedView(target, run.facets));
}

/**
 * The gate a gate run's client is made with (engine/gates/gate-run.js `decisions`): the same screen over `store`, with NO
 * ambient fallback. A run's requests carry their context on their tickets, so an effect opened by runWithWorkflowEffect around
 * a call of such a client must not reach its screen.
 */
function createRunWorkflowEffectGate({ store } = {}) {
  return kit.createWorkflowEffectGate({ store });
}

module.exports = {
  MISMATCH,
  WORKFLOW_STATES,
  requestBodySha256: kit.requestBodySha256,
  currentWorkflowEffect,
  currentWorkflowContext,
  runWithWorkflowEffect,
  workflowEffectFacets,
  withWorkflowEffectView,
  createWorkflowEffectGate,
  createRunWorkflowEffectGate,
  classifyWorkflowRequest: kit.classify,
  batchParts: kit.batchParts,
  parseBatch: kit.parseBatch,
  apiPath: kit.apiPath,
  headerValue,
};