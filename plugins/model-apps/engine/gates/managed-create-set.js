'use strict';
// The managed create set facet of the explicit write gates: the send-once row protocol of a protected create set
// (host/managed-bindings.js `rowProtocol`) decided per set, from the facet the request's ticket carries, without
// async context. It stands beside the command line's gate (host/managed-create-transport.js), which reads the request's view;
// engine/gates/gate-run.js is the only module that calls this one (`managedCreateSet(set)`, `runManagedCreateSet`).
//
// The decisions are the ambient gate's, in the same order and with the same refusals, so a pair of the two routes can
// compare traces line for line (scripts/tests/gate-pairs-create.test.js). Inside a set, every mutation must be a
// prepared row request or completion effect of the set (its store, an attempt token of the set, that attempt's epoch);
// everything else that writes is refused unsent:
//   - a set over another store than the run's bound one, or a run with no bound store (a wiring fault);
//   - any DELETE (the set names the code);
//   - a `$batch`, but for the one Custom API change set the set opts into with `batch` — every part classified and
//     checked before ANY part is claimed, so a change set refused at its last part claims none of its first ones;
//   - a mutation the classifier does not name, a token outside the set, a row the protocol does not hold under that id
//     and parent, a row or effect already sent once in this set or by an earlier run (a second claim).
// The first local failure is latched in the set's state (`errors`): after it every mutation of the set is refused, and
// it is what the set answers as `localError`, whatever the SDK made of the thrown error. Rows and effects whose send
// was sealed and never answered when the set closed are `unknown` facts (`unanswered: true`).
//
// What differs from the ambient gate, on purpose, and only where the ambient one cannot be reached by a store today:
//   - the seal (sealRowDispatch / markRowEffectDispatch) is a MARK joined by the client (engine/context/mark-join.js):
//     a store that answers a promise holds the send until the seal is durable; the ambient handle drops that promise,
//     so the request could leave before its seal was written. The seal must answer that it was recorded (nothing): any
//     other answer, or a rejection, is ambiguous — refused unsent, and unknown at the close, never success. A note that a
//     create never started (noteRowsNotStarted) is joined the same way, and affirmed only once it answered so;
//   - after a held seal settles, the set is checked again: a set that closed while its seal was held sends nothing. A
//     seal still held at the close may be durable, so its rows or effect are `unknown` facts then, as a request sent and
//     not answered is — what the store will read them as (`handedOff: false` when it never reached the socket);
//   - at the physical handoff (the run's fence, nothing awaited before the socket) the set is asked again: still open,
//     not latched, the seal recorded, and the store still holding it in the send window the set took the attempt over in
//     (another run may have claimed it since); a reply is read only while that still holds (create-facets.js keeps a
//     reply for an attempt or scope that ended as late evidence instead).
//
// One rule holds at every point where this facet hands control to code outside the gate — every `await`, and every call
// of a function not defined in engine/gates/: the seal, the not-started note, the store's reads (`refresh`, `snapshot`),
// the classifier, the content kit's readers (a reply's decoders included) and (create-facets.js, gate-run.js) the
// workflow gate's screen and recheck, a create pin's matcher and a send observer above the fence: once that code returns
// or its promise settles, the set is validated again in full (open, unlatched, its attempt and scope current, the
// store's authoritative epoch, and the seal still the store's) before the next effect — the seal, the socket, a note or
// a fact. And every acknowledgement needs evidence of a physical handoff: a reply is read for the set only when the run's
// fence handed its request to the socket, so a locally produced answer (a create pin's 409, a short-circuit above the
// socket) never acknowledges a row. The points are read from the source, not listed from memory:
// engine/tests/helpers/hand-off-points.js derives them, and scripts/tests/gate-managed-create.test.js fails for any point
// with no row of its hand-off table (one that fires there and asserts nothing is sent) or reasoned exemption.
//
// The content readers — how an answer names its row (answerOf), how a change set is framed and answered (the batch
// readers), the projection hash (sentProjection), whether a refusal says a create never started — stay host code: they
// read bytes, headers and hashes the engine does not own yet. The composer hands them in as one `kit`:
//   { apiPath(url), sentProjection(fields), answerOf(res, expect), batchConfig(batch), parseCustomApiChangeset(req,
//     batch, { limit }), constituentFault(c, k, boundId), readChangesetAnswer(res, plan), MAX_BATCH_PARTS,
//     ROLES: { root: { kind } }, notStartedAnswer(req, res), dataverseErrorCode(body) }

