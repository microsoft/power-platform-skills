'use strict';
// What the command line's own Node host (scripts/host/engine-node-core.js) hands the engine beyond its call contract, and nothing
// else can: the set of the inputs it made for its runs (createEngine's `ownedInputs`, snapshot.js), made as a LocalInputs, carries
//   decodeReplace — the host's own UTF-8 decoder (Node's Buffer decode), answering what engine/support/utf8.js decodes in its
//                   REPLACE mode. Where the engine decodes a whole earlier spec (read/prior-snapshot.js), the runtime builds that
//                   text as one string, where the engine's own decoder needs about twice its size while it builds it;
//   readOnlyPorts — the port methods, as 'capability.method', that are the host's own stock implementations, which only read the spec
//                   they are handed (spec-lint.js, app-verify.js). An operation hands those the admitted snapshot itself; it hands
//                   any other port a mutable copy of its own, as it always did.
// The engine's construction is unchanged by them: `services` and every other option are read exactly as before, a plain WeakSet is
// taken as it always was (and hands nothing), and only the local profile takes owned inputs at all (snapshot.js readOwnedInputs).
// Without them an engine runs exactly the same, decoding with its own decoder and copying the spec for every port.
//
// Why a class with a private field and not a key of the options or the services: the extras are recognised by a brand only this
// module's class can give (`#extras in set` reads no getter and no Proxy trap, and is false for a look-alike), so no caller's
// object is read for them and no new option can change how an engine is made. The extras are fixed when the set is made: the host's
// port objects are its own, made with the engine and never handed to anyone, so a method named here is the one each run calls.

const PORT_NAME = /^[a-z][A-Za-z]*\.[a-z][A-Za-z]*$/;

class LocalInputs extends WeakSet {
  #extras;

  /** @param {{ decodeReplace?: (bytes: Uint8Array) => string, readOnlyPorts?: string[] }} extras */
  constructor({ decodeReplace, readOnlyPorts = [] } = {}) {
    super();
    if (decodeReplace !== undefined && typeof decodeReplace !== 'function') throw new TypeError('LocalInputs: decodeReplace must be a function');
    if (!Array.isArray(readOnlyPorts) || !readOnlyPorts.every((name) => typeof name === 'string' && PORT_NAME.test(name))) {
      throw new TypeError("LocalInputs: readOnlyPorts must list port methods as 'capability.method'");
    }
    // An answer that is not a string is the host's defect, thrown where the text is asked for.
    const decode = decodeReplace === undefined ? undefined : (bytes) => {
      const text = decodeReplace(bytes);
      if (typeof text !== 'string') throw new TypeError("the host's UTF-8 decoder answered a decode that is not a string");
      return text;
    };
    this.#extras = Object.freeze({ decodeReplace: decode, readOnlyPorts: Object.freeze([...readOnlyPorts]) });
  }

  /** The extras of a set made by this class, or null for anything else. @param {unknown} set */
  static extrasOf(set) {
    return set !== null && typeof set === 'object' && #extras in set ? set.#extras : null;
  }
}

/**
 * Whether `name` ('capability.method') is a port method the host named as its own read-only one: the facts an operation is handed
 * carry the names (create-with-profile.js), and an engine made without them names none.
 * @param {{ readOnlyPorts?: ReadonlyArray<string> }} facts @param {string} name @returns {boolean}
 */
function portReadsOnly(facts, name) {
  const names = facts && facts.readOnlyPorts;
  if (!names) return false;
  for (let i = 0; i < names.length; i++) if (names[i] === name) return true;
  return false;
}

module.exports = { LocalInputs, portReadsOnly };
