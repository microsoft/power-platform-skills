'use strict';
// A business rule (or a process flow) switched on or off while Dataverse is busy. The state is set by one request:
//   PATCH /workflows(<id>)  { "statecode": 1, "statuscode": 2 }
// which Dataverse refuses while another customization is running (seen live), and which a gateway can answer in its place:
//   429 { "error": { "code": "0x80071151", "message": "Cannot start another [WorkflowSetState] because there is a previous [WorkflowSetState] running at this moment." } }
//   503 with a Retry-After
// The HTTP client sends again only what a service protection limit refused, for neither of these proves that the request did not run
// (transport/answer-evidence.js), and the SDK hands such an answer on. So here the build waits inside its one budget (transport/throttle-budget.js) and looks:
//   GET /workflows(<id>)?$select=workflowid,statecode,statuscode  ->  { "@odata.etag": "W/\"4412345\"", "workflowid": "<id>", "statecode": 0, "statuscode": 1 }
// In the state that was asked for, it is done. Otherwise the request is sent again, on the condition (If-Match) that the row is still at ITS version: the one the
// caller named, or else the one read at once when the busy answer came. So one of the two requests can take effect, and what somebody saves during the wait is not
// switched on. What a caller without a condition leaves open is the time of its first request, as ever.
// See: https://learn.microsoft.com/power-apps/developer/data-platform/webapi/perform-conditional-operations-using-web-api
// Loaded only once such an answer came.
const { retryAfterMs, throttleBackoffMs } = require('../../transport/http-client.js');
const { requestClientOf } = require('../../transport/dataverse-requests.js');
const { GRANT_ONCE } = require('../../transport/answer-evidence.js');
const { CHANGED_MEANWHILE } = require('../../transport/write-outcome.js');
const { scopeOf } = require('../../context/request-scope.js');
const { parseHttpDate } = require('../../support/time.js');

const ID = /\/workflows\(([0-9a-f-]{36})\)$/i;
const isState = (body) => body !== null && typeof body === 'object' && Object.keys(body).sort().join() === 'statecode,statuscode';
const asksAgain = ({ headers }) => Object.keys(headers || {}).some((name) => name.toLowerCase() === 'retry-after');
const isBusy = (answer) => Boolean(answer) && (answer.status === 429 || (answer.status === 503 && asksAgain(answer)));

/**
 * @param {{ status: number, headers?: object, body?: unknown }} answer the answer to the request, a 429 or a 503
 * @param {Array} args the request as the session was handed it: its url, its body and its options. `send` sends these
 * @param {() => Promise<object>} send
 * @param {{ session: object, slots?: Array<object>, throttle: object, warn?: (line: string) => void, clock: { sleep: Function }, lag: { now: Function, random: Function } }} run the session to look through, what the sessions ask before a write (sdk-session.js REFUSED_WRITES), the budget and the clock of the run
 * @returns {Promise<object>} the answer the request ends with; the busy one where the budget is used up, or nothing can be proved
 */