const { normalizeGuid } = require('../contract/canonical.js');
const { runCleanup } = require('./cleanup.js');

const MISMATCH = 'managed-create-request-mismatch';
const HEX64 = /^[0-9a-f]{64}$/;
const FIELD_NAME = /^[A-Za-z_][A-Za-z0-9_@.]{0,127}$/;
const KIT_FUNCTIONS = ['apiPath', 'sentProjection', 'answerOf', 'batchConfig', 'parseCustomApiChangeset', 'constituentFault', 'readChangesetAnswer', 'notStartedAnswer', 'dataverseErrorCode'];

const mismatch = (message, code = MISMATCH) => Object.assign(new Error(message), { code });
const isRead = (method) => method === 'GET' || method === 'HEAD';
const isPlain = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const isThenable = (v) => v !== null && (typeof v === 'object' || typeof v === 'function') && typeof v.then === 'function';
const statusOf = (res) => (res && Number.isInteger(res.statusCode) ? res.statusCode : res && Number.isInteger(res.status) ? res.status : null);
// A value a store answered, named in a refusal without its content (it may be anything the store returned).
const shown = (v) => (v === null ? 'null' : Array.isArray(v) ? 'an array' : typeof v === 'object' ? 'an object' : typeof v === 'function' ? 'a function' : String(v));

/** `kit` checked once, when the run is made: every reader present, so no set fails later for a missing one. */
function checkCreateKit(kit) {
  if (!kit || typeof kit !== 'object' || !KIT_FUNCTIONS.every((f) => typeof kit[f] === 'function')
    || !Number.isInteger(kit.MAX_BATCH_PARTS) || !kit.ROLES || !kit.ROLES.root || typeof kit.ROLES.root.kind !== 'string') {
    throw new TypeError(`managedCreate: the content kit needs ${KIT_FUNCTIONS.join(', ')}, MAX_BATCH_PARTS and ROLES.root.kind`);
  }
  return kit;
}

/** The state of one set (see runWithManagedCreateSet in host/managed-create-transport.js for `set`); throws as it does. */
function createSetState(set, kit) {
  if (!set || typeof set.classify !== 'function' || !Array.isArray(set.entries) || set.entries.length === 0) throw new TypeError('runWithManagedCreateSet needs the set\'s entries and its classifier');
  const batch = set.batch === undefined || set.batch === null ? null : kit.batchConfig(set.batch);
  const entries = new Map();
  for (const e of set.entries) {
    if (!e || typeof e.token !== 'string' || entries.has(e.token)) throw new TypeError('runWithManagedCreateSet entries are distinct { token, epoch }');
    entries.set(e.token, { token: e.token, epoch: e.epoch === undefined ? null : e.epoch });
  }
  return {
    kit, store: set.store || null, entries, classify: set.classify, deleteCode: set.deleteCode || MISMATCH, label: set.label || 'create set', batch,
    sent: new Set(), facts: [], errors: [], handles: [], closed: false,
  };
}

/** Keep `e` as one of the set's local failures; the first one kept is the one the set answers (localError). */
function latchSet(state, e) {
  if (!state.errors.includes(e)) state.errors.push(e);
}
function guard(state, fn) {
  try {
    return fn();
  } catch (e) {
    latchSet(state, e);
    throw e;
  }
}

/**
 * Close the set: nothing of it is sent or read after this; a send sealed and never answered is an unknown fact. Each
 * request's facts are counted as their own clean-up step (engine/gates/cleanup.js): one that throws is reported once the
 * others are counted, never in their place.
 */
function closeSet(state) {
  if (state.closed) return;
  state.closed = true;
  runCleanup('a create set\'s requests were not all counted at its close', state.handles.map((pending, i) => ({
    name: `request ${i + 1} facts`,
    run: () => { state.facts.push(...pending()); },
  })));
}

