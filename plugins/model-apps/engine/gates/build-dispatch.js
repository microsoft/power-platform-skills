'use strict';
// The build's dispatch port: the send window of a managed attempt, a dashboard create's receipt and a publication's send permit,
// as the build root hands them out — over the write root's own run methods (engine/gates/dispatch-facets.js `openAttemptWindow`,
// `runDashboardReceipt`, `runPublishPermit`), with what the owner decides fixed here instead of passed by the caller.
//
// Two halves, never handed to the same code:
//   owner   the lifecycle owner of a managed attempt (today managed-feature-contract.js's send lifecycle: mark the send, open the
//           window, apply, close it, prove, commit, end it). It opens the window, commits through it and ends it.
//   port    the producers (a dashboard's receipted create, a managed publication): the receipt and the permit, and whether a
//           receipt can be taken at all. They never receive a window's handle (the apply step is handed none today either).
//
// What the owner fixes, so a producer cannot choose it: the store every receipt notes to, and the connection (`dataverse`) a
// receipt or permit is issued for. A caller that passes either is refused by the key's presence, before anything else of its
// arguments is read, rather than having it silently replaced: a caller that believes it chose the store is a wiring fault.
//
// Why the window's end is owner-only and needs the commit's own result: a window's `end()` stops counting the attempt's sends.
// Ended after a commit that did NOT succeed, a send still in flight from that attempt would leave uncounted, and the next attempt
// would read the store as if it had not been sent. So `endCommitted` ends only the exact window this owner opened, after it was
// closed, and after a commit run through `commit(handle, fn)` on THAT window returned — not because the store no longer holds a
// pending token, which another path can also cause. Refused, the window stays trailing (it still counts), which is the safe side.

const DISPATCH_CODES = Object.freeze({
  EPOCH: 'window-epoch-required',
  FOREIGN: 'window-not-owned',
  OPEN: 'window-still-open',
  COMMITTED: 'window-commit-used',
  NOT_COMMITTED: 'window-not-committed',
  ENDED: 'window-ended',
  OWNER_KEY: 'dispatch-owner-key',
  NOT_LIVE: 'dispatch-not-live',
  NOT_READY: 'receipt-not-ready',
  FOREIGN_VIEW: 'dispatch-view-foreign',
});
const ROLE = 'dataverse';

function refusal(code, message) {
  return Object.assign(new Error(message), { code });
}

// Own keys only, checked by presence: `hasOwn` reads no getter, so a refused caller's accessor never runs.
function ownerKey(args, keys) {
  if (args === null || typeof args !== 'object') return null;
  return keys.find((k) => Object.hasOwn(args, k)) || null;
}

const notLive = () => refusal(DISPATCH_CODES.NOT_LIVE, 'nothing was sent: the build\'s lease is not ready');
// The caller, checked before any of its arguments is read: `from` must be a view this run made. `run.pending(view)` looks the
// view up in the run's own WeakMap (gate-run.js `pendingOf`) and throws for anything else, reading nothing of it; a string is
// excluded first because `pending` takes a facet name too. The run checks the view again (dispatch-facets.js `viewOfRun`),
// but only after it has coerced the caller's root id.
const foreignView = (run, from) => {
  if (from === null || (typeof from !== 'object' && typeof from !== 'function')) return true;
  try { run.pending(from); return false; } catch { return true; }
};
const notView = () => refusal(DISPATCH_CODES.FOREIGN_VIEW, 'nothing was sent: the caller is not a view of the build\'s run');
// A publication's permit notes nothing to the owner's store (its mark is the caller's own journal, `onDispatch`), so it is made
// apart from it: a root's ordinary, store-independent publish takes this same permit, over the same run and barrier.
const createBuildPermit = ({ run, live }) => function permit(from, args, fn) {
  if (!live()) return Promise.reject(notLive());
  if (foreignView(run, from)) return Promise.reject(notView());
  const key = ownerKey(args, ['role']);
  if (key) return Promise.reject(refusal(DISPATCH_CODES.OWNER_KEY, `the permit was not taken: its ${key} is the build's, not the caller's`));
  const { token, scope, onDispatch, onWithheld, onRefused } = args || {};
  return run.runPublishPermit(from, { token, scope, onDispatch, onWithheld, onRefused, role: ROLE }, fn);
};

