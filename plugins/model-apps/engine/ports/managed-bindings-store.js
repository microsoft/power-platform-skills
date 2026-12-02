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
//     file, its hard-link count and its size in bytes. Any other failure is thrown as the host's error, with its `code`.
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
//     The process's registry of held send epochs (scripts/lib/managed-epoch-hold.js has its shape), the same object at every call. A store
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

const MANAGED_BINDINGS_STORE_METHODS = Object.freeze(['workspaceRoot', 'fingerprint', 'join', 'inspect', 'readText', 'writeAtomic', 'withLease',
  'epochHold', 'sha256Hex', 'uuid', 'clock', 'parseUrl', 'redact']);

module.exports = { MANAGED_BINDINGS_STORE_METHODS };
