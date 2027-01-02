'use strict';
// The test files whose answer does not depend on where they run, so CI runs them in two of its six cells and not in all of them: one
// Windows and one Linux cell, one on each Node version (.github/workflows/model-apps-script-tests.yml passes
// `run-tests.js --skip-two-cell-files` in the other four; run-tests.test.js holds the workflow to that). A run without the option - a
// developer's, and the two cells - runs them like any other file.
//
//   - area=architecture (the stamp on line 1): checks of the source text and the module graph. What can differ is how a system names paths
//     and which V8 loads the modules, and the two cells have both.
//   - LISTED: a bound on the memory a data fix's settlement holds, in bytes a row, measured the same way everywhere.
//
// A file that starts a process, writes files a system may treat differently or measures time belongs in every cell.
const { readStamp } = require('./test-stamp.js');

const OPTION = '--skip-two-cell-files';
const LISTED = Object.freeze(['scripts/tests/cli/data-fix-batch-journal-memory.test.js']);

const keyOf = (file) => String(file).replace(/\\/g, '/');

/** `files` without the two-cell ones; `read` answers a file's text. */
function withoutTwoCellFiles(files, read) {
  return files.filter((file) => {
    if (LISTED.includes(keyOf(file))) return false;
    const { stamp } = readStamp(read(file));
    return !(stamp && stamp.area === 'architecture');
  });
}

module.exports = { OPTION, LISTED, withoutTwoCellFiles };
