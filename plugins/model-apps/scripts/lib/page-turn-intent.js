'use strict';
// The Node binding of page-turn-intent: its logic is state/page-turn-intent.js (bound for engine/state/), where the two readers of an
// environment URL take the host's `url` port; this file hands them Node's (scripts/host/node/ports.js) so every caller keeps the API it
// had. What the module does, and why, is said there.
const { nodePorts } = require('../host/node/ports.js');
const { createTurnIntent, ...intent } = require('./state/page-turn-intent.js');

const { environmentFingerprint, normalizeTurnRequest } = createTurnIntent(nodePorts());

module.exports = { ...intent, normalizeTurnRequest, environmentFingerprint };