/** What the set answers once closed: its first local failure and its facts. */
function setOutcome(state) {
  return { localError: state.errors[0] || null, facts: state.facts.slice() };
}

// The store errors (managed-bindings.js CODES) thrown before the disk is touched: the lease not obtained, the file not
// readable under it, or a refusal of the change itself (thrown inside its callback, or by mutate's own pre-write checks).
// A seal that throws one of them proved that nothing was recorded. Any other throw — `managed-binding-write-failed` (the
// file may already be replaced when the read-back fails), an uncoded error, a store of another shape — may follow a
// write that committed, so it is ambiguous. A store that knows says so with `refusedBeforeWrite` (as its risk
// acceptance does).
const UNWRITTEN = new Set(['managed-binding-store-busy', 'managed-binding-store-unreadable', MISMATCH, 'managed-settlement-pending', 'managed-not-settled',
  'managed-binding-generation-conflict', 'managed-binding-store-full', 'managed-binding-group-invalid']);
const provenUnwritten = (e) => !!e && typeof e === 'object' && (e.refusedBeforeWrite === true || (e.refusedBeforeWrite !== false && UNWRITTEN.has(e.code)));

// The store as it is now: a reread of its file where the store can (refresh), so a copy this handle cached before another
// run claimed the attempt is not taken for the current state; the cached copy (snapshot) from a store that cannot reread.
// Still a pre-check, made when no lease is held: the store re-checks the epoch under its lease when it writes a seal or a
// note, and the run holds it under that lease from its last check through the socket (a handle's `fence`, epoch-hold.js).
const current = (store) => (typeof store.refresh === 'function' ? store.refresh() : store.snapshot());

// The persisted attempt of `token` as the store holds it now (current).
function attemptOf(store, token) {
  const snap = current(store);
  const a = snap && snap.envelope ? snap.envelope.attempts.find((x) => x.token === token) : null;
  if (!a || !a.rowProtocol) throw mismatch('the request names an attempt the store does not hold with a row protocol; it was not sent');
  return a;
}

function checkRows(state, store, c) {
  if (!Array.isArray(c.rows) || c.rows.length === 0) throw mismatch('a row request names no row; it was not sent');
  const a = attemptOf(store, c.token);
  const rows = c.rows.map((r) => {
    if (!r || typeof r.kind !== 'string' || typeof r.key !== 'string') throw mismatch('a row request names a row without a kind and key; it was not sent');
    const id = normalizeGuid(r.id);
    const parentId = r.parentId === null || r.parentId === undefined ? null : normalizeGuid(r.parentId);
    const p = a.rowProtocol.rows.find((x) => x.kind === r.kind && x.key === r.key);
    const what = `the ${r.kind} "${r.key}" of the managed ${a.family} "${a.key}"`;
    if (!p || !id || p.id !== id) throw mismatch(`${what} is not prepared under the id ${r.id}; the request was not sent`);
    if ((p.parentId || null) !== parentId) throw mismatch(`${what} is sent under another parent than the one prepared; the request was not sent`);
    if (p.dispatched || state.sent.has(`row\u0000${c.token}\u0000${id}`)) throw mismatch(`${what} was already sent once; it is not sent again`);
    if (!Array.isArray(r.sentFields) || !r.sentFields.every((f) => typeof f === 'string' && FIELD_NAME.test(f)) || !HEX64.test(String(r.sentSha256))) {
      throw mismatch(`${what} has no sealed projection of the request; it was not sent`);
    }
    if (r.answer !== undefined && !(isPlain(r.answer) && typeof r.answer.at === 'string' && FIELD_NAME.test(r.answer.at) && FIELD_NAME.test(String(r.answer.key)) && isPlain(r.answer.match) && Object.keys(r.answer.match).length > 0)) {
      throw mismatch(`${what} names no usable place to find it in the answer; the request was not sent`);
    }
    return { kind: r.kind, key: r.key, id, sentFields: [...new Set(r.sentFields)].sort(), sentSha256: r.sentSha256, mode: p.mode, ...(r.answer ? { answer: r.answer } : {}) };
  });
  if (new Set(rows.map((r) => r.id)).size !== rows.length) throw mismatch('a row request names one row twice; it was not sent');
  if (typeof c.expectTable !== 'string' || !FIELD_NAME.test(c.expectTable) || typeof c.expectKey !== 'string' || !FIELD_NAME.test(c.expectKey)) {
    throw mismatch('a row request does not name the table and primary key its answer is read against; it was not sent');
  }
  return rows;
}

