'use strict';
// Node host wrapper over the page readers (engine/features/pages/typescript-views.js): the one set of them this process shares, with the two things the engine
// module may not hold — the vendored compiler as the default loader, and the lexer-alone switch.
//
// The vendored compiler is required where it is first needed, not at the top: a caller that hands in its own (`{ ts }`) never loads it, and with it the
// file-system reads that check its provenance (typescript-compiler.js) — the injected preparation path needs no file system (prepare-genpage.js).
// `loadVendoredParser` is that loader as a value, so a host can hand in exactly what happens without one (it shares this process's cache of the vendored parse).
//
// The tests that hold the LEXER to its own rules — what it reads for certain, what it reports as a guess, and what a guess costs a page when nothing else can
// settle it — read pages with the lexer alone: they turn the parser off for their process (`setParserCheck(false)`), or for a script they run, with
// MODEL_APPS_LEXER_ALONE=1 in its environment. Everything else runs with it on. Off, the gates only refuse more: the lexer's guesses stand, as they did.
// `process` is read through typeof: this module is on the injected preparation path (prepare-genpage.js), which may run where there is no Node process object.
const { createPageViews, readAnotherWay } = require('../../engine/features/pages/typescript-views.js');

let parserCheck = !(typeof process !== 'undefined' && process.env && process.env.MODEL_APPS_LEXER_ALONE === '1');
function setParserCheck(enabled) {
  parserCheck = Boolean(enabled);
}
function parserCheckEnabled() {
  return parserCheck;
}

const loadVendoredParser = () => require('./typescript-compiler.js').loadVendoredTypeScript();

const { typescriptViews, parseViews, guessedPageViews } = createPageViews({ defaultLoader: loadVendoredParser, parserCheck: parserCheckEnabled });

module.exports = { typescriptViews, parseViews, guessedPageViews, setParserCheck, parserCheckEnabled, readAnotherWay, loadVendoredParser };
