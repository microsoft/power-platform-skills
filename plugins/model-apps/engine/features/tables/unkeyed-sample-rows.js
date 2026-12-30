'use strict';
// Sample rows with no key a later build could find them by (sampleRowKey, contract/sample-row-key.js, problem 'unkeyed'): which tables'
// rows this run adds and which it leaves out. A row with no key cannot be matched to a row already there, so it is added only where
// nothing can be there to match: a table this run made, or one that one read answers is empty. A table that already has rows is left
// as it is, with a warning that says how to give the rows a key; everything else of the run goes on, and its exit code is a healthy run's.
//
// A table is asked right before its own insert (provisionSampleData), so that rows another run added meanwhile are seen: two runs of
// one spec from two workspaces could otherwise both read the table as empty minutes before they add rows. What is left of that race is the
// moment between this read and the insert, and a read that does not show what is there: an insert whose answer was lost may commit after it, and
// an account may not see every row. The rows' ids (below) cover those. Only the tables whose rows other sample rows bind to, and keyless rows that bind to such, are asked
// before the run's first write too (sdk-build's preflight, provision-entities before its solution step), because rows to add that bind to
// rows left out are refused, and that refusal is to leave nothing half made; one of those that read as empty is asked again before its
// insert. A keyed group that look found there whole is not looked up again: that would cost every unchanged rebuild a request, so rows of
// it deleted between the two are said to be there, and the next run finds them missing. Nothing is read for a spec whose sample rows all have a key.
//
// THE ROWS' IDS. The rows of a keyless group are sent with primary ids every run of the spec works out alike (sampleRowIds). The insert (CreateMultiple) into a Standard
// table is one transaction, so a second one that holds an id that is there is refused whole. There are two kinds of id:
//   - the ANCHOR, of the first row sent: from the organization, the table's MetadataId and its name only, so it is the same for every spec, and of two inserts of any two
//     specs the second is refused. That says only that somebody's rows are in the table;
//   - every other row's: from those, a digest of the whole group as the spec says it, and the row's place in it. A row under such an id is that row of that group, whatever
//     was edited in it since, and it says so of the first row too.
// When the insert was refused as a duplicate, the ids of the table's rows are read once more (rowsThere): if every id of the group is there, and one of the second kind among
// them, the rows count as present and what binds to them is added; else they are left out as those of any table that has rows, with what was found, and the build stops only at
// rows still to be added that bind to them. So a group of one row, which has the anchor alone, is never taken for present. Nothing is sent again. A row that states its own id keeps it, which says nothing
// of who made it: rows that all do count as there after the refusal, but nothing still to be added is bound to them. There are no ids for a table that is not Standard (an insert into an elastic one can partly succeed), or where a fact they are made of could not be read: those rows are added as they were before.
// ROWS WITH A KEY BELOW THEM. A build that knows parents by their ids goes on to the rows below them, which an earlier build may have sent too: its insert can still commit after this one looked for them.
// Rows of a key are found by it, but only an alternate key is one to the service; it takes two rows of one name. So every row with a key below a table of keyless rows, directly or through another
// table, is sent with an id of its key's value (keyed-sample-rows.js), and of two inserts the second is refused. The rows are then looked up by their key once more: they count as there when
// all are, else the build stops. Below a table that is not Standard's own rows nothing keeps a second insert out, with a key or without, so rows still to be added to one stop the build before the
// parents are looked at. Rows with a key below no such table are sent as they always were.
// After every sample row was deleted, the next build of the spec uses the ids again; a deleted row can then not be restored while the new one is there.
// See https://learn.microsoft.com/power-apps/developer/data-platform/bulk-operations
// See https://learn.microsoft.com/power-apps/developer/data-platform/restore-deleted-records#dont-specify-primary-key-values-when-creating-records
//
// A table whose read the service refuses (403: the account may not read it) is left out in the same way: it may have rows.
//
// Two things are refused:
//   - a table whose rows could not be read for another reason, which a later run may not meet: adding the rows could add them a second time, and leaving them out could leave a new table empty;
//   - rows to add that bind to a parent row that is left out: nothing says which of the rows there is that parent. A group whose every row
//     is there already, found by its key, has no row to add, so it too is left as it is, with a warning (an unchanged rebuild's case).
//
// Rows with a key on a column the spec does not declare, that every row fills, are asked about first: that column's real type (sampleKeyTypes below). A text one
// is their key, before the name and whether or not the names differ: found by it, as 2.30.0 found them, a renamed row is still the row.
const { sampleRecordsFor, sampleRowKeyResolved, sampleRowsResolved } = require('../../contract/app-spec.js');
const { sampleRowKeyAdvice, sampleRowKeyFinding, refusesSampleRows, statesOwnIds } = require('../../contract/sample-row-key.js');
const { topoOrderEntities } = require('../../contract/_graph.js');
const { odataLit, odataFilterLiteral } = require('../../contract/odata.js');
const { odataGuid } = require('../../contract/odata-guid.js');
const { requestClientOf, failureChain } = require('../../transport/dataverse-requests.js');
const { insertedThisRun, refusedThisRun, idText } = require('../../transport/insert-outcome.js');
const { BuildHalt } = require('../../transport/halt.js');
const { refusal } = require('../../support/refusal.js');
const { RETRY, retryPolicyFor } = require('../../transport/retry-policy.js');
const { foldedKeyAnswers, keyFoldOf, SAMPLE_DATA_MATCH_AMBIGUOUS } = require('./sample-key-answers.js');
const { anchorIdOf, rowIdOf, sampleGroupDigests, sampleRowIds, groupThere, madeTableFacts } = require('./sample-row-ids.js');

const lower = (name) => String(name).toLowerCase();
const keyOf = (spec, logical) => Object.keys(spec.sampleData).find((k) => lower(k) === logical); // the sampleData key as the author wrote it

// Each table's sample rows and how they are found, parents first: [{ e, table, logical, records, column, problem, ask }], `table` the sampleData key as written.
function sampleKeyTables(spec) {
  const found = [];
  for (const e of topoOrderEntities(spec)) {
    const records = sampleRecordsFor(spec, e);
    if (!records.length) continue;
    const { column, problem, ask } = sampleRowKeyResolved(e, records, spec);
    const logical = lower(e.schemaName);
    found.push({ e, logical, records, column, problem, ask, table: keyOf(spec, logical) || e.schemaName });
  }
  return found;
}

