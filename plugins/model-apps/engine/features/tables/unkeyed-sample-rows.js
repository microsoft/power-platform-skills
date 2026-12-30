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
// rows still to be added that bind to them. So a group of one row, which has the anchor alone, is never taken for present. Nothing is sent again. A row that states its own id keeps it, and is that
// row by it. There are no ids for a table that is not Standard (an insert into an elastic one can partly succeed), or where a fact they are made of could not be read: those rows are added as they were before.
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
const { sampleRowKeyAdvice, sampleRowKeyFinding, refusesSampleRows, sampleRowWrites } = require('../../contract/sample-row-key.js');
const { topoOrderEntities } = require('../../contract/_graph.js');
const { odataLit, odataFilterLiteral } = require('../../contract/odata.js');
const { requestClientOf, failureChain } = require('../../transport/dataverse-requests.js');
const { insertedThisRun, refusedThisRun, idText } = require('../../transport/insert-outcome.js');
const { BuildHalt } = require('../../transport/halt.js');
const { refusal } = require('../../support/refusal.js');
const { RETRY, retryPolicyFor } = require('../../transport/retry-policy.js');
const { foldedKeyAnswers, keyFoldOf, SAMPLE_DATA_MATCH_AMBIGUOUS } = require('./sample-key-answers.js');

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
  return { set: table.body.EntitySetName, id: table.body.PrimaryIdAttribute, ...(also === null ? {} : { definition: table.body }) };
}
// `facts`: with what the rows' ids and readsInPart take of the table too, right before the rows only: the look before the first write can come ahead of the
// table's create, so it stays the read it was.
async function rowsOf(provision, logical, facts = false) {
  const client = provision && requestClientOf(provision);
  const table = await tableOf(client, logical, facts ? 'MetadataId,TableType,Privileges' : null);
  if (table === null || table.unread) return table;
  const page = await client.get(`/${table.set}?$select=${table.id}&$count=true`, { headers: { Prefer: 'odata.maxpagesize=1' } });
  if (!ok(page) || !Array.isArray(page.body.value)) return { unread: { status: page && page.status } };
  const seen = page.body.value.length;
  const more = goesOn(page.body);
  const declared = page.body['@odata.count'];
  const count = Number.isSafeInteger(declared) && declared > seen ? declared : seen;
  if (count === 0 && (more || declared !== 0)) return { count, capped: false, unproven: true };
  return { count, capped: (more && count === seen) || count >= COUNT_LIMIT, ...(facts && count === 0 ? { table: { set: table.set, id: table.id, metadataId: table.definition.MetadataId, tableType: table.definition.TableType, privileges: table.definition.Privileges } } : {}) };
}

// ---- The rows that are there when an insert was refused as a duplicate -------------------------------------------------------------------------------------
/**
 * Which rows of a refused insert are in the table as it is now, by their ids alone: `{ there }`, one Boolean a row in their order, or `{ why }` when it cannot be told. The table's ids are
 * read, not the rows by theirs: it read as empty a moment ago, so what it has now is what one insert added, one page holds 5,000 of them, and 5,000 ids are longer than an address may be.
 *   GET /contoso_logs?$select=contoso_logid
 */
async function rowsThere(provision, { set, column, ids }) {
  const client = requestClientOf(provision);
  const seen = new Set();
  const unread = (why) => ({ why: `the table's rows could not be read again (${why})` });
  try {
    let page = await client.get(`/${set}?$select=${column}`);
    for (;;) {
      if (!ok(page) || !Array.isArray(page.body.value)) return unread(`HTTP ${page && page.status}`);
      for (const row of page.body.value) seen.add(lower(idText(row && row[column])));
      const there = ids.map((id) => id !== null && seen.has(id));
      if (there.every(Boolean) || !goesOn(page.body)) return { there };
      if (!page.body['@odata.nextLink']) return unread('the answer was only part of them');
      page = await client.getAbsolute(page.body['@odata.nextLink']);
    }
  } catch (thrown) {
    if (runEnded(thrown)) throw thrown;
    return unread(thrown && thrown.message);
  }
}
/** Whether an insert's refusal is the one of a row that is there already under the id it was sent with. */
const refusedAsDuplicate = ({ status, code }) => status === 412 && lower(code) === '0x80040237';
/** What rowsThere found of rows that another insert came before, when they are not known to be all there, in words. `missing`: the places of those not found; `shared`: the one
 * found under the id every spec's first row has says nothing of this spec, and any other found beside it states its own id; `table`: the sampleData key as written. */
