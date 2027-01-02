'use strict';
const { readHolders, AS_SEEN, approvalLine, takenOverLine } = require('../features/security/role-holders.js');
const { buPhrase, query, rowsOf, roleIdOfGrant } = require('./grant-standing.js');
const { odataLit } = require('../contract/odata.js');
const { odataGuid } = require('../contract/odata-guid.js');

const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const lower = (v) => String(v).trim().toLowerCase();

// What an approval of more rights for a role that is there reaches beyond the tables: who holds the role, and whether a persona's role is one a build of this app finished with. Read only for
// a refusal that asks for approval - two counts a role, and for a persona's the solution's id once and one look a role - and it decides nothing (20 is a role's component type, contract/solution-component-types.js): what does not read back is said as that, or not at all.
async function withReach(text, asked, spec, facts, read) {
  const solution = spec.solution && spec.solution.uniqueName;
  const rows = async (path) => { try { return rowsOf(await read(path)); } catch { return null; } };
  let solutionId; // asked once; null where it did not read back, and then nothing is said of it; '' where there is no such solution yet, so no role is in it
  const copies = [];
  const lines = [];
  let counted = false;
  for (const [roleId, g] of new Map(asked.map((one) => [roleIdOfGrant(one, facts), one]).filter(([id]) => id))) {
    const { businessUnitId: unit } = g.source === 'persona' ? facts.personas.find((f) => f.roleId === roleId) : facts.roleGrants.find((f) => f.index === g.index);
    const label = g.target.roleId ? g.label : `${g.label} ${buPhrase(unit, facts.rootBu)}`;
    const holders = await readHolders(read, roleId, unit !== undefined && unit === facts.rootBu);
    (holders.copyOf ? copies : lines).push(approvalLine(label, holders));
    if (holders.copyOf) continue;
    counted = counted || holders.people !== null || holders.teams !== null;
    if (g.source !== 'persona' || !solution) continue;
    //   GET solutions?$select=solutionid&$filter=uniquename eq 'ContosoApp'  ->  { "value": [ { "solutionid": "<id>" } ] }
    //   GET solutioncomponents?$select=objectid&$filter=componenttype eq 20 and objectid eq <role id> and _solutionid_value eq <id>  ->  { "value": [] }
    if (solutionId === undefined) {
      const found = await rows(`solutions${query([['$select', 'solutionid'], ['$filter', `uniquename eq '${odataLit(solution)}'`]])}`);
      solutionId = !found ? null : !found.length ? '' : GUID_RE.test(found[0].solutionid) ? lower(found[0].solutionid) : null;
    }
    const holds = solutionId === '' ? [] : solutionId && await rows(`solutioncomponents${query([['$select', 'objectid'], ['$filter', `componenttype eq 20 and objectid eq ${odataGuid(roleId)} and _solutionid_value eq ${odataGuid(solutionId)}`]])}`);
    if (holds && !holds.length) lines.push(takenOverLine(label, solution, true));
  }
  // A grant that no approval helps comes before what is asked. The rest stands before the last line, which has every key in one place.
  return [...copies, ...text.slice(0, -1), ...lines, ...(counted ? [AS_SEEN] : []), ...text.slice(-1)];
}

module.exports = { withReach };