/** Those whose rows have no key (problem 'unkeyed'). */
const unkeyedSampleTables = (spec, tables = sampleKeyTables(spec)) => tables.filter((t) => t.problem && t.problem.kind === 'unkeyed');

// Whether what a read threw is this run's own end, on the own data of the failure and of those under it: Node's abort, a lease or task that was
// cancelled, or the HTTP client's word for it (`... Request failed: The request was cancelled`). It is let through as it is: the run is over.
const CANCEL_CODES = ['ABORT_ERR', 'CANCELLED', 'task-cancelled', 'lease-cancelled'];
const runEnded = (thrown) => failureChain(thrown).some((l) => CANCEL_CODES.includes(l.code) || (typeof l.message === 'string' && /The request was cancel+ed$/.test(l.message)));

// The real types of the undeclared key columns the rows' key turns on (`ask`, contract/sample-row-key.js): { types, unread }. `types` is a Map
// from the table's logical name to { <column>: its AttributeType, null for a column that is not there }, and `unread` one to why its answer
// could not be used. The build reads a table's columns by name and required level only, so this is a read of its own: one a table, and
// none for a table this run made, or whose rows have no such key. `known`: what an earlier look answered. Its answers are kept for the invocation, which may run the whole
// build again (sample-data.js, as the rows it proved it added); an answer that could not be used is not, but is not asked for twice in one attempt.
//   GET /EntityDefinitions(LogicalName='contoso_order')/Attributes?$select=LogicalName,AttributeType&$filter=LogicalName eq 'contoso_code'
//   -> { "value": [ { "LogicalName": "contoso_code", "AttributeType": "String" } ] }
// See https://learn.microsoft.com/power-apps/developer/data-platform/webapi/reference/attributetypecode
async function sampleKeyTypes({ spec, provision, seeded = null, made = () => false, known = null, stage = 'rows', tables = sampleKeyTables(spec) }) {
  const { types, unread } = { types: (known && known.types) || new Map(), unread: new Map((known && known.unread) || []) };
  for (const { e, logical, ask } of tables) {
    if (!ask || types.has(logical) || unread.has(logical) || made(logical) || insertedThisRun(seeded, e.schemaName)) continue;
    const answer = await keyTypesOf(provision && requestClientOf(provision), logical, ask, stage);
    if (answer && answer.unread) unread.set(logical, answer.unread);
    else if (answer) types.set(logical, answer);
  }
  return { types, unread };
}
// One table's answer: null when there is no such table, which only a run that has yet to write can meet - it is still to make the table, and the
// table's own read has to say so too, since a 404 of this read alone says nothing of a table that is there. It is used only when it is whole and
// says one thing: a 200 (a 206 is a part), no sign of another page, and at most one row, with a type, for each column asked for.
async function keyTypesOf(client, logical, columns, stage) {
  if (!client || typeof client.get !== 'function') return { unread: { why: 'this host cannot read it' } };
  let res;
  try {
    // Each name as the spec writes it: the spec gate lets one with a space around it through, and that is no column's name.
    res = await client.get(`/EntityDefinitions(LogicalName='${odataLit(logical)}')/Attributes?$select=LogicalName,AttributeType&$filter=${columns.map((c) => `LogicalName eq ${odataFilterLiteral(c, { preserveSpelling: true })}`).join(' or ')}`);
    if (res && res.status === 404 && stage === 'run') {
      const table = await tableOf(client, logical);
      if (table === null) return null;
      if (table.unread) return table; // the read that failed, with its own status: that is what decides whether the run may go again
    }
  } catch (thrown) {
    if (runEnded(thrown)) throw thrown;
    return { unread: { thrown } };
  }
  if (!ok(res) || res.status !== 200) return { unread: { status: res && res.status, why: `HTTP ${res && res.status}` } };
  if (!Array.isArray(res.body.value)) return { unread: { why: 'the answer was not a list of its columns' } };
  if (goesOn(res.body)) return { unread: { why: 'the answer was only part of the list' } };
  const found = Object.fromEntries(columns.map((c) => [c, null]));
  for (const row of res.body.value) {
    const name = row && row.LogicalName;
    if (!Object.hasOwn(found, name) || found[name] !== null || typeof row.AttributeType !== 'string' || !row.AttributeType) return { unread: { why: 'the answer does not say one type for each column' } };
    found[name] = row.AttributeType;
  }
  return found;
}
// The spec the sample rows are added from: the same one, but each table declares those of its key columns that are text ones - the first finds the
// rows, as in 2.30.0, and each is sent and compared as text - so that
// every decision about its rows - the key, the lookup, what binds to them - is the one a spec that declares it gets. Two things stop the run:
// a type that could not be read where the rows would be found by their names instead, since a renamed row would then be taken for another (rows
// without a key are only added to an empty table, so they go on); and two values that are one in a text column, which refuses the second row.
function withSampleKeyTypes(spec, { types, unread: missing }, { tables = sampleKeyTables(spec), stage = 'run' } = {}) {
  let typed = spec;
  for (const { e, logical, records, column, ask, table } of tables) {
    if (!ask) continue;
    if (missing.has(logical) && column) throw typeUnread(table, ask, column, missing.get(logical), stage);
    const text = ask.filter((c) => (types.get(logical) || {})[c] === 'String');
    if (!text.length) continue;
    const declared = { ...e, columns: [...(e.columns || []), ...text.map((schemaName) => ({ schemaName, type: 'Text' }))] };
    typed = { ...typed, entities: typed.entities.map((x) => (x === e ? declared : x)) };
    const { problem } = sampleRowKeyResolved(declared, records, typed);
    if (refusesSampleRows(problem)) {
      throw new BuildHalt(`sample-data failed: ${sampleRowKeyFinding(table, declared, problem, records)} ${written(stage, table)}`, { phase: 'sample-data', code: 'SAMPLE_DATA_KEY_REPEATED', recoverable: false, retry: RETRY.NEVER });
    }
  }
  return typed;
}