function whatIsThere(e, table, { why, there, missing, shared }) {
  if (why) return `Whether all of them are there now cannot be told: ${why}.`;
  const found = shared ? `${e.schemaName} has a row under the id that a build gives the first sample row it adds there, whatever the spec, and nothing shows that it is this spec's.${others(there.length - missing.length - 1, there.length - 1)}`
    : `Read again, this account finds ${there.length - missing.length} of the ${there.length} sample rows in ${e.schemaName}, by the ids a build of this spec gives them.`;
  return !missing.length ? found : `${found} Not found: sampleData['${table}'] ${missing.slice(0, 10).map((i) => `[${i}]`).join(', ')}${missing.length > 10 ? ` and ${missing.length - 10} more` : ''}.`;
}
const others = (n, of) => (n === 0 ? '' : n < of ? ` ${n} of the other ${of} ${n === 1 ? 'is' : 'are'} there, by the ids the spec states for them.` : of === 1 ? ' The other sample row is there, by the id the spec states for it.' : ` The other ${of} sample rows are there, by the ids the spec states for them.`);
const cameFirst = (e) => `another build added sample rows to ${e.schemaName} first`;
// Rows without a key are added only to an empty table, so that is the one way to have them all.
const toHaveAll = (table) => `To have all of them added, ${table} has to be empty first: remove its rows, if nobody needs them, and run the same command again. A row of another table that refers to a removed one loses that link, or keeps it from being removed.`;
// Why the build stops for them: rows still to be added bind to them, those of table `of`, which may be their own. `table` the one (of the spec) that was left, `saw` what whatIsThere says of it.
const rowsNotThere = (of, table, saw) => `sample rows of ${of} have to be added, and they bind to sample rows of ${table.schemaName} that this build did not add: ${cameFirst(table)}. ${saw} A build binds rows only to a table's sample rows it knows to be all there, so no sample row of ${of} was added. `
  + `If the other build is still running, let it finish, then run the same command again. If that stops here too: ${toHaveAll(table.schemaName)} Or run it without --sample-data to leave the tables as they are.`;
/**
 * What becomes of table `e` when its insert was refused (`refused`, insert-outcome.js insertAnswer): its entry of decideUnkeyedSampleRows, 'there' with the rows' ids or 'left'; or null
 * when the step ends on the refusal as it is. A table of which rows still to be added bind to one that is not known to be there stops: the table itself here, another when its turn
 * comes (settleChildOfLeftRows). `keyless` is the table's entry of before, `rowIds` the ids its rows were sent with (sampleRowIds) and `waves` their order; `setOf` answers its entity set where that says none.
 */
async function decideRefused(provision, { e, spec, keyless, rowIds, refused, setOf, waves }) {
  if (!answeredRefusal(refused)) return null;
  const { column, ids, anchor, ofGroup } = rowIds;
  const set = (keyless.table && keyless.table.set) || await setOf().catch((thrown) => { if (runEnded(thrown)) throw thrown; return null; });
  if (!set) return null;
  const found = refusedAsDuplicate(refused) ? await rowsThere(provision, { set, column, ids }) : null;
  // A row under any of the ids says that somebody's rows are there. When the read shows none, the first row's is asked for by itself: its answer tells one this account may not read from one that is not there.
  // The duplicate can be another row of the group than the first, too, where somebody removed that one: an account shown not to read every row (`inPart`) cannot tell.
  const said = found && found.there && found.there.some(Boolean) ? { anchored: true }
    : await anchorRefusal(provision, { setOf: () => set, anchor: { column, id: ids[waves[0][0]] }, refused }) || (found && ids.length > 1 && keyless.inPart ? { unconfirmed: true } : null);
  if (!said) return null;
  const entry = { state: 'left', ...said, ...(keyless.problem ? { problem: keyless.problem } : {}) };
  if (!said.anchored || !found) return entry;
  const missing = (found.there || []).flatMap((is, i) => (is ? [] : [i]));
  const proved = Boolean(found.there) && ofGroup.some((i) => found.there[i]);
  const shared = Boolean(found.there) && found.there[anchor] === true && !proved;
  if (found.there && !missing.length && !shared) return { ...entry, state: 'there', ids };
  const saw = whatIsThere(e, keyOf(spec, lower(e.schemaName)) || e.schemaName, { ...found, missing, shared });
  if (missing.length ? missing.some((i) => !waves[0].includes(i)) : waves.length > 1) throw refusal(rowsNotThere(e.schemaName, e, saw), { code: 'SAMPLE_DATA_ROWS_NOT_THERE' });
  return { ...entry, saw, of: e };
}

