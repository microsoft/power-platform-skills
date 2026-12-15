'use strict';
// Preloaded (`--require`) into a spawned command line: the managed download's fragments file is named for the moment it is written and
// 24 random bits (host/managed-fragments.js settleFragments, `managed-fragments-<UTC time>-<random>.json`), so two runs of one case
// would name it differently. This fixes both, through the function's own `now` and `suffix` options, before download-model-app.js
// takes settleFragments from the module; nothing else about the file, or the run, changes.
const { PLUGIN_ROOT } = require('./plugin-root.js');
const path = require('node:path');

// MANIFEST_ROOT: the plugin folder of the command line that runs (another commit's, record-download-oracle.js --scripts).
const ROOT = process.env.MANIFEST_ROOT ? path.resolve(process.env.MANIFEST_ROOT) : path.resolve(PLUGIN_ROOT);
const fragments = require(path.join(ROOT, 'scripts', 'host', 'managed-fragments.js'));
const settle = fragments.settleFragments;
fragments.settleFragments = (outDir, options = {}) => settle(outDir, { ...options, now: () => new Date('2026-01-01T00:00:00Z'), suffix: () => '000000' });