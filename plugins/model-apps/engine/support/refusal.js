'use strict';
// The build's deterministic refusal, moved unchanged out of host/retry-policy.js (which re-exports both): a module that only refuses —
// the phase list (support/stages.js), read by every entry script — takes it from here without loading the retry policy and the HTTP
// client the policy reads answers through.

// An error that says a run again cannot change it. `refusal` makes one; `neverRetry` marks one that exists. The message is the maker's to read and nobody's to judge.
function refusal(message, props = {}) {
  const { cause, ...rest } = props;
  return Object.assign(new Error(message, cause === undefined ? undefined : { cause }), { transient: false }, rest);
}
function neverRetry(error) {
  if (error && typeof error === 'object') error.transient = false;
  return error;
}

module.exports = { refusal, neverRetry };
