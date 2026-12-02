'use strict';

// managed-feature-contract.js — the one settlement path of a declared form, dashboard, business rule or process flow.
//
// A managed artifact is a group: a root row plus children (form controls, dashboard tiles, rule slots, process
// stages) whose ids the store binds together. The shipped single-record path (reconcile-common.js
// createFeatureSettlement) records bindings one at a time, so a crash between two records leaves the old root bound
// with only some of its new children — and a crash after the remote write but before any record leaves nothing that
// says what was sent. runManagedFeature closes both:
//   1. register the artifact's scopes and ids with the publication barrier (not a block), and run the feature's
//      preflight — on every path, recovery included;
//   2. resolve and plan; a proved no-op ensures membership and changes nothing else;
//   3. persist an attempt (prepareAttempt, with the original declaration it commits beside the feature's state) and
//      hold its scopes under the attempt's token, then persist the complete expected proof (markSending) BEFORE the
//      one push — a failed store write means the push is not sent; neither write is made over a publish of the group
//      that may have been sent;
//   4. apply the change once, prove it from a fresh read against the stored expected proof (never against today's
//      declaration), require adoption approval for a root whose create was never acknowledged, ensure solution
//      membership, and commit the whole group in one atomic store write;
//   5. release only this attempt's hold.
// A pending attempt found on disk is recovered (recoverManagedAttempt) by its stored expected proof, without sending
// again — except an attempt whose durable send window proves none of its mutations was carried out (sent through a
// send observer, createAttemptSendObserver), which continues under its own token, and a create the feature shows was
// never made (`resumeCreate`), which is sent again under its own token and ids.
// A prepared attempt that never reached markSending, met by a no-op plan, is retired (retireUnsentAttempt).
// A required failure (preflight, resolve, plan, proof, adoption consent, membership, an unsettled dashboard creation
// record) quarantines the artifact's scopes for the rest of the invocation; any other failure keeps the hold. Either
// way the attempt stays on disk, the bindings do not advance, and the build stops with the halt the caller's factory
// makes.
//
// Nothing calls this module until a declared form, dashboard, rule or process flow is wired to it.
//
// The contract itself is engine/managed/managed-feature-contract.js, which reaches nothing outside its arguments but what it
// is handed. This file is the Node host's one instance of it, handed what the module always read here:
//   - the receipt store: an ambient store made per send observer (scripts/host/ambient-context.js), constructed and called
//     from this file, so a create receipt is still read at the moment of each request and still attributed to this file;
//   - the transport a send observer wraps by default: lib/dataverse-auth.js makeRequest, asked only when none is given;
//   - a timer for the wait between a publish's read-backs, and node:crypto randomUUID for a dispatch token none was handed;
//   - the declaration check bound to this host's output redaction (lib/managed-bindings.js checkDeclaration);
//   - the answer rules over Node's hashing, Buffer and URL (lib/dashboard-create-answers.js).
// One instance per process, so the table of the dispatches a fresh run's confirmation pass already read stays process-wide.
// The exports stay a plain object, member for member as before.

// Loaded first and read once, as the contract always did: requiring the contract still makes the one workflow-effect store that
// module keeps (scripts/lib/workflow-effect-context.js) at the moment it always did, and withWorkflowEffect still reaches that
// module's withWorkflowEffectView as it stood when the contract loaded.
const { withWorkflowEffectView } = require('./workflow-effect-context.js');
const { ambient } = require('../host/ambient-context.js');
const E = require('../../engine/managed/managed-feature-contract.js');

const M = E.createManagedFeatureContract({
  receiptStore() {
    const store = new ambient.Store();
    return { read: () => store.getStore(), run: (value, fn) => store.run(value, fn) };
  },
  defaultTransport: () => require('./dataverse-auth.js').makeRequest,
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  newToken: () => require('node:crypto').randomUUID(),
  workflowEffect: { withWorkflowEffectView },
  checkDeclaration: require('./managed-bindings.js').checkDeclaration,
  answers: require('./dashboard-create-answers.js'),
});

// Every export is a local name written out below: Node finds the named exports an ES-module importer sees by reading this
// source, not by running it, so a member expression or an arrow in the list would hide the name (old-path-esm-exports.test.js).
const {
  PUBLICATION_UNVERIFIED, publishAnswerProvesPublication, PUBLICATION_UNCONFIRMED, PUBLICATION_REFUSED, LAYER_READER_MISSING, CREATION_RECORD_UNSETTLED,
  attemptProvenUnsent, rowsCreatedByAttempt, existingRowDispatches, editSwitchRequired, WORKFLOW_EDIT_REFUSED, WORKFLOW_EFFECT_FULFILLED, settleDelays,
  PUBLICATION_SETTLE_DELAYS_MS,
} = E;
const { notStartedAnswer, dataverseErrorCode, receiptOwns, createAnswered, receiptRefused } = M;
const runManagedFeature = (args, reclaim = null) => M.runManagedFeature(args, reclaim);
const createAttemptSendObserver = () => M.createAttemptSendObserver();
const withWorkflowEffect = (args, fn) => M.withWorkflowEffect(args, fn);
const publishManagedScope = (options) => M.publishManagedScope(options);
const settleSleep = (settle) => M.settleSleep(settle);
const confirmUncertainPublication = (options) => M.confirmUncertainPublication(options);

module.exports = {
  PUBLICATION_UNVERIFIED,
  publishAnswerProvesPublication,
  PUBLICATION_UNCONFIRMED,
  PUBLICATION_REFUSED,
  LAYER_READER_MISSING,
  CREATION_RECORD_UNSETTLED,
  runManagedFeature,
  createAttemptSendObserver,
  attemptProvenUnsent,
  notStartedAnswer,
  dataverseErrorCode,
  // The receipt's content rules, read by the explicit route's dispatch kit too (engine/gates/dispatch-facets.js), so both
  // routes decide on one definition.
  receiptOwns,
  createAnswered,
  receiptRefused,
  rowsCreatedByAttempt,
  existingRowDispatches,
  editSwitchRequired,
  WORKFLOW_EDIT_REFUSED,
  WORKFLOW_EFFECT_FULFILLED,
  withWorkflowEffect,
  publishManagedScope, settleDelays, settleSleep,
  PUBLICATION_SETTLE_DELAYS_MS,
  confirmUncertainPublication,
};