'use strict';

const { refusal, unansweredCreateOf } = require('./retry-policy.js');
const { HTTP_SEND_HISTORY } = require('../../engine/transport/http-client.js');
const { isServiceProtectionRefusal } = require('../../engine/transport/answer-evidence.js');

// A bulk insert of sample rows (the SDK's CreateMultiple, through seedRecordGraph) whose answer does not say whether it ran: a 408, a lock's
// 429, a gateway's 502/503/504, a reset or a timeout once the request could have left (retry-policy.js unansweredCreateOf). The HTTP client
// sends such an insert once (engine/transport/answer-evidence.js isBulkCreate), and the SDK raises the answer as its ConnectionError:
//   HTTP 504 from https://<org>/api/data/v9.0/contoso_things/Microsoft.Dynamics.CRM.CreateMultiple: Gateway Timeout          statusCode 504
//   Transport failure reaching https://<org>/api/data/v9.0/contoso_things/Microsoft.Dynamics.CRM.CreateMultiple: Request failed: socket hang up
//                                                                                                                            statusCode 0
// The action is one transaction, so every row of it may have been inserted, or none. As a transient failure the build's automatic retry would
// send the same insert again — a second copy of every row when the group has no match key — so it is final, and the maker checks. The service
// protection limits' 429 after sends each refused that way (no earlier send ambiguous, http-client.js HTTP_SEND_HISTORY) proves nothing was
// inserted, and keeps the ordinary rules; so does every failure of any other request (the match query, the entity set read).
// See https://learn.microsoft.com/power-apps/developer/data-platform/bulk-operations
const BULK_CREATE_URL = /\/(?:Microsoft\.Dynamics\.CRM\.)?CreateMultiple\/?(?:[?#]|$)/i;
function bulkInsertOutcomeUnknown(error) {
  if (!error || typeof error !== 'object' || typeof error.url !== 'string' || !BULK_CREATE_URL.test(error.url)) return null;
  const unanswered = unansweredCreateOf(error);
  if (!unanswered) return null;
  if (error.statusCode === 429) {
    const history = error.cause !== null && typeof error.cause === 'object' ? error.cause[HTTP_SEND_HISTORY] : null;
    if (isServiceProtectionRefusal({ statusCode: 429, body: error.cause }) && history && history.earlierAmbiguous === false) return null;
  }
  return unanswered;
}
const SAMPLE_DATA_OUTCOME_UNKNOWN = 'SAMPLE_DATA_OUTCOME_UNKNOWN';
// The maker's words for such an insert: what may have been written, and how to check. `names` are the rows' primary names as the spec gives them.
function sampleInsertUnknown(error, unanswered, { table, matchOn, names }) {
  const how = unanswered.status ? `HTTP ${unanswered.status}` : unanswered.timedOut ? 'the request timed out' : 'the connection was reset';
  const shown = names.filter(Boolean).slice(0, 10).map((n) => `'${n}'`);
  const more = names.length > shown.length ? ` and ${names.length - shown.length} more` : '';
  const look = shown.length ? `look for the rows named ${shown.join(', ')}${more}` : `count its rows`;
  const after = matchOn
    ? `A re-run finds rows by ${matchOn} and inserts only the ones that are missing.`
    : `These rows have no key a re-run can match them by: delete any of them that were written, or a re-run will insert them a second time.`;
  return refusal(`The insert of ${names.length} sample row(s) for ${table} got no answer that says whether it ran (${how}), so some or all of them may have been written. `
    + `It was not sent again. Before you run the build again, open the ${table} table in the environment and ${look}. ${after}`, { code: SAMPLE_DATA_OUTCOME_UNKNOWN, cause: error });
}

// One bulk insert of a seed group's rows (the SDK's seedRecordGraph); `names` are the rows' primary names, for the maker's words.
async function seedSampleRows(seeder, seedGroup, options, { table, matchOn, names }) {
  try {
    return await seeder.seedRecordGraph([seedGroup], options);
  } catch (err) {
    const unanswered = bulkInsertOutcomeUnknown(err);
    if (!unanswered) throw err;
    throw sampleInsertUnknown(err, unanswered, { table, matchOn, names });
  }
}

module.exports = { seedSampleRows, bulkInsertOutcomeUnknown, SAMPLE_DATA_OUTCOME_UNKNOWN };
