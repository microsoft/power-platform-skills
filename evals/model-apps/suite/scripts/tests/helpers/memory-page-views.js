'use strict';
// The in-memory `pageViews` port (engine/ports/page-views.js): the engine's own page readers (typescript-views.js createPageViews)
// over a compiler handed in, with no file read and no process switch — what a host that holds its compiler in memory hands a reader.
// It records every call and every load of the compiler, so a test can say a reader asked nothing (a missing-port refusal) or that a
// page with no guess loaded no parser.
//
//   const { port, calls, loads } = createMemoryPageViews({ ts });   ts: a TypeScript namespace, or omitted (no parser to give)

const { createPageViews } = require('../../../../../../plugins/model-apps/engine/features/pages/typescript-views.js');

function createMemoryPageViews({ ts = null } = {}) {
  const calls = [];
  const loads = [];
  const defaultLoader = ts === null ? undefined : () => {
    loads.push('load');
    return ts;
  };
  const set = createPageViews({ defaultLoader });
  const port = Object.freeze({
    guessedPageViews(src, options) {
      calls.push({ method: 'guessedPageViews', src });
      return set.guessedPageViews(src, options);
    },
  });
  return { port, calls, loads };
}

module.exports = { createMemoryPageViews };
