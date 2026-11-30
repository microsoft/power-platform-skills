'use strict';

const path = require('node:path');
const { RETRY, refusal, unansweredCreateOf } = require('./retry-policy.js');
const { sha256 } = require('./hash.js');
const { BuildHalt } = require('./build-halt.js');
const { HTTP_SEND_HISTORY } = require('../../engine/transport/http-client.js');
const { isServiceProtectionRefusal } = require('../../engine/transport/answer-evidence.js');

// A bulk insert of sample rows (the SDK's CreateMultiple, through seedRecordGraph) is one transaction that carries no identity of its rows:
// the service cannot tell a second copy of it from the first, so a row with no key a re-run can match it by (chooseMatchOn in
// entity-provision.js) is written again by every insert that runs. So an insert is sent again ONLY on proof that the earlier one did not
// run — never because its failure is one a retry usually rides out. The SDK raises a failed insert as its ConnectionError:
//   HTTP 504 from https://<org>/api/data/v9.0/contoso_things/Microsoft.Dynamics.CRM.CreateMultiple: Gateway Timeout          statusCode 504
//   HTTP 500 from https://<org>/api/data/v9.0/contoso_things/Microsoft.Dynamics.CRM.CreateMultiple: SQL timeout expired.     statusCode 500
//   Transport failure reaching https://<org>/api/data/v9.0/contoso_things/Microsoft.Dynamics.CRM.CreateMultiple: Request failed: socket hang up
//                                                                                                                            statusCode 0
// and an answer of 200 that does not carry one id per row as its own InvalidArgument error, raised after the POST (vendored seedRecordGraph):
//   CreateMultiple on 'contoso_thing' returned 0 id(s) for 2 row(s)
// Proof that the insert did not run (provedNotRun) is, for a failure of the insert's own URL:
//   - a failure before the request could leave, or one the transport proved it never dispatched: retry-policy.js unansweredCreateOf
//     answers null for a status-0 failure that is not a reset or a timeout once the request could have left;
//   - the service protection limits' 429 after sends each refused that way (no earlier send ambiguous, http-client.js HTTP_SEND_HISTORY);
//   - any other 4xx but 408 and 425: the service answered a refusal, and the action rolls its whole transaction back.
// Everything else — a 500 (a SQL timeout, 0x80044151, is one, and a code the build's retry otherwise rides out), a gateway's 502/503/504,
// a reset or a timeout once the request could have left, a 200 without the ids — may have written every row. It is final (a refusal, which
// the build's own retry never runs again), and the maker checks. A failure of any other request (the entity set read, the match query)
// comes before the insert is sent, so it keeps the ordinary rules.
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
  if (status === 0) return unansweredCreateOf(error) === null;
  if (status === 429) {
    const history = isObject(error.cause) ? error.cause[HTTP_SEND_HISTORY] : null;
    return isServiceProtectionRefusal({ statusCode: 429, body: error.cause }) && Boolean(history) && history.earlierAmbiguous === false;
  }
  return status >= 400 && status < 500 && status !== 408 && status !== 425;
}
// How an insert that may have run ended, for the maker's words — `{ status }`, `{ timedOut }`, `{ idsMissing }` — or null when the failure
// is not the insert's (`sent`: the seeder's view saw the insert leave, which makes any failure after it the insert's), or proves it did not run.
function bulkInsertOutcomeUnknown(error, { sent = false } = {}) {
  if (idsMissing(error)) return { idsMissing: true };
  if (!failedAtBulkInsert(error) && !sent) return null;
  if (provedNotRun(error)) return null;
  const unanswered = unansweredCreateOf(error);
  if (unanswered) return unanswered;
  if (isObject(error) && typeof error.statusCode === 'number' && error.statusCode > 0) return { status: error.statusCode };
  return failedAtBulkInsert(error) ? { timedOut: false } : { unread: true };
}
const SAMPLE_DATA_OUTCOME_UNKNOWN = 'SAMPLE_DATA_OUTCOME_UNKNOWN';

