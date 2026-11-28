'use strict';
// Node host wrapper over the navigation oracle (engine/features/pages/pageref-resolver.js): every reader that reads a page is handed this process's shared page
// readers (lib/typescript-views.js — the vendored compiler and the lexer-alone switch), which the engine module may not hold. A caller that hands in its own
// `pageViews` keeps them. The readers that take no page (describePageRefLocations, pageRefAdvice, navTargetParity) and PAGEREF_RULE are the engine's as they are.
const engine = require('../../engine/features/pages/pageref-resolver.js');
const { typescriptViews, parseViews, guessedPageViews } = require('./typescript-views.js');

const hostPageViews = Object.freeze({ typescriptViews, parseViews, guessedPageViews });
const withHost = (options) => ({ ...(options || {}), pageViews: (options && options.pageViews) || hostPageViews });

module.exports = {
  extractNavTargets: (code, options) => engine.extractNavTargets(code, withHost(options)),
  navReferencedKeys: (code, options) => engine.navReferencedKeys(code, withHost(options)),
  navMalformedRefs: (code, options) => engine.navMalformedRefs(code, withHost(options)),
  resolvePageRefs: (sources, keyToId, options) => engine.resolvePageRefs(sources, keyToId, withHost(options)),
  reverseResolveNavIds: (code, idToKey, options) => engine.reverseResolveNavIds(code, idToKey, withHost(options)),
  reverseResolveNavIdsReport: (code, idToKey, options) => engine.reverseResolveNavIdsReport(code, idToKey, withHost(options)),
  navTargetParity: engine.navTargetParity,
  strayPageRefs: (code, options) => engine.strayPageRefs(code, withHost(options)),
  describePageRefLocations: engine.describePageRefLocations,
  pageRefAdvice: engine.pageRefAdvice,
  navigationFrontier: (code, options) => engine.navigationFrontier(code, withHost(options)),
  frontierNote: (code, options) => engine.frontierNote(code, withHost(options)),
  PAGEREF_RULE: engine.PAGEREF_RULE,
};
