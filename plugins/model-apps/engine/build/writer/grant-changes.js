'use strict';
// What the write boundary (./grant-boundary.js) says of a role that was there before the run, when it changes the role's rights: who gets more, and what is taken out. Words alone: it
// answers nothing the boundary decides by, and a read of its own that fails is said as that. The result has the same (`of`), by the role's id:
//   { heldBy: { people: 3, teams: 1 }, rightsAdded: ['read on contoso_task (organization)'], rightsRemoved: ['prvDeletecontoso_Task'] }
const { privilegesBeyond, SERVICE_ROLE_PRIVILEGES, NEW_ROLE_PRIVILEGES } = require('../../features/security/role-privileges.js');
const { odataGuid } = require('../../contract/odata-guid.js');
const { query, readRolePrivileges } = require('../grant-standing.js');
const { lower, compileOne } = require('./grant-requests.js');
const { lazyFunctions } = require('../../support/lazy-functions.js');
const { readHolders, givenLine, takenLine } = lazyFunctions(() => require('../../features/security/role-holders.js')); // loaded for a role that changes

// What replacing a role's privileges with `exp.vector` takes out of it, for what is said after it: `{ names, unnamed }`. Not what its flows give, nor what the service keeps there or takes out
// itself after the role's create (role-privileges.js). A name that neither a table read for this call nor an earlier read has is asked for, all in one read; one asked for in vain is not
// asked for again (`missed`). Of those that stay without a name, as many as the service keeps in every role may be just those, so only what is beyond that number is said to be gone.
const NAMES_TO_A_READ = 50;
async function rightsTaken(held, exp, { ofFlows, missed, kept, known }, read) {
  const gone = [...held].filter(([id, depth]) => !ofFlows.has(id) && kept.get(id) !== true && (!exp.vector.has(id) || privilegesBeyond(new Map([[id, depth]]), exp.vector).size)).map(([id]) => id);
  const names = new Map([...known, ...exp.names]);
  const unnamed = gone.filter((id) => !names.has(id) && !missed.has(id));
  if (unnamed.length) {
    const answer = await read(`privileges${query([['$select', 'privilegeid,name'], ['$filter', unnamed.slice(0, NAMES_TO_A_READ).map((id) => `privilegeid eq ${odataGuid(id)}`).join(' or ')]])}`);
    for (const row of (answer && answer.status === 200 && answer.data && Array.isArray(answer.data.value) ? answer.data.value : [])) if (row && typeof row.name === 'string') { names.set(lower(row.privilegeid), row.name); known.set(lower(row.privilegeid), row.name); } // the next role of the build asks for none of these
  }
  const said = gone.filter((id) => names.has(id)).map((id) => [id, names.get(id)]).filter(([, name]) => !SERVICE_ROLE_PRIVILEGES.includes(name) && !NEW_ROLE_PRIVILEGES.includes(name));
  return { names: said.map(([id, name]) => (exp.vector.has(id) ? `${name} (${held.get(id)}, now ${exp.vector.get(id)})` : name)), unnamed: Math.max(0, gone.filter((id) => !names.has(id)).length - SERVICE_ROLE_PRIVILEGES.length) };
}

function createRoleChanges({ warn, serviceKept }) {
  const changes = new Map();
  const changeOf = (roleId) => { if (!changes.has(roleId)) changes.set(roleId, {}); return changes.get(roleId); };
  const names = new Map(); // privilege id -> name, of every read of this build that answered one

  /** Right before a request that gives the role `beyond`, more than it held. `held`: null when that could not be read. */
  async function adding(roleId, label, exp, held, beyond, read) {
    const given = held ? (exp.words || []).filter(([id]) => beyond.has(id)).map(([, text]) => text) : null;
    const change = changeOf(roleId);
    change.heldBy = change.heldBy || await readHolders(read, roleId);
    change.rightsAdded = given ? [...new Set([...(change.rightsAdded || []), ...given])] : change.rightsAdded || null;
    const line = givenLine(label, given, change.heldBy);
    if (line) warn(line);
  }

  return {
    names, adding,
    of: (roleId) => changes.get(lower(roleId)),
    /** `words`: what each access of the members is, by its privilege, `[id, 'read on contoso_task (organization)']`; `names`: the names of their tables' privileges. */
    wordsOf: (members, facts) => ({
      words: members.flatMap((m) => m.accesses.flatMap(([access, scope]) => [...compileOne(m.table, [[access, scope]], facts.get(m.table).privileges).keys()].map((id) => [id, m.table === 'appmodule' ? 'opening the app' : `${access} on ${m.table} (${scope})`]))),
      names: new Map([...facts.values()].flatMap((f) => (f.privileges || []).map((p) => [lower(p.privilegeId), p.name]))),
    }),
    /** Right before a replacement of the role's rights with `exp.vector`. Answers what `replaced` says once it was made. */
    async replacing(roleId, label, exp, { ofFlows, missed }, read) {
      const held = exp.live || await readRolePrivileges(read, roleId);
      const beyond = privilegesBeyond(exp.vector, held);
      if (beyond.size) await adding(roleId, label, exp, held, beyond, read);
      return held && { roleId, label, ...await rightsTaken(held, exp, { ofFlows, missed, kept: serviceKept, known: names }, read) };
    },
    replaced(taken) {
      if (!taken || !(taken.names.length || taken.unnamed)) return;
      changeOf(taken.roleId).rightsRemoved = taken.names;
      warn(takenLine(taken.label, taken.names, taken.unnamed));
    },
  };
}

module.exports = { createRoleChanges };
