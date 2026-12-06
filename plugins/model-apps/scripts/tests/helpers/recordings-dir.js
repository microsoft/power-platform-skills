'use strict';

const fs = require('node:fs');
const path = require('node:path');

const PLUGIN_DIR = path.resolve(__dirname, '..', '..', '..');

function evalsDir(pluginDir = PLUGIN_DIR) {
  return path.resolve(pluginDir, '..', '..', 'evals', 'model-apps');
}

function recordingsDir(name, pluginDir = PLUGIN_DIR) {
  return path.join(evalsDir(pluginDir), 'engine', 'recordings', name);
}

function recordingsSkip(name) {
  // An installed plugin has no eval tree. If the dataset is present, missing files inside it must still fail.
  if (fs.statSync(recordingsDir(name), { throwIfNoEntry: false })) return false;
  return `${name} recordings are not installed with the plugin (requires the repository checkout)`;
}

module.exports = { evalsDir, recordingsDir, recordingsSkip };
