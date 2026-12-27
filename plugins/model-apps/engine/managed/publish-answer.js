'use strict';

// Whether a publish callback's answer proves its publish was sent and answered success. The managed feature contract
// (publishAnswerFailure) and the writer's publication read the same kinds, so the set lives here once and both import it.
// It reads nothing but the answer it is handed.

// The publish kinds that say a request was sent and answered success (see publishAnswerFailure in
// scripts/host/managed-feature-contract.js for every kind publishArtifact answers).
const PUBLISH_ANSWERED = new Set(['submitted', 'verified', 'unverifiable']);
// Whether a publishArtifact answer is positive proof that its publish request was sent and answered success: only the kinds above that
// say so. A no-request kind (the real SDK answers `notApplicable` for an artifact it has nothing to publish for, sending nothing), a
// failure, an unknown kind and an answer with no kind prove nothing. `shipped` is not read: a `submitted` answer has `shipped: false`.
const publishAnswerProvesPublication = (answer) => !!(answer && answer.publish && typeof answer.publish === 'object' && PUBLISH_ANSWERED.has(answer.publish.kind));
// The kinds that say no request was made: there was nothing to publish, or none was asked for.
const PUBLISH_NOT_REQUESTED = new Set(['none', 'notApplicable', 'notRequested']);
// Whether an answer leaves open what became of a publish that was asked for: `{ shipped: false, publish: { kind: 'unknown', error? } }`, which
// the SDK answers when its publish went unanswered; a kind not known here; or not shipped with no kind at all. It is neither a publish nor a
// refusal, so a caller reads the published state or leaves the publish owed - never counts it as done. An answer that says nothing of
// publishing at all (none, or one with neither field) is not one: it proves nothing, as ever.
const publishAnswerUnaccounted = (answer) => {
  if (!answer || typeof answer !== 'object') return false;
  if (!answer.publish || typeof answer.publish !== 'object') return answer.shipped === false;
  const { kind } = answer.publish;
  return kind !== 'failed' && !PUBLISH_ANSWERED.has(kind) && !PUBLISH_NOT_REQUESTED.has(kind);
};

module.exports = { PUBLISH_ANSWERED, PUBLISH_NOT_REQUESTED, publishAnswerProvesPublication, publishAnswerUnaccounted };
