'use strict';
// Sample rows with no key a later build could find them by (sampleRowKey, contract/sample-row-key.js, problem 'unkeyed'): which tables'
// rows this run adds and which it leaves out. A row with no key cannot be matched to a row already there, so it is added only where
// nothing can be there to match: a table this run made, or one that one read answers is empty. A table that already has rows is left
// as it is, with a warning that says how to give the rows a key; everything else of the run goes on, and its exit code is a healthy run's.
//
// Decided twice, by one function. Before the run's first write (sdk-build's preflight, provision-entities before its solution step), so
// that a refusal leaves nothing half made; and again by provisionSampleData before its first insert, for a caller that made no such check
// and for a table that was missing at the first look and that this run then did not make itself. A table the first look read is not read
// again. Nothing is read for a spec whose sample rows all have a key.
//
// Two things are refused, before anything is written:
//   - a table whose rows could not be read: adding the rows could add them a second time, and leaving them out could leave a new table empty;
//   - rows that bind to a parent row that is left out: nothing says which of the rows there is that parent.
const { sampleRecordsFor, sampleRowKeyResolved } = require('../../contract/app-spec.js');
const { sampleRowKeyAdvice } = require('../../contract/sample-row-key.js');
const { topoOrderEntities } = require('../../contract/_graph.js');
const { odataLit } = require('../../contract/odata.js');
const { requestClientOf } = require('../../transport/dataverse-requests.js');
const { insertedThisRun } = require('../../transport/insert-outcome.js');
const { BuildHalt } = require('../../transport/halt.js');
const { RETRY, retryPolicyFor } = require('../../transport/retry-policy.js');

const lower = (name) => String(name).toLowerCase();

// The tables whose sample rows have no key, parents first: [{ e, table, logical, records }], `table` the sampleData key as written.
function unkeyedSampleTables(spec) {
  const found = [];
  for (const e of topoOrderEntities(spec)) {
    const records = sampleRecordsFor(spec, e);
    if (!records.length) continue;
    const { problem } = sampleRowKeyResolved(e, records, spec);
    if (!problem || problem.kind !== 'unkeyed') continue;
    const logical = lower(e.schemaName);
    found.push({ e, logical, records, table: Object.keys(spec.sampleData).find((k) => lower(k) === logical) || e.schemaName });
  }
  return found;
}

// How many rows a table has: null when there is no such table, else the count ("5000 or more" is `capped`). Two reads: the table's set and
// id column, then one page of one row that also asks for the count, which Dataverse answers up to 5000:
//   GET /EntityDefinitions(LogicalName='contoso_log')?$select=LogicalName,EntitySetName,PrimaryIdAttribute
//   GET /contoso_logs?$select=contoso_logid&$count=true          Prefer: odata.maxpagesize=1
//   -> { "@odata.count": 3, "value": [ { "contoso_logid": "<guid>" } ], "@odata.nextLink": "..." }
// The first is the narrow read the data model makes too: a broad one ahead of a localized create costs that table its other languages
// (entity-provision.js findExistingTable). { unread } is an answer that does not say; what a read throws is thrown.
// See https://learn.microsoft.com/power-apps/developer/data-platform/webapi/query/count-rows
const COUNT_LIMIT = 5000;
async function rowsOf(provision, logical) {
  const client = provision && requestClientOf(provision);
  if (!client || typeof client.get !== 'function') return { unread: { why: 'this host cannot read it' } };
  const ok = (res) => res && res.status >= 200 && res.status < 300 && res.body && typeof res.body === 'object';
  const table = await client.get(`/EntityDefinitions(LogicalName='${odataLit(logical)}')?$select=LogicalName,EntitySetName,PrimaryIdAttribute`);
  if (table && table.status === 404) return null;
  if (!ok(table) || !table.body.EntitySetName || !table.body.PrimaryIdAttribute) return { unread: { status: table && table.status } };
  const page = await client.get(`/${table.body.EntitySetName}?$select=${table.body.PrimaryIdAttribute}&$count=true`, { headers: { Prefer: 'odata.maxpagesize=1' } });
  if (!ok(page) || !Array.isArray(page.body.value)) return { unread: { status: page && page.status } };
  const seen = page.body.value.length;
  const goesOn = typeof page.body['@odata.nextLink'] === 'string';
  const declared = page.body['@odata.count'];
  // The count is the service's word and the rows are the proof: a table is empty only when both say so.
  const count = Number.isSafeInteger(declared) && declared > seen ? declared : seen;
  if (count === 0 && goesOn) return { unread: { status: page.status } }; // an empty page that is not the last says nothing
  return { count, capped: (goesOn && count === seen) || count >= COUNT_LIMIT };
}

const WRITTEN = { run: 'Nothing was written.', rows: 'No sample row was written.' };
const counted = ({ count, capped }) => `${count}${capped ? ' or more' : ''} row${count === 1 && !capped ? '' : 's'}`;

