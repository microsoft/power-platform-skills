'use strict';

// Kept for released paths. Released versions named this path as the source of truth for the dependency versions of generated pages: the genpage skill, the page
// builder agent, references/rules.md and references/supported-dependencies.md ("Source of truth: scripts/lib/supported-dependencies.js").
// A session that read one of them, or a maker following one, may still open or require this path after the plugin updates.
//
// It holds no logic: the module is engine/features/pages/supported-dependencies.js, and plugin code requires it there. A caller that requires this path gets the very
// same functions and objects (one module instance). The names are written out one by one so an ES module importing this path sees each
// of them.
const {
  RUNTIME_DEPENDENCIES,
  DEV_DEPENDENCIES,
  DEFAULT_RUNTIME_KEYS,
  DEFAULT_DEV_KEYS,
  FEATURE_RUNTIME_KEYS,
  FEATURE_DEV_KEYS,
  buildDependencyMap,
  buildDevDependencyMap,
} = require('../../engine/features/pages/supported-dependencies.js');

module.exports = {
  RUNTIME_DEPENDENCIES,
  DEV_DEPENDENCIES,
  DEFAULT_RUNTIME_KEYS,
  DEFAULT_DEV_KEYS,
  FEATURE_RUNTIME_KEYS,
  FEATURE_DEV_KEYS,
  buildDependencyMap,
  buildDevDependencyMap,
};
