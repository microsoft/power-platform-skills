'use strict';
// The `stores.managedBindings` port: the FILE side of the managed binding store of record, as the writer (engine/ports/writer.js)
// reaches it. The store's rules — what a record is, how it is read, validated, upgraded and decided on, and the text of every refusal —
// are engine/managed/managed-bindings.js createManagedBindings(store); this port answers only file facts and performs the file effects
// those rules ask for, in the order they ask for them (the order is observable: scripts/tests/managed-bindings-store-pin.test.js).
//
//   workspaceRoot(workspaceDir, create?) -> string | null
//     The workspace's folder as the records read it (engine/state/page-ownership-records.js workspaceRoot): null when it was never
//     made and `create` is not set; made when `create` is set. Throws for a folder it cannot trust (a link) or cannot inspect.
//   fingerprint(environment) -> string
//     The name of an environment's records: the SHA-256 of its lowercased origin, the same for every spelling of that origin. Throws for
//     a target that is not an HTTPS origin.
//   join(root, name) -> string
//     The path of `name` in folder `root`, in the host's own spelling.
//   inspect(path) -> null | { symbolicLink, file, links, size }
//     What is at `path` itself (a link is never followed): null when nothing is there, else whether it is a link, whether it is a plain
//     file, its hard-link count and its size in bytes. A failure to look (the lstat itself) is thrown as the host's error, with its
//     `code`, and the rules refuse it as a store that could not be inspected. The four facts may be getters, each asked of the host only
//     when the rules read it: the rules read them in the order above and stop at the first that settles the answer (a link is not asked
//     whether it is a file, nor its link count), and what a fact's getter throws is the host's, not a store that could not be inspected.
//   readText(path) -> string
//     The whole file, read as UTF-8 at one time. A file being replaced is read whole, before or after (writeAtomic); it throws the host's
//     error for one it cannot read.
//   writeAtomic(path, text)
//     Replace the file with `text`, the access tokens this process obtained masked in it (engine/contract/output-redaction.js
//     redactFileData: a token-shaped value this process never obtained is kept as it is), at one time: a reader, in this process or
//     another, sees the old file or the new one, never a part of either. A write that fails leaves the old file as it was, and no
//     temporary sibling.
//   withLease(root, name, change, deps?) -> { ok: true, value } | { ok: false, reason }
//     Run `change()` holding the record's lease (engine/state/record-lease.js withRecordLease: `<name>.lock` in `root`, one holder at a
//     time across processes, waited for a bounded time); `reason` names the lock when the lease was not taken. What `change` throws is
//     thrown after the lease is let go.
//   epochHold() -> object
//     The process's registry of held send epochs (scripts/host/managed-epoch-hold.js has its shape), the same object at every call. A store
//     that never holds an epoch never asks for it.
//   sha256Hex(text) -> string        the SHA-256 of the UTF-8 of `text`, as 64 lowercase hex digits
//   uuid() -> string                 a fresh random (version 4) UUID, lowercase
//   clock() -> () => number          the clock as it is now: a function answering the time in milliseconds since the epoch, which the
//                                    rules take when a handle opens and call bare (the store module took `Date.now` then)
//   parseUrl(text) -> URL | null     the WHATWG parse of `text`, null where it fails
//   redact(text) -> string           `text` with the access tokens this process obtained masked, as the command line prints it
//
// The Node implementation is scripts/host/node/managed-bindings-store.js; the in-memory one is made by
// scripts/tests/helpers/memory-writer-host-stores.js. Conformance: engine/tests/port-conformance/managed-bindings.js (one table, run on
// both).

const { takePorts, portMissing, PORT_MISSING } = require('../support/required-ports.js');

const MANAGED_BINDINGS_STORE_METHODS = Object.freeze(['workspaceRoot', 'fingerprint', 'join', 'inspect', 'readText', 'writeAtomic', 'withLease',
  'epochHold', 'sha256Hex', 'uuid', 'clock', 'parseUrl', 'redact']);

// WHEN THE STORE IS CHECKED. A writer is handed this store with its other ports, and a store that is not there at all is refused with
// them, at once (every member named). Its MEMBERS are checked only where the build will use the store — an apply that opens it
// (engine/build/writer/entry.js, before any request; engine/build/writer/binding-groups.js, at the first opener that reads it): a dry
// run, or an apply whose target keeps no store, never calls one, and a host whose store is shaped otherwise (or lacks a member) builds
// there as it built before the store had these members.
const STORE = 'stores.managedBindings';
const read = (get) => {
  try {
    return get();
  } catch {
    return undefined;
  }
};
const present = (store) => store !== null && (typeof store === 'object' || typeof store === 'function');
// What takePorts is shown in place of a store that is there: its members are not read here.
// A store that is there is answered as a holder of its members, taken at the first ask and kept (or their refusal kept): an entry that takes
// its ports once and hands that take to every attempt (engine/build/entry-pair.js) so reads each member once for all of them.
const STAND_IN = Object.freeze(Object.fromEntries(MANAGED_BINDINGS_STORE_METHODS.map((m) => [m, () => undefined])));

