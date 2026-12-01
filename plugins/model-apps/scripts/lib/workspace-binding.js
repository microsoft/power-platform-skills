'use strict';
// The Node binding of workspace-binding: its logic is state/workspace-binding.js (bound for engine/state/), which takes the folder's
// reads and the URL parse as ports; this file hands it Node's (scripts/host/node/ports.js), so every caller keeps the API it had.
// What the binding is, and why, is said there.
const { nodePorts } = require('../host/node/ports.js');
const { createWorkspaceBinding } = require('./state/workspace-binding.js');

module.exports = createWorkspaceBinding(nodePorts());