// The texts the ids are the hashes of: a line that names the kind of id, then the organization's id, the table's MetadataId and its logical name, each on a line of its own, ids bare, all in
// lower case; for a row but the first, the group's digest and the row's place follow. Two versions of the plugin exclude each other only while both write the anchor alike, so it never changes
// (sample-rows-once.test.js holds the values). A change to the other makes a group of the version before not certain, never added twice.
const ANCHOR = 'model-apps/sample-rows/anchor/v1';
const ROW = 'model-apps/sample-rows/row/v1';
const sha256 = (text) => require('../../support/sha256.js').sha256Hex(text);
/** A version 8 UUID, the hash's first 16 bytes but for the version and variant bits, or null when a fact is no id. */
function hashedId(line, { organizationId, metadataId, table }, ...more) {
  const facts = [idText(organizationId), idText(metadataId)];
  if (facts.includes(null)) return null;
  const hex = sha256([line, ...facts, table, ...more].join('\n').toLowerCase());
  // See https://www.rfc-editor.org/rfc/rfc9562#name-uuid-version-8
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${((parseInt(hex[16], 16) & 3) | 8).toString(16)}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}
/** The primary id of the first keyless sample row of a table, the same for every spec. */
const anchorIdOf = (facts) => hashedId(ANCHOR, facts);
/** That of the row at `index` of the group whose digest is `group`. */
const rowIdOf = (facts, group, index) => hashedId(ROW, facts, group, index);
/**
 * A reader of the digest of a table's sample rows as the spec says them, by logical name: every row in order, its values with choices as the numbers they are sent as, its status reason with the state
 * and the value the spec declares for the label (sampleRowWrites), and each lookup by its name, the parent's table and place, and the digest of the parent's own group. The place alone would not say WHICH
 * parent: two specs with other parents and the same rows below them would give those rows one id, and each would take the other's for its own. For the same reason a group's digest holds the columns its
 * rows are found by: equal rows found by another column can be other rows of the table, once one was renamed. Nothing the service answered is in it, so every run of a spec makes the same one.
 * `bindsOf(e)` answers each row's binds (entity-provision.js parentBinds). Null for a group that cannot be read so: its own step says why.
 */
function sampleGroupDigests(spec, bindsOf) {
  const { stableStringify } = require('../../contract/phase-diff.js');
  const done = new Map();
  const digestOf = (logical) => {
    if (done.has(logical)) return done.get(logical);
    done.set(logical, 'own'); // what a row that binds to its own table finds here
    const e = spec.entities.find((x) => lower(x.schemaName) === logical);
    const records = sampleRecordsFor(spec, e);
    const binds = bindsOf(e);
    const { statusOf } = sampleRowWrites(spec, e, records);
    const rows = sampleRowsResolved(e, records, spec).map(({ $parent, $parents, ...values }, i) => ({ values, status: statusOf(i), binds: binds[i].map((b) => [b.navProperty, b.parentEntity, b.parentIndex, digestOf(b.parentEntity)]) }));
    const { column, ask = [] } = sampleRowKeyResolved(e, records, spec);
    done.set(logical, sha256(stableStringify({ foundBy: [column, ask], rows })));
    return done.get(logical);
  };
  // Nothing is kept of a failure: a table left at 'own' would no longer say which parent the next group's rows bind to.
  return (logical) => { try { return digestOf(logical); } catch { done.clear(); return null; } };
}
/**
 * The ids a table's keyless rows are sent with, put on the rows that state none (`records`, the group's): `{ column, ids, anchor, ofGroup }`, the ids in the rows' order and in lower case (null for one a row
 * states that is no id), the place of the one with the anchor, if any, and those of the rows with an id of this group alone; or null when the rows are sent as they are. `first` is the place of the first row sent, `table` what is known of the
 * table (`{ id, metadataId, tableType }`), `who` a reader of WhoAmI's answer (identityReader), asked last, and `digestOf` one of sampleGroupDigests.
 */
