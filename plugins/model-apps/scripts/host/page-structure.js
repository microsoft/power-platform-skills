'use strict';
// Node host binding of the page structure gate (engine/features/pages/page-structure.js, where the checks and why each is made are written): every page is read
// with this process's shared page readers (lib/typescript-views.js — the vendored compiler and the lexer-alone switch), which the engine module may not hold, so
// the two gates that accept a page (genpage-worker-output.js, promote-intent-pages.js) and the injected preparation (prepare-genpage.js) read pages as before.
// `ts`, a caller's compiler, settles a guess in place of the vendored one, as it always did.
const engine = require('../../engine/features/pages/page-structure.js');
// The readers this process holds, fixed when this module is loaded (lib/host-page-views.js).
const hostPageViews = require('../lib/host-page-views.js').structureViews();

function pageStructure(code, { ts = null } = {}) {
  return engine.pageStructure(code, { pageViews: hostPageViews, ts });
}

// The problems alone, for the callers that have no use for the code.
function pageStructureProblems(code, options) {
  return pageStructure(code, options).problems;
}

module.exports = { pageStructure, pageStructureProblems };
