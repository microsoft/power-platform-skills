'use strict';

// workflow-effect-context.js — the transport side of a declared business rule's or process flow's workflow write.
//
// A workflow write cannot be told apart by its URL: a rule body update is
//   POST /api/data/v9.2/workflows(00000000-0000-0000-0000-000000000000)/Microsoft.Dynamics.CRM.UpdateProcessWithWfomJson
// whatever the rule, and the row it changes is `body.Entity.workflowid`. So the write is identified by the effect it
// carries out, not by a URL: host/managed-feature-contract.js `withWorkflowEffect` persists one effect record
// (host/managed-bindings.js `workflowEffects`) as definitely-unsent and runs the write through a view whose requests carry a
// context that holds that record (`workflowEffectFacets`). The client (host/sdk-http-client.js, `deps.workflowEffectGate`) asks the gate this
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
// carries it as its `workflowEffect` facet), and which context a request is judged in lives in
// engine/managed/workflow-effect-context.js, over what it is handed. This module is the Node host's binding: it supplies
// Node's hashing, tokens, byte decoding and URL parsing. It hands NO ambient context (run-scope-gates.js NO_AMBIENT_SLOT): a
// request is judged by the context its own scope carries, and one that carries none as a write outside every context — what
// the local route, which never opened one, always got. `runWithWorkflowEffect` keeps its export and refuses RUN_SCOPE_MISSING
// before `fn` runs, as on a host without async context; a run sends through a view built with `workflowEffectFacets(effect)`.

const crypto = require('node:crypto');
const engine = require('../../engine/context/workflow-effect-gate.js');
const { NO_AMBIENT_SLOT } = require('../../engine/context/run-scope-gates.js');
const { createWorkflowEffectContext, workflowEffectFacets, withWorkflowEffectView } = require('../../engine/managed/workflow-effect-context.js');

const { MISMATCH, WORKFLOW_STATES, headerValue } = engine;

const kit = engine.createWorkflowEffectKit({
  sha256Hex: (text) => crypto.createHash('sha256').update(text, 'utf8').digest('hex'),
  // The kit's own dispatch token, for the gates of the library's callers. A build's run transport, which is handed this kit
  // (host/build-write-parts.js `effectGates`), asks its gates to mint with its own entropy port instead, as when it made a kit of its own.
  newToken: () => crypto.randomUUID(),
  decodeText: (raw) => (Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw)),
  pathnameOf: (url) => {
    try { return new URL(url, 'https://contoso.crm.dynamics.com').pathname; } catch { return null; }
  },
});

const context = createWorkflowEffectContext({ kit, ambient: NO_AMBIENT_SLOT });

// Every export is a local name written out below, so an ES-module importer finds all fifteen (old-path-esm-exports.test.js): Node
// reads the names from this source, and a member expression in the list would hide it and every name after it.
const { requestBodySha256, classify: classifyWorkflowRequest, batchParts, parseBatch, apiPath } = kit;
const { currentWorkflowEffect, currentWorkflowContext, runWithWorkflowEffect, createWorkflowEffectGate, createRunWorkflowEffectGate } = context;

module.exports = {
  MISMATCH,
  WORKFLOW_STATES,
  requestBodySha256,
  currentWorkflowEffect,
  currentWorkflowContext,
  runWithWorkflowEffect,
  workflowEffectFacets,
  withWorkflowEffectView,
  createWorkflowEffectGate,
  createRunWorkflowEffectGate,
  classifyWorkflowRequest,
  batchParts,
  parseBatch,
  apiPath,
  headerValue,
};