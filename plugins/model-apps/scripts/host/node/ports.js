'use strict';
// The one place library code that is not purified yet gets its Node ports from.
//
// The writer folds into the engine one unit at a time. A module on its way there stops reaching for `fs`, `Date.now`
// or `crypto` itself and takes a port instead; until its caller hands it one, it asks this factory. Keeping every
// such default here (rather than one ad-hoc default per module) means the parallel units share a single seam, the
// engine rule (`move-module.js --check`) sees only a port call in the module, and when the last caller passes its
// ports explicitly this file is what is left to delete.
//
// Each port is built on first use and then reused for the life of the process, because a Node port wraps process-wide
// resources (the clock, the entropy source) and building one per call would only add work. A port that takes options
// (storage, records, staging, sources, HTTP) is NOT cached here: its options belong to the caller, so this hands out
// the factory instead.
//
// Add a port here only when a moved module needs it, and only as a thin pass-through to the existing
// scripts/host/node/<port>.js factory, so the Node behaviour stays in one file.

const built = new Map();

function once(name, make) {
  if (!built.has(name)) built.set(name, make());
  return built.get(name);
}

const nodePorts = Object.freeze({
  clock: () => once('clock', () => require('./clock.js').createNodeClock()),
  entropy: () => once('entropy', () => require('./entropy.js').createNodeEntropy()),
  url: () => once('url', () => require('./url.js').createNodeUrl()),
  // Factories whose options are the caller's: no caching.
  http: (options) => require('./http.js').createNodeHttp(options),
  storage: (...args) => require('./storage.js').createNodeStorage(...args),
  records: (...args) => require('./records.js').createNodeRecords(...args),
  staging: (...args) => require('./staging.js').createNodeStaging(...args),
  sources: (...args) => require('./sources.js').createNodeSources(...args),
});

module.exports = { nodePorts };
