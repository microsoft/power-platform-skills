'use strict';
// A dashboard this folder's build created and could not settle, deleted since. Its create is over (binding-facts.js dashboardCreateEnded); the row is gone in both
// layers; and the workspace still holds the copy the SDK took of it, under whose id the SDK sends no create again ("It may exist at <id>", on every run from then on).
// So the attempt is retired and the dashboard is made anew, under an id of its own: Dataverse keeps captions by the ids of a layout's parts, the deleted ones'
// included. Without that copy the same create is sent again under its id (managed-feature-contract.js recoverManagedAttempt), as before.
const { dashboardCreateEnded } = require('../../managed/binding-facts.js');
const { readSystemFormRootPresence } = require('../../managed/systemform-published.js');
const { requestClientOf } = require('../../transport/dataverse-requests.js');
const { familiesOf } = require('../../support/sdk-families.js');
const { unconfirmedWork } = require('../../support/unsynced-edits.js');
const { canonicalJson } = require('../../contract/declared-reconcile.js');
const { textSha256 } = require('./text-digest.js');

/**
 * Whether the workspace holds a copy of the row at `id` that the SDK read from the service, with nothing of the maker's in it: as it was read, or with this build's own
 * create draft over it, whole (`draftSha256`, the receipt's), which is what an earlier release's next run leaves. A copy never read from the service (its create was not
 * confirmed), or with any other edit, is another rule's.
 */
async function holdsReadCopy(sdk, id, draftSha256) {
  if (!(await familiesOf(sdk).session.listArtifacts('dashboard')).some((a) => a && String(a.id).toLowerCase() === id)) return false;
  const { draft, edits } = await unconfirmedWork(sdk, 'dashboard', id);
  return !draft && (!edits.length || textSha256(canonicalJson(await familiesOf(sdk).session.getArtifact('dashboard', id))) === draftSha256);
}

/**
 * 'absent' when the create was retired, so the dashboard is settled as one never made; 'present' when its row is there; null when this is no such create, or its
 * row could not be read: the settle reads it again and says so. Two reads, for an unfinished create alone, which the settle then does not repeat.
 */
async function retireGoneCreate({ store, sdk, key }) {
  const family = 'dashboard';
  const { committed, pending, effects } = store.readGroup(family, key);
  if (!dashboardCreateEnded(committed, pending, effects, true)) return null;
  const rootId = String(pending.root.id).toLowerCase();
  if (!(await holdsReadCopy(sdk, rootId, pending.dashboardCreate.draftSha256).catch(() => false))) return null;
  const { observation } = store.observeRetirement({ family, key });
  let root;
  try { root = await readSystemFormRootPresence(requestClientOf(sdk), rootId); } catch { return null; }
  if (root !== 'absent') return root;
  store.retireAbsentGroup({ family, key, generation: null, rootId, attemptToken: pending.token, observation, evidence: { kind: 'root-absent', rootId, saved: 'not-found', published: 'not-found' }, synced: true });
  return root;
}

module.exports = { retireGoneCreate };