// The seal as a mark the client joins. It must answer that it was recorded: nothing (undefined), at once or as a promise,
// as every store today answers at once. A throw the store raised before touching its file (provenUnwritten) is a refusal
// — nothing was recorded, nothing is sent, and the request may be dispatched again. Any other throw, any other answer,
// and a rejection are ambiguous: the seal may be durable, so the request is refused unsent and the close counts it
// unknown (as the store will read it), never acknowledged and never unsent. A held seal is checked again once it
// settles: a set that closed meanwhile sends nothing (its close already counted it); the rest is the handoff's recheck.
// `what` names the request in the refusal; `s` is its handle's state (sendHandle).
function sealMark(state, what, seal, s) {
  const recorded = (v) => {
    if (v === undefined) return;
    s.ambiguous = true;
    throw mismatch(`${what} was not sent: its seal did not answer that it was recorded (it answered ${shown(v)})`);
  };
  let out;
  try {
    out = seal();
  } catch (e) {
    if (provenUnwritten(e)) s.sealing = false;
    else s.ambiguous = true;
    throw e;
  }
  if (!isThenable(out)) {
    recorded(out);
    // The seal is the store's code: a set it closed while it ran sends nothing, as after a held seal.
    if (state.closed) throw mismatch(`${what} was sent after its create set ended; it was not sent`);
    s.dispatched = true;
    return undefined;
  }
  return Promise.resolve(out).then((v) => guard(state, () => {
    recorded(v);
    if (state.closed) throw mismatch(`${what} was sent after its create set ended; it was not sent`);
    s.dispatched = true;
  }), (e) => {
    s.ambiguous = true;
    latchSet(state, e);
    throw e;
  });
}

// Why the store no longer holds what a handle of `token` sealed, or null: the attempt still sending in the send window the
// set took it over in (another run that claimed it since has moved its window; with a null epoch the set took it with
// none, and one opened since), and `held(rowProtocol)` — each row, or the effect, still dispatched as it was sealed. The
// store checks the epoch when a seal or a note is written (managed-bindings.js sendingRowAttempt), not when a request it
// sealed leaves or is answered: this is that check, at the handoff and at the reply. With `held` null it is asked before
// the seal: the store skips its own epoch check for a seal of a null epoch, so an attempt the set took with no window and
// another run has opened one over since would be sealed under that run's window.
function stillSealed(store, token, entry, held) {
  let a;
  try {
    a = attemptOf(store, token);
  } catch {
    return 'its attempt is not one the store holds any more';
  }
  if (a.phase !== 'sending') return `its attempt is no longer sending (${String(a.phase)})`;
  if ((a.sendWindow ? a.sendWindow.epoch : null) !== entry.epoch) return held ? 'its attempt was claimed by another run since it was sealed' : 'its attempt was claimed by another run since its create set took it over';
  return !held || held(a.rowProtocol) ? null : 'the store no longer holds its seal';
}
const sealedRows = (rows) => (rp) => rows.every((r) => {
  const x = rp.rows.find((p) => p.kind === r.kind && p.key === r.key);
  return !!x && x.id === r.id && x.dispatched === true && x.sentSha256 === r.sentSha256;
});

