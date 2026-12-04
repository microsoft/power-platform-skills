'use strict';
// The Node adapter the withhold-all screen reads each part of a `$batch` with, made ONCE, when this module first loads: Node's URL
// parser (scripts/host/node/ports/url.js), as it is — no fallback for an address it cannot parse. Two bindings read through this
// same adapter — the withhold-all screen's (host/withhold-all-batch.js) and the publication barrier's (host/publication-barrier.js),
// whose withhold-all screen was that binding's before the barrier moved into the engine — so whichever of them a process loads
// first makes it, at that moment, and the other takes the same one. The module cache keeps it: nothing here changes after load.
const { urlPort } = require('../host/node/ports/url.js');

const url = urlPort();

module.exports = { url };
