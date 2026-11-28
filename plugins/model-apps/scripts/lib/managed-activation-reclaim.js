'use strict';
// The activation-only reclaim. A business rule or business process flow is created as a Draft, then activated by one
// conditional PATCH (If-Match: the version the create left). When that PATCH is answered 412 (the Draft's version moved
// before it landed), the attempt is left `state-pending`, its create acknowledged and its `state` effect definitely
// unsent. A later run on the engine route may send that one stored activation again only through a fresh claim
// (managed-bindings.js markSending `claim: 'reclaim'`), never as an unclaimed write: the claim moves the send window to a
// new epoch and arms the new invocation's witness, so the stale invocation that sent the refused PATCH can send nothing more.
//
// The claim is checked against what the run read BEFORE it read the Draft (`fingerprint`), compared again under the
// record lease: a reclaim decided on an old reading of the store must not send over a store that moved since. Pure: no
// file or network access, so the store and the host can both apply it to the record each holds.
const { canonicalJson, normalizeGuid } = require('../../engine/contract/canonical.js');
const { sha256Hex } = require('../../engine/support/sha256.js');

const WORKFLOW = new Set(['rule', 'bpf']);
const SETTLED = new Set(['confirmed', 'fulfilled']);
const HEX64 = /^[0-9a-f]{64}$/;
const sameRow = (a, b) => typeof a === 'string' && typeof b === 'string' && a !== '' && normalizeGuid(a) === normalizeGuid(b);

/**
 * What a reclaim was decided against: the sha256 of the group, the attempt and the group's workflow effects (the same
 * coverage as a dashboard create's resume fingerprint), and the envelope's revision. The digest alone misses a write to
 * another group, and a change later restored to identical content; the revision moves on every write to the file, so
 * the pair says the file is exactly as it was read.
 */
function fingerprint(envelope, family, key) {
  const group = envelope.groups.find((x) => x.family === family && x.key === key) || null;
  const attempt = envelope.attempts.find((x) => x.family === family && x.key === key) || null;
  const effects = (envelope.workflowEffects || []).filter((e) => e.family === family && e.key === key);
  return Object.freeze({ digest: sha256Hex(canonicalJson({ family, key, group, attempt, effects })), revision: envelope.revision });
}

const isObservation = (o) => !!o && typeof o === 'object' && Object.keys(o).length === 2 && typeof o.digest === 'string'
  && HEX64.test(o.digest) && Number.isSafeInteger(o.revision) && o.revision >= 0;

/**
 * The one stored activation a reclaim may send again, or null. Equality of the fingerprint proves the record unchanged,
 * not eligible, so the shape is required too: the attempt's own acknowledged create of a new rule or process-flow root
 * (nothing committed, no base), `state-pending` with an existing positive epoch, every owned effect settled but exactly
 * one: its `Active` state PATCH of that same root, never dispatched (a 412 answer returns it to definitely-unsent with no
 * dispatch token), carrying the ETag the create left as a nonempty string. Anything that may have reached the service, or
 * that is not this attempt's own activation, is never reclaimed.
 */
function reclaimableActivation(group, a, effects) {
  if (group || !a || !WORKFLOW.has(a.family) || a.dashboardCreate || a.baseGeneration !== null) return null;
  if (a.phase !== 'state-pending' || a.acknowledgedRoot !== true || !a.root || typeof a.root.id !== 'string') return null;
  const e = a.expected;
  if (!e || e.baseObservation !== null || e.baseProofSha256 !== null || !sameRow(e.rootId, a.root.id)) return null;
  const w = a.sendWindow;
  if (!w || !Number.isSafeInteger(w.epoch) || w.epoch < 1) return null;
  const owned = (effects || []).filter((x) => x.attemptToken === a.token);
  if (!owned.some((x) => x.effect === 'create' && x.state === 'confirmed' && sameRow(x.rowId, a.root.id))) return null;
  const open = owned.filter((x) => !SETTLED.has(x.state));
  const s = open.length === 1 ? open[0] : null;
  if (!s || s.effect !== 'state' || s.desiredState !== 'Active' || s.desiredSha256 !== null || s.state !== 'definitely-unsent' || s.dispatchToken !== null) return null;
  if (!s.request || s.request.method !== 'PATCH' || s.request.shape !== 'workflow-patch' || !sameRow(s.rowId, a.root.id)) return null;
  if (s.family !== a.family || s.key !== a.key || s.baseGeneration !== a.baseGeneration) return null;
  return typeof s.expectedVersion === 'string' && s.expectedVersion !== '' ? s : null;
}

/**
 * The claim's check under the record lease (markSending `claim: 'reclaim'`), on the record reread there. The observation
 * first: a file that moved since the run's reading (another run's claim or write, this run's own unrelated write, a
 * change restored to the same content) is `conflict`, and this run does not observe it again. Then the shape, which an
 * unchanged file still has to prove: otherwise `pending`. `fail(code, message)` answers the store's coded error.
 */
function admitReclaim(group, a, effects, { observed, observedNow, resumeObservation, fail }) {
  if (!observedNow || observedNow.digest !== resumeObservation.digest || observedNow.revision !== resumeObservation.revision) {
    throw fail('conflict', 'changed since its activation was read; it is not sent again in this run');
  }
  if (!(observed === true && reclaimableActivation(group, a, effects))) throw fail('pending', 'attempt is no longer an activation that was refused unsent; it is not sent again');
}

module.exports = { fingerprint, isObservation, reclaimableActivation, admitReclaim };
