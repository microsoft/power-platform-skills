'use strict';
// A table deleted and made again under its name while a build gives access to it is another table: an approval counts only for the one the
// build checked. Every privilege request is worked out on the tables read right before it (grant-boundary.js), but a table can be another
// one a moment later, and a role that already holds what its grants compiled to is not sent anything: privileges several tables share stay
// with a role when one of those tables goes, so such a role looks unchanged and lacks the access to the new table. So when the grants end,
// the ids of their tables are read once more, all in one request, and compared with the ids each role was settled on. A role whose table is
// another one, gone, or not told for sure ends the run as incomplete; the next run checks the new table afresh and asks for the approval it needs.
//
// The last read is not a lock: a table replaced after it is found by the next build.
const { readTableFacts } = require('../grant-tables.js');
const { readTableIds } = require('../privilege-map.js');

const RERUN = 'Run the same command again.';

/**
 * The tables of `ids` (Map<table, the id it was read with>) that are not shown to be the ones they were, each with `why`. One read of all
 * their ids; a table it does not show with its id is asked for by name, and the two answers must agree: a list without the table, or with
 * another id, beside a definition that says otherwise tells nothing. A list that says nothing leaves the answer to the definition alone.
 * @returns {Promise<{ table: string, why: string }[]>}
 */
async function notAsRead({ read, ids }) {
  const listed = await readTableIds(read, [...ids.keys()]);
  const out = [];
  for (const [table, id] of ids) {
    if (listed && listed.get(table) === id) continue;
    let own;
    try { own = await readTableFacts(read, table); } catch { own = { presence: 'unknown' }; }
    const now = { present: own.metadataId, absent: null }[own.presence]; // undefined: not told
    if (now === undefined || (listed && (listed.get(table) || null) !== now)) out.push({ table, why: 'could not be read for sure when its access was checked' });
    else if (now !== id) out.push({ table, why: now ? 'was deleted and made again while this build ran' : 'was deleted while this build ran' });
  }
  return out;
}

/**
 * The calls of one boundary that ended well, each with the ids of the tables it was settled on (`note`), and the one look at those tables
 * when the grants end (`check`), which records as withheld every call on a table that is not the one it was.
 * @param {{ recordWithheld: Function, incomplete: () => boolean }} input `incomplete` says whether a call was already withheld: the run
 *   then ends incomplete whatever these tables are, so they are not read
 */
function tableCheck({ recordWithheld, incomplete }) {
  const settled = [];
  let reader;
  // The app's own table is the platform's and is not deleted; a call that names no other table has nothing to compare.
  const note = ({ call, name, persona, members, read, ids }) => {
    const tables = new Map(members.filter((m) => ids && (!m.injected || m.checked)).map((m) => [m.table, ids.get(m.table)]));
    if (!tables.size) return;
    reader = read;
    settled.push({ call, name, persona, tables, keys: members.map((m) => m.key).filter(Boolean) });
  };
  async function check() {
    if (!settled.length || incomplete()) return;
    // Two calls can have been settled on two tables of one name: the ids of the first are read for all, and any other id is not the one there.
    const first = new Map();
    for (const [table, id] of settled.flatMap((c) => [...c.tables])) if (!first.has(table)) first.set(table, id);
    const changed = new Map((await notAsRead({ read: reader, ids: first })).map(({ table, why }) => [table, why]));
    for (const c of settled) {
      for (const [table, id] of c.tables) {
        const why = changed.get(table) || (id !== first.get(table) ? 'was deleted and made again while this build ran' : undefined);
        if (!why) continue;
        const reason = `the table '${table}' ${why}`;
        recordWithheld({ call: c.call, name: c.name, persona: c.persona, outcome: { kind: 'unconfirmed' }, reason, keys: c.keys, lines: [`Role '${c.persona || c.name}': its access to '${table}' is not confirmed: ${reason}. Changes already sent may remain; the run is incomplete. ${RERUN}`] });
      }
    }
  }
  return { note, check };
}

module.exports = { tableCheck, notAsRead, RERUN };
