'use strict';
// The local half of a stable create: what the SDK's workspace already holds at a derived id, and whether a build may continue
// from it. Read-only: nothing here fetches, overwrites, deletes, reapplies or pushes.
//
// The state is read only through the SDK's public surface - `listArtifacts(type)` (a summary per local artifact, with `isDirty`)
// and `diffArtifact(type, id)`, both local reads that send no request:
//   { artifactType: 'chart', artifactId: '<id>', changes: [] }                                          synced, clean (or nothing local)
//   { ..., changes: [{ pointer: '', type: 'added', newValue: { id: '<id>', ... } }] }                        a pending create (no baseline)
//   { ..., changes: [{ pointer: '', type: 'removed', oldValue: { ... } }] }                                  a baseline without its artifact
//   { ..., changes: [{ pointer: '/name', type: 'changed', oldValue: 'A', newValue: 'B' }, ...] }             synced, with edits not pushed
// No summary and an empty diff is a fresh workspace for this id. Anything else (a summary whose diff is a root removal, a root change
// next to others, a malformed answer) is inconsistent and stops - the build never guesses at a workspace it cannot read.
//
// WHY A STOP AND NOT A REPAIR. A diff says that the local copy differs from the server's, never who made the difference: an
// earlier run's edit that was never sent, or a maker's own. An earlier design fetched the server's copy over a dirty one, wrote the
// declaration back and then compared - and by then an authored edit outside the declaration was already gone, so the identical
// re-run had nothing left to protect. Here every state but a clean one stops before anything touches the copy, so the bytes stay
// exactly as the maker left them and the same run, run again, stops again. The maker keeps what should stay by putting it in the
// spec, then refreshes the local copy on purpose. There is no overwrite approval that skips this check.

const { createStop } = require('../contract/creates-identity.js');
const { discardSteps } = require('../contract/declared-reconcile.js');
const { copyIsGone } = require('../support/unsynced-edits.js');
const { familiesOf } = require('../support/sdk-families.js'); // the SDK's members where the SDK places them

// The refusal category the build already uses for a local copy that differs from the server's (sdk-build.js refuseUnsentCopy).
const UNSENT_EDITS = 'workspace-copy-unsent-edits';

const sameId = (a, b) => typeof a === 'string' && typeof b === 'string' && a.replace(/^\{|\}$/g, '').toLowerCase() === b.replace(/^\{|\}$/g, '').toLowerCase();

/**
 * What the workspace holds at `id`: { state: 'fresh' } | { state: 'synced', dirty, changes } | { state: 'pending', draft } |
 * { state: 'orphaned', why }. A workspace it cannot read consistently throws create-completion-required.
 */
async function readLocalCreateState(sdk, type, id) {
  const stop = (why) => createStop('create-completion-required', `${type} ${id}: the local workspace is in a state the build cannot continue from (${why}); nothing was changed`, { create: { kind: type, id } });
  const summaries = await familiesOf(sdk).session.listArtifacts(type);
  if (!Array.isArray(summaries)) throw stop('the local list is not a list');
  const listed = summaries.filter((s) => s && sameId(s.id, id));
  if (listed.length > 1) throw stop('the id is listed twice');
  const diff = await familiesOf(sdk).session.diffArtifact(type, id);
  if (!diff || !Array.isArray(diff.changes)) throw stop('the local difference could not be read');
  const roots = diff.changes.filter((c) => c && c.pointer === '');
  if (roots.length && (roots.length !== 1 || diff.changes.length !== 1)) throw stop('the local difference mixes a whole-artifact change with others');
  const root = roots[0];
  if (!listed.length) {
    if (!diff.changes.length) return { state: 'fresh' };
    if (root && root.type === 'removed') return { state: 'orphaned', why: 'a synced baseline remains without its artifact' };
    throw stop('there are changes for an artifact the workspace does not list');
  }
  if (root) {
    if (root.type === 'added' && root.newValue && typeof root.newValue === 'object' && sameId(root.newValue.id, id)) {
      return { state: 'pending', draft: root.newValue };
    }
    throw stop(`the artifact's whole-artifact change is '${root.type}'`);
  }
  return { state: 'synced', dirty: diff.changes.length > 0 || listed[0].isDirty === true, changes: diff.changes };
}

/**
 * Whether a stable create may continue from the workspace at `id`. Answers { state: 'fresh' | 'synced' } for a copy the build may
 * fetch into and plan over: nothing local, or a synced copy with no edit. Every other state throws create-completion-required
 * (category workspace-copy-unsent-edits) and leaves the copy untouched:
 *   synced with any edit - inside or outside what the spec declares - or `isDirty` with an empty diff;
 *   a pending local create (a draft at this id the server never acknowledged);
 *   an orphaned baseline (but for a `bound` row, below), a malformed or unreadable workspace.
 * `advice` replaces what the stop tells the maker to do next (creates-stable-build.js: the order that settles a change still
 * pending in the binding store); by default, to put the change into the spec and refresh the local copy. `draft(type, id)` answers the file of the
 * local copy, which the stop names. `bound`: the store says that the row at `id` is this build's own, so it can be fetched, and a copy whose file was deleted is no copy
 * (unsynced-edits.js copyIsGone): deleting that one file is the way on. Without a row, the SDK's record of it is named as well.
 */
async function assertCleanContinuation(sdk, type, id, { advice, draft, bound = false } = {}) {
  const next = advice || `Put any change you want to keep into the spec, then refresh the local copy of this ${type}. Running the build again without that stops here again`;
  const stop = (found, then = next) => {
    const err = createStop('create-completion-required', `the local copy of the ${type} ${id} in the workspace ${found}, so the build stopped before it fetched over, reapplied or pushed it; the local copy was kept exactly as it is and this attempt wrote nothing. ${then}`, { create: { kind: type, id } });
    err.category = UNSENT_EDITS;
    return err;
  };
  if (!sdk || typeof familiesOf(sdk).session.listArtifacts !== 'function' || typeof familiesOf(sdk).session.diffArtifact !== 'function') throw stop('could not be compared with the server\'s (the SDK cannot list or compare local copies)');
  const discard = (noRow) => (draft && !advice ? discardSteps(draft(type, id), noRow) : next);
  let local;
  try {
    local = await readLocalCreateState(sdk, type, id);
  } catch (err) {
    local = { state: 'unreadable', err };
  }
  if (/^(orphaned|unreadable)$/.test(local.state) && await copyIsGone(sdk, type, id)) {
    if (bound) return { state: 'synced' };
    throw stop('was deleted, but the SDK still holds what it last fetched of it', discard(true));
  }
  if (local.state === 'unreadable') {
    const { err } = local;
    throw stop(`could not be read consistently (${(err && err.message) || err})`);
  }
  if (local.state === 'fresh') return { state: 'fresh' };
  if (local.state === 'synced' && !local.dirty) return { state: 'synced' };
  if (local.state === 'synced') {
    const at = (local.changes || []).map((c) => c && c.pointer).filter((p) => typeof p === 'string' && p).slice(0, 4);
    throw stop(at.length ? `holds edits the server has not seen (${at.join(', ')})` : 'is marked as edited and the server has not seen the edit', discard(!bound));
  }
  if (local.state === 'pending') throw stop('holds a local create the server never acknowledged', discard(false));
  throw stop(`cannot be continued from (${local.why || local.state})`);
}

module.exports = { readLocalCreateState, assertCleanContinuation, UNSENT_EDITS };
