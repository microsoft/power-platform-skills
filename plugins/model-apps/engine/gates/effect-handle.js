'use strict';

// The send handle of a workflow effect as a run's client sees it (engine/gates/gate-run.js hands it to the client for an
// admission that carries a workflow effect, and engine/gates/create-facets.js for one inside a create set): the gate's mark,
// then the record read back so the fence knows the dispatch the request leaves for — the one the mark minted, never one
// read from the record; an answer is noted only for that dispatch, and the store is asked to note it only while that
// dispatch is still the record's. A throw or a rejection of either is kept by the admission's lineage: the mark's is then
// passed on (the request is not sent), the note's is not (the caller is handed the real reply; the scope fails with it).

const { MISMATCH, OUTCOME_STALE } = require('../context/workflow-effect-gate.js');
const { joinMarks } = require('../context/mark-join.js');
const L = require('../context/scope-lineage.js');
const { answerEvidence } = require('../transport/answer-evidence.js');

const statusOf = (res) => (res && Number.isInteger(res.statusCode) ? res.statusCode : res && Number.isInteger(res.status) ? res.status : null);

// What an answer proves of its request's dispatch, kept apart from the hand-off and the port's acceptance of the call: false
// when it never reached the port, or when the port said nothing left (answer-evidence.js 'not-sent', as the attempt's
// settlement recorded it); null — unknown — otherwise. Never true: that needs the port's own evidence that bytes were
// written, and no port gives it yet (a status proves a reply came, not which bytes left before it). None of the three is
// ever read as another, and none makes the effect sendable again.
function dispatchedOf(admission) {
  if (admission.sends === 0) return false;
  const evidence = admission.reply !== null && admission.reply.settled ? admission.reply.evidence : null;
  return evidence && evidence.kind === 'not-sent' ? false : null;
}

// Whether the port took the call, as far as the attempt that left shows it: false when it never reached the port or the
// hand-off's callee threw in its turn (final-leave.js heldLeave counts `accepted` only once that call returned); true once
// the port's reply was fulfilled (it took the call, whatever it then said); null — unknown — when the reply was a
// rejection (whatever it rejected with: null and undefined too) or had not come. A layer between the gate and the port may
// be an async function (legacy-request.js sendCall is one), which turns the port's own throw into a rejection: its return
// is not the port's acceptance.
function acceptedOf(admission) {
  if (admission.sends === 0 || admission.accepted === 0) return false;
  const reply = admission.reply;
  return reply !== null && reply.settled && reply.outcome === 'fulfilled' ? true : null;
}

// Kept on an admission an effect handle was made for, until its attempt's reply settles: a reply is kept for it, none yet.
const AWAITED = Object.freeze({ settled: false });

const isObject = (v) => v !== null && (typeof v === 'object' || typeof v === 'function');

// The settlement of an attempt's reply, read once, at the moment it FINALLY settled, into a frozen record of flags — never
// of words a later reader would have to judge: its integer status (or null), whether it came complete (any truthy
// `incompleteResponse` says it did not), whether it says it failed (any truthy `error`, whatever its type — an empty list
// is still a failure), the failure's words for the note, and the port's evidence of its dispatch; or that it was a
// rejection. Each field of the reply is read once. Everything the effect is settled by is decided from this record alone:
// a layer above the fence is handed the very reply object, and what it writes into it afterwards is not what the service
// answered.
function settlementOf(outcome, value) {
  if (outcome === 'rejected') return Object.freeze({ settled: true, outcome, status: null, complete: false, failed: true, words: wordsOf(value), evidence: null });
  const res = isObject(value) ? value : null;
  const code = res ? res.statusCode : undefined;
  const alt = res && !Number.isInteger(code) ? res.status : undefined;
  const failure = res ? res.error : undefined;
  const cut = res ? res.incompleteResponse : undefined;
  return Object.freeze({
    settled: true,
    outcome,
    status: Number.isInteger(code) ? code : Number.isInteger(alt) ? alt : null,
    complete: !cut,
    failed: Boolean(failure),
    words: failure ? wordsOf(failure) : null,
    evidence: answerEvidence(res),
  });
}
// A failure's words, never empty: a port may reject with nothing at all (null, undefined), or name its failure with a value
// that prints as nothing (an empty list) — that is still a failure, and the note must say so in words the gate reads as one.
const wordsOf = (e) => {
  const words = e === null || e === undefined ? '' : String((isObject(e) && e.message) || e);
  return words !== '' ? words : 'the reply of the attempt that left failed without a reason';
};

