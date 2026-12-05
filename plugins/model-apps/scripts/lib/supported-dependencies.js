'use strict';

// Kept for released paths. Released versions named this path as the source of truth for the dependency versions of generated pages: the
// genpage skill, the page builder agent, references/rules.md and references/supported-dependencies.md ("Source of truth:
// scripts/lib/supported-dependencies.js"). A session that read one of them, or a maker following one, may still open or require this path
// after the plugin updates.
//
// It holds no logic, and it IS the export object of engine/features/pages/supported-dependencies.js (where plugin code requires it), not
// a copy, so a member replaced through this path is the member every other importer sees. Node's CommonJS export reader follows
// `module.exports = require(...)` as a re-export, so an ES module importing this path still gets every name by name.
module.exports = require('../../engine/features/pages/supported-dependencies.js');
