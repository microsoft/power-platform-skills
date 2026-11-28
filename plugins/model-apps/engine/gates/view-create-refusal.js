'use strict';
// The refusal witness of a declared view's own create (dispatch-facets.js runDashboardReceipt with `view: true`, whose create
// receipt-evidence.js ownsReceipt reads by VIEW_CREATE): the receipt scope a stable view create's push runs in on the engine
// route (scripts/host/build-managed-lifecycle.js stableApply). That scope records no dispatch and no acknowledgement — a view
// create has no receipt notes in the store — it only lets a service protection 429 to that exact create be noted not started
// on the window of its own attempt (receipt-evidence.js notStartedEvidence), as lib/managed-feature-contract.js receiptOwns
// reads it on today's route with `scope.view`.
//   POST https://contoso.crm.dynamics.com/api/data/v9.0/savedqueries?$select=savedqueryid
//   {"savedqueryid":"bd34…","name":"Open Projects","returnedtypecode":"contoso_project","fetchxml":"<fetch …>",…}
// Service protection limits: https://learn.microsoft.com/power-apps/developer/data-platform/api-limits

const { normalizeGuid } = require('../contract/canonical.js');
const { sha256Hex } = require('../support/sha256.js');
const { intentSha256 } = require('../contract/declared-reconcile.js');

/**
 * The refusal witnesses of one managed lifecycle's fresh view creates (scripts/host/build-managed-lifecycle.js stableApply). `arm`
 * readies one for the reserved `rootId` of a live apply and answers its disarm. `find(kind, id, artifact, want)` answers the lease's
 * creation port (build-create-port.js), once its pin answered `want` (the canonical JSON the push must carry), null, or, for an armed
 * view row and a pinned body, that create's witness, `push(child, work)`: once, right before the push, while the apply is `live()`
 * and the window's `desk` (its receipt descriptor and spec, paired by build-dispatch.js) is untaken, it fixes the desk's spec —
 * `view: true`, the root, the pinned body's hash and a store that only holds the epoch, with no grant — freezes the descriptor, tells
 * the stable runner's bound `port.witnessed` the draft's and the body's hashes (the proof lib/stable-view-refusal.js keeps) and answers
 * `open(descriptor, child, work)`: the receipt scope opened from the create's own child. Anything else rejects (`refused`), with
 * nothing opened, told or sent.
 */
function viewCreateWitnesses(refused) {
  const armed = new Map();
  const arm = ({ live, desk, rootId, holdEpoch, port, open }) => {
    const tell = port !== null && typeof port === 'object' ? Object.getOwnPropertyDescriptor(port, 'witnessed') : undefined;
    const witness = (draftSha256, bodySha256) => Object.freeze({
      push: async (child, work) => {
        if (!live() || Object.isFrozen(desk.descriptor)) throw refused('a view create is witnessed once, while its apply is live');
        const hold = (t, e, handOff, ...more) => {
          if (!live() || more.length) throw refused('a view witness is held without a grant, while its apply is live');
          return holdEpoch(t, e, handOff);
        };
        desk.spec = Object.freeze({ view: true, rootId, bodySha256, store: Object.freeze({ holdEpoch: hold }) });
        Object.freeze(desk.descriptor);
        if (tell && typeof tell.value === 'function') tell.value(Object.freeze({ draftSha256, bodySha256 }));
        return open(desk.descriptor, child, work);
      },
    });
    armed.set(rootId, witness);
    return () => {
      if (armed.get(rootId) === witness) armed.delete(rootId);
      desk.spec = null;
    };
  };
  const find = Object.freeze((kind, id, artifact, want) => {
    const witness = kind === 'view' && typeof id === 'string' && typeof want === 'string' ? armed.get(normalizeGuid(id)) : undefined;
    return witness ? witness(intentSha256(artifact), sha256Hex(want)) : null;
  });
  return Object.freeze({ arm, find });
}

module.exports = { viewCreateWitnesses };
