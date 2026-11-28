'use strict';
// The table an entry is said to be on is checked against the table that OWNS its target, before anything is written:
// a plan's `request.table` is a label, and a scope taken from a wrong label would let two runs change one table. The
// owner comes from the environment — a table's entity set, a form's, view's or chart's table column — or from the
// create earlier in the same plan that makes the target. Neither changes while the run lives (a set name and a
// component's table are fixed when it is created), so a read before the scopes are taken is enough.

const { CODES, runError } = require('./run-plan.js');
const { kindOf } = require('./request-kinds.js');

// Components addressed by id whose row names their table, and the column that does; those with a draft layer are
// read there (an unpublished form is still a form of its table).
// https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/reference/retrieveunpublished
const OWNED = { systemforms: 'objecttypecode', savedqueries: 'returnedtypecode', savedqueryvisualizations: 'primaryentitytypecode' };
const DRAFTED = new Set(['systemforms', 'savedqueries']);

const lc = (s) => String(s).toLowerCase();
// `/systemforms(<guid>)`, `/EntityDefinitions(<guid>)`, `/cr0f_items(<guid>)/cr0f_links/$ref`: the set and the key.
const targetOf = (path) => {
  const m = /^\/([A-Za-z0-9_]+)\(([^)]+)\)/.exec(String(path));
  return m ? { coll: lc(m[1]), id: lc(m[2].replace(/[{}']/g, '')) } : null;
};
// The related row of an association: its `@odata.id` (a create) or the `$id` of its path (a removal), e.g.
// `https://contoso.crm.dynamics.com/api/data/v9.2/cr0f_others(<guid>)`.
const relatedSetOf = (path, body) => {
  const ref = (body && body['@odata.id']) || (/[?&]\$id=([^&]+)/.exec(String(path)) || [])[1];
  const m = ref ? /\/([A-Za-z0-9_]+)\([^)]+\)\s*$/.exec(decodeURIComponent(String(ref))) : null;
  return m ? lc(m[1]) : null;
};

/**
 * Refuse, before anything is written, an entry whose owning table is not the one its scopes name. `get(path)` reads
 * the environment (`{ status, body }`); `bodyOf(key)` is the content the entry was admitted with.
 */
async function verifyOwners(intents, get, bodyOf) {
  const memo = new Map();
  const read = (path) => { if (!memo.has(path)) memo.set(path, Promise.resolve(get(path))); return memo.get(path); };
  const refuse = (x, why) => runError(CODES.RUN_ENTRY_OWNER, `entry ${x.key}: ${why}; the table it is said to be on is not shown to own its target, so the plan is not admitted`, { entryKey: x.key });
  const one = (res) => (res && res.status === 200 && res.body && Array.isArray(res.body.value) && !res.body['@odata.nextLink'] ? res.body.value : null);
  const madeBefore = (x, test) => intents.find((c) => c.at < x.at && c.op === 'create' && test(c));

  async function setIsTable(x, set, table) {
    if (!set || !table) throw refuse(x, 'it names no set and table to check');
    if (madeBefore(x, (c) => c.kind === 'table.create' && lc(c.request.name) === table)) return;
    const rowsFound = one(await read(`/EntityDefinitions?$select=LogicalName,EntitySetName&$filter=EntitySetName eq '${set}'`));
    if (!rowsFound || rowsFound.length !== 1 || lc(rowsFound[0].LogicalName) !== table) throw refuse(x, `its set ${set} is not the set of table ${table}`);
  }
  for (const x of intents) {
    const k = kindOf(x.kind);
    if (!k || k.subject !== 'table') continue;
    const tables = x.scopes.filter((s) => s.startsWith('table:')).map((s) => s.slice('table:'.length));
    if (k.rowSet) {
      await setIsTable(x, lc(x.request.set), lc(x.request.table));
      if (k.ends) await setIsTable(x, relatedSetOf(x.request.path, bodyOf(x.key)), lc(x.request.relatedTable));
      continue;
    }
    if (x.op !== 'update' && x.op !== 'delete') continue;
    const target = targetOf(x.request.path);
    if (!target || tables.length !== 1) throw refuse(x, 'its target is not one component of one table');
    const made = madeBefore(x, (c) => lc(c.request.path) === `/${target.coll}` && lc(c.request.id) === target.id);
    let owner;
    if (made) owner = made.scopes.filter((s) => s.startsWith('table:')).map((s) => s.slice('table:'.length));
    else if (target.coll === 'entitydefinitions') {
      const res = await read(`/EntityDefinitions(${target.id})?$select=LogicalName`);
      owner = res && res.status === 200 && res.body ? [lc(res.body.LogicalName)] : [];
    } else if (OWNED[target.coll]) {
      const res = await read(`/${target.coll}(${target.id})${DRAFTED.has(target.coll) ? '/Microsoft.Dynamics.CRM.RetrieveUnpublished()' : `?$select=${OWNED[target.coll]}`}`);
      owner = res && res.status === 200 && res.body && res.body[OWNED[target.coll]] ? [lc(res.body[OWNED[target.coll]])] : [];
    } else throw refuse(x, `this engine cannot read the table of a ${target.coll} target`);
    if (owner.length !== 1 || owner[0] !== tables[0]) throw refuse(x, `its target is on ${owner.join(', ') || 'no table this engine could read'}, not ${tables[0]}`);
  }
}

module.exports = { verifyOwners };
