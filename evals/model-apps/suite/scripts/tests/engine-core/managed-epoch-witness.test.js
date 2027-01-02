'use strict'; // @test area=engine-core layer=root kind=behaviour
// The exact-epoch hold with a grant (host/managed-epoch-hold.js): an attempt that has left `sending` may still send its
// workflow activation (`state-pending`) or its solution membership (`saved`), but only for the invocation whose keyed
// writes are the file's whole history since its keyed claim. That continuity is witnessed in memory (never in the file) and
// owned by the claim's private key; any other write — another run's claim or write, an unkeyed or another key's write on the
// same handle, a write for something else — loses it for good.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { openManagedBindings, CODES } = require('../../../../../../plugins/model-apps/scripts/host/managed-bindings.js');
const { withRecordLease } = require('../../../../../../plugins/model-apps/scripts/host/record-lease.js');
const R = require('../helpers/managed-rows.js');
const { holdThrough } = require('../../../../../../plugins/model-apps/engine/gates/epoch-hold.js');

const FORM = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const TABLE = { type: 'table', table: 'account' };
const H = (c) => c.repeat(64);
const expected = (rootId = FORM) => ({ proofVersion: 1, proofSchema: 'form-v1', rootId, baseProofSha256: null, sentProjectionSha256: H('b'), preservationSha256: H('c'), baseObservation: null, children: [] });
const open = (dir) => openManagedBindings({ workspaceDir: dir, environment: R.ENV, appUniqueName: R.APP, solutionUniqueName: R.SOL, deps: { lease: { attempts: 1, sleep() {} } } });
const codeOf = (fn) => { try { fn(); } catch (e) { return e.code || e.name; } return null; };
const live = () => true;
const membership = (o = {}) => ({ kind: 'membership', componentId: FORM, solution: R.SOL, live, ...o });
const activation = (o = {}) => ({ kind: 'activation', rowId: FORM, live, ...o });
// The claiming invocation's private key, as the managed lifecycle mints one per runFeature.
const K = Object.freeze({});
const SAVED = { proof: { savedSha256: H('1') }, acknowledgedRoot: true };

function prepared(store, key = 'account/main', id = FORM) {
  const scope = { type: 'table', table: key.split('/')[0] };
  return store.prepareAttempt({ family: 'form', key, baseGeneration: null, root: { kind: 'form', key, id }, knownScopes: [scope], declarationSha256: H('e'), publication: { scope, state: 'owed' } });
}
// A form attempt claimed (epoch 1) and saved by this handle, as a run holds it when its membership step begins.
function saved({ observed = true, phase = 'saved' } = {}) {
  const dir = makeTempDir('mb-epoch-witness-');
  const store = open(dir);
  const token = prepared(store);
  const { epoch } = store.markSending(token, expected(), observed ? { observed: true, claim: 'first' } : {}, K);
  store.noteSaved(token, { ...SAVED, phase }, K);
  return { dir, store, token, epoch };
}
const ran = [];
const hold = (store, token, epoch, grant, key = K) => codeOf(() => store.holdEpoch(token, epoch, () => { ran.push(token); }, ...(grant === undefined ? [] : [grant, key])));

test('granted: the claimant\'s own saved attempt sends its membership, its own state-pending attempt its activation; with no grant either is refused as no longer sending', () => {
  const s = saved();
  assert.equal(hold(s.store, s.token, 1, membership()), null);
  assert.equal(hold(s.store, s.token, 1, membership({ solution: R.SOL.toUpperCase() })), null, 'the solution name is compared case-blind');
  assert.equal(hold(s.store, s.token, 1), CODES.pending, 'saved, with no grant');
  const p = saved({ phase: 'state-pending' });
  assert.equal(hold(p.store, p.token, 1, activation({ rowId: FORM.toUpperCase() })), null);
  assert.equal(hold(p.store, p.token, 1), CODES.pending, 'state-pending, with no grant');
  assert.equal(hold(p.store, p.token, 1, membership()), CODES.pending, 'a membership grant is not an activation');
  assert.equal(hold(s.store, s.token, 1, activation()), CODES.pending, 'an activation grant is not a membership');
  assert.equal(hold(s.store, s.token, 1, membership({ componentId: OTHER, solution: 'other_solution' })), CODES.pending, 'another solution');
  assert.equal(hold(p.store, p.token, 1, activation({ rowId: OTHER })), CODES.pending, 'another row');
  assert.equal(hold(s.store, s.token, 1, membership({ live: () => false })), CODES.pending, 'a grant no longer live');
  assert.equal(hold(s.store, s.token, 1, membership({ live: () => 'yes' })), CODES.pending, 'live only when it says exactly true');
});

