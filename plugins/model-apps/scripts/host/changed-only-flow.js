'use strict';
// The `--changed-only` orchestration flow at the path the released plugin loaded it from. Its rules live in
// engine/build/changed-only/flow.js, made here once, when this module loads, over Node: the apply-snapshot store and the app's build
// lease (files under locks), the envelope's generation minting (crypto.randomUUID), the spec's content hashes (the app's source
// files), the configuration create receipt guard, Date.now and an Atomics.wait sleep. Each port is an arrow that reads the module it
// binds when it is called, as the module's `store.readSnapshot(...)` did: a test that replaces a member of the store
// (t.mock.method) is still the one the flow calls. What the flow does, and why, is said in the rules. The exports are written out by
// name, in the order they had, so the shape a caller of this path reads is the one it always was.
// Required in the order the module required them before its rules moved, so a command loads every module where it always did
// (sdk-build-entry.test.js): the engine modules required bare here are the rules' own, loaded first only for their place.
const { annotateContentHashes } = require('./content-hash.js');
require('../../engine/build/changed-only/classify.js');
const snap = require('./apply-snapshot.js');
const store = require('./apply-snapshot-store.js');
require('../../engine/build/changed-only/snapshot-index.js');
require('../../engine/support/own-keys.js');
require('../../engine/contract/odata.js');
const { withAppBuildLease, applyWorkspaceOf } = require('./app-operation-lease.js');
require('../../engine/contract/app-unique-name.js');
require('../../engine/contract/command-state-contract.js');
const { assertConfigurationCreatesClear } = require('./configuration-create-guard.js');
const { createChangedOnlyFlow, PROTECTED_CONFIGURATION_FULL, COMMAND_STATES_FULL } = require('../../engine/build/changed-only/flow.js');

const {
  decideChangedOnly, resolveLiveIdentity, assembleBaselineSnapshot, assembleFastSnapshot, runChangedOnlyApply, fullApplyOpts, distrustWorkspace,
} = createChangedOnlyFlow({
  snapshotStore: {
    readSnapshot: (...args) => store.readSnapshot(...args),
    readDistrust: (...args) => store.readDistrust(...args),
    teardownsInFlight: (...args) => store.teardownsInFlight(...args),
    teardownStaleMs: () => store.TEARDOWN_STALE_MS,
    claimBaselineSnapshot: (...args) => store.claimBaselineSnapshot(...args),
    invalidateSnapshot: (...args) => store.invalidateSnapshot(...args),
    dropBaselineClaim: (...args) => store.dropBaselineClaim(...args),
    casWriteSnapshot: (...args) => store.casWriteSnapshot(...args),
    clearDistrust: (...args) => store.clearDistrust(...args),
    snapshotAbsent: (...args) => store.snapshotAbsent(...args),
    markDistrusted: (...args) => store.markDistrusted(...args),
  },
  lease: {
    withAppBuildLease: (...args) => withAppBuildLease(...args),
    applyWorkspaceOf: (...args) => applyWorkspaceOf(...args),
  },
  generations: {
    newGeneration: (...args) => snap.newGeneration(...args),
    // The maker is read off the module before the identity is built, as `snap.makeEnvelope({ ... })` read it (flow.js passes a producer).
    makeEnvelope: (identity) => {
      const make = snap.makeEnvelope;
      return Reflect.apply(make, snap, [identity()]);
    },
    bumpGeneration: (...args) => snap.bumpGeneration(...args),
  },
  annotateContentHashes: (...args) => annotateContentHashes(...args),
  assertConfigurationCreatesClear: (...args) => assertConfigurationCreatesClear(...args),
  clock: () => Date.now(),
  // A blocking wait of `ms`: the flow is synchronous between its two invalidate attempts, as the module was.
  sleep: (ms) => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); },
}, { hasPendingPrimaryLengths: (spec, opts, envUrl) => {
  if (!spec.entities?.length) return false;
  // Only a missing directory rules out a pending receipt. Let the store handle every other filesystem result.
  try { require('node:fs').lstatSync(require('node:path').join(opts.workspaceDir, 'primary-length-receipts')); } catch (error) { if (error.code === 'ENOENT') return false; }
  const receipts = require('./primary-length-receipts.js').openPrimaryLengthReceipts({ workspaceDir: opts.workspaceDir, environment: opts.env || envUrl, solution: spec.solution.uniqueName, app: require('../../engine/contract/app-unique-name.js').appUniqueName(spec) });
  return spec.entities.some((e) => receipts.read(e.schemaName.toLowerCase()));
} });

module.exports = {
  decideChangedOnly,
  resolveLiveIdentity,
  assembleBaselineSnapshot,
  assembleFastSnapshot,
  runChangedOnlyApply,
  fullApplyOpts,
  distrustWorkspace,
  PROTECTED_CONFIGURATION_FULL,
  COMMAND_STATES_FULL,
};