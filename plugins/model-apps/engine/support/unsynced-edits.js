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
const { lazyFunctions } = require('./lazy-functions.js'); const { familiesOf } = lazyFunctions(() => require('./sdk-families.js')); // the SDK's members where the SDK places them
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

// The draft the workspace holds at `id` when its create was never confirmed, or null. The SDK's difference is then the whole artifact, once -
//   { changes: [{ pointer: '', type: 'added', newValue: { id: '<id>', name: 'Ticket', ... } }] }
// (engine/managed/creates-local.js has every shape). A local read, no request. FAILS CLOSED, unlike the check above: a read that throws, or
// answers no list of changes, throws - an edit made over a draft nobody could read would change what was sent, and nothing could then prove
// the row is that create's. An SDK without the method has no such drafts to tell, so the build goes on as it did.
async function unconfirmedCreate(sdk, type, id) {
  if (!sdk || typeof familiesOf(sdk).session.diffArtifact !== 'function') return null;
  const diff = await familiesOf(sdk).session.diffArtifact(type, id);
  if (!diff || !Array.isArray(diff.changes)) throw new Error('the SDK answered no list of changes');
  const [root, ...more] = diff.changes;
  return root && !more.length && root.pointer === '' && root.type === 'added' && root.newValue && typeof root.newValue === 'object' ? root.newValue : null;
}

// The unconfirmed drafts of `type` on the table `entityLogicalName` whose name `mayBe(name)` admits, read from the workspace alone. The copies are
// found in the SDK's manifest, one file -
//   { artifacts: [{ type: 'form', id: '<id>', name: 'Ticket', entityLogicalName: 'new_ticket' }, ...] }
// and not by `listArtifacts`, which says of each whether it is edited and so waits for every push of one under way: the forms of a build are
// created side by side, and each would wait for the others. Fails closed as above.
async function unconfirmedCreates(sdk, type, entityLogicalName, mayBe) {
  if (!sdk || typeof familiesOf(sdk).session.getManifest !== 'function' || typeof familiesOf(sdk).session.diffArtifact !== 'function') return [];
  const manifest = await familiesOf(sdk).session.getManifest();
  if (!manifest || !Array.isArray(manifest.artifacts)) throw new Error('the workspace\'s manifest lists no copies');
  const table = String(entityLogicalName).toLowerCase();
  const drafts = [];
  for (const { id } of manifest.artifacts.filter((copy) => copy && copy.type === type && String(copy.entityLogicalName).toLowerCase() === table && mayBe(copy.name))) {
    const draft = await unconfirmedCreate(sdk, type, id);
    if (draft) drafts.push({ ...draft, id });
  }
  return drafts;
}

module.exports = { hasUnsyncedEdits, unconfirmedCreate, unconfirmedCreates };
