'use strict';
// A workflow row's two states as the App Spec and the workflow driver name them (a business process flow's `status`).
// Shared by the contract's BPF validation and scripts/host/workflow-drive.js, which drives a row to one of them.
const ACTIVE = 'Active';
const DRAFT = 'Draft';

module.exports = { ACTIVE, DRAFT };