// How many rows a table has: null when there is no such table, else the count ("5000 or more" is `capped`). Two reads: the table's set and
// id column, then one page of one row that also asks for the count, which Dataverse answers up to 5000. A table is empty only on an answer
// that says so whole: a count of zero, no row, and no sign of another page. An answer with no row that says less is `unproven`:
//   GET /EntityDefinitions(LogicalName='contoso_log')?$select=LogicalName,EntitySetName,PrimaryIdAttribute
//   GET /contoso_logs?$select=contoso_logid&$count=true          Prefer: odata.maxpagesize=1
//   -> { "@odata.count": 3, "value": [ { "contoso_logid": "<guid>" } ], "@odata.nextLink": "..." }
// The first is the narrow read the data model makes too: a broad one ahead of a localized create costs that table its other languages
// (entity-provision.js findExistingTable). { unread } is an answer that does not say; what a read throws is thrown.
// See https://learn.microsoft.com/power-apps/developer/data-platform/webapi/query/count-rows
const COUNT_LIMIT = 5000;
// Dataverse says that a page is not the last by its link, and in the FetchXML paging annotation, @Microsoft.Dynamics.CRM.morerecords.
const goesOn = (body) => body['@odata.nextLink'] !== undefined || ['@Microsoft.Dynamics.CRM.morerecords', 'morerecords'].some((k) => body[k] !== undefined && body[k] !== false);
const ok = (res) => res && res.status >= 200 && res.status < 300 && res.body && typeof res.body === 'object';
// The table's set and id column: null when there is no such table, `{ unread }` for an answer that does not say.
// `also`: the other columns of its definition a caller wants, answered with it as `definition`.
async function tableOf(client, logical, also = null) {
  if (!client || typeof client.get !== 'function') return { unread: { why: 'this host cannot read it' } };
  const table = await client.get(`/EntityDefinitions(LogicalName='${odataLit(logical)}')?$select=LogicalName,EntitySetName,PrimaryIdAttribute${also === null ? '' : `,${also}`}`);
  if (table && table.status === 404) return null;
  if (!ok(table) || !table.body.EntitySetName || !table.body.PrimaryIdAttribute) return { unread: { status: table && table.status } };
  // Its MetadataId comes back whatever is asked for: https://learn.microsoft.com/power-apps/developer/data-platform/webapi/query-metadata-web-api#query-the-entitymetadata-entity-type
  return { set: table.body.EntitySetName, id: table.body.PrimaryIdAttribute, metadataId: table.body.MetadataId, ...(also === null ? {} : { definition: table.body }) };
}
// `facts`: with what the rows' ids and readsInPart take of the table too, right before the rows only: the look before the first write can come ahead of the
// table's create, so it asks for one scalar more and no label.
async function rowsOf(provision, logical, facts = false) {
  const client = provision && requestClientOf(provision);
  const table = await tableOf(client, logical, facts ? 'MetadataId,TableType,Privileges' : 'TableType');
  if (table === null || table.unread) return table;
  const page = await client.get(`/${table.set}?$select=${table.id}&$count=true`, { headers: { Prefer: 'odata.maxpagesize=1' } });
  if (!ok(page) || !Array.isArray(page.body.value)) return { unread: { status: page && page.status } };
  const seen = page.body.value.length;
  const more = goesOn(page.body);
  const declared = page.body['@odata.count'];
  const count = Number.isSafeInteger(declared) && declared > seen ? declared : seen;
  if (count === 0 && (more || declared !== 0)) return { count, capped: false, unproven: true };
  const own = ownFacts(table);
  return { count, capped: (more && count === seen) || count >= COUNT_LIMIT, own, ...(facts && count === 0 ? { table: { ...own, privileges: table.definition.Privileges } } : {}) };
}

// ---- The rows that are there when an insert was refused as a duplicate -------------------------------------------------------------------------------------
const IDS_TO_A_READ = 100; // some 10 KB of address at most: Dataverse takes a request line of 32 KB
/**
 * Which rows of a refused insert are in the table as it is now, by their ids alone: `{ there }`, one Boolean a row in their order, or `{ why, failure }` when it cannot be told. The table's ids are
 * read, not the rows by theirs: it read as empty a moment ago, so what it has now is what one insert added, one page holds 5,000 of them, and 5,000 ids are longer than an address may be.
 * `among`: the table has had time to get other rows, so the ids are asked for, IDS_TO_A_READ to a request, and none after a part that is not all there.
 *   GET /contoso_logs?$select=contoso_logid
 *   GET /contoso_logs?$select=contoso_logid&$filter=contoso_logid eq <id> or contoso_logid eq <id>
 */
async function rowsThere(provision, { set, column, ids, among = false }) {
  const client = requestClientOf(provision);
  const seen = new Set();
  const unread = (failure) => ({ failure, why: `the table's rows could not be read again (${whyUnread(failure, 'the answer was not a list of its rows')})` });
  const read = `/${set}?$select=${column}`;
  const size = among ? IDS_TO_A_READ : ids.length;
  const known = (list) => list.every((id) => seen.has(id));
  try {
    for (let from = 0; from < ids.length && known(ids.slice(0, from)); from += size) {
      let page = await client.get(among ? `${read}&$filter=${ids.slice(from, from + size).map((id) => `${column} eq ${odataGuid(id)}`).join(' or ')}` : read);
      for (;;) {
        if (!ok(page) || !Array.isArray(page.body.value)) return unread({ status: page && page.status });
        for (const row of page.body.value) seen.add(lower(idText(row && row[column])));
        if (known(ids) || !goesOn(page.body)) break;
        if (!page.body['@odata.nextLink']) return unread({ why: 'the answer was only part of them' });
        page = await client.getAbsolute(page.body['@odata.nextLink']);
      }
    }
    return { there: ids.map((id) => id !== null && seen.has(id)) };
  } catch (thrown) {
    if (runEnded(thrown)) throw thrown;
    return unread({ thrown, status: thrown && thrown.statusCode });
  }
}
/** Whether an insert's refusal is the one of a row that is there already under the id it was sent with. */
const refusedAsDuplicate = ({ status, code }) => status === 412 && lower(code) === '0x80040237';
/** What rowsThere found of rows that another insert came before, when they are not known to be all there, in words. `missing`: the places of those not found; `shared`: the one
 * found under the id every spec's first row has says nothing of this spec, and any other found beside it states its own id; `stated`: all were found, each by an id the spec states; `table`: the sampleData key as written. */
