'use strict';
// The digest an adopted dashboard root keeps of this build's own create draft, when a create whose answer was lost is
// recovered by adoption (dashboard-recovery-workspace.js retainedAdoption): `partsSha256['workspace:retainedDashboardCreate']`,
// valued the draft hash the create receipt recorded before the send. It means only "these were the build's local draft
// bytes": the next build reads the maker's still-pending copy through an isolated workspace instead of refusing it as unsent
// edits. It never changes the record's origin, `acknowledged`, teardown authority or publication debt, and it is not the
// `localCreateDraft` marker: that one is kept only on a root the build created (managed-bindings.js validateLocalCreateDraft).
// Pure: the store applies settleRetainedDigest inside commitInto, under its lease, to the attempt it reread there.
const DIGEST_PART = 'workspace:retainedDashboardCreate';
const HEX64 = /^[0-9a-f]{64}$/;
const lower = (v) => String(v).toLowerCase();
const hasOwn = (o, k) => !!o && typeof o === 'object' && Object.prototype.hasOwnProperty.call(o, k);

/**
 * Is `a` a dashboard attempt whose create of a new root was dispatched and never acknowledged — the one create a lost answer
 * leaves (managed-bindings.js validateDashboardCreate keeps its shape)? Its receipt names the attempt's root, under the send
 * window's current epoch, with a dispatch token, and the window counts a send that may have reached the service.
 */
function unacknowledgedCreateReceipt(a) {
  const d = a && a.family === 'dashboard' ? a.dashboardCreate : null;
  if (!d || typeof d !== 'object' || d.acknowledged !== false || typeof d.dispatchToken !== 'string' || !d.dispatchToken) return false;
  if (a.baseGeneration !== null || !a.expected || a.expected.baseObservation !== null || a.expected.baseProofSha256 !== null) return false;
  if (a.acknowledgedRoot || (a.savedObservation && a.savedObservation.acknowledgedRoot)) return false;
  const w = a.sendWindow;
  return !!a.root && lower(d.rootId) === lower(a.root.id) && HEX64.test(d.draftSha256)
    && !!w && w.epoch === d.sendEpoch && Number.isSafeInteger(w.possible) && w.possible > 0;
}

/** The digest a committed dashboard root record keeps, or null: only an adopted root carries one. */
const retainedDigestOf = (rec) => (rec && rec.origin === 'adopted' && hasOwn(rec.partsSha256, DIGEST_PART) ? rec.partsSha256[DIGEST_PART] : null);

/**
 * Settles the digest on the root record of a commit (managed-bindings.js commitInto), replacing it in `merged`. The value is
 * the store's, never the caller's:
 *   - carried from the generation before, for that same adopted root, even when the proposal omits it;
 *   - otherwise minted only in the adoption commit of an unacknowledged dispatched create (no old binding, approval strictly
 *     `true`, the root adopted) and only when the proposal asks for exactly the receipt's draft hash.
 * A proposal may echo the value the store settles on and nothing else: a digest on a child, a different value, or one asked
 * for where none can be minted refuses the commit. Answers the refusal's reason, or null.
 * @param {{attempt: object, old: object|null, proposed: object[], merged: object[], adoptionApproved: *}} commit
 * @returns {string|null}
 */
function settleRetainedDigest({ attempt: a, old, proposed, merged, adoptionApproved }) {
  const isRoot = (r) => r.kind === a.root.kind && r.key === a.root.key;
  const child = proposed.find((r) => !isRoot(r) && hasOwn(r.partsSha256, DIGEST_PART));
  if (child) return `the proposed ${child.kind} "${child.key}" carries a draft digest only the store records`;
  const at = merged.findIndex(isRoot);
  const root = merged[at];
  const asked = proposed.find((r) => isRoot(r) && hasOwn(r.partsSha256, DIGEST_PART));
  const oldRoot = old ? old.records.find(isRoot) : null;
  let value = oldRoot && lower(oldRoot.id) === lower(a.root.id) && root.origin === 'adopted' ? retainedDigestOf(oldRoot) : null;
  if (!value && !old && asked && adoptionApproved === true && root.origin === 'adopted' && unacknowledgedCreateReceipt(a)
    && asked.partsSha256[DIGEST_PART] === a.dashboardCreate.draftSha256) value = a.dashboardCreate.draftSha256;
  if (asked && asked.partsSha256[DIGEST_PART] !== value) return `the proposed ${root.kind} "${root.key}" carries a draft digest the store did not record`;
  if (!value && !hasOwn(root.partsSha256, DIGEST_PART)) return null;
  const parts = { ...root.partsSha256 };
  delete parts[DIGEST_PART];
  merged[at] = { ...root, partsSha256: value ? { ...parts, [DIGEST_PART]: value } : parts };
  return null;
}

module.exports = { DIGEST_PART, unacknowledgedCreateReceipt, retainedDigestOf, settleRetainedDigest };
