'use strict'; // @test area=download layer=entry kind=behaviour
// A download stages the pages it reads in a hidden folder inside <out>, `.download-pages.<pid>.<8 hex>.tmp`, and removes it when it is
// done. A download stopped part way (Ctrl+C, a closed terminal, a timeout) runs no clean-up, so its folder stayed in the maker's app
// folder, one more for each stopped run. Here the real command line downloads the `small` app (helpers/memory-budget.js) into an <out>
// that holds two such folders of a process that has exited and one of a process that still runs (this test's own). The exited one's folder
// that was last modified more than a day ago is removed; its folder modified a moment ago (it may be another machine's download into a
// shared folder) and the running one's — a download that may still be staging — are kept, and the download is otherwise the one it was.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { measure } = require('./helpers/memory-budget.js');
// Loaded at the top of the file, so its removal of the temp folders is the file's root hook.
const { makeTempDir } = require('./helpers/temp-dirs.js');

test('download: removes the staging folder a stopped download left in <out> a day ago, and keeps a newer one and one a running process owns', async () => {
  // A pid that named a process a moment ago and names none now: a child that has exited.
  const exited = spawnSync(process.execPath, ['-e', '']);
  assert.equal(exited.status, 0);
  const stale = `.download-pages.${exited.pid}.0a1b2c3d.tmp`;
  const recent = `.download-pages.${exited.pid}.0a1b2c3e.tmp`;
  const running = `.download-pages.${process.pid}.0a1b2c3d.tmp`;
  // Modified 25 hours ago (in seconds, as utimes takes them); the recent one keeps the time it was made.
  const dayAndHourAgo = Date.now() / 1000 - 25 * 60 * 60;
  const plant = (run) => {
    for (const name of [stale, recent, running]) {
      fs.mkdirSync(path.join(run, 'out', name, 'pages', 'p1'), { recursive: true });
      fs.writeFileSync(path.join(run, 'out', name, 'pages', 'p1', 'page.tsx'), 'left behind');
      if (name !== recent) fs.utimesSync(path.join(run, 'out', name), dayAndHourAgo, dayAndHourAgo);
    }
  };
  const root = makeTempDir('download-stale-stages-');
  const [control, planted] = await Promise.all([
    measure({ command: 'download', input: 'small', traceGc: false, root, keep: true }),
    measure({ command: 'download', input: 'small', traceGc: false, root, keep: true, prepare: plant }),
  ]);
  assert.equal(control.status, 0, control.stderr);
  assert.equal(planted.status, 0, planted.stderr);
  const outOf = (run) => fs.readdirSync(path.join(run, 'out')).sort();
  assert.deepEqual(outOf(planted.run), [...outOf(control.run), recent, running].sort(), 'the stopped download\'s old folder is gone; its recent one and the running one\'s stay');
  for (const name of [recent, running]) assert.equal(fs.readFileSync(path.join(planted.run, 'out', name, 'pages', 'p1', 'page.tsx'), 'utf8'), 'left behind');
  assert.equal(planted.requests, control.requests, 'the same requests');
  assert.equal(planted.stderr, control.stderr, 'nothing more is said');
});
