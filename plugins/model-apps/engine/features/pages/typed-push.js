'use strict';
// What a page write's answer says when the SDK answers typed outcomes — read from the push facts the push-result adapter
// (engine/compat/push-result.js) carries, through engine/support/push-facts.js. The vendored bundle answers no typed outcome,
// so for it every function here answers "nothing to add" and the page backend (lib/genpage-sdk.js pushOnce) sorts the answer
// exactly as it always did.
//
// Two marks:
//   final      the facts say the write may stand without anyone knowing it: its answer was lost (`unknown`), the server holds it
//              and the workspace did not record it (`resend: 'never'`), or part of it committed (`partial`, a committed effect).
//              It is never sent again and the page is not published. The backend does not read the page to settle it either: a
//              read can be stale, and a page that reads as absent, or as it was before, is exactly the one that would otherwise
//              be sent a second time and published unconfirmed. The caller stops with the instruction to reconcile that page.
//   zeroWrite  a version conflict the SDK refused before it sent anything (a `refused` whose facts list no committed effect): this
//              send wrote nothing, so a create stops on it as on any refusal, instead of reading and sending it again.
const pushFacts = require('../../support/push-facts.js');
const { genpageError } = require('./content.js');

const messageOf = (error) => String((error && error.message) || error);

/** The mark of a page write's answer — a thrown error, or a row that is not saved: 'final', 'zeroWrite' or null (no facts). */
function typedPushMark(answer) {
  if (pushFacts.mayHaveWritten(answer)) return 'final';
  const error = answer && !(answer instanceof Error) ? answer.error : answer;
  const facts = pushFacts.pushFactsOf(answer) || pushFacts.pushFactsOf(error);
  if (facts && facts.outcome === 'refused' && error && error.code === 'VERSION_CONFLICT') return 'zeroWrite';
  return null;
}

/**
 * The stop for a page write marked `final`: the exact reconcile instruction, with the SDK's error as the cause. That error is
 * `transient: false`, and so is this one, so the build does not run the write again either.
 *   what   the page as the message names it ('generative page "P" (<id>)')
 *   doing  'creating it' | 'updating it'
 */
function finalPushError(error, what, id, doing) {
  const facts = pushFacts.pushFactsOf(error);
  const committed = pushFacts.committedEffectWords(facts);
  const noResend = 'It was NOT sent again and NOT published.';
  const readBack = `Read page ${id} back from the environment and reconcile it before sending it again`;
  const why = facts && pushFacts.notRecorded(facts)
    ? `the service saved page ${id}, but the workspace could not record it (${messageOf(error)}). ${noResend} Fetch page ${id} with overwrite, check it holds what was sent, and publish it from there`
    : facts && facts.outcome === 'partial'
      ? `${doing} was applied only in part (${messageOf(error)})${committed.length ? `; committed and NOT undone: ${committed.join('; ')}` : ''}. ${noResend} ${readBack}`
      : `whether ${doing} was applied is not known (${messageOf(error)}). ${noResend} ${readBack}`;
  return genpageError(`${what}: ${why}.`, { code: error && error.code, cause: error, outcome: 'unknown', pageId: id });
}

module.exports = { typedPushMark, finalPushError };
