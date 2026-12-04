'use strict';
// The Node binding of configuration-create-state: its logic is engine/features/configuration/configuration-create-state.js, which
// takes its I/O as ports; this file hands it the Node ports (scripts/host/node/ports.js, and its `receipts` key, which
// host/configuration-create-recovery.js hands too) so every caller keeps the API it had. What the module does, and why, is said there.
const { nodePorts } = require('../host/node/ports.js');
const { receiptsPort } = require('../host/node/ports/receipts.js');
const {
  STATE_FILE, QUARANTINE_FILE_PREFIX, ARCHIVE_FILE_PREFIX, LIMITS, ROW_KINDS, ROOT_KINDS, FIELD_TYPES, CONFIGURATION_CREATE_STOP_CODES,
  configurationCreateHalt, isCanonicalGuid, createConfigurationCreateState,
} = require('../../engine/features/configuration/configuration-create-state.js');

// The lease helpers are taken HERE, when this module loads, as the module took them before it was split (host/record-lease.js says why).
const node = nodePorts({ leaseHelpersNow: true });
const state = createConfigurationCreateState({
  files: node.files, locks: node.locks, url: node.url, redact: node.redact, entropy: node.entropy, receipts: receiptsPort(),
});
const {
  validateKindTable, createStateContext, sameCreateStateContext, serializeCreateState, discoverConfigurationCreateState,
  readConfigurationCreateState, discoverConfigurationQuarantines, withCreateStateTransaction, prepareCreateUnit, sealCreateRow,
  markCreateRowVerified, sealNewRulePublication, markNewRulePublicationAcknowledged, completeCreateUnit, isLiveCreateHandle,
  prepareResolutionOffer, resolveResolutionOffer, offerTokenMatches, quarantineUnreadableReceipt, assertConfigurationCreateWorkspaceClearable,
  copyPublicProjection,
} = state;

// Before the split a Buffer was parsed as it is and anything else as String(value): a plain Uint8Array included, which the engine
// half takes as bytes. Keep the old reading here.
const parseCreateState = (bytes, options) => state.parseCreateState(Buffer.isBuffer(bytes) ? bytes : String(bytes), options);

// The names are exported as one object literal of names, in the order the module had before it was split: Node finds a CommonJS
// module's named exports for an ESM `import { name }` only in that shape (a spread or a computed value hides them).
module.exports = {
  STATE_FILE,
  QUARANTINE_FILE_PREFIX,
  ARCHIVE_FILE_PREFIX,
  LIMITS,
  ROW_KINDS,
  ROOT_KINDS,
  FIELD_TYPES,
  CONFIGURATION_CREATE_STOP_CODES,
  configurationCreateHalt,
  validateKindTable,
  createStateContext,
  sameCreateStateContext,
  parseCreateState,
  serializeCreateState,
  discoverConfigurationCreateState,
  readConfigurationCreateState,
  discoverConfigurationQuarantines,
  withCreateStateTransaction,
  prepareCreateUnit,
  sealCreateRow,
  markCreateRowVerified,
  sealNewRulePublication,
  markNewRulePublicationAcknowledged,
  completeCreateUnit,
  isLiveCreateHandle,
  prepareResolutionOffer,
  resolveResolutionOffer,
  offerTokenMatches,
  quarantineUnreadableReceipt,
  assertConfigurationCreateWorkspaceClearable,
  // For the recovery module: the closed public-projection check and the canonical GUID test it shares.
  copyPublicProjection,
  isCanonicalGuid,
};