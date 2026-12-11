'use strict';
// A fault case's fake (WRITE_OUTCOME_FAKE, an absolute path) loaded as usual, then each engine answer the command line's entry receives
// noted, one JSON line per run() in WRITE_OUTCOME_LOG: { op, ok, code, outcome }. Used by write-outcomes.test.js to hold an operation's
// `error.outcome` to what the command line printed for the same fault — the engine's own answer, which the printed text never shows.
// The entries look createNodeEngine up when they run (a require inside the call, or lazyFunctions), so replacing the export here, before
// the script loads, is what they call.
const { PLUGIN_ROOT } = require('./plugin-root.js');
const fs = require('node:fs');
const path = require('node:path');

if (process.env.WRITE_OUTCOME_FAKE) require(process.env.WRITE_OUTCOME_FAKE);
const core = require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'engine-node-core.js'));
const make = core.createNodeEngine;
core.createNodeEngine = (...args) => {
  const engine = make(...args);
  // The engine is frozen, so the entry is handed a copy of its methods with run() wrapped.
  const wrapped = {};
  for (const key of Object.keys(engine)) wrapped[key] = typeof engine[key] === 'function' ? (...a) => engine[key](...a) : engine[key];
  wrapped.run = async (request) => {
    const answer = await engine.run(request);
    const line = { op: request.op, ok: answer.ok, code: answer.ok ? null : answer.error.code, outcome: answer.ok ? null : answer.error.outcome };
    fs.appendFileSync(process.env.WRITE_OUTCOME_LOG, `${JSON.stringify(line)}\n`);
    return answer;
  };
  return Object.freeze(wrapped);
};