// A send handle of one request of the set. Its state keeps the set's logical decision apart from what physically
// happened: the claim (`state.sent`, taken when the request was screened) is the set's; `dispatched` the durable mark (the
// seal recorded); `ambiguous` a seal that may or may not be; `handed` the physical send (the run's fence handed it to the
// socket); `answered` the one reply taken; `noting` its facts still being read (a decoder or a note running, or held);
// `lost` a reply that was no longer the set's when it came or once it was read (late evidence).
//   dispatching(authorised)  seals once (a second dispatch is refused), after asking the store that the attempt is still
//                  in the window the set took it in (`claimable()`) and then the caller that the request is still the
//                  run's (`authorised()` throws if not), and answers the mark's join value;
//   recheck()      at the handoff, with nothing awaited before the socket: throws (latched) unless the set is open and
//                  unlatched and the seal recorded and still the store's (`still()`: why not, or null);
//   stillOpen()    the last check before the socket, reading nothing: the set open and unlatched;
//   fence          the store, attempt and exact epoch (null included) it was sealed under, which the run holds under the
//                  store's lease from its last check through the socket (epoch-hold.js);
//   handed()       the run's fence handed it to the socket;
//   owned()        whether a reply may still be read for the set: open, and the store still holding the seal;
//   answered(res, ours, onLate)  takes one reply, never after the close, and only a reply the socket gave: a request that
//                  never reached it (refused at the fence, stopped by a create pin) has no service evidence, whatever a
//                  local layer answered, and the close counts it sealed and not handed off. `ours()` is the caller's
//                  why the request is no longer the set's (its attempt or scope over), or null; asked, with the store's
//                  seal, before the reply is read and again once its facts are, since the decoder and a note are code
//                  outside the gate. A reply no longer the set's is `onLate(why, status)` and the request stays unknown.
//                  Answers undefined, or a promise of it the client joins.
// `unknownFacts(extra)` the request's facts as unknown; `onAnswer(res, dispatched, stillOurs)` its facts read from a reply
// (or a promise of them, when a note of the reply is held).
function sendHandle(state, { what, token, seal, unknownFacts, onAnswer, still, claimable, fence }) {
  const s = { sealing: false, dispatched: false, ambiguous: false, handed: false, answered: false, noting: false, lost: false };
  // At the close, a request whose seal was started (recorded, held or ambiguous) and whose reply was not read, whose
  // reply is still being read, or whose reply was no longer the set's, may be applied: an unknown fact. One that never
  // reached the socket says so.
  state.handles.push(() => ((((s.dispatched || s.sealing || s.ambiguous) && !s.answered) || s.noting || s.lost)
    ? unknownFacts({ status: null, unanswered: true, ...(s.handed ? {} : { handedOff: false }) }) : []));
  const unreadable = (res, e) => {
    s.noting = false;
    latchSet(state, e);
    if (!state.closed) state.facts.push(...unknownFacts({ status: statusOf(res), unreadable: true }));
  };
  const owned = (facts) => {
    if (state.closed) return false;
    try {
      return still(facts) === null;
    } catch {
      return false;
    }
  };
  const stillOpen = () => {
    if (state.closed) throw mismatch(`a ${what} was not sent: its create set has ended`);
    if (state.errors.length) throw mismatch(`a ${what} was not sent: an earlier request of this create set failed locally, and nothing further is sent`);
  };
  return {
    token,
    dispatching(authorised = () => {}) {
      return guard(state, () => {
        if (s.dispatched || s.sealing || s.ambiguous) throw mismatch(`a send-once ${what} was about to be sent a second time; it was not sent`);
        if (state.closed) throw mismatch(`a ${what} was sent after its create set ended; it was not sent`);
        const why = claimable();
        // The store read above is the store's code: the set, and the run's authority over the request (its attempt and
        // scope: create-facets.js), are asked again after it, before the seal.
        stillOpen();
        if (why) throw mismatch(`a ${what} was not sent: ${why}`);
        authorised();
        s.sealing = true;
        return sealMark(state, `a ${what}`, seal, s);
      });
    },
    recheck() {
      guard(state, () => {
        stillOpen();
        if (!s.dispatched) throw mismatch(`a ${what} was not sent: its seal was not recorded before it left`);
        const why = still();
        if (why) throw mismatch(`a ${what} was not sent: ${why}`);
      });
    },
    stillOpen() { guard(state, stillOpen); },
    fence,
    handed() { s.handed = true; },
    owned,
    answered(res, ours = () => null, onLate = () => {}) {
      if (s.answered || state.closed || !s.handed) return undefined;
      const lost = (facts) => {
        // `ours()` again after `owned`: owned reads the store (its refresh is the store's code), and a run cancelled or
        // rolled over during that read must not have its reply read, or its facts placed, for the set.
        const why = ours() || (owned(facts) ? null : 'superseded') || ours();
        if (!why || state.closed) return false;
        s.lost = true;
        onLate(why, statusOf(res));
        return true;
      };
      s.answered = true;
      if (lost()) return undefined;
      s.noting = true;
      let facts;
      try {
        // The decoders are host code too: a note that the create never started is recorded only if the request is still
        // the run's once they returned (refusedUnstarted asks `stillOurs` right before the note).
        facts = onAnswer(res, s.dispatched, () => ours() || (state.closed ? 'closed' : null));
      } catch (e) {
        unreadable(res, e);
        throw e;
      }
      const place = (f) => {
        s.noting = false;
        if (state.closed || lost(f)) return;
        state.facts.push(...f);
      };
      if (!isThenable(facts)) return place(facts);
      return Promise.resolve(facts).then(place, (e) => {
        unreadable(res, e);
        throw e;
      });
    },
  };
}

