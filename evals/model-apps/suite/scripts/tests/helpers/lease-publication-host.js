'use strict';
// A lease publication (engine/build/apply-lease-ports.js createLeasePublication) as the build root makes one: over a write root
// on the memory host, taken for a scope of that root's run (the lease's own view), on one publication barrier. `fn` is handed
// `{ lp, barrier, store, root, view, host, client }`; the root's run scope ends when `fn` settles. Nothing here reaches a network.
// `bases` may be a function of the run's Dataverse client (`client`), for SDK doubles that send through it; `derive` is the
// root view's derive (as the build root's puts each scope's SDKs under its own key), `live` and `parts` (`forkOf`, `closed`,
// `dryFor`) are handed to the publication as the root hands its own, and `onSend(call)` sees each request as it reaches the socket.
const { createLeasePublication } = require('../../../../../../plugins/model-apps/engine/build/apply-lease-ports.js');
const { createWriteRoot } = require('../../../../../../plugins/model-apps/engine/gates/write-root.js');
const { createMemoryHost } = require('../../../engine/tests/helpers/memory-host.js');
const { offerBinding } = require('../../../engine/tests/helpers/offer-binding.js');
const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
const D = require('./gate-pairs-dispatch.js');
const S = require('./request-scope-scenarios.js');

/**
 * @param {(lease: object) => Promise<*>} fn
 * @param {{ bases: {provision: object, sdk: object}|Function, store?: object|null, ordinaryGuard?: Function, barrier?: object,
 *   derive?: Function, live?: Function, parts?: object, onSend?: Function }} options
 */
async function inLeasePublication(fn, { bases, store = D.fakeStore([]), ordinaryGuard, barrier = createPublicationBarrier(), derive = null, live = () => true, parts = {}, onSend = () => {} } = {}) {
  const host = createMemoryHost({ credentials: 'engine' });
  const binding = offerBinding();
  const port = { ...host.ports.http, send: (call) => { onSend(call); binding.offerOf(call); return host.ports.http.send(call); } };
  const transport = {
    http: port, clock: host.ports.clock, entropy: host.ports.entropy, url: host.ports.url, cancel: host.ports.cancel,
    dataverseOrigin: (text) => (text.replace(/\/+$/, '') === S.ORG ? S.ORG : null),
    target: S.ORG, makeError: (code, message) => Object.assign(new Error(message), { code }), deadlineMs: host.time.now() + 600_000, maxResponseBytes: 1024 * 1024,
  };
  const evidence = { covers: (h) => h === port, attempts: () => [], offers: binding.offers };
  const effects = Object.freeze({ snapshot: () => ({ envelope: { workflowEffects: [], attempts: [] } }) });
  const root = createWriteRoot({ transport, evidence, effects, dispatch: D.D_KIT, sources: { dataverse: { audience: 'dataverse', getToken: () => 'selection-token-0123456789abcdef' } }, barrier });
  const client = root.connect('dataverse');
  const given = typeof bases === 'function' ? bases(client) : bases;
  return root.views(derive).withScope(root.run.attempt(), (view) => {
    const lp = createLeasePublication({ run: root.run, store: () => store, live, barrier, from: view, bases: given, ...(ordinaryGuard ? { ordinaryGuard } : {}), ...parts });
    return fn({ lp, barrier, store, root, view, host, client });
  });
}

module.exports = { inLeasePublication };
