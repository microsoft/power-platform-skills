'use strict';

// The Node binding of engine/support/keep-primary.js: a failure that cannot be kept on the run's error is reported on stderr, as it
// always was. stderr is looked up at each report, not taken at load, so a test that replaces `process.stderr.write` sees the line.
// Kept for the Node callers that name no report of their own (lib/build-writer/pages.js, host/engine-build-deps.js).
const support = require('../../engine/support/keep-primary.js');

const reportToStderr = (line) => process.stderr.write(line);

function keepPrimary(primary, key, secondary, report = reportToStderr) {
  return support.keepPrimary(primary, key, secondary, report);
}

module.exports = { keepPrimary, reportToStderr };