function rowHandle(state, store, entry, c, rows, req) {
  const { kit } = state;
  for (const r of rows) state.sent.add(`row\u0000${c.token}\u0000${r.id}`);
  const expectId = c.expectId === undefined ? rows[0].id : c.expectId === null ? null : normalizeGuid(c.expectId);
  const expect = { id: expectId, table: c.expectTable, key: c.expectKey, children: rows.filter((r) => r.answer).map((r) => ({ id: r.id, ...r.answer })) };
  const fact = (a) => rows.map((r) => ({ type: 'row', token: c.token, kind: r.kind, key: r.key, id: r.id, mode: r.mode, ...a }));
  return sendHandle(state, {
    what: 'row request',
    token: c.token,
    seal: () => store.sealRowDispatch({ token: c.token, epoch: entry.epoch, rows: rows.map(({ kind, key, id, sentFields, sentSha256 }) => ({ kind, key, id, sentFields, sentSha256 })) }),
    unknownFacts: (extra) => fact({ outcome: 'unknown', ...extra }),
    onAnswer: (res, dispatched, stillOurs) => {
      const answer = kit.answerOf(res, expect);
      const refused = answer.outcome === 'unknown' && dispatched ? refusedUnstarted(kit, store, entry, c.token, rows, req, res, stillOurs) : null;
      const read = (r) => fact(r ? { ...answer, ...r } : answer);
      return isThenable(refused) ? refused.then(read) : read(refused);
    },
    // Once a not-started note answered recorded, the store un-sealed the rows on purpose (noteRowsNotStarted): what is
    // asked then is that the attempt is still the set's, in the window it was noted in — not the seal the note cleared.
    still: (facts) => stillSealed(store, c.token, entry, facts && facts.some((f) => f.notStarted === true) ? () => true : sealedRows(rows)),
    claimable: () => stillSealed(store, c.token, entry, null),
    fence: Object.freeze({ store, token: c.token, epoch: entry.epoch }),
  });
}