function whatIsThere(e, table, { why, there, missing, shared, stated }) {
  if (why) return `Whether all of them are there now cannot be told: ${why}.`;
  if (stated) return `${e.schemaName} has a row under each id the spec states for its sample rows, and such ids do not show whose rows they are.`;
  const found = shared ? `${e.schemaName} has a row under the id that a build gives the first sample row it adds there, whatever the spec, and nothing shows that it is this spec's.${others(there.length - missing.length - 1, there.length - 1)}`
    : `Read again, this account finds ${there.length - missing.length} of the ${there.length} sample rows in ${e.schemaName}, by the ids a build of this spec gives them.`;
  return !missing.length ? found : `${found} Not found: sampleData['${table}'] ${missing.slice(0, 10).map((i) => `[${i}]`).join(', ')}${missing.length > 10 ? ` and ${missing.length - 10} more` : ''}.`;
}
const others = (n, of) => (n === 0 ? '' : n < of ? ` ${n} of the other ${of} ${n === 1 ? 'is' : 'are'} there, by the ids the spec states for them.` : of === 1 ? ' The other sample row is there, by the id the spec states for it.' : ` The other ${of} sample rows are there, by the ids the spec states for them.`);
const cameFirst = (e) => `another build added sample rows to ${e.schemaName} first`;
// Rows without a key are added only to an empty table, so that is the one way to have them all.
const toHaveAll = (table) => `To have all of them added, ${table} has to be empty first: remove its rows, if nobody needs them, and run the same command again. A row of another table that refers to a removed one loses that link, or keeps it from being removed.`;
// Why the build stops for them: rows still to be added bind to them, those of table `of`, which may be their own. `table` the one (of the spec) that was left, `saw` what whatIsThere says of it.
const rowsNotThere = (of, table, saw) => `sample rows of ${of} have to be added, and they bind to sample rows of ${table.schemaName} that this build did not add: ${cameFirst(table)}. ${saw} A build binds rows only to sample rows it knows to be this spec's and all there, so no sample row of ${of} was added. `
  + `Another build may still be adding them: let it finish, then run the same command again. If that stops here too: ${toHaveAll(table.schemaName)} Or run it without --sample-data to leave the tables as they are.`;
/**
 * What becomes of table `e` when its insert was refused (`refused`, insert-outcome.js insertAnswer): its entry of decideUnkeyedSampleRows, 'there' with the rows' ids or 'left'; or null
 * when the step ends on the refusal as it is. A table of which rows still to be added bind to one that is not known to be there stops: the table itself here, another when its turn
 * comes (settleChildOfLeftRows). `keyless` is the table's entry of before, `rowIds` the ids its rows were sent with (sampleRowIds) and `waves` their order; `setOf` answers its entity set where that says none.
 */
async function decideRefused(provision, { e, spec, keyless, rowIds, refused, setOf, waves }) {
  if (!answeredRefusal(refused)) return null;
  const { column, ids } = rowIds;
  const set = (keyless.table && keyless.table.set) || await setOf().catch((thrown) => { if (runEnded(thrown)) throw thrown; return null; });
  if (!set) return null;
  const found = refusedAsDuplicate(refused) ? await rowsThere(provision, { set, column, ids }) : null;
  // A row under any of the ids says that somebody's rows are there. When the read shows none, the first row's is asked for by itself: its answer tells one this account may not read from one that is not there.
  // The duplicate can be another row of the group than the first, too, where somebody removed that one: an account shown not to read every row (`inPart`) cannot tell.
  const said = found && found.there && found.there.some(Boolean) ? { anchored: true }
    : await anchorRefusal(provision, { setOf: () => set, anchor: { column, id: ids[waves[0][0]] }, refused }) || (found && ids.length > 1 && keyless.inPart ? { unconfirmed: true } : null);
  if (!said) return null;
  const entry = { state: 'left', ...said, ...(keyless.problem ? { problem: keyless.problem } : {}), ...(keyless.ownIds ? { ownIds: true } : {}) };
  if (!said.anchored || !found) return entry;
  const { missing, shared, all } = groupThere(found, rowIds);
  const saw = whatIsThere(e, keyOf(spec, lower(e.schemaName)) || e.schemaName, { ...found, missing, shared, stated: all });
  // Rows that all state their id are there by ids that show nothing of whose they are: they count, and no row still to be added is bound to them (settleChildOfLeftRows).
  if (all) return { ...entry, state: 'there', ids, ...(rowIds.anchor === null && !rowIds.ofGroup.length ? { stated: true, saw, of: e } : {}) };
  if (missing.length ? missing.some((i) => !waves[0].includes(i)) : waves.length > 1) throw refusal(rowsNotThere(e.schemaName, e, saw), { code: 'SAMPLE_DATA_ROWS_NOT_THERE' });
  return { ...entry, saw, of: e };
}

/**
 * The ids of the rows of a table that has rows, in the group's order, when each of them is there under the id a build of this spec gives it: an insert whose answer was lost, or an earlier build's.
 * Null when not: at least one id has to be of this group alone (sampleRowIds `ofGroup`), since one the spec states, or every spec's first row has, says nothing of who made the row; and null when this account may
 * not read them (403). Any other read that fails stops the run, to be run again. `proof`: `{ who, digestOf, bindsOf }` (proofOf); `below`: the table whose rows are still to be added.
 */
async function ownRowsThere(provision, { spec, logical, table, proof, below, stage }) {
  const e = spec.entities.find((x) => lower(x.schemaName) === logical);
  if (proof.digestOf(logical) === null) return null;
  const records = sampleRowsResolved(e, sampleRecordsFor(spec, e), spec).map((row) => ({ body: { ...row } }));
  const first = proof.bindsOf(e).findIndex((binds) => !binds.some((b) => b.parentEntity === logical)); // of the first wave (selfReferenceWaves); none in a circle
  // Known before anything is asked: whether a row but the first is to have an id of this group.
  const states = ({ body }) => Object.keys(body).some((k) => lower(k) === lower(table.id));
  if (first < 0 || table.tableType !== 'Standard' || !idText(table.metadataId) || !records.some((row, i) => i !== first && !states(row))) return null;
  const failed = (failure) => { if (failure.status === 403) return null; throw unread(keyOf(spec, logical) || e.schemaName, failure, stage, 'parents', below); };
  const { unread: unnamed } = await proof.who();
  if (unnamed) return failed(unnamed);
  const rowIds = await sampleRowIds({ logical, records, first, table, who: proof.who, digestOf: proof.digestOf });
  if (!rowIds || rowIds.ids.includes(null)) return null;
  const read = await rowsThere(provision, { set: table.set, column: rowIds.column, ids: rowIds.ids, among: true });
  return read.failure ? failed(read.failure) : groupThere(read, rowIds).all ? rowIds.ids : null;
}
/** What ownRowsThere needs of a run: `bindsOf(e)` each row's binds in `spec` (entity-provision.js sampleBinds), `who` an identityReader. */
const proofOf = (spec, bindsOf, who) => ({ who, bindsOf, digestOf: sampleGroupDigests(spec, bindsOf) });
/** What the words of a stop at table `e`'s keyless rows take of them (insert-outcome.js sampleInsertStep `rerun`), `sent` the ids they were sent with (sampleRowIds). `known` is ownRowsThere's own condition. */
function keylessRerun(spec, e, records, sent) {
  const parents = new Set(parentsOf(records).map((b) => lower(b.entity)).filter((parent) => parent !== lower(e.schemaName)));
  return {
    total: records.length, known: Boolean(sent) && sent.ofGroup.length > 0 && !sent.ids.includes(null), ownIds: statesOwnIds(e, records),
    parents: unkeyedSampleTables(spec).filter((t) => parents.has(t.logical)).map((t) => t.e.schemaName),
  };
}
/** Whether an insert was answered with a refusal: not one after which it may have run (408, 425, a 5xx, or an earlier send that was not answered), nor the service's limits (429). */
const answeredRefusal = (refused) => Boolean(refused) && refused.earlierAmbiguous === false && refused.status >= 400 && refused.status < 500 && ![408, 425, 429].includes(refused.status);
/**
 * What an insert the service refused (`refused`, insert-outcome.js insertAnswer) says of the table by its first row's id, or null when the step ends on the refusal as it is:
 *   { anchored }    - somebody's rows are there: a row was read back under the id. Only a row says so, never the code: a duplicate's (412 0x80040237) can
 *                     be another rule's or a plug-in's, and the loser of two inserts sent at once may be told another one;
 *   { unconfirmed } - refused as a duplicate, and this account may not read a row under that id (403), which says nothing of whether one is there.
 *   GET /contoso_logs(<anchor>)?$select=contoso_logid
 */
