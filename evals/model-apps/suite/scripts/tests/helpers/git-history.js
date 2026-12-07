'use strict';
// A read of a past release from this checkout's git history, for the tests that compare with it (helpers/previous-bundle.js,
// helpers/downgrade-release.js). Those tests skip where the history does not hold the release, and only there: a checkout
// without the commit (a shallow clone, a copy of the plugin outside a checkout) or a machine without git. Every other failure
// of git is not "no history". On a busy machine one such read failed for a moment, in one test file's process while another
// file read the same commit in the same run, and the eight tests of that file were skipped as if the history were absent: so
// any other failure is waited out briefly, by running the same read again (it is a read of the history and changes nothing),
// and then thrown with git's own message, which fails the tests rather than skips them.
//
// What git says when the history does not hold what is asked for, e.g.:
//   fatal: not a git repository (or any of the parent directories): .git
//   fatal: path 'plugins/x' does not exist in '<sha>'                  (a commit without the path)
//   fatal: path 'plugins/x' exists on disk, but not in '<sha>'         (cat-file of a commit the history does not hold)
//   fatal: not a tree object: <sha>                                    (archive of a commit the history does not hold)
//   fatal: Not a valid object name <sha>                               (a shallow clone)
const { spawnSync } = require('node:child_process');

const ABSENT = /not a git repository|not a valid object name|invalid object name|bad object|not a tree object|unknown revision|does not exist in '|exists on disk, but not in '/i;
const WAITS_MS = [250, 1000];
const pauseSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// The output of `git <args>`, or null where the history (or git) is not there; throws on any other failure.
function fromHistory(args, options = {}) {
  for (let attempt = 0; ; attempt += 1) {
    const r = spawnSync('git', args, { ...options, stdio: ['ignore', 'pipe', 'pipe'] });
    if (r.error && r.error.code === 'ENOENT') return null;
    if (!r.error && r.status === 0) return r.stdout;
    const stderr = String(r.stderr || '').trim();
    if (!r.error && ABSENT.test(stderr)) return null;
    if (attempt >= WAITS_MS.length) {
      const why = r.error ? r.error.message : `exit ${r.status}${r.signal ? `, signal ${r.signal}` : ''}: ${stderr}`;
      throw new Error(`git ${args.join(' ')} failed, and not because the history lacks it (${why})`);
    }
    pauseSync(WAITS_MS[attempt]);
  }
}

module.exports = { fromHistory };
