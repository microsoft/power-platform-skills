'use strict';
// CONTINUING A DASHBOARD CREATE THE SERVICE PROTECTION LIMITS REFUSED. A dashboard create answered by a 429 carrying one of the
// service protection codes (https://learn.microsoft.com/power-apps/developer/data-platform/api-limits) did not start, and the send
// observer notes it so on the attempt's own window (managed-feature-contract.js receiptedCreate, engine/gates/dispatch-facets.js
// delivered). When every send of the attempt was answered that way the store itself proves nothing of it was carried out
// (engine/managed/binding-facts.js attemptProvenUnsent), and the next run continues the create under the same attempt in a new epoch
// (markSending claim 'continue', checked again under the store's lease). The maker's copy is then still this build's own create
// draft, never sent: dashboard-reconcile.js preflightDashboard isolates it as it isolates an acknowledged create's draft, with no
// adoption approval, no adoption digest and no read of the row's presence. The copy is never written; the scope rechecks it
// before the create is sent again, before the membership and before the commit (assertSourceUnchanged).
//
// Required lazily: by dashboard-reconcile.js retainedCreateDraft, only for a copy no acknowledged create explains once a refusal is
// noted, and by dashboard-recovery-workspace.js unknownWriteMessage, for any dashboard create whose outcome the SDK did not report.
const { canonicalJson } = require('../../contract/declared-reconcile.js');
const { rateLimitedCreate } = require('../../transport/answer-evidence.js'); const { answerBeneath } = require('../../support/push-facts.js');
const { attemptProvenUnsent } = require('../../managed/binding-facts.js');
const { textSha256 } = require('./text-digest.js');

const KIND = 'dashboard';
const HEX64 = /^[0-9a-f]{64}$/;
const guid = (v) => (typeof v === 'string' ? v.replace(/[{}]/g, '').toLowerCase() : '');
const sha = (v) => textSha256(canonicalJson(v));

/**
 * Is the pending attempt `a` the create of dashboard `key`'s new root `id` that the store proves never started? All of:
 *   - a create of a new root: no committed generation under it, no base observation or base proof, its root at `id`;
 *   - its create receipt names that root, was dispatched (a dispatch token) in the window's current epoch, holds a draft hash
 *     and was never acknowledged;
 *   - the window holds at least one durable not-started note, and the attempt as a whole is proved unsent
 *     (attemptProvenUnsent: nothing possibly carried out, no dispatched row or effect, every owned effect unsent).
 * A window at zero alone is not enough: an attempt of an older build that never noted a refusal stays the maker's to adopt.
 */
function provenRefusedCreate(a, effects, key, id) {
  if (!a || a.family !== KIND || a.key !== key || a.baseGeneration !== null || !a.expected || !a.root || guid(a.root.id) !== id) return false;
  if (a.expected.baseObservation !== null || a.expected.baseProofSha256 !== null) return false;
  const d = a.dashboardCreate;
  const w = a.sendWindow;
  if (!d || typeof d !== 'object' || d.acknowledged !== false || typeof d.dispatchToken !== 'string' || !d.dispatchToken) return false;
  if (guid(d.rootId) !== id || !HEX64.test(d.draftSha256) || !w || w.epoch !== d.sendEpoch) return false;
  return Number.isSafeInteger(w.notStarted) && w.notStarted >= 1 && attemptProvenUnsent(a, effects);
}

/**
 * The draft hash to isolate the maker's copy at `id` under when it is, whole, the still-pending draft of the create the store
 * proves never started (provenRefusedCreate); null otherwise, and the caller's adoption path and refusals stand. `s` is the
 * dashboard's settle state: its key and the workspace scope to isolate in. Nothing is normalised first: any change refuses.
 */
async function reopenedDraft(s, id, { committed, pending, effects }) {
  const scope = s.workspaceScope;
  if (committed || !scope || typeof scope.activateIsolated !== 'function' || !provenRefusedCreate(pending, effects, s.key, id)) return null;
  const want = pending.dashboardCreate.draftSha256;
  let local;
  try {
    // Loaded here, not at the top: a create's failure words need none of the stable-identity modules creates-local.js depends on.
    local = await require('../../managed/creates-local.js').readLocalCreateState(scope.sourceSdk, KIND, id);
  } catch {
    return null;
  }
  return local && local.state === 'pending' && local.draft && typeof local.draft === 'object' && sha(local.draft) === want ? want : null;
}

/**
 * The words of a dashboard create the SDK raised as HTTP 429 (answer-evidence.js rateLimitedCreate), or null. A refusal by the
 * service protection limits keeps its own words ("No attempt created the row. Wait before running the build again.") only when
 * the store proves the attempt never started (provenRefusedCreate), so that the next unchanged build continues it. Otherwise a
 * not-started note failed or went stale, or another send of the attempt may have landed: its 429 is reported, the row may
 * exist, and no retry is promised. The caller adds "Check that ID." and the adoption approval when the receipt allows it.
 * A create that Dataverse refused for another reason (400 { "error": { "code": "0x80040203", ... } }) was not made either, when the store says so: then
 * the next build goes on (build/writer/refused-creates.js), and the words name the refusal and what to do about it.
 */
function rateLimitedWords(failure, key, id, pending, effects) {
  const answer = answerBeneath(failure);
  const limited = rateLimitedCreate(answer, KIND, key, id);
  if (!limited && answer && answer.statusCode >= 400 && answer.statusCode < 500 && provenRefusedCreate(pending, effects, key, guid(id))) {
    return { refused: true, words: `Dataverse refused the create of dashboard '${key}' (${answer && answer.message}). Correct the entry, or take it out of the spec, and run the build again: it reads ${id} first, and goes on when nothing of it is there.` };
  }
  if (!limited || !limited.refused || provenRefusedCreate(pending, effects, key, guid(id))) return limited;
  return { refused: false, words: `Dataverse rate-limited the create of dashboard '${key}' (HTTP 429), but this workspace does not prove that nothing the attempt sent was carried out, so the row at ${id} may exist. The build stopped rather than sending the create again. Keep the workspace.` };
}

module.exports = { provenRefusedCreate, reopenedDraft, rateLimitedWords };