function unread(table, { thrown, status, why: said }, stage) {
  const why = thrown ? (thrown && thrown.message) || String(thrown) : said || (status >= 200 && status < 300 ? 'the answer was not a list of its rows' : `HTTP ${status}`);
  return new BuildHalt(`could not read whether ${table} already has rows (${why}). Its sample rows have no key, so adding them could add them a second time. ${WRITTEN[stage]} `
    + 'Run the command again once the environment answers, or run it without --sample-data.', {
    phase: 'sample-data', code: 'SAMPLE_DATA_STATE_UNREAD', recoverable: true,
    ...(thrown ? { cause: thrown, retry: retryPolicyFor(thrown) } : { retry: RETRY.SERVICE, retryText: why, ...(status ? { statusCode: status } : {}) }),
  });
}

/**
 * Which tables' keyless sample rows this run adds: a Map from a table's logical name to { state, ... }, for those tables only.
 *   { state: 'new' }                  - there is no such table yet: this run makes it, and provisionSampleData asks that it did;
 *   { state: 'add' }                  - made by this run, or read as empty;
 *   { state: 'left', count, capped }  - it has rows, so these are left out.
 * @param {object} call - `spec`; `provision` the reads; `seeded` the keyless inserts an earlier attempt of this invocation proved (their
 *   rows are there and their ids known, so the table is not asked about); `made(logical)` whether this run made the table; `prior` the
 *   answer of the look before the first write, when there was one; `stage` 'run' before the run's first write, 'rows' before the first row
 */
async function decideUnkeyedSampleRows({ spec, provision, seeded = null, made = () => false, prior = null, stage = 'rows' }) {
  const decided = new Map();
  for (const { e, logical, table } of unkeyedSampleTables(spec)) {
    if (insertedThisRun(seeded, e.schemaName)) continue;
    const before = prior ? prior.get(logical) : undefined;
    if (made(logical)) { decided.set(logical, { state: 'add' }); continue; }
    if (before && before.state !== 'new') { decided.set(logical, before); continue; }
    let rows;
    try { rows = await rowsOf(provision, logical); } catch (thrown) { throw unread(table, { thrown }, stage); }
    if (rows === null && stage === 'rows') throw unread(table, { status: 404 }, stage);
    if (rows && rows.unread) throw unread(table, rows.unread, stage);
    decided.set(logical, rows === null ? { state: 'new' } : rows.count === 0 ? { state: 'add' } : { state: 'left', ...rows });
  }
  refuseChildrenOfLeftRows(spec, decided, seeded, stage);
  return decided;
}

function refuseChildrenOfLeftRows(spec, decided, seeded, stage) {
  const left = (logical) => (decided.get(logical) || {}).state === 'left';
  if (![...decided.keys()].some(left)) return;
  for (const e of topoOrderEntities(spec)) {
    if (left(lower(e.schemaName)) || insertedThisRun(seeded, e.schemaName)) continue;
    for (const row of sampleRecordsFor(spec, e)) {
      for (const bind of [].concat((row && row.$parent) || [], (row && row.$parents) || [])) {
        if (!bind || !bind.entity || !left(lower(bind.entity))) continue;
        const parent = spec.entities.find((p) => lower(p.schemaName) === lower(bind.entity));
        throw new BuildHalt(`the sample rows of ${e.schemaName} bind to sample rows of ${parent.schemaName}, and those are not added: ${parent.schemaName} already has `
          + `${counted(decided.get(lower(bind.entity)))} and its sample rows have no key, so nothing says which row is the parent. ${WRITTEN[stage]} For ${parent.schemaName}: `
          + `${sampleRowKeyAdvice(parent)} Or run the command without --sample-data.`,
        { phase: 'sample-data', code: 'SAMPLE_DATA_PARENT_NOT_ADDED', recoverable: false, retry: RETRY.NEVER });
      }
    }
  }
}

/** The warning for a table whose keyless rows are added (`state` 'add') or left out ('left'), one line. */
function unkeyedRowsWarning(e, rows, decision) {
  if (decision.state === 'left') {
    return `WARNING: the ${rows} sample row(s) for ${e.schemaName} were not added: the table already has ${counted(decision)}, and sample rows without a key cannot be matched to them. ${sampleRowKeyAdvice(e)}\n`;
  }
  return `WARNING: the ${rows} sample row(s) for ${e.schemaName} have no key, so a later build cannot match them. ${sampleRowKeyAdvice(e)}\n`;
}
/** What the step's line says after its name when the rows are left out. */
const leftOutNote = (decision) => `not added: the table already has ${counted(decision)} and these rows have no key`;

module.exports = { unkeyedSampleTables, decideUnkeyedSampleRows, unkeyedRowsWarning, leftOutNote };