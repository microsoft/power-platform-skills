'use strict';
// The final leave of a gate run (engine/gates/gate-run.js): the run's last checks (`still`), the facts a request is held
// to as it leaves (`changedFact`), the gate's own callbacks at a handoff (`rechecked`), the books (`handedOff`) and the
// physical hand-off of a decided request (`commit`). In a module of its own so that the one place a request leaves is
// read, and checked (engine/tests/hand-off-path.test.js), apart from the scopes, connections and views the run makes.

const L = require('../context/scope-lineage.js');
const { READS, sameBody, headersChange, portCallChange, HOST_SIGNED } = require('./request-snapshot.js');
const { MAX_ROUNDS, NON_CONVERGENT, UNSETTLED, unsettled } = require('./leave-loop.js');
const { holdThrough } = require('./epoch-hold.js');
const { attemptReply } = require('./effect-handle.js');
const { createRefusalCounts } = require('./refusal-count.js');

/**
 * The final leave of one run. From the run: `currentAttempt()`, `creates` (create-facets.js) and `themes`
 * (theme-facets.js), `windows` (the run's open windows, each `{ count }`), `handoffRefused(why)` and `changes` (the run's
 * count of the bound barrier's changes, gate-run.js). Answers, with its steps, the run's refusal `counts` (refusal-count.js):
 * they count at its hand-off, so it makes them, and the run marks its other refusals with them. `typed` is the run's
 * `typedRefusals` (only a build write root's run is made with it): without it the counts count and mark nothing.
 */
