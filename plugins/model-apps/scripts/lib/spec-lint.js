'use strict';

// Kept for released paths. Released versions named this path as the App Spec linter a spec is checked with before a build (references/app-spec-schema.md).
// A session that read one of them, or a maker following one, may still open or require this path after the plugin updates.
//
// It holds no logic: the module is engine/contract/spec-lint.js, and plugin code requires it there. A caller that requires this path gets the very
// same functions and objects (one module instance). The names are written out one by one so an ES module importing this path sees each
// of them.
const {
  lintAppSpec,
  NO_VALUE_OPS,
  KNOWN_FILTER_OPS,
} = require('../../engine/contract/spec-lint.js');

module.exports = {
  lintAppSpec,
  NO_VALUE_OPS,
  KNOWN_FILTER_OPS,
};
