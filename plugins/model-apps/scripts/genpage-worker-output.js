#!/usr/bin/env node
'use strict';
// Validate page-builder worker output before the orchestrator accepts it.
//
// A partially written `.tsx` can still contain the token `export default`, so existence plus a token
// scan is not enough. This script reuses the dependency-free TSX lexer that already protects
// promote-intent-pages.js, giving the AI orchestration an executable yes/no gate before it decides
// whether to run the inline fallback.

// The gate itself - the stamp, the check and every message - is engine/features/pages/worker-output.js; this entry parses the flags,
// prints the result and sets the exit code, and composes the gate's Node ports (scripts/host/worker-output-node.js) at the call.
const fs = require('node:fs');
const path = require('node:path');
// The structural gate is shared with promote-intent-pages.js (see host/page-structure.js).
const { pageStructureProblems: structuralProblems } = require('./host/page-structure.js');
const { makeWritesBlocking, composedJson } = require('./host/output-redaction.js');

// The sidecar's suffix: `.<name>.dispatch-stamp.json` beside the page.
const { STAMP_SUFFIX } = require('../engine/features/pages/worker-output.js');

// What the gate's host works with, taken now, when this script is loaded, as the gate always took them: the `fs` and `path` modules
// (their methods are looked up at each call) and the page readers host/page-structure.js fixed as it loaded (host/host-page-views.js).
const NODE = Object.freeze({ fs, path, pageViews: require('./host/host-page-views.js').structureViews() });
const host = () => require('./host/worker-output-node.js').workerOutputHost(NODE);

// The library surface keeps the base's names and arity; each reads its argument's fields once, here, and hands the gate a plain record.
function stampPageTarget({ filePath }) {
  return host().stampPageTarget({ filePath });
}

function validatePageOutput({ filePath, typescript }) {
  return host().validatePageOutput({ filePath, typescript });
}

function parseArgv(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--file') {
      out.filePath = argv[i + 1];
      i += 1;
    } else if (argv[i] === '--stamp') {
      out.stamp = true;
    }
  }
  return out;
}

function main() {
  const args = parseArgv(process.argv.slice(2));
  const result = args.stamp ? stampPageTarget(args) : validatePageOutput(args);
  // The result quotes the path it was given and the page's problems, and the process exits right after it:
  // the write is made blocking first, or a pipe on Linux and macOS takes only what fits at once (host/output-redaction.js).
  makeWritesBlocking(process.stdout, process.stderr);
  process.stdout.write(composedJson(result) + '\n');
  process.exit(result.ok ? 0 : 3);
}

if (require.main === module) main();

module.exports = { validatePageOutput, stampPageTarget, structuralProblems, STAMP_SUFFIX };
