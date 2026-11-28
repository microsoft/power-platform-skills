'use strict';

// The row proof of one build lease: what the edit writer (engine/gates/edit-writer.js) asks before it pushes an existing row —
// `rowSeen(kind, id)`, whether this lease already proved the row exists, and `readRow(kind, id)`, its ONE fallback exact read when
// it did not. An edit push of a row the server lacks creates it, so an edit is sent only over a proof of THIS row, made by THIS
// lease, still standing.
//
// A proof is a record keyed by (lineage, kind, normalized id), made by one recorder per lease (so a root's other leases, and the
// next attempt's, start with none). It carries no row body: only that the lease's trusted exact read answered `present`.
//   - Fed only by an exact read the trusted decoder accepted: `readRow`'s own read (the lease's `read`, which decodes one exact-id
//     GET), or a protected operation's exact reads through the sink it is handed (the protected operation seam's `update`,
//     which calls it once after each exact read with the decoded state). A list, a filter, a later page, a reply that does not
//     decode, another row's id or a bare 2xx never reaches the recorder, so none of them counts.
//   - Lineages: the lease's own (its fallback reads, kept while the lease is ready, so sequential edits of one row make one read),
//     and one per protected operation (its sink's reads, dropped when that operation ends). Each lineage's proof serves that
//     lineage alone: `rowSeen` — what every edit through the lease's terminal asks — consults only the lease's own reads, and an
//     operation's reads answer only through the handle that operation was given (`seen`). No lookup goes through "the operation
//     running now": a plain edit made while a protected operation holds a proof of the same row is another lineage, so it makes
//     its own one exact read; a sibling operation's reads prove nothing to this one.
//   - Ordered by issue, not by arrival: each read takes a number when it is issued (a sink's report when it is made). A negative
//     exact read (`absent`) removes every lineage's proof of that row issued before it, and a present answer whose read was
//     issued before a known `absent` records nothing (that read still answers 200 to its own caller). So an older read that
//     answers late cannot re-prove a row a newer read found gone; it is proved again, and refused `target-absent` when that read
//     finds it gone.
//   - All of it ends with the lease: once the lease is not ready every record is dropped and nothing is recorded again.

const { normalizeGuid } = require('../../engine/contract/reconcile-common.js');

const ROW_PROOF_CODES = Object.freeze({ ABSENT: 'target-absent' });
const STATES = Object.freeze(['present', 'absent', 'unknown']);

const keyOf = (kind, id) => {
  const row = typeof id === 'string' ? normalizeGuid(id) : null;
  return typeof kind === 'string' && kind && row ? `${kind}|${row}` : null;
};

/**
 * @param {object} parts
 * @param {() => boolean} parts.ready - the lease is ready
 * @param {(kind: string, id: string) => Promise<string>} parts.read - the lease's one trusted exact read, answering the decoded
 *   state ('present' | 'absent' | 'unknown'); it throws for a target that is not a configuration row
 * @returns {Readonly<{rowSeen: Function, readRow: Function, operation: () => Readonly<{sink: Function, seen: Function, end: Function}>}>}
 */
function createRowProof({ ready, read } = {}) {
  if (typeof ready !== 'function' || typeof read !== 'function') throw new TypeError('createRowProof: the lease\'s readiness and its exact read are required');
  // Each lineage maps a row's key to the issue number of the read that proved it; `gone` maps a key to the newest issue number
  // of a read that found it absent.
  const own = new Map();
  const operations = new Set();
  const gone = new Map();
  let issued = 0;
  let ended = false;
  const live = () => {
    if (ended) return false;
    let ok = false;
    try { ok = ready() === true; } catch { ok = false; }
    if (!ok) {
      ended = true;
      own.clear();
      for (const lineage of operations) lineage.clear();
      operations.clear();
      gone.clear();
    }
    return ok;
  };
  const invalidate = (key, at) => {
    if (!(gone.get(key) >= at)) gone.set(key, at);
    for (const lineage of [own, ...operations]) if (lineage.get(key) < at) lineage.delete(key);
  };
  const prove = (lineage, key, at) => {
    if (gone.get(key) > at) return;
    if (!(lineage.get(key) >= at)) lineage.set(key, at);
  };

  function rowSeen(kind, id) {
    const key = keyOf(kind, id);
    return key !== null && live() && own.has(key);
  }

  async function readRow(kind, id) {
    const key = keyOf(kind, id);
    if (key === null || !live()) throw Object.assign(new Error(`${kind} ${id}: the row was not read, so nothing proves it exists`), { code: ROW_PROOF_CODES.ABSENT });
    issued += 1;
    const at = issued;
    const state = await read(kind, id);
    // An answer that outlived the lease proves nothing to a lease that has ended (live() then drops every record).
    if (!live()) throw Object.assign(new Error(`${kind} ${id}: the row was read after its lease ended`), { code: ROW_PROOF_CODES.ABSENT });
    if (state === 'present') { prove(own, key, at); return Object.freeze({ status: 200 }); }
    if (state === 'absent') { invalidate(key, at); return Object.freeze({ status: 404 }); }
    throw Object.assign(new Error(`${kind} ${id}: the read answered nothing that proves the row`), { code: ROW_PROOF_CODES.ABSENT });
  }

  // One protected operation's lineage, handed to that operation alone: its sink records what its own exact reads decoded, and
  // `seen` answers from those records only, until `end`. A sink called after the operation ended, or after the lease ended,
  // records nothing — but a late `absent` still removes the row from every lineage of the lease.
  function operation() {
    const lineage = new Map();
    let open = live();
    if (open) operations.add(lineage);
    const sink = (kind, normalizedId, state) => {
      if (!STATES.includes(state)) throw new TypeError(`the row proof was handed an unknown state '${String(state)}'`);
      const key = keyOf(kind, normalizedId);
      if (key === null || !live()) return;
      issued += 1;
      if (state === 'absent') invalidate(key, issued);
      else if (state === 'present' && open) prove(lineage, key, issued);
    };
    const seen = (kind, id) => {
      const key = keyOf(kind, id);
      return key !== null && open && live() && lineage.has(key);
    };
    const end = () => {
      if (!open) return;
      open = false;
      lineage.clear();
      operations.delete(lineage);
    };
    return Object.freeze({ sink, seen, end });
  }

  return Object.freeze({ rowSeen, readRow, operation });
}

module.exports = { createRowProof, ROW_PROOF_CODES };