/**
 * takePorts (engine/support/required-ports.js) of a spec that names this store ('stores.managedBindings'), checking only that the store
 * is there: every other port is taken as takePorts takes it (each read once, in the order of `spec`, a throw counting as absent), the
 * group `stores` read once; the store itself is read once and answered as a holder of its members (unread until takeStoreMembers asks). A store that is not there
 * (or is not an object) is refused PORT_MISSING with every member named, in the order of `spec`, with whatever else is missing.
 * @param {string} where - the entry that takes them, for the message
 * @param {object} ports - the ports as the host composed them
 * @param {Record<string, string[]|null>} spec - a takePorts spec naming STORE
 * @returns {Readonly<object>} what takePorts answers, with `stores.managedBindings` the store's holder (a holder handed again kept as it is)
 */
function takePortsWithStore(where, ports, spec) {
  if (ports === null || (typeof ports !== 'object' && typeof ports !== 'function')) return takePorts(where, ports, spec);
  const keys = Object.keys(spec).filter((name) => name.startsWith('stores.')).map((name) => name.slice('stores.'.length));
  let store;
  const through = Object.create(null);
  for (const head of new Set(Object.keys(spec).map((name) => name.split('.')[0]))) {
    Object.defineProperty(through, head, {
      enumerable: true,
      get: head !== 'stores' ? () => ports[head] : () => {
        const group = ports.stores;
        if (!present(group)) return group;
        const stores = Object.create(null);
        for (const key of keys) {
          Object.defineProperty(stores, key, {
            enumerable: true,
            get: key !== 'managedBindings' ? () => group[key] : () => {
              store = read(() => group.managedBindings);
              return present(store) ? STAND_IN : store;
            },
          });
        }
        return stores;
      },
    });
  }
  const taken = takePorts(where, through, spec);
  return Object.freeze({ ...taken, stores: Object.freeze({ ...taken.stores, managedBindings: !present(store) || isHolder(store) ? store : holderOf(store) }) });
}

// The holder's one key: a Symbol, so no store a host hands can be mistaken for a holder.
const HELD = Symbol('the managed binding store, its members taken at the first ask');
const isHolder = (store) => present(store) && typeof read(() => store[HELD]) === 'function';
const membersOf = (where, store) => takePorts(where, { stores: { managedBindings: store } }, { [STORE]: MANAGED_BINDINGS_STORE_METHODS }).stores.managedBindings;

function holderOf(store) {
  let members;
  let missing;
  let first;
  const take = (where) => {
    if (members === undefined && missing === undefined) {
      try {
        members = membersOf(where, store);
      } catch (error) {
        if (!error || error.code !== PORT_MISSING) throw error;
        missing = error.ports;
        first = { port: error.port, member: error.member };
      }
    }
    if (missing !== undefined) throw portMissing(`${where}: the host must supply ${missing.join(', ')}`, missing, first);
    return members;
  };
  // Once a build has taken the members they are kept, so nothing is left to ask.
  return Object.freeze({ [HELD]: take, [PLAIN]: () => members !== undefined || plainlyComplete(store) });
}

// Does the store hold every member as a plain function (a data property of it or of its prototypes)? Read by property descriptor, so
// no getter runs and nothing is called: a store that answers yes cannot be refused, and the writer's entry need not ask whether the
// build uses it (which reads the spec and the options) — the first opener that uses it takes the members there. A getter, a missing
// member, or a store whose descriptors cannot be read answers no.
const PLAIN = Symbol('every member a plain function, read without a getter');
function plainlyComplete(store) {
  try {
    return MANAGED_BINDINGS_STORE_METHODS.every((name) => {
      for (let at = store; at !== null; at = Object.getPrototypeOf(at)) {
        const own = Object.getOwnPropertyDescriptor(at, name);
        if (own) return 'value' in own && typeof own.value === 'function';
      }
      return false;
    });
  } catch {
    return false;
  }
}

/**
 * Whether the store's members need no asking (plainlyComplete, or a holder that already took them): reads no getter, calls nothing.
 * @param {object} store - the store as handed, or its holder
 * @returns {boolean}
 */
function storeAsksNothing(store) {
  if (!present(store)) return false;
  return isHolder(store) ? store[PLAIN]() : plainlyComplete(store);
}

/**
 * The store's members, each read once and bound to the store (takePorts), or PORT_MISSING naming each one it lacks
 * ('stores.managedBindings.inspect'). Calls nothing. Of a store takePortsWithStore answered, what its first ask took (or refused).
 * @param {string} where - the entry that takes them, for the message
 * @param {object} store - the store as handed
 * @returns {Readonly<object>} its 13 members
 */
function takeStoreMembers(where, store) {
  return isHolder(store) ? store[HELD](where) : membersOf(where, store);
}

module.exports = { MANAGED_BINDINGS_STORE_METHODS, takePortsWithStore, takeStoreMembers, storeAsksNothing };
