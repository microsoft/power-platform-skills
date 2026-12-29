'use strict';
// Which tables of an apply that grants are still those of the app's first build, made by an earlier invocation of this workspace: the data
// stage before the full build, or a build that stopped before its roles. A persona's access to such a table needs no approval
// (grant-admission.js). An approval protects data that is already there, so a table counts only when ALL of this holds:
//   - the App Spec declares it without `existing: true`, and the grant is a persona's. A `roleGrants` role is somebody's own, with members
//     of its own, and still needs its key; a persona's role that another account made is refused before this is asked;
//   - this workspace's record names it, for this environment and app, this user's own account on this machine says the same, and no build has
//     given the app's roles their access or finished (engine/state/first-build-tables.js, which answers nothing it cannot trust);
//   - the table that is there now has the recorded id: one deleted and made again is another table. Its rows are read where its own definition
//     says they are, and a record that says another place is not of it;
//   - it holds no rows but this account's own: no more of them than the spec's sample rows, each created, last changed and owned by this account (or
//     owned by whom the spec's sample row names) and
//     not changed since its create (rowsOnlyOwn). A table made yesterday can have been filled since, or a sample row turned into a real one, and
//     that is the case an approval is for. Rows the maker's account added by hand, within that number, are the maker's own and count as the
//     samples do: the app's first build is not finished;
//   - this account can see every row, without which "no other row" says nothing: its Read privilege on the table is at Global depth and
//     has no record filter.
// The last two are the only requests this makes, and only for a grant that would otherwise be asked about: one for the account's
// privileges and one a table. Whatever does not answer plainly leaves the grant to be asked for. The write boundary treats such a grant as an
// approved one - same table by id, same privileges, same reach, all read again right before the write - and reads the table's rows again
// there too, since the grant comes many steps after this: the rows seen here and those this run's sample-data step made or found are expected.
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

