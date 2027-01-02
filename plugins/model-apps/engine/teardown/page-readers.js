'use strict';
// The page-ownership readers a teardown resolves its pages with (page-preview.js resolvePageCandidates), over a port of the records
// the workspace keeps (ports/records.js), shared by the teardown preview (engine/operations/app-teardown-plan.js) and the apply, so
// both read the records through the same checks and the same binding: a preview that answered by other rules than its apply would
// not predict it.
//   checkedRecords    a records port wrapped in the record checks (gates/record-checks.js), for a run with no read session around it
//                     (the apply); the preview's read session has its own records view over the same checks (native-views.js).
//   pageNamesOf       the spec's name for each page key, as the preview reads it (teardown/plan.js pageEntries).
//   createPageReaders the two readers, bound to one app in one environment.

const { recordChecks } = require('../gates/record-checks.js');
const { readPageOwnership, readPendingCreations } = require('../features/pages/ownership-records.js');
const { isEntry, owedFileName } = require('../contract/creation-record.js');
const { sha256Hex } = require('../support/sha256.js');
const { decodeUtf8, UTF8_MODES } = require('../support/utf8.js');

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
function createPageReaders(records, { origin, appUniqueName, pageNames, solution = null }) {
  const binding = { origin, appUniqueName, pageNames };
  let tornProof = new Set();
  return {
    ownership: async () => {
      const owned = await readPageOwnership(records, binding);
      tornProof = new Set(owned.teardown.map((r) => r.pageId));
      return owned;
    },
    pendingCreations: () => readPendingCreations(records, { ...binding, tornProof }),
    creations: (solutionId) => (solution ? owedCreations(records, { origin, solution, app: appUniqueName }, solutionId) : []),
  };
}

// What a build from this workspace made of the app and has not seen in the solution's creation record yet (state/creation-record-file.js), for the solution that is there now. A build
// that stopped leaves it. A file that is not there, can not be read or is not whole says nothing: what it would have proved is then not known.
async function owedCreations(records, of, solutionId) {
  try {
    const held = JSON.parse(decodeUtf8((await records.read(owedFileName(sha256Hex, of))).bytes, UTF8_MODES.REPLACE));
    return held.version === 1 && held.solution === solutionId && Array.isArray(held.entries) && held.entries.every(isEntry) ? held.entries : [];
  } catch {
    return [];
  }
}

module.exports = { checkedRecords, pageNamesOf, createPageReaders };
