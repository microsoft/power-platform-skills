'use strict';
// This process's page readers (host/typescript-views.js — the vendored compiler and the lexer-alone switch), as the two objects the engine's
// page modules are handed: `structureViews()` for the structural gate (engine/features/pages/page-structure.js, through
// host/page-structure.js) and `navigationViews()` for the navigation readers (engine/features/pages/pageref-resolver.js, through
// host/pageref-resolver.js).
//
// Each object is made ONCE, by the first call — host/page-structure.js and host/pageref-resolver.js each make theirs when they are loaded —
// with the readers as they are at that moment; every later call answers that same object. So an entry that loads host/page-structure.js at
// start-up has its readers fixed then, and a host it composes later (scripts/host/worker-output-node.js, scripts/host/intent-promotion-node.js)
// is handed the very object the library holds: a reader is called with the object it was always called on (the engine calls
// `pageViews.guessedPageViews(...)`, so the object is the receiver), and a reader replaced after start-up is not the one that runs.
let structure = null;
let navigation = null;

function structureViews() {
  if (structure === null) {
    const { guessedPageViews } = require('../host/typescript-views.js');
    structure = Object.freeze({ guessedPageViews });
  }
  return structure;
}

function navigationViews() {
  if (navigation === null) {
    const { typescriptViews, parseViews, guessedPageViews } = require('../host/typescript-views.js');
    navigation = Object.freeze({ typescriptViews, parseViews, guessedPageViews });
  }
  return navigation;
}

module.exports = { structureViews, navigationViews };
