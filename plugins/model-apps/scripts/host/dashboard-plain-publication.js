'use strict';
// The plain path's dashboard create, publication and recovery (their rules: dashboards/dashboard-plain-publication.js), as the Node
// route reads them. ONE instance is made here, at load: the record each invocation keeps (by its build lease) and the claims it
// issues live as long as the process, as they did when they were this module's own, and the root's consumeOrdinaryClaim is this
// instance's, so it knows every claim this path issued.
//   contract  managed-feature-contract.js, the process's one contract (its settleSleep: the wait before a publish is read back)
//   journal   dashboard-create-journal.js, the record on disk
const contract = require('../lib/managed-feature-contract.js');
const journal = require('../lib/dashboard-create-journal.js');
const { createDashboardPlainPublication } = require('../../engine/features/dashboards/dashboard-plain-publication.js');

const { openPlainDashboardPublication, recoverRecordedDashboard, readSavedSystemForm, classifyCreateAnswer, consumeOrdinaryClaim } = createDashboardPlainPublication({ contract, journal });

module.exports = { openPlainDashboardPublication, recoverRecordedDashboard, readSavedSystemForm, classifyCreateAnswer, consumeOrdinaryClaim };