// The durable mark of a keyless insert that was sent and not proved either way. It is written in the build's workspace BEFORE the insert
// is sent, and removed only once the insert is proved to have run (every id of the table's rows came back) or proved not to have run. A
// build that stops, crashes or loses its machine in between leaves it, and every later build in that workspace, for that environment and
// table, refuses to insert those rows until the maker has looked at the table and deleted the file. One file per environment and table:
//   sample-insert-unresolved.<16 hex>.json   { "schemaVersion": 1, "environmentFingerprint": "<sha256 of the origin>", "table": "contoso_note",
//                                              "rows": 2, "names": ["Alpha"], "recordedAt": "<ISO time>" }
// The name is a hash of the environment's fingerprint and the table's logical name, so it names no environment. The body is only for the
// maker: any file at that name is the mark, read or not, so a damaged one still stops the build.
// `marks` is the file I/O, which the caller owns (sdk-build.js sampleInsertMarks): { environmentFingerprint, find(name) -> file | null,
// write(name, text) -> file, remove(file) }. A build with no workspace (provision-entities.js, a test double) has none, and keeps no mark.
const markName = (marks, table) => `sample-insert-unresolved.${sha256(JSON.stringify([marks.environmentFingerprint, String(table).toLowerCase()])).slice(0, 16)}.json`;
// Before any sample row is inserted: a mark an earlier build left for any of `tables` stops the build, final, naming the table to check and
// the file to delete. It stops before the first insert, so a build that cannot finish the sample data does not seed some of it.
function refuseUnresolvedSampleInserts(marks, tables) {
  if (!marks) return;
  for (const table of tables) {
    const file = marks.find(markName(marks, table));
    if (!file) continue;
    throw new BuildHalt(`sample-data stopped: an earlier build sent the insert of the sample rows for ${table} to this environment and did not learn whether it ran, so some or all of them may already be there. `
      + `This build does not insert them again. Open the ${table} table in the environment and delete any of those rows that were written; then delete the file ${path.basename(file)} `
      + `from the build's workspace (${file}) and run the build again, which inserts them once.`, { phase: 'sample-data', code: 'SAMPLE_DATA_OUTCOME_UNKNOWN', retry: RETRY.NEVER });
  }
}
function writeMark(marks, table, names) {
  if (!marks) return null;
  try {
    const body = { schemaVersion: 1, environmentFingerprint: marks.environmentFingerprint, table, rows: names.length, names: names.filter(Boolean).slice(0, 10), recordedAt: new Date().toISOString() };
    return marks.write(markName(marks, table), `${JSON.stringify(body, null, 2)}\n`);
  } catch (error) {
    // Nothing is sent without the mark: a build that lost the answer of an unrecorded insert could not stop the next one from sending it again.
    throw refusal(`The sample rows for ${table} were not inserted: the build could not record in its workspace that it is about to insert them (${error.message}), `
      + 'and a build that lost the answer of an unrecorded insert would insert them again. Make the workspace writable and run the build again.', { code: 'SAMPLE_DATA_UNRECORDED', cause: error });
  }
}
// A mark that cannot be removed is left, and the next build stops on it: the maker is told so now.
function clearMark(marks, file, table, warn) {
  if (!file) return;
  try { marks.remove(file); } catch (error) {
    warn(`WARNING: the insert of the sample rows for ${table} has a known outcome, but the build could not delete its mark ${file} (${error.message}). The next build stops on it: delete that file before you run the build again.\n`);
  }
}

