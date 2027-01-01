'use strict'; // @test area=engine-core layer=unit kind=behaviour
// The managed binding store's hold of an attempt's exact send epoch through a synchronous hand-off (managed-bindings.js
// `holdEpoch`, host/managed-epoch-hold.js): the file reread under the record lease, the hand-off run once inside it, and
// the lease let go as soon as the hand-off returns. A run's check of the epoch before its socket is only a pre-check when
// it rereads the file without the lease: another run can claim the attempt between that read and the port call.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { openManagedBindings, CODES } = require('../../../../../../plugins/model-apps/scripts/host/managed-bindings.js');
const { withRecordLease } = require('../../../../../../plugins/model-apps/scripts/host/record-lease.js');
const path = require('node:path');
const R = require('../helpers/managed-rows.js');

const FORM = '11111111-1111-4111-8111-111111111111';
const TABLE = { type: 'table', table: 'account' };
const H = (c) => c.repeat(64);
const expected = () => ({ proofVersion: 1, proofSchema: 'form-v1', rootId: FORM, baseProofSha256: null, sentProjectionSha256: H('b'), preservationSha256: H('c'), baseObservation: null, children: [] });
// A lease that is tried once: a hold or a write that finds it taken answers busy at once instead of after a second of retries.
const open = (dir) => openManagedBindings({ workspaceDir: dir, environment: R.ENV, appUniqueName: R.APP, solutionUniqueName: R.SOL, deps: { lease: { attempts: 1, sleep() {} } } });
const codeOf = (fn) => { try { fn(); } catch (e) { return e.code || e.name; } return null; };
const locks = (dir) => fs.readdirSync(dir).filter((n) => n.endsWith('.lock'));

// A form attempt marked sending with a send window (epoch 1), as a run that claimed it first holds it.
function claimed({ observed = true } = {}) {
  const dir = makeTempDir('mb-epoch-hold-');
  const store = open(dir);
  const token = store.prepareAttempt({ family: 'form', key: 'account/main', baseGeneration: null, root: { kind: 'form', key: 'account/main', id: FORM }, knownScopes: [TABLE], declarationSha256: H('e'), publication: { scope: TABLE, state: 'owed' } });
  const { epoch } = store.markSending(token, expected(), observed ? { observed: true, claim: 'first' } : {});
  return { dir, store, token, epoch };
}

test('the hand-off runs once inside the lease on the exact epoch: a store write from inside it is refused busy and writes nothing, and the lease is let go when the hand-off returns, not when the port replies — another owner of the file writes while the reply is still pending (control: the same write after it is made)', async () => {
  const { dir, store, token, epoch } = claimed();
  assert.equal(epoch, 1);
  const before = fs.readFileSync(store.file, 'utf8');
  let runs = 0;
  let inside = null;
  // The port's real reply: a promise the hand-off answers and that has not settled when the hold returns.
  let reply;
  const pending = new Promise((r) => { reply = r; });
  const answer = store.holdEpoch(token, epoch, () => {
    runs += 1;
    inside = [locks(dir).length, codeOf(() => store.noteAttemptDispatch(token, epoch))];
    return pending;
  });
  assert.equal(answer, pending, 'the port\'s reply is answered as it is, unawaited');
  assert.equal(runs, 1);
  assert.deepEqual(inside, [1, CODES.busy], 'held: another writer of the file waits on the lease');
  assert.equal(fs.readFileSync(store.file, 'utf8'), before, 'the hold writes nothing');
  // The reply is still pending: a lease kept through it would make this second owner's write busy.
  assert.deepEqual(locks(dir), [], 'let go once the hand-off returned');
  const other = open(dir);
  assert.equal(codeOf(() => other.noteAttemptDispatch(token, epoch)), null, 'another owner writes while the reply is pending');
  reply('204');
  assert.equal(await answer, '204');
  store.noteAttemptDispatch(token, epoch);
  assert.equal(store.snapshot().envelope.attempts[0].sendWindow.possible, 2);
});

