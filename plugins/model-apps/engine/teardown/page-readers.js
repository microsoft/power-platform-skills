'use strict';
// The page-ownership readers a teardown resolves its pages with (page-preview.js resolvePageCandidates), over a port of the records
// the workspace keeps (ports/records.js), shared by the teardown preview (engine/operations/app-teardown-plan.js) and the apply, so
// both read the records through the same checks and the same binding: a preview that answered by other rules than its apply would
// not predict it.
//   checkedRecords    a records port wrapped in the record checks (gates/record-checks.js), for a run with no read session around it
//                     (the apply); the preview's read session has its own records view over the same checks (native-views.js).
//   pageNamesOf       the spec's name for each page key, as the preview reads it (teardown/plan.js pageEntries).
//   createPageReaders the two readers, bound to one app in one environment.
// A host that keeps an account of what this user's builds made (state/page-ownership-records.js, THE SECOND PROOF) hands the records out with `unvouched: true` in each
// one that is not in it (scripts/host/teardown-records.js); features/pages/ownership-records.js reads that member. In a workspace's own file it can only take trust away.

const { recordChecks } = require('../gates/record-checks.js');
const { readPageOwnership, readPendingCreations } = require('../features/pages/ownership-records.js');

// The port's methods are taken once, so a port changed after this is made cannot answer the checks one way and the run another.
// A refusal is an Error carrying its code: with no read session around the run there is no fault to record it as.
function checkedRecords(port, { limits, folder = null }) {
  const { list, read } = port;
  const checks = recordChecks({ limits, folder, refuse: (code, message) => Object.assign(new Error(message), { code }) });
  return Object.freeze({
    async list(prefix) {
      const refused = checks.listRefusal(prefix);
      if (refused) throw refused;
      return checks.listing(await Reflect.apply(list, port, [prefix]));
    },
    async read(name) {
      const refused = checks.readRefusal(name);
      if (refused) throw refused;
      return checks.record(await Reflect.apply(read, port, [name]));
    },
  });
}

// The records reader refuses keys that would corroborate different names for one page, so the read order cannot decide whether it
// is deleted: it needs the spec's name for each key to tell.
const pageNamesOf = (spec) => new Map((spec.pages || []).map((p) => [p.key || p.name, p.name]));

// A record binds its environment by the hash of the canonical origin (lower-case `https://host`, no trailing slash, as
// contract/dataverse-origin.js reads it): the caller hands on the origin its run admitted, which is already that.
// The pages the ownership scan's teardown records name are the only ones the pending creations' scan may exempt from the ambiguity
// check (features/pages/ownership-records.js ofThisApp): each ownership scan replaces them, and the pending scan reads them as they are.
function createPageReaders(records, { origin, appUniqueName, pageNames }) {
  const binding = { origin, appUniqueName, pageNames };
  let tornProof = new Set();
  return {
    ownership: async () => {
      const owned = await readPageOwnership(records, binding);
      tornProof = new Set(owned.teardown.map((r) => r.pageId));
      return owned;
    },
    pendingCreations: () => readPendingCreations(records, { ...binding, tornProof }),
  };
}

module.exports = { checkedRecords, pageNamesOf, createPageReaders };
