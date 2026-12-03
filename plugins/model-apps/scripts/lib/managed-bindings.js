'use strict';
// The Node binding of the managed binding store. Its rules are engine/managed/managed-bindings.js createManagedBindings, made here
// once, when this module loads, over the Node file store (scripts/host/node/managed-bindings-store.js, through its port key's module); what the store does, and why,
// is said there. Every caller keeps the API it had: the same names, each the same kind of value, of the same length and name.
const { createManagedBindings } = require('../../engine/managed/managed-bindings.js');
const { managedBindingsPort } = require('../host/node/ports/managedBindings.js');
const managedBindingsStore = managedBindingsPort();

const {
  PREFIX, MAX_BYTES, PREPARE_RESERVE_BYTES, COMPLETION_BASE_BYTES, COMPLETION_MAX_BYTES, DECLARATION_MAX_BYTES, CODES, FAMILIES, ROW_FAMILIES,
  ROW_TABLE, ROW_PROOF_SCHEMA, SCHEMA_VERSION_ROWS, ROOT_KIND, storeFileName, parseEnvelope, classifyPersisted, discoverManagedStore,
  openManagedBindings, openManagedContext, managedManifestView, checkDeclaration, checkCompletionBytes, readManagedManifest,
  isStoreEnvironment, REQUEST_SHAPES, attemptProvenUnsent, readOnlyCapture, resumableCreate, rootCreateAcknowledged,
  dashboardCreateAcknowledged, dashboardCreateResumable, publicationRiskApproval, publicationRemedy, blockedPublication,
  RETIRED_GROUPS_KEPT, INCARNATIONS_KEPT,
} = createManagedBindings(managedBindingsStore);

// The names are exported as one object literal of names, in the order the module had before it was split: Node finds a CommonJS
// module's named exports for an ESM `import { name }` only in that shape (a spread or a computed value hides them).
module.exports = {
  PREFIX,
  MAX_BYTES,
  PREPARE_RESERVE_BYTES,
  COMPLETION_BASE_BYTES,
  COMPLETION_MAX_BYTES,
  DECLARATION_MAX_BYTES,
  CODES,
  FAMILIES,
  ROW_FAMILIES,
  ROW_TABLE,
  ROW_PROOF_SCHEMA,
  SCHEMA_VERSION_ROWS,
  ROOT_KIND,
  storeFileName,
  parseEnvelope,
  classifyPersisted,
  discoverManagedStore,
  openManagedBindings,
  openManagedContext,
  managedManifestView,
  checkDeclaration,
  checkCompletionBytes,
  readManagedManifest,
  isStoreEnvironment,
  REQUEST_SHAPES,
  attemptProvenUnsent,
  readOnlyCapture,
  resumableCreate,
  rootCreateAcknowledged,
  dashboardCreateAcknowledged,
  dashboardCreateResumable,
  publicationRiskApproval,
  publicationRemedy,
  blockedPublication,
  RETIRED_GROUPS_KEPT,
  INCARNATIONS_KEPT,
};
