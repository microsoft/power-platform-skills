'use strict';
// The Node binding of configuration-create-recovery: its logic is engine/features/configuration/configuration-create-recovery.js,
// which takes its I/O as ports; this file hands it the receipt (lib/configuration-create-state.js, the Node binding every caller
// shares), the Node `files` and `receipts` keys, so every caller keeps the API it had. What the module does, and why, is said there.
const { filesPort } = require('../host/node/ports/files.js');
const { receiptsPort } = require('../host/node/ports/receipts.js');
const { createConfigurationCreateRecovery } = require('../../engine/features/configuration/configuration-create-recovery.js');
const state = require('./configuration-create-state.js');

const {
  createReadOnlyRecoveryContext, isReadOnlyRecoveryContext, observeRecordedUnit, inspectCreateUnit, prepareConfigurationResolution,
  resolveConfigurationResolution, assertDeferredUnitsExcluded, preflightConfigurationCreates, validateQuarantineAcknowledgment,
  isQuarantineAcknowledgment,
} = createConfigurationCreateRecovery({ files: filesPort(), receipts: receiptsPort(), state });

// One object literal of names, in the order the module had before it was split (Node finds a CommonJS module's named exports for an
// ESM `import { name }` only in that shape).
module.exports = {
  createReadOnlyRecoveryContext,
  isReadOnlyRecoveryContext,
  observeRecordedUnit,
  inspectCreateUnit,
  prepareConfigurationResolution,
  resolveConfigurationResolution,
  assertDeferredUnitsExcluded,
  preflightConfigurationCreates,
  validateQuarantineAcknowledgment,
  isQuarantineAcknowledgment,
};