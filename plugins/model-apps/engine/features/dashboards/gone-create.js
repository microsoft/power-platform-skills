'use strict';
// A dashboard this folder's build created and could not settle, deleted since. The create was answered, so it is over; the row is gone in both layers; and the
// workspace still holds the copy the SDK took of it, under whose id the SDK sends no create again ("It may exist at <id>", on every run from then on). So the
// attempt is retired and the dashboard is made anew, under an id of its own: for a dashboard made again under the old one, Dataverse was seen to publish the
// deleted one's captions. Without that copy the same create is sent again under its id (managed-feature-contract.js recoverManagedAttempt), as before.
const { dashboardCreateResumable } = require('../../managed/binding-facts.js');
const { readSystemFormRootPresence } = require('../../managed/systemform-published.js');
const { requestClientOf } = require('../../transport/dataverse-requests.js');
const { familiesOf } = require('../../support/sdk-families.js');
const { hasUnsyncedEdits } = require('../../support/unsynced-edits.js');
const { normalizeGuid } = require('../../contract/declared-reconcile.js');

/**
 * 'absent' when the create was retired, so the dashboard is settled as one never made; 'present' when its row is there; null when this is no such create, or its
 * row could not be read: the settle reads it again and says so. Two reads, for an unfinished create alone, which the settle then does not repeat.
 */
async function retireGoneCreate({ store, sdk, key }) {
  const family = 'dashboard';
  const { committed, pending, effects } = store.readGroup(family, key);
  if (!dashboardCreateResumable(committed, pending, effects)) return null;
  // A copy the SDK took once the create was answered, and nobody edited since. One it still holds as a create not sent, or an edit, is another rule's.
  const held = async () => (await familiesOf(sdk).session.listArtifacts(family)).some((a) => a && normalizeGuid(a.id) === normalizeGuid(pending.root.id)) && !(await hasUnsyncedEdits(sdk, family, pending.root.id));
  if (!(await held().catch(() => false))) return null;
  const { observation } = store.observeRetirement({ family, key });
  let root;
  try { root = await readSystemFormRootPresence(requestClientOf(sdk), pending.root.id); } catch { return null; }
  if (root !== 'absent') return root;
  store.retireAbsentGroup({ family, key, generation: null, rootId: pending.root.id, attemptToken: pending.token, observation, evidence: { kind: 'root-absent', rootId: pending.root.id, saved: 'not-found', published: 'not-found' } });
  return root;
}

module.exports = { retireGoneCreate };