// The maker's words for an insert that may have run, and how to check. `names` are the rows' primary names as the spec gives them; `mark`
// the file that keeps the next build from inserting them, when there is one.
function sampleInsertUnknown(error, unanswered, { table, matchOn, names, mark }) {
  const how = unanswered.idsMissing ? 'the answer did not carry the ids of the rows'
    : unanswered.unread ? 'its answer could not be read'
      : unanswered.status ? `HTTP ${unanswered.status}` : unanswered.timedOut ? 'the request timed out' : 'the connection was reset';
  const shown = names.filter(Boolean).slice(0, 10).map((n) => `'${n}'`);
  const more = names.length > shown.length ? ` and ${names.length - shown.length} more` : '';
  const look = shown.length ? `look for the rows named ${shown.join(', ')}${more}` : 'count its rows';
  const after = matchOn
    ? `A re-run finds rows by ${matchOn} and inserts only the ones that are missing.`
    : mark
      ? `These rows have no key a re-run can match them by: delete any of them that were written, then delete the file ${path.basename(mark)} from the build's workspace (${mark}). Until then a build in this workspace does not insert them.`
      : 'These rows have no key a re-run can match them by: delete any of them that were written, or a re-run will insert them a second time.';
  return refusal(`The insert of ${names.length} sample row(s) for ${table} got no answer that says whether it ran (${how}), so some or all of them may have been written. `
    + `It was not sent again. Before you run the build again, open the ${table} table in the environment and ${look}. ${after}`, { code: SAMPLE_DATA_OUTCOME_UNKNOWN, cause: error });
}
// The words of a keyless step that stops after an earlier insert of it ran (a self-referencing table inserts in waves): those rows are written.
function sampleInsertPartial(error, { table, names, mark }) {
  const keep = mark ? ` Then delete the file ${path.basename(mark)} from the build's workspace (${mark}); until then a build in this workspace does not insert them.` : ' Otherwise a re-run inserts them a second time.';
  return refusal(`The sample rows for ${table} were inserted in parts, and a part after the first failed (${error && error.message ? error.message : error}). The rows of the earlier parts are written, `
    + `and they have no key a re-run can match them by, so the build stops here. Open the ${table} table in the environment and delete the ${names.length} sample row(s) of this step that were written.${keep}`, { code: SAMPLE_DATA_OUTCOME_UNKNOWN, cause: error });
}

// The keyless sample inserts this invocation of the build PROVED ran (every id came back), kept by the process that owns the build's
// whole-run retry (build-model-app.js `seededSamples`, handed to every attempt as `{ done, environment }`): that retry runs every phase
// again, and a keyless insert sent again writes a second copy. Keyed by environment and table; the value reads the ids the attempt that
// inserted them made, which a later table's rows bind to. It lives as long as the invocation, so a fresh build is not changed by it.
const seededKey = (seeded, table) => JSON.stringify([seeded.environment, String(table).toLowerCase()]);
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
// insert's). A keyless group (no `matchOn`) is marked through `marks` before its first insert, and once every row is in, kept in `seeded`
// with `ids` (a reader of the ids the step made) so a later run of the phases in this invocation does not insert it again.
function sampleInsertStep(seeder, { table, matchOn, rowNames, marks = null, bulkSends = () => null, warn = () => {}, seeded = null, ids = null }) {
  let mark = null;
  let inserted = 0;
  async function insert(seedGroup, options, indexes) {
    if (!matchOn && !mark) mark = writeMark(marks, table, rowNames);
    const before = bulkSends();
    let out;
    try {
      out = await seeder.seedRecordGraph([seedGroup], options);
    } catch (err) {
      const after = bulkSends();
      const unanswered = bulkInsertOutcomeUnknown(err, { sent: before !== null && after !== null && after > before });
      if (unanswered) throw sampleInsertUnknown(err, unanswered, { table, matchOn, names: indexes.map((i) => rowNames[i]), mark });
      // This insert proved not to have run, but an earlier one of a keyless step did: a re-run would write those rows again.
      if (!matchOn && inserted > 0) throw sampleInsertPartial(err, { table, names: rowNames, mark });
      clearMark(marks, mark, table, warn);
      mark = null;
      throw err;
    }
    inserted += indexes.length;
    if (inserted >= rowNames.length) {
      clearMark(marks, mark, table, warn);
      mark = null;
      if (!matchOn && seeded && ids) seeded.done.set(seededKey(seeded, table), ids);
    }
    return out;
  }
  return { insert };
}

module.exports = { sampleInsertStep, reuseSeededThisRun, refuseUnresolvedSampleInserts, bulkInsertOutcomeUnknown, isBulkInsertUrl, SAMPLE_DATA_OUTCOME_UNKNOWN };
