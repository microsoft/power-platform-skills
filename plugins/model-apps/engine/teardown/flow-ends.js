'use strict';
// What becomes of a process flow whose delete did not go through: the delete needs it switched off, and the platform leaves it so. Used by the flow step's
// handler alone (engine/teardown/apply.js KIND_HANDLERS), which hands over how it reads an error.
const odataGuid = (value) => require('../contract/odata-guid.js').odataGuid(value);
const { requestClientOf } = require('../transport/dataverse-requests.js');
const { familiesOf } = require('../support/sdk-families.js');
const { errMsg } = require('../support/err-msg.js');

function flowEnds({ httpStatus, isNotFound }) {
  // A delete the platform REFUSED: it answered, and the row is there. (A 404 says it is gone; a 408 and a 429 say nothing of the delete.)
  const isRefusal = (err) => { const status = httpStatus(err); return status >= 400 && status < 500 && ![404, 408, 429].includes(status); };

  // A flow whose delete was refused is switched on again: it had to be switched off for the delete, and it stays off otherwise. Measured live: another app
  // uses the flow's table (its navigation, or a view), and the delete answers
  //   HTTP 400 {"error":{"code":"0x8004f01f","message":"... cannot be deleted because it is referenced by 2 other components. ..."}}
  // It is switched on only when this run is known to have switched it off and nobody has changed it since: `off` is 'done' (its switch-off was answered) and
  // the row still has the `version` it had then, which Dataverse is asked to hold the write to. Otherwise it is left as it is and the message says what is
  // known: 'unanswered' (who switched it off can not be told, and a colleague may have), 'refused' (it is as it was) or 'before' (it was off already - perhaps
  // by an earlier teardown, which nothing tells). The answer is the refusal's own error, which says how the flow was left.
  async function flowLeft(sdk, item, refused, { off, version }) {
    if (off === 'refused') return refused;
    const is = off === 'unanswered' ? await flowState(sdk, item) : null;
    let left;
    if (off === 'before') left = 'It was off before this teardown, and is left so; an earlier teardown may have switched it off. If it is meant to be on, switch it on in Power Apps.';
    else if (off === 'unanswered' && is === null) left = 'It may be switched off: its switch-off for the delete got no answer, and how it is now could not be read. Look at it, and switch it on in Power Apps if it is off.';
    else if (off === 'unanswered' && is === 1) left = 'It is on; its switch-off for the delete got no answer, so look at it once more, and switch it on in Power Apps if it is off by then.';
    else if (off === 'unanswered') left = 'Its switch-off for the delete got no answer, and it is off now; whether this teardown or somebody else switched it off is not known. If it is meant to be on, switch it on in Power Apps.';
    else if (!version) left = 'It was switched off for the delete, and the answer did not say its version, so it is left as it is. If it is meant to be on, switch it on in Power Apps.';
    else left = await switchOn(sdk, item, version);
    return flowError(refused, `The flow and its table stay. ${left}`);
  }

  // Switches a flow off: { off, version: the row's version right after, null when the answer does not say }. The answer carries the row, e.g.
  //   PATCH /workflows(<id>)?$select=workflowid  Prefer: return=representation  ->  200 { "@odata.etag": "W/\"1234\"", "workflowid": "..." }
  async function switchOff(sdk, item) {
    try {
      const { status, body } = await requestClientOf(sdk).patch(`/workflows(${odataGuid(item.id)})?$select=workflowid`, { statecode: 0, statuscode: 1 }, { headers: { Prefer: 'return=representation' } });
      if (status >= 200 && status < 300) return { off: 'done', version: (body && body['@odata.etag']) || null };
      return { off: isRefusal({ statusCode: status }) ? 'refused' : 'unanswered', version: null };
    } catch (error) {
      return { off: isRefusal(error) ? 'refused' : 'unanswered', version: null };
    }
  }

  async function switchOn(sdk, item, version) {
    let why;
    try {
      const { status, body } = await requestClientOf(sdk).patch(`/workflows(${odataGuid(item.id)})`, { statecode: 1, statuscode: 2 }, { headers: { 'If-Match': version } });
      if (status >= 200 && status < 300) return 'It is switched on again, as it was.';
      if (status === 412) return 'It was switched off for the delete, and somebody changed it since, so it is left as it is. If it is off and meant to be on, switch it on in Power Apps.';
      why = (body && body.error && body.error.message) || `HTTP ${status}`;
    } catch (error) {
      why = errMsg(error);
    }
    return `It had to be switched off for the delete and could NOT be switched on again (${why}): switch it on in Power Apps.`;
  }

  // The state of a flow's row, 0 (off) or 1 (on), or null when it can not be read.
  async function flowState(sdk, item) {
    try {
      const [row, ...more] = await familiesOf(sdk).records.queryRecords('workflow', { select: ['workflowid', 'statecode'], filter: `workflowid eq ${odataGuid(item.id)}`, top: 1 });
      return !more.length && row && (row.statecode === 0 || row.statecode === 1) ? row.statecode : null;
    } catch {
      return null;
    }
  }

  function flowError(error, left) {
    const e = new Error(`${errMsg(error).replace(/[.\s]+$/, '')}. ${left}`);
    e.cause = error;
    e.statusCode = httpStatus(error);
    return e;
  }

  // Any other failure of the delete says nothing of whether the flow is gone: it is not switched on, which would meet a delete that still runs, and the failure
  // says that it is off.
  const flowUnknown = (error, { off }) => (isNotFound(error) || !['done', 'unanswered'].includes(off) ? error
    : flowError(error, `Whether the flow is gone is not known. ${off === 'done' ? 'It was switched off for the delete' : 'Its switch-off for the delete got no answer'}: if it is still there when you look, and off, switch it on in Power Apps, or run the teardown again.`));

  return { isRefusal, switchOff, flowLeft, flowUnknown };
}

module.exports = { flowEnds };
