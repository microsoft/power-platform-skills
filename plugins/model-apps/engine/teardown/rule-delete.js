'use strict';
// The delete of a business rule's row - its definition, or its activated copy - sent again when Dataverse answers it HTTP 500 `0x80040251` "There is no active
// transaction" (apply.js isLostTransactionAnswer, which the delete of a process flow is sent again for too, as often and as far apart). Live: 6 of 182 deletes of a
// rule's rows were answered so, and the same delete sent again worked. Such a failure keeps the rule's table, so the teardown is left half done.
// The answer is no proof that the delete did not run. So the row is read before each re-send, by its id:
//   GET /workflows?$select=workflowid,statecode&$filter=workflowid eq <id>
//   -> { "value": [ { "@odata.etag": "W/\"4412345\"", "workflowid": "<id>", "statecode": 0 } ] }   there, at that version
//   -> { "value": [] }                                                                            gone: the delete is done
// and sent again only when it is at the version it had, and on that condition (`If-Match`), so that a save between the read and the re-send is not deleted with the
// rule: Dataverse answers that 412. The first delete is the SDK's, which takes no condition; the re-send goes through the session's own client, as the conditional
// delete of an app does (features/app/app-sitemap-dangling.js). That version is the one the step found it with; where the step switched the rule off first, which changes the
// rule and its copy, it is read right after the answer. A rule somebody saved or switched on meanwhile, and a read that does not say, leave the failure as it was.
const { requestClientOf } = require('../transport/dataverse-requests.js');
const { serviceFailure, serviceCodeOf } = require('../transport/retry-policy.js');
const { CUSTOMIZATION_LOCK_CODES } = require('../transport/send-hooks.js');
const { odataGuid } = require('../contract/odata-guid.js');
const { errMsg } = require('../support/err-msg.js');

const UNREAD = 'the rule could not be read again';
const CHANGED = 'the rule was changed meanwhile';
const LOCK_WAITS_MS = Object.freeze([5000, 15000, 30000]);

// { gone: true }, { version }, or { why } the row must not be deleted again. Only a whole list says that it is gone.
async function readAgain(sdk, id) {
  const { ok, goesOn } = require('../features/tables/sample-row-reads.js'); // only a teardown that met such an answer loads it
  let answer = null;
  try { answer = await requestClientOf(sdk).get(`/workflows?$select=workflowid,statecode&$filter=workflowid eq ${odataGuid(id)}`); } catch { /* no answer: a failed request, an id that is no GUID, an SDK that cannot be asked */ }
  if (!ok(answer) || answer.status !== 200 || !Array.isArray(answer.body.value) || goesOn(answer.body)) return { why: UNREAD };
  const [row, ...more] = answer.body.value;
  if (row === undefined) return { gone: true };
  const version = row && row['@odata.etag'];
  if (more.length || typeof version !== 'string' || !version || String(row.workflowid).toLowerCase() !== String(id).toLowerCase()) return { why: UNREAD };
  return row.statecode === 0 ? { version } : { why: CHANGED }; // a running rule is switched off before its delete, and its copy with it
}

// The re-send. 204 is done, and so is 404: the row is gone. 412 { "error": { "code": "0x80060882", ... } }: it is no longer at `version`.
async function deleteAtVersion(sdk, id, version, stop) {
  const client = requestClientOf(sdk);
  const path = `/workflows(${odataGuid(id)})`;
  const { status, body } = await client.delete(path, { headers: { 'If-Match': version } });
  if (status === 204 || status === 404) return undefined;
  if (status === 412) throw stop(CHANGED);
  const answered = body && body.error;
  throw serviceFailure(`HTTP ${status} from ${client.apiUrl(path)}${answered && answered.message ? `: ${answered.message}` : ''}`, { status, answered });
}

// Switches a running rule off for its delete, which Dataverse refuses otherwise: "Cannot delete an active workflow definition". While another job changes the environment it answers
//   HTTP 429 { "error": { "code": "0x80071151", "message": "Cannot start the requested operation [WorkflowSetState] because there is another [Publish] running at this moment. ..." } }
// and has not started it (measured live), so it is sent again after a wait. After the last one, and after any other failure, the rule is read: when it is off or gone the delete can
// follow. Otherwise nothing is deleted, and the failure says so; `failClosed`, as its words - a "does not exist" among them - say nothing of the rule.
async function switchRuleOff(sdk, item, wait) {
  for (let turn = 0; ; turn += 1) {
    try {
      await sdk.updateRecord('workflow', item.id, { statecode: 0, statuscode: 1 });
      return;
    } catch (failed) {
      const locked = Object(failed).statusCode === 429 && CUSTOMIZATION_LOCK_CODES.has(serviceCodeOf(failed));
      if (locked && turn < LOCK_WAITS_MS.length) { await wait.wait(LOCK_WAITS_MS[turn]); continue; }
      const now = await readAgain(sdk, item.id);
      if (now.gone || now.version) return;
      throw Object.assign(new Error(`${errMsg(failed).replace(/\.?\s*$/, '.')} The rule could not be switched off${locked ? ', as something else was changing the environment' : ''}, so it was not deleted. Run the teardown again.`), { statusCode: Object(failed).statusCode, cause: failed, failClosed: true });
    }
  }
}

/**
 * @param {object} sdk
 * @param {{ id: string, version?: string }} item `version`: the version the step found the row with, when nothing the step did has changed it
 * @param {{ wait: { wait: Function }, isLost: (error: unknown) => boolean, resends: number }} limits
 */
async function deleteRuleRow(sdk, item, { wait, isLost, resends }) {
  let { version } = item;
  let lost = null; // the answer the delete is sent again for
  const stop = (why, sent = 'sent') => Object.assign(new Error(`${errMsg(lost).replace(/\.?\s*$/, '.')} It was not ${sent} again: ${why}.`), { code: lost.code, statusCode: lost.statusCode, cause: lost });
  for (let resend = 0; ; resend += 1) {
    try {
      return await (lost ? deleteAtVersion(sdk, item.id, version, (why) => stop(why, 'deleted')) : sdk.deleteRecord('workflow', item.id));
    } catch (failed) {
      if (resend >= resends || !isLost(failed)) throw failed;
      lost = failed;
      if (!version) {
        const now = await readAgain(sdk, item.id);
        if (now.gone) return undefined;
        if (now.why) throw stop(now.why);
        version = now.version;
      }
      await wait.wait(1000 * 2 ** resend);
      const now = await readAgain(sdk, item.id);
      if (now.gone) return undefined;
      if (now.why || now.version !== version) throw stop(now.why || CHANGED);
    }
  }
}

module.exports = { deleteRuleRow, switchRuleOff };