// `leave()`, and the create pin that let its attempt through told the reply of the one send that left — the port's own, as it
// came, before any layer above the fence is handed it (a thrown send as its failure). create-facets.js `handedOff` keeps the
// attempt's token on the admission in the books (`leftAs`); it is read only when this leave reached them, and once. A send
// refused before the books, a retry the pin refused, and a request no pin let through tell nothing; the reply is unchanged.
function toldLeave(admission, before, leave) {
  const tellerOf = () => {
    const left = admission.sends !== before ? admission.leftAs : null;
    if (left) admission.leftAs = null;
    return left ? left.answerTo(left.token) : null;
  };
  let sent;
  try {
    sent = leave();
  } catch (e) {
    const tell = tellerOf();
    if (tell !== null) tell({ error: e });
    throw e;
  }
  const tell = tellerOf();
  if (tell !== null) Promise.resolve(sent).then((res) => tell(res || {}), (e) => tell({ error: e }));
  return sent;
}

/**
 * `leave()`, a physical hand-off of `admission`'s request (the fence's socket, or a decision's prepared send). For an
 * admission an effect handle was made for, the reply of the attempt that left is settled here — before any layer above the
 * fence is handed it — into a frozen record on the admission (`admission.reply`, settlementOf): the caller is handed a
 * promise that settles as the reply finally did, only once the record was made. The reply is ADOPTED once, through to its
 * final fulfilment or rejection: a thenable's `then` is read once and called once at each step, and a value it resolves with
 * that is itself a thenable is followed in turn (a promise that carries a 412 and fulfils with a 204 is a 204; one that
 * rejects is a rejection). A `then` that throws, or whose read throws, and a thenable resolving to one already followed, are
 * the attempt's rejection — never a throw after the request has left. Kept only when the attempt left (the books counted
 * it); a hand-off refused or stopped before the books leaves the record as it was. Any other admission's reply is handed
 * back as it came, untouched — as it always was.
 */
function attemptReply(admission, leave) {
  const before = admission.sends;
  const sent = toldLeave(admission, before, leave);
  if (admission.reply === null || admission.sends === before) return sent;
  admission.reply = AWAITED;
  // The record is made before the caller is told; a reply whose fields throw when read is the attempt's rejection.
  const record = (outcome, value) => {
    try {
      admission.reply = settlementOf(outcome, value);
      return null;
    } catch (e) {
      admission.reply = settlementOf('rejected', e);
      return { e };
    }
  };
  const readThen = (v) => {
    if (!isObject(v)) return { then: null };
    try {
      const then = v.then;
      return { then: typeof then === 'function' ? then : null };
    } catch (e) {
      return { e };
    }
  };
  const first = readThen(sent);
  if ('e' in first) {
    record('rejected', first.e);
    return Promise.reject(first.e);
  }
  if (first.then === null) {
    const failed = record('fulfilled', sent);
    return failed ? Promise.reject(failed.e) : sent;
  }
  return new Promise((resolve, reject) => {
    // A thenable may call either callback more than once, or both, or throw after calling one: its first word is the
    // settlement, at each step of the adoption and overall.
    let settled = false;
    const followed = new Set();
    const finish = (outcome, value) => {
      if (settled) return;
      settled = true;
      const failed = record(outcome, value);
      if (failed) reject(failed.e);
      else if (outcome === 'fulfilled') resolve(value);
      else reject(value);
    };
    const adopt = (thenable, then) => {
      followed.add(thenable);
      let called = false;
      const once = (fn) => (v) => { if (!called) { called = true; fn(v); } };
      try {
        Reflect.apply(then, thenable, [once(step), once((e) => finish('rejected', e))]);
      } catch (e) {
        if (!called) { called = true; finish('rejected', e); }
      }
    };
    const step = (v) => {
      if (isObject(v) && followed.has(v)) return finish('rejected', new TypeError('the reply of the attempt that left resolved with itself'));
      const next = readThen(v);
      if ('e' in next) return finish('rejected', next.e);
      if (next.then === null) return finish('fulfilled', v);
      return adopt(v, next.then);
    };
    adopt(sent, first.then);
  });
}

