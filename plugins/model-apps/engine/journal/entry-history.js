'use strict';
// How one create-one entry (engine/journal/entry-state.js) may change between two copies of it, decided in one place
// for every reader that compares copies: the workspace/record reconciliation and the journal's own writes.
//
// A dispatch is a request that may have reached the environment. Its number, its operation and the time it was
// recorded are its identity: they are written once, before the request is sent, and never change. Its status may only
// move from `outstanding` (nothing specific to this request seen) to what discharged it — `answered`, `row-bounded` or
// `attested` — and from nowhere else: an answer does not become outstanding again, and one discharge is not swapped
// for another. A later copy may add dispatches after the ones an earlier copy has; it may never drop one, except a
// request the server refused, folded into the count of refused requests (`refusedEarlier` grows by exactly the number
// dropped): a refusal is known to have changed nothing; or a published list every request of which was answered,
// replaced by its binding (entry-state.js, compactValue). Anything else is two different histories, which only another
// writer (or a lost write) explains, and is held.
//
// No Node, no clock, no module state (engine rules): this file only compares values.

const { classifyEntry, createOneProblem } = require('./entry-state.js');

// The rank of create-one's phases (engine/operations/create-one.js): a later copy never has a lower one.
// `abandoned` ranks with `sending`: an entry whose every request was refused may be abandoned, and sent again later.
const PHASE_RANK = { begun: 0, sending: 1, abandoned: 1, created: 2, 'publish-dispatched': 3, published: 4 };
const DISCHARGED = ['answered', 'row-bounded', 'attested'];
const INTENT = ['schemaVersion', 'kind', 'id', 'expectedSha256', 'entity'];

/**
 * Why `after` is not a later copy of `before` (both understood create-one values), or null. `after` keeps every
 * dispatch of `before` with the same number, operation and time, in place; each status is unchanged or moved from
 * outstanding to a discharge; `after` may add dispatches; the phase never goes back.
 */
function historyProblem(before, after) {
  for (const k of INTENT) if (before[k] !== after[k]) return `the ${k} differs`;
  if (PHASE_RANK[after.phase] < PHASE_RANK[before.phase]) return `the phase went back from ${before.phase} to ${after.phase}`;
  if (before.answeredEarlier !== undefined || after.answeredEarlier !== undefined) return bindingProblem(before, after);
  let folded = 0;
  for (const b of before.dispatches) {
    const a = after.dispatches.find((d) => d.n === b.n);
    if (!a && b.refused) { folded += 1; continue; }
    if (!a) return `request #${b.n} is missing`;
    if (a.op !== b.op || a.at !== b.at) return `request #${b.n} (${b.op} recorded at ${b.at}) is a different request there (${a.op} recorded at ${a.at})`;
    if (a.status === b.status && a.by === b.by && a.refused === b.refused) continue;
    if (b.status === 'outstanding' && DISCHARGED.includes(a.status)) continue;
    return `request #${b.n} went from ${b.status} to ${a.status}, which no write of this engine does`;
  }
  const last = before.dispatches.length ? before.dispatches[before.dispatches.length - 1].n : (before.refusedEarlier || 0);
  const added = after.dispatches.find((a) => a.n <= last && !before.dispatches.some((b) => b.n === a.n));
  if (added) return `request #${added.n} is not one the earlier copy has, and not after its last (#${last})`;
  if ((after.refusedEarlier || 0) !== (before.refusedEarlier || 0) + folded) {
    return `the count of refused requests went from ${before.refusedEarlier || 0} to ${after.refusedEarlier || 0}, where ${folded} were folded`;
  }
  return null;
}

// A binding (entry-state.js, compactValue) is the one later copy that lists fewer requests: it replaces a list every
// request of which was answered, and keeps the number of the last. Nothing comes after a binding but itself.
function bindingProblem(before, after) {
  if (after.answeredEarlier === undefined) return 'the earlier copy is a binding and the later one lists requests again';
  if (before.answeredEarlier !== undefined) return before.answeredEarlier === after.answeredEarlier ? null : `the binding's last request went from #${before.answeredEarlier} to #${after.answeredEarlier}`;
  if (before.phase !== 'published' && before.phase !== 'publish-dispatched') return `a ${before.phase} copy has no publish a binding could follow`;
  const live = before.dispatches.filter((d) => d.status !== 'answered');
  if (live.length) return `request(s) ${live.map((d) => `#${d.n} (${d.status})`).join(', ')} may still arrive, and the binding drops them`;
  const last = before.dispatches.length ? before.dispatches[before.dispatches.length - 1].n : (before.refusedEarlier || 0);
  if (last !== after.answeredEarlier) return `the binding's last request is #${after.answeredEarlier}, where the earlier copy's is #${last}`;
  return null;
}

/**
 * Why a journal may not drop the stored entry `{ s, v }` at `scope`, or null. Only an entry this engine understands,
 * settled, whose every request the server answered carries nothing a later reader needs: an outstanding, row-bounded or
 * attested request may still arrive (a teardown asks for it before it deletes the row), and an entry of an operation,
 * kind, phase or schema this engine does not know may say anything.
 */
function dropProblem(scope, entry, register) {
  const c = classifyEntry(scope, entry.s, entry.v, register);
  if (c.state === 'unknown') return `it is not one this engine understands (${c.reason})`;
  if (c.state !== 'settled') return `it is ${c.state === 'open' ? 'open' : 'owed'} (${c.reason})`;
  const live = entry.v.dispatches.filter((d) => d.status !== 'answered');
  if (live.length) return `request(s) ${live.map((d) => `#${d.n} (${d.status})`).join(', ')} may still arrive, and only this entry says so`;
  return null;
}

/**
 * The CLI keeps a copy of each entry in its workspace and writes the record FIRST, the workspace after. When the two
 * disagree after a crash, which one is believed (never a guess — a case that ordering cannot explain is held):
 *   either side not understood       -> hold (a phase, schema, kind or member this engine does not know is never "finished")
 *   record only                      -> the record (the crash fell between the two writes)
 *   workspace only                   -> hold: the record lost an entry it was written first (a row deleted, a foreign writer)
 *   the record is a later copy       -> the record (historyProblem: the same intent and every request the workspace
 *                                       recorded, each unchanged or discharged, the phase not back)
 *   anything else                    -> hold: two histories, which only another writer explains
 * The value believed is then settled against the environment as usual (create-one reads before it acts on `sending`
 * or `publish-dispatched`).
 */
function reconcileEntry(local, remote, register) {
  if (!local && !remote) return { verdict: 'absent' };
  const problem = (local && createOneProblem(local, register)) || (remote && createOneProblem(remote, register));
  if (problem) return { verdict: 'hold', reason: `an entry this engine does not understand (${problem})`, local, remote };
  if (!local) return { verdict: 'record', value: remote };
  if (!remote) return { verdict: 'hold', reason: 'the workspace has an entry the run record does not', local, remote };
  const differs = historyProblem(local, remote);
  if (differs) return { verdict: 'hold', reason: `the workspace is ahead of the run record or holds another history, which only another writer explains (${differs})`, local, remote };
  return { verdict: 'record', value: remote };
}

module.exports = { historyProblem, dropProblem, reconcileEntry };