test('another run\'s claim moves the epoch, or another run writes without moving it: the claimant\'s grant is refused, and neither a refresh nor its own next write wins it back', () => {
  const dir = makeTempDir('mb-epoch-witness-');
  const a = open(dir);
  const token = prepared(a);
  a.markSending(token, expected(), { observed: true, claim: 'first' }, K);
  assert.deepEqual(open(dir).markSending(token, expected(), { observed: true, claim: 'continue' }), { epoch: 2 });
  a.noteSaved(token, { ...SAVED, phase: 'state-pending' }, K);
  assert.equal(hold(a, token, 1, activation()), CODES.pending, 'claimed since');
  const c = saved();
  open(c.dir).noteAttemptDispatch(c.token, 1);
  assert.equal(hold(c.store, c.token, 1, membership()), CODES.pending, 'written by another run');
  c.store.refresh();
  assert.equal(hold(c.store, c.token, 1, membership()), CODES.pending, 'a refresh does not restore it');
  c.store.noteSaved(c.token, SAVED, K);
  assert.equal(hold(c.store, c.token, 1, membership()), CODES.pending, 'nor does its own next write, after the gap');
  const d = saved();
  prepared(d.store, 'contact/main', OTHER);
  assert.equal(hold(d.store, d.token, 1, membership()), CODES.pending, 'its own write for another attempt');
  d.store.noteSaved(d.token, SAVED, K);
  assert.equal(hold(d.store, d.token, 1, membership()), CODES.pending, 'lost for good');
});

test('a grant outside its phase, over a null epoch, or for an attempt not in the store is refused; a null epoch is never witnessed (control: today\'s null hold in sending)', () => {
  const dir = makeTempDir('mb-epoch-witness-');
  const store = open(dir);
  const token = prepared(store);
  assert.equal(hold(store, token, 1, membership()), CODES.pending, 'prepared');
  store.markSending(token, expected(), { observed: true, claim: 'first' }, K);
  assert.equal(hold(store, token, 1, membership()), CODES.pending, 'sending');
  store.noteSaved(token, { ...SAVED, phase: 'membership-pending' }, K);
  assert.equal(hold(store, token, 1, membership()), CODES.pending, 'membership-pending');
  assert.equal(hold(store, 'no-such-attempt', 1, membership()), CODES.pending, 'unknown');
  const s = saved();
  s.store.commitGroup({ token: s.token, baseGeneration: null, records: [R.rec('form', 'account/main', FORM)], proof: R.PROOF, consumerState: { declaration: { name: 'Main' }, children: {}, proofSchema: 'form-v1' }, publication: { scope: TABLE, state: 'owed', desiredSha256: H('5'), dispatchToken: null } });
  assert.equal(hold(s.store, s.token, 1, membership()), CODES.pending, 'committed');
  const n = saved({ observed: false });
  assert.equal(n.epoch, null);
  assert.equal(hold(n.store, n.token, null, membership()), CODES.pending, 'a null epoch is never granted');
  // A window written over the null-epoch attempt in place (the revision kept): epoch 1 was never this handle's to send.
  const raw = JSON.parse(fs.readFileSync(n.store.file, 'utf8'));
  raw.attempts[0].sendWindow = { possible: 0, notStarted: 0, epoch: 1 };
  fs.writeFileSync(n.store.file, JSON.stringify(raw, null, 2));
  assert.equal(hold(n.store, n.token, 1, membership()), CODES.pending, 'epoch 1 was not witnessed');
  const m = open(makeTempDir('mb-epoch-witness-'));
  const t = prepared(m);
  assert.deepEqual(m.markSending(t, expected()), { epoch: null });
  assert.equal(hold(m, t, null), null, 'control: today\'s null hold while sending');
});

