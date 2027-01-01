'use strict';

const { refusal } = require('./retry-policy.js');
const { unansweredCreateOf, createProvedUnsent } = require('./unanswered-create.js');
const { HTTP_SEND_HISTORY } = require('./http-client.js');
const { isServiceProtectionRefusal } = require('./answer-evidence.js');

// A bulk insert of sample rows (the SDK's CreateMultiple, through seedRecordGraph) is one transaction. The service tells a second copy of it from the first
// only where its rows carry ids of their own (features/tables/unkeyed-sample-rows.js), which not every insert has: a row with no key a
// re-run can match it by (chooseMatchOn in entity-provision.js) is else written again by every insert that runs. So an insert is sent again ONLY on proof that the
// earlier one did not run - never because its failure is one a retry usually rides out, and never because its rows have ids. The SDK raises a failed insert as its ConnectionError:
//   HTTP 504 from https://<org>/api/data/v9.0/contoso_things/Microsoft.Dynamics.CRM.CreateMultiple: Gateway Timeout          statusCode 504
//   HTTP 500 from https://<org>/api/data/v9.0/contoso_things/Microsoft.Dynamics.CRM.CreateMultiple: SQL timeout expired.     statusCode 500
//   Transport failure reaching https://<org>/api/data/v9.0/contoso_things/Microsoft.Dynamics.CRM.CreateMultiple: Request failed: socket hang up
//                                                                                                                            statusCode 0
// and an answer of 200 that does not carry one id per row as its own InvalidArgument error, raised after the POST (vendored seedRecordGraph):
//   CreateMultiple on 'contoso_thing' returned 0 id(s) for 2 row(s)
// Proof that the insert did not run (provedNotRun) is, for a failure of the insert's own URL, only one of:
//   - a status-0 failure POSITIVELY recognised as one before the request could leave, or one the transport proved it never dispatched
//     (unanswered-create.js createProvedUnsent). A status-0 failure it does not recognise - a 200 whose body was cut off or was too large to
//     read, a failure the transport could not name - is not proof: the request may have left;
//   - the service protection limits' 429 after sends each refused that way (no earlier send ambiguous, http-client.js HTTP_SEND_HISTORY);
//   - any other 4xx but 408 and 425: the service answered a refusal, and the action rolls its whole transaction back.
// Everything else - a 500 (a SQL timeout, 0x80044151, is one, and a code the build's retry otherwise rides out), a gateway's 502/503/504,
// a reset or a timeout once the request could have left, a 200 without a valid id for every row - may have written every row. It is final
// (a refusal, which the build's own retry never runs again), and the maker checks. A failure of any other request (the entity set read,
// the match query) comes before the insert is sent, so it keeps the ordinary rules.
// Nothing outside this run remembers such an insert: a later build asks the table instead, and adds rows with no key only while it is
// empty (features/tables/unkeyed-sample-rows.js), so the stop says so.
// See https://learn.microsoft.com/power-apps/developer/data-platform/bulk-operations
const BULK_CREATE_URL = /\/(?:Microsoft\.Dynamics\.CRM\.)?CreateMultiple\/?(?:[?#]|$)/i;
const IDS_MISSING = /CreateMultiple on '[^']*' returned \d+ id\(s\) for \d+ row\(s\)/;
const isBulkInsertUrl = (url) => typeof url === 'string' && BULK_CREATE_URL.test(url);
const isObject = (v) => v !== null && typeof v === 'object';
const failedAtBulkInsert = (error) => isObject(error) && isBulkInsertUrl(error.url);
const idsMissing = (error) => isObject(error) && IDS_MISSING.test(String(error.message || ''));
function provedNotRun(error) {
  if (!failedAtBulkInsert(error) || typeof error.statusCode !== 'number') return false;
  const status = error.statusCode;
  if (status === 0) return createProvedUnsent(error);
  if (status === 429) {
    const history = isObject(error.cause) ? error.cause[HTTP_SEND_HISTORY] : null;
    return isServiceProtectionRefusal({ statusCode: 429, body: error.cause }) && Boolean(history) && history.earlierAmbiguous === false;
  }
  return status >= 400 && status < 500 && status !== 408 && status !== 425;
}
// How an insert that may have run ended, for the maker's words - `{ status }`, `{ timedOut }`, `{ idsMissing }`, `{ unread }`, or `{ earlier }`: this
// answer is a refusal, but an earlier send of the same rows was not answered (`earlierAmbiguous`), so it says nothing of that one - or null when
// the failure is not the insert's (`sent`: the seeder's view saw the insert leave, which makes any failure after it the insert's), or proves
// it did not run.
function bulkInsertOutcomeUnknown(error, { sent = false, earlierAmbiguous = false } = {}) {
  if (idsMissing(error)) return { idsMissing: true };
  if (earlierAmbiguous) return { earlier: true };
  if (!failedAtBulkInsert(error) && !sent) return null;
  if (provedNotRun(error)) return null;
  const unanswered = unansweredCreateOf(error);
  if (unanswered) return unanswered;
  if (isObject(error) && typeof error.statusCode === 'number' && error.statusCode > 0) return { status: error.statusCode };
  return { unread: true };
}
const SAMPLE_DATA_OUTCOME_UNKNOWN = 'SAMPLE_DATA_OUTCOME_UNKNOWN';

// A Dataverse row id, as the SDK hands back the CreateMultiple answer's `Ids`: a GUID, 8-4-4-4-12 hex digits - but not the empty GUID
// (Guid.Empty, all zeros), which has the shape and names no row.
// See https://learn.microsoft.com/power-apps/developer/data-platform/webapi/reference/createmultiple
const ROW_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMPTY_ID = /^0{8}-0{4}-0{4}-0{4}-0{12}$/;
const usableId = (id) => (typeof id === 'string' && ROW_ID.test(id) && !EMPTY_ID.test(id) ? id.toLowerCase() : null);
// An id with the one pair of braces a GUID may be written in taken off: `{0f8fad5b-d9cb-469f-a165-70867728950e}` is the same id without them, as the SDK
// reads it. Anything else - one brace, a pair inside another - is left as it is, and is then no id.
// See https://learn.microsoft.com/dotnet/api/system.guid.tostring (format B)
const unbraced = (id) => (typeof id === 'string' ? id.replace(/^\{([^{}]*)\}$/, '$1') : id);
// The id a read states, without braces and in its own case, or null for one that is no usable id.
const idText = (id) => (usableId(unbraced(id)) === null ? null : unbraced(id));
// The ids a CreateMultiple answered, as the service sent them, read once as own data (dataverse-requests.js inspect) before the SDK or a caller
// takes one: `{ "Ids": ["<guid>", null, ...] }` -> a list of its entries, a hole or a getter's entry `undefined`; null when there is no such list.
// See https://learn.microsoft.com/power-apps/developer/data-platform/webapi/reference/createmultiple
function insertedIds(res) {
  const { inspect, isList, answerBody } = require('./dataverse-requests.js');
  const ids = inspect(Object(answerBody(res)), 'Ids');
  const count = ids.kind === 'data' && isList(ids.value) ? inspect(ids.value, 'length').value : null;
  return Number.isInteger(count) ? Array.from({ length: count }, (_, i) => inspect(ids.value, String(i)).value) : null;
}
// What the service answered an insert, read from the answer as it came, for whoever judges a refusal: its status, its code, and whether an earlier send of the same
// request may have run (http-client.js HTTP_SEND_HISTORY, on the body of an answer that is not a success), undefined when nothing says. The SDK hands on none of them for a 412.
// `sqlNumber` only where the message ends as the service ends it, with its own three numbers: `... CRM ErrorCode: -2147012606 Sql ErrorCode: -2146232060 Sql Number: 2627`. The text in front of them can quote a row's value, and so
// any number. A deadlock victim is told by the same ending (answer-evidence.js DEADLOCK_TRAILER, which has to stand alone, and governed-answer.js VICTIM_TRAILER).
const SQL_ENDING = /(?:^|\s)CRM ErrorCode: -?\d+ Sql ErrorCode: -?\d+ Sql Number: (\d+)\s*$/;
// `rows`, where keyed-sample-rows.js sent an insert again with fewer rows: the indexes of those the refused one held.
function insertAnswer(res) {
  const { answerStatus, answerBody, answerFailure } = require('./dataverse-requests.js');
  const history = (answerBody(res) || {})[HTTP_SEND_HISTORY];
  const { code, message } = answerFailure(res) || {};
  const [, sqlNumber] = (typeof message === 'string' && SQL_ENDING.exec(message)) || [];
  return { status: answerStatus(res), code, earlierAmbiguous: history ? history.earlierAmbiguous : undefined, ...(sqlNumber ? { sqlNumber } : {}), ...(res.rows ? { rows: res.rows } : {}) };
}
// Joins the ids an insert handed back (`got`, one per row of it, in order) to the rows at `indexes`: answers the step's map of ids and their rows with
// this insert's added, or null when one id is not proved to be its row's - and then none of them is. Each must be usable, and:
//   - by row: rows with one key value (`keyOf(index)`, as the SDK compares it; null for a row with none) may share an id, and may each have their
//     own - both are rows of that key. No two other rows share one, across the step's inserts too (`held`: id -> row);
//   - by evidence, when the seeder's view heard the service (`heard`): a row whose key the lookup found (`heard.found`, key -> what the row it
//     chose states) has an id that row states; every other row was inserted, and has the next id of the insert's own answer (`heard.ids`) - or
//     the id a row with its key took there, as the SDK sends rows with one key value once - and the answer names no more. With nothing sent,
//     every row must have been found.
// See `foldedKeyAnswers` (features/tables/sample-key-answers.js) and the vendored seedRecordGraph.
function joinIds(got, indexes, { keyOf, heard, sent, held }) {
  if (!Array.isArray(got) || got.length !== indexes.length) return null;
  const joined = new Map(held);
  const inserted = new Set();
  const raw = (sent && heard && heard.ids) || [];
  for (let i = 0; i < indexes.length; i += 1) {
    const id = usableId(got[i]);
    const key = keyOf(indexes[i]);
    const row = key === null ? `row ${indexes[i]}` : `key ${key}`;
    if (id === null || (joined.has(id) && joined.get(id) !== row)) return null;
    joined.set(id, row);
    if (!heard) continue;
    const found = key === null ? undefined : heard.found.get(key);
    if (found) {
      // The SDK hands on a found row's id without the braces the lookup answered it in.
      if (!found.some((stated) => usableId(unbraced(stated)) === id)) return null;
    } else if (!inserted.has(id)) {
      if (usableId(raw[inserted.size]) !== id) return null;
      inserted.add(id);
    }
  }
  return heard && raw.length !== inserted.size ? null : joined;
}

// The other tables whose keyless rows this build already inserted.
function addedElsewhere(seeded, table) {
  const own = String(table).toLowerCase();
  return seeded ? [...seeded.done.keys()].map((k) => JSON.parse(k)).filter(([env, t]) => env === seeded.environment && t !== own).map(([, t]) => t) : [];
}
// What the next build does: it adds the sample rows of a table without a key only while that table is empty - so it leaves out this one's when
// the insert ran, and those of the tables this build already inserted (`seeded`, named), whose rows are there whatever became of this one.
function rerunWords(seeded, table, ownIds = false) {
  const done = addedElsewhere(seeded, table);
  const also = done.length ? ` (this build already added those of ${done.join(', ')})` : '';
  return `The next build with --sample-data adds sample rows that ${ownIds ? 'state their own ids' : 'have no key'} only to a table that is empty, and leaves a table that has rows as it is${also}. `
    + 'To have it add them all, first remove the sample rows already there.';
}

// What the same command does when it is run again after the insert of a table's keyless rows that may have run (unkeyed-sample-rows.js), and when rows have to be removed. `rerun`: `total`, how many
// rows the spec gives the table; `unprotected`, that they went out without ids, so nothing refuses a second copy of them (a table that is not Standard); `known`, whether that build can tell by their ids that they are this spec's (ownRowsThere); `parents`, the tables of the keyless rows they bind to.
function keylessRerunWords(seeded, table, { total, known, parents, unprotected }) {
  const done = addedElsewhere(seeded, table);
  if (unprotected) return `Do not run the same command again at once: if this insert still arrives, the rows would be there twice. Wait some minutes, then look whether they are in the ${table} table. If they are, leave --sample-data out from now on. If they are not, run the same command again.`;
  return `Run the same command again first. If the ${table} table is empty then, that build adds its ${total} sample row(s)`
    + `${parents.length ? `, unless it cannot tell whether the sample rows of ${parents.join(', ')} that they bind to are this spec's: then it stops` : ''}. `
    + (known ? `If all ${total} are there, it leaves them as they are, and finds them by the ids they were sent with where rows of another table still have to be added below them. If only some of them are there, or only other rows, it adds none to ${table}, so some can still be missing`
      : `If the table has rows, it adds none to it, since it cannot tell whether they are this spec's`)
    + `, and stops only if rows of another table still have to be added below them. ${done.length ? `The rows this build already added to ${done.join(', ')} stay as they are. ` : ''}`
    + 'Remove rows only if that build stops because of them, or leaves out rows you need: then remove the sample rows of the table it names, if nobody needs them, and run the command once more. '
    + 'A row of any other table that refers to a removed one loses that link, which no build sets again, or keeps it from being removed.';
}

// What the earlier inserts of this step (a self-referencing table's earlier waves) did, `{ wrote, found, resolved }` row counts, in the
// maker's words: `wrote` only for rows this run proved it created (a keyless wave, every id back), `found` for rows a keyed wave found by
// its key and sent no insert for, and `resolved` for a keyed wave that sent one, which hands back found and inserted rows alike.
function earlierWords({ wrote = 0, found = 0, resolved = 0 } = {}, table) {
  const did = [wrote && `wrote ${wrote} row(s), which are there too`, found && `found ${found} row(s) of ${table} already there`,
    resolved && `found or wrote ${resolved} row(s) of it, which are there`].filter(Boolean);
  return did.length ? ` (an earlier part of this insert ${did.join('; it ')})` : '';
}
// The maker's words for an insert that may have run, and how to check. `names` are the rows' primary names as the spec gives them; `earlier`
// what the earlier inserts of this step did (earlierWords).
function sampleInsertUnknown(error, unanswered, { table, matchOn, names, earlier, seeded, rerun }) {
  const how = unanswered.earlier ? 'it was refused, but an earlier send of it was not answered' : unanswered.idsMissing ? 'the answer did not carry a valid id for every row'
    : unanswered.unread ? 'no answer could be read'
      : unanswered.status ? `HTTP ${unanswered.status}` : unanswered.timedOut ? 'the request timed out' : 'the connection was reset';
  const shown = names.filter(Boolean).slice(0, 10).map((n) => `'${n}'`);
  const more = names.length > shown.length ? ` and ${names.length - shown.length} more` : '';
  const look = shown.length ? `look for the rows named ${shown.join(', ')}${more}` : 'count its rows';
  const parts = earlierWords(earlier, table);
  const next = matchOn ? `Open the ${table} table in the environment and ${look}. A re-run finds this table's rows by ${matchOn} and inserts only the ones that are missing. ${rerunWords(seeded, table)}`
    : `${keylessRerunWords(seeded, table, rerun())}${shown.length ? ` The rows of this insert are named ${shown.join(', ')}${more}.` : ''}`;
  return refusal(`The insert of ${names.length} sample row(s) for ${table} got no answer that says whether it ran (${how}), so some or all of them may already be in the ${table} table${parts}. `
    + `It was not sent again. ${next}`, { code: SAMPLE_DATA_OUTCOME_UNKNOWN, ...(error ? { cause: error } : {}) });
}
// The codes of a 412 that is a row's: one with the same primary id, or the same value of an alternate key.
const ROW_IS_THERE = ['0x80040237', '0x80060892'];
// The words of an insert that was answered 412: the service undid it whole, so nothing of it was written. The SDK hands on neither the status nor the address of a 412, so its error alone reads as an answer that never came. Said only where no
// earlier send was left open (`refused`, insertAnswer), and with ways that end green: a row can be there under an id the App Spec states and have another key, which no lookup by the key finds (keyed-sample-rows.js); of any other nothing is known.
// `rows`: those the refused request held; `there`: how many others of this insert the lookup found.
function sampleInsertRefused(error, { code }, { table, matchOn, earlier, rows, there }) {
  const one = rows.length === 1;
  const own = matchOn ? rows.filter((row) => Object.keys(row).some((column) => column.toLowerCase() === `${table.toLowerCase()}id`)).map((row) => `'${row[matchOn.toLowerCase()]}'`) : [];
  const why = ROW_IS_THERE.includes(String(code).toLowerCase()) ? `: a row that is there has the id or a key of ${one ? 'it' : 'one of them'}` : '';
  const others = there ? ` ${there} other sample row${there === 1 ? ' is' : 's are'} there already.` : '';
  const next = own.length ? `The App Spec states ${own.length === 1 ? 'an id' : 'ids'} for ${own.slice(0, 10).join(', ')}${own.length > 10 ? ` and ${own.length - 10} more` : ''}, so the row in the way may be ${own.length === 1 ? 'the one with that id' : 'one with such an id'}. `
    + `A build looks for rows by their ${matchOn} only. If this account does not read every row of ${table}, run the same command with one that does. `
    + `If the row has another ${matchOn}, give it the one in the App Spec. Or write the one it has now into the App Spec, unless another sample row has that: in its sample row, and in every $parent.match and $parents match that names it. Then run the same command again, with an account that reads every row. `
    + 'Until then it stops here again. Or run it without --sample-data.'
    : `${why ? 'Nothing shows which row that is. ' : ''}If another build is adding the same rows, let it finish, then run the same command again. If it stops here again, run it without --sample-data.`;
  return refusal(`Dataverse refused the ${one ? 'sample row' : `${rows.length} sample rows`} this build sent for ${table} (HTTP 412${code ? `, ${code}` : ''})${why}. ${one ? 'It was not' : `None of these ${rows.length} was`} added${earlierWords(earlier, table)}.${others} ${next}`, { code: SAMPLE_DATA_OUTCOME_UNKNOWN, cause: error });
}
// The rows of one insert at `indexes` that its refused request held: those the answer names (`answer.rows`, keyed-sample-rows.js), else all but the ones the lookup `found`. The SDK sends rows with one key value once. And how many others are there.
function refusedOf(indexes, { answer, found }, keyOf) {
  const distinct = indexes.filter((i, at) => keyOf(i) === null || indexes.findIndex((other) => keyOf(other) === keyOf(i)) === at);
  const sent = distinct.filter((i) => (answer.rows ? answer.rows.includes(i) : keyOf(i) === null || !found.has(keyOf(i))));
  return { sent, there: distinct.length - sent.length };
}
// The words of a step that sent no insert - the lookup found its rows - and was not answered with an id of its own for each: this call wrote nothing.
function sampleRowsNotIdentified({ table, matchOn, names, earlier, seeded }) {
  const shown = names.filter(Boolean).slice(0, 10).map((n) => `'${n}'`).join(', ');
  return refusal(`Nothing was inserted for ${names.length} sample row(s) of ${table}: they were looked up by ${matchOn}, and the answer did not carry a valid id of its own for every row${earlierWords(earlier, table)}. `
    + `The build stops here, because a row that refers to one of them could be bound to another. Open the ${table} table in the environment and check its rows${shown ? ` ${shown}` : ''}. `
    + `A re-run looks them up by ${matchOn} again. ${rerunWords(seeded, table)}`, { code: SAMPLE_DATA_OUTCOME_UNKNOWN });
}
// The words of a keyless step that stops after an earlier insert of it ran (a self-referencing table inserts in waves): those rows are written.
function sampleInsertPartial(error, { table, earlier, seeded, rerun }) {
  return refusal(`The sample rows for ${table} were inserted in parts, and a part after the first failed (${error && error.message ? error.message : error}). The ${earlier} row(s) of the earlier parts `
    + `are in the ${table} table, and ${rerun().ownIds ? 'a re-run does not look for rows by the ids they state' : 'they have no key a re-run can match them by'}, so the build stops here. ${rerunWords(seeded, table, rerun().ownIds)}`, { code: SAMPLE_DATA_OUTCOME_UNKNOWN, cause: error });
}

// The keyless sample inserts this invocation of the build PROVED ran (a valid id came back for every row), kept by the process that owns the
// build's whole-run retry (build-model-app.js `seededSamples`, handed to every attempt as `{ done, environment }`): that retry runs every phase
// again, and a keyless insert sent again writes a second copy. Keyed by environment and table; the value reads the ids the attempt that
// inserted them made, which a later table's rows bind to. It lives as long as the invocation, so a fresh build is not changed by it.
const seededKey = (seeded, table) => JSON.stringify([seeded.environment, String(table).toLowerCase()]);
// The keyless inserts of this invocation the service refused because rows were there, or may be (unkeyed-sample-rows.js decideRefused): what was then decided of the table. It is no proved
// insert, so it is kept beside those, on the same Map: a later attempt leaves the rows out by it, and neither reads the table nor sends them again.
const REFUSED = Symbol('refusedSampleInserts');
function keepRefusedInsert(seeded, table, decision) {
  if (!seeded) return;
  if (!Object.hasOwn(seeded.done, REFUSED)) Object.defineProperty(seeded.done, REFUSED, { value: new Map() });
  seeded.done[REFUSED].set(seededKey(seeded, table), decision);
}
const refusedThisRun = (seeded, table) => (seeded && Object.hasOwn(seeded.done, REFUSED) ? seeded.done[REFUSED].get(seededKey(seeded, table)) : undefined);
/** The tables whose rows of an earlier or another build this invocation found and went on below (keyed-sample-rows.js keepOnce), by logical name: a set of the invocation's own, on the same Map. */
const FOUND = Symbol('foundSampleTables');
function foundTables(seeded) {
  if (!seeded) return new Set();
  if (!Object.hasOwn(seeded.done, FOUND)) Object.defineProperty(seeded.done, FOUND, { value: new Set() });
  return seeded.done[FOUND];
}
/** Whether an earlier attempt of this invocation proved it inserted `table`'s keyless rows. */
const insertedThisRun = (seeded, table) => Boolean(seeded) && seeded.done.has(seededKey(seeded, table));
function reuseSeededThisRun(seeded, { table, label, runner, createdIds, records }) {
  const ids = seeded && seeded.done.get(seededKey(seeded, table));
  if (!ids) return false;
  createdIds[String(table).toLowerCase()] = records[table] = ids();
  runner.skip('sample-data', `${label} (already inserted by an earlier run of this build, which then stopped on a later step and ran again: not inserted again)`);
  return true;
}

// One sample-data step's inserts of one table: `insert(seedGroup, options, indexes)` sends one bulk insert (the SDK's seedRecordGraph); a
// self-referencing table sends one per wave, and the waves split its rows, so the step has ended once every row was inserted. `bulkSends()`
// is how many inserts the seeder's counting view has seen leave (null when there is no view: the failure itself then says whether it is the
// insert's), and `heard()` what that view heard of the insert being made, `{ ids, found }` (joinIds; null when there is no view: the seeder's
// own return is then all there is to check). `keyOf(index)` is a row's key value, for a group with a `matchOn`. A keyless group is proved only by a
// valid id for each of its rows, none a repeat; once every row is in, it is kept in `seeded` with `ids` (a reader of the ids the step made) so a
// later run of the phases in this invocation does not insert it again. `late(error, inserted)` answers the stop of a refused insert whose wait for a new lookup ran out
// (features/tables/new-metadata-lag.js), or null. `rerun()` says of a keyless group what a stop's words take of it: keylessRerunWords, and `ownIds`, whether every row states its own id.
function sampleInsertStep(seeder, { table, matchOn, rowNames, late = () => null, bulkSends = () => null, heard = () => null, keyOf = () => null, seeded = null, ids = null, rerun = () => ({ total: rowNames.length, known: false, parents: [] }) }) {
  let inserted = 0;
  const earlier = { wrote: 0, found: 0, resolved: 0 };
  let held = new Map();
  async function insert(seedGroup, options, indexes) {
    const names = indexes.map((i) => rowNames[i]);
    const before = bulkSends();
    let out;
    try {
      out = await seeder.seedRecordGraph([seedGroup], options);
    } catch (err) {
      const after = bulkSends();
      const { answer } = heard() || {};
      const refused = answer && answer.status === 412 && answer.earlierAmbiguous === false;
      const unanswered = refused ? null : bulkInsertOutcomeUnknown(err, { sent: before !== null && after !== null && after > before, earlierAmbiguous: !matchOn && Boolean(answer) && answer.earlierAmbiguous === true });
      if (unanswered) throw sampleInsertUnknown(err, unanswered, { table, matchOn, names, earlier, seeded, rerun });
      // This insert proved not to have run, but an earlier one of a keyless step did: a re-run would write those rows again.
      const waited = late(err, inserted);
      if (waited) throw waited;
      if (!matchOn && inserted > 0) throw sampleInsertPartial(err, { table, earlier: inserted, seeded, rerun });
      if (refused) {
        const { sent, there } = refusedOf(indexes, heard(), matchOn ? keyOf : () => null);
        throw sampleInsertRefused(err, answer, { table, matchOn, earlier, there, rows: sent.map((i) => seedGroup.records[indexes.indexOf(i)].body) });
      }
      throw err;
    }
    const got = isObject(out) && isObject(out.createdIds) ? out.createdIds[String(table).toLowerCase()] : undefined;
    // `sent`: true or false when the counting view saw whether this call sent an insert; null when there is no view. A call is not done without
    // the right id for each row, keyed or not, sent or not - a child would bind to no row, or to another one. Nothing of it is handed on: it
    // stops on the same words, whose re-run by the key is safe.
    const after = bulkSends();
    const sent = before !== null && after !== null ? after > before : null;
    const joined = joinIds(got, indexes, { keyOf: matchOn ? keyOf : () => null, heard: heard(), sent, held });
    if (!joined && sent === false && matchOn) throw sampleRowsNotIdentified({ table, matchOn, names, earlier, seeded });
    if (!joined) throw sampleInsertUnknown(null, { idsMissing: true }, { table, matchOn, names, earlier, seeded, rerun });
    held = joined;
    inserted += indexes.length;
    earlier[!matchOn ? 'wrote' : sent === false ? 'found' : 'resolved'] += indexes.length;
    if (inserted >= rowNames.length && !matchOn && seeded && ids) seeded.done.set(seededKey(seeded, table), ids);
    return out;
  }
  return { insert };
}

// ---- The id a metadata create is answered with --------------------------------------------------------------------------------------------------------
// The create of a table, a column, a Customer column or a relationship names what it made in its own answer, by its MetadataId, in a header and,
// where it has one, the body; a Customer column's action states the column's id in its body only:
//   204  OData-EntityId: https://contoso.crm.dynamics.com/api/data/v9.0/EntityDefinitions(LogicalName='contoso_ticket')/Attributes(<guid>)
//   200  { "AttributeId": "<guid>", "RelationshipIds": ["<guid>", "<guid>"] }
// The SDK takes the first it finds, accepts the empty GUID and answers a Customer column with no id at all, so the answer is judged
// here as it came, once, as own data, before the SDK reads it: `{ id }` (lower case) when every place that states an id states the same GUID, in
// braces or not, for the kind of thing created, else `{ fault }`, in the maker's words.
// See https://learn.microsoft.com/power-apps/developer/data-platform/webapi/create-update-entity-definitions-using-web-api
// See https://learn.microsoft.com/power-apps/developer/data-platform/webapi/reference/createcustomerrelationships
// A Customer column's header, if one is ever sent, may name one of the two relationships the action makes too: only one that names a column is held to it.
const CREATED_IN = Object.freeze({ table: 'EntityDefinitions', column: 'Attributes', customer: 'Attributes', relationship: 'RelationshipDefinitions', choice: 'GlobalOptionSetDefinitions' });
// What an address names, when its last key is one of the set `set`'s: `{ id }`, the text of its key, or `{ name }`, the name that is its key; null for
// any other address. Every spelling that is an address of the same thing is read: absolute or relative, the set's name in any case, percent-encoded,
// with `MetadataId=` before the id, and cast to the type of the thing, after the key or before it:
//   https://contoso.crm.dynamics.com/api/data/v9.2/EntityDefinitions(<table id>)/Attributes(<column id>)/Microsoft.Dynamics.CRM.IntegerAttributeMetadata
//   EntityDefinitions(LogicalName='contoso_ticket')/Attributes(LogicalName='contoso_size')
// See https://docs.oasis-open.org/odata/odata/v4.01/odata-v4.01-part2-url-conventions.html (4.3 addressing entities, 4.11 addressing derived types)
// See https://learn.microsoft.com/power-apps/developer/data-platform/webapi/retrieve-metadata-name-metadataid
const CAST = '(?:/[A-Za-z_]\\w*(?:\\.\\w+)+)?';
const ADDRESS = new RegExp(`(?:^|/)([A-Za-z_]\\w*)${CAST}\\(\\s*(?:(\\w+)\\s*=\\s*)?('(?:[^']|'')*'|[^()']*?)\\s*\\)${CAST}/?$`);
function namedAt(value, set) {
  if (typeof value !== 'string') return null;
  let path = value.trim().split(/[?#]/)[0];
  try { path = decodeURIComponent(path); } catch { /* a malformed escape: read as written */ }
  const at = ADDRESS.exec(path);
  if (!at || at[1].toLowerCase() !== set.toLowerCase()) return null;
  const text = at[3].startsWith("'") ? at[3].slice(1, -1).replace(/''/g, "'") : at[3];
  return at[2] === undefined || /^metadataid$/i.test(at[2]) ? { id: text } : /^(?:logicalname|schemaname|name)$/i.test(at[2]) ? { name: text } : null;
}
// `name` is the created thing's own name: an address by a name states no id, and has to state that one.
function createdIdentity(answer, family, name, places) {
  const { inspect, ABSENT, isList, isRecord, snapshotOwn } = require('./dataverse-requests.js');
  const { headers, body } = snapshotOwn(answer, ['headers', 'body']);
  const customer = family === 'customer';
  const stated = [];
  const named = (key) => typeof key === 'string' && /^(?:odata-entityid|location)$/i.test(key);
  for (const value of places || (isRecord(headers) ? Reflect.ownKeys(headers).filter(named).map((key) => inspect(headers, key).value) : [])) {
    const at = namedAt(value, CREATED_IN[family]);
    if (at && at.name !== undefined && at.name.toLowerCase() !== String(name).toLowerCase()) return { fault: `it states the name of another thing (${at.name})` };
    if (at ? at.name === undefined : !customer) stated.push(at ? at.id : null);
  }
  const own = isRecord(body) ? inspect(body, customer ? 'AttributeId' : 'MetadataId') : ABSENT;
  if (own !== ABSENT) stated.push(own.value);
  if (!stated.length || (customer && own === ABSENT)) return { fault: 'it states no id', none: !stated.length };
  const ids = stated.map((id) => usableId(unbraced(id)));
  if (ids.includes(null)) return { fault: 'it states an id that is not one' };
  if (ids.some((id) => id !== ids[0])) return { fault: 'it states two different ids' };
  const others = customer ? inspect(body, 'RelationshipIds') : ABSENT;
  const count = others.kind === 'data' && isList(others.value) ? inspect(others.value, 'length').value : 0;
  const relationships = Array.from({ length: count }, (_, i) => usableId(unbraced(inspect(others.value, String(i)).value)));
  return relationships.includes(ids[0]) ? { fault: 'the id it states for the column is the id of one of its relationships' } : { id: ids[0] };
}
// The same of one part of a change set's answer (change-set-answer.js `made`) that created the column `name`; `part` is undefined when the answer has
// none for it. A part that states no id at all answers `{}`, not a fault: no capture shows that the service names a column in each part, and the read of
// the table's columns that follows every change set can name it (lost-table-read-back.js confirmCommitted). One that states an id is held to it.
function partIdentity(part, name) {
  if (!part) return { fault: 'it has no part for it' };
  const said = createdIdentity({ body: part.stated === undefined ? null : { MetadataId: part.stated } }, 'column', name, part.places);
  return said.none ? {} : said;
}
// Takes `id`, as something read back states it, for `intent` ('table:<logical>', 'column:<table>.<column>', 'relationship:<schema>', the last
// case-sensitive as its key is) in the invocation's ledger (write-outcome.js takeId): answers null, or the stop of one that does not hold. `lead`
// says what was read, and why.
function takeRead(claims, id, intent, lead, original) {
  const { settledStop, takeId } = require('./write-outcome.js');
  const clash = claims instanceof Map ? takeId(claims, id, intent) : null;
  if (!clash) return null;
  const why = clash.owner ? `is the one already found for ${clash.owner}` : `is not the one already found for it (${clash.had})`;
  return settledStop(refusal(`${lead}, and the id it reads back with (${id.toLowerCase()}) ${why}, so it is not used and the create is not sent again in this run`, { cause: original }), { createFailure: original }, claims);
}
// A thing found by its name, as a later attempt of a run finds what an earlier one made: the id the same read states (`stated`: a metadata read always
// answers it, asked for or not) is taken as any other, and the stop of one that does not hold is thrown. A read that states none decides nothing, nor does one whose id is not one -
// unless this run has an id for the thing, which such a read contradicts.
// See https://learn.microsoft.com/power-apps/developer/data-platform/webapi/query-metadata-web-api ("The MetadataId property value is always returned.")
function takeFound(claims, stated, intent) {
  if (stated === undefined || !(claims instanceof Map)) return;
  const { takeId } = require('./write-outcome.js');
  const id = idText(stated);
  if (id === null && !takeId(claims, String(stated), intent, true)) return;
  const stop = takeRead(claims, id === null ? String(stated) : id, intent, `${intent.replace(':', ' ')} was found by its name`);
  if (stop) throw stop;
}
// The answer the SDK is handed once its id is checked. The SDK takes the `MetadataId` of the body, else the FIRST id in brackets of the OData-EntityId
// header (vendor/cds-maker-sdk.core.cjs, `/\(([0-9a-fA-F-]{36})\)/`) - and a column's header names its table before it:
//   OData-EntityId: https://contoso.crm.dynamics.com/api/data/v9.2/EntityDefinitions(<table id>)/Attributes(<column id>)
// so left as it is, the SDK reports the table's id as the column's and binds the column's renderer to it. An answer the SDK would read another id
// from, or none, is handed on as a copy whose header names the checked id alone; any other is handed on as it came. A Customer column's id is in the
// body only, which the SDK reads itself.
const SDK_HEADER_ID = /\(([0-9a-fA-F-]{36})\)/;
function namedForSdk(answer, family, id) {
  const { snapshotOwn, ownString, isRecord } = require('./dataverse-requests.js');
  const { headers, body } = snapshotOwn(answer, ['headers', 'body']);
  if (family === 'customer' || (isRecord(body) && ownString(body, 'MetadataId') !== undefined)) return answer;
  const entries = isRecord(headers) ? Object.entries(headers) : [];
  const read = entries.filter(([name]) => name.toLowerCase() === 'odata-entityid').map(([, value]) => SDK_HEADER_ID.exec(String(value))).find(Boolean);
  if (read && read[1].toLowerCase() === id) return answer;
  return { ...answer, headers: { ...Object.fromEntries(entries.filter(([name]) => name.toLowerCase() !== 'odata-entityid')), 'odata-entityid': `/${CREATED_IN[family]}(${id})` } };
}
// The tap one such create is sent with (transport/sdk-session.js `hearing`): it judges the answer of the call's first write, when it is a success, the
// moment it arrives - before the SDK goes on with it - and `taken(id)` says why it cannot be this thing's, or null. Once the answer is refused, `halted()`
// answers the error every later request of the call is refused with, unsent: a table's create goes on to read the table by that id and to set its
// name column's level. `said()`: what was judged, or null when no answer of the call was heard as a success.
function openIdentityTap(family, name, taken) {
  const { WRITE_TAP, answerStatus } = require('./dataverse-requests.js');
  let bound = false, writes = 0, said = null, heard;
  const judge = (answer) => {
    const status = answerStatus(answer);
    if (!(status >= 200 && status < 300)) return;
    // Heard beside the SDK's own reading of the answer, so nothing may be thrown from here: what cannot be read names nothing.
    try { said = createdIdentity(answer, family, name); } catch { said = { fault: 'it could not be read' }; }
    heard = answer;
    const clash = said.id ? taken(said.id) : null;
    if (clash) said = { fault: clash };
  };
  const dispatch = () => {
    writes += 1;
    return writes === 1 ? (kind, answer) => { if (kind === 'res') judge(answer); } : () => {};
  };
  dispatch.halted = () => (said && said.fault ? new Error(`the answer to the create names no usable id (${said.fault}), so nothing more of it is sent`) : null);
  // Only the answer that was judged, and only one that names the thing: any other goes to the SDK as it came.
  dispatch.answer = (answer) => (said && said.id && answer === heard ? namedForSdk(answer, family, said.id) : answer);
  const bind = () => (bound ? null : ((bound = true), dispatch));
  return { tap: Object.freeze({ [WRITE_TAP]: bind }), said: () => said };
}
// Makes one metadata create, `send(...tap)`, and answers what the SDK answered once the create's own answer names what it made (openIdentityTap) and
// no other create of this invocation was given that id. The id is taken for `intent`
// ('column:contoso_ticket.contoso_size') in the invocation's ledger (write-outcome.js takeId), and a later attempt is held to it. Otherwise the create ran and what it made is not known, and another attempt of this invocation cannot settle that: the build
// stops as it does on a create whose answer was uncertain (settledStop), whatever the SDK made of the answer - it can throw on it. Any other failure
// is thrown as it is. `afterRerun`: what a re-run does not finish of it, for the stop's words. A facade with no request port of the engine's (a test double) hands over no answer to hear, so its create is made as it is; an
// engine session that does not bind the tap is not trusted without it.
async function acknowledgedCreate(sdk, { family, target, intent, claims, afterRerun = '' }, send) {
  const { REQUEST_PORT } = require('./dataverse-requests.js');
  if (sdk[REQUEST_PORT] === undefined) return send();
  const { settledStop, takeId } = require('./write-outcome.js');
  const { tap, said } = openIdentityTap(family, intent.slice(intent.lastIndexOf(/^c/.test(intent) ? '.' : ':') + 1), (id) => {
    const clash = takeId(claims, id, intent, true);
    return clash && (clash.owner ? `it states the id of another thing this run made or found (${clash.owner})` : `it states another id than the one this run already has for it (${clash.had})`);
  });
  let value;
  let failure = null;
  try { value = await send(tap); } catch (error) { failure = { error }; }
  const answer = said() || (failure ? {} : { fault: 'it was not seen' });
  if (answer.fault) {
    throw settledStop(refusal(`the create of ${target} was answered as done, but the answer does not name what it made (${answer.fault}), so the build stops here, uses nothing of it and does not send the create again in this run. `
      + `Run the build again: it looks for it by name before it creates anything${afterRerun}`, failure ? { cause: failure.error } : {}), failure ? { createFailure: failure.error } : {}, claims);
  }
  if (failure) throw failure.error;
  takeId(claims, answer.id, intent);
  return value;
}

// The id of a global choice the SDK answered as made, or found by its name: the columns of the spec are bound to it by that id, so it is taken in the
// ledger, and used, only when it is one and no other thing's. Else the build stops before any column is made: `/GlobalOptionSetDefinitions(<id>)` of
// the empty GUID binds a column to no choice, and with no id at all the column would get a list of its own. The SDK's own answer is judged, not the
// create's: it looks the choice up by its name before the create, and again after one it could not read. A facade with no request port is a test double.
function choiceId(sdk, name, id, claims) {
  const { REQUEST_PORT } = require('./dataverse-requests.js');
  if (sdk[REQUEST_PORT] === undefined) return id;
  const { settledStop, takeId } = require('./write-outcome.js');
  const own = usableId(unbraced(id));
  const clash = own ? takeId(claims, own, `choice:${String(name).toLowerCase()}`) : null;
  if (own && !clash) return id;
  const why = !own ? 'the answer states no usable id for it' : clash.owner ? `the answer states the id of another thing this run made or found (${clash.owner})` : `the answer states another id than the one this run already has for it (${clash.had})`;
  throw settledStop(refusal(`global choice ${name} was created or found by its name, but ${why}, so no column is bound to it and the build stops here. `
    + 'Check the choice in Maker, then run the build again: it looks for it by name before it creates anything'), {}, claims);
}

module.exports = { choiceId, sampleInsertStep, insertedIds, insertAnswer, insertedThisRun, keepRefusedInsert, refusedThisRun, foundTables, acknowledgedCreate, createdIdentity, partIdentity, idText, takeRead, takeFound, reuseSeededThisRun, bulkInsertOutcomeUnknown, isBulkInsertUrl, SAMPLE_DATA_OUTCOME_UNKNOWN };
