'use strict';
// The explicit route of a read's theme capture: one gate run (gate-run.js) whose Dataverse client judges theme reads (its
// `themeRead` facet), and the theme reads port engine/features/app/app-theme.js createAppThemeRun takes, over that run. It
// stands where the client guard (scripts/host/app-theme-reads.js, scoped by the theme read view a request carries) stood for the
// download, so a host with no async context — a bare JavaScript engine — can capture a theme; the build and verify keep the guard.
//
// The composer hands in the socket and the function that makes its HTTP client; this module builds the rest:
//   const session = createThemeReadSession({ socket, makeClient, workflowEffectGate, makeError });
//   session.client      the run's client, bound to its root scope: what the composer reads with before it has an SDK (the
//                       download reads the environment's base language, which the SDK is made with, through it);
//   session.base        the same client unbound, the one the SDK is MADE over and nothing else. A request sent on it carries
//                       no ticket, and the fence refuses it unsent, so the SDK made over it sends only through a view;
//   session.adopt(sdk)  that SDK, seen through the root view (`sdk.withTransport`, one ticket per request), and the port —
//                       { sdk, themeReads }. Every read the caller makes goes through the returned `sdk`;
//   session.callEntryOf what the SDK is made with (its `callEntryOf` option) to know its clients are this run's: each of its own
//                       `dataverse` calls then opens at the client's call entry before it reads the caller's options.
// The port's `open(sdk, descriptor, work)` opens `run.themeRead(descriptor)` beneath the root and runs `work(scope, child)`,
// `child` the adopted SDK seen through that scope: every request the theme operation sends from it — the SDK's own theme
// reads, its logo follow-up through `child.dataverse`, every later page of a judged collection — carries the scope's ticket,
// so it is judged and counted for that scope at the send, and refused once the scope closed. `scope` is what the operation
// reads of the scope (its counters, its first incomplete read, its failed read, its definitions), `scope.join()`
// waits for every request of it still in flight (`run.drain(child)`), the ambient scope's `join`, and `scope.seal()` waits
// for them and closes the scope in the same turn as its last empty check (`run.seal(child)`), answering the counters, the
// first incomplete read and the failed read as they stood then: what a final verdict is taken on, as no read of
// the scope can start after it.
//
// What the download sees is the ambient route's, request for request and answer for answer, with two differences, both
// safety strengthenings and both on histories a real service does not produce:
//   (a) a continuation link that names ANOTHER collection than the one it pages is refused before it is fetched (theme-read.js
//       pageAfter `samePath`); the ambient route fetched it and took its rows. Pinned at the command line by
//       download-theme-route.test.js ("a continuation to another collection"); negative control: gate-pairs-theme.test.js,
//       the same-path check planted away gives the ambient trace back.
//   (b) a capture waits for every read it started and never concludes over a failed one: a read still in flight when the SDK
//       answered (detached from its promise) is waited for and the verdict is taken on the sealed scope, and a REQUIRED read
//       (theme-read.js themeReadOf: every judged shape but the web resource lookups) whose logical call settled failed — an
//       HTTP error, a transport failure such as a reset, a refusal at its admission, a cancellation, a malformed answer; a
//       failure the client re-sends and recovers inside that one call is none — is latched (`failedRead`). The latch only
//       ever turns a capture that would conclude (captured, omitted; with or without a logo) into a refusal,
//       APP_THEME_READ_INCOMPLETE, where the SDK or a detached call dropped that failure; that conclusion is taken after the
//       drain. It never changes the code of a refusal: an error that propagates out of the capture, or an answer that
//       refuses, is decided from the scope's state as it stood when it was reached (app-theme.js downloadAppTheme), so it
//       gives what it gave on the ambient route (its own code, the same sends; a strict download writes nothing), a read
//       settling during the drain does not re-code it, and it is compared with nothing — even when another required read
//       failed and was dropped before it (that case once refused APP_THEME_READ_INCOMPLETE; it now keeps the propagated
//       error's code, a refusal either way). A capture never recovers a failed required read: nothing read after it —
//       another page, the same query again, a full replay — changes the verdict; the caller re-runs the capture. The
//       ambient route could report a capture on such a read. The SDK's web resource lookups stay optional, as on the
//       ambient route: it reports their failure in its answer, and the logo is read again strictly. Pinned by
//       app-theme.test.js ("a read left in flight when the SDK answered", "the verdict is sealed", "a required read that
//       failed", "never recovered", "keeps its own code", "the latch only turns a would-be capture"); negative controls:
//       the same tests with the port's join and seal made no-ops, and with the failed read left out of the seal.
// A later page that ANSWERS a status that is not 2xx is NOT a difference: on both routes the scope latches it as incomplete
// and the capture refuses APP_THEME_READ_INCOMPLETE. Nor is one whose request REJECTS (a reset): on both routes the SDK fails
// the operation with that failure, which keeps its own code (the explicit route's latch, set too, changes no refusal).
//
// No state lives in this module: each session holds its own run, client and SDK.

