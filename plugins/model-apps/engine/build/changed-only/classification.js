'use strict';
// The read-only classification of a changed-only apply of a spec that grants (engine/build/apply-run.js), and the check that the run it
// admits still runs what was classified; and the overrides every changed-only decision takes (withOverrides), which the classification
// and the run (changed-only/flow.js) share.
//
// Grant admission is decided by what the run will actually execute: a no-op runs no writer and a pages-only apply runs the pages phase
// alone, so neither is admitted; a full build (every override and fallback included) is. The classification is made before the workspace
// is opened and reads what the run itself reads - the confined content hashes, the snapshot, the distrust markers, the teardowns in
// flight and the live identity (`deps.resolveLiveIdentity`, a GET-only read) - and writes nothing: no claim, no invalidation, no marker.
// Its answer is frozen and handed back to the run (`classified`), which re-reads all of it under the lease and stops, rather than switch
// branches, when anything it decided on has changed.
//
// `managed`: the protected branch builds in full with the phases it was handed and takes no decision from the snapshot, so it is only
// told what it observed there - the generation, or a proven absence - to fence its invalidation with (apply-snapshot-store.js
// invalidateSnapshot).
//
// The flow hands in its own store, content annotation and decision functions (`decide` is decideChangedOnly then withOverrides), so the
// classification and the run cannot disagree on anything but what they read.
const { usesCommandStates } = require('../../contract/command-state-contract.js');

// Why a changed-only apply runs whole while protected configuration is in play (the decision's reason, printed and in the result).
const PROTECTED_CONFIGURATION_FULL = 'protected configuration is in play (configurationIdentity "stable-v1", or configuration state in the binding store) \u2014 full build, so its checks run before any write and its changes are applied';
const COMMAND_STATES_FULL = 'the spec declares commandStates \u2014 full build, so every declared command row is read and its change approved before any write';

// The overrides every changed-only decision takes after decideChangedOnly, in the order the flow applies them: the same function decides for
// the classification below and for the run that executes it, so the two cannot disagree on anything but what they read.
function withOverrides(decided, { spec, opts, snapshot, managedCreateGate }) {
  let decision = decided;
  // Sample-data guard: the baseline records whether --sample-data was applied. If THIS run asks
  // for sample data but the eligible baseline did not seed it, a fast/noop would never seed the rows -
  // force a full build so the sample-data phase runs.
  if (opts.sampleData && snapshot && snapshot.sampleDataApplied !== true && (decision.decision === 'fast' || decision.decision === 'noop')) {
    decision = { ...decision, decision: 'full', reason: '--sample-data requested but the baseline did not seed rows \u2014 full build' };
  }
  // Protected configuration (configurationIdentity "stable-v1", or a binding store still holding configuration state) is checked only by
  // the full build: its debt sweep, its opt-in-removed stop and its read-only preflight run there, before the first write, and its edits
  // are applied there. The snapshot does not describe those rows (a bound row deleted, an unreadable store or an edit the protected path
  // refuses all leave the spec's slices as they were), so a fast or no-op decision would report success over a pending obligation.
  // build-model-app.js never runs this flow while its managed-create gate exists; this is the same rule for any other caller.
  if (managedCreateGate && (decision.decision === 'fast' || decision.decision === 'noop')) {
    decision = { ...decision, decision: 'full', reason: PROTECTED_CONFIGURATION_FULL };
  }
  // commandStates are applied only by a full build (host/command-state-run.js commandStateMode): it reads every declared row and asks for
  // approval of what it finds, which the snapshot cannot stand in for - a row edited in the designer since leaves the spec unchanged.
  if (usesCommandStates(spec) && (decision.decision === 'fast' || decision.decision === 'noop')) {
    decision = { ...decision, decision: 'full', reason: COMMAND_STATES_FULL };
  }
  return decision;
}

