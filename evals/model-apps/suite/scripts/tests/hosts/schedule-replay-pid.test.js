'use strict'; // @test area=hosts layer=recorded kind=golden
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// TRACE PROCESS IDS: the replays and data-fix parity probes mask process ids only at the sites in helpers/trace-pid.js.
// When the mask matched the id anywhere between two separators, a run whose process id equalled a whole group of a fixture's GUID
// (2988 in an attribute's metadata id, 9112 in a page's id) printed that GUID as `…-<pid>-…`, and the held replays differed from their
// recordings on such a run only. The whole check runs here under planted process ids — those two, and 98, a run of digits inside an id
// in the recordings — so a mask that reaches past the run's own sites fails on every run, not only when the system hands out such an id.
// Each check runs with a temporary directory of its own. A planted id names no live process, and the plugin's throwaway workspaces
// are named for the pid that made them (`<prefix>-<pid>-<six characters>`, host/temp-workspace.js): in the shared temporary directory a
// sweep by any concurrent run takes such a live workspace as a killed run's leftover, and the child's own sweep works through other
// runs' leftovers — either changes the seeded run's file history. Measured alongside the other replay files: with the shared directory
// a check differed (only in the random part of a temporary name) in each of three runs; with a private directory, in none of three.
// On Windows each check also has the first rename of a downloaded page tree into place refused once with EPERM
// (helpers/planted-rename-lock-preload.js). This file runs beside other I/O-heavy files in the hosts area, and on a loaded machine
// another process briefly holding the folder just written refused that rename now and then: the product waits it out
// (host/rename-retry.js, Windows only), and the trace's refused attempt made the check differ. Planting it makes that run every time,
// so the comparison's rule for a rename waited out (replay-trace.js foldRetriedRenames) is held here, not only when a lock happens.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { masker } = require('../helpers/replay-trace.js');
const { recordingsSkip } = require('../helpers/recordings-dir.js');

const skip = recordingsSkip('schedule-replay');
const PLANTED = [2988, 9112, 98];
// Off Windows the product makes one attempt at a rename, so a refusal there would fail the download rather than be waited out.
const PLANT_LOCK = process.platform === 'win32';

test('the process id is masked in the fields and temporary names that carry it, and in no GUID or other digits', () => {
  const mask = masker({ pid: 2988 });
  const masked = {
    '{"pid":2988,"at":1}': '{"pid":<pid>,"at":1}',
    'pid=2988': 'pid=<pid>',
    'download/.download-pages.2988.0f2259de.tmp/.pages-replace.2988.75c91629.tmp/new': 'download/.download-pages.<pid>.0f2259de.tmp/.pages-replace.<pid>.75c91629.tmp/new',
    'app/.app-spec.json.2988.promote.tmp': 'app/.app-spec.json.<pid>.promote.tmp',
    'cache.json.tmp.2988.3': 'cache.json.tmp.<pid>.3',
    'genpage-2988-a1B2c3': 'genpage-<pid>-a1B2c3',
    '.hold-0a1b2c3d-2988-abcdef': '.hold-0a1b2c3d-<pid>-abcdef',
    'snapshot.cleared-2988-k3j4h5g6': 'snapshot.cleared-<pid>-k3j4h5g6',
  };
  for (const [text, expected] of Object.entries(masked)) assert.equal(mask(text), expected, text);
  const kept = [
    '8d47c5a6-b91c-45c5-2988-031a985051f2',
    '{8D47C5A6-2988-45C5-9112-031A985051F2}',
    'EntityDefinitions(LogicalName=\'contoso_task\')/Attributes(2988abcd-0000-0000-0000-000000000000)',
    'version 1.2988.3',
    '12988.tmp',
    'id-2988-31a985051f2',
  ];
  for (const text of kept) assert.equal(mask(text), text, text);
});

