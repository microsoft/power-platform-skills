'use strict';
// The Node host module of the scroll-context check: its logic, and why a page must establish its own scroll context, is
// engine/features/pages/page-scroll.js. This file hands it the vendored TypeScript compiler's loader (lib/typescript-compiler.js),
// loaded only for a page with a default export, so every caller keeps the API it had: `ts`, a compiler to use instead (tests).
const engine = require('../../engine/features/pages/page-scroll.js');

const loadTypeScript = () => require('../lib/typescript-compiler.js').loadVendoredTypeScript();

function analyzePageScroll(source, { ts = null } = {}) {
  return engine.analyzePageScroll(source, { ts, loadTypeScript });
}

function pageScrollProblems(source, options) {
  return analyzePageScroll(source, options).problems;
}

module.exports = { pageScrollProblems, analyzePageScroll, REMEDY_KEYS: engine.REMEDY_KEYS };