async function anchorRefusal(provision, { setOf, anchor, refused }) {
  if (!answeredRefusal(refused) || !anchor.id) return null;
  try {
    const row = await requestClientOf(provision).get(`/${await setOf()}(${anchor.id})?$select=${anchor.column}`);
    if (ok(row)) return lower(row.body[anchor.column]) === anchor.id ? { anchored: true } : null;
    return row && row.status === 403 && refusedAsDuplicate(refused) ? { unconfirmed: true } : null;
  } catch (thrown) {
    if (runEnded(thrown)) throw thrown;
    return null; // the step then stops on the insert's own refusal
  }
}
/** A reader of who runs this and where, WhoAmI's answer: `known`'s (the build's sign-in check asked already, or a reader like this one, whose failed answer is taken too), else one read of its own; `unread`, why that read was no answer, beside what it said, when neither names the organization. */
function identityReader(provision, known) {
  const ask = async () => {
    try { const who = known && await known(); if (who && (idText(who.OrganizationId) || who.unread)) return who; } catch (thrown) { if (runEnded(thrown)) throw thrown; } // the check has no answer to give: it is read here
    try { const res = await requestClientOf(provision).get('/WhoAmI()'); return ok(res) && idText(res.body.OrganizationId) ? res.body : { ...(ok(res) ? res.body : {}), unread: ok(res) ? { why: 'WhoAmI names no organization' } : { status: res && res.status } }; } catch (thrown) { if (runEnded(thrown)) throw thrown; return { unread: { thrown, status: thrown && thrown.statusCode } }; }
  };
  let asked = null;
  return () => (asked = asked || ask());
}
// Whether this account is shown not to read every row of a table that reads as empty. Only a whole answer shows it: one that cannot be read says nothing.
async function readsInPart(provision, { privileges }, who) {
  const read = Array.isArray(privileges) ? privileges.find((p) => p && p.PrivilegeType === 'Read' && p.Name && p.PrivilegeId) : null;
  const user = read && idText((await who()).UserId);
  if (!user) return false;
  const { userPrivilegesPath, fullReadPrivileges } = require('../security/role-privileges.js');
  try {
    const res = await requestClientOf(provision).get(`/${userPrivilegesPath(user, [read.Name])}`);
    const full = ok(res) && !goesOn(res.body) ? fullReadPrivileges(res.body) : null;
    return full !== null && !full.has(lower(read.PrivilegeId));
  } catch (thrown) { if (runEnded(thrown)) throw thrown; return false; }
}

// The ids of a keyed group's rows, in their order, when every one is in its table already: `{ ids, own }`, `ids` null when one is not and `own` what was read of the table (ownFacts); null when there is no table.
// The lookup is the seeding step's own - `<key> eq '<value>' or ...`, read under the key's fold, one row to a sample row and two that could
// be it refused (sample-key-answers.js) - so what is called there here is what that step would have found. Asked a part at a time, since
// Dataverse takes a request line of 32 KB at most:
//   GET /contoso_entries?$select=contoso_entryid,contoso_name&$filter=contoso_name eq 'E1' or contoso_name eq 'E2'
const FILTER_LIMIT = 8000;
async function presentIds(provision, { e, logical, table: name }, records, spec, column) {
  const client = provision && requestClientOf(provision);
  const table = await tableOf(client, logical, 'TableType');
  if (table === null || table.unread) return table;
  const own = ownFacts(table);
  const read = await lookUpRows(client, table, keyFoldOf({ matchOn: column, records: sampleRowsResolved(e, records, spec).map((body) => ({ body })) }, name));
  if (read.unread) return read;
  return read.ids.every((id) => typeof id === 'string' && id) ? { ...read, own } : { ids: null, own };
}
const ownFacts = (table) => ({ set: table.set, id: table.id, metadataId: table.metadataId, tableType: table.definition.TableType });
// Each row's id by that lookup, in their order: undefined for one that is not there. The hosted plan of the sample rows
// (build/live-data-plan.js) asks it of every keyed group, through a client that throws for a page it cannot call whole.
async function lookUpRows(client, table, keyFold) {
  const { column } = keyFold;
  const view = foldedKeyAnswers(() => keyFold)(client);
  const values = [...keyFold.byValue.keys()];
  const ids = new Map();
  for (let from = 0; from < values.length;) {
    let filter = '';
    for (; from < values.length; from += 1) {
      const term = encodeURIComponent(`${filter ? ' or ' : ''}${column} eq '${odataLit(values[from])}'`);
      if (filter && filter.length + term.length > FILTER_LIMIT) break;
      filter += term;
    }
    let page = await view.get(`/${table.set}?$select=${table.id},${column}&$filter=${filter}`);
    for (;;) {
      if (!ok(page) || !Array.isArray(page.body.value)) return { unread: { status: page && page.status } };
      for (const row of page.body.value) ids.set(String(row[column]), row[table.id]);
      const next = page.body['@odata.nextLink'];
      if (!next) break;
      page = await view.getAbsolute(next);
    }
  }
  return { ids: keyFold.valueOfRow.map((value) => ids.get(value)) };
}