for (const pid of [8000, 4000]) {
  test(`parity probes keep GUID groups that equal PID ${pid} without exposing PID-bearing names`, () => {
    const planted = path.join(SORTED_TESTS_DIR, 'helpers', 'planted-pid-preload.js');
    const parity = path.join(SORTED_TESTS_DIR, 'helpers', 'data-fix-parity-preload.js');
    const root = makeTempDir(`parity-pid-${pid}-`);
    const app = path.join(root, 'app');
    const tmp = path.join(root, 'tmp');
    fs.mkdirSync(app);
    fs.mkdirSync(tmp);
    const entry = path.join(app, '.data-fix', '00000000-0000-4000-8000-000000000003', 'plan.json');
    const workspace = path.join(tmp, `data-fix-${pid}-000001`, `.owner.json.${pid}.cx4dcpk2fae.tmp`);
    const hold = path.join(tmp, `.hold-0a1b2c3d-${pid}-1c94d8`);
    const proc = `/proc/${pid}/stat`;
    const status = `/proc/${pid}/status`;
    const trace = path.join(root, 'trace.json');
    const r = spawnSync(process.execPath, ['--require', planted, '--require', parity, '--eval',
      'for (const file of process.argv.slice(1)) require("node:fs").existsSync(file)',
      entry, workspace, hold, proc, status], {
      env: {
        ...process.env, PLANTED_PID: String(pid), TEMP: tmp, TMP: tmp, TMPDIR: tmp, FAKE_DATA_FIX_PLUGIN: PLUGIN_ROOT,
        PARITY_CLOCK_AT: '2025-01-02T03:04:05.000Z', PARITY_APP: app, PARITY_TRACE: trace,
      },
      encoding: 'utf8',
    });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(JSON.parse(fs.readFileSync(trace, 'utf8')), {
      modules: ['<helpers>/planted-pid-preload.js', '<helpers>/data-fix-parity-preload.js'],
      probes: [
        ['existsSync', '<app>/.data-fix/00000000-0000-4000-8000-000000000003/plan.json'],
        ['existsSync', '<tmp>/data-fix-<pid>-000001/.owner.json.<pid>.cx4dcpk2fae.tmp'],
        ['existsSync', '<tmp>/.hold-0a1b2c3d-<pid>-1c94d8'],
        ['existsSync', '/proc/<pid>/stat'],
        ['existsSync', status],
      ],
    }, `parity trace with PID ${pid}`);
  });
}

for (const pid of PLANTED) {
  test(`every recorded replay gives its recorded trace when the run's process id is ${pid}`, { timeout: 10 * 60 * 1000, skip }, () => {
    const plugin = path.join(PLUGIN_ROOT);
    const tmp = makeTempDir(`planted-pid-${pid}-`);
    // The mark is kept out of `tmp`, which the product's own temporary-folder sweep works through. Off Windows nothing is planted.
    const mark = PLANT_LOCK ? path.join(makeTempDir(`planted-lock-${pid}-`), 'planted.txt') : null;
    const lock = PLANT_LOCK ? ['--require', path.join(SORTED_TESTS_DIR, 'helpers', 'planted-rename-lock-preload.js')] : [];
    const r = spawnSync(process.execPath, ['--require', path.join(SORTED_TESTS_DIR, 'helpers', 'planted-pid-preload.js'), ...lock, path.join(SORTED_TESTS_DIR, 'record-schedule-replays.js'), '--check'], {
      cwd: plugin,
      env: { ...process.env, PLANTED_PID: String(pid), ...(mark ? { PLANTED_RENAME_LOCK_MARK: mark } : {}), TEMP: tmp, TMP: tmp, TMPDIR: tmp },
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    });
    const verdicts = r.stdout.split('\n').filter((line) => /^\S.*: \S/.test(line) && !line.startsWith('recordings:'));
    assert.ok(verdicts.length > 0, `no verdicts printed:\n${r.stdout}\n${r.stderr}`);
    const differing = verdicts.filter((line) => !/: (identical|sequential)\b/.test(line));
    assert.deepEqual(differing, [], `with process id ${pid}:\n${r.stdout.slice(0, 8000)}\n${r.stderr.slice(0, 2000)}`);
    assert.equal(r.status, 0, `record-schedule-replays --check exited ${r.status}:\n${r.stdout.slice(0, 8000)}\n${r.stderr.slice(0, 2000)}`);
    if (mark) assert.ok(fs.existsSync(mark), 'the planted lock refused no rename: no page tree was swapped into place, so the check did not hold the rule');
  });
}
