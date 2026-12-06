'use strict';
// Preloaded (`--require`) into a spawned command line: this plugin's own manifests (.plugin/plugin.json and .claude-plugin/plugin.json)
// cannot be read, as on an install whose manifests were removed or denied, so the running plugin's version is unknown
// (scripts/host/app-spec.js pluginVersion). Every other file reads as it does.
const { PLUGIN_ROOT } = require('./plugin-root.js');
const fs = require('node:fs');
const path = require('node:path');

// MANIFEST_ROOT: another plugin folder whose manifests to change instead of this one's (a command line exported from another commit
// reads its own, record-download-oracle.js --scripts).
const ROOT = process.env.MANIFEST_ROOT ? path.resolve(process.env.MANIFEST_ROOT) : path.resolve(PLUGIN_ROOT);
const MANIFESTS = new Set(['.plugin', '.claude-plugin'].map((dir) => path.join(ROOT, dir, 'plugin.json').toLowerCase()));
const readFileSync = fs.readFileSync;
fs.readFileSync = function unreadableManifest(file, ...rest) {
  if (typeof file === 'string' && MANIFESTS.has(path.resolve(file).toLowerCase())) {
    const error = new Error(`EACCES: permission denied, open '${file}'`);
    error.code = 'EACCES';
    throw error;
  }
  return readFileSync.call(this, file, ...rest);
};
