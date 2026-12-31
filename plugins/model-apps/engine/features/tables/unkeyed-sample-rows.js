'use strict';
// Sample rows with no key a later build could find them by (sampleRowKey, contract/sample-row-key.js, problem 'unkeyed'): which tables'
// rows this run adds and which it leaves out. A row with no key cannot be matched to a row already there, so it is added only where
// nothing can be there to match: a table this run made, or one that one read answers is empty. A table that already has rows is left
// as it is, with a warning that says how to give the rows a key; everything else of the run goes on, and its exit code is a healthy run's.
//
// A table is asked right before its own insert (provisionSampleData), so that rows another run added meanwhile are seen: two runs of
// one spec from two workspaces could otherwise both read the table as empty minutes before they add rows. What is left of that race is the
// moment between this read and the insert: Dataverse has no insert that is refused when a table has rows, so two runs that read it in the
// same moment still both add them. Only the tables whose rows other sample rows bind to, and keyless rows that bind to such, are asked
// before the run's first write too (sdk-build's preflight, provision-entities before its solution step), because rows to add that bind to
// rows left out are refused, and that refusal is to leave nothing half made; one of those that read as empty is asked again before its
// insert. A keyed group that look found there whole is not looked up again: that would cost every unchanged rebuild a request, so rows of
// it deleted between the two are said to be there, and the next run finds them missing. Nothing is read for a spec whose sample rows all have a key.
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
const { sampleRowKeyAdvice, sampleRowKeyFinding, refusesSampleRows } = require('../../contract/sample-row-key.js');
const { topoOrderEntities } = require('../../contract/_graph.js');
const { odataLit, odataFilterLiteral } = require('../../contract/odata.js');
const { requestClientOf, failureChain } = require('../../transport/dataverse-requests.js');
const { insertedThisRun } = require('../../transport/insert-outcome.js');
const { BuildHalt } = require('../../transport/halt.js');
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
async function rowsOf(provision, logical) {
  const client = provision && requestClientOf(provision);
  const table = await tableOf(client, logical);
  if (table === null || table.unread) return table;
  const page = await client.get(`/${table.set}?$select=${table.id}&$count=true`, { headers: { Prefer: 'odata.maxpagesize=1' } });
  if (!ok(page) || !Array.isArray(page.body.value)) return { unread: { status: page && page.status } };
  const seen = page.body.value.length;
  const more = goesOn(page.body);
  const declared = page.body['@odata.count'];
  const count = Number.isSafeInteger(declared) && declared > seen ? declared : seen;
  if (count === 0 && (more || declared !== 0)) return { count, capped: false, unproven: true };
  return { count, capped: (more && count === seen) || count >= COUNT_LIMIT };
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
const holds = ({ count, capped, unproven, refused }) => (refused ? 'may already have rows (this account is not allowed to read it, HTTP 403)' : unproven ? 'may already have rows (its answer does not show that it is empty)' : `already has ${count}${capped ? ' or more' : ''} row${count === 1 && !capped ? '' : 's'}`);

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
 *   { state: 'add' }                  - made by this run, or read as empty;
 *   { state: 'left', count, capped }  - it has rows, so these are left out (`unproven`: its answer did not show that it is empty;
 *                                       `refused`: the account may not read it);
 *   { state: 'there', ids, column }   - a keyed group bound to rows left out, whose every row is there already: left as it is.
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
function sampleRowsDecider({ spec, provision, seeded = null, made = () => false, prior = null, stage = 'rows', keyTypes = null }) {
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
    try { rows = await rowsOf(provision, logical); } catch (thrown) { rows = { unread: { thrown, status: thrown && thrown.statusCode } }; }
    if (rows && rows.unread && rows.unread.status === 403) { decided.set(logical, { state: 'left', count: 0, capped: false, refused: true, ...why }); return; }
    if (rows === null && stage === 'rows') throw unread(table, { status: 404 }, stage);
    if (rows && rows.unread) throw unread(table, rows.unread, stage);
    decided.set(logical, { ...(rows === null ? { state: 'new' } : rows.count === 0 && !rows.unproven ? { state: 'add' } : { state: 'left', ...rows }), ...why });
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
 */
function rowsToRemove({ spec, table, written, decided }) {
  const tables = topoOrderEntities(spec).map((e) => ({ name: e.schemaName, logical: lower(e.schemaName), records: sampleRecordsFor(spec, e) })).filter((t) => t.records.length)
    .map((t) => ({ ...t, parents: parentsOf(t.records).map((b) => lower(b.entity)) }));
  const at = tables.findIndex((t) => t.logical === table);
  const keyless = new Set(unkeyedSampleTables(spec).map((t) => t.logical));
  const byThisRun = (t) => !['left', 'there'].includes(((decided && decided.get(t.logical)) || {}).state);
  const there = tables.filter((t, i) => (i < at || (i === at && written > 0)) && byThisRun(t));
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
  if (decision.state === 'there') {
    return `WARNING: the ${rows} sample row(s) for ${e.schemaName} are already there (found by ${decision.column}) and were left as they are: they bind to sample rows without a key, which this build cannot match.\n`;
  }
  if (decision.state === 'left') {
    return `WARNING: the ${rows} sample row(s) for ${e.schemaName} were not added: the table ${holds(decision)}, and sample rows without a key cannot be matched to them. ${sampleRowKeyAdvice(e, decision.problem)}\n`;
  }
  return `WARNING: the ${rows} sample row(s) for ${e.schemaName} have no key, so a later build cannot match them. ${sampleRowKeyAdvice(e, decision.problem)}\n`;
}
/** What the step's line says after its name when the rows are left out. */
const leftOutNote = (decision) => (decision.state === 'there' ? 'already there, left as they are' : `not added: the table ${holds(decision)} and these rows have no key`);

module.exports = { runEnded, goesOn, tableOf, lookUpRows, sampleKeyTables, unkeyedSampleTables, sampleKeyTypes, withSampleKeyTypes, decideUnkeyedSampleRows, sampleRowsDecider, rowsToRemove, unkeyedRowsWarning, leftOutNote };