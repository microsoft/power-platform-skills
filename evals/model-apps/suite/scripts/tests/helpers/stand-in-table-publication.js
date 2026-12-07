'use strict';
// A stand-in for the lease's managed table publication, for tests that seal the engine route over a carrier of their own rather
// than the assembled root's. On the engine route the build body hands its managed table publisher the lease's publication
// selector, its workspace scopes and the run's barrier (sdk-build.js, host/managed-scope-publisher.js); a carrier without them is
// refused `not-composed` at a table's publish. This one answers as the lease's does (engine/build/apply-lease-ports.js tablePermit), on
// the test's own `barrier`: a 'managed-table' workspace registers a selection with the provision SDK it starts from, and the
// selection's permit runs the publish's work under that barrier's send permit, with ONE {post} over that SDK's Dataverse client.
// `scopes` keeps each managed-table scope asked, so a test can tell the publication's scope from any other it refuses.

const { scopedView } = require('../../../../../../plugins/model-apps/engine/context/run-scope-gates.js');

function standInTablePublication(barrier) {
  const live = new Map();
  const scopes = [];
  const workspaces = (scope) => {
    scopes.push(`${scope.purpose}/${scope.operation}/${scope.base}`);
    const mine = [];
    return Object.freeze({
      register: (selection, provision) => { mine.push(selection); live.set(selection, provision); },
      close: () => { for (const s of mine) live.delete(s); },
    });
  };
  const refused = (why) => Object.assign(new Error(`the stand-in publication refuses: ${why}`), { code: 'publication-refused' });
  const publication = (selection) => {
    const provision = live.get(selection);
    if (!provision) throw refused('the selection is not registered');
    // As tablePermit's {post}: the codec's one POST /PublishXml with a string ParameterXml, nothing once the work has settled or
    // the selection's scope has closed, so a test cannot pass on a request the lease's own permit would refuse.
    // The permit rides on the provision's view (the barrier's sendPermitFacets), as the lease's own permit sends it, and ends
    // when the work settles.
    const permit = async (args, work) => {
      const { facets, end } = barrier.sendPermitFacets(args);
      // A test's provision that is no SDK (a bare `{ dataverse: { post } }` that reaches no barrier) is sent through as it is.
      const sender = provision && typeof provision.withTransport === 'function' ? scopedView(provision, facets) : provision;
      let open = true;
      const post = Object.freeze((path, body) => {
        if (!open || !live.has(selection)) return Promise.reject(refused('its work or its workspace scope has ended'));
        if (path !== '/PublishXml' || !body || typeof body.ParameterXml !== 'string') return Promise.reject(refused('a managed table publish sends one PublishXml request with its ParameterXml'));
        return sender.dataverse.post('/PublishXml', { ParameterXml: body.ParameterXml });
      });
      try { return await work(Object.freeze({ post })); } finally { open = false; end(); }
    };
    return Object.freeze({ permit });
  };
  return { publication, workspaces, scopes };
}

module.exports = { standInTablePublication };
