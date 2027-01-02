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
const quietlyNow = (what) => { try { what(); } catch { /* said or not, the build goes on */ } };

// What replacing a role's privileges with `exp.vector` takes out of it: the ids. Not what its flows give, nor what the service keeps in every role.
const goneOf = (held, exp, ofFlows, kept) => [...held].filter(([id, depth]) => !ofFlows.has(id) && kept.get(id) !== true && (!exp.vector.has(id) || privilegesBeyond(new Map([[id, depth]]), exp.vector).size)).map(([id]) => id);
// The same in words, for what is said after it: `{ names, unnamed, unclear }`, without what the service takes out itself after the role's create (role-privileges.js). Of those that have no name, as
// many as the service keeps in every role may be just those, so only what is beyond that number is said to be gone, and of fewer that it is unclear.
function rightsTaken(held, exp, { ofFlows, kept, names }) {
  const gone = goneOf(held, exp, ofFlows, kept);
  const nameOf = (id) => exp.names.get(id) || names.get(id);
  const said = gone.filter(nameOf).filter((id) => !SERVICE_ROLE_PRIVILEGES.includes(nameOf(id)) && !NEW_ROLE_PRIVILEGES.includes(nameOf(id)));
  const without = gone.filter((id) => !nameOf(id)).length;
  return { names: said.map((id) => (exp.vector.has(id) ? `${nameOf(id)} (${held.get(id)}, now ${exp.vector.get(id)})` : nameOf(id))), unnamed: Math.max(0, without - SERVICE_ROLE_PRIVILEGES.length), unclear: without > 0 };
}
const NAMES_TO_A_READ = 50;

/** `role` below: `{ id, label, unit }`, `label` as "persona role 'Agent'" and `unit` its business unit's id. `rootUnit`: the root one's, where admission read it. */
function createRoleChanges({ warn, serviceKept, rootUnit }) {
  const labelOf = ({ label, unit }) => (unit ? `${label} ${buPhrase(unit, rootUnit)}` : label);
  const changes = new Map();
  const changeOf = (roleId) => { if (!changes.has(roleId)) changes.set(roleId, {}); return changes.get(roleId); };
  const names = new Map(); // privilege id -> name, of every read of this build that answered one

  const heldWhereUnread = new Map(); // role id -> what it held, where only what is said needs it

  // The reads for what is said. Answers whether one was sent.
  async function ask(role, exp, { replaces, ofFlows, missed }, read) {
    let sent = false;
    const asking = (...args) => { sent = true; return read(...args); };
    await quietly(async () => {
      if (replaces && !exp.live) heldWhereUnread.set(role.id, await quietly(() => readRolePrivileges(asking, role.id), null));
      const held = exp.live || heldWhereUnread.get(role.id);
      const change = changeOf(role.id);
      if (privilegesBeyond(exp.vector, held).size) change.heldBy = change.heldBy || await readHolders(asking, role.id, !!role.unit && role.unit === rootUnit);
      // A name that neither a table read for this call nor an earlier read has is asked for, all in one read; one asked for in vain is not asked for again (`missed`).
      const unnamed = replaces && held ? goneOf(held, exp, ofFlows, serviceKept).filter((id) => !exp.names.has(id) && !names.has(id) && !missed.has(id)) : [];
      if (!unnamed.length) return;
      for (const id of unnamed) missed.add(id);
      const answer = await asking(`privileges${query([['$select', 'privilegeid,name'], ['$filter', unnamed.slice(0, NAMES_TO_A_READ).map((id) => `privilegeid eq ${odataGuid(id)}`).join(' or ')]])}`);
      for (const row of (answer && answer.status === 200 && answer.data && Array.isArray(answer.data.value) ? answer.data.value : [])) {
        if (!row || typeof row.name !== 'string') continue;
        names.set(lower(row.privilegeid), row.name); // the next role of the build asks for none of these
        serviceKept.set(lower(row.privilegeid), SERVICE_ROLE_PRIVILEGES.includes(row.name));
      }
    });
    return sent;
  }

  return {
    names,
    of: (roleId) => changes.get(lower(roleId)),
    /** `words`: what each access of the members is, by its privilege, `[id, 'read on contoso_task (organization)']`, and the app read the build adds itself "opening the app"; `names`: the names of their tables' privileges. */
    wordsOf: (members, facts) => { try { return {
      words: members.flatMap((m) => m.accesses.flatMap(([access, scope]) => [...compileOne(m.table, [[access, scope]], facts.get(m.table).privileges).keys()].map((id) => [id, m.injected && m.table === 'appmodule' ? 'opening the app' : `${access} on ${m.table} (${scope})`]))),
      names: new Map([...facts.values()].flatMap((f) => (f.privileges || []).map((p) => [lower(p.privilegeId), p.name]))),
    }; } catch { return { words: [], names: new Map() }; } },
    /**
     * Before a write that changes the role: asks for what is said of it, and then, when something was asked, for what the role holds once more, so that this stays the last read the write is
     * decided by. Somebody may have changed the role meanwhile. Answers `exp` as it is then; the same one where nothing was asked, or where that last read failed: a read made for the messages
     * stops no build, and the role was read a moment before.
     */
    async before(role, exp, options, read) {
      if (!await ask(role, exp, options, read) || !exp.live) return exp;
      const live = await quietly(() => readRolePrivileges(read, role.id), null);
      return live ? { ...exp, live, ...(exp.again ? await exp.again(live) : {}) } : exp;
    },
    /** Right before the write, by what it was decided on: who gets more. Sends nothing. Answers what `replaced` says once a replacement was made. */
    say(role, exp, { replaces = false, ofFlows } = {}) {
      try {
        // A grant on nothing but tables this run made is not compared with the role (grant-boundary.js expectation, no `again`): nothing holds those yet, so all of it is new.
        const held = exp.live || heldWhereUnread.get(role.id) || (!replaces && !exp.again ? new Map() : null);
        const beyond = privilegesBeyond(exp.vector, held);
        const change = changeOf(role.id);
        if (beyond.size) {
          const given = held ? (exp.words || []).filter(([id]) => beyond.has(id)).map(([, text]) => text) : null;
          change.heldBy = change.heldBy || { people: null, teams: null };
          change.rightsAdded = given ? [...new Set([...(change.rightsAdded || []), ...given])] : change.rightsAdded || null;
          const line = givenLine(labelOf(role), given, change.heldBy);
          if (line) quietlyNow(() => warn(line));
        }
        if (!replaces) return null;
        return held ? { role, ...rightsTaken(held, exp, { ofFlows, kept: serviceKept, names }) } : { role, names: [], unnamed: 0, unclear: true };
      } catch { return null; }
    },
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