// The build sends each sample row whole, lookups and state in its create, and never writes it again (entity-provision.js provisionSampleData).
// Live-verified: `createdon` and `modifiedon` of such rows are the same, with a lookup or an explicit state too; a rebuild leaves both and
// `_modifiedby_value` as they are, and an edit moves `modifiedon`. The one thing a sample row can carry that parts them with nobody having
// changed it is this column, whose time goes into `createdon`. It is read only for a table whose
// samples set it, and only a row with a value in it is held to who changed it last alone.
const BACKDATED = /^overriddencreatedon$/i;
// Who a sample row says owns it, e.g. { "ownerid@odata.bind": "/systemusers(00000000-0000-0000-0000-000000000000)" }, or "/teams(<id>)". One named
// by another key (`/systemusers(domainname='...')`) is not read, so a row it owns is taken for somebody else's.
const OWNER = /(?:^|\/)(?:systemusers|teams)\(\{?([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\}?\)$/i;
const ownersNamed = (records) => records.flatMap((r) => Object.entries(r || {}).filter(([key]) => /^ownerid@odata\.bind$/i.test(key)).map(([, value]) => (OWNER.exec(String(value).trim()) || [])[1])).filter(Boolean).map(lower);
// Which rows have an owner of their own. A table the organization owns has no such column, and asking for it would fail the read.
// https://learn.microsoft.com/power-apps/developer/data-platform/entity-metadata#table-ownership
const HAS_OWNER = Object.freeze({ UserOwned: true, TeamOwned: true, OrganizationOwned: false });

/**
 * Whether a table holds only rows of this account's own, in one read of it, now: `{ ids }`, or `{ changed: true }` when a row says otherwise,
 * or `{ unread: true }`. `known` are ids of rows that are expected beside the `samples` the spec declares.
 * @param {Function} read a GET of a Web API path
 * @param {{ table: string, rows: string, caller: string, samples: number, backdated: boolean, owned: boolean, owners: string[] }} proof
 *   `backdated`: a sample row of the spec sets its own create time; `owned`: a row has an owner; `owners`: those the spec's sample rows name, once a row
 */
async function rowsOnlyOwn(read, { table, rows, caller, samples, backdated, owned, owners }, known = new Set()) {
  const most = Math.max(samples, known.size);
  if (most >= PAGE) return { unread: true };
  // One more than expected is asked for, so an answer that stays within that is the whole table:
  //   GET contoso_projects?$select=contoso_projectid,_createdby_value,_modifiedby_value,_ownerid_value,createdon,modifiedon&$top=4
  //   -> { "value": [ { "contoso_projectid": "<guid>", "_createdby_value": "<guid>", "_modifiedby_value": "<guid>", "_ownerid_value": "<guid>", "createdon": "2026-10-01T00:00:00Z", "modifiedon": "2026-10-01T00:00:00Z" }, ... ] }
  // The times are whole seconds, so a change by this same account within the second of the create does not show.
  let answer;
  try { answer = await read(`${rows}${query([['$select', `${table}id,_createdby_value,_modifiedby_value${owned ? ',_ownerid_value' : ''},createdon,modifiedon${backdated ? ',overriddencreatedon' : ''}`], ['$top', String(most + 1)]])}`); } catch { return { unread: true }; }
  const held = answer && answer.status === 200 && answer.data && Array.isArray(answer.data.value) && listIsWhole(answer.data, 'value', answer.data.value.length) ? answer.data.value : null;
  if (!held) return { unread: true };
  const ids = held.map((r) => bareGuid(r && r[`${table}id`]));
  const own = held.every((r) => r && bareGuid(r._createdby_value) === caller && bareGuid(r._modifiedby_value) === caller && ((backdated && r.overriddencreatedon) || (typeof r.createdon === 'string' && r.createdon === r.modifiedon)));
  const named = [...owners]; // each stands for one row
  const ownedByOther = owned && held.some((r) => {
    const owner = bareGuid(r && r._ownerid_value);
    if (owner === caller) return false;
    const at = named.indexOf(owner);
    if (at < 0) return true;
    named.splice(at, 1);
    return false;
  });
  return own && !ownedByOther && (held.length <= samples || ids.every((id) => known.has(id))) ? { ids } : { changed: true };
}

/**
 * The tables, by logical name with what their proof rests on (`id`, and what rowsOnlyOwn takes, with the `seen` row ids), on which this apply's
 * persona grants need no key for the reason above.
 * @param {object} spec
 * @param {object} facts readGrantFacts' answer
 * @param {{ read: Function, approved?: Set<string>, recorded: Map<string, { id: string, rows: string }> }} ports `recorded` is firstBuildRecord's answer, and
 *   `facts` were read with `rows` (grant-tables.js)
 * @returns {Promise<Map<string, object>>}
 */
async function firstBuildTables(spec, facts, { read, approved = new Set(), recorded }) {
  const none = new Map();
  if (!recorded || !recorded.size || !facts.caller) return none;
  const own = new Map((spec.entities || []).filter((e) => e && typeof e.schemaName === 'string' && e.existing !== true).map((e) => [lower(e.schemaName), e]));
  const grants = declaredGrants(spec);
  const present = (table) => (facts.tables.get(table) || {}).presence === 'present';
  const open = grants.filter((g) => g.source === 'persona' && own.has(g.table) && present(g.table) && !approved.has(g.key));
  if (!open.length) return none;
  const { held } = grantStanding(spec, facts, grants);
  const isRecorded = (t) => {
    const { metadataId, entitySet, ownership } = facts.tables.get(t);
    return recorded.has(t) && recorded.get(t).id === metadataId && recorded.get(t).rows === String(entitySet).toLowerCase() && Object.prototype.hasOwnProperty.call(HAS_OWNER, ownership);
  };
  const tables = [...new Set(open.filter((g) => !held.has(g.key)).map((g) => g.table))].filter(isRecorded);
  if (!tables.length) return none;
  try {
    const reads = new Map(tables.map((t) => [t, facts.tables.get(t).privileges.find((p) => p.privilegeType === 'Read')]));
    if ([...reads.values()].some((p) => !p)) return none;
    // GET systemusers(<id>)/Microsoft.Dynamics.CRM.RetrieveUserSetOfPrivilegesByNames(PrivilegeNames=@names)?@names=["prvReadcontoso_Project"]
    //   -> { "RolePrivileges": [ { "Depth": "Global", "PrivilegeId": "<guid>", "BusinessUnitId": "<guid>", "RecordFilterId": "<empty guid>", ... } ] }
    // What the account holds through its roles and its teams' roles, one entry for each that gives the privilege (the answer's shape is
    // live-verified for a new custom table: the depth by name, an empty GUID for no record filter).
    // https://learn.microsoft.com/power-apps/developer/data-platform/webapi/reference/retrieveusersetofprivilegesbynames
    const names = encodeURIComponent(JSON.stringify([...reads.values()].map((p) => p.name)));
    const account = await read(`systemusers(${facts.caller})/Microsoft.Dynamics.CRM.RetrieveUserSetOfPrivilegesByNames(PrivilegeNames=@names)?@names=${names}`);
    const rows = account && account.status === 200 && account.data && Array.isArray(account.data.RolePrivileges) ? account.data.RolePrivileges : [];
    const seesAll = new Set(rows.filter((r) => r && r.Depth === 'Global' && [undefined, null, NO_ID].includes(r.RecordFilterId)).map((r) => bareGuid(String(r.PrivilegeId))));
    const out = new Map();
    for (const table of tables) {
      if (!seesAll.has(lower(reads.get(table).privilegeId))) continue;
      const records = sampleRecordsFor(spec, own.get(table));
      const { metadataId: id, entitySet, ownership } = facts.tables.get(table);
      const proof = { id, table, rows: entitySet, owned: HAS_OWNER[ownership], owners: ownersNamed(records), caller: facts.caller, samples: records.length, backdated: records.some((r) => Object.keys(r || {}).some((key) => BACKDATED.test(key))) };
      const { ids } = await rowsOnlyOwn(read, proof);
      if (ids) out.set(table, { ...proof, seen: ids });
    }
    return out;
  } catch {
    return none;
  }
}

/**
 * Why a grant admitted for the reason above is not let through now, or null: its table's rows, read again right before the privilege request,
 * once for each such table of the call. That is a check, not a lock: the service takes no condition on the privilege write.
 * @param {object[]} members the call's recorded grants
 * @param {object} verdict admission's
 * @param {Function} read a GET of a Web API path
 * @param {(table: string) => string[]} sampleIdsOf the sample rows this run made or found
 * @returns {Promise<string|null>}
 */
async function firstBuildProblem(members, verdict, read, sampleIdsOf) {
  const proofs = new Map(members.filter((m) => m.key && verdict.firstBuild.has(m.key)).map((m) => [m.table, verdict.firstBuild.get(m.key)]));
  for (const [table, proof] of proofs) {
    const now = await rowsOnlyOwn(read, proof, new Set([...proof.seen, ...sampleIdsOf(table)]));
    if (now.unread) return `the rows of '${table}' could not be read again right before its access was granted. Run the same command again`;
    if (now.changed) return `rows were added to '${table}' or changed in it since this build checked it, so access to it needs the maker's approval. The next run lists the key to approve`;
  }
  return null;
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

module.exports = { firstBuildTables, firstBuildRecord, firstBuildProblem };
