'use strict';
// Whose a role is that a build finds under a persona's name. A persona's role is known by its name in its business unit, and building it replaces its whole set of rights, so a role that another app's build made would lose what
// that app's people need (seen live). Asked only where it decides something: a build that would take rights out of such a role (role-takeover.js), and a persona that names a unit where the role is a copy (grant-admission.js).
//
// A build that finished with a persona's role gave it the app, unless the persona opts out, and put it into the app's solution, unless it is of a business unit below the root one. So, in this environment and not in the workspace,
// which a maker can lose:
//   GET appmodules?$select=appmoduleid,uniquename,name&$filter=appmoduleroles_association/any(x:x/roleid eq <role>)          -> the apps that use it
//   GET solutioncomponents?$select=objectid,_solutionid_value&$filter=componenttype eq 20 and objectid eq <role>             -> the solutions it is in (20 is a role: contract/solution-component-types.js)
//   GET solutions?$select=solutionid,uniquename,friendlyname&$filter=solutionid eq <id> or ...
// This app uses it and no other does: it is this app's, and nothing more is read. Where another app uses it too, it is not this app's alone, whatever else says so. Where no app uses it, it is this app's when it is in this app's
// solution. In no solution that somebody made, and held by nobody, it is what a build leaves that stopped right after making it: a role of the root unit is then let through, as it always was. One that a person or a team holds was
// in use, and somebody took it out of its app and its solution. Below the root unit no solution can hold a role, so there that says nothing.
const { query, rowsOf, PERSONA_ROW } = require('./grant-standing.js');
const { classifyPersonaRow } = require('../features/security/role-privileges.js');
const { appUniqueName } = require('../contract/app-unique-name.js');
const { odataGuid } = require('../contract/odata-guid.js');

const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const lower = (v) => String(v).trim().toLowerCase();
// The platform's own, where everything unmanaged is beside the solutions somebody made.
const PLATFORM_SOLUTIONS = new Set(['active', 'default', 'basic']);
const named = (shown, unique) => (shown && lower(shown) !== lower(unique) ? `'${shown}' (${unique})` : `'${unique}'`);

// Whether anybody holds a role, or a copy of it in a business unit below: each copy, and the role itself, names the role it comes from (measured live; asked by its own id, holders of a copy are not in the answer).
//   GET systemusers?$select=systemuserid&$filter=systemuserroles_association/any(r:r/_parentrootroleid_value eq <role>)&$top=1  ->  { "value": [ { "systemuserid": "<id>" } ] }
// null: not read. An account that may not see everybody is answered those it sees, and no sign that there are more.
async function roleHolders(read, roleId) {
  const anyOf = async (set, id, link) => { let rows; try { rows = rowsOf(await read(`${set}${query([['$select', id], ['$filter', `${link}/any(r:r/_parentrootroleid_value eq ${odataGuid(roleId)})`], ['$top', '1']])}`)); } catch { /* not read */ } return rows ? rows.length > 0 : null; };
  return { people: await anyOf('systemusers', 'systemuserid', 'systemuserroles_association'), teams: await anyOf('teams', 'teamid', 'teamroles_association') };
}

/**
 * @param {(path: string) => Promise<{ status: number, data: any }>} read a GET of a Web API path
 * @param {() => Promise<boolean>} [inRoot] whether the role is of the root business unit, asked only where that decides
 * @returns {Promise<{ ours: boolean|null, shared: boolean, unfinished: boolean, apps: string[], solutions: string[], holders?: object }>} `ours` null where it could not be read; `shared` this app uses it, and others do; `unfinished` nobody's yet.
 *   The OTHER apps by their names, and the solutions that are not this app's, ready to be printed; `holders` where they decided it (roleHolders)
 */
async function roleOwner(read, roleId, spec, inRoot = async () => false) {
  const rows = async (path) => { try { return rowsOf(await read(path)); } catch { return null; } };
  const own = spec.solution && spec.solution.uniqueName, appName = lower(appUniqueName(spec));
  const answer = (ours, more = {}) => ({ ours, shared: false, unfinished: false, apps: [], solutions: [], ...more });
  const users = await rows(`appmodules${query([['$select', 'appmoduleid,uniquename,name'], ['$filter', `appmoduleroles_association/any(x:x/roleid eq ${odataGuid(roleId)})`]])}`);
  const isOurs = (app) => lower(app.uniquename) === appName;
  const apps = (users || []).filter((app) => !isOurs(app)).map((app) => `'${app.name || app.uniquename}'`);
  if (users && users.some(isOurs)) return answer(!apps.length, { shared: apps.length > 0, apps });
  const placed = await rows(`solutioncomponents${query([['$select', 'objectid,_solutionid_value'], ['$filter', `componenttype eq 20 and objectid eq ${odataGuid(roleId)}`]])}`);
  const ids = [...new Set((placed || []).map((row) => lower(row._solutionid_value)))];
  const found = !placed || !ids.every((id) => GUID_RE.test(id)) ? null
    : !ids.length ? [] : await rows(`solutions${query([['$select', 'solutionid,uniquename,friendlyname'], ['$filter', ids.map((id) => `solutionid eq ${odataGuid(id)}`).join(' or ')]])}`);
  const isOwn = (solution) => Boolean(own) && lower(solution.uniquename) === lower(own);
  const solutions = (found || []).filter((s) => !isOwn(s) && !PLATFORM_SOLUTIONS.has(lower(s.uniquename))).map((s) => named(s.friendlyname, s.uniquename));
  if (!users || !found) return answer(null, { apps, solutions });
  if (!apps.length && found.some(isOwn)) return answer(true);
  if (!apps.length && !solutions.length && await inRoot()) {
    const holders = await roleHolders(read, roleId);
    if (holders.people === false && holders.teams === false) return answer(true, { unfinished: true, holders });
    return answer(holders.people || holders.teams ? false : null, { holders });
  }
  return answer(false, { apps, solutions });
}

/** The business unit of the role `row` is a copy of, where a build of this app may change that role: one this account's builds made, for this app. Null otherwise, and where it could not be read. */
async function ownOriginalUnit(read, row, caller, spec) {
  const id = lower(row._parentrootroleid_value);
  let answer;
  try { answer = await read(`roles(${odataGuid(id)})${query([['$select', `${PERSONA_ROW},_businessunitid_value`]])}`); } catch { return null; }
  const original = answer && answer.status === 200 ? answer.data : null;
  if (!original || lower(original.roleid) !== id || classifyPersonaRow(original, caller) !== 'owned' || !GUID_RE.test(original._businessunitid_value)) return null;
  return (await roleOwner(read, id, spec)).ours ? lower(original._businessunitid_value) : null;
}

module.exports = { roleOwner, roleHolders, ownOriginalUnit };