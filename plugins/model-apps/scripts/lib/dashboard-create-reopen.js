'use strict';
// The create reopen of a dashboard the service protection limits refused (its rules: dashboards/dashboard-create-reopen.js). It reads
// nothing but what it is handed, so this path hands on its members as they are.
const { provenRefusedCreate, reopenedDraft, rateLimitedWords } = require('../../engine/features/dashboards/dashboard-create-reopen.js');

module.exports = { provenRefusedCreate, reopenedDraft, rateLimitedWords };