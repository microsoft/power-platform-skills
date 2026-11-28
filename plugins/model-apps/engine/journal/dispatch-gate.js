'use strict';
// Which sends conflict with what the run record already holds. Asked by the run record's `mayDispatch` before every
// request that changes the environment (engine/ports/journal.js), after the request is recorded as outstanding. Every
// entry of the record is consulted — those this run opened as much as those it inherited, carried or not — because a
// request still in flight does not stop being in flight when the run that sent it is resumed, finishes or passes it on.
//
// A send conflicts when:
//   - any entry of the record is one this engine does not understand (another operation's, an unknown kind, phase or
//     schema): what it may still send is unknown, so it conflicts with everything;
//   - nothing is recorded for the scope: create-one records every request before asking, so an unrecorded send is a bug;
//   - the scope's own entry holds another request that may still arrive, besides the one about to be sent. The one
//     exception is create-one's re-send of a create for a kind whose refusal of a second create under one id is proven
//     (engine/contract/resend-policy.js): whichever arrives second is refused, so at most one row results;
//   - the send is a publish of a table and another entry holds a publish of that table that may still arrive. A publish
//     publishes every draft of its table: the late one would publish this row too, and this one would publish the other
//     row — so the published layer could no longer tell a person attesting the other publish what it did.
// A publish of another table, or a create beside a publish in flight, is not a conflict: a publish changes only the
// published layer of its own table, and a create only its own row.

/**
 * @param {{ journal: Object<string, { s: number, v: any }> }} record
 * @param {string} scope
 * @param {(scope: string, entry: object) => string} classify    'settled' | 'open' | 'unknown'
 * @param {(value: object) => boolean} rowBounds                  whether the entry's kind re-sends a create when absent
 * @returns {string | null} why the send conflicts, or null
 */
function dispatchConflict(record, scope, classify, rowBounds) {
  for (const [s, entry] of Object.entries(record.journal)) {
    if (classify(s, entry) === 'unknown') return `the journal entry ${s} is one this engine does not understand; a request it recorded may still arrive`;
  }
  const own = record.journal[scope];
  if (!own) return 'nothing is recorded for it; a request is asked for only after it is recorded as outstanding';
  const list = own.v.dispatches;
  const last = list[list.length - 1];
  // An entry whose last request is not outstanding is asking for nothing this module can name; the checks above apply.
  if (!last || last.status !== 'outstanding') return null;
  const reSend = last.op === 'create' && rowBounds(own.v);
  const ownOpen = list.filter((d) => d !== last && d.status === 'outstanding' && !(reSend && d.op === 'create'));
  if (ownOpen.length) return `its own request(s) ${ownOpen.map((d) => `#${d.n} (${d.op})`).join(', ')} may still arrive`;
  if (last.op !== 'publish') return null;
  for (const [s, entry] of Object.entries(record.journal)) {
    if (s === scope || entry.v.entity !== own.v.entity) continue;
    const late = entry.v.dispatches.filter((d) => d.op === 'publish' && d.status === 'outstanding');
    if (late.length) return `${s} holds publish ${late.map((d) => `#${d.n}`).join(', ')} of ${own.v.entity}, which may still arrive`;
  }
  return null;
}

module.exports = { dispatchConflict };
