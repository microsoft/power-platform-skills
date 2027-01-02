'use strict';
// The waits a business rule's or a process flow's write takes above the HTTP client, out of the run's one budget (transport/throttle-budget.js): while Dataverse is
// busy with another customization (busy-switch.js), and after a create it refused because too many requests came:
//   429, Retry-After: 7  { "error": { "code": "0x80072322", "message": "Number of requests exceeded the limit of 6000 over time window of 300 seconds." } }
// The client waits such a refusal out itself for every other create. A declared rule's or flow's is written down before it leaves and then leaves once
// (context/workflow-effect-gate.js), so there the refusal is taken down in that record and the same create is sent again (sendCreate).
// See: https://learn.microsoft.com/power-apps/developer/data-platform/api-limits#retry-operations
const { throttleBackoffMs, HTTP_SEND_HISTORY, HTTP_RETRY_AFTER } = require('../../transport/http-client.js');
const { isServiceProtectionRefusal } = require('../../transport/answer-evidence.js');
const { answerBeneath } = require('../../support/push-facts.js');
const { CODES } = require('../../managed/binding-facts.js');

/**
 * How long the service asked to wait, where the answer behind `failure` proves that it did not start the request: one of the three codes of the service protection
 * limits, a wait it asks for, and no earlier send of the same request whose answer was left open. 0 for every other failure, whatever its status.
 */
function unstartedForMs(failure) {
  const { statusCode, cause: body } = answerBeneath(failure) || {};
  if (statusCode !== 429 || !isServiceProtectionRefusal({ statusCode, body })) return 0;
  const [history, ask] = [body[HTTP_SEND_HISTORY], body[HTTP_RETRY_AFTER]];
  return history && history.earlierAmbiguous === false && ask && ask.askedMs > 0 ? ask.askedMs : 0;
}

/**
 * Sends the create of a declared rule or flow through its driver (workflow-drive.js), and answers null once it was made, or the failure of its last send. It is sent
 * again, under the same record and so the same id, only as long as each answer proves that it did not start and the wait fits in the run's budget. What was refused
 * is noted unsent before the wait, so a run that ends in it, or for it, leaves a create that the next run sends.
 * @param {object} driver its `sendOnce`, `effectOf`, `noteNoStart`, `sdk`, `label`, `noun` and `waitRefused`
 * @param {object} prepared the SDK's preparation of the create. It is sent once (PUSH_PREPARATION_USED), so `prepareAgain` makes the same one anew from the local
 *   copy, and the workflow effect gate holds it to the hash in the record
 */
async function sendCreate({ sendOnce, effectOf, noteNoStart, sdk, label, noun, waitRefused }, token, stored, effect, prepared, prepareAgain) {
  const recorded = () => effectOf(token, (e) => e.effect === 'create');
  for (let [attempt, create, prep] = [0, stored, prepared]; ; attempt += 1) {
    const failure = await sendOnce(token, create, effect, (child, view) => (child ? child.provision : view(sdk)).pushPrepared(prep));
    const askedMs = failure ? unstartedForMs(failure) : 0;
    if (!askedMs) return failure;
    noteNoStart(recorded());
    const ended = waitRefused && await waitRefused({ askedMs, attempt, line: (seconds) => `Dataverse took no more requests when a ${noun} was to be created (HTTP 429); waiting ${seconds} s before sending it again` });
    if (ended !== 'over') throw Object.assign(new Error(`${label}: Dataverse took no more requests just now (HTTP 429), so it was not created. Nothing of it is there. Wait a few minutes, then run the same command again: it goes on from here`), { code: CODES.pending, cause: failure });
    prep = await prepareAgain();
    create = recorded();
  }
}

/**
 * Takes the next wait out of the budget: 'over' once it has run, 'cancelled' where the run ended in it, 'refused' where it does not fit.
 * @param {{ askedMs: number, attempt: number, line: (seconds: number) => string, first?: string }} wait what the service asked, which wait of the request it is (from 0),
 *   what is said of it, and what is added to the first line, which is then said however short the wait is
 * @param {{ throttle: object, warn?: (line: string) => void, clock: { sleep: Function }, lag: { now: Function, random: Function } }} run the budget and the clock of the run
 */
async function waitOut({ askedMs, attempt, line, first = '' }, { throttle, warn, clock, lag }) {
  const at = lag.now();
  const wait = Math.max(throttleBackoffMs(attempt, lag.random), askedMs);
  if (!throttle.fits(wait, at)) {
    throttle.decline({ askedMs, waitMs: wait });
    return 'refused';
  }
  const added = throttle.spend(wait, at);
  const text = `${line(Math.ceil(wait / 1000))} (${throttle.note()})`;
  if (first && attempt === 0 && wait >= 1000 && typeof warn === 'function') warn(`${text}. ${first}`);
  else throttle.announce(text, added);
  return (await throttle.wait(clock, wait)) ? 'cancelled' : 'over';
}

module.exports = { waitOut, sendCreate };
