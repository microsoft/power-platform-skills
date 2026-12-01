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
// `workflowEffectFacets(effect)`). A request that carries an explicit context is judged by it; one that does not is judged
// by the ambient context, exactly as before.

const crypto = require('node:crypto');
const engine = require('../../engine/context/workflow-effect-gate.js');
const { ambient } = require('../host/ambient-context.js');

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

/** Run `fn` inside the context of the persisted effect `effect` (a workflowEffects record). */
function runWithWorkflowEffect(effect, fn) {
  return als.run(openWorkflowEffect(effect), fn);
}

/**
 * The gate the client asks before each request (`deps.workflowEffectGate` of createAzHttpClient). `store` is the
 * managed binding handle (lib/managed-bindings.js) that holds the effects.
 */
function createWorkflowEffectGate({ store } = {}) {
  return kit.createWorkflowEffectGate({ store, ambient: () => als.getStore() || null });
}

/**
 * The facets a run's view is built with (engine/context/request-scope.js scopedClient): every request sent through the view
 * is judged in the context of the persisted effect `effect`, as runWithWorkflowEffect judges the requests of its call.
 */
const workflowEffectFacets = (effect) => ({ workflowEffect: openWorkflowEffect(effect) });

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
  runWithWorkflowEffect,
  workflowEffectFacets,
  createWorkflowEffectGate,
  createRunWorkflowEffectGate,
  classifyWorkflowRequest: kit.classify,
  batchParts: kit.batchParts,
  parseBatch: kit.parseBatch,
  apiPath: kit.apiPath,
  headerValue,
};