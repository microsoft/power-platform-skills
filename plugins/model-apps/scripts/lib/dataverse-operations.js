'use strict';

// Kept for released paths. Released versions named this path as the reviewed catalogue of built-in Dataverse operations a page may bind
// (references/dataverse-operations.md).
// A session that read one of them, or a maker following one, may still open or require this path after the plugin updates.
//
// It holds no logic: the module is engine/contract/dataverse-operations.js, and plugin code requires it there. A caller that requires this path gets the very
// same functions and objects (one module instance). The names are written out one by one so an ES module importing this path sees each
// of them.
const {
  CATALOGUE_VERSION,
  REVIEWED_OPERATION_NAMES,
  AUTHORING_CODES,
  getReviewedDataverseOperation,
  getDataverseOperationCatalogue,
  toActionBinding,
  validateReviewedDataverseBinding,
} = require('../../engine/contract/dataverse-operations.js');

module.exports = {
  CATALOGUE_VERSION,
  REVIEWED_OPERATION_NAMES,
  AUTHORING_CODES,
  getReviewedDataverseOperation,
  getDataverseOperationCatalogue,
  toActionBinding,
  validateReviewedDataverseBinding,
};