/**
 * The dispatch port of one build root.
 *
 * @param {object} parts
 * @param {{openAttemptWindow: Function, runDashboardReceipt: Function, runPublishPermit: Function, armActivation: Function,
 *   membershipGrant: Function}} parts.run - the root's gate run
 * @param {object} parts.store - the owner's attempt store (managed binding store): every window and receipt notes to it
 * @param {() => boolean} parts.live - whether the lease the port serves is ready (a finished or finishing lease sends nothing)
 * @param {{pinCreate: Function, gatesTransport: () => boolean}|null} [parts.barrier] - the publication barrier bound to the run
 * @returns {Readonly<{owner: Readonly<{window: Function, commit: Function, endCommitted: Function}>,
 *   port: Readonly<{receiptReady: (token: string, sendEpoch: number) => boolean, receipt: Function, permit: Function}>, membershipGrant: Function}>}
 */
function createBuildDispatch(parts) {
  const { run, store, live, barrier = null } = parts || {};
  if (!run || typeof run.openAttemptWindow !== 'function' || typeof run.runDashboardReceipt !== 'function' || typeof run.runPublishPermit !== 'function'
    || typeof run.pending !== 'function' || typeof run.armActivation !== 'function' || typeof run.membershipGrant !== 'function') {
    throw new TypeError('createBuildDispatch: the root\'s run is required');
  }
  if (!store || typeof store !== 'object' || typeof live !== 'function') throw new TypeError('createBuildDispatch: the owner\'s store and the lease\'s liveness are required');

  // The windows THIS owner opened, by the handle it was given: another owner's handle, a copy of one, or a made-up object is not a key here.
  const windows = new WeakMap();
  // The receipts the owner prepared over its own windows, by their descriptor: a copy of one, or one of another dispatch, is not a key.
  const prepared = new WeakMap();
  const permit = createBuildPermit({ run, live });

  // `epoch` must be passed, and not as `undefined`: the run counts a window opened with no epoch unfenced (a direct caller's),
  // which a build attempt never is. `null` (markSending answered none) stays fenced, as the run holds it.
  function window(...args) {
    if (args.length < 2 || args[1] === undefined) throw refusal(DISPATCH_CODES.EPOCH, 'no window was opened: a build attempt\'s window needs the epoch markSending answered (null for none)');
    if (!live()) throw notLive();
    const [token, epoch, notes] = args; // `notes`: the claiming invocation's keyed notes and hold for this window (engine/build/managed-lifecycle.js), else the owner's store
    const real = run.openAttemptWindow(notes === undefined ? store : notes, token, epoch);
    const revoke = run.armActivation(real); // its attempt's activation is granted only while it is open: the apply step it counts
    const record = { real, closed: false, commit: 'none', ended: false, token, epoch };
    const handle = Object.freeze({ close() { record.closed = true; revoke(); real.close(); } });
    windows.set(handle, record);
    // A dashboard create's receipt the owner prepares over this window (`notes.receipt`: {descriptor, take}): paired here, by the
    // descriptor's identity, with this window and this dispatch, so only that descriptor can take it (`receipt` below).
    const own = notes !== undefined && notes !== null ? notes.receipt : undefined;
    if (own !== undefined) prepared.set(own.descriptor, { record, take: own.take, spent: false });
    return handle;
  }

  function recordOf(handle) {
    const record = handle !== null && typeof handle === 'object' ? windows.get(handle) : undefined;
    if (!record) throw refusal(DISPATCH_CODES.FOREIGN, 'the window is not one this owner opened');
    if (record.ended) throw refusal(DISPATCH_CODES.ENDED, 'the window has ended');
    if (!record.closed) throw refusal(DISPATCH_CODES.OPEN, 'the window is still open: close it after the apply step first');
    return record;
  }

  // The commit of the attempt the window counted, run here so its own result is what `endCommitted` reads. One per window: a
  // commit that failed leaves the window trailing, and a second commit through it is refused rather than read as the first.
  async function commit(handle, fn) {
    const record = recordOf(handle);
    if (record.commit !== 'none') throw refusal(DISPATCH_CODES.COMMITTED, 'the window\'s commit has already been run');
    if (typeof fn !== 'function') throw new TypeError('commit: the commit to run is required');
    record.commit = 'running';
    try {
      const value = await fn();
      record.commit = 'ok';
      return value;
    } catch (error) {
      record.commit = 'failed';
      throw error;
    }
  }

  function endCommitted(handle) {
    const record = recordOf(handle);
    if (record.commit !== 'ok') throw refusal(DISPATCH_CODES.NOT_COMMITTED, 'the window was not ended: its own commit has not succeeded, so it stays trailing');
    record.ended = true;
    record.real.end();
  }

  // dashboard-reconcile.js `receiptable`, term by term, with the build's own terms: the lease ready (in place of an installed
  // observer — the run is the observer), the barrier bound to the run and able to pin a create, a token, and a send epoch.
  function receiptReady(token, sendEpoch) {
    return !!(live()
      && barrier && typeof barrier.pinCreate === 'function' && typeof barrier.gatesTransport === 'function' && barrier.gatesTransport() === true
      && typeof token === 'string' && token !== '' && Number.isSafeInteger(sendEpoch) && sendEpoch >= 1);
  }

  // The lease and the caller first: `ownerKey` asks the arguments for their own keys, which runs a Proxy's traps.
  function receipt(from, args, fn) {
    if (!live()) return Promise.reject(notLive());
    if (foreignView(run, from)) return Promise.reject(notView());
    const key = ownerKey(args, ['store', 'role']);
    if (key) return Promise.reject(refusal(DISPATCH_CODES.OWNER_KEY, `the receipt was not taken: its ${key} is the build's, not the caller's`));
    // A prepared receipt is taken once, while its window is open and uncommitted, spent before its spec is read (a re-entry
    // finds it spent): the owner's keyed receipt notes stand in for the store, over the window's own token and epoch.
    const own = args !== null && typeof args === 'object' ? prepared.get(args) : undefined;
    if (own !== undefined) {
      if (own.spent || own.record.closed || own.record.commit !== 'none') return Promise.reject(refusal(DISPATCH_CODES.ENDED, 'the receipt was not taken: it was taken already, or its window has closed'));
      own.spent = true;
      const spec = own.take();
      if (!spec || !receiptReady(own.record.token, own.record.epoch)) return Promise.reject(refusal(DISPATCH_CODES.NOT_READY, 'the receipt was not taken: it was not prepared, or no pinnable barrier or send epoch; nothing was sent'));
      return run.runDashboardReceipt(from, { store: spec.store, token: own.record.token, sendEpoch: own.record.epoch, rootId: spec.rootId, bodySha256: spec.bodySha256, role: ROLE, view: spec.view === true }, fn);
    }
    const { token, sendEpoch, rootId, bodySha256 } = args || {};
    if (!receiptReady(token, sendEpoch)) return Promise.reject(refusal(DISPATCH_CODES.NOT_READY, 'the receipt was not taken: no pinnable barrier, token or send epoch; nothing was sent'));
    return run.runDashboardReceipt(from, { store, token, sendEpoch, rootId, bodySha256, role: ROLE }, fn);
  }

  // A membership scope's lineage handle over a closed, uncommitted window (epoch-grants.js): live while the lease is and the window's commit has not begun (an
  // owner that commits inside the open scope ends its grant; an ended window has committed); never in the owner half.
  function membershipGrant(handle, { ids } = {}) {
    const record = recordOf(handle);
    if (record.commit !== 'none') throw refusal(DISPATCH_CODES.COMMITTED, 'no membership scope: the window\'s commit has been run');
    return run.membershipGrant(record.real, { ids, live: () => live() === true && record.commit === 'none' });
  }

  return Object.freeze({
    owner: Object.freeze({ window, commit, endCommitted }),
    port: Object.freeze({ receiptReady, receipt, permit }),
    membershipGrant,
  });
}

