'use strict';
// A delete that Dataverse answered HTTP 429 is sent again after a wait. Loaded only by a teardown that met such an answer (apply.js deleteStep).
//
// While another job changes the environment it refuses to start a delete, or the switch-off of a business rule before one, e.g. (measured live)
//   HTTP 429  Retry-After: 30
//   { "error": { "code": "0x80071151", "message": "Cannot start the requested operation [Delete] because there is another [Publish] running at this moment. ..." } }
// The HTTP client waits out what it is free to send again (transport/http-client.js): every read, and the service protection limits' answer that asks for a wait. A write of the
// SDK it sends once on any other 429 (transport/answer-evidence.js writesOnce), as such an answer is no proof that a write did not run. A delete by an exact id or name can be
// sent again all the same: when the first did run, the second finds nothing, and the step reads that as it reads any "not found". A table or a relationship is looked at by its id
// again before, so that one made meanwhile under its name is not deleted.
//
// Waited is what the answer asks, or else 5, 15 and 30 seconds: three times for one delete, never more than two minutes at once, nor ten in a run. What asks for more is handed on.
const { causeChain, serviceCodeOf } = require('../transport/retry-policy.js');
const { HTTP_RETRY_AFTER } = require('../transport/http-client.js');
const { SERVICE_PROTECTION_CODES } = require('../transport/answer-evidence.js');

const WAITS_MS = Object.freeze([5000, 15000, 30000]);
const LONGEST_MS = 120000;
const RUN_MS = 600000;

// How long to wait before the delete that failed with `error` is sent again for the `turn`th time, or null when it is not.
function waitFor(run, error, turn) {
  if (turn >= WAITS_MS.length) return null;
  const links = causeChain(error);
  const asked = links.map((link) => Object(Object(link.cause)[HTTP_RETRY_AFTER]).askedMs).find((ms) => ms > 0) || 0;
  if (asked > 0 && links.some((link) => SERVICE_PROTECTION_CODES.has(serviceCodeOf(link)))) return null; // the client has waited it out as often as it does
  const ms = Math.max(asked, WAITS_MS[turn]);
  return ms > LONGEST_MS || (run.busyMs || 0) + ms > RUN_MS ? null : ms;
}

/**
 * @param {{ inRun: { busyMs?: number }, wait: { wait: Function }, refused: unknown, statusOf: Function, send: () => Promise<unknown>, still?: () => Promise<boolean> }} of
 *   `inRun`: an object of this run alone, which keeps what its deletes have waited; `refused`: what the first send failed with, an HTTP 429; `still`: whether what is to be
 *   deleted is still the one that was looked at - false when it is gone; it throws when it is another
 * @returns {Promise<unknown>} what the delete answers; it throws what the last send failed with
 */
async function sendAgain({ inRun, wait, refused, statusOf, send, still = null }) {
  let failed = refused;
  for (let turn = 0; ; turn += 1) {
    const ms = waitFor(inRun, failed, turn);
    if (ms === null) throw failed;
    inRun.busyMs = (inRun.busyMs || 0) + ms;
    await wait.wait(ms);
    if (still && !(await still())) return undefined;
    try {
      return await send();
    } catch (error) {
      if (statusOf(error) !== 429) throw error;
      failed = error;
    }
  }
}

module.exports = { sendAgain };