// A rejection that says a CREATE request was never carried out un-seals its rows (managed-bindings.js
// noteRowsNotStarted); see refusedUnstarted in host/managed-create-transport.js. Best effort, never a throw: the rows are
// `notStarted` only once the note answered that it was recorded (nothing, at once or as a promise, which is joined); any
// other answer, a throw or a rejection leaves them as the reply read them. `stillOurs()` is the reply's handle's why the
// request is no longer the run's (its attempt or scope over, its set closed), or null: asked after the decoders (the
// answer's reader above, notStartedAnswer here) and before the note, so a run that ended while they ran notes nothing.
function refusedUnstarted(kit, store, entry, token, rows, req, res, stillOurs) {
  if (!req || req.method !== 'POST' || !rows.every((r) => r.mode === 'create') || typeof store.noteRowsNotStarted !== 'function') return null;
  if (!kit.notStartedAnswer(req, res)) return null;
  if (stillOurs()) return null;
  const noted = (v) => (v === undefined ? { notStarted: true, serviceCode: kit.dataverseErrorCode(res.body) } : null);
  let out;
  try {
    out = store.noteRowsNotStarted({ token, epoch: entry.epoch, rows: rows.map(({ kind, key, id, sentSha256 }) => ({ kind, key, id, sentSha256 })) });
  } catch {
    return null;
  }
  return isThenable(out) ? Promise.resolve(out).then(noted, () => null) : noted(out);
}
function effectHandle(state, store, entry, c) {
  const id = normalizeGuid(c.id);
  if (c.kind !== 'membership' && c.kind !== 'rule-state') throw mismatch(`a completion effect of kind ${c.kind} is not one a create set prepares; it was not sent`);
  if (!id) throw mismatch('a completion effect names no row id; it was not sent');
  const a = attemptOf(store, c.token);
  const e = a.rowProtocol.effects.find((x) => x.kind === c.kind && x.id === id);
  if (!e) throw mismatch(`the ${c.kind} of ${id} is not an effect the managed ${a.family} "${a.key}" prepared; it was not sent`);
  const k = `effect\u0000${c.token}\u0000${c.kind}\u0000${id}`;
  if (e.dispatched || state.sent.has(k)) throw mismatch(`the ${c.kind} of ${id} was already sent once; it is not sent again`);
  state.sent.add(k);
  return sendHandle(state, {
    what: 'completion effect',
    token: c.token,
    seal: () => store.markRowEffectDispatch({ token: c.token, epoch: entry.epoch, kind: c.kind, id }),
    unknownFacts: (extra) => [{ type: 'effect', token: c.token, kind: c.kind, id, outcome: 'unknown', ...extra }],
    onAnswer: (res) => [{ type: 'effect', token: c.token, kind: c.kind, id, ...state.kit.answerOf(res, null) }],
    still: () => stillSealed(store, c.token, entry, (rp) => rp.effects.some((x) => x.kind === c.kind && x.id === id && x.dispatched === true)),
    claimable: () => stillSealed(store, c.token, entry, null),
    fence: Object.freeze({ store, token: c.token, epoch: entry.epoch }),
  });
}

// The one `$batch` a set that opted in may send (managed-create-batch.js); see batchHandle in
// host/managed-create-transport.js. Every part is classified and checked before any is claimed: the admission is atomic.
function batchHandle(state, store, req) {
  const { kit } = state;
  const snap = current(store);
  const prepared = (snap && snap.envelope ? snap.envelope.attempts : [])
    .filter((x) => state.entries.has(x.token) && x.rowProtocol).reduce((n, x) => n + x.rowProtocol.rows.length, 0);
  const parsed = kit.parseCustomApiChangeset(req, state.batch, { limit: Math.min(prepared, kit.MAX_BATCH_PARTS) });
  let token = null;
  const admitted = parsed.constituents.map((k) => {
    const what = `a $batch was not sent: its part ${k.contentId}`;
    const c = state.classify({ method: k.method, url: k.url, body: k.body, headers: { ...k.headers }, contentId: k.contentId });
    const fault = kit.constituentFault(c, k, parsed.boundId);
    if (fault) throw mismatch(`${what} ${fault}`);
    if (token === null) token = c.token;
    if (c.token !== token) throw mismatch('a $batch was not sent: its parts belong to more than one attempt');
    if (!state.entries.has(c.token)) throw mismatch(`${what} names an attempt outside this create set`);
    const [row] = checkRows(state, store, c);
    if (kit.sentProjection(Object.fromEntries(row.sentFields.map((f) => [f, k.json[f]]))).sentSha256 !== row.sentSha256) {
      throw mismatch(`${what} seals another projection than the one it carries`);
    }
    if (row.mode !== k.mode) throw mismatch(`${what} would ${k.mode === 'update' ? 'edit a row the set creates' : 'write a child the set does not create'}`);
    return { contentId: k.contentId, role: k.role, id: k.id, row };
  });
  if (new Set(admitted.map((x) => x.row.id)).size !== admitted.length) throw mismatch('a $batch was not sent: it writes one row twice');
  const a = attemptOf(store, token), boundId = parsed.boundId || (a.rowProtocol.rows.find((r) => r.id === admitted[0].row.id) || {}).parentId; // a lone label edit names no API
  const root = a.rowProtocol.rows.find((r) => r.kind === kit.ROLES.root.kind && r.parentId === null && r.id === boundId);
  if (a.family !== 'customApi' || !a.root || a.root.kind !== kit.ROLES.root.kind || normalizeGuid(a.root.id) !== boundId || !root || root.mode !== 'update') {
    throw mismatch('a $batch was not sent: the API it edits is not one its attempt already binds');
  }
  const entry = state.entries.get(token);
  const answerPlan = { apiBase: state.batch.apiBase, boundId, constituents: [...admitted, ...parsed.labels].map(({ contentId, role, id }) => ({ contentId, role, id })) };
  for (const x of admitted) state.sent.add(`row\u0000${token}\u0000${x.row.id}`);
  const facts = (read) => admitted.map((x, i) => ({
    type: 'row', token, kind: x.row.kind, key: x.row.key, id: x.row.id, mode: x.row.mode, contentId: x.contentId, ...read(i),
  }));
  return sendHandle(state, {
    what: '$batch',
    token,
    seal: () => store.sealRowDispatch({ token, epoch: entry.epoch, rows: admitted.map(({ row: { kind, key, id, sentFields, sentSha256 } }) => ({ kind, key, id, sentFields, sentSha256 })) }),
    unknownFacts: (extra) => facts(() => ({ outcome: 'unknown', ...extra })),
    onAnswer: (res) => {
      const read = kit.readChangesetAnswer(res, answerPlan);
      return facts((i) => ({ ...read.parts[i], batchStatus: read.batchStatus, ...(read.failure ? { changesetFailure: read.failure } : {}) }));
    },
    still: () => stillSealed(store, token, entry, sealedRows(admitted.map((x) => x.row))),
    claimable: () => stillSealed(store, token, entry, null),
    fence: Object.freeze({ store, token, epoch: entry.epoch }),
  });
}

