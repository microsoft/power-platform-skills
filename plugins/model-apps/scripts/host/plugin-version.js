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

// The version as ONE fact per process, read on the first question and kept: the Node engine host (host/engine-node-core.js) and the
// App Spec binding (app-spec.js, whose host caches what this answers) both ask here, so a run reads the manifest once. Two caches
// read it twice — once for the engine, once when a spec's minimum version is judged — and a manifest replaced between the two reads
// (a plugin refresh overlapping a run) gave the run two different versions of itself. readPluginVersion never throws (every failure
// is a null), so the first answer, null included, is the one kept.
let fact;
function pluginVersionOnce() {
  if (fact === undefined) fact = { version: readPluginVersion() };
  return fact.version;
}

// app-spec.js hands its module here when it loads and reads the version through what this returns. Each load of that module kept a
// cache of its own before, and a test that loads it afresh (after stubbing the manifest read) is answered by a fresh read; so a
// LATER load of it starts a new fact, while its first load adopts the one the engine host may already have read.
let adoptedBy;
function adoptPluginVersion(binding) {
  if (adoptedBy !== undefined && adoptedBy !== binding) fact = undefined;
  adoptedBy = binding;
  return pluginVersionOnce;
}

module.exports = { readPluginVersion, pluginVersionOnce, adoptPluginVersion };
