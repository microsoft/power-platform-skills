'use strict';
// Whose a role is that a build finds under a persona's name. A persona's role is known by its name in its business unit, and building it replaces its whole set of rights, so a role that another app's build made would lose what
// that app's people need (seen live). Asked only where it decides something: a build that would take rights out of such a role (role-takeover.js), and a persona that names a unit where the role is a copy (grant-admission.js).
//
// A build that finished with a persona's role gave it the app, unless the persona opts out, and put it into the app's solution, unless it is of a business unit below the root one. So, in this environment and not in the workspace,
// which a maker can lose:
//   GET appmodules?$select=appmoduleid,uniquename,name&$filter=appmoduleroles_association/any(x:x/roleid eq <role>)          -> the apps that use it
//   GET solutioncomponents?$select=objectid,_solutionid_value&$filter=componenttype eq 20 and objectid eq <role>             -> the solutions it is in (20 is a role: contract/solution-component-types.js)
//   GET solutions?$select=solutionid,uniquename,friendlyname&$filter=solutionid eq <id> or ...
// This app uses it: it is this app's, and nothing more is read. Else it is when it is in this app's solution and no other app uses it, since two apps can share one solution.
const { query, rowsOf, PERSONA_ROW } = require('./grant-standing.js');
const { classifyPersonaRow } = require('../features/security/role-privileges.js');
const { appUniqueName } = require('../contract/app-unique-name.js');
const { odataGuid } = require('../contract/odata-guid.js');

const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const lower = (v) => String(v).trim().toLowerCase();
// The platform's own, where everything unmanaged is beside the solutions somebody made.
const PLATFORM_SOLUTIONS = new Set(['active', 'default', 'basic']);
const named = (shown, unique) => (shown && lower(shown) !== lower(unique) ? `'${shown}' (${unique})` : `'${unique}'`);

/**
 * @param {(path: string) => Promise<{ status: number, data: any }>} read a GET of a Web API path
 * @returns {Promise<{ ours: boolean|null, apps: string[], solutions: string[] }>} `ours` null where it could not be read; the apps by their names, and the solutions that are not this app's, ready to be printed
 */
async function roleOwner(read, roleId, spec) {
  const rows = async (path) => { try { return rowsOf(await read(path)); } catch { return null; } };
  const apps = await rows(`appmodules${query([['$select', 'appmoduleid,uniquename,name'], ['$filter', `appmoduleroles_association/any(x:x/roleid eq ${odataGuid(roleId)})`]])}`);
  const appNames = (apps || []).map((app) => `'${app.name || app.uniquename}'`);
  if (apps && apps.some((app) => lower(app.uniquename) === lower(appUniqueName(spec)))) return { ours: true, apps: appNames, solutions: [] };
  const placed = await rows(`solutioncomponents${query([['$select', 'objectid,_solutionid_value'], ['$filter', `componenttype eq 20 and objectid eq ${odataGuid(roleId)}`]])}`);
  const ids = [...new Set((placed || []).map((row) => lower(row._solutionid_value)))];
  const found = !placed || !ids.every((id) => GUID_RE.test(id)) ? null
    : !ids.length ? [] : await rows(`solutions${query([['$select', 'solutionid,uniquename,friendlyname'], ['$filter', ids.map((id) => `solutionid eq ${odataGuid(id)}`).join(' or ')]])}`);
  const own = spec.solution && spec.solution.uniqueName;
  const isOwn = (solution) => Boolean(own) && lower(solution.uniquename) === lower(own);
  const solutions = (found || []).filter((s) => !isOwn(s) && !PLATFORM_SOLUTIONS.has(lower(s.uniquename))).map((s) => named(s.friendlyname, s.uniquename));
  return { ours: apps && found ? !apps.length && found.some(isOwn) : null, apps: appNames, solutions };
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

module.exports = { roleOwner, ownOriginalUnit };