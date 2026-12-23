'use strict';
// What a route-oracle child (helpers/route-oracle-recorder.js runEntry, record mode) is answered in place of its scenario's
// organisation, for the stock-root witnesses (stock-apply-roots.test.js). The child runs a stock apply root unchanged - the build
// command line, or a direct app.build of the Node engine host with its defaults - and this layer sits where the fake SERVICE answers,
// below the whole composition: the run's own client, transport and Node adapter send every request exactly as they would to Dataverse.
//
// A run gets a preload of its own, written beside it (`preloadFile`), that calls `install(rules)`; `rules` is
//   [{ op: source of a RegExp over "METHOD /path" (the path below /api/data/v9.x, query included, decoded), call?: n (default 1),
//      attempt?: n (default 1), answer }]
// with `answer` the recorder's `{ status, headers, body }` (the organisation never sees that send) - the same answer the scenario
// modules inject (helpers/route-oracle-org.js answerWith `inject`). A send no rule names is the scenario's own.
const fs = require('node:fs');
const path = require('node:path');

function install(rules) {
  const config = global.__modelAppsRouteOracleConfig;
  if (!config || config.mode !== 'record') throw new Error('stock-root-answers-preload: load it after the route-oracle recorder of a recorded run');
  // The recorder took this very object when it loaded (route-oracle-recorder.js `scenario`), and calls its `answer` at each send.
  const scenario = require(config.scenarioModule).scenarios[config.scenario];
  const own = scenario.answer;
  const matchers = rules.map((rule) => ({ ...rule, op: new RegExp(rule.op) }));
  scenario.answer = (req, shared) => {
    const line = `${req.method} ${req.path}`;
    const rule = matchers.find((r) => r.op.test(line) && req.call === (r.call || 1) && req.attempt === (r.attempt || 1));
    return rule ? rule.answer : own(req, shared);
  };
}

// A preload in `dir` that installs `rules`: the recorder's child is handed preloads by path, and inherits no variable of the test's.
function preloadFile(dir, rules) {
  const file = path.join(dir, `answers-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.js`);
  fs.writeFileSync(file, `require(${JSON.stringify(__filename)}).install(${JSON.stringify(rules)});\n`);
  return file;
}

module.exports = { install, preloadFile };
