'use strict'; // @test area=hosts layer=recorded kind=golden
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// SCHEDULE REPLAY, HOST: a lock's owner record names the machine that wrote it — its host name and platform, and on Linux its pid
// namespace and the process's start (host/process-owner.js ownerStamp) — and a trace digests every record it writes. The recordings once
// digested the recording machine's values, so they replayed only on that machine: every hosted runner differed on each lock the
// lifecycle takes. The trace now masks those values (helpers/replay-trace.js OWNER_STAMP); this checks the mask on the records ownerStamp
// itself writes for other machines and platforms, and the whole check under a planted host name, with a temporary directory of its own
// for the reason schedule-replay-pid.test.js gives.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { masker } = require('../helpers/replay-trace.js');
const { ownerStamp } = require('../../../../../../plugins/model-apps/scripts/host/process-owner.js');
const { recordingsSkip } = require('../helpers/recordings-dir.js');

const skip = recordingsSkip('schedule-replay');

test('an owner record reads the same from any machine, and nothing else that names a host or a platform is masked', () => {
  const mask = masker({ pid: 4242 });
  // A lock's token as the leases write it: the stamp, then the random part they add.
  const lock = (deps) => JSON.stringify({ ...ownerStamp({ pid: 4242, now: () => 1700000000000, ...deps }), rnd: 'k3j2h1' });
  const recorder = lock({ hostname: () => 'recording-machine', platform: 'win32' });
  const expected = '{"v":1,"pid":<pid>,"at":<ms>,"host":"<host>","platform":"<platform>","rnd":"k3j2h1"}';
  assert.equal(mask(recorder), expected);
  const linux = lock({ hostname: () => 'ci-7', platform: 'linux', ns: 'pid:[4026531836]', startOf: () => ({ token: '0f8e7d6c-1111-4222-8333-944455556666:4711' }) });
  assert.match(linux, /"ns":"pid:\[4026531836\]","start":"0f8e7d6c-1111-4222-8333-944455556666:4711"/, 'the Linux record carries both members');
  for (const other of [lock({ hostname: () => 'runnervm-a1b2c3', platform: 'win32' }), lock({ hostname: () => 'Mac-runner.local', platform: 'darwin' }), linux]) {
    assert.equal(mask(other), expected, other);
  }
  assert.equal(mask(JSON.stringify({ ...ownerStamp({ pid: 4242, now: () => 1, hostname: () => 'h', platform: 'win32' }), lent: true })), '{"v":1,"pid":<pid>,"at":1,"host":"<host>","platform":"<platform>","lent":true}');
  for (const kept of ['{"host":"build-box","platform":"win32"}', '{"name":"x","host":"build-box"}', 'host=build-box platform=win32', '{"v":1,"pid":4242,"host":"build-box","platform":"win32"}']) {
    assert.equal(mask(kept), kept.replace('4242', '<pid>'), kept);
  }
});

test('every recorded replay gives its recorded trace when the machine has another host name', { timeout: 10 * 60 * 1000, skip }, () => {
  const plugin = path.join(PLUGIN_ROOT);
  const tmp = makeTempDir('planted-host-');
  const r = spawnSync(process.execPath, ['--require', path.join(SORTED_TESTS_DIR, 'helpers', 'planted-host-preload.js'), path.join(SORTED_TESTS_DIR, 'record-schedule-replays.js'), '--check'], {
    cwd: plugin,
    env: { ...process.env, PLANTED_HOST: 'another-machine-0042', TEMP: tmp, TMP: tmp, TMPDIR: tmp },
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  const verdicts = r.stdout.split('\n').filter((line) => /^\S.*: \S/.test(line) && !line.startsWith('recordings:'));
  assert.ok(verdicts.length > 0, `no verdicts printed:\n${r.stdout}\n${r.stderr}`);
  const differing = verdicts.filter((line) => !/: (identical|sequential)\b/.test(line));
  assert.deepEqual(differing, [], `with another host name:\n${r.stdout.slice(0, 8000)}\n${r.stderr.slice(0, 2000)}`);
  assert.equal(r.status, 0, `record-schedule-replays --check exited ${r.status}:\n${r.stdout.slice(0, 8000)}\n${r.stderr.slice(0, 2000)}`);
});
