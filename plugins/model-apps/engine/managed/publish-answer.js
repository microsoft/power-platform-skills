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

module.exports = { PUBLISH_ANSWERED, publishAnswerProvesPublication };
