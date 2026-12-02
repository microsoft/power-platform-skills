'use strict';

// The workflow effect context of a declared business rule's or process flow's workflow write, over what it is handed: the
// effect kit (engine/context/workflow-effect-gate.js createWorkflowEffectKit, made over a host's hashing, tokens, byte
// decoding and URL parsing) and the ambient context's two operations, `read()` and `run(context, fn)`. The rules of the gate
// are the kit's; this module decides which context a request is judged in. A request that carries a scope is judged by that
// scope's context alone (none, when the scope names none: then as a write outside every context), and the ambient context is
// read only for a request that carries no scope (run-scope-gates.js, strict precedence).
//
// The ambient context is handed in as closures, never as a store: the Node host keeps its AsyncLocalStorage constructed and
// called by its own library file (lib/workflow-effect-context.js), so the context is still read at the moment of each request,
// as it always was. A host without async context hands a read that answers undefined and a run that refuses (RUN_SCOPE_MISSING):
// a run there carries its context on its requests (workflowEffectFacets, withWorkflowEffectView), which need no ambient at all.

const { openWorkflowEffect } = require('../context/workflow-effect-gate.js');
const { Lifetime, gateFacet, refuseUnusable, missingScope, liveAfterMark, liveAtLeave, runScoped, scopedView } = require('../context/run-scope-gates.js');
const { PORT_MISSING } = require('../support/required-ports.js');

/**
 * The facets a run's view is built with (engine/context/request-scope.js scopedClient): every request sent through the view
 * is judged in the context of the persisted effect `effect`, as runWithWorkflowEffect judges the requests of its call, and
 * the operation's `end()`, called when the write settles, by value or by throw (run-scope-gates.js runScoped): a write
 * sent later through the view is refused unsent, as one sent after runWithWorkflowEffect returned has no context.
 */
function workflowEffectFacets(effect) {
  const context = Lifetime.open(openWorkflowEffect(effect));
  return Object.freeze({ facets: Object.freeze({ workflowEffect: context }), end: () => Lifetime.end(context) });
}

/**
 * runWithWorkflowEffect over a view: `fn(view)` runs with the effect's facets open, and `view(target)` (run-scope-gates.js
 * scopedView: a client, or an SDK whose every derived SDK, solution-bound included, keeps them) sends inside its context. The
 * facets end when `fn` settles, so a write sent later through the view is refused unsent.
 */
function withWorkflowEffectView(effect, fn) {
  const run = workflowEffectFacets(effect);
  return runScoped(run, fn, (target) => scopedView(target, run.facets));
}

/**
 * The context over `kit` and `ambient` ({ read, run }), each read once here. Answers the context operations of the library's
 * surface; the kit's own pure members (requestBodySha256, classify, batchParts, parseBatch, apiPath) are the caller's to take
 * from the kit.
 */
function createWorkflowEffectContext(host) {
  // Each member is read once and kept as the host's own function, called bare as before; one that is missing, null, not a function
  // or whose read throws (a getter, a revoked Proxy) is refused by name before anything is made (PORT_MISSING, the refusal of
  // engine/support/required-ports.js), never met later as a TypeError of a request.
  const readOnce = (holder, key) => {
    if (holder === null || (typeof holder !== 'object' && typeof holder !== 'function')) return undefined;
    try { return holder[key]; } catch { return undefined; }
  };
  const kit = readOnce(host, 'kit');
  const ambient = readOnce(host, 'ambient');
  const taken = { 'kit.createWorkflowEffectGate': readOnce(kit, 'createWorkflowEffectGate'), 'ambient.read': readOnce(ambient, 'read'), 'ambient.run': readOnce(ambient, 'run') };
  const missing = Object.keys(taken).filter((name) => typeof taken[name] !== 'function');
  if (missing.length) {
    throw Object.assign(new TypeError(`createWorkflowEffectContext: the host must supply ${missing.join(', ')}`), { code: PORT_MISSING, ports: Object.freeze(missing) });
  }
  const { 'kit.createWorkflowEffectGate': createKitGate, 'ambient.read': read, 'ambient.run': run } = taken;

  /** The effect record of the context the caller runs in, or null. */
  function currentWorkflowEffect() {
    const ctx = read();
    return ctx ? ctx.effect : null;
  }

  /** The ambient context itself (`{ effect, … }`, openWorkflowEffect), or undefined: the deferred gate's strict-precedence read. */
  const currentWorkflowContext = () => read();

  /** Run `fn` inside the context of the persisted effect `effect` (a workflowEffects record). */
  function runWithWorkflowEffect(effect, fn) {
    return run(openWorkflowEffect(effect), fn);
  }

  // The scope the kit judges `req` in: its own context when it carries a scope (an ended one refuses a write unsent: the
  // operation that opened it is over, so the send-once it counted is no longer watched), else the ambient context. A scoped
  // write that names no context while it runs inside an ambient one is refused unsent (run-scope-gates.js `missing`).
  function contextScope(req) {
    const { scoped, value, missing } = gateFacet(req.scope, 'workflowEffect', read() || undefined);
    const m = String(req.method || 'GET').toUpperCase();
    if (missing && m !== 'GET' && m !== 'HEAD') throw missingScope(`a ${m} of a workflow`, 'workflow effect');
    if (scoped && value !== undefined && m !== 'GET' && m !== 'HEAD') refuseUnusable(value, () => true, `a ${m} of a workflow`);
    return value === undefined ? null : { workflowEffect: value };
  }

  /**
   * The gate the client asks before each request (`deps.workflowEffectGate` of createAzHttpClient). `store` is the
   * managed binding handle (lib/managed-bindings.js) that holds the effects.
   */
  function createWorkflowEffectGate({ store } = {}) {
    // The kit's gate is made WITHOUT its ambient fallback (it would read the ambient context for a scoped request that names
    // none); this screen decides which context the request is judged in, then hands the kit exactly that one.
    const gate = createKitGate({ store });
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

  /**
   * The gate a gate run's client is made with (engine/gates/gate-run.js `decisions`): the same screen over `store`, with NO
   * ambient fallback. A run's requests carry their context on their tickets, so an effect opened by runWithWorkflowEffect around
   * a call of such a client must not reach its screen. A caller's own `newToken` is handed on as given (the kit's gate).
   */
  function createRunWorkflowEffectGate({ store, newToken } = {}) {
    return createKitGate(newToken === undefined ? { store } : { store, newToken });
  }

  return Object.freeze({ currentWorkflowEffect, currentWorkflowContext, runWithWorkflowEffect, createWorkflowEffectGate, createRunWorkflowEffectGate });
}

module.exports = { createWorkflowEffectContext, workflowEffectFacets, withWorkflowEffectView };
