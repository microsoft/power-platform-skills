'use strict';
// The ONE place library code still takes its Node ports from, until its own change makes it take them from its caller.
//
// The workspace-state modules are split: their logic (scripts/lib/state/*.js, bound for engine/state/) takes its I/O as ports, and the
// module at the old library path binds that logic to the ports made here, so every caller keeps the API it had. As each caller is made
// to take its ports from its own caller, it stops requiring its module's binding, and this factory is left to the entry scripts and the
// Node composition (scripts/host/) alone.
//
// Minimal on purpose: only the ports the split state modules use. Each is the Node adapter of the engine port of that name, except
// `files` (state-files.js) and `locks` (state-locks.js), today's file and lock calls behind one object each until the state is
// switched to the `records` port.
//
// The clock reads `Date.now()` at call time rather than taking the function once (createNodeClock's default), and the entropy calls
// `crypto.randomUUID()` through the module object: tests replace both (mock timers; a stubbed id), and a reference taken at load
// would no longer see the replacement the modules saw before they were split.
const crypto = require('node:crypto');
const { createNodeClock } = require('./clock.js');
const { createNodeUrl } = require('./url.js');
const { createNodeStateFiles } = require('./state-files.js');
const { createNodeStateLocks } = require('./state-locks.js');
const { createNodeScratch } = require('./scratch.js');

/**
 * @param {{ fs?: object }} [options] `fs`: a caller's own fs-shaped object for the `files` port (tests)
 */
function nodePorts({ fs } = {}) {
  return Object.freeze({
    clock: createNodeClock({ now: () => Date.now() }),
    entropy: Object.freeze({
      uuid: () => crypto.randomUUID(),
      bytes: (n) => {
        if (!Number.isSafeInteger(n) || n < 0) throw new TypeError('entropy.bytes: n is a whole number, 0 or more');
        return new Uint8Array(crypto.randomBytes(n));
      },
    }),
    url: createNodeUrl(),
    files: createNodeStateFiles({ fs }),
    locks: createNodeStateLocks(),
    // A throwaway folder (scratch.js): the transport modules' throwaway SDK workspace.
    scratch: createNodeScratch(),
  });
}

module.exports = { nodePorts };
