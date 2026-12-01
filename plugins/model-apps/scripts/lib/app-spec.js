'use strict';
// The App Spec contract (engine/contract/app-spec.js) as Node callers use it: everything it exports, with the facts it cannot know
// by itself supplied here through engine/contract/app-spec-host.js — this plugin's own version, read from its manifest, and Node's
// URL parser (contract-host.js). The contract itself reads no file and keeps nothing between calls.
const fs = require('node:fs');
const path = require('node:path');
const contract = require('../../engine/contract/app-spec.js');
const { hostAppSpec } = require('../../engine/contract/app-spec-host.js');
const { parseUrl } = require('./contract-host.js');

// This plugin's manifest version: .plugin/plugin.json, else the legacy .claude-plugin/plugin.json, else null. A manifest that cannot
// be read or parsed, or holds no string version, sends the read to the next one. `fs.readFileSync` is looked up at call time: tests
// stub it to simulate an unreadable manifest. The host reads it once per load of this module (its cache), as this module did itself.
function readPluginVersion() {
  for (const rel of [['..', '..', '.plugin', 'plugin.json'], ['..', '..', '.claude-plugin', 'plugin.json']]) {
    try {
      const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, ...rel), 'utf8'));
      if (manifest && typeof manifest.version === 'string') return manifest.version;
    } catch { /* try the next location */ }
  }
  return null;
}

const host = hostAppSpec({ readPluginVersion, parseUrl });

module.exports = {
  ...contract,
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
