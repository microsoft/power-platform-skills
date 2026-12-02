'use strict';
// The file app.read writes the reconstructed spec to in the run's staging, as data: the operation's result schema names it when an
// engine is built, without loading the prior-snapshot readers (read/prior-snapshot.js, which takes it from here) that only a run uses.
const PRIOR_SPEC_PATH = 'app-spec.json';

module.exports = { PRIOR_SPEC_PATH };
