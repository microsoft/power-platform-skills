'use strict';
// Preloaded (`--require`, through a one-line preload the test writes) into a command line run by helpers/memory-budget.js measure(),
// to record, in order, what the pages phase's parser check does with each page source:
//   ['read', 'Page0.tsx']        a read of a page file (fs.readFileSync, the files port's readBytes on Node);
//   ['extract', 'probe', 'Page0'] / ['resolve', 'real', 'Page0']
//                                a call of the navigation oracle (engine/features/pages/pageref-resolver.js) with page readers that have
//                                no parser of their own (`parser: false`: the command line's own private probe) or with the build's
//                                readers; the page is the `/* PageN */` marker the test writes into every source;
//   ['compiler']                 the first load of the vendored TypeScript compiler (scripts/host/typescript-compiler.js
//                                loadVendoredTypeScript), which the build's page readers call where a page first needs the parser.
// The record is written to `file` when the process exits. It is a passive recorder: it wraps the two modules' exports when they are
// first loaded, in place, and every wrapper calls the original with the same arguments and answers what it answers.
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

module.exports = function recordPageChecks(file) {
  const events = [];
  const pageOf = (code) => { const m = /\/\* (Page\d+) \*\//.exec(String(code)); return m ? m[1] : '?'; };
  const kindOf = (options) => (options && options.pageViews && options.pageViews.parser === false ? 'probe' : 'real');
  const realReadFileSync = fs.readFileSync;
  fs.readFileSync = function readFileSync(target, ...rest) {
    if (typeof target === 'string' && /^Page\d+\.tsx$/.test(path.basename(target))) events.push(['read', path.basename(target)]);
    return realReadFileSync.call(this, target, ...rest);
  };
  const realLoad = Module._load;
  const wrapped = new Set();
  Module._load = function load(request, parent, isMain) {
    const exported = realLoad.apply(this, arguments);
    let resolved;
    try { resolved = Module._resolveFilename(request, parent, isMain); } catch { return exported; }
    const at = resolved.split(path.sep).join('/');
    if (wrapped.has(at)) return exported;
    if (at.endsWith('/engine/features/pages/pageref-resolver.js')) {
      wrapped.add(at);
      const { extractNavTargets, resolvePageRefs } = exported;
      exported.extractNavTargets = function recordedExtract(code, options) {
        events.push(['extract', kindOf(options), pageOf(code)]);
        return extractNavTargets.apply(this, arguments);
      };
      exported.resolvePageRefs = function recordedResolve(pages, ids, options) {
        events.push(['resolve', kindOf(options), pageOf([...pages.values()].map((page) => page && page.code).join(''))]);
        return resolvePageRefs.apply(this, arguments);
      };
    } else if (at.endsWith('/scripts/host/typescript-compiler.js')) {
      wrapped.add(at);
      const { loadVendoredTypeScript } = exported;
      let loaded = false;
      exported.loadVendoredTypeScript = function recordedLoad() {
        if (!loaded) { loaded = true; events.push(['compiler']); }
        return loadVendoredTypeScript.apply(this, arguments);
      };
    }
    return exported;
  };
  process.on('exit', () => { fs.writeFileSync(file, JSON.stringify(events)); });
};
