'use strict';
const { readHolders, approvalLine, takenOverLine } = require('../features/security/role-holders.js');
const { query, rowsOf, roleIdOfGrant } = require('./grant-standing.js');
const { odataLit } = require('../contract/odata.js');
const { odataGuid } = require('../contract/odata-guid.js');

const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const lower = (v) => String(v).trim().toLowerCase();

// What an approval of more rights for a role that is there reaches beyond the tables: who holds the role, and whether a persona's role is one a build of this app finished with. Read only for
// a refusal that asks for approval - two counts a role, and for a persona's the solution's id once and one look a role - and it decides nothing: what does not read back is said as that, or not at all.
const ROLE_COMPONENT = 20;
async function withReach(text, asked, spec, facts, read) {
  const solution = spec.solution && spec.solution.uniqueName;
  const rows = async (path) => { try { return rowsOf(await read(path)); } catch { return null; } };
  let solutionId; // asked once; null where it did not read back, and then nothing is said of it; '' where there is no such solution yet, so no role is in it
  const lines = [];
  for (const [roleId, g] of new Map(asked.map((one) => [roleIdOfGrant(one, facts), one]).filter(([id]) => id))) {
    lines.push(approvalLine(g.label, await readHolders(read, roleId)));
    if (g.source !== 'persona' || !solution) continue;
    //   GET solutions?$select=solutionid&$filter=uniquename eq 'ContosoApp'  ->  { "value": [ { "solutionid": "<id>" } ] }
    //   GET solutioncomponents?$select=objectid&$filter=componenttype eq 20 and objectid eq <role id> and _solutionid_value eq <id>  ->  { "value": [] }
    if (solutionId === undefined) {
      const found = await rows(`solutions${query([['$select', 'solutionid'], ['$filter', `uniquename eq '${odataLit(solution)}'`]])}`);
      solutionId = !found ? null : !found.length ? '' : GUID_RE.test(found[0].solutionid) ? lower(found[0].solutionid) : null;
    }
    const holds = solutionId === '' ? [] : solutionId && await rows(`solutioncomponents${query([['$select', 'objectid'], ['$filter', `componenttype eq ${ROLE_COMPONENT} and objectid eq ${odataGuid(roleId)} and _solutionid_value eq ${odataGuid(solutionId)}`]])}`);
    if (holds && !holds.length) lines.push(takenOverLine(g.label, solution, true));
  }
  // Before the last line, which has every key in one place.
  return [...text.slice(0, -1), ...lines, ...text.slice(-1)];
}

module.exports = { withReach };