/**
 * A lease-owned reader: each read gets its own throwaway reader (verify-model-app.js `isolatedReaderFor`), and each one made is
 * adopted by the lease AS IT IS MADE, so one a caller never disposes (a read that threw before its `finally`, a task cut off by
 * the lease's finish) is still released when the lease retires. Released once whichever comes first: the caller's dispose makes
 * the lease's release a no-op, and the lease's makes a later dispose one.
 *
 * @param {(options?: object) => Promise<{sdk: object, dispose: () => unknown}>} make - makes one throwaway reader
 * @param {(release: () => unknown) => void} adopt - the lease's adopt (build-ports.js createAttemptLeases `project`)
 * @returns {(options?: object) => Promise<{sdk: object, dispose: () => unknown}>}
 */
function createLeaseReader(make, adopt) {
  if (typeof make !== 'function' || typeof adopt !== 'function') throw new TypeError('createLeaseReader: make and the lease\'s adopt are required');
  return async (options) => {
    const made = await make(options);
    let released = false;
    const release = () => {
      if (released) return undefined;
      released = true;
      return made.dispose();
    };
    try {
      adopt(release);
    } catch (error) {
      // The lease has already released what it made (its making outlived the lease): free this reader now, once, and refuse it.
      try { await release(); } catch { /* the refusal is what the caller is told */ }
      throw error;
    }
    return Object.freeze({ sdk: made.sdk, dispose: release });
  };
}

module.exports = { createBuildDispatch, createBuildPermit, createLeaseReader, DISPATCH_CODES };
