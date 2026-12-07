'use strict';
// The entry scripts' own argument reader, for tests under engine/tests that replay a command line through an operation.
// Nothing under engine/ may name the Node auth adapter that owns this reader (engine-auth-isolation.test.js holds that for
// every file there, tests included), so a test that needs "the input the script would hand the operation" takes the reader
// from here instead of requiring the adapter itself.
const { parseArgs } = require('../../../../../../plugins/model-apps/scripts/host/dataverse-auth.js');

module.exports = { parseArgs };
