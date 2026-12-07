'use strict'; // @test area=support layer=unit kind=behaviour
// SCHEDULE REPLAY, A RENAME WAITED OUT: on Windows the product repeats a rename refused with a lock code (host/rename-retry.js) until a
// brief hold by another process ends, and the replay's trace records the refused attempt too. The comparison every recorded replay goes
// through (helpers/seeded-names.js isRecordedTrace) counts such attempts and the rename that followed them as that one rename
// (helpers/replay-trace.js foldRetriedRenames). These cases plant the trace text a waited-out rename prints, so they run the same on every
// system: the platform the comparison folds for is passed in, not taken from the machine. Each case of what must still differ is one
// way a real change could hide behind the fold.
const test = require('node:test');
const assert = require('node:assert/strict');
const { isRecordedTrace } = require('./helpers/seeded-names.js');
const { foldRetriedRenames } = require('./helpers/replay-trace.js');
const { RENAME_LOCK_CODES } = require('../../../../../plugins/model-apps/scripts/host/rename-retry.js');

const WIN = { platform: 'win32' };
const FROM = 'download/.pages-replace.<pid>.75c91629.tmp/new';
const TO = 'download/pages';
const SWAP = `file rename ${FROM} -> ${TO}`;
const refused = (code, from = FROM, to = TO) => `file rename FAILED ${code} ${from} -> ${to}`;
// A trace as renderTrace prints one (header, requests, records, outcome), the page tree swapped into place by a rename. `around`
// replaces the swap's line with the lines given; the header counts every `file` line, as renderTrace counts record operations.
function trace(around = [SWAP], { count } = {}) {
  const body = [
    's1 GET /appmodules(<new1>) #1a2b3c4d5e6f',
    '  <- s1 200 #0f1e2d3c4b5a',
    `file write ${FROM}/<page>/page.tsx #c0ffee00aa11`,
    ...around,
    'file remove download/.pages-replace.<pid>.75c91629.tmp/',
    'settled: answered',
    'end value #aa11bb22cc33',
  ];
  const records = count === undefined ? body.filter((l) => l.startsWith('file ')).length : count;
  return `# download: 1 sends, 1 releases, ${records} record operations\n${body.join('\n')}\n`;
}
const RECORDED = trace();
const NOT_WAITED_OUT = ['ENOENT', 'EXDEV', 'EEXIST', 'ENOSPC', 'error'].filter((code) => !RENAME_LOCK_CODES.has(code));

test('a rename refused with a lock code the product waits out, then repeated, compares as the one rename', () => {
  assert.ok(RENAME_LOCK_CODES.size > 0);
  for (const code of RENAME_LOCK_CODES) {
    const replayed = trace([refused(code), SWAP]);
    assert.equal(isRecordedTrace(RECORDED, replayed, WIN), true, code);
    assert.equal(foldRetriedRenames(replayed, WIN), RECORDED, `${code}: only the refused attempt is gone, and the header counts what is left`);
  }
  const [first, second = first] = [...RENAME_LOCK_CODES];
  assert.equal(isRecordedTrace(RECORDED, trace([refused(first), refused(second), refused(first), SWAP]), WIN), true, 'refused three times, then done');
  // A rename of a file that is not temporary prints its destination's content after it.
  const file = 'file rename .maker-workspace/a.json -> .maker-workspace/b.json #0a1b2c3d4e5f';
  assert.equal(isRecordedTrace(trace([file]), trace([refused(first, '.maker-workspace/a.json', '.maker-workspace/b.json'), file]), WIN), true);
  // A recording that itself holds a waited-out rename reads the same way.
  assert.equal(isRecordedTrace(trace([refused(first), SWAP]), RECORDED, WIN), true);
  // With the seeded names moved as well (seeded-names.js): both rules apply together.
  const moved = (text) => text.split('75c91629').join('2259de75');
  assert.equal(isRecordedTrace(RECORDED, moved(trace([refused(first), SWAP])), WIN), true);
});

test('what a waited-out rename does not explain still differs', () => {
  const [code] = [...RENAME_LOCK_CODES];
  const LINK = `file link ${FROM} -> ${TO}`;
  const TMP_WRITE = 'file write .maker-workspace/a.json #0a1b2c3d4e5f';
  const LOG = 'log ⟳ waiting for the page folder';
  const ELSEWHERE = `file rename ${FROM} -> download/pages-old`;
  // [recorded, replayed]. Where the case is about the rule alone, the replayed trace is its recording plus refused attempts.
  const differs = {
    // (a) the rename is refused for good: no repeat follows (the product gives up and the caller handles the error).
    'refused for good': [RECORDED, trace([refused(code)])],
    'refused, then refused for good': [RECORDED, trace([refused(code), refused(code)])],
    // (b) another or an extra operation.
    'an extra record after the repeat': [RECORDED, trace([refused(code), SWAP, `file write ${TO}/extra.tsx #0a1b2c3d4e5f`])],
    'a line between the refusal and the repeat': [trace([LOG, SWAP]), trace([refused(code), LOG, SWAP])],
    'an extra rename, not refused': [RECORDED, trace([SWAP, SWAP])],
    'a link refused and made again (the product never repeats one)': [trace([LINK]), trace([`file link FAILED ${code} ${FROM} -> ${TO}`, LINK])],
    'a temporary file renamed into place prints a write, which a write made instead would print too':
      [trace([TMP_WRITE, SWAP]), trace([refused(code, '.maker-workspace/a.json.tmp.<pid>.1', '.maker-workspace/a.json'), TMP_WRITE, SWAP])],
    // (c) the repeat is not the rename that was refused.
    'refused into another destination': [RECORDED, trace([refused(code, FROM, 'download/pages-old'), SWAP])],
    'refused from another source': [RECORDED, trace([refused(code, 'download/.pages-replace.<pid>.0f2259de.tmp/new'), SWAP])],
    'repeated into another destination': [trace([ELSEWHERE]), trace([refused(code), ELSEWHERE])],
    // The header must count what the trace holds once the refusal is gone.
    'a header that does not count the refused attempt': [RECORDED, trace([refused(code), SWAP], { count: 3 })],
  };
  // (d) a refusal the product does not wait out: one attempt, so a repeat is a change of the code under test.
  assert.ok(NOT_WAITED_OUT.length >= 3, 'the codes below are ones rename-retry.js does not wait out');
  for (const other of NOT_WAITED_OUT) differs[`refused with ${other}`] = [RECORDED, trace([refused(other), SWAP])];
  for (const [name, [recorded, replayed]] of Object.entries(differs)) {
    assert.notEqual(replayed, recorded, name);
    assert.equal(isRecordedTrace(recorded, replayed, WIN), false, name);
  }
});

test('off Windows a refused rename is never repeated by the product, so it is never folded', () => {
  const replayed = trace([refused([...RENAME_LOCK_CODES][0]), SWAP]);
  for (const platform of ['linux', 'darwin']) {
    assert.equal(isRecordedTrace(RECORDED, replayed, { platform }), false, platform);
    assert.equal(foldRetriedRenames(replayed, { platform }), replayed, platform);
  }
  // Without the option, the comparison folds as the machine it runs on.
  assert.equal(isRecordedTrace(RECORDED, replayed), process.platform === 'win32');
});
