'use strict';
// The composition root of a teardown's apply: ONE role (the Dataverse client), over the teardown write root's fixed construction
// path (write-root.js `createTeardownRoot`: its own empty workflow effect store, the command line's throttle waits, the
// Dataverse credential only), and the publication barrier the host made for this run — the persisted holds' barrier, or the
// barrier that withholds every publication when the holds could not be read (scripts/host/publication-barrier.js
// `createWithholdAllBarrier`).
//
//   own(fn)   once per root. Connects the one role privately, takes the run's view-stamped client of it, and calls
//             `fn({ client, settle })`. The client is the only engine object `fn` is handed: the run, the root, its `connect`,
//             `views`, `spawn` and `end`, the barrier, tokens, permits and receipts are none of `fn`'s.
//   settle    the end of the run (write-root.js `end`: revoke, close, drain every send in flight, read the failure the run
//             kept), claimed once — by `fn` when it must know the outcome before it goes on (the command keeps a teardown's
//             tombstone unless the drain was clean), and otherwise by `own` once `fn` settled. `settle()` says the work did not
//             throw; `settle({ thrown })` says it did, whatever `thrown` is — a failure is told by its presence, never by its
//             value, so a throw of nothing (`throw undefined`) still fails the end.
//   result    `own` answers `{ value, failed, error, outcome }`: `fn`'s value, or (`failed`) what it threw, and the end's frozen
//             `{ status, error, cleanup }`. `own` itself rejects only when it was called twice or with no function — a wiring
//             fault; a failure to connect is an outcome like any other, ended the same way.
// Cancelling is the transport's (`transport.cancel`, run-transport.js): once the invocation's cancel signal fires, no session
// of the run sends anything new, and the end still drains what is in flight.
// It never adds a role, an audience, a sender beside the host's port, a recovery replay or a limit on re-sending after a 401
// (the client's own 401 loop is the command line's); it holds no module-level state.

// It is built in write-root.js (createTeardownRoot), beside the write root's private construction path it owns, so that the
// write root under it — with its connect, views and run — is never exported; this module is its name.
const { createTeardownRoot, TEARDOWN_ROOT_CODES } = require('./write-root.js');

module.exports = { createTeardownRoot, TEARDOWN_ROOT_CODES };
