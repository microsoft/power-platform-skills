'use strict';
// The halt the build stops with.
// Kept out of entity-provision.js so a module that only raises or recognises a halt does not load the build's provisioning code.
const { RETRY } = require('../../engine/transport/retry-policy.js');

// A halt the build stops with. `retry` is the halt's policy for the build's own re-run (retry-policy.js), decided where it is raised: RETRY.NEVER (a run again cannot change it — marks the halt
// `transient: false`, which the retry check has always read) or RETRY.SERVICE (it wraps a failure of the service: the status and words of that failure decide, never this halt's message, which quotes
// what the maker named). `retryText` is what the halt declares as the service's own words, `statusCode` the status the service answered, when a halt has no failure to carry them as its `cause`.
// A halt raised with no policy is judged by the failure it wraps and nothing else: its own message is never read.
class BuildHalt extends Error {
  constructor(message, { phase, code, recoverable = false, cause, retry, retryText, statusCode } = {}) {
    super(message);
    this.name = 'BuildHalt';
    this.phase = phase;
    this.code = code;
    this.recoverable = recoverable;
    this.cause = cause;
    if (retry !== undefined) {
      if (retry !== RETRY.NEVER && retry !== RETRY.SERVICE) throw new TypeError(`BuildHalt: unknown retry policy ${JSON.stringify(retry)} (halt ${code}): use RETRY.NEVER or RETRY.SERVICE (lib/retry-policy.js)`);
      this.retry = retry;
      if (retry === RETRY.NEVER) this.transient = false;
    }
    if (retryText !== undefined) this.retryText = String(retryText);
    if (statusCode !== undefined) this.statusCode = statusCode;
  }
}

module.exports = { BuildHalt };
