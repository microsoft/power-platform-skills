'use strict';
// The Node binding of deployed-baseline: its logic is state/deployed-baseline.js (bound for engine/state/), which takes its files as a
// port; this file hands it Node's (scripts/host/node/ports.js), so every caller keeps the API it had. What the baseline is, and why,
// is said there.
const { nodePorts } = require('../host/node/ports.js');
const pure = require('./state/deployed-baseline.js');

module.exports = {
  baselinePath: (workspaceDir) => pure.baselinePath(workspaceDir, nodePorts()),
  confinedReader: (appDir) => pure.confinedReader(appDir, nodePorts()),
  deployedIdsFor: pure.deployedIdsFor,
  writeBaseline: (workspaceDir, spec, options) => pure.writeBaseline(workspaceDir, spec, options, nodePorts()),
  readBaseline: (workspaceDir, options) => pure.readBaseline(workspaceDir, options, nodePorts()),
};
