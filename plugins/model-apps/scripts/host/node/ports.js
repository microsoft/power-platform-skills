'use strict';
// The ONE place library code still takes its Node ports from, until its own change makes it take them from its caller.
//
// The workspace-state modules are split: their logic (engine/state/*.js and the feature halves) takes its I/O as ports, and the
// module at the old library path binds that logic to the ports made here, so every caller keeps the API it had. As each caller is made
// to take its ports from its own caller, it stops requiring its module's binding, and this factory is left to the entry scripts and the
// Node composition (scripts/host/).
//
// One module per key: ports/<key>.js makes that one port (its header says what it is and which reads it makes when called rather
// than when made). This file composes the keys below into one set for a caller that wants them all; a library binding that needs one
// key may require that key's module instead, so it reaches that adapter's I/O and nothing else. The split is structural, not only
// lazy: the import-graph measure counts a require inside a function as well, so a factory that merely deferred its requires would
// still charge every importer with every adapter.
//
// Each key is made the first time it is read from a set, and the set keeps it: a set's `.files` is one object however often it is
// read, and requiring this file, or calling nodePorts, loads no adapter. Not every key is composed here: `scratch`
// (ports/scratch.js) reaches child_process through the folder's access rule, so composing it would make every importer of this file
// reach it; a host or binding that needs a scratch folder requires its module. Adding a key — the module, the line here, and the
// split record — is described once, in docs/architecture/guardrails.md, "Adding a Node port key"; follow it there.
const KEYS = Object.freeze({
  clock: () => require('./ports/clock.js').clockPort(),
  entropy: () => require('./ports/entropy.js').entropyPort(),
  url: () => require('./ports/url.js').urlPort(),
  hash: () => require('./ports/hash.js').hashPort(),
  redact: () => require('./ports/redact.js').redactPort(),
  files: (options) => require('./ports/files.js').filesPort(options),
  locks: (options) => require('./ports/locks.js').locksPort(options),
  utf8: () => require('./ports/utf8.js').utf8Port(),
  hostBytes: () => require('./ports/hostBytes.js').hostBytesPort(),
});

// Keys present only when the caller hands in what they need, made in the nodePorts call itself (after the keys above, in this order),
// so an option that is not usable is refused by that call:
//   - `languages`, when the caller hands in `languageReads: { load, request }` (ports/languages.js).
// Each answers undefined when its option is absent, and the set then has no such key.
const GIVEN = Object.freeze({
  languages: (options) => (options.languageReads === undefined ? undefined : require('./ports/languages.js').languagesPort(options)),
});

/**
 * @param {{ fs?: object | null, leaseHelpersNow?: boolean, languageReads?: { load: Function, request: Function } }} [options] `fs`: a caller's own fs-shaped object for the `files` port
 *   (tests); taken whenever it is given, `null` included (state-files.js). `leaseHelpersNow`: the `locks` port takes the lease helpers
 *   in this call rather than at their first use — for a module that took them when it loaded, so the release in a lease's `finally`
 *   runs the helper taken then even if the store module's export is replaced afterwards (state-locks.js). `languageReads`: see GIVEN
 */
function nodePorts({ fs, leaseHelpersNow = false, languageReads } = {}) {
  // Taken in this call whether or not `locks` is ever read, as before: that is what the option asks for.
  const leaseHelpers = fs === undefined && leaseHelpersNow ? require('./ports/locks.js').leaseHelpersNow() : undefined;
  const options = Object.freeze({ fs, leaseHelpers, languageReads });
  const made = new Map();
  const ports = {};
  for (const [key, make] of Object.entries(KEYS)) {
    Object.defineProperty(ports, key, {
      enumerable: true,
      get() {
        if (!made.has(key)) made.set(key, make(options));
        return made.get(key);
      },
    });
  }
  for (const [key, make] of Object.entries(GIVEN)) {
    const port = make(options);
    if (port !== undefined) Object.defineProperty(ports, key, { enumerable: true, value: port });
  }
  return Object.freeze(ports);
}

module.exports = { nodePorts };
