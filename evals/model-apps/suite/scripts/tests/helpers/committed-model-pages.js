'use strict';

const { execFileSync } = require('node:child_process');
const { REPO_ROOT } = require('./plugin-root.js');

// Only tracked files: the capture tests create and remove transient fixtures
// during a suite run. Other plugins' TSX is not input to the Model Apps gates.
function committedModelPages() {
  return execFileSync('git', ['ls-files', '-z', '--', ':(glob)plugins/model-apps/**/*.tsx', ':(glob)evals/model-apps/**/*.tsx'],
    { cwd: REPO_ROOT, encoding: 'utf8' }).split('\0').filter(Boolean);
}

module.exports = { committedModelPages };