const written = (stage, table) => (stage === 'run' ? 'Nothing was written.' : `No sample row of ${table} was written.`);
// What a table left as it is holds, after its name: `already has 3 rows`.
const holds = ({ count, capped, unproven, refused, anchored, unconfirmed }) => (anchored ? 'already has sample rows another build added' : unconfirmed ? 'may already have rows (Dataverse refused these as duplicates, and this account cannot read the table\'s rows to confirm it)' : refused ? 'may already have rows (this account is not allowed to read it, HTTP 403)' : unproven ? 'may already have rows (its answer does not show that it is empty)' : `already has ${count}${capped ? ' or more' : ''} row${count === 1 && !capped ? '' : 's'}`);

// Why a read was no answer, in words, and the stop it is.
const whyUnread = ({ thrown, status, why }, otherwise) => (thrown ? (thrown && thrown.message) || String(thrown) : why || (status >= 200 && status < 300 ? otherwise : `HTTP ${status}`));
function unreadHalt(message, { thrown, status }, why) {
  return new BuildHalt(message, {
    phase: 'sample-data', code: 'SAMPLE_DATA_STATE_UNREAD', recoverable: true,
    ...(thrown ? { cause: thrown, retry: retryPolicyFor(thrown) } : { retry: RETRY.SERVICE, retryText: why, ...(status ? { statusCode: status } : {}) }),
  });
}
function typeUnread(table, columns, name, failure, stage) {
  const why = whyUnread(failure, 'the answer was not a list of its columns');
  return unreadHalt(`could not read whether ${columns.join(' or ')} of ${table} is a text column (${why}). An alternate key is on it, so the sample rows are found by it if it is: found by their ${name} instead, a row that was renamed could be taken for another one. ${written(stage, table)} Run the command again once the environment answers, or declare ${columns.join(' and ')} among ${table}'s columns, with its type.`, failure, why);
}

// `what` 'rows': a keyed group bound to rows left out, whose own rows could not be looked up; 'parents': rows that `below`'s, still to be added, bind to.
function unread(table, failure, stage, what, below = table, ownIds = false) {
  const why = whyUnread(failure, 'the answer was not a list of its rows');
  const read = what === 'rows' ? `the sample rows of ${table} are already there (${why}). They bind to ${ownIds ? 'rows known only by the ids they state' : 'rows without a key'}, so they can only be left as they are, and not added.`
    : what === 'parents' ? `the sample rows of ${table} are the ones this spec's other rows bind to (${why}).`
    : `${table} already has rows (${why}). ${ownIds ? 'Its sample rows are added only while it is empty.' : 'Its sample rows have no key, so adding them could add them a second time.'}`;
  return unreadHalt(`could not read whether ${read} ${written(stage, below)} `
    + 'Run the command again once the environment answers, or run it without --sample-data.', failure, why);
}

/**
 * Which tables' keyless sample rows this run adds: a Map from a table's logical name to { state, ... }, for those tables,
 * and for a keyed group that binds to rows left out. The look before the first write answers only for the tables it asks (the head of this
 * file); the others are decided before their own insert.
 *   { state: 'new' }                  - there is no such table yet: this run makes it, and provisionSampleData asks that it did;
 *   { state: 'add', table, inPart }   - made by this run, or read as empty: `table` is then what the read said of it, `inPart` that this account does not read every row;
 *   { state: 'left', count, capped }  - it has rows, so these are left out (`unproven`: its answer did not show that it is empty;
 *                                       `refused`: the account may not read it; `anchored`, `unconfirmed`: its insert was refused, anchorRefusal, and
 *                                       `saw`: what one more read of it then showed, whatIsThere);
 *   { state: 'there', ids, column }   - a keyed group bound to rows left out, whose every row is there already: left as it is;
 *   { state: 'there', ids, anchored } - another build's insert came first, and every row is there (rowsThere), `stated` when only by ids the spec states, so that nothing still to be added is bound to them;
 *   { state: 'there', ids, known }    - it has rows, and rows still to be added bind to these, which are all there by their ids (ownRowsThere).
 * `problem` on one of the first three is that of rows a key other than their names tells apart (contract/sample-row-key.js), and `ownIds` that every row states its own id, or on a keyed group that every row of a parent left out does, for the words.
 * @param {object} call - `spec`; `provision` the reads; `seeded` the keyless inserts an earlier attempt of this invocation proved (their
 *   rows are there and their ids known, so the table is not asked about); `made(logical)` whether this run made the table; `prior` the
 *   answer of the look before the first write, when there was one; `stage` 'run' before the run's first write, 'rows' before a table's rows
 */
async function decideUnkeyedSampleRows(call) {
  const tables = sampleKeyTables(call.spec);
  const keyTypes = await sampleKeyTypes({ ...call, tables });
  const spec = withSampleKeyTypes(call.spec, keyTypes, { tables, stage: call.stage || 'rows' });
  const proof = call.bindsOf ? proofOf(call.spec, call.bindsOf, identityReader(call.provision, call.whoAmI)) : null;
  const { decided, decide, facts } = sampleRowsDecider({ ...call, spec, keyTypes, proof });
  for (const e of topoOrderEntities(spec)) await decide(e);
  // For the run's own sample-data step, which is handed this Map as `prior`: it does not read a type again.
  if (keyTypes.types.size || keyTypes.unread.size) decided.keyTypes = keyTypes;
  if (facts.size) decided.facts = facts; // and nothing of a table of rows with a key again
  return decided;
}

/**
 * The same, one table at a time and parents first: `decide(e)` answers the table's entry, or undefined for one that has none, when its turn comes. `keyedBelow(e)`: whether `e`'s rows have a key and
 * are below keyless ones, directly or through another table, so that they are sent with ids (keyed-sample-rows.js); `facts` what was read of such tables (ownFacts).
 */