async function switchLater(answer, args, send, { session, slots = [], throttle, warn, clock, lag }) {
  const [url, body, options] = args;
  const id = ID.exec(String(url))?.[1];
  if (!id || !isState(body) || !isBusy(answer)) return answer;
  const isDone = (row) => Boolean(row) && row.statecode === body.statecode && row.statuscode === body.statuscode;
  const onOrOff = body.statecode === 1 ? 'on' : 'off';
  const moved = (last) => {
    // The SDK keeps the body as the cause of its error when it is an object; a gateway's page is a text.
    const said = last.body !== null && typeof last.body === 'object' ? last.body : { answer: last.body };
    Object.defineProperty(said, CHANGED_MEANWHILE, { value: `Dataverse was busy when the business rule or process flow ${id} was to be switched ${onOrOff}, and somebody changed it while the build waited. The build did not switch it and kept it as it is now: look at it in Power Apps before you run the same command again, which then switches ${onOrOff} what is there.` });
    return { ...last, body: said };
  };
  let version = Object.entries((options && options.headers) || {}).find(([name]) => name.toLowerCase() === 'if-match')?.[1];
  let attempt = 0;
  const done = (row) => { keepDraftAt(slots, url, null); return { status: 200, headers: {}, body: row }; };
  // Takes the next wait `busy` asks for out of the budget: 'over' once it has run, 'cancelled' where the run ended in it, 'refused' where it does not fit.
  const waitFor = async (busy) => {
    const at = lag.now();
    const asked = retryAfterMs(busy.headers, at, Infinity, (text) => { const date = parseHttpDate(text, { now: at }); return date.kind === 'time' ? date.ms : NaN; });
    const wait = Math.max(throttleBackoffMs(attempt, lag.random), asked);
    attempt += 1;
    if (!throttle.fits(wait, at)) {
      throttle.decline({ askedMs: asked, waitMs: wait });
      return 'refused';
    }
    const added = throttle.spend(wait, at);
    // The first wait is said however short it is: whoever ends the command meanwhile then knows where it stood.
    const line = `Dataverse was busy when a business rule or a process flow was to be switched ${onOrOff} (HTTP ${busy.status}); waiting ${Math.ceil(wait / 1000)} s before doing it again (${throttle.note()})`;
    if (attempt === 1 && wait >= 1000 && typeof warn === 'function') warn(`${line}. If you end the command now, the rule or flow stays as it is, and the same command goes on from there.`);
    else throttle.announce(line, added);
    return (await throttle.wait(clock, wait)) ? 'cancelled' : 'over';
  };
  if (version === undefined) {
    // Asked once: a version read after a wait could be that of somebody's new draft.
    const { row } = await lookAt(session, id);
    if (isDone(row)) return done(row);
    if (!row) return answer;
    version = row['@odata.etag'];
    args[2] = { ...options, headers: { ...(options && options.headers), 'If-Match': version } };
  }
  keepDraftAt(slots, url, version);
  let last = answer;
  for (let busy = answer; ;) {
    const waited = await waitFor(busy);
    if (waited === 'refused') return last;
    // The session is closed with the run: it refuses this in its own words, unsent.
    if (waited === 'cancelled') return send();
    let look = await lookAt(session, id);
    if (look.busy) { busy = look.busy; continue; }
    if (isDone(look.row)) return done(look.row);
    if (!look.row) return last;
    if (look.row['@odata.etag'] !== version) return moved(last);
    const next = await send();
    if (isBusy(next)) { last = busy = next; continue; }
    if (next.status !== 412) {
      if (next.status < 300) keepDraftAt(slots, url, null);
      return next;
    }
    // The row moved since the look: by the first request, which is then done, or by somebody else.
    look = await lookAt(session, id);
    return isDone(look.row) ? done(look.row) : look.row ? moved(last) : last;
  }
}

// The SDK deletes a rule it has just made when it can not switch it on, and asks no version for that. Once the build has waited, the rule can hold what somebody
// saved meanwhile: so that delete is sent on the condition that the row is still at `version`, and Dataverse refuses it (412) where it is not: the draft then
// stays. Only a switch that worked ends this (`version` null).
function keepDraftAt(slots, url, version) {
  const draftAt = version === null ? null : (verb, args) => {
    const [, options] = args;
    if (args[0] !== url || verb !== 'delete') return args;
    if (Object.keys((options && options.headers) || {}).some((name) => name.toLowerCase() === 'if-match')) return args;
    // A request with a scope has passed a gate, which lets it through as it saw it: nothing can be added to it any more. The session asks above its gates too
    // (transport/sdk-session.js), so none comes here without its condition; one that does is not sent.
    if (scopeOf(options)) throw Object.assign(new Error('the draft was kept: its delete could not be bound to the version the build had read, so it was not sent'), { code: 'draft-kept' });
    return [url, { ...options, headers: { ...(options && options.headers), 'If-Match': version } }];
  };
  for (const slot of slots) slot.draftAt = draftAt;
}

// { row } as it is now, { busy: answer } where the service is busy for the look too, or {}: nothing is known. The look is marked as sent once, or the HTTP client
// would wait out a 503 to it by itself, outside of the budget; the mark only ever lowers how often a request is sent (transport/answer-evidence.js GRANT_ONCE).
async function lookAt(session, id) {
  try {
    const answer = await requestClientOf(session).get(`/workflows(${id})?$select=workflowid,statecode,statuscode`, { [GRANT_ONCE]: true });
    const { status, body } = answer;
    if (status === 429 || status === 503) return { busy: answer };
    return status === 200 && body && String(body.workflowid).toLowerCase() === id.toLowerCase() && /^W\/"\d+"$/.test(body['@odata.etag']) ? { row: body } : {};
  } catch { return {}; }
}

module.exports = { switchLater };
