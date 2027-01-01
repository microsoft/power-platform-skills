'use strict';
// What the two parts of the sample rows without a key, and below them, share (unkeyed-sample-rows.js, keyed-sample-rows.js): the reads of a table and of its rows by their key, what an answer that
// does not say is, in words, and which refusal of an insert is a duplicate's. It decides nothing of what is added.
const { sampleRecordsFor, sampleRowsResolved } = require('../../contract/app-spec.js');
const { topoOrderEntities } = require('../../contract/_graph.js');
const { sampleRowKeyToDeclare } = require('../../contract/sample-row-key.js');
const { odataLit, odataFilterLiteral } = require('../../contract/odata.js');
const { requestClientOf, failureChain, answerFailure } = require('../../transport/dataverse-requests.js');
const { BuildHalt } = require('../../transport/halt.js');
const { RETRY, retryPolicyFor } = require('../../transport/retry-policy.js');
const { foldedKeyAnswers, keyFoldOf } = require('./sample-key-answers.js');

const lower = (name) => String(name).toLowerCase();
const keyOf = (spec, logical) => Object.keys(spec.sampleData).find((k) => lower(k) === logical); // the sampleData key as the author wrote it

// Whether what a read threw is this run's own end, on the own data of the failure and of those under it: Node's abort, a lease or task that was
// cancelled, or the HTTP client's word for it (`... Request failed: The request was cancelled`). It is let through as it is: the run is over.
const CANCEL_CODES = ['ABORT_ERR', 'CANCELLED', 'task-cancelled', 'lease-cancelled'];
const runEnded = (thrown) => failureChain(thrown).some((l) => CANCEL_CODES.includes(l.code) || (typeof l.message === 'string' && /The request was cancel+ed$/.test(l.message)));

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

// Whether a table is there, by the list of tables filtered to its name (lower case), and by nothing else: a table Dataverse does not have is 200 with no row (live),
//   GET /EntityDefinitions?$select=LogicalName&$filter=LogicalName eq 'contoso_item'   ->   { "value": [] }
// and only that whole, empty list is the proof that it is not there. A 404 of its definition is none: a gateway gives one too, and which of them is the platform's word
// for a missing table only its message says, in the environment's base language.
const tableListPath = (logical) => `/EntityDefinitions?$select=LogicalName&$filter=LogicalName eq ${odataFilterLiteral(logical)}`;
// { absent: true }, { row } of the table, or {} for an answer that says neither.
function listedTable(answer, logical) {
  if (!ok(answer) || answer.status !== 200 || !Array.isArray(answer.body.value) || goesOn(answer.body)) return {};
  const [row, ...more] = answer.body.value;
  if (row === undefined) return { absent: true };
  return !more.length && row && lower(row.LogicalName) === logical ? { row } : {};
}

const ownFacts = (table) => ({ set: table.set, id: table.id, metadataId: table.metadataId, tableType: table.definition.TableType });

// The ids of a keyed group's rows, in their order, when every one is in its table already: `{ ids, own }`, `ids` null when one is not, `found` each row's or undefined (see lookUpRows for `named`), and `own` what was read of the table (ownFacts); null when there is no table.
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
  return { ...read, ids: read.ids.every((id) => typeof id === 'string' && id) ? read.ids : null, found: read.ids, own };
}

// Each row's id by that lookup, in their order: undefined for one that is not there - or whose answer does not say its id, and then `named` is false: whether every
// row of the answer says its id and its key. The hosted plan of the sample rows
// (build/live-data-plan.js) asks it of every keyed group, through a client that throws for a page it cannot call whole.
async function lookUpRows(client, table, keyFold) {
  const { column } = keyFold;
  const view = foldedKeyAnswers(() => keyFold)(client);
  const values = [...keyFold.byValue.keys()];
  const ids = new Map();
  let named = true;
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
      for (const row of page.body.value) {
        ids.set(String(row[column]), row[table.id]);
        named = named && typeof row[table.id] === 'string' && row[table.id] !== '' && ![undefined, null, ''].includes(row[column]);
      }
      const next = page.body['@odata.nextLink'];
      if (!next) break;
      page = await view.getAbsolute(next);
    }
  }
  return { ids: keyFold.valueOfRow.map((value) => ids.get(value)), named };
}

const written = (stage, table) => (stage === 'run' ? 'Nothing was written.' : `No sample row of ${table} was written.`);

// Why a read was no answer, in words, and the stop it is.
const whyUnread = ({ thrown, status, why }, otherwise) => (thrown ? (thrown && thrown.message) || String(thrown) : why || (status >= 200 && status < 300 ? otherwise : `HTTP ${status}`));
// What helps after such a read: a right this account does not have is not there on the next run either.
const readAgain = ({ thrown, status }) => ((status || (thrown && thrown.statusCode)) === 403 ? 'This account is not allowed to read that: run the command with one that is' : 'Run the command again once the environment answers');
function unreadHalt(message, { thrown, status }, why) {
  return new BuildHalt(message, {
    phase: 'sample-data', code: 'SAMPLE_DATA_STATE_UNREAD', recoverable: true,
    ...(thrown ? { cause: thrown, retry: retryPolicyFor(thrown) } : { retry: RETRY.SERVICE, retryText: why, ...(status ? { statusCode: status } : {}) }),
  });
}

