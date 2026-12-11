'use strict';
// Preload that records every spec the test suite hands the App Spec contract, as input for app-spec-contract-corpus.js.
//
//   set APP_SPEC_RECORD_DIR=<folder>
//   set NODE_OPTIONS=--require=<path to this file>
//   node --test scripts/tests/<the suites that call validateAppSpec / lintAppSpec / migrateAppSpec>
//   node scripts/tests/helpers/app-spec-contract-corpus.js --write <folder>
//
// NODE_OPTIONS reaches the CLI scripts the tests spawn as well. Each process appends one JSON line per call to a file of its
// own. A spec is serialized BEFORE the call, since the migrator rewrites its input; a spec that is not JSON (a cycle) is skipped.
const { PLUGIN_ROOT } = require('./plugin-root.js');
const fs = require('node:fs');
const path = require('node:path');

const dir = process.env.APP_SPEC_RECORD_DIR;
if (dir) {
  fs.mkdirSync(dir, { recursive: true });
  const out = path.join(dir, `${process.pid}-${Date.now()}.jsonl`);
  const record = (fn, args) => {
    try { fs.appendFileSync(out, `${JSON.stringify({ fn, args })}\n`); } catch { /* not JSON, or the folder went away */ }
  };
  const wrap = (exportsObject, name, fn) => {
    const original = exportsObject[name];
    exportsObject[name] = function recorded(...args) {
      record(fn, args);
      return original.apply(this, args);
    };
  };
  const lib = path.join(PLUGIN_ROOT, 'scripts', 'lib');
  wrap(require(path.join(lib, '..', 'host', 'app-spec.js')), 'validateAppSpec', 'validate');
  wrap(require(path.join(lib, '..', 'host', 'app-spec.js')), 'migrateAppSpec', 'migrate');
  wrap(require(path.join(lib, '..', '..', 'engine', 'contract', 'spec-lint.js')), 'lintAppSpec', 'lint');
}
