'use strict';
// This plugin's manifest version: .plugin/plugin.json, else the legacy .claude-plugin/plugin.json, else null. A manifest that cannot
// be read or parsed, or holds no string version, sends the read to the next one. `fs.readFileSync` is looked up at call time: tests
// stub it to simulate an unreadable manifest. It is a module of its own so the Node engine host (host/engine-node-core.js) can read
// the version without loading the App Spec contract, which an engine that runs no spec operation never needs; app-spec.js reads it
// here too, so there is one reader.
const fs = require('node:fs');
const path = require('node:path');

function readPluginVersion() {
  for (const rel of [['..', '..', '.plugin', 'plugin.json'], ['..', '..', '.claude-plugin', 'plugin.json']]) {
    try {
      const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, ...rel), 'utf8'));
      if (manifest && typeof manifest.version === 'string') return manifest.version;
    } catch { /* try the next location */ }
  }
  return null;
}

module.exports = { readPluginVersion };
