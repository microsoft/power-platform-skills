'use strict';

// Kept for released paths. Released versions named this path as the App Spec linter a spec is checked with before a build
// (references/app-spec-schema.md). A session that read it, or a maker following it, may still open or require this path after the plugin
// updates.
//
// It holds no logic, and it IS the export object of engine/contract/spec-lint.js (where plugin code requires it), not a copy, so a member
// replaced through this path is the member every other importer sees. Node's CommonJS export reader follows `module.exports = require(...)`
// as a re-export, so an ES module importing this path still gets every name by name.
module.exports = require('../../engine/contract/spec-lint.js');