test('another run\'s claim since the mark, an attempt no longer sending or gone, a window opened over a null epoch, or the lease held elsewhere: refused, the hand-off never run (control: the exact epoch runs it)', () => {
  const ran = [];
  const hold = (store, token, epoch) => codeOf(() => store.holdEpoch(token, epoch, () => { ran.push(epoch); }));
  // Two runs that read the same zero: B's claim moves the window to epoch 2; A, marked under 1, is refused.
  const a = claimed();
  const b = open(a.dir);
  assert.deepEqual(b.markSending(a.token, expected(), { observed: true, claim: 'continue' }), { epoch: 2 });
  assert.equal(hold(a.store, a.token, 1), CODES.pending, 'claimed by another run');
  assert.equal(hold(b, a.token, 2), null, 'control: the claimant holds its own epoch');
  assert.deepEqual(ran, [2]);
  // Marked with no window (null); another run's window opened over it since is not this run's.
  const n = claimed({ observed: false });
  assert.equal(n.epoch, null);
  assert.equal(hold(n.store, n.token, null), null, 'control: null held as null');
  const raw = JSON.parse(fs.readFileSync(n.store.file, 'utf8'));
  raw.attempts[0].sendWindow = { possible: 0, notStarted: 0, epoch: 1 };
  fs.writeFileSync(n.store.file, JSON.stringify(raw, null, 2));
  assert.equal(hold(n.store, n.token, null), CODES.pending, 'a window opened since');
  assert.equal(hold(n.store, 'no-such-attempt', null), CODES.pending, 'gone');
  // The lease held by another writer of the workspace: busy, nothing run.
  const l = claimed();
  const inner = withRecordLease(l.dir, path.basename(l.store.file), () => hold(l.store, l.token, 1));
  assert.deepEqual(inner, { ok: true, value: CODES.busy });
  assert.deepEqual(ran, [2, null]);
  assert.equal(codeOf(() => l.store.holdEpoch(l.token, 0, () => {})), 'TypeError', 'an epoch that is not one is not held');
});

// The file store's half of the window's epoch hold (the gate's half, on a memory store, is scripts/tests/gates/gate-dispatch.test.js
// "the exact epoch of a window is held through the port call"): an attempt set's window, its dispatch counted, then another
// run's claim written to the store file after that note. The lease rereads the file and refuses: the hand-off never runs, and
// the count the note made stays — the write may have left as far as the store knows. Control: no claim, it runs once.
test('an attempt set\'s window: another run\'s claim written to the file after the dispatch note is refused under the lease, the hand-off never run, the count kept (control: no claim, it runs once)', () => {
  for (const claim of [true, false]) {
    const real = open(makeTempDir('mb-epoch-window-'));
    const [token] = real.prepareAttemptSet([R.apiPlan()]);
    const [{ epoch }] = real.markAttemptSetSending([{ token, expected: R.apiExpected() }]);
    real.noteAttemptDispatch(token, epoch);
    if (claim) {
      const raw = JSON.parse(fs.readFileSync(real.file, 'utf8'));
      raw.attempts[0].sendWindow.epoch += 1;
      fs.writeFileSync(real.file, JSON.stringify(raw, null, 2));
    }
    const ran = [];
    let refused = null;
    try { real.holdEpoch(token, epoch, () => { ran.push(epoch); }); } catch (e) { refused = e.code; }
    assert.deepEqual([refused, ran], claim ? [CODES.pending, []] : [null, [epoch]], claim ? 'claimed' : 'control');
    assert.equal(real.refresh().envelope.attempts[0].sendWindow.possible, 1, 'counted before the hold: the write may have left');
  }
});

test('a hand-off that throws: its error is thrown as it is and the lease is let go; two attempts of one store held in one hand-off reread the file under the one lease instead of waiting on it', () => {
  const { dir, store, token, epoch } = claimed();
  const boom = new Error('the port refused the call');
  assert.throws(() => store.holdEpoch(token, epoch, () => { throw boom; }), (e) => e === boom);
  assert.deepEqual(locks(dir), []);
  const other = open(dir);
  const second = other.prepareAttempt({ family: 'form', key: 'contact/main', baseGeneration: null, root: { kind: 'form', key: 'contact/main', id: '22222222-2222-4222-8222-222222222222' }, knownScopes: [{ type: 'table', table: 'contact' }], declarationSha256: H('e'), publication: { scope: { type: 'table', table: 'contact' }, state: 'owed' } });
  other.markSending(second, { ...expected(), rootId: '22222222-2222-4222-8222-222222222222' }, { observed: true, claim: 'first' });
  const out = store.holdEpoch(token, epoch, () => other.holdEpoch(second, 1, () => 'both held'));
  assert.equal(out, 'both held');
  assert.equal(codeOf(() => store.holdEpoch(token, epoch, () => other.holdEpoch(second, 2, () => 'stale'))), CODES.pending, 'the nested hold still checks its own epoch');
  assert.deepEqual(locks(dir), []);
});