const { createGateRun } = require('./gate-run.js');
const { callEntryOf } = require('../context/scope-lineage.js');

const refused = (makeError, why) => makeError('APP_THEME_READ_INCOMPLETE', `app.theme: ${why}; nothing was read or written.`);

/**
 * @param {object} options
 *   socket(request)            the transport's send, placed under the run's fence
 *   makeClient(deps)           the HTTP client over `deps` ({ request, admitScope, sendOnce, workflowEffectGate, judgeAnswer,
 *                              judgeFailure })
 *   workflowEffectGate         the universal workflow screen (createWorkflowEffectGate over a store, no ambient fallback)
 *   makeError(code, message)   the SDK's error, for a read that cannot be placed and for a refusal of this port
 * @returns {{ client: object, base: object, adopt: (sdk: object) => { sdk: object, themeReads: { guarded: Function, open: Function } }, callEntryOf: Function }}
 */
function createThemeReadSession({ socket, makeClient, workflowEffectGate, makeError } = {}) {
  if (typeof socket !== 'function') throw new TypeError('createThemeReadSession: a socket is required');
  if (typeof makeClient !== 'function') throw new TypeError('createThemeReadSession: makeClient is required');
  if (typeof makeError !== 'function') throw new TypeError('createThemeReadSession: makeError is required');
  const run = createGateRun();
  const connection = run.connection('dataverse');
  const request = connection.fence(socket);
  // Behind the run's entry check (gate-run.js `front`): the SDK is made over this client, and only this run's views may send
  // through it, so a call that reaches it without a held ticket of this run (straight from the SDK, past every view) is
  // refused before the client reads anything of it.
  const base = run.front(makeClient({ request, ...connection.decisions({ workflowEffectGate, themeReads: { makeError } }) }));
  // `seen(sdk)`: the SDK through this view's scope. One SDK is made, over the unbound client, and each view sees it through its
  // own transport (`withTransport`, which wraps every piece of it, the session's and the `dataverse` client's too): an SDK made
  // over a view's client would stamp a ticket of its own beneath the view's.
  const root = run.views({ clients: { dataverse: base }, derive: (_clients, bind) => ({ seen: (sdk) => sdk.withTransport((t) => bind(t, 'dataverse')) }) });
  let adopted = false;

  function adopt(made) {
    if (adopted) throw new Error('createThemeReadSession: a session adopts one SDK');
    if (!made || typeof made.withTransport !== 'function') throw new TypeError('createThemeReadSession: the SDK has no withTransport');
    const sdk = root.seen(made);
    adopted = true;
    const themeReads = Object.freeze({
      guarded: (candidate) => candidate === sdk,
      open(candidate, descriptor, work) {
        if (candidate !== sdk) return Promise.reject(refused(makeError, 'this SDK is not the one this theme read session guards'));
        return root.withScope(run.themeRead(descriptor), (child) => {
          const reader = child.themeRead;
          const scope = Object.freeze({
            get writes() { return reader.writes; },
            get reads() { return reader.reads; },
            get incomplete() { return reader.incomplete; },
            get failedRead() { return reader.failedRead; },
            definitions: reader.definitions,
            join: () => run.drain(child),
            seal: () => run.seal(child, () => Object.freeze({
              writes: reader.writes, reads: reader.reads, incomplete: reader.incomplete, failedRead: reader.failedRead,
            })),
          });
          return work(scope, child.seen(made));
        });
      },
    });
    return { sdk, themeReads };
  }

  return Object.freeze({ client: root.dataverse, base, adopt, callEntryOf });
}

module.exports = { createThemeReadSession };