function sampleRowsDecider({ spec, provision, seeded = null, made = () => false, prior = null, stage = 'rows', keyTypes = null, who = null, proof = null, found = () => {} }) {
  const decided = new Map();
  const held = new Map(); // the tables this look read rows in -> what it read of the table itself
  const facts = new Map(prior && prior.facts); // the tables of rows with a key, and the empty ones -> the same
  const tables = unkeyedSampleTables(spec);
  const unkeyed = new Map(tables.map((t) => [t.logical, t.table]));
  // Rows that a key other than their names tells apart carry their problem to the warning, with the type read of each undeclared key column that is no text one.
  const named = new Map(tables.map((t) => [t.logical, { ...(t.problem.apart ? { problem: { ...t.problem, apart: t.problem.apart.map((k) => {
    const read = ((keyTypes && keyTypes.types.get(t.logical)) || {})[k.column];
    return read && read !== 'String' ? { ...k, read } : k;
  }) } } : {}), ...(statesOwnIds(t.e, t.records) ? { ownIds: true } : {}) }]));
  const bound = stage === 'run' ? bindingOf(spec, tables) : null;
  const below = new Set(unkeyed.keys());
  for (const e of topoOrderEntities(spec)) if (parentsOf(sampleRecordsFor(spec, e)).some((b) => below.has(lower(b.entity)))) below.add(lower(e.schemaName));
  const keyedBelow = (e) => below.has(lower(e.schemaName)) && !unkeyed.has(lower(e.schemaName));
  const decide = async (e) => {
    const logical = lower(e.schemaName);
    if (insertedThisRun(seeded, e.schemaName)) return undefined;
    const refused = refusedThisRun(seeded, e.schemaName); // in an earlier attempt: its rows are not sent again
    if (refused) { decided.set(logical, refused); return refused; }
    if (unkeyed.has(logical) && !(bound && !bound.has(logical))) await decideKeyless(logical, unkeyed.get(logical));
    await settleChildOfLeftRows({ e, spec, provision, decided, made, prior, stage, held, facts, proof, found });
    return decided.get(logical);
  };
  const decideKeyless = async (logical, table) => {
    const before = prior ? prior.get(logical) : undefined;
    const why = named.get(logical);
    if (made(logical)) { decided.set(logical, { state: 'add', ...why }); return; }
    if (before && (before.state === 'left' || before.known)) { decided.set(logical, before); return; }
    let rows;
    try { rows = await rowsOf(provision, logical, who !== null); } catch (thrown) { rows = { unread: { thrown, status: thrown && thrown.statusCode } }; }
    if (rows && rows.unread && rows.unread.status === 403) { decided.set(logical, { state: 'left', count: 0, capped: false, refused: true, ...why }); return; }
    if (rows === null && stage === 'rows') throw unread(table, { status: 404 }, stage, undefined, table, why.ownIds);
    if (rows && rows.unread) throw unread(table, rows.unread, stage, undefined, table, why.ownIds);
    const { table: read, own, ...count } = rows || {};
    if (own) (count.count ? held : facts).set(logical, own);
    const add = () => ({ state: 'add', ...(read ? { table: read } : {}) });
    const entry = { ...(rows === null ? { state: 'new' } : rows.count === 0 && !rows.unproven ? add() : { state: 'left', ...count }), ...why };
    if (entry.table && await readsInPart(provision, entry.table, who)) entry.inPart = true;
    decided.set(logical, entry);
  };
  return { decided, decide, keyedBelow, facts };
}

// The tables of keyless rows that other sample rows bind to, and those whose keyless rows bind to one of them.
const parentsOf = (records) => records.flatMap((row) => [].concat((row && row.$parent) || [], (row && row.$parents) || [])).filter((b) => b && b.entity);
function bindingOf(spec, tables) {
  const keyless = new Set(tables.map((t) => t.logical));
  const found = new Set();
  for (const e of topoOrderEntities(spec)) {
    const logical = lower(e.schemaName);
    const parents = parentsOf(sampleRecordsFor(spec, e)).map((b) => lower(b.entity)).filter((parent) => parent !== logical && keyless.has(parent));
    for (const parent of parents) found.add(parent);
    if (parents.length && keyless.has(logical)) found.add(logical);
  }
  return found;
}

// What becomes of a group that binds to rows left out, once its parents are decided: left out itself, left as it is when every row of it is
// there, or refused.
async function settleChildOfLeftRows({ e, spec, provision, decided, made, prior, stage, held, facts, proof, found }) {
  const left = (logical) => { const d = decided.get(logical) || {}; return d.state === 'left' || d.stated === true; };
  const logical = lower(e.schemaName);
  if (left(logical)) return;
  const records = sampleRecordsFor(spec, e);
  const leftParent = () => parentsOf(records).find((b) => left(lower(b.entity)));
  if (!leftParent()) return;
  const before = prior ? prior.get(logical) : undefined;
  if (before && before.state === 'there') { decided.set(logical, before); return; }
  const { column } = sampleRowKeyResolved(e, records, spec);
  const { ownIds } = decided.get(lower(leftParent().entity));
  if (column && !made(logical)) {
    const table = keyOf(spec, logical) || e.schemaName;
    let there;
    try { there = await presentIds(provision, { e, logical, table }, records, spec, column); } catch (thrown) {
      if (thrown && thrown.code === SAMPLE_DATA_MATCH_AMBIGUOUS) throw thrown;
      throw unread(table, { thrown }, stage, 'rows', table, ownIds);
    }
    if (there && there.unread) throw unread(table, there.unread, stage, 'rows', table, ownIds);
    if (there) facts.set(logical, there.own);
    if (there && there.ids) { decided.set(logical, { state: 'there', ids: there.ids, column, ...(ownIds ? { ownIds } : {}) }); return; }
  }
  // Rows of this table are still to be added: the parents' ids are read, once a table and only now. Not when a second insert of these rows, one of an earlier build that is still to commit, would
  // be taken: only the ids of rows in a Standard table keep it out, so there the build stops as it does at parents that are not known.
  const own = facts.get(logical);
  const once = made(logical) || !own || (own.tableType === 'Standard' && Boolean(idText(own.metadataId)));
  for (const parent of once ? new Set(parentsOf(records).map((b) => lower(b.entity))) : []) {
    const table = left(parent) && proof && held.get(parent);
    const ids = table ? await ownRowsThere(provision, { spec, logical: parent, table, proof, below: e.schemaName, stage }) : null;
    if (ids) { decided.set(parent, { state: 'there', ids, known: true }); found(parent, decided.get(parent)); }
  }
  const bind = leftParent();
  if (!bind) return;
  const parent = spec.entities.find((p) => lower(p.schemaName) === lower(bind.entity));
  const parentIs = decided.get(lower(bind.entity));
  const raced = parentsOf(records).map((b) => decided.get(lower(b.entity))).find((d) => d && d.saw);
  if (raced) throw new BuildHalt(rowsNotThere(e.schemaName, raced.of, raced.saw), { phase: 'sample-data', code: 'SAMPLE_DATA_ROWS_NOT_THERE', recoverable: false, retry: RETRY.NEVER });
  throw new BuildHalt(`sample rows of ${e.schemaName} have to be added, and they bind to sample rows of ${parent.schemaName} that are not added: ${parent.schemaName} `
    + `${holds(parentIs)} and ${parentIs.ownIds ? `${STATED_IDS}, so no row is bound to them` : 'its sample rows have no key, so nothing says which row is the parent'}. ${written(stage, e.schemaName)} For ${parent.schemaName}: `
    + `${sampleRowKeyAdvice(parent, parentIs.problem)} Or run the command without --sample-data.`,
  { phase: 'sample-data', code: 'SAMPLE_DATA_PARENT_NOT_ADDED', recoverable: false, retry: RETRY.NEVER });
}

