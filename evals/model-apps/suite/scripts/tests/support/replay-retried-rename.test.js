'use strict'; // @test area=support layer=unit kind=behaviour
// SCHEDULE REPLAY, A RENAME WAITED OUT: on Windows the product repeats a rename refused with a lock code (host/rename-retry.js) until a
// brief hold by another process ends, and the replay's spies record the refused attempt too. A lifecycle replay's text counts such
// attempts and the rename that followed them as that one rename (helpers/replay-trace.js foldRetriedRenames, applied to the replay's
// events before they are rendered, helpers/replay-lifecycle.js), and is then compared as every recorded replay is
// (helpers/seeded-names.js isRecordedTrace). These cases plant the events a waited-out rename leaves, so they run the same on every
// system: the platform the fold is for is passed in, not taken from the machine. Each case of what must still differ is one way a real
// change could hide behind the fold. Nothing here touches the file system.
const test = require('node:test');
const assert = require('node:assert/strict');
const { renderTrace, foldRetriedRenames, renameRefusalLimit } = require('../helpers/replay-trace.js');
const { isRecordedTrace } = require('../helpers/seeded-names.js');
const retry = require('../../../../../../plugins/model-apps/scripts/host/rename-retry.js');

const { RENAME_LOCK_CODES } = retry;
const CODES = [...RENAME_LOCK_CODES];
const swapFolder = (hex) => `download/.pages-replace.${process.pid}.${hex}.tmp`;
const FROM = `${swapFolder('75c91629')}/new`;
const TO = 'download/pages';
// The file events the replay's spy records (helpers/schedule-replay.js moved()): `rel` is the destination, `failed` the error's code.
const move = (from = FROM, to = TO, extra = {}) => ({ type: 'file', op: 'rename', from, rel: to, ...extra });
const refused = (code, from = FROM, to = TO) => ({ type: 'file', op: 'rename', from, rel: to, failed: code });
const SWAP = move();
const LOG = { type: 'line', kind: 'log', text: 'waiting for the page folder' };

// One download's events, the page tree swapped into place by a rename; `around` stands where the swap is.
function events(around = [SWAP], hex = '75c91629') {
  const at = (e) => (e.from === FROM ? { ...e, from: e.from.replace('75c91629', hex) } : e);
  return [
    { type: 'file', op: 'write', rel: `${swapFolder(hex)}/new/home/page.tsx`, content: Buffer.from('export default 1;\n') },
    ...around.map(at),
    { type: 'file', op: 'remove', rel: `${swapFolder(hex)}/` },
    { type: 'settled', how: 'answered' },
  ];
}
const render = (list) => renderTrace({ events: list, sends: 0, releases: 0, value: { ok: true } }, { title: 'download' });
// A recording is the text of a replay that met no lock; a replay is folded for the platform given, as replay-lifecycle.js folds it.
const recorded = (around, hex) => render(events(around, hex));
const replayed = (around, { platform = 'win32', hex } = {}) => render(foldRetriedRenames(events(around, hex), { platform }));
const RECORDED = recorded([SWAP]);
const refusals = (n) => Array.from({ length: n }, (_, i) => refused(CODES[i % CODES.length]));

test('the bound is the product\'s: renameWithRetry succeeds after that many refusals and gives up after one more', () => {
  const limit = renameRefusalLimit();
  assert.ok(limit >= 1, 'the product waits out at least one refusal');
  // A rename refused `n` times, then done, through the product itself (Windows' path, a pause that returns at once). The process-wide
  // wait total is put back, so this spends nothing of it.
  const attempt = (n) => {
    let calls = 0;
    const fsImpl = { renameSync() { calls += 1; if (calls <= n) throw Object.assign(new Error('held'), { code: CODES[0] }); } };
    const waited = retry.setProcessWaitedMs(0);
    try {
      retry.renameWithRetry(fsImpl, 'from', 'to', { platform: 'win32', pause: () => {} });
      return 'done';
    } catch {
      return 'refused';
    } finally {
      retry.setProcessWaitedMs(waited);
    }
  };
  assert.equal(attempt(limit), 'done', `${limit} refusals are waited out`);
  assert.equal(attempt(limit + 1), 'refused', `${limit + 1} refusals are more than the product waits out`);
});

test('a rename refused with a lock code the product waits out, then repeated, compares as the one rename', () => {
  assert.ok(CODES.length > 0);
  for (const code of CODES) {
    assert.equal(replayed([refused(code), SWAP]), RECORDED, `${code}: only the refused attempt is gone, and the header counts what is left`);
    assert.equal(isRecordedTrace(RECORDED, replayed([refused(code), SWAP])), true, code);
  }
  assert.equal(replayed([...refusals(renameRefusalLimit()), SWAP]), RECORDED, 'as many refusals as the product waits out, codes mixed');
  // A rename of a file that is not temporary prints its destination's content after it (` #<digest>`).
  const file = move('.maker-workspace/a.json', '.maker-workspace/b.json', { content: Buffer.from('{"v":1}') });
  assert.equal(replayed([refused(CODES[0], '.maker-workspace/a.json', '.maker-workspace/b.json'), file]), recorded([file]));
  // With the seeded names moved as well (seeded-names.js): both rules apply together.
  assert.notEqual(replayed([refused(CODES[0]), SWAP], { hex: '2259de75' }), RECORDED);
  assert.equal(isRecordedTrace(RECORDED, replayed([refused(CODES[0]), SWAP], { hex: '2259de75' })), true);
  // A run longer than the product waits out is kept whole, so it still equals a recording of that same run.
  const tooMany = [...refusals(renameRefusalLimit() + 1), SWAP];
  assert.equal(replayed(tooMany), recorded(tooMany), 'a run that is not folded is not folded in part either');
});

