'use strict';
// The App Spec contract (engine/contract/app-spec.js) as Node callers use it: everything it exports, with the facts it cannot know
// by itself supplied here through engine/contract/app-spec-host.js - this plugin's own version, read from its manifest, and Node's
// URL parser (contract-host.js). The contract itself reads no file and keeps nothing between calls.
const contract = require('../../engine/contract/app-spec.js');
const { hostAppSpec } = require('../../engine/contract/app-spec-host.js');
const { parseUrl } = require('./contract-host.js');
// This plugin's manifest version (plugin-version.js): one fact per process, shared with the Node engine host, so a run reads the
// manifest once. A later load of this module starts a new fact, as each load kept its own cache before.
const { adoptPluginVersion } = require('./plugin-version.js');

const host = hostAppSpec({ readPluginVersion: adoptPluginVersion(module), parseUrl });
// Everything but the validator only app.plan's own copy on the stock build CLI route may take (engine/operations/app-plan.js).
const { validateStockBuildCliPlanCopyInternal: _stockPlanCopyOnly, ...general } = contract;

module.exports = {
  ...general,
  validateAppSpec: host.validateAppSpec,
  // The Node host hands the engine the same version (engine-node-core.js, the engine services), and lint-app-spec.js's report the
  // same facts, so a command line answers as it did before the engine judged specs itself.
  pluginVersion: host.pluginVersion,
  usablePluginVersion: host.usablePluginVersion,
  comparablePluginVersion: host.comparablePluginVersion,
  enginePluginVersion: host.enginePluginVersion,
  ownVersionWords: host.ownVersionWords,
  facts: host.facts,
  isSafeHttpUrl: host.isSafeHttpUrl,
};