// What a handed-off request's answer is noted as: the settlement of the attempt that left, never what a layer above the
// fence made of it — a status a wrapper put in its place or wrote into the reply afterwards, or one it answered before the
// reply came (then nothing is proved, and the effect is unconfirmed). A fresh frozen answer, made from the record's flags
// alone. Only a complete 412 that says no failure can make the effect definitely unsent: one whose response was cut off,
// or that says it failed, proves nothing about the write, so it is noted as a failure (unconfirmed, never sent again).
function physicalAnswer(admission) {
  const reply = admission.reply;
  if (reply === null || !reply.settled) return Object.freeze({ error: 'the reply of the attempt that left had not come when the request was answered' });
  if (reply.outcome === 'rejected') return Object.freeze({ error: reply.words });
  const error = reply.failed ? reply.words : !reply.complete && reply.status === 412 ? 'a 412 whose response was cut off proves nothing about the write' : null;
  return Object.freeze({ statusCode: reply.status, ...(error !== null ? { error } : {}), ...(!reply.complete ? { incompleteResponse: true } : {}) });
}

// `fn()`, with a throw or a rejection kept by `lineage` before it is passed on — as it was kept (a failure of nothing is
// passed on as the Error the lineage keeps for it, scope-lineage.js failureOf, so the caller and the scope see one failure).
function latched(lineage, fn) {
  let out;
  try {
    out = fn();
  } catch (e) {
    throw L.latchFailure(lineage, e);
  }
  if (out !== null && (typeof out === 'object' || typeof out === 'function') && typeof out.then === 'function') {
    return out.then(undefined, (e) => { throw L.latchFailure(lineage, e); });
  }
  return out;
}

// `fn()`, an answer note: a throw or a rejection is kept by `lineage` as the scope's outcome and answers nothing, so the
// caller is handed the real reply the note was for — the service's answer is not replaced by the store's failure, and a
// sibling of the scope is not cancelled. The record stays as the failed note left it (possibly sent), never sendable again.
// `superseded` is kept with the failure (scope-lineage.js latchFailure): once it answers true, no scope answers the failure.
function latchedNote(lineage, fn, superseded) {
  const keep = (e) => { L.latchFailure(lineage, e, superseded); return undefined; };
  let out;
  try {
    out = fn();
  } catch (e) {
    return keep(e);
  }
  if (out !== null && (typeof out === 'object' || typeof out === 'function') && typeof out.then === 'function') return out.then(undefined, keep);
  return out;
}

/**
 * @param late told each late evidence (a reply for a dispatch the record no longer holds) as a frozen
 *   `{ token, dispatchToken, status, state }` (dispatchToken: the dispatch the reply was for).
 * @param answers told each answer for the dispatch the record holds, as a frozen
 *   `{ token, dispatchToken, status, handedOff, accepted, dispatched }` (status: what answered, or null for a failure):
 *   `handedOff`, its request reached the port (the books); `accepted`, acceptedOf; `dispatched`, dispatchedOf (true or
 *   null: unknown). One with `handedOff: false` is an answer no service gave.
 * @param currentAttempt the run's attempt now: a 412 answered for an admission of an attempt that is over is late.
 * @returns `effectHandle(admission, inner, ctx)`.
 */