// `what` 'rows': a keyed group bound to rows left out, whose own rows could not be looked up; 'parents': rows that `below`'s, still to be added, bind to.
function unread(table, failure, stage, what, below = table, ownIds = false) {
  const why = whyUnread(failure, 'the answer was not a list of its rows');
  const read = what === 'rows' ? `the sample rows of ${table} are already there (${why}). They bind to ${ownIds ? 'rows known only by the ids they state' : 'rows without a key'}, so they can only be left as they are, and not added.`
    : what === 'parents' ? `the sample rows of ${table} are the ones this spec's other rows bind to (${why}).`
    : `${table} already has rows (${why}). ${ownIds ? 'Its sample rows are added only while it is empty.' : 'Its sample rows have no key, so adding them could add them a second time.'}`;
  return unreadHalt(`could not read whether ${read} ${written(stage, below)} `
    + `${readAgain(failure)}, or run it without --sample-data.`, failure, why);
}

/**
 * Whether an insert's refusal can be the one of a row that is there already under the id it was sent with. Live-verified for CreateMultiple:
 *   412 { "error": { "code": "0x80040237", "message": "A record with matching key values already exists." } }
 *   400 { "error": { "code": "0x80073002", "message": "Sql error: ... a duplicate value for an attribute with a unique constraint. ... Sql Number: 2627" } }     in the first insert after a column was added
 * Neither names the row, and either can be another rule's, so what is there is always read. The second is SQL's own word for any unique constraint
 * (https://learn.microsoft.com/sql/relational-databases/errors-events/mssqlserver-2627-database-engine-error; 2601 is a unique index's, which an alternate key is): without a row under one of the ids it is not taken for a duplicate.
 */
const refusedAsDuplicate = (refused) => (refused.status === 412 && lower(refused.code) === '0x80040237') || toldBySql(refused);
const toldBySql = ({ status, code, sqlNumber }) => status === 400 && lower(code) === '0x80073002' && sqlNumber === '2627';
/** Whether the answer to a read by id says that the row is there and this account may not read it: 403 with this code. A row that is not there answers 404, and any other 403 is the table's, whatever the id. */
const isHiddenRow = (row) => Boolean(row) && row.status === 403 && lower((answerFailure(row) || {}).code) === '0x80048306';

/** Whether an insert was answered with a refusal: not one after which it may have run (408, 425, a 5xx, or an earlier send that was not answered), nor the service's limits (429). */
const answeredRefusal = (refused) => Boolean(refused) && refused.earlierAmbiguous === false && refused.status >= 400 && refused.status < 500 && ![408, 425, 429].includes(refused.status);

/**
 * The tables whose sample rows have to go before those of table `e` are added anew, in the order in which they can be removed: those whose rows bind to them, through another table too, then `e`. Left there, such rows keep
 * no link to the new ones, and to an account that is not shown them they look as if they had to be added again.
 */
function tablesToEmpty(spec, e) {
  const gone = new Set([lower(e.schemaName)]);
  const order = topoOrderEntities(spec); // parents first
  for (const child of order) if (parentsOf(sampleRecordsFor(spec, child)).some((b) => gone.has(lower(b.entity)))) gone.add(lower(child.schemaName));
  return order.filter((x) => gone.has(lower(x.schemaName))).map((x) => x.schemaName).reverse();
}
// Rows without a key are added only to an empty table, so that is the one way to have them all.
const toHaveAll = (spec, e) => `To have all of them added, ${e.schemaName} has to be empty first: remove the rows of ${tablesToEmpty(spec, e).join(', then of ')}, if nobody needs them, with an account that reads every row, and run the same command again. A row of any other table that refers to a removed one loses that link, which no build sets again, or keeps it from being removed.`;
// What a stop at rows that are there, or may be, says after what it found: first what adds nothing, then how to have all of them. It names no key they do not have: with one, all of them would be added again.
const leaveOrEmpty = (spec, e, problem) => `Run it without --sample-data to leave the tables as they are. ${[sampleRowKeyToDeclare(e, problem), toHaveAll(spec, e)].filter(Boolean).join(' ')}`;

const parentsOf = (records) => records.flatMap((row) => [].concat((row && row.$parent) || [], (row && row.$parents) || [])).filter((b) => b && b.entity);

module.exports = { keyOf, runEnded, goesOn, ok, tableOf, tableListPath, listedTable, ownFacts, presentIds, lookUpRows, written, whyUnread, readAgain, unreadHalt, unread, refusedAsDuplicate, toldBySql, isHiddenRow, answeredRefusal, tablesToEmpty, toHaveAll, leaveOrEmpty, parentsOf };