function createFinalLeave({ currentAttempt, creates, themes, windows, handoffRefused, changes, pending = null, typed = false }) {
  const counts = createRefusalCounts({ typed });
  // What a consumer's callback is shown of a decided request: a frozen copy of its facts, never the gate's own.
  const shown = (facts) => Object.freeze({ method: facts.method, url: facts.url, headers: facts.headers, body: facts.body });
  // What of `out` (the request as it will leave, `read` its headers read once, canonical, and `headers` normalized) is not
  // what `admission` was admitted as ("its body changed"), or null: its target, its body, its mode (the port reads the
  // answer by it), and its headers held to the admitted and caller's ones for the ADMITTED mode (request-snapshot.js
  // headersChange) - never the request's own flag, which a wrapper above the fence may set. An issuance its host signs
  // (gate-run.js `decisions` with `signing: 'host'`) holds the Authorization to ABSENT (request-snapshot.js HOST_SIGNED).
  function changedFact(admission, out, read, headers) {
    if (String(out.method || '').toUpperCase() !== admission.method || String(out.url) !== admission.url) return 'its target changed';
    if (!sameBody(admission.body, out.body)) return 'its body changed';
    if ((out.binary === true) !== admission.binary) return 'its mode changed';
    const issued = admission.issued;
    return headersChange(admission.headers, admission.caller, read, headers, admission.body, admission.binary, issued && Object.hasOwn(issued, 'host') ? HOST_SIGNED : issued && issued.token);
  }

  // The run's last checks before a handoff, reading nothing of anyone else's: the attempt the request was admitted in, its
  // scope open, its call unsettled, the bound barrier not half changed and (inside a create set) the set open and unlatched.
  // Asked after the last callback before each effect and each handoff - here, and by the dispatch facets after their
  // screens and marks. A refusal for the attempt or the scope is marked here, where it is made, with the count of the scope
  // the request was admitted in: the push it interrupts may already have sent through that scope.
  function still(admission) {
    if (admission.attempt !== currentAttempt()) throw counts.mark(handoffRefused('the attempt it was admitted in is over'), admission.lineage);
    if (!L.lineageLive(admission.lineage)) throw counts.mark(handoffRefused('its scope closed before it left'), admission.lineage);
    if (admission.done) throw handoffRefused('its call has already settled');
    if (unsettled(changes)) throw handoffRefused(UNSETTLED);
    creates.stillOpen(admission);
  }

  // THE PHYSICAL HAND-OFF of a decided request, run by the decision's one-use `leave(prepared, word)` once the consumer
  // prepared its port call (legacy-request.js `prepare`), so both forms - the gate's `expected` and the consumer's - exist
  // first. Then, in one stack, nothing awaited: (1) the callbacks, each over a copy of its own - the consumer's
  // (`word.asks`: the session's policy, then its observers; for a WRITE, `word.decides` after them: the policy asked again,
  // the write's final decision, so what an observer changed is decided on), then the gate's (`rechecked`; a pin's reply is
  // the answer: a write the policy or a pin stops after an observer heard it is booked nowhere and never sent). A READ keeps
  // the order of an ungated send - its policy before its observers, never asked again (a refused read notifies nobody);
  // (2) after the last callback, ONE block over owned data - the consumer's pure checks (`word.holds`: closure, signature),
  // `still`, not handed and sent once, the derived headers held again to the credential issued (changedFact over the private
  // copy), the prepared call compared with the expected one (portCallChange): nothing encoded or normalised; (3) the books;
  // (4) the send captured with the check, called bare: the port is entered in this turn. A retry or a 401 re-send is a new
  // request of the client, decided and committed anew through the same block; a decision left unused booked nothing.
  // With the run's dispatch facets engaged (`facets`, dispatch-facets.js), they run after the callbacks, in passes
  // (`passed`), and their leave is the same block over the request they hand back and the stores that counted it.
  function commit(conn, d, expected, req, prepared, word, send, facets = null) {
    if (word !== null && ['asks', 'decides', 'holds'].some((k) => typeof word[k] !== 'function')) throw new TypeError('handoffCheck: a final word asks, decides and holds');
    if (d.used) throw handoffRefused('its decision was already used');
    d.used = true;
    if (word !== null) word.asks(shown(d.copy()));
    if (word !== null && !READS.has(d.admission.method)) word.decides(shown(d.copy()));
    // `marked` is absent when the facets hand the request on with no store to hold it (none engaged any more, e.g. the
    // last window ended during its own mark) - the fence's leave reads it so too (gate-run.js `handoff`).
    if (facets !== null) return passed(conn, d, null, facets, (o, marked = []) => sealed(conn, d, expected, req, prepared, word, send, o, marked), word);
    const stopped = rechecked(conn, d);
    if (stopped) return Promise.resolve(stopped);
    return sealed(conn, d, expected, req, prepared, word, send, d.out, []);
  }

  // One pass of the dispatch facets over a decided request, as the fence runs them (gate-run.js `handoff`): the gate's
  // rechecks and the run's last checks, then the facets' screens and marks. A mark that awaits hands the request back for
  // another pass (`again`), on the gate's state as it is then; the pass that leaves hands `leave` the facets' copy and
  // the stores that counted it, whose epochs the hand-off is held to. The reply is the attempt's (effect-handle.js).
  // A pass after a suspension (`carry`, what the earlier passes did) asks a write's policy again first, as a callback before
  // the gate's: a policy that stopped admitting the write while a mark waited refuses it before anything is booked.
  function passed(conn, d, carry, facets, leave, word) {
    if (carry !== null && word !== null && !READS.has(d.admission.method)) word.decides(shown(d.copy()));
    const stopped = rechecked(conn, d);
    if (stopped) return Promise.resolve(stopped);
    still(d.admission);
    const again = (next) => passed(conn, d, next, facets, leave, word);
    return facets.send(d.admission, d.out, carry, again, (o, marked) => attemptReply(d.admission, () => leave(o, marked)), d.issuance);
  }

  // THE BLOCK of a decided request's hand-off, after its last callback: the consumer's pure reads (`word.holds`), the run's
  // last checks, then only the gate's comparisons over owned data, then the held leave - the send last. `o` is the request
  // the books record as leaving: the decision's own copy, or the dispatch facets' copy of it, whose body must be the one
  // admitted - a publish the barrier trimmed would leave as the call prepared BEFORE the trim, so it is refused, never sent
  // untrimmed (the call is prepared by the consumer from the decision, and a trim decided after it cannot reach it).
  function sealed(conn, d, expected, req, prepared, word, send, o, marked) {
    if (word !== null) word.holds(prepared);
    still(d.admission);
    if (!sameBody(d.admission.body, o.body)) throw handoffRefused('the publication barrier trimmed it after its port call was prepared, and a prepared call is not trimmed');
    const derived = changedFact(d.admission, d.master, d.master.headers, d.normal);
    if (derived) throw handoffRefused(`it is not the request that was screened (${derived})`);
    const changed = portCallChange(expected, prepared);
    if (changed) throw handoffRefused(`its port call is not the request that was decided (${changed})`);
    return heldLeave(conn, d, req, o, marked, () => send(prepared), word, prepared);
  }

  // The gate's callbacks at a handoff, each shown a frozen copy: the workflow recheck, the create pins (a write a pin stops is
  // answered 409, never sent) and a create set's recheck (open, unlatched, its seal the store's). The pin's reply, or null.
  // A pin's matcher is code outside the gate, and may place or release a pin (or a hold) while it answers: a read during
  // which the barrier changed - a stop or a pass alike - is read again on the barrier as it is then, as every later pin read
  // is (leave-loop.js), at most MAX_ROUNDS times, then refused with nothing sent.
  function rechecked(conn, d) {
    const { admission } = d;
    for (let round = 1; ; round += 1) {
      const seen = changes.count;
      const stopped = creates.atHandoff(admission, () => {
        const facts = d.copy();
        return conn.gate.recheck({ method: facts.method, url: facts.url, body: facts.body, headers: admission.headers }, admission.own);
      }, d.shown, d.issuance);
      if (unsettled(changes)) throw handoffRefused(UNSETTLED);
      if (changes.count === seen) return stopped;
      if (round >= MAX_ROUNDS) throw handoffRefused(NON_CONVERGENT);
    }
  }

  // What leaving does to the run's books, in the turn `o` is handed to the socket: step 3 of the seam (and 5 of `commit`).
  // First, in the same step and after every callback of either route, what a hand-off re-entered from a callback could have
  // spent: the request not handed already, a request sent once not sent, and the attempt's issuance the one this hand-off was
  // checked with (`d.issuance`), unspent. Then the issuance is spent: a second hand-off of the attempt finds none, and the
  // client's next attempt (a retry, a 401 refresh) is issued its own before it leaves.
  function handedOff(conn, d, req, o) {
    const { admission } = d;
    if (d.held !== null && typeof d.held === 'object' && (d.held.count !== changes.count || d.held.windows !== changes.windows)) {
      throw handoffRefused('the publication barrier or the attempt windows changed while its stores held it');
    }
    // A decision (gate-run.js `handoff`) made with no dispatch facet engaged carries what was bound then (`d.screened`). A
    // barrier bound or a window opened since - by a callback, or by code between the decision and its leave - was never
    // screened or marked for this request: it would leave past a hold, or uncounted. Asked here, after every callback and
    // inside the stores' holds, so nothing bound later still rides the leave. (A decision made with them engaged runs them.)
    if (d.screened !== undefined && (d.screened.bound !== changes.bound || d.screened.windows !== changes.windows)) {
      throw handoffRefused('a dispatch facet was bound after its decision was made, and was never screened or marked for it');
    }
    if (admission.handed.has(req)) throw handoffRefused('it was already handed off once');
    if (admission.once && admission.sends > 0) throw handoffRefused('it is sent once, and it has already left');
    if (d.issuance === null || admission.issued !== d.issuance) throw handoffRefused('the credential it was checked with was spent or issued again before it left');
    admission.issued = null;
    admission.handed.add(req);
    admission.handed.add(d.out);
    admission.handed.add(o);
    admission.sends += 1;
    // Counted here, synchronously and after every check, because this is the last step before the port is entered: what is
    // counted is what left (each retry and re-send again), never what was only asked for.
    counts.handedOff(admission.lineage, admission.method);
    creates.handedOff(admission, d.issuance);
    if (!READS.has(admission.method)) {
      for (const w of windows) w.count += 1;
      themes.wrote(conn, admission, d.lineage);
    }
  }

  // Steps 3 and 4 of every hand-off, the fence's and a decision's alike: the books and the port call, held under the lease
  // of each store the request was marked for - its create set's seal (create-facets.js `fences`) and the attempt windows
  // that counted it (marked, dispatch-facets.js) - in the exact epoch it was marked under (epoch-hold.js). A store's hold
  // is its code, so the run's last checks are asked again inside it, before the books, and the books refuse a request
  // whose barrier changed or whose run opened another attempt window meanwhile (`d.held`, the counts as the hold began:
  // the request was screened and marked on the state before); the lease is let go once the port call returns, before its
  // reply is awaited. The books count the hand-off before the call (a throw of the port's may follow bytes it wrote); that
  // the call returned without a throw is counted apart, once the hold let go, so the send stays the last thing done under
  // it - it is not yet the port's acceptance, which also needs the port's reply (effect-handle.js acceptedOf).
  // A decided request's consumer reads (`word.holds` over its prepared call: its session not closed nor cancelled, its
  // signature its own) are asked again there too, first: a store's hold is outside code, and the host session may be
  // cancelled in it. They are pure reads (run-transport.js `finalWord`), so no callback follows the last check.
  // A decided request (`prepared`) of a run given the write root's slot (`pending`) leaves with its admission's identity in the
  // slot, after the books and for the send alone, for the root's port to take (write-root.js `framed`); the slot's previous
  // value is put back after, so a send started while another was entering the port (a hook run at that send's entry) leaves
  // the outer one's in place. The fence's sends (`prepared` null) and a run without the slot leave it as it is.
  function heldLeave(conn, d, req, o, marked, send, word = null, prepared = null) {
    d.held = { count: changes.count, windows: changes.windows };
    const sent = holdThrough([...creates.fences(d.admission), ...marked], handoffRefused, () => {
      if (word !== null) word.holds(prepared);
      still(d.admission);
      handedOff(conn, d, req, o);
      if (pending === null || prepared === null) return send();
      const prior = pending.offer;
      pending.offer = d.admission.offer;
      try {
        return send();
      } finally {
        pending.offer = prior;
      }
    });
    d.admission.accepted += 1;
    return sent;
  }

  return Object.freeze({ changedFact, still, commit, rechecked, handedOff, heldLeave, counts });
}

// What a connection's `decisions` takes for `signing` (gate-run.js): own data only, so no getter runs and nothing inherited counts -
// 'engine' when absent (every client the command line makes), or 'host', a read session its host signs outside JavaScript
// (transport/host-signed-run.js). Anything else is the wiring's mistake and throws.
function decisionSigning(asked) {
  const own = Object.getOwnPropertyDescriptor(asked, 'signing');
  const signing = own === undefined ? 'engine' : own.value;
  if (signing !== 'engine' && signing !== 'host') throw new TypeError('decisions: signing is \'engine\' or \'host\'');
  return signing;
}

// The issuance an attempt's note records (gate-run.js `noteIssued`): a fresh record each time, even for the same token text. A
// connection its host signs issues only for a null note - `{ host: true }`, whose Authorization the fence holds ABSENT; a token
// told to it is no one's credential and leaves the admission with none, so nothing it signed can leave. Engine-signed, a token.
function issuanceOf(signing, token) {
  if (signing === 'host') return token === null ? Object.freeze({ host: true }) : null;
  return typeof token === 'string' ? Object.freeze({ token }) : null;
}

module.exports = { createFinalLeave, decisionSigning, issuanceOf };