/**
 * Screen one request of the set `state` against `bound` (the run's bound store, or null): null to let it pass (a read),
 * a send handle, or a throw (latched in the set) that refuses it unsent. The order is the ambient gate's.
 */
function screenSet(state, bound, { method, url, body, headers } = {}) {
  const m = String(method || 'GET').toUpperCase();
  if (isRead(m)) return null;
  return guard(state, () => {
    if (state.closed) throw mismatch(`a ${m} was not sent: its create set has ended`);
    if (state.errors.length) throw mismatch(`a ${m} was not sent: an earlier request of this create set failed locally, and nothing further is sent`);
    if (!bound) throw mismatch(`a ${m} was not sent: the managed create gate is not bound to the invocation's binding store`);
    if (state.store && state.store !== bound) throw mismatch(`a ${m} was not sent: the create set belongs to another binding store than the gate's`);
    if (m === 'DELETE') throw mismatch(`a DELETE was not sent: a protected ${state.label} never removes a row`, state.deleteCode);
    if (m === 'POST' && state.kit.apiPath(url) === '$batch') {
      if (!state.batch) throw mismatch(`a $batch was not sent: a protected ${state.label} sends each change on its own`);
      return batchHandle(state, bound, { url, body, headers });
    }
    const c = state.classify({ method: m, url, body, headers });
    if (!c) throw mismatch(`a ${m} was not sent: it is not a change the protected ${state.label} prepared`);
    const entry = state.entries.get(c.token);
    if (!entry) throw mismatch(`a ${m} was not sent: it names an attempt outside this create set`);
    if (c.type === 'rows') return rowHandle(state, bound, entry, c, checkRows(state, bound, c), { method: m, url, headers });
    if (c.type === 'effect') return effectHandle(state, bound, entry, c);
    throw mismatch(`a ${m} was not sent: the classifier answered an unknown request type`);
  });
}

/** The store check of the ambient deferred gate's `bind`: answers the store to bind, or throws as it does. */
function checkBind(current, next) {
  if (!next || typeof next.snapshot !== 'function' || typeof next.sealRowDispatch !== 'function') throw new TypeError('the managed create gate binds to a managed binding store');
  if (current && current !== next) throw new Error('the managed create gate is already bound to another managed binding store');
  return next;
}

/** The refusal a request two gates both claim is refused with (composeWriteGates in host/managed-create-transport.js). */
const twoClaims = (method) => mismatch(`a ${String(method || 'GET').toUpperCase()} was not sent: two write gates both claim it`);

module.exports = { MISMATCH, checkCreateKit, createSetState, latchSet, closeSet, setOutcome, screenSet, checkBind, twoClaims };
