'use strict';
// Preload (`node --require`) that refuses the FIRST rename of a downloaded page tree into place once, with EPERM, the way Windows
// refuses it while another process (an antivirus or indexer scan, another test's I/O on the same volume) briefly holds the folder just
// written. For schedule-replay-pid.test.js: the hosts area runs that file beside other I/O-heavy files, and on a loaded Windows
// machine the swap of host/node/page-tree-swap.js (step 5) was refused now and then. The product waits that out (host/rename-retry.js
// renameWithRetry, Windows only), so the download is unchanged, but the replay's trace also records the refused attempt:
//   file rename FAILED EPERM download/.pages-replace.<pid>.75c91629.tmp/new -> download/pages
//   file rename download/.pages-replace.<pid>.75c91629.tmp/new -> download/pages
// A test cannot wait for a scanner to take the lock, so this plants it on every run: the replay's text must count the refused attempt
// and its retry as the one rename it is (helpers/replay-trace.js foldRetriedRenames).
//
// The raw call it refuses, with the swap folder's name as host/node/page-tree-swap.js makes it (`.<prefix>.<pid>.<8 hex>.tmp`):
//   renameSync('<out>\\.pages-replace.2988.75c91629.tmp\\new', '<out>\\pages')
// Every other rename, and every later one of the page tree, goes through. PLANTED_RENAME_LOCK_MARK names a file this writes when it
// has refused one, so the test can tell that the lock was planted rather than pass without it.
const fs = require('node:fs');
const path = require('node:path');

const mark = process.env.PLANTED_RENAME_LOCK_MARK;
if (!mark) throw new Error('planted-rename-lock-preload: PLANTED_RENAME_LOCK_MARK must name the file to write when the lock is planted');
// Taken before anything else is loaded: the replay later puts spies in place of fs's functions, and the mark is not part of a trace.
const writeMark = fs.writeFileSync;
const rename = fs.renameSync;
const SWAP = /^\.pages-replace\.\d+\.[0-9a-f]{8}\.tmp$/;
let planted = false;

fs.renameSync = function renameSync(from, to) {
  if (!planted && typeof from === 'string' && typeof to === 'string'
    && path.basename(from) === 'new' && SWAP.test(path.basename(path.dirname(from))) && path.basename(to) === 'pages') {
    planted = true;
    writeMark(mark, `${path.basename(path.dirname(from))}/new -> pages\n`);
    // The fields Node's own refusal carries (errno -4048 is UV_EPERM on Windows), so the product sees what Windows would hand it.
    const error = new Error(`EPERM: operation not permitted, rename '${from}' -> '${to}'`);
    Object.assign(error, { errno: -4048, code: 'EPERM', syscall: 'rename', path: from, dest: to });
    throw error;
  }
  return rename.apply(this, arguments);
};
