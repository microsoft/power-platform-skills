'use strict';
// The delete of a business rule's row - its definition, or its activated copy - sent again when Dataverse answers it HTTP 500 `0x80040251` "There is no active
// transaction" (apply.js isLostTransactionAnswer, which the delete of a process flow is sent again for too, as often and as far apart). Live: 6 of 182 deletes of a
// rule's rows were answered so, and the same delete sent again worked. Such a failure keeps the rule's table, so the teardown is left half done.
// The answer is no proof that the delete did not run. So the row is read before each re-send, by its id:
//   GET /workflows?$select=workflowid,statecode&$filter=workflowid eq <id>
//   -> { "value": [ { "@odata.etag": "W/\"4412345\"", "workflowid": "<id>", "statecode": 0 } ] }   there, at that version
//   -> { "value": [] }                                                                            gone: the delete is done
// and sent again only when it is at the version it had. That version is the one the step found it with; where the step switched the rule off first, which changes the
// rule and its copy, it is read right after the answer. A rule somebody saved or switched on meanwhile, and a read that does not say, leave the failure as it was.
const { requestClientOf } = require('../transport/dataverse-requests.js');
const { odataGuid } = require('../contract/odata-guid.js');
const { errMsg } = require('../support/err-msg.js');

const UNREAD = 'the rule could not be read again';
const CHANGED = 'the rule was changed meanwhile';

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

/**
 * @param {object} sdk
 * @param {{ id: string, version?: string }} item `version`: the version the step found the row with, when nothing the step did has changed it
 * @param {{ wait: { wait: Function }, isLost: (error: unknown) => boolean, resends: number }} limits
 */
async function deleteRuleRow(sdk, item, { wait, isLost, resends }) {
  let { version } = item;
  for (let resend = 0; ; resend += 1) {
    try {
      return await sdk.deleteRecord('workflow', item.id);
    } catch (failed) {
      if (resend >= resends || !isLost(failed)) throw failed;
      const stop = (why) => Object.assign(new Error(`${errMsg(failed).replace(/\.?\s*$/, '.')} It was not sent again: ${why}.`), { code: failed.code, statusCode: failed.statusCode, cause: failed });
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

module.exports = { deleteRuleRow };
