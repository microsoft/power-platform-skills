'use strict';
// The state and value each declared status reason is built at. Moved unchanged out of entity-provision.js, which re-exports it, so
// that verify holds a deployed reason to the same pair without loading the provisioning engine. It lives in the contract's sample-row
// key module (engine/contract/sample-row-key.js), which compares the status a sample row declares by it; this is its features' name.

const { statusReasonTargets } = require('../../contract/sample-row-key.js');

module.exports = { statusReasonTargets };
