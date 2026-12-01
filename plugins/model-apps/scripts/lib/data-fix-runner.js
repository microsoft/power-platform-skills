'use strict';
// The Node binding of the bulk data repair (`scripts/data-fix.js plan|apply|resume|revert`): its logic is engine/data/fix-runner.js, which
// takes the operation folder's files, its clock and its private files and leases as ports; this file hands it the Node ones (the
// `files` and `clock` keys' modules, and the `operations` key's, which scripts/host/node/ports.js does not compose), so every caller
// keeps the API it had. What a data fix writes, records and refuses, and why, is said there.
const { filesPort } = require('../host/node/ports/files.js');
const { clockPort } = require('../host/node/ports/clock.js');
const { operationsPort } = require('../host/node/ports/operations.js');
const { MAX_ROWS, OPERATIONS_DIR, OPERATION_SUCCESS, DataFixRunnerError, canonical, checkRequest, readIdentity, createDataFixRunner } = require('../../engine/data/fix-runner.js');

const { planDataFix, approvePlan, applyApprovedPlan, resumeRemaining, revertApplied } = createDataFixRunner({ files: filesPort(), clock: clockPort(), operations: operationsPort() });

module.exports = {
  MAX_ROWS,
  OPERATIONS_DIR,
  OPERATION_SUCCESS,
  DataFixRunnerError,
  canonical,
  checkRequest,
  readIdentity,
  planDataFix,
  approvePlan,
  applyApprovedPlan,
  resumeRemaining,
  revertApplied,
};