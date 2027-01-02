'use strict';
// A business rule (or a process flow) switched on or off while Dataverse is busy. The state is set by one request:
//   PATCH /workflows(<id>)  { "statecode": 1, "statuscode": 2 }
// which Dataverse refuses while another customization is running (seen live), and which a gateway can answer in its place:
//   429 { "error": { "code": "0x80071151", "message": "Cannot start another [WorkflowSetState] because there is a previous [WorkflowSetState] running at this moment." } }
//   503 with a Retry-After
// The HTTP client sends again only what a service protection limit refused, for neither of these proves that the request did not run
// (transport/answer-evidence.js), and the SDK hands such an answer on. So here the build waits inside its one budget (transport/throttle-budget.js) and then looks:
//   GET /workflows(<id>)?$select=workflowid,statecode,statuscode  ->  { "@odata.etag": "W/\"4412345\"", "workflowid": "<id>", "statecode": 0, "statuscode": 1 }
// In the state that was asked for, it is done. Otherwise the request is sent again on the condition (If-Match) that the row is still at the version just read: one
// of the two can take effect, and no change somebody made in between is written over.
// See: https://learn.microsoft.com/power-apps/developer/data-platform/webapi/perform-conditional-operations-using-web-api
// Loaded only once such an answer came.
const { retryAfterMs, throttleBackoffMs } = require('../../transport/http-client.js');
const { requestClientOf } = require('../../transport/dataverse-requests.js');

const ID = /\/workflows\(([0-9a-f-]{36})\)$/i;
const isState = (body) => body !== null && typeof body === 'object' && Object.keys(body).sort().join() === 'statecode,statuscode';
const asksAgain = ({ headers }) => Object.keys(headers || {}).some((name) => name.toLowerCase() === 'retry-after');
const isBusy = (answer) => Boolean(answer) && (answer.status === 429 || (answer.status === 503 && asksAgain(answer)));

/**
 * @param {{ status: number, headers?: object, body?: unknown }} answer the answer to the request, a 429 or a 503
 * @param {Array} args the request as the session was handed it: its url, its body and its options. `send` sends these
 * @param {() => Promise<object>} send
 * @param {{ session: object, throttle: object, lag: { now: Function, sleep: Function, random: Function } }} run the session to look through, the budget and the clock of the run
 * @returns {Promise<object>} the answer the request ends with; the busy one where the budget is used up, or nothing can be proved
 */
async function switchLater(answer, args, send, { session, throttle, lag }) {
  const [url, body, options] = args;
  const id = ID.exec(String(url))?.[1];
  if (!id || !isState(body) || !isBusy(answer)) return answer;
  const given = Object.entries((options && options.headers) || {}).find(([name]) => name.toLowerCase() === 'if-match')?.[1];
  let last = answer;
  for (let attempt = 0; ; attempt += 1) {
    const at = lag.now();
    const asked = retryAfterMs(last.headers, at, Infinity, () => NaN);
    const wait = Math.max(throttleBackoffMs(attempt, lag.random), asked);
    if (!throttle.fits(wait, at)) {
      throttle.decline({ askedMs: asked, waitMs: wait });
      return last;
    }
    const added = throttle.spend(wait, at);
    throttle.announce(`Dataverse was busy when a business rule or a process flow was to be switched ${body.statecode === 1 ? 'on' : 'off'} (HTTP ${last.status}); waiting ${Math.ceil(wait / 1000)} s before doing it again (${throttle.note()})`, added);
    await lag.sleep(wait);
    const isDone = (row) => row !== null && row.statecode === body.statecode && row.statuscode === body.statuscode;
    let row = await rowNow(session, id);
    if (isDone(row)) return { status: 200, headers: {}, body: row };
    // Where it can not be read, or somebody changed the row the request was for, nothing says what became of the first one.
    if (row === null || (given !== undefined && given !== row['@odata.etag'])) return last;
    args[2] = { ...options, headers: { ...(options && options.headers), 'If-Match': row['@odata.etag'] } };
    const next = await send();
    if (isBusy(next)) { last = next; continue; }
    if (next.status !== 412) return next;
    // The row moved since the look: by the first request, which is then done, or by somebody else.
    row = await rowNow(session, id);
    return isDone(row) ? { status: 200, headers: {}, body: row } : last;
  }
}

async function rowNow(session, id) {
  try {
    const { status, body } = await requestClientOf(session).get(`/workflows(${id})?$select=workflowid,statecode,statuscode`);
    return status === 200 && body && String(body.workflowid).toLowerCase() === id.toLowerCase() && /^W\/"\d+"$/.test(body['@odata.etag']) ? body : null;
  } catch { return null; }
}

module.exports = { switchLater };
