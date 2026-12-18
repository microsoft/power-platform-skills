'use strict';
// The receipt the engine's managed lifecycle hands a fresh declared-dashboard apply as its second argument
// (engine/build/managed-lifecycle.js: `{ prepareDashboardReceipt }`), stood in for over today's binding store and send
// observer, for tests that run a declared dashboard's engine-route create through the real contract (runManagedFeature):
//   prepareDashboardReceipt({ rootId, draftSha256, bodySha256 })  records the draft note on the attempt `arg` names and answers a
//                           one-use runReceipt;
//   runReceipt(work)        runs `work` once, inside the observer's create receipt over a view (withDashboardReceiptView: its
//                           dispatch and answer recorded as today's route records them), handing it a facet over that view of
//                           `sdk` that holds only `pushArtifact`.
// The notes are today's, unkeyed: the lifecycle's own keyed notes are covered by dashboard-receipt-facet.test.js. `events` gets
// 'prepare', 'receipt' and 'push' in order; `prepared` each spec as it was handed.
function receiptStandIn({ store, observer, sdk, arg, events = [], prepared = [] }) {
  return Object.freeze({
    prepareDashboardReceipt: (spec) => {
      events.push('prepare');
      prepared.push(spec);
      const { rootId, draftSha256, bodySha256 } = spec;
      store.noteDashboardCreateDraft(arg.token, { sendEpoch: arg.sendEpoch, rootId, draftSha256, bodySha256 });
      let used = false;
      return (work) => {
        if (used) throw new Error('a receipt runs once');
        used = true;
        events.push('receipt');
        return observer.withDashboardReceiptView({ store, token: arg.token, sendEpoch: arg.sendEpoch, rootId, bodySha256 }, (view) => {
          const scoped = view(sdk);
          return work(Object.freeze({ pushArtifact: (kind, id) => { events.push('push'); return scoped.pushArtifact(kind, id); } }));
        });
      };
    },
  });
}

// The face a lease's publication answers a dashboard scope that names its target (engine/build/apply-lease-ports.js), stood in for
// over the build's own SDK and barrier: its permit hands the work a facet of the fetch and publish of the SDK's view that carries the
// barrier's send permit (sendPermitFacets, ended when the work settles; `onPermit(args, holder)` first, `holder` the object the permit
// was called on), and its `dry` answers the body today's route works out for a declared create.
function faceStandIn({ sdk, barrier, onPermit = () => undefined }) {
  const { expectedCreateBody } = require('../../../../../../plugins/model-apps/scripts/host/create-request-body.js');
  const { scopedView } = require('../../../../../../plugins/model-apps/engine/context/run-scope-gates.js');
  return Object.freeze({
    ready: () => true,
    receiptReady: () => false,
    receipt: () => { throw new Error('no receipt is asked for here'); },
    async permit(args, fn) {
      onPermit(args, this);
      const { facets, end } = barrier.sendPermitFacets(args);
      const own = scopedView(sdk, facets);
      try { return await fn(Object.freeze({ fetchArtifact: (k, id) => own.fetchArtifact(k, id), publishArtifact: (k, id) => own.publishArtifact(k, id) })); } finally { end(); }
    },
    dry: (kind, id, artifact) => expectedCreateBody(sdk, { kind, collection: 'systemforms', idField: 'formid', load: 'write' }, id, artifact),
  });
}

module.exports = { receiptStandIn, faceStandIn };
