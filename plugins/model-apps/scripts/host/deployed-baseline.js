'use strict';
// The Node host module of deployed-baseline: its logic is engine/state/deployed-baseline.js, which takes its files as a
// port; this file hands it Node's (scripts/host/node/ports.js), so every caller keeps the API it had. What the baseline is, and why,
// is said there.
const { nodePorts } = require('./node/ports.js');
const { annotateContentHashes, recordedContentSha } = require('../lib/content-hash.js');
const pure = require('../../engine/state/deployed-baseline.js');

const { deployedIdsFor, baselineForBuild } = pure;
// The spread reads every key of the set, so this module loads every composed adapter when it loads, as it did before the factory
// made its keys lazily: accepted, because the set is handed to the baseline's logic whole and narrowing it to the keys that logic
// reads is a change of its own, with its own proof.
const ports = Object.freeze({ ...nodePorts(), contentHashes: Object.freeze({ annotateContentHashes, recordedContentSha }) });
const baselinePath = (workspaceDir) => pure.baselinePath(workspaceDir, ports);
const confinedReader = (appDir) => pure.confinedReader(appDir, ports);
const writeBaseline = (workspaceDir, spec, options) => pure.writeBaseline(workspaceDir, spec, options, ports);
const readBaseline = (workspaceDir, options) => pure.readBaseline(workspaceDir, options, ports);

// The names are exported as one object literal of names, in the order the module had before it was split: Node finds a CommonJS
// module's named exports for an ESM `import { name }` only in that shape (a spread or a computed value hides them).
module.exports = { baselinePath, confinedReader, deployedIdsFor, writeBaseline, readBaseline, baselineForBuild };
