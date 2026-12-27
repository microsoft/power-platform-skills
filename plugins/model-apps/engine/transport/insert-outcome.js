'use strict';

const { refusal } = require('./retry-policy.js');
const { unansweredCreateOf, createProvedUnsent } = require('./unanswered-create.js');
const { HTTP_SEND_HISTORY } = require('./http-client.js');
const { isServiceProtectionRefusal } = require('./answer-evidence.js');

// A bulk insert of sample rows (the SDK's CreateMultiple, through seedRecordGraph) is one transaction that carries no identity of its rows:
// the service cannot tell a second copy of it from the first, so a row with no key a re-run can match it by (chooseMatchOn in
// entity-provision.js) is written again by every insert that runs. So an insert is sent again ONLY on proof that the earlier one did not
// run - never because its failure is one a retry usually rides out. The SDK raises a failed insert as its ConnectionError:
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
// How an insert that may have run ended, for the maker's words - `{ status }`, `{ timedOut }`, `{ idsMissing }`, `{ unread }` - or null when
// the failure is not the insert's (`sent`: the seeder's view saw the insert leave, which makes any failure after it the insert's), or proves
// it did not run.
function bulkInsertOutcomeUnknown(error, { sent = false } = {}) {
  if (idsMissing(error)) return { idsMissing: true };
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
// Whether `got` holds one valid id per row of the insert, none a repeat of one this step already holds (`seen`, added to). The SDK checks
// only how many entries came back, so `{ "Ids": [null, null] }` reaches here as a success that proves nothing about which rows were written.
function validIds(got, rows, seen) {
  if (!Array.isArray(got) || got.length !== rows) return false;
  const ids = got.map(usableId);
  if (ids.some((id) => id === null || seen.has(id)) || new Set(ids).size !== ids.length) return false;
  for (const id of ids) seen.add(id);
  return true;
}
// Whether a KEYED group's `got` holds a usable id for each of its rows. The SDK hands back the ids of the rows it found by the key and of the
// rows it inserted alike, one per row (a repeat is two rows with one key value, so repeats are allowed); a found row's id is the service's
// own, so every one must be usable. With no counting view (`loose`: a test double's SDK, whose ids are its own) only an id that names
// nothing - none, empty, all zeros - is refused.
function keyedIds(got, rows, loose) {
  const named = (id) => (loose ? typeof id === 'string' && id !== '' && !EMPTY_ID.test(id) : usableId(id) !== null);
  return Array.isArray(got) && got.length === rows && got.every(named);
}

// What the next build does: it adds the sample rows of a table without a key only while that table is empty - so it leaves out this one's when
// the insert ran, and those of the tables this build already inserted (`seeded`, named), whose rows are there whatever became of this one.
function rerunWords(seeded, table) {
  const own = String(table).toLowerCase();
  const done = seeded ? [...seeded.done.keys()].map((k) => JSON.parse(k)).filter(([env, t]) => env === seeded.environment && t !== own).map(([, t]) => t) : [];
  const also = done.length ? ` (this build already added those of ${done.join(', ')})` : '';
  return `The next build with --sample-data adds sample rows that have no key only to a table that is empty, and leaves a table that has rows as it is${also}. `
    + 'To have it add them all, first remove the sample rows already there.';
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
function sampleInsertUnknown(error, unanswered, { table, matchOn, names, earlier, seeded }) {
  const how = unanswered.idsMissing ? 'the answer did not carry a valid id for every row'
    : unanswered.unread ? 'no answer could be read'
      : unanswered.status ? `HTTP ${unanswered.status}` : unanswered.timedOut ? 'the request timed out' : 'the connection was reset';
  const shown = names.filter(Boolean).slice(0, 10).map((n) => `'${n}'`);
  const more = names.length > shown.length ? ` and ${names.length - shown.length} more` : '';
  const look = shown.length ? `look for the rows named ${shown.join(', ')}${more}` : 'count its rows';
  const parts = earlierWords(earlier, table);
  const after = matchOn ? `A re-run finds this table's rows by ${matchOn} and inserts only the ones that are missing.` : 'These rows have no key a re-run can match them by.';
  return refusal(`The insert of ${names.length} sample row(s) for ${table} got no answer that says whether it ran (${how}), so some or all of them may already be in the ${table} table${parts}. `
    + `It was not sent again. Open the ${table} table in the environment and ${look}. ${after} ${rerunWords(seeded, table)}`, { code: SAMPLE_DATA_OUTCOME_UNKNOWN, ...(error ? { cause: error } : {}) });
}
// The words of a keyless step that stops after an earlier insert of it ran (a self-referencing table inserts in waves): those rows are written.
function sampleInsertPartial(error, { table, earlier, seeded }) {
  return refusal(`The sample rows for ${table} were inserted in parts, and a part after the first failed (${error && error.message ? error.message : error}). The ${earlier} row(s) of the earlier parts `
    + `are in the ${table} table, and they have no key a re-run can match them by, so the build stops here. ${rerunWords(seeded, table)}`, { code: SAMPLE_DATA_OUTCOME_UNKNOWN, cause: error });
}

// The keyless sample inserts this invocation of the build PROVED ran (a valid id came back for every row), kept by the process that owns the
// build's whole-run retry (build-model-app.js `seededSamples`, handed to every attempt as `{ done, environment }`): that retry runs every phase
// again, and a keyless insert sent again writes a second copy. Keyed by environment and table; the value reads the ids the attempt that
// inserted them made, which a later table's rows bind to. It lives as long as the invocation, so a fresh build is not changed by it.
const seededKey = (seeded, table) => JSON.stringify([seeded.environment, String(table).toLowerCase()]);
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
// insert's). A keyless group (no `matchOn`) is proved only by a valid id for each of its rows; once every row is in, it is kept in `seeded`
// with `ids` (a reader of the ids the step made) so a later run of the phases in this invocation does not insert it again.
function sampleInsertStep(seeder, { table, matchOn, rowNames, bulkSends = () => null, seeded = null, ids = null }) {
  let inserted = 0;
  const earlier = { wrote: 0, found: 0, resolved: 0 };
  const seen = new Set();
  async function insert(seedGroup, options, indexes) {
    const names = indexes.map((i) => rowNames[i]);
    const before = bulkSends();
    let out;
    try {
      out = await seeder.seedRecordGraph([seedGroup], options);
    } catch (err) {
      const after = bulkSends();
      const unanswered = bulkInsertOutcomeUnknown(err, { sent: before !== null && after !== null && after > before });
      if (unanswered) throw sampleInsertUnknown(err, unanswered, { table, matchOn, names, earlier, seeded });
      // This insert proved not to have run, but an earlier one of a keyless step did: a re-run would write those rows again.
      if (!matchOn && inserted > 0) throw sampleInsertPartial(err, { table, earlier: inserted, seeded });
      throw err;
    }
    const got = isObject(out) && isObject(out.createdIds) ? out.createdIds[String(table).toLowerCase()] : undefined;
    // `sent`: true or false when the counting view saw whether this call sent an insert; null when there is no view. A keyed call that sent
    // one is not done without a usable id for each row either - a child would bind to no row - and stops on the same words, whose re-run by
    // the key is safe.
    const after = bulkSends();
    const sent = before !== null && after !== null ? after > before : null;
    const proved = matchOn ? sent === false || keyedIds(got, indexes.length, sent === null) : validIds(got, indexes.length, seen);
    if (!proved) throw sampleInsertUnknown(null, { idsMissing: true }, { table, matchOn, names, earlier, seeded });
    inserted += indexes.length;
    earlier[!matchOn ? 'wrote' : sent === false ? 'found' : 'resolved'] += indexes.length;
    if (inserted >= rowNames.length && !matchOn && seeded && ids) seeded.done.set(seededKey(seeded, table), ids);
    return out;
  }
  return { insert };
}

module.exports = { sampleInsertStep, insertedThisRun, reuseSeededThisRun, bulkInsertOutcomeUnknown, isBulkInsertUrl, SAMPLE_DATA_OUTCOME_UNKNOWN };