/**
 * The tables whose sample rows have to go before a run of the same command can add the rest, when a build stops at the rows of `table` (a logical name), of which `written` are there: in the
 * order in which they can be removed, a table before those its rows bind to. None when the same command finishes the build. Such a run adds the rows of `table` and of the tables after it, and
 * of each table emptied for it. Every table without a key that those bind to must be emptied first, or its rows are left as they are and nothing says which one is the parent
 * (settleChildOfLeftRows). And so must every table whose rows bind to an emptied one: they would be found, and stay without their parent. `decided`: what was decided of the tables before it.
 * Rows another build added just before this one, all there, are there as this run's own are.
 */
function rowsToRemove({ spec, table, written, decided }) {
  const tables = topoOrderEntities(spec).map((e) => ({ name: e.schemaName, logical: lower(e.schemaName), records: sampleRecordsFor(spec, e) })).filter((t) => t.records.length)
    .map((t) => ({ ...t, parents: parentsOf(t.records).map((b) => lower(b.entity)) }));
  const at = tables.findIndex((t) => t.logical === table);
  const keyless = new Set(unkeyedSampleTables(spec).map((t) => t.logical));
  const added = (t) => { const was = (decided && decided.get(t.logical)) || {}; return !['left', 'there'].includes(was.state) || (was.state === 'there' && was.anchored === true); };
  const there = tables.filter((t, i) => (i < at || (i === at && written > 0)) && added(t));
  const gone = new Set(written > 0 && keyless.has(table) ? [table] : []);
  for (let before = -1; before !== gone.size;) {
    before = gone.size;
    tables.forEach((t, i) => {
      if (i >= at || gone.has(t.logical)) for (const p of there) if (p !== t && keyless.has(p.logical) && t.parents.includes(p.logical)) gone.add(p.logical);
      if (there.includes(t) && t.parents.some((p) => gone.has(p))) gone.add(t.logical);
    });
  }
  return tables.filter((t) => gone.has(t.logical)).map((t) => t.name).reverse();
}

const STATED_IDS = 'the ids the spec states for its sample rows do not show whose rows are there';
/** The warning for a table whose keyless rows are added (`state` 'add') or left out ('left'), or whose rows are all there ('there'), one line. */
function unkeyedRowsWarning(e, rows, decision) {
  if (decision.stated) return `WARNING: the ${rows} sample row(s) for ${e.schemaName} were found by the ids the spec states: rows under them were added just before this build got to them, so they count as added and this build added none. Their values were not compared.\n`;
  if (decision.anchored && decision.state === 'there') {
    return `WARNING: another build added the ${rows} sample row(s) for ${e.schemaName} just before this one. All of them are there, so they count as added and this build did not add them again.\n`;
  }
  if (decision.known) return `WARNING: the ${rows} sample row(s) for ${e.schemaName} are there already, each under the id a build of this spec gives it, so they count as added. They were left as they are.\n`;
  if (decision.state === 'there') {
    return `WARNING: the ${rows} sample row(s) for ${e.schemaName} are already there (found by ${decision.column}) and were left as they are: they bind to sample rows ${decision.ownIds ? 'known only by the ids they state, which do not show whose rows are there' : 'without a key, which this build cannot match'}.\n`;
  }
  if (decision.saw) return `WARNING: the ${rows} sample row(s) for ${e.schemaName} were not added: ${cameFirst(e)}. ${decision.saw} The table was left as it is. ${toHaveAll(e.schemaName)}\n`;
  if (decision.state === 'left') {
    return `WARNING: the ${rows} sample row(s) for ${e.schemaName} were not added: the table ${holds(decision)}, and ${decision.ownIds ? STATED_IDS : 'sample rows without a key cannot be matched to them'}. ${sampleRowKeyAdvice(e, decision.problem)}\n`;
  }
  return `WARNING: the ${rows} sample row(s) for ${e.schemaName} ${decision.ownIds ? 'are added under the ids the spec states. A later build does not look for sample rows by such ids, and adds these only while the table is empty' : 'have no key, so a later build cannot match them'}. ${sampleRowKeyAdvice(e, decision.problem)}\n`;
}
/** The second one, for a table that reads as empty to an account that does not read every row of it (`inPart`): its rows are added all the same. */
const readInPartWarning = (e) => `WARNING: ${e.schemaName} reads as empty, but this account may not read every row of it, so its sample rows may already be there and be added a second time. Check the table with an account that reads every row.\n`;
/** What the step's line says after its name when the rows are left out. */
const leftOutNote = (decision) => (decision.state === 'there' ? (decision.anchored ? 'already there: another build added them' : decision.known ? 'already there: a build of this spec added them' : 'already there, left as they are') : decision.saw ? `not added: ${cameFirst(decision.of)}, and these are not known to be all there` : `not added: the table ${holds(decision)} and ${decision.ownIds ? STATED_IDS : 'these rows have no key'}`);

module.exports = { runEnded, whyUnread, unreadHalt, answeredRefusal, refusedAsDuplicate, goesOn, tableOf, ownFacts, lookUpRows, sampleKeyTables, unkeyedSampleTables, sampleKeyTypes, withSampleKeyTypes, decideUnkeyedSampleRows, sampleRowsDecider, anchorIdOf, rowIdOf, sampleGroupDigests, sampleRowIds, anchorRefusal, rowsThere, decideRefused, identityReader, proofOf, rowsToRemove, unkeyedRowsWarning, readInPartWarning, leftOutNote, keylessRerun, madeTableFacts };