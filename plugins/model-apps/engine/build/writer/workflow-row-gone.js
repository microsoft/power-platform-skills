'use strict';
// A declared workflow (a business rule or a process flow) whose row is not in the environment, and what the binding store still holds of it. Shared by the
// sweep of declarations that left the spec (run-artifacts.js) and by a rule whose recorded create is not sent any more (business-rule-values.js).
const { businessRuleFilter } = require('../../features/process-flows/business-rule-filter.js');
const { goesOn, runEnded } = require('../../features/tables/unkeyed-sample-rows.js');
const { odataGuid } = require('../../contract/odata-guid.js');
const { requestClientOf } = require('../../transport/dataverse-requests.js'); // the engine's Dataverse requests, as the SDK's own request call
// One workflow row read by its EXACT id, through the plugin's client (the one every state change of a declared workflow goes through):
//   GET <envUrl>/api/data/v9.2/workflows(<id>)?$select=workflowid
//   200 { "@odata.etag": "W/\"1234567\"", "workflowid": "11111111-1111-4111-8111-111111111111" }
//   404 { "error": { "code": "0x80040217", "message": "workflow With Id = 11111111-... Does Not Exist" } }
// A workflow has one layer (no saved and published pair, as a systemform has), so this answer is the whole word on whether the row
// exists. The client answers a non-2xx as a response ({ status, headers, body }, the body text or parsed JSON) and throws only when
// no answer came. Only the documented "Does Not Exist" proves the row absent; a 404 without that code, a 401 or 403, a throttle, a
// body that names another row, or a thrown error proves nothing either way.
// Answers { state: 'present', id } | { state: 'absent', id } | { state: 'unreadable', id, why, status? }.
// See: https://learn.microsoft.com/power-apps/developer/data-platform/reference/entities/workflow
async function readWorkflowRowPresence(provision, instanceUrl, id) {
  const client = provision && requestClientOf(provision) && requestClientOf(provision).httpClient;
  if (!client || typeof client.get !== 'function' || !instanceUrl) return { state: 'unreadable', id, why: 'no client to read the workflow row by its id' };
  let response;
  try {
    response = await client.get(`${String(instanceUrl).replace(/\/+$/, '')}/api/data/v9.2/workflows(${id})?$select=workflowid`);
  } catch (error) {
    return { state: 'unreadable', id, why: (error && error.message) || String(error) };
  }
  const status = response && response.status;
  let body = response && response.body;
  if (typeof body === 'string') {
    try { body = body ? JSON.parse(body) : null; } catch { body = null; }
  }
  const answered = body && typeof body === 'object' && body.error && typeof body.error === 'object' ? body.error : undefined;
  if (status === 404 && answered && answered.code === '0x80040217') return { state: 'absent', id };
  if (status >= 200 && status < 300 && body && typeof body === 'object' && String(body.workflowid || '').replace(/[{}]/g, '').toLowerCase() === id) return { state: 'present', id };
  return { state: 'unreadable', id, status, why: `HTTP ${status}${answered && typeof answered.message === 'string' ? `: ${answered.message}` : ' with no row the build can read'}` };
}

/**
 * Let go of a group, or of an attempt that never committed, whose row is gone (managed-bindings.js retireAbsentGroup). The order is the store's
 * contract: observe the group, THEN read its row fresh by its exact id, THEN retire against that observation. The proof that the row is gone holds only for
 * the group as it was when the read began: another run that settles, re-sends or re-creates it while the read is on the wire may put the row back after the
 * 404, so the store rereads its file under its lease and refuses, nothing written, what moved since. An observation taken after the read would prove nothing.
 * The store also refuses an attempt that may have sent something its record does not account for.
 * Answers { retired: true }, or { kept: <why>, unconfirmed?: true }: unconfirmed when this run does not know the durable result.
 */
async function retireGoneWorkflow({ store, provision, env, family, key, generation, rootId, attemptToken }) {
  const why = (err) => `${(err && err.code) || 'error'}: ${(err && err.message) || String(err)}`;
  let observation;
  try {
    ({ observation } = store.observeRetirement({ family, key }));
  } catch (err) {
    return { kept: `the binding store could not be observed before its row was read (${why(err)})`, unconfirmed: true };
  }
  const read = await readWorkflowRowPresence(provision, env, rootId);
  if (read.state !== 'absent') return { kept: read.state === 'present' ? 'its row is still there' : `its row could not be read (${read.why})` };
  try {
    store.retireAbsentGroup({
      family, key, generation, rootId, evidence: { kind: 'root-absent', rootId, row: 'not-found' }, observation, ...(attemptToken ? { attemptToken } : {}),
    });
  } catch (err) {
    // Refused (the group moved since the observation) or failed after the file was replaced.
    return { kept: `the binding store did not confirm the retirement (${why(err)})`, unconfirmed: true };
  }
  return { retired: true };
}

/**
 * Let go of the recorded create of a rule that is still declared, so that it is planned anew under the same id (managed-bindings.js releaseAbsentCreate):
 * only when fresh reads show neither a row of its id nor one of its name. Answers '', or why the attempt is kept.
 *   GET /workflows(<id>)?$select=workflowid              404 { "error": { "code": "0x80040217" } }
 *   GET /workflows?$select=workflowid&$filter=<name>     200 { "value": [] }, and no sign of another page
 */
async function releaseRuleCreate({ store, client, attempt, rule }) {
  const get = (path) => client.get(path, { headers: { Consistency: 'Strong' } });
  try {
    const { observation } = store.observeRetirement({ family: attempt.family, key: attempt.key });
    const byId = await get(`/workflows(${odataGuid(attempt.root.id)})?$select=workflowid`);
    const error = byId.status === 404 && byId.body && byId.body.error;
    if (!error || error.code !== '0x80040217') return byId.status === 200 ? 'its row is there' : `its row could not be read (HTTP ${byId.status})`;
    const byName = await get(`/workflows?$select=workflowid&$filter=${encodeURIComponent(businessRuleFilter(rule.name, String(rule.entity).toLowerCase()))}`);
    const { value, ...rest } = (byName.status === 200 && byName.body) || {};
    if (!Array.isArray(value) || goesOn(rest)) return `its name could not be looked up (HTTP ${byName.status})`;
    if (value.length) return 'a rule of its name is there';
    store.releaseAbsentCreate({ token: attempt.token, observation });
    return '';
  } catch (err) {
    if (runEnded(err)) throw err;
    return `${(err && err.code) || 'error'}: ${(err && err.message) || String(err)}`;
  }
}

module.exports = { retireGoneWorkflow, releaseRuleCreate };
