'use strict';
// Which tables of an apply that grants are still those of the app's first build, made by an earlier invocation of this workspace: the data
// stage before the full build, or a build that stopped before its roles. A persona's access to such a table needs no approval
// (grant-admission.js). An approval protects data that is already there, so a table counts only when ALL of this holds:
//   - the App Spec declares it without `existing: true`, and the grant is a persona's. A `roleGrants` role is somebody's own, with members
//     of its own, and still needs its key; a persona's role that another account made is refused before this is asked;
//   - this workspace's record names it, for this environment and app, and no build here has given the app's roles their access or finished
//     (scripts/host/first-build-tables.js, which answers nothing for a record it cannot trust);
//   - the table that is there now has the recorded id: one deleted and made again is another table;
//   - it holds no rows but what the build's own sample rows can account for: no more of them than the spec declares, each created by this
//     account. A table made yesterday can have been filled since, by people, or by an import or a flow that runs as the maker, and that is the
//     case an approval is for;
//   - this account can see every row, without which "no other row" says nothing: its Read privilege on the table is at Global depth and
//     has no record filter.
// The last two are the only requests this makes, and only for a grant that would otherwise be asked about: one for the account's
// privileges and one a table. Whatever does not answer plainly leaves the grant to be asked for. The write boundary treats such a grant as an
// approved one: same table by id, same privileges, same reach, all read again right before the write.
const { declaredGrants } = require('../features/security/grant-approval.js');
const { grantStanding, query } = require('./grant-standing.js');
const { bareGuid } = require('../features/security/role-privileges.js');
const { sampleRecordsFor } = require('../contract/app-spec.js');
const { appUniqueName } = require('../contract/app-unique-name.js');
const { listIsWhole } = require('./privilege-map.js');

const lower = (v) => String(v).trim().toLowerCase();
const NO_ID = '00000000-0000-0000-0000-000000000000';
// The most rows Dataverse answers in one page, so the most that can be shown to be all of them here.
const PAGE = 5000;

/**
 * The tables, by logical name with their id, on which this apply's persona grants need no key for the reason above.
 * @param {object} spec
 * @param {object} facts readGrantFacts' answer
 * @param {{ read: Function, approved?: Set<string>, firstBuild?: () => Map<string, { id: string, rows: string }> | null }} ports `firstBuild` answers the workspace's record
 * @returns {Promise<Map<string, string>>}
 */
async function firstBuildTables(spec, facts, { read, approved = new Set(), firstBuild }) {
  const none = new Map();
  if (typeof firstBuild !== 'function' || !facts.caller) return none;
  const own = new Map((spec.entities || []).filter((e) => e && typeof e.schemaName === 'string' && e.existing !== true).map((e) => [lower(e.schemaName), e]));
  const grants = declaredGrants(spec);
  const present = (table) => (facts.tables.get(table) || {}).presence === 'present';
  const open = grants.filter((g) => g.source === 'persona' && own.has(g.table) && present(g.table) && !approved.has(g.key));
  if (!open.length) return none;
  const { held } = grantStanding(spec, facts, grants);
  const recorded = firstBuild();
  const tables = !recorded ? [] : [...new Set(open.filter((g) => !held.has(g.key)).map((g) => g.table))].filter((t) => recorded.has(t) && recorded.get(t).id === facts.tables.get(t).metadataId);
  if (!tables.length) return none;
  try {
    const reads = new Map(tables.map((t) => [t, facts.tables.get(t).privileges.find((p) => p.privilegeType === 'Read')]));
    if ([...reads.values()].some((p) => !p)) return none;
    // GET systemusers(<id>)/Microsoft.Dynamics.CRM.RetrieveUserSetOfPrivilegesByNames(PrivilegeNames=@names)?@names=["prvReadcontoso_Project"]
    //   -> { "RolePrivileges": [ { "Depth": "Global", "PrivilegeId": "<guid>", "BusinessUnitId": "<guid>", "RecordFilterId": "<empty guid>", ... } ] }
    // What the account holds through its roles and its teams' roles, one entry for each that gives the privilege.
    // https://learn.microsoft.com/power-apps/developer/data-platform/webapi/reference/retrieveusersetofprivilegesbynames
    const names = encodeURIComponent(JSON.stringify([...reads.values()].map((p) => p.name)));
    const account = await read(`systemusers(${facts.caller})/Microsoft.Dynamics.CRM.RetrieveUserSetOfPrivilegesByNames(PrivilegeNames=@names)?@names=${names}`);
    const rows = account && account.status === 200 && account.data && Array.isArray(account.data.RolePrivileges) ? account.data.RolePrivileges : [];
    const seesAll = new Set(rows.filter((r) => r && r.Depth === 'Global' && [undefined, null, NO_ID].includes(r.RecordFilterId)).map((r) => bareGuid(String(r.PrivilegeId))));
    const out = new Map();
    for (const table of tables) {
      if (!seesAll.has(lower(reads.get(table).privilegeId))) continue;
      const samples = sampleRecordsFor(spec, own.get(table)).length;
      if (samples >= PAGE) continue;
      // One more than the spec's sample rows is asked for, so an answer that stays within them is the whole table:
      //   GET contoso_projects?$select=contoso_projectid,_createdby_value&$top=4   ->   { "value": [ { "contoso_projectid": "<guid>", "_createdby_value": "<guid>" }, ... ] }
      const answer = await read(`${recorded.get(table).rows}${query([['$select', `${table}id,_createdby_value`], ['$top', String(samples + 1)]])}`);
      const held = answer && answer.status === 200 && answer.data && Array.isArray(answer.data.value) && listIsWhole(answer.data, 'value', answer.data.value.length) ? answer.data.value : null;
      if (held && held.length <= samples && held.every((r) => r && bareGuid(r._createdby_value) === facts.caller)) out.set(table, recorded.get(table).id);
    }
    return out;
  } catch {
    return none;
  }
}

/**
 * A reader of the workspace's record of this app's first build (Map table -> { id, rows }, or null), for grant admission and the live plan.
 * @returns {(() => Map<string, { id: string, rows: string }> | null) | undefined}
 */
function firstBuildRecord(ports, { spec, environment, workspaceDir }) {
  if (!ports.firstBuildTables || !environment || !workspaceDir) return undefined;
  return () => {
    const record = ports.firstBuildTables.open({ workspaceDir, environment, solution: spec.solution && spec.solution.uniqueName, app: appUniqueName(spec) });
    return record ? record.read() : null;
  };
}

module.exports = { firstBuildTables, firstBuildRecord };
