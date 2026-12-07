'use strict';
// Preloaded (`--require`) into a spawned command line: this plugin's own manifests (.plugin/plugin.json and .claude-plugin/plugin.json)
// read as they are but with `version` replaced by MANIFEST_VERSION (a JSON value, e.g. `""` or `"not-a-version"`), as on an install
// whose manifest was hand-edited or half-written: readable, its version unusable (scripts/host/app-spec.js pluginVersion). Every other
// file reads as it does.
const { PLUGIN_ROOT } = require('./plugin-root.js');
const fs = require('node:fs');
const path = require('node:path');

// MANIFEST_ROOT: another plugin folder whose manifests to change instead of this one's (a command line exported from another commit
// reads its own, record-download-oracle.js --scripts).
const ROOT = process.env.MANIFEST_ROOT ? path.resolve(process.env.MANIFEST_ROOT) : path.resolve(PLUGIN_ROOT);
const MANIFESTS = new Set(['.plugin', '.claude-plugin'].map((dir) => path.join(ROOT, dir, 'plugin.json').toLowerCase()));
const VERSION = JSON.parse(process.env.MANIFEST_VERSION);
const readFileSync = fs.readFileSync;
fs.readFileSync = function manifestVersion(file, ...rest) {
  const read = readFileSync.call(this, file, ...rest);
  if (typeof file !== 'string' || !MANIFESTS.has(path.resolve(file).toLowerCase())) return read;
  const manifest = JSON.parse(Buffer.isBuffer(read) ? read.toString('utf8') : read);
  const text = JSON.stringify({ ...manifest, version: VERSION }, null, 2);
  return Buffer.isBuffer(read) ? Buffer.from(text) : text;
};
