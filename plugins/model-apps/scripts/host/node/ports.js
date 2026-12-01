'use strict';
// The ONE place library code still takes its Node ports from, until its own change makes it take them from its caller.
//
// The workspace-state modules are split: their logic (scripts/lib/state/*.js, bound for engine/state/) takes its I/O as ports, and the
// module at the old library path binds that logic to the ports made here, so every caller keeps the API it had. As each caller is made
// to take its ports from its own caller, it stops requiring its module's binding, and this factory is left to the entry scripts and the
// Node composition (scripts/host/) alone.
//
// Minimal on purpose: only the ports the split state modules and the build's hosts use. Each is the Node adapter of the engine port of
// that name, except `files` (state-files.js) and `locks` (state-locks.js), today's file and lock calls behind one object each until the
// state is switched to the `records` port, and `maker`, the SDK and its workspace store, which the build's hosts (build-root-bases.js,
// build-plan-host.js, engine-build-parts.js) take from here instead of constructing from lib/maker-sdk.js themselves.
//
// The clock reads `Date.now()` at call time rather than taking the function once (createNodeClock's default), and the entropy calls
// `crypto.randomUUID()` through the module object: tests replace both (mock timers; a stubbed id), and a reference taken at load
// would no longer see the replacement the modules saw before they were split.
//
// For the same reason `maker` reads lib/maker-sdk.js's export at the CALL: tests watch or replace `createMakerSdk` and
// `createNodeWorkspaceStorage` on that module object (tests/engine-build-parts.test.js watchedFactories,
// tests/helpers/plan-host-maker-sdk.js, tests/helpers/workflow-reclaim-cut.js). It also requires the module at the call, not at
// load: a split library binding requires this file, and loading the SDK bundle for every such binding would put the SDK in the
// load of modules that never make one (and could close a require cycle through lib/maker-sdk.js).
const crypto = require('node:crypto');
const { createNodeClock } = require('./clock.js');
const { createNodeUrl } = require('./url.js');
const { createNodeStateFiles } = require('./state-files.js');
const { createNodeStateLocks } = require('./state-locks.js');

const makerModule = () => require('../../lib/maker-sdk.js');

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
    maker: Object.freeze({
      sdk: (options) => makerModule().createMakerSdk(options),
      workspaceStorage: (dir) => makerModule().createNodeWorkspaceStorage(dir),
    }),
  });
}

module.exports = { nodePorts };
