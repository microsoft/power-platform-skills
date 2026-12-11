'use strict';
// The App Spec contract: validate, migrate and lint an App Spec, and nothing else.
//
// Everything this module loads is under engine/contract/ and is PURE: no Node built-in, no `process`, no file, no clock,
// no randomness, no host global, and no state kept between calls. What the contract cannot know by itself — the running
// plugin's version, and a WHATWG URL parser — is passed into each call as `facts` (validateAppSpec's third argument):
//   { pluginVersion: '2.27.0', parseUrl: (text) => new URL(text) }
// so the same answer comes from Node (scripts/host/app-spec.js passes Node's), from a hosted runtime, or from a bare V8
// context. scripts/tests/app-spec-contract-purity.test.js holds the closure to that and runs the frozen corpus in a bare
// context.
const { validateAppSpec, migrateAppSpec, VALIDATION_PROFILES } = require('./app-spec.js');
const { lintAppSpec } = require('./spec-lint.js');

module.exports = { validateAppSpec, migrateAppSpec, lintAppSpec, VALIDATION_PROFILES };