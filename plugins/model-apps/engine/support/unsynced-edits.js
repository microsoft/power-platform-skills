'use strict';
// Does the SDK's workspace copy of an artifact hold edits the server has not seen?
//
// A push of a copy that equals its last-synced snapshot sends the server the document it already holds - a
// write that costs a few requests (version reads, the PATCH, a read-back) and changes nothing. The reconcile
// paths of the build (an existing view, an existing form) therefore push only when this says there is
// something to send.
//
// Why the SDK's own dirty tracking is the right proof, and a hand-rolled compare is not:
//   * The workspace copy is the SDK's ONE canonical projection of the artifact (no side-channel), and the
//     snapshot is the projection of what the server returned at the last fetch or push. Every edit made
//     through the generic surface (updateElement / addElement / moveElement / removeElement) changes the
//     copy, so "copy equals snapshot" means no edit has been made since the server last held that document.
//   * An edit an interrupted earlier run left in the workspace survives a plain `fetchArtifact` while the
//     server has not moved (the SDK keeps unpushed work rather than silently reverting it). It is in the
//     copy but not in the snapshot, so it is reported here and still gets pushed - a comparison of "what this
//     run computed" against "what was fetched" would miss it.
//   * A copy that was never synced (no snapshot) is a pending creation and reads as changed.
//
// What this does NOT prove: that the server's PUBLISHED layer matches. The snapshot is the unpublished
// layer's document (the SDK reads it with RetrieveUnpublished), so an earlier run that pushed and then
// stopped before publishing leaves a clean copy over an unpublished change. A caller must never skip a
// publish on the strength of this alone.
//
// `diffArtifact` is the SDK's structural diff between the copy and its snapshot - the same deepEqual that
// `isDirty` uses, but addressable for one artifact (`listArtifacts` flags every workspace artifact of a
// type, which a per-artifact decision should not pay for).
//
// FAILS OPEN: an SDK without the method, or a diff that throws (a workspace file that cannot be read), says
// "changed", so the caller writes exactly as it did before this check existed. A skipped write has to be
// proven unnecessary; a doubtful one is made. `rethrow(error)` names the errors a caller must see as they are instead
// (a refusal that says itself what the maker should do, which "changed" would hide).
const { lazyFunctions, PREPARE } = require('./lazy-functions.js'); const { familiesOf, [PREPARE]: prepareUnsyncedReads } = lazyFunctions(() => require('./sdk-families.js')); // the SDK's members where the SDK places them
async function hasUnsyncedEdits(sdk, type, id, { rethrow } = {}) {
  if (!sdk || typeof familiesOf(sdk).session.diffArtifact !== 'function') return true;
  try {
    const diff = await familiesOf(sdk).session.diffArtifact(type, id);
    return !(diff && Array.isArray(diff.changes) && diff.changes.length === 0);
  } catch (error) {
    if (typeof rethrow === 'function' && rethrow(error)) throw error;
    return true;
  }
}

// Whether the file of a copy was deleted and only the SDK's record of what it last fetched is left (.metadata/<kind>/<id>.meta.json and .baseline.json):
//   { changes: [{ pointer: '', type: 'removed', oldValue: { ... } }] }
// Nothing unsent can be lost with it: an edit is in the copy's file alone. A fetch of the row writes the copy again. An `id` without a row is another matter: a create made
// over that record would be sent as an update, so only a caller that knows of a row may go on. Anything else, a read that throws included, is no such copy.
async function copyIsGone(sdk, type, id) {
  try {
    const { changes } = await familiesOf(sdk).session.diffArtifact(type, id);
    return changes.length === 1 && changes[0].pointer === '' && changes[0].type === 'removed';
  } catch { return false; }
}

// What the workspace holds at `id` that the server never confirmed: { draft, edits }. `draft` is the whole artifact when its create was never
// confirmed, or null; `edits` are the changes made since the last sync. The SDK's difference is one or the other -
//   { changes: [{ pointer: '', type: 'added', newValue: { id: '<id>', name: 'Ticket', ... } }] }
//   { changes: [{ pointer: '/description', type: 'modified', oldValue: 'One.', newValue: 'Two.' }, ...] }   (oldValue absent on an 'added' one)
// (engine/managed/creates-local.js has every shape). A local read, no request. FAILS CLOSED, unlike the check above: a read that throws, or
// answers no list of changes, throws - an edit made over a draft nobody could read would change what was sent, and nothing could then prove
// the row is that create's. An SDK without the method has no such work to tell, so the build goes on as it did.
async function unconfirmedWork(sdk, type, id) {
  if (!sdk || typeof familiesOf(sdk).session.diffArtifact !== 'function') return { draft: null, edits: [] };
  const diff = await familiesOf(sdk).session.diffArtifact(type, id);
  if (!diff || !Array.isArray(diff.changes)) throw new Error('the SDK answered no list of changes');
  const [root, ...more] = diff.changes;
  const draft = root && !more.length && root.pointer === '' && root.type === 'added' && root.newValue && typeof root.newValue === 'object' ? root.newValue : null;
  return { draft, edits: draft ? [] : diff.changes };
}

// The ids (lower case, a Set) of the apps whose create the workspace holds as not confirmed. `liveId`: the live app of the name asked about, when there is
// one - then only that app counts, and only as its whole create, never confirmed: the copy of a finished app with edits not sent is no such record. Local reads;
// a session with no workspace has no listing.
async function unconfirmedApps(sdk, liveId) {
  const live = liveId ? String(liveId).toLowerCase() : null;
  const listed = await familiesOf(sdk).session.listArtifacts?.('app') || [];
  const ids = listed.filter((a) => a && a.isDirty).map((a) => String(a.id).toLowerCase()).filter((id) => !live || id === live);
  return new Set(live && ids.length && !(await unconfirmedWork(sdk, 'app', liveId)).draft ? [] : ids);
}

module.exports = { hasUnsyncedEdits, copyIsGone, unconfirmedWork, unconfirmedApps, prepareUnsyncedReads };
