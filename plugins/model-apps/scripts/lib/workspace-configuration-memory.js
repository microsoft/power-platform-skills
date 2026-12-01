'use strict';
// The SDK workspace never holds sensitive configuration at rest (#846, #847): engine/transport/workspace-configuration-memory.js
// (bound for engine/transport/) holds the rules and the two listings of a file-backed storage's folders; this is its Node binding.
// The listings read folder names through a `files` port, and Node's is the call they made before the split, `fs.readdirSync(dir,
// { withFileTypes: true })` with `fs` read at call time (so a test's mock of it still applies) — the same call as the shared factory's
// `files.readdirEntries` (scripts/host/node/state-files.js). It is made here rather than taken from scripts/host/node/ports.js because
// loading that factory would add its lease helpers to the plan's closure, which reaches this module through lib/maker-sdk.js.
const fs = require('node:fs');
const memory = require('../../engine/transport/workspace-configuration-memory.js');

const nodeFiles = Object.freeze({ readdirEntries: (dir) => fs.readdirSync(dir, { withFileTypes: true }) });

module.exports = {
  ...memory,
  legacyConfigurationArtifacts: (storage) => memory.legacyConfigurationArtifacts(storage, nodeFiles),
  legacyCopyFolders: (storage) => memory.legacyCopyFolders(storage, nodeFiles),
};