async function sampleRowIds({ logical, records, first, table, who, digestOf }) {
  const own = records.map(({ body }) => Object.keys(body).find((column) => lower(column) === lower(table.id)));
  if (table.tableType !== 'Standard' || !idText(table.metadataId) || own.every((column) => column !== undefined)) return null;
  const facts = { organizationId: (await who()).OrganizationId, metadataId: table.metadataId, table: logical };
  if (anchorIdOf(facts) === null) return null;
  const group = records.length > 1 ? digestOf(logical) : null;
  const ofGroup = [];
  const ids = records.map(({ body }, i) => {
    if (own[i] !== undefined) return idText(body[own[i]]) && lower(idText(body[own[i]]));
    if (i !== first && group === null) return null;
    if (i !== first) ofGroup.push(i);
    return (body[table.id] = i === first ? anchorIdOf(facts) : rowIdOf(facts, group, i));
  });
  return { column: table.id, ids, anchor: own[first] === undefined ? first : null, ofGroup };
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
/** A reader of who runs this and where, WhoAmI's answer: `known`'s (the build's sign-in check asked already), else one read of its own; {} when neither says. */
function identityReader(provision, known) {
  const ask = async () => {
    try { const who = known && await known(); if (who && idText(who.OrganizationId)) return who; } catch { /* the check has no answer to give: it is read here */ }
    try { const res = await requestClientOf(provision).get('/WhoAmI()'); return ok(res) ? res.body : {}; } catch (thrown) { if (runEnded(thrown)) throw thrown; return {}; }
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

// The ids of a keyed group's rows, in their order, when every one is in its table already: null when one is not (or there is no table).
// The lookup is the seeding step's own - `<key> eq '<value>' or ...`, read under the key's fold, one row to a sample row and two that could
// be it refused (sample-key-answers.js) - so what is called there here is what that step would have found. Asked a part at a time, since
// Dataverse takes a request line of 32 KB at most:
//   GET /contoso_entries?$select=contoso_entryid,contoso_name&$filter=contoso_name eq 'E1' or contoso_name eq 'E2'
const FILTER_LIMIT = 8000;
async function presentIds(provision, { e, logical, table: name }, records, spec, column) {
  const client = provision && requestClientOf(provision);
  const table = await tableOf(client, logical);
  if (table === null || table.unread) return table;
  const read = await lookUpRows(client, table, keyFoldOf({ matchOn: column, records: sampleRowsResolved(e, records, spec).map((body) => ({ body })) }, name));
  if (read.unread) return read;
  return read.ids.every((id) => typeof id === 'string' && id) ? read : null;
}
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

// `what` 'rows': a keyed group bound to rows left out, whose own rows could not be looked up.
function unread(table, failure, stage, what) {
  const why = whyUnread(failure, 'the answer was not a list of its rows');
  const read = what === 'rows' ? `the sample rows of ${table} are already there (${why}). They bind to rows without a key, so they can only be left as they are, and not added.`
    : `${table} already has rows (${why}). Its sample rows have no key, so adding them could add them a second time.`;
  return unreadHalt(`could not read whether ${read} ${written(stage, table)} `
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
 *   { state: 'there', ids, anchored } - another build's insert came first, and every row is there (rowsThere).
 * `problem` on one of the first three is that of rows a key other than their names tells apart (contract/sample-row-key.js), for the warning.
 * @param {object} call - `spec`; `provision` the reads; `seeded` the keyless inserts an earlier attempt of this invocation proved (their
 *   rows are there and their ids known, so the table is not asked about); `made(logical)` whether this run made the table; `prior` the
 *   answer of the look before the first write, when there was one; `stage` 'run' before the run's first write, 'rows' before a table's rows
 */
async function decideUnkeyedSampleRows(call) {
  const tables = sampleKeyTables(call.spec);
  const keyTypes = await sampleKeyTypes({ ...call, tables });
  const spec = withSampleKeyTypes(call.spec, keyTypes, { tables, stage: call.stage || 'rows' });
  const { decided, decide } = sampleRowsDecider({ ...call, spec, keyTypes });
  for (const e of topoOrderEntities(spec)) await decide(e);
  // For the run's own sample-data step, which is handed this Map as `prior`: it does not read a type again.
  if (keyTypes.types.size || keyTypes.unread.size) decided.keyTypes = keyTypes;
  return decided;
}

/** The same, one table at a time and parents first: `decide(e)` answers the table's entry, or undefined for one that has none, when its turn comes. */
function sampleRowsDecider({ spec, provision, seeded = null, made = () => false, prior = null, stage = 'rows', keyTypes = null, who = null }) {
  const decided = new Map();
  const tables = unkeyedSampleTables(spec);
  const unkeyed = new Map(tables.map((t) => [t.logical, t.table]));
  // Rows that a key other than their names tells apart carry their problem to the warning, with the type read of each undeclared key column that is no text one.
  const named = new Map(tables.filter((t) => t.problem.apart).map((t) => [t.logical, { problem: { ...t.problem, apart: t.problem.apart.map((k) => {
    const read = ((keyTypes && keyTypes.types.get(t.logical)) || {})[k.column];
    return read && read !== 'String' ? { ...k, read } : k;
  }) } }]));
  const bound = stage === 'run' ? bindingOf(spec, tables) : null;
  const decide = async (e) => {
    const logical = lower(e.schemaName);
    if (insertedThisRun(seeded, e.schemaName)) return undefined;
    const refused = refusedThisRun(seeded, e.schemaName); // in an earlier attempt: its rows are not sent again
    if (refused) { decided.set(logical, refused); return refused; }
    if (unkeyed.has(logical) && !(bound && !bound.has(logical))) await decideKeyless(logical, unkeyed.get(logical));
    await settleChildOfLeftRows({ e, spec, provision, decided, made, prior, stage });
    return decided.get(logical);
  };
  const decideKeyless = async (logical, table) => {
    const before = prior ? prior.get(logical) : undefined;
    const why = named.get(logical);
    if (made(logical)) { decided.set(logical, { state: 'add', ...why }); return; }
    if (before && before.state === 'left') { decided.set(logical, before); return; }
    let rows;
    try { rows = await rowsOf(provision, logical, who !== null); } catch (thrown) { rows = { unread: { thrown, status: thrown && thrown.statusCode } }; }
    if (rows && rows.unread && rows.unread.status === 403) { decided.set(logical, { state: 'left', count: 0, capped: false, refused: true, ...why }); return; }
    if (rows === null && stage === 'rows') throw unread(table, { status: 404 }, stage);
    if (rows && rows.unread) throw unread(table, rows.unread, stage);
    const { table: read, ...held } = rows || {};
    const add = () => ({ state: 'add', ...(read ? { table: read } : {}) });
    const entry = { ...(rows === null ? { state: 'new' } : rows.count === 0 && !rows.unproven ? add() : { state: 'left', ...held }), ...why };
    if (entry.table && await readsInPart(provision, entry.table, who)) entry.inPart = true;
    decided.set(logical, entry);
  };
  return { decided, decide };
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
async function settleChildOfLeftRows({ e, spec, provision, decided, made, prior, stage }) {
  const left = (logical) => (decided.get(logical) || {}).state === 'left';
  const logical = lower(e.schemaName);
  if (left(logical)) return;
  const records = sampleRecordsFor(spec, e);
  const bind = parentsOf(records).find((b) => left(lower(b.entity)));
  if (!bind) return;
  const before = prior ? prior.get(logical) : undefined;
  if (before && before.state === 'there') { decided.set(logical, before); return; }
  const { column } = sampleRowKeyResolved(e, records, spec);
  if (column && !made(logical)) {
    const table = keyOf(spec, logical) || e.schemaName;
    let there;
    try { there = await presentIds(provision, { e, logical, table }, records, spec, column); } catch (thrown) {
      if (thrown && thrown.code === SAMPLE_DATA_MATCH_AMBIGUOUS) throw thrown;
      throw unread(table, { thrown }, stage, 'rows');
    }
    if (there && there.unread) throw unread(table, there.unread, stage, 'rows');
    if (there) { decided.set(logical, { state: 'there', ids: there.ids, column }); return; }
  }
  const parent = spec.entities.find((p) => lower(p.schemaName) === lower(bind.entity));
  const raced = parentsOf(records).map((b) => decided.get(lower(b.entity))).find((d) => d && d.saw);
  if (raced) throw new BuildHalt(rowsNotThere(e.schemaName, raced.of, raced.saw), { phase: 'sample-data', code: 'SAMPLE_DATA_ROWS_NOT_THERE', recoverable: false, retry: RETRY.NEVER });
  throw new BuildHalt(`sample rows of ${e.schemaName} have to be added, and they bind to sample rows of ${parent.schemaName} that are not added: ${parent.schemaName} `
    + `${holds(decided.get(lower(bind.entity)))} and its sample rows have no key, so nothing says which row is the parent. ${written(stage, e.schemaName)} For ${parent.schemaName}: `
    + `${sampleRowKeyAdvice(parent, decided.get(lower(bind.entity)).problem)} Or run the command without --sample-data.`,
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

/** The warning for a table whose keyless rows are added (`state` 'add') or left out ('left'), or whose rows are all there ('there'), one line. */
function unkeyedRowsWarning(e, rows, decision) {
  if (decision.anchored && decision.state === 'there') {
    return `WARNING: another build added the ${rows} sample row(s) for ${e.schemaName} just before this one. All of them are there, so they count as added and this build did not add them again.\n`;
  }
  if (decision.state === 'there') {
    return `WARNING: the ${rows} sample row(s) for ${e.schemaName} are already there (found by ${decision.column}) and were left as they are: they bind to sample rows without a key, which this build cannot match.\n`;
  }
  if (decision.saw) return `WARNING: the ${rows} sample row(s) for ${e.schemaName} were not added: ${cameFirst(e)}. ${decision.saw} The table was left as it is. ${toHaveAll(e.schemaName)}\n`;
  if (decision.state === 'left') {
    return `WARNING: the ${rows} sample row(s) for ${e.schemaName} were not added: the table ${holds(decision)}, and sample rows without a key cannot be matched to them. ${sampleRowKeyAdvice(e, decision.problem)}\n`;
  }
  return `WARNING: the ${rows} sample row(s) for ${e.schemaName} have no key, so a later build cannot match them. ${sampleRowKeyAdvice(e, decision.problem)}\n`;
}
/** The second one, for a table that reads as empty to an account that does not read every row of it (`inPart`): its rows are added all the same. */
const readInPartWarning = (e) => `WARNING: ${e.schemaName} reads as empty, but this account may not read every row of it, so its sample rows may already be there and be added a second time. Check the table with an account that reads every row.\n`;
/** What the step's line says after its name when the rows are left out. */
const leftOutNote = (decision) => (decision.state === 'there' ? (decision.anchored ? 'already there: another build added them' : 'already there, left as they are') : decision.saw ? `not added: ${cameFirst(decision.of)}, and these are not known to be all there` : `not added: the table ${holds(decision)} and these rows have no key`);

module.exports = { runEnded, goesOn, tableOf, lookUpRows, sampleKeyTables, unkeyedSampleTables, sampleKeyTypes, withSampleKeyTypes, decideUnkeyedSampleRows, sampleRowsDecider, anchorIdOf, rowIdOf, sampleGroupDigests, sampleRowIds, anchorRefusal, rowsThere, decideRefused, identityReader, rowsToRemove, unkeyedRowsWarning, readInPartWarning, leftOutNote };