function createEffectHandles({ late, answers, currentAttempt, mark = (e) => e }) {
  // `fn()`, but a refusal of the store to note an outcome for a dispatch that is no longer the record's (OUTCOME_STALE)
  // is kept as late evidence instead: the reply was for a dispatch the record no longer holds.
  function staleIsLate(token, dispatchToken, status, stateNow, fn) {
    const keep = (e) => {
      if (!e || e.code !== OUTCOME_STALE) throw e;
      late(Object.freeze({ token, dispatchToken, status, state: stateNow() }));
      return undefined;
    };
    let out;
    try {
      out = fn();
    } catch (e) {
      return keep(e);
    }
    if (out !== null && typeof out === 'object' && typeof out.then === 'function') return out.then(undefined, keep);
    return out;
  }

  return function effectHandle(admission, inner, ctx) {
    const token = admission.effectToken;
    // From here the reply of each attempt that leaves is settled into a record before anyone above the fence sees it.
    admission.reply = AWAITED;
    return {
      dispatching() {
        // The screen that made this handle is code of the gate's store, and the caller's own code ran before it: a view
        // cancelled or an attempt ended meanwhile means the request will not leave, so its effect is not marked — a mark
        // made now would be a debt of a write nobody sent (unconfirmed, never sent again), not "may have been sent".
        const why = admission.attempt !== currentAttempt() ? 'the attempt it was admitted in is over' : !L.lineageLive(admission.lineage) ? 'its scope closed' : null;
        // The sent count this refusal carries is always 0: an effect scope admits only its own single write and never retries it.
        if (why) throw mark(Object.assign(new Error(`a workflow effect was not sent: ${why} before its dispatch was marked`), { code: L.SCOPE_REFUSED }), admission.lineage);
        return latched(admission.lineage, () => joinMarks([
          () => inner.dispatching(),
          () => {
            const minted = inner.dispatchToken;
            const record = admission.conn.gate.effectRecord(token);
            const why = !record ? 'is gone' : record.state !== 'dispatching' ? `is ${record.state}`
              : typeof minted !== 'string' || record.dispatchToken !== minted ? 'holds another dispatch than the one its mark recorded' : null;
            if (why) throw Object.assign(new Error(`a workflow effect was not sent: its record ${why} after its dispatch was marked`), { code: MISMATCH });
            admission.own = Object.freeze({ token, dispatchToken: minted, effect: ctx.effect });
          },
        ]));
      },
      answered(res) {
        // A note that failed is superseded once the store records this dispatch confirmed: a read proved the write made
        // (workflow-drive.js driveState), so the answer the note was to keep can no longer change the record or a later run.
        // Asked when a scope closes and when the run's failure is read; a store that cannot answer supersedes nothing.
        const proved = () => {
          const own = admission.own;
          const now = own ? admission.conn.gate.effectRecord(token) : null;
          return Boolean(now) && now.state === 'confirmed' && now.dispatchToken === own.dispatchToken;
        };
        return latchedNote(admission.lineage, () => {
          const record = admission.conn.gate.effectRecord(token);
          const answer = admission.sends > 0 ? physicalAnswer(admission) : res;
          const status = statusOf(answer);
          const own = admission.own;
          const current = own && record && record.state === 'dispatching' && record.dispatchToken === own.dispatchToken;
          if (!current || (status === 412 && admission.attempt !== currentAttempt())) {
            // Kept with the dispatch it was sent for (null when it was never marked), not the one the record holds now.
            late(Object.freeze({ token, dispatchToken: own ? own.dispatchToken : null, status, state: record ? record.state : null }));
            return undefined;
          }
          // Marked, and never handed to the socket (the fence refused it, or a layer above the fence answered for it): the
          // answer is no service's, so it proves nothing about the write — a local 412 must not make the effect definitely
          // unsent, which a later run would send again. It is noted as a lost answer (unconfirmed: proved by reading, never
          // sent again), and the run keeps the fact that it did not leave. A workflow effect is sent once, so `sends` is
          // this request's.
          answers(Object.freeze({ token, dispatchToken: own.dispatchToken, status, handedOff: admission.sends > 0, accepted: acceptedOf(admission), dispatched: dispatchedOf(admission) }));
          const noted = admission.sends === 0 ? { error: 'it was not handed off' } : answer;
          // Joined here, not by the client, so a note that answers anything but "recorded" is kept by the scope as a
          // failure of the note, as a throw is.
          return staleIsLate(token, own.dispatchToken, status, () => {
            const now = admission.conn.gate.effectRecord(token);
            return now ? now.state : null;
          }, () => joinMarks([() => inner.answered(noted, Object.freeze({ dispatchToken: own.dispatchToken }))]));
        }, proved);
      },
    };
  };
}

module.exports = { createEffectHandles, attemptReply };