// What a run observes of the snapshot, in three states: `absent` (provably no file), `readable` (with its generation, which an older
// snapshot may not carry: null), or `unreadable` (a file there that does not parse, or one that could not be looked at). readSnapshot
// answers null for both an absent and an unreadable file, so the absence is proven separately; the store compares the same three states
// inside its own operation (invalidateSnapshot's `expectObserved`), and an unreadable observation is never the basis of a claim or an
// invalidation.
function observationOf(snapshot, store, ws) {
  if (snapshot) return { observedState: 'readable', observedGeneration: snapshot.generation || null };
  return { observedState: store.snapshotAbsent(ws) === true ? 'absent' : 'unreadable', observedGeneration: null };
}

async function classifyChangedOnly({ spec, opts, deps, managed, store, annotateContentHashes, decide }) {
  const ws = opts.workspaceDir;
  const snapshot = store.readSnapshot(ws);
  const { observedState, observedGeneration } = observationOf(snapshot, store, ws);
  // Only a proven absence counts as none: a file that is there but does not parse reads as null too, and is not absent.
  const observedAbsent = observedState === 'absent';
  if (managed) return Object.freeze({ observedGeneration, observedAbsent, observedState });
  const annotatedSpec = annotateContentHashes(spec, deps.readContent);
  const base = { observedGeneration, observedAbsent, observedState, digest: JSON.stringify(annotatedSpec) };
  // A teardown in flight stops the run itself (runChangedOnlyApplyHeld), before it builds anything: nothing to admit.
  if (store.teardownsInFlight(snapshot).length) return Object.freeze({ ...base, decision: 'teardown', reason: 'a teardown is running', selectedKeys: null, live: null });
  const live = await deps.resolveLiveIdentity();
  if (!live) return Object.freeze({ ...base, decision: 'full', reason: 'no live identity', selectedKeys: null, live: null });
  const decision = decide({ annotatedSpec, snapshot, live, distrust: store.readDistrust(ws) });
  return Object.freeze({ ...base, decision: decision.decision, reason: decision.reason, selectedKeys: decision.pageKeys ? Object.freeze([...decision.pageKeys]) : null, live: Object.freeze({ ...live }) });
}

// Whether what a classified run reads under its lease differs from what it was classified on: the snapshot's state and generation, the
// decision, the selected pages, or any content hash of the spec (the annotated spec carries them all). Compared before every branch, the
// no-op included. A snapshot that was unreadable and is still unreadable has not moved here; the claim and the invalidation that follow
// refuse it in the store.
function classificationMoved(classified, { snapshot, decision, annotatedSpec, store, ws }) {
  const now = observationOf(snapshot, store, ws);
  return now.observedState !== classified.observedState
    || now.observedGeneration !== classified.observedGeneration
    || decision.decision !== classified.decision
    || JSON.stringify(decision.pageKeys || null) !== JSON.stringify(classified.selectedKeys || null)
    || JSON.stringify(annotatedSpec) !== classified.digest;
}

// A classified run claims a first baseline only when it was classified over no snapshot AND the store still proves none under its lease
// (claimBaselineSnapshot requireAbsent): a snapshot file there when it looked - unreadable, or readable without a generation - removed by
// the time it claims is not the absence it decided on.
function claimStop(classified, log) {
  const msg = 'changed-only: this run found a snapshot file here when it was classified, so it does not claim the workspace as having none \u2014 re-run the build';
  log(`\u2717 ${msg}`);
  return { ok: false, errors: [msg], changedOnly: { decision: classified.decision, reason: 'the workspace was not classified as having no snapshot' } };
}

function classificationStop(classified, log) {
  const msg = 'changed-only: the workspace changed since this run classified it (a teardown, another build or an edit) \u2014 re-run the build';
  log(`\u2717 ${msg}`);
  return { ok: false, errors: [msg], changedOnly: { decision: classified.decision, reason: 'the workspace changed since this run classified it' } };
}

module.exports = { withOverrides, PROTECTED_CONFIGURATION_FULL, COMMAND_STATES_FULL, classifyChangedOnly, classificationMoved, classificationStop, claimStop };