test('with no refusal in it, a trace is compared exactly as before the fold: a carriage return still differs', () => {
  // Line ends are made LF where a recording is read from disk (replay-lifecycle.js readRecording), never in the comparison.
  const crlf = RECORDED.replace(/\n/g, '\r\n');
  assert.notEqual(crlf, RECORDED);
  assert.equal(isRecordedTrace(crlf, RECORDED), false, 'recorded CRLF, replayed LF');
  assert.equal(isRecordedTrace(RECORDED, crlf), false, 'recorded LF, replayed CRLF');
  assert.equal(isRecordedTrace(crlf, replayed([refused(CODES[0]), SWAP])), false, 'recorded CRLF, a refusal waited out');
  assert.equal(isRecordedTrace(RECORDED, RECORDED), true);
});

test('what a waited-out rename does not explain still differs', () => {
  const [code] = CODES;
  const LINK = move(FROM, TO, { op: 'link' });
  const TMP_WRITE = { type: 'file', op: 'write', rel: '.maker-workspace/a.json', content: Buffer.from('{}') };
  const ELSEWHERE = move(FROM, 'download/pages-old');
  const BACKUP = move('a', 'dest #backup');
  // [recorded around, replayed around]. Each replayed list is what a fold that wrongly dropped its refusals would turn into the
  // recorded one, so only a fold that keeps them makes the case differ.
  const differs = {
    // (a) the rename is refused for good: no repeat follows (the product gives up and the caller handles the error).
    'refused for good': [[], [refused(code)]],
    'refused twice, then for good': [[], [refused(code), refused(code)]],
    'done, then refused for good': [[SWAP], [SWAP, refused(code)]],
    // (b) another or an extra operation.
    'a line between the refusal and the repeat': [[LOG, SWAP], [refused(code), LOG, SWAP]],
    'a refused rename, then a link': [[LINK], [refused(code), LINK]],
    'a link refused and made again (the product never repeats one)': [[LINK], [{ ...refused(code), op: 'link' }, LINK]],
    'a temporary file renamed into place prints a write, which a write made instead would print too':
      [[TMP_WRITE], [refused(code, `.maker-workspace/a.json.tmp.${process.pid}.1`, '.maker-workspace/a.json'), TMP_WRITE]],
    // (c) the repeat is not the rename that was refused.
    'refused into another destination': [[SWAP], [refused(code, FROM, 'download/pages-old'), SWAP]],
    'refused from another source': [[SWAP], [refused(code, `${swapFolder('0f2259de')}/new`), SWAP]],
    'repeated into another destination': [[ELSEWHERE], [refused(code), ELSEWHERE]],
    'refused with no source recorded': [[SWAP], [{ ...refused(code), from: undefined }, SWAP]],
    // A path may read like trace syntax: paths are printed unquoted, so only the event's own fields tell these apart.
    'refused into `dest`, then a move into `dest #backup`': [[BACKUP], [refused(code, 'a', 'dest'), BACKUP]],
    'refused into `dest`, then a move into `dest #`': [[move('a', 'dest #')], [refused(code, 'a', 'dest'), move('a', 'dest #')]],
    'a successful move FROM a path that reads `FAILED EPERM a`': [[BACKUP], [move(`FAILED ${code} a`, 'dest'), BACKUP]],
    // More refusals than the product waits out before it gives up: that run cannot have ended in this rename, and none of it is
    // folded, so it reads neither as the rename alone nor as the rename after one refusal.
    'one refusal more than the product waits out': [[SWAP], [...refusals(renameRefusalLimit() + 1), SWAP]],
    'one refusal more than the product waits out, against a recording of one refusal':
      [[refused(CODES[0]), SWAP], [...refusals(renameRefusalLimit() + 1), SWAP]],
    // A path outside the app's folder is recorded as `(outside)` whatever it was, so two outside paths read as one.
    'refused from one outside path, then a move from another': [[move('(outside)', TO)], [refused(code, '(outside)', TO), move('(outside)', TO)]],
    'refused into one outside path, then a move into another': [[move(FROM, '(outside)')], [refused(code, FROM, '(outside)'), move(FROM, '(outside)')]],
  };
  // (d) a refusal the product does not wait out: one attempt, so a repeat is a change of the code under test.
  const notWaitedOut = ['ENOENT', 'EXDEV', 'EEXIST', 'ENOSPC', 'error'].filter((c) => !RENAME_LOCK_CODES.has(c));
  assert.ok(notWaitedOut.length >= 3, 'the codes below are ones rename-retry.js does not wait out');
  for (const other of notWaitedOut) differs[`refused with ${other}`] = [[SWAP], [refused(other), SWAP]];
  for (const [name, [before, after]] of Object.entries(differs)) {
    const recordedText = recorded(before);
    const replayedText = replayed(after);
    assert.notEqual(replayedText, recordedText, name);
    assert.equal(isRecordedTrace(recordedText, replayedText), false, name);
  }
  // The ambiguity the fold avoids: that successful move prints exactly the line a refusal prints.
  assert.equal(render([move(`FAILED ${code} a`, 'dest')]), render([refused(code, 'a', 'dest')]));
});

test('off Windows a refused rename is never repeated by the product, so it is never folded', () => {
  const list = events([refused(CODES[0]), SWAP]);
  for (const platform of ['linux', 'darwin']) {
    assert.equal(foldRetriedRenames(list, { platform }), list, platform);
    assert.equal(isRecordedTrace(RECORDED, replayed([refused(CODES[0]), SWAP], { platform })), false, platform);
  }
  // Without the option, the fold is for the machine it runs on.
  assert.equal(foldRetriedRenames(list).length, process.platform === 'win32' ? list.length - 1 : list.length);
});
