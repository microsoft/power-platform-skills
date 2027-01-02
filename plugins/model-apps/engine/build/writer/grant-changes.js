'use strict';
// What the write boundary (./grant-boundary.js) says of a role that was there before the run, when it changes the role's rights: who gets more, and what is taken out. Words alone: it
// answers nothing the boundary decides by. It runs inside the boundary's guarded call, where anything thrown would withhold the grant, so nothing leaves it (`quietly`): a read of its own that
// fails, whatever it fails with, is said as one that could not be read. The result has the same (`of`), by the role's id:
//   { heldBy: { people: 3, teams: 1 }, rightsAdded: ['read on contoso_task (organization)'], rightsRemoved: ['prvDeletecontoso_Task'] }
const { privilegesBeyond, SERVICE_ROLE_PRIVILEGES, NEW_ROLE_PRIVILEGES } = require('../../features/security/role-privileges.js');
const { odataGuid } = require('../../contract/odata-guid.js');
const { buPhrase, query, readRolePrivileges } = require('../grant-standing.js');
const { lower, compileOne } = require('./grant-requests.js');
const { lazyFunctions } = require('../../support/lazy-functions.js');
const { readHolders, givenLine, takenLine } = lazyFunctions(() => require('../../features/security/role-holders.js')); // loaded for a role that changes

const quietly = async (what, otherwise) => { try { return await what(); } catch { return otherwise; } };

// What replacing a role's privileges with `exp.vector` takes out of it, for what is said after it: `{ names, unnamed, unclear }`. Not what its flows give, nor what the service keeps there or takes out
// itself after the role's create (role-privileges.js). A name that neither a table read for this call nor an earlier read has is asked for, all in one read; one asked for in vain is not
// asked for again (`missed`). Of those that stay without a name, as many as the service keeps in every role may be just those, so only what is beyond that number is said to be gone, and of fewer that it is unclear.
const NAMES_TO_A_READ = 50;
async function rightsTaken(held, exp, { ofFlows, missed, kept, known }, read) {
  const gone = [...held].filter(([id, depth]) => !ofFlows.has(id) && kept.get(id) !== true && (!exp.vector.has(id) || privilegesBeyond(new Map([[id, depth]]), exp.vector).size)).map(([id]) => id);
  const names = new Map([...known, ...exp.names]);
  const unnamed = gone.filter((id) => !names.has(id) && !missed.has(id));
  if (unnamed.length) {
    const answer = await quietly(() => read(`privileges${query([['$select', 'privilegeid,name'], ['$filter', unnamed.slice(0, NAMES_TO_A_READ).map((id) => `privilegeid eq ${odataGuid(id)}`).join(' or ')]])}`), null);
    for (const row of (answer && answer.status === 200 && answer.data && Array.isArray(answer.data.value) ? answer.data.value : [])) if (row && typeof row.name === 'string') { names.set(lower(row.privilegeid), row.name); known.set(lower(row.privilegeid), row.name); } // the next role of the build asks for none of these
  }
  const said = gone.filter((id) => names.has(id)).map((id) => [id, names.get(id)]).filter(([, name]) => !SERVICE_ROLE_PRIVILEGES.includes(name) && !NEW_ROLE_PRIVILEGES.includes(name));
  const without = gone.filter((id) => !names.has(id)).length;
  return { names: said.map(([id, name]) => (exp.vector.has(id) ? `${name} (${held.get(id)}, now ${exp.vector.get(id)})` : name)), unnamed: Math.max(0, without - SERVICE_ROLE_PRIVILEGES.length), unclear: without > 0 };
}

/** `role` below: `{ id, label, unit }`, `label` as "persona role 'Agent'" and `unit` its business unit's id. `rootUnit`: the root one's, where admission read it. */
function createRoleChanges({ warn, serviceKept, rootUnit }) {
  const labelOf = ({ label, unit }) => (unit ? `${label} ${buPhrase(unit, rootUnit)}` : label);
  const changes = new Map();
  const changeOf = (roleId) => { if (!changes.has(roleId)) changes.set(roleId, {}); return changes.get(roleId); };
  const names = new Map(); // privilege id -> name, of every read of this build that answered one

  /** Right before a request that gives the role `beyond`, more than it held. `held`: null when that could not be read. */
  const adding = (...args) => quietly(() => sayAdding(...args));
  async function sayAdding(role, exp, held, beyond, read) {
    const given = held ? (exp.words || []).filter(([id]) => beyond.has(id)).map(([, text]) => text) : null;
    const change = changeOf(role.id);
    change.heldBy = change.heldBy || await readHolders(read, role.id, !!role.unit && role.unit === rootUnit);
    change.rightsAdded = given ? [...new Set([...(change.rightsAdded || []), ...given])] : change.rightsAdded || null;
    const line = givenLine(labelOf(role), given, change.heldBy);
    if (line) warn(line);
  }

  return {
    names, adding,
    of: (roleId) => changes.get(lower(roleId)),
    /** `words`: what each access of the members is, by its privilege, `[id, 'read on contoso_task (organization)']`, and the app read the build adds itself "opening the app"; `names`: the names of their tables' privileges. */
    wordsOf: (members, facts) => { try { return {
      words: members.flatMap((m) => m.accesses.flatMap(([access, scope]) => [...compileOne(m.table, [[access, scope]], facts.get(m.table).privileges).keys()].map((id) => [id, m.injected && m.table === 'appmodule' ? 'opening the app' : `${access} on ${m.table} (${scope})`]))),
      names: new Map([...facts.values()].flatMap((f) => (f.privileges || []).map((p) => [lower(p.privilegeId), p.name]))),
    }; } catch { return { words: [], names: new Map() }; } },
    /** Right before a replacement of the role's rights with `exp.vector`. Answers what `replaced` says once it was made. */
    replacing: (role, exp, { ofFlows, missed }, read) => quietly(async () => {
      const held = exp.live || await quietly(() => readRolePrivileges(read, role.id), null);
      const beyond = privilegesBeyond(exp.vector, held);
      if (beyond.size) await adding(role, exp, held, beyond, read);
      const unclear = { role, names: [], unnamed: 0, unclear: true };
      return !held ? unclear : await quietly(async () => ({ role, ...await rightsTaken(held, exp, { ofFlows, missed, kept: serviceKept, known: names }, read) }), unclear);
    }, null),
    replaced(taken) {
      if (!taken || !(taken.names.length || taken.unnamed || taken.unclear)) return;
      try {
        changeOf(taken.role.id).rightsRemoved = taken.unclear && !taken.names.length ? null : taken.names;
        warn(takenLine(labelOf(taken.role), taken));
      } catch { /* said or not, the rights are written */ }
    },
  };
}

module.exports = { createRoleChanges };
