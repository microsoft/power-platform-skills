'use strict';
// The reads of the hosted operations whose session is held to a list made for that one run, by operation id: `(input) => reads`, with the
// operation's admitted input (native-views.js openNative, for a row with `ownReads`; read-policy.js createReadPolicy). Only the public entry
// names this file (engine/index.js EMBEDDING), so the command line can load neither it nor what it names.

module.exports = Object.freeze({
  // The tables the spec has sample rows for, never one the operation names and never one whose list is empty, which the plan does not ask about.
  'data.plan': (input) => require('./data-plan-reads.js').createDataPlanReads(
    Object.entries(input.spec.sampleData || {}).filter(([, rows]) => Array.isArray(rows) && rows.length > 0).map(([name]) => name.toLowerCase()),
  ),
  'app.teardown.plan': (input) => {
    const { createTeardownInventoryReads, namesIn } = require('./teardown-inventory-reads.js');
    const { names, ids } = namesIn(require('../contract/app-spec.js').migrateAppSpec(input.spec), input.solutionId);
    return createTeardownInventoryReads(names, ids);
  },
  'app.list': (input) => require('./app-find-reads.js').createAppFindReads(input.app),
});