test('a nested hold under the one lease rechecks its own witness; a grant of the wrong shape is a TypeError; a lease held elsewhere is busy', () => {
  const s = saved();
  const second = prepared(s.store, 'contact/main', OTHER);
  s.store.markSending(second, expected(OTHER), { observed: true, claim: 'first' }, K);
  // The first attempt's own claim was followed by the second's: its witness is gone, the second's is intact.
  assert.equal(codeOf(() => s.store.holdEpoch(second, 1, () => s.store.holdEpoch(s.token, 1, () => 'both', membership(), K))), CODES.pending);
  const s2 = saved();
  assert.equal(s2.store.holdEpoch(s2.token, 1, () => s2.store.holdEpoch(s2.token, 1, () => 'both', membership(), K), membership(), K), 'both', 'control: an intact witness, nested');
  for (const bad of [null, {}, membership({ kind: 'other' }), membership({ live: true }), membership({ componentId: '' }), membership({ solution: undefined }), activation({ rowId: '' })]) {
    assert.equal(codeOf(() => s2.store.holdEpoch(s2.token, 1, () => {}, bad)), 'TypeError', JSON.stringify(bad));
  }
  const inner = withRecordLease(s2.dir, path.basename(s2.store.file), () => hold(s2.store, s2.token, 1, membership()));
  assert.deepEqual(inner, { ok: true, value: CODES.busy });
});

test('the witness is the claiming key\'s: an unkeyed or another key\'s write for the attempt on the same handle loses it for good, a grant held under another key or none is refused, and a claim with no key arms nothing', () => {
  const control = saved();
  assert.equal(hold(control.store, control.token, 1, membership(), Object.freeze({})), CODES.pending, 'another key holding the grant');
  assert.equal(codeOf(() => control.store.holdEpoch(control.token, 1, () => {}, membership())), CODES.pending, 'no key holding the grant');
  assert.equal(hold(control.store, control.token, 1, membership()), null, 'control: the key that claimed it');
  for (const [name, gap] of [['an unkeyed write', (s) => s.store.noteSaved(s.token, SAVED)], ['another key\'s write', (s) => s.store.noteSaved(s.token, SAVED, Object.freeze({}))],
    ['an unkeyed window note', (s) => s.store.noteAttemptDispatch(s.token, 1)]]) {
    const s = saved();
    gap(s);
    assert.equal(hold(s.store, s.token, 1, membership()), CODES.pending, name);
    s.store.noteSaved(s.token, SAVED, K);
    s.store.refresh();
    assert.equal(hold(s.store, s.token, 1, membership()), CODES.pending, `${name}: the key's own later write does not win it back`);
  }
  const k = saved();
  k.store.noteAttemptDispatch(k.token, 1, K);
  k.store.noteSaved(k.token, SAVED, K);
  assert.equal(hold(k.store, k.token, 1, membership()), null, 'control: only the key\'s own writes since its claim');
  // The key's own write for another attempt of the store is not a write for this one.
  const two = open(makeTempDir('mb-epoch-witness-'));
  const other = prepared(two, 'contact/main', OTHER);
  two.markSending(other, expected(OTHER), { observed: true, claim: 'first' });
  const mine = prepared(two);
  two.markSending(mine, expected(), { observed: true, claim: 'first' }, K);
  two.noteSaved(mine, SAVED, K);
  assert.equal(hold(two, mine, 1, membership()), null, 'control: claimed and saved with the key');
  two.noteAttemptDispatch(other, 1, K);
  assert.equal(hold(two, mine, 1, membership()), CODES.pending, 'the key\'s write for another attempt');
  const store = open(makeTempDir('mb-epoch-witness-'));
  const token = prepared(store);
  store.markSending(token, expected(), { observed: true, claim: 'first' });
  store.noteSaved(token, SAVED);
  assert.equal(codeOf(() => store.holdEpoch(token, 1, () => {}, membership())), CODES.pending, 'a claim with no key arms nothing');
});

test('a granted fence never stands in for an ungranted one on the same store: the seal still refuses in `saved`', () => {
  const s = saved();
  // The store as a window's keyed notes hold it: a grant with the key, a hold with none kept three-argument.
  const notes = { holdEpoch: (token, epoch, handOff, ...grant) => s.store.holdEpoch(token, epoch, handOff, ...(grant.length ? [grant[0], K] : [])) };
  const granted = { store: notes, token: s.token, epoch: 1, grant: membership() };
  const seal = { store: notes, token: s.token, epoch: 1 };
  const run = (fences) => { try { return holdThrough(fences, (why) => Object.assign(new Error(why), { code: 'refused' }), () => 'ran'); } catch (e) { return e.code; } };
  assert.deepEqual([run([granted]), run([granted, seal]), run([seal, granted])], ['ran', 'refused', 'refused'], 'the granted fence alone holds; with the seal beside it, in either order, the request is refused');
});
