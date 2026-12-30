'use strict';
// A fence witness's trigger for a route-oracle child of the build command (stock-apply-roots.test.js): the build root's attempt lease is
// cancelled at one chosen send, so the column change set that follows meets the root's own fence (engine/gates/build-ports.js
// createAttemptLeases: a member call of a finishing lease is refused unsent, marked with the root's write permission).
//
// Nothing a maker runs cancels a lease in the middle of the data model, so a witness has to: this preload keeps the one lease object the
// root makes (createAttemptLeases is wrapped before engine/build/apply-root-leases.js takes it) and calls its own cancel() when the
// organisation answers the chosen send. It adds no permission, port, client or answer of its own: the root, its fence and its client are
// the build's, and every request is sent and answered as in any other recorded run.
//
// A run gets a preload of its own, written beside it (`preloadFile`), that calls `install(at)`; `at` is
//   { op: source of a RegExp over "METHOD /path" (as helpers/stock-root-answers-preload.js reads it), call?: n (default 1) }
const fs = require('node:fs');
const path = require('node:path');
const { PLUGIN_ROOT } = require('./plugin-root.js');

function install(at) {
  const config = global.__modelAppsRouteOracleConfig;
  if (!config || config.mode !== 'record') throw new Error('stock-root-fence-preload: load it after the route-oracle recorder of a recorded run');
  const ports = require(path.resolve(PLUGIN_ROOT, 'engine', 'gates', 'build-ports.js'));
  const made = [];
  const create = ports.createAttemptLeases;
  ports.createAttemptLeases = (parts) => { const leases = create(parts); made.push(leases); return leases; };
  const scenario = require(config.scenarioModule).scenarios[config.scenario];
  const own = scenario.answer;
  const op = new RegExp(at.op);
  scenario.answer = async (req, shared) => {
    const answer = await own(req, shared);
    if (op.test(`${req.method} ${req.path}`) && req.call === (at.call || 1) && req.attempt === 1) for (const leases of made) leases.cancel();
    return answer;
  };
}

function preloadFile(dir, at) {
  const file = path.join(dir, `fence-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.js`);
  fs.writeFileSync(file, `require(${JSON.stringify(__filename)}).install(${JSON.stringify(at)});\n`);
  return file;
}

module.exports = { install, preloadFile };
