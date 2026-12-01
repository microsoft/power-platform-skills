'use strict';
// The ONE place library code still takes its Node ports from, until its own change makes it take them from its caller.
//
// The workspace-state modules are split: their logic (engine/state/*.js and the feature halves) takes its I/O as ports, and the
// module at the old library path binds that logic to the ports made here, so every caller keeps the API it had. As each caller is made
// to take its ports from its own caller, it stops requiring its module's binding, and this factory is left to the entry scripts and the
// Node composition (scripts/host/).
//
// Minimal on purpose: only the ports the split state modules use. Each is the Node adapter of the engine port of that name, except
// `files` (state-files.js) and `locks` (state-locks.js), today's file and lock calls behind one object each until the state is
// switched to the `records` port, and:
//   - `hash`: `sha256Hex(text | bytes)`, engine/support/hash.js (which once used node:crypto). The logic falls back to the engine's own SHA-256 where a host gives none,
//     but on Node that is several times slower on a page-sized text (genpage-base.js pageHash), and the digest is the same
//     (scripts/tests/hash-engine-parity.test.js);
//   - `redact.text`: the text a state module is about to hand to ANY store, with every access token this process obtained taken out
//     (lib/output-redaction.js redactOutput, the same scrub lib/safe-fs.js and writeFileAtomic apply to what they write). The logic
//     calls it before the store sees the text, so every store keeps the same scrubbed bytes; the Node writers scrubbing again changes
//     nothing (a scrubbed text holds no token);
//   - `languages`, only when the caller hands in `languageReads: { load, request }`: the organization's base and provisioned languages
//     (node/languages.js). Absent otherwise, because the reads need a socket this factory does not choose, and lib/dataverse-auth.js
//     comes in through the caller's `load` so its built-ins are not counted in this file's closure.
//
// The clock reads `Date.now()` at call time rather than taking the function once (createNodeClock's default), and the entropy calls
// `crypto.randomUUID()` through the module object: tests replace both (mock timers; a stubbed id), and a reference taken at load
// would no longer see the replacement the modules saw before they were split. The scrub is looked up at call time for the same reason.
const crypto = require('node:crypto');
const { sha256 } = require('../../../engine/support/hash.js');
const { createNodeClock } = require('./clock.js');
const { createNodeUrl } = require('./url.js');
const { createNodeStateFiles } = require('./state-files.js');
const { createNodeStateLocks, createRefusedStateLocks, loadLeaseHelpers } = require('./state-locks.js');
const { createNodeLanguages } = require('./languages.js');

/**
 * @param {{ fs?: object | null, leaseHelpersNow?: boolean, languageReads?: { load: Function, request: Function } }} [options] `fs`: a caller's own fs-shaped object for the `files` port
 *   (tests); taken whenever it is given, `null` included (state-files.js). `leaseHelpersNow`: the `locks` port takes the lease helpers
 *   in this call rather than at their first use — for a module that took them when it loaded, so the release in a lease's `finally`
 *   runs the helper taken then even if the store module's export is replaced afterwards (state-locks.js)
 */
function nodePorts({ fs, leaseHelpersNow = false, languageReads } = {}) {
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
    hash: Object.freeze({ sha256Hex: (data) => sha256(data) }),
    redact: Object.freeze({ text: (text) => require('../../lib/output-redaction.js').redactOutput(text) }),
    files: createNodeStateFiles({ fs }),
    // Locks and files from one backend: beside a caller's own fs the locks port refuses (state-locks.js), as the files port refuses
    // its members that would write through node:fs (state-files.js).
    locks: fs === undefined ? createNodeStateLocks(leaseHelpersNow ? loadLeaseHelpers() : undefined) : createRefusedStateLocks(),
    ...(languageReads === undefined ? {} : { languages: createNodeLanguages(languageReads) }),
  });
}

module.exports = { nodePorts };
