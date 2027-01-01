'use strict';
// What becomes of a process flow whose delete did not go through: the delete needs it switched off, and the platform leaves it so. Used by the flow step's
// handler alone (engine/teardown/apply.js KIND_HANDLERS), which hands over how it reads an error.
const odataGuid = (value) => require('../contract/odata-guid.js').odataGuid(value);
const { familiesOf } = require('../support/sdk-families.js');
const { errMsg } = require('../support/err-msg.js');

function flowEnds({ httpStatus, isNotFound }) {
  // A delete the platform REFUSED: it answered, and the row is there. (A 404 says it is gone; a 408 and a 429 say nothing of the delete.)
  const isRefusal = (err) => { const status = httpStatus(err); return status >= 400 && status < 500 && ![404, 408, 429].includes(status); };

  // A flow whose delete was refused is switched on again: it had to be switched off for the delete, and it stays off otherwise. Measured live: another app
  // uses the flow's table (its navigation, or a view), and the delete answers
  //   HTTP 400 {"error":{"code":"0x8004f01f","message":"... cannot be deleted because it is referenced by 2 other components. ..."}}
  // It is switched on only when it is known that it was on and that this run switched it off: `off` is 'done' (its switch-off was answered), 'unanswered' (the
  // row is read to see), 'refused' (it is as it was) or 'before' (it was off already - perhaps by an earlier teardown, which nothing tells). The answer is the
  // refusal's own error, which says how the flow was left.
  async function flowLeft(sdk, item, refused, off) {
    if (off === 'refused') return refused;
    const is = off === 'unanswered' ? await flowState(sdk, item) : null;
    let left;
    if (off === 'before') left = 'It was off before this teardown, and is left so; an earlier teardown may have switched it off. If it is meant to be on, switch it on in Power Apps.';
    else if (off === 'unanswered' && is === null) left = 'It may be switched off: its switch-off for the delete got no answer, and how it is now could not be read. Look at it, and switch it on in Power Apps if it is off.';
    else if (off === 'unanswered' && is === 1) left = 'It is on; its switch-off for the delete got no answer, so look at it once more, and switch it on in Power Apps if it is off by then.';
    else {
      left = 'It is switched on again, as it was.';
      try {
        await sdk.updateRecord('workflow', item.id, { statecode: 1, statuscode: 2 });
      } catch (error) {
        left = `It had to be switched off for the delete and could NOT be switched on again (${errMsg(error)}): switch it on in Power Apps.`;
      }
    }
    return flowError(refused, `The flow and its table stay. ${left}`);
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
  const flowUnknown = (error, off) => (isNotFound(error) || !['done', 'unanswered'].includes(off) ? error
    : flowError(error, 'Whether the flow is gone is not known. It was switched off for the delete: if it is still there when you look, switch it on in Power Apps, or run the teardown again.'));

  return { isRefusal, flowLeft, flowUnknown };
}

module.exports = { flowEnds };
