'use strict'; // @test area=engine-core layer=root kind=behaviour
// The activation-only reclaim's claim (engine/managed/managed-activation-reclaim.js, managed-bindings.js markSending `claim: 'reclaim'`):
// a business rule's or process flow's create acknowledged, its activation PATCH answered 412 and noted definitely unsent. A
// later invocation may claim that one activation again, only against the store exactly as it read it (digest AND revision)
// and only while the attempt still has that shape; the claim moves the epoch and arms only the new invocation's witness.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { openManagedBindings, CODES } = require('../../../../../../plugins/model-apps/scripts/host/managed-bindings.js');
const { fingerprint } = require('../../../../../../plugins/model-apps/engine/managed/managed-activation-reclaim.js');
const R = require('../helpers/managed-rows.js');
const { chain, engineBuild, todayBuild, REFUSED_412, isActivation, asOf } = require('../helpers/workflow-reclaim-cut.js');
const { createWorkflowWire, ORIGIN } = require('../helpers/workflow-wire.js');
const { clientOver } = require('../helpers/managed-wire.js');
const { engineBuildParts } = require('../../../../../../plugins/model-apps/scripts/host/engine-build-parts.js');
const makerSdk = require('../../../../../../plugins/model-apps/scripts/host/maker-sdk.js');

const { refusedActivation, expectedOf, FAMILIES, VERSION, ROW: MAIN, H } = require('../helpers/refused-activation.js');

const open = (dir) => openManagedBindings({ workspaceDir: dir, environment: R.ENV, appUniqueName: R.APP, solutionUniqueName: R.SOL, deps: { lease: { attempts: 1, sleep() {} } } });
const codeOf = (fn) => { try { fn(); } catch (e) { return e.code || e.name; } return null; };
const expected = (f) => expectedOf(f);
const activation = (o = {}) => ({ kind: 'activation', rowId: MAIN, live: () => true, ...o });

function refused(family = 'rule', { stop } = {}) {
  const dir = makeTempDir('mb-reclaim-');
  return { dir, ...refusedActivation(open(dir), { family, stop }) };
}
const observe = (s) => fingerprint(s.store.snapshot().envelope, s.family, s.key);
const reclaim = (s, observation, key = Object.freeze({}), o = {}) => s.store.markSending(s.token, expected(s.family), { observed: true, claim: 'reclaim', resumeObservation: observation, ...o }, key);
const hold = (s, epoch, key) => codeOf(() => s.store.holdEpoch(s.token, epoch, () => {}, activation(), key));
const bytes = (s) => fs.readFileSync(s.store.file, 'utf8');

for (const family of Object.keys(FAMILIES)) {
  test(`${family}: a reclaim against the store as read moves the epoch, keeps state-pending, and arms only the new invocation's witness`, () => {
    const s = refused(family);
    assert.equal(hold(s, 1, s.K0), null, 'before the reclaim, the refusing invocation still holds its witness in this handle');
    const K1 = Object.freeze({});
    assert.deepEqual(reclaim(s, observe(s), K1), { epoch: 2 });
    const a = s.store.snapshot().envelope.attempts[0];
    assert.equal(a.phase, 'state-pending');
    const st = s.store.snapshot().envelope.workflowEffects.find((e) => e.token === s.state.token);
    assert.deepEqual([st.state, st.dispatchToken, st.expectedVersion], ['definitely-unsent', null, VERSION]);
    assert.equal(hold(s, 2, s.K0), CODES.pending, 'the stale invocation is never revived');
    assert.equal(hold(s, 1, K1), CODES.pending, 'the old epoch is refused');
    assert.equal(hold(s, 2, K1), null, 'the new invocation may send its activation');
  });

  test(`${family}: a reclaim is refused, typed, with nothing written, when the store moved since it was read or the attempt lost its shape`, () => {
    const moved = [
      ['an older revision', (s, o) => ({ ...o, revision: o.revision - 1 })],
      ['another digest', (s, o) => ({ ...o, digest: H('f') })],
      ['another group written since', (s, o) => { open(s.dir).prepareAttempt({ family: 'rule', key: 'contact/other', baseGeneration: null, root: { kind: 'business-rule', key: 'contact/other', id: R.FORM }, knownScopes: [], declarationSha256: H('e') }); return o; }],
      // The same content under a later revision: what a write and its undo leave behind.
      ['a change restored to the same content', (s, o) => { const raw = JSON.parse(bytes(s)); raw.revision += 2; fs.writeFileSync(s.store.file, JSON.stringify(raw, null, 2)); return o; }],
      ['its own window moved', (s, o) => { open(s.dir).noteAttemptDispatch(s.token, 1); return o; }],
    ];
    for (const [why, change] of moved) {
      const s = refused(family);
      const o = change(s, observe(s));
      const before = bytes(s);
      assert.equal(codeOf(() => reclaim(s, o)), CODES.conflict, why);
      assert.equal(bytes(s), before, `${why}: nothing written`);
    }
    for (const [why, s, o] of [
      ['its create was never confirmed', refused(family, { stop: 'create' })],
      ['its activation may have been dispatched', refused(family, { stop: 'dispatching' })],
      ['its activation was answered unconfirmed', refused(family, { stop: 'unconfirmed' })],
      ['its sends are not observed', refused(family), { observed: false }],
    ]) {
      const before = bytes(s);
      assert.equal(codeOf(() => reclaim(s, observe(s), Object.freeze({}), o)), CODES.pending, why);
      assert.equal(bytes(s), before, `${why}: nothing written`);
    }
  });

  test(`${family}: a second reclaim on the same observation is a conflict, and the first claimant keeps its grant`, () => {
    const s = refused(family);
    const o = observe(s);
    const K1 = Object.freeze({});
    assert.deepEqual(reclaim(s, o, K1), { epoch: 2 });
    const other = { ...s, store: open(s.dir) };
    assert.equal(codeOf(() => reclaim(other, o)), CODES.conflict);
    assert.equal(hold(s, 2, K1), null);
  });

  // The reclaiming invocation notes its acknowledged create as state-pending again (its claimed apply's keyed note; the lifecycle
  // passes `fence: 'reclaim'` only on its own successful reclaim claim). The attempt already holds that note, so on a live claim
  // it is a checked read under the record lease: the claim's witness at the disk revision, the current epoch and an attempt still
  // its acknowledged create waiting on its state are required, and nothing is written (no revision, no reserve charge). A stale,
  // foreign-interrupted or mismatched claimant is refused before anything is recorded; a note that changes the attempt writes.
  test(`${family}: a reclaim's identical re-note is a checked read with nothing written; a stale or broken claimant is refused`, () => {
    const note = (epoch, o = {}) => ({ proof: null, acknowledgedRoot: true, phase: 'state-pending', epoch, ...o });
    const claimed = () => { const s = refused(family); const K1 = Object.freeze({}); assert.deepEqual(reclaim(s, observe(s), K1), { epoch: 2 }); return { s, K1 }; };
    const { s, K1 } = claimed();
    const before = bytes(s);
    assert.equal(s.store.noteSaved(s.token, note(2), K1, 'reclaim'), undefined);
    assert.equal(bytes(s), before, 'nothing written: the same bytes, the same revision, no reserve charged');
    assert.equal(hold(s, 2, K1), null, 'the claim keeps its witness');
    for (const [why, args, code] of [
      ['the stale invocation\'s key', (c) => [note(2), c.s.K0], CODES.pending],
      ['the epoch before the claim', (c) => [note(1), c.K1], CODES.pending],
      ['no epoch', (c) => [note(undefined), c.K1], CODES.notSettled],
    ]) {
      const c = claimed();
      const was = bytes(c.s);
      assert.equal(codeOf(() => c.s.store.noteSaved(c.s.token, ...args(c), 'reclaim')), code, why);
      assert.equal(bytes(c.s), was, `${why}: nothing written`);
      assert.equal(hold(c.s, 2, c.K1), null, `${why}: the claim keeps its witness`);
    }
    // A repeated identical note through another handle (no key) is a write: it breaks the claim's continuity, and the claimant's
    // checked note is refused with nothing more written.
    const foreign = claimed();
    open(foreign.s.dir).noteSaved(foreign.s.token, note(2));
    const interrupted = bytes(foreign.s);
    assert.equal(codeOf(() => foreign.s.store.noteSaved(foreign.s.token, note(2), foreign.K1, 'reclaim')), CODES.pending);
    assert.equal(bytes(foreign.s), interrupted, 'nothing written after the foreign note');
    assert.equal(hold(foreign.s, 2, foreign.K1), CODES.pending, 'and the claimant cannot send');
    // An attempt no longer waiting on its state (saved since) is not re-noted state-pending by a reclaim.
    const saved = claimed();
    saved.s.store.noteSaved(saved.s.token, note(2, { phase: 'saved', proof: { savedSha256: H('a') } }), saved.K1, 'reclaim');
    const was = bytes(saved.s);
    assert.equal(codeOf(() => saved.s.store.noteSaved(saved.s.token, note(2), saved.K1, 'reclaim')), CODES.notSettled);
    assert.equal(bytes(saved.s), was, 'nothing written');
  });

  test(`${family}: a reclaim's note that changes the attempt keeps the checked write: one revision, the claim's witness carried`, () => {
    const s = refused(family);
    const K1 = Object.freeze({});
    reclaim(s, observe(s), K1);
    const rev = s.store.snapshot().envelope.revision;
    const saved = { proof: { savedSha256: H('a') }, acknowledgedRoot: true, phase: 'saved', epoch: 2 };
    s.store.noteSaved(s.token, saved, K1, 'reclaim');
    const a = s.store.snapshot().envelope.attempts[0];
    assert.deepEqual([s.store.snapshot().envelope.revision, a.phase], [rev + 1, 'saved']);
    assert.equal(codeOf(() => s.store.noteSaved(s.token, saved, K1, true)), null, 'its own write keeps the witness: a fenced note under it still passes');
  });

  // Exactly one owned effect may be open, and it is the refused activation: any other open effect of the attempt (here a second
  // create of the same row, dispatched with no answer) may have reached the service, so a reclaim that sent the activation over it
  // would act on a row in an unknown state. Another row is refused when it is recorded, so the same root is where it can stand.
  test(`${family}: a reclaim is refused while any other effect of the attempt is still open, with nothing written`, () => {
    const s = refused(family);
    const extra = s.store.recordWorkflowEffect({ attemptToken: s.token, baseGeneration: null, family, key: s.key, rowId: s.root.id, effect: 'create', request: { method: 'POST', shape: FAMILIES[family].shape }, desiredSha256: H('d') }, s.K0);
    s.store.markEffectDispatching(extra.token, 'dispatch-other');
    const before = bytes(s);
    assert.equal(codeOf(() => reclaim(s, observe(s))), CODES.pending);
    assert.equal(bytes(s), before, 'nothing written');
  });

  // The keyed mark (the lifecycle's ingress) carries the claim of the invocation whose window it sends in: its attempt token and
  // epoch. The claim is checked in the mark's own change, under the lease it writes in, so a rival that claimed after the
  // claimant's last check is caught there. A missing or malformed claim is refused, never taken as an unkeyed mark.
  const claimedFor = (otherRoot) => {
    const dir = makeTempDir('mb-reclaim-');
    // Another attempt's refused activation, written before the claim so the claim's own continuity is unbroken.
    if (otherRoot) refusedActivation(open(dir), { family: family === 'rule' ? 'bpf' : 'rule', rootId: otherRoot });
    const s = { dir, ...refusedActivation(open(dir), { family }) };
    const K1 = Object.freeze({});
    assert.deepEqual(reclaim(s, observe(s), K1), { epoch: 2 });
    s.store.noteSaved(s.token, { proof: null, acknowledgedRoot: true, phase: 'state-pending', epoch: 2 }, K1, 'reclaim');
    return { s, K1, claim: Object.freeze({ token: s.token, epoch: 2 }) };
  };
  const reserveOf = (s) => s.store.snapshot().envelope.attempts.find((a) => a.token === s.token).completionReserve.used;
  test(`${family}: a keyed mark is refused, with nothing written, unless its claim is the invocation's own, unbroken, at its epoch, for its own effect`, () => {
    const c = claimedFor();
    const mark = (...a) => codeOf(() => c.s.store.markEffectDispatching(c.s.state.token, 'dispatch-again', ...a));
    const before = bytes(c.s);
    for (const [why, args, code] of [
      ['no claim', [c.K1], CODES.notSettled],
      ['a null claim', [c.K1, null], CODES.notSettled],
      ['a claim with no epoch', [c.K1, { token: c.s.token }], CODES.notSettled],
      ['a claim with an empty token', [c.K1, { token: '', epoch: 2 }], CODES.notSettled],
      ['a claim at epoch 0', [c.K1, { token: c.s.token, epoch: 0 }], CODES.notSettled],
      ['a claim whose epoch is a string', [c.K1, { token: c.s.token, epoch: '2' }], CODES.notSettled],
      ['a claim with no key', [undefined, c.claim], CODES.notSettled],
      ['another attempt\'s claim', [c.K1, { token: 'another-attempt', epoch: 2 }], CODES.pending],
      ['the epoch before the reclaim', [c.K1, { token: c.s.token, epoch: 1 }], CODES.pending],
      ['an epoch not yet claimed', [c.K1, { token: c.s.token, epoch: 3 }], CODES.pending],
      ['the stale invocation\'s key at its own epoch', [c.s.K0, { token: c.s.token, epoch: 1 }], CODES.pending],
      ['the stale invocation\'s key at the new epoch', [c.s.K0, c.claim], CODES.pending],
    ]) {
      assert.equal(mark(...args), code, why);
      assert.equal(bytes(c.s), before, `${why}: nothing written`);
    }
    // Its own attempt's create, recorded under its claim, is not marked while the attempt waits on its state.
    const create = c.s.store.recordWorkflowEffect({ attemptToken: c.s.token, baseGeneration: null, family, key: c.s.key, rowId: c.s.root.id, effect: 'create', request: { method: 'POST', shape: FAMILIES[family].shape }, desiredSha256: H('d') }, c.K1);
    const recorded = bytes(c.s);
    assert.equal(codeOf(() => c.s.store.markEffectDispatching(create.token, 'dispatch-create', c.K1, c.claim)), CODES.pending, 'a create in state-pending');
    assert.equal(bytes(c.s), recorded, 'a create in state-pending: nothing written');
    // Busy stays busy: the lease held elsewhere refuses the mark before anything is read or written.
    const { withRecordLease } = require('../../../../../../plugins/model-apps/scripts/host/record-lease.js');
    const path = require('node:path');
    const busy = withRecordLease(path.dirname(c.s.store.file), path.basename(c.s.store.file), () => mark(c.K1, c.claim), { attempts: 1, sleep() {} });
    assert.deepEqual([busy.ok, busy.value], [true, CODES.busy]);
    assert.equal(bytes(c.s), recorded, 'busy: nothing written');
    // Its own claim marks once, charged once; the effect is then no longer waiting to be sent.
    const [rev, used] = [c.s.store.snapshot().envelope.revision, reserveOf(c.s)];
    assert.equal(mark(c.K1, c.claim), null);
    const e = c.s.store.snapshot().envelope.workflowEffects.find((x) => x.token === c.s.state.token);
    assert.deepEqual([e.state, e.dispatchToken, c.s.store.snapshot().envelope.revision], ['dispatching', 'dispatch-again', rev + 1]);
    assert.ok(reserveOf(c.s) > used, 'charged to its attempt');
    const marked = bytes(c.s);
    assert.equal(mark(c.K1, c.claim), CODES.notSettled, 'a second mark');
    assert.equal(bytes(c.s), marked, 'a second mark: nothing written, its token kept');
    assert.equal(hold(c.s, 2, c.K1), null, 'the mark keeps the claim\'s witness for its hand-off');
  });

  test(`${family}: a keyed mark is refused when its claim was broken without its epoch moving, or names another attempt's effect`, () => {
    const broken = claimedFor();
    open(broken.s.dir).noteSaved(broken.s.token, { proof: null, acknowledgedRoot: true, phase: 'state-pending' });
    const was = bytes(broken.s);
    assert.equal(codeOf(() => broken.s.store.markEffectDispatching(broken.s.state.token, 'dispatch-again', broken.K1, broken.claim)), CODES.pending);
    assert.equal(bytes(broken.s), was, 'nothing written after the foreign note');
    const c = claimedFor(R.FORM);
    const other = open(c.s.dir).snapshot().envelope.workflowEffects.find((e) => e.attemptToken !== c.s.token && e.effect === 'state');
    const before = bytes(c.s);
    assert.equal(codeOf(() => c.s.store.markEffectDispatching(other.token, 'dispatch-again', c.K1, c.claim)), CODES.pending, 'another attempt\'s activation');
    assert.equal(bytes(c.s), before, 'nothing written');
  });

  // The claim is checked inside the mark's own change: a write that lands after any earlier look and just before the mark takes
  // its lease (here, as its lock file is created) is seen, and the mark refused with nothing more written.
  test(`${family}: a foreign write landing just before the keyed mark takes its lease is caught under that lease`, (t) => {
    const c = claimedFor();
    let armed = true;
    const real = fs.writeFileSync;
    t.mock.method(fs, 'writeFileSync', function lock(file, data, o, ...rest) {
      if (armed && String(file).endsWith('.lock') && o && o.flag === 'wx') { armed = false; open(c.s.dir).noteSaved(c.s.token, { proof: null, acknowledgedRoot: true, phase: 'state-pending' }); }
      return real.call(this, file, data, o, ...rest);
    });
    const rev = c.s.store.snapshot().envelope.revision;
    assert.equal(codeOf(() => c.s.store.markEffectDispatching(c.s.state.token, 'dispatch-again', c.K1, c.claim)), CODES.pending);
    assert.equal(armed, false, 'the foreign note landed');
    const disk = JSON.parse(bytes(c.s));
    const e = disk.workflowEffects.find((x) => x.token === c.s.state.token);
    assert.deepEqual([disk.revision, e.state, e.dispatchToken], [rev + 1, 'definitely-unsent', null], 'only the foreign note is written');
  });

  // The old apply route marks unkeyed, with two arguments, and holds no claim: it marks exactly as it always has.
  test(`${family}: an unkeyed two-argument mark is unchanged: no claim asked for, the witness not consulted`, () => {
    const c = claimedFor();
    open(c.s.dir).noteSaved(c.s.token, { proof: null, acknowledgedRoot: true, phase: 'state-pending' });
    assert.equal(codeOf(() => c.s.store.markEffectDispatching(c.s.state.token, 'dispatch-again')), null);
    const e = c.s.store.snapshot().envelope.workflowEffects.find((x) => x.token === c.s.state.token);
    assert.deepEqual([e.state, e.dispatchToken], ['dispatching', 'dispatch-again']);
  });
}

test('a reclaim names its observation as the reclaim fingerprints it; a resume takes one only to claim a create with no window; an attempt still sending is not reclaimed', () => {
  const s = refused('rule');
  const o = observe(s);
  assert.equal(codeOf(() => reclaim(s, undefined)), CODES.notSettled, 'no observation');
  assert.equal(codeOf(() => reclaim(s, `dashboard-create-resume-v1:${H('a')}`)), CODES.notSettled, 'a dashboard observation');
  assert.equal(codeOf(() => reclaim(s, { ...o, extra: 1 })), CODES.notSettled, 'an observation with more fields');
  const before = bytes(s);
  assert.equal(codeOf(() => s.store.markSending(s.token, expected('rule'), { observed: true, claim: 'resume', resumeObservation: o })), CODES.pending, 'a resume with a reclaim observation, of an attempt that already has a window');
  assert.equal(bytes(s), before, 'refused with nothing written');
  const dir = makeTempDir('mb-reclaim-');
  const store = open(dir);
  const token = store.prepareAttempt({ family: 'rule', key: 'account/hide', baseGeneration: null, root: { kind: 'business-rule', key: 'account/hide', id: MAIN }, knownScopes: [], declarationSha256: H('e') });
  store.markSending(token, expected('rule'), { observed: true, claim: 'first' });
  const sending = { store, token, family: 'rule', key: 'account/hide' };
  assert.equal(codeOf(() => reclaim(sending, observe(sending))), CODES.pending, 'sending, never saved');
});

// The family's read a reclaim is decided on (workflow-drive.js activationDraftAt), before any claim: one read of the row by id,
// and 'draft-at-version' only for a Draft at exactly the ETag the refused activation holds (a string, compared verbatim: the
// same number in another spelling is another version) whose body the family proves to be the one this attempt created.
test('the Draft read a reclaim is decided on answers draft-at-version only for a Draft at the held ETag whose body is proved', async () => {
  const { activationDraftAt } = require('../../../../../../plugins/model-apps/scripts/host/workflow-drive.js');
  const at = Object.freeze({ rowId: MAIN, expectedVersion: VERSION, expected: expected('rule') });
  const draft = { version: VERSION, view: { status: 'Draft', body: 'proved' } };
  const answer = async (live, { held = at, proved = (v) => v.body === 'proved' } = {}) => {
    const reads = [];
    const a = await activationDraftAt(held, async (id) => { reads.push(id); return live; }, proved);
    return [a, reads.length];
  };
  assert.deepEqual(await answer(draft), ['draft-at-version', 1]);
  for (const [why, live, o] of [
    ['gone', { missing: true }],
    ['Active', { ...draft, view: { ...draft.view, status: 'Active' } }],
    ['at another ETag', { ...draft, version: 'W/"1235"' }],
    ['at the same number, unquoted', { ...draft, version: 1234 }],
    ['at a strong ETag of the same number', { ...draft, version: '"1234"' }],
    ['carrying another body', { ...draft, view: { ...draft.view, body: 'changed' } }],
    ['proved by an answer that is not exactly true', draft, { proved: () => 'yes' }],
  ]) assert.deepEqual(await answer(live, o), ['other', 1], why);
  for (const version of [null, '', 1234]) {
    assert.deepEqual(await answer(draft, { held: { ...at, expectedVersion: version } }), ['other', 0], `a held version ${JSON.stringify(version)} is not read against`);
  }
});

// ----- The reclaim's private workspace, measured (engine/features/process-flows/workflow-reclaim-workspace.js, as the engine host's readers part composes it):
// a refused activation's rerun on the engine route, then the same workspace over one and over two provisioned languages. Pinned
// here: every GET each private operation sends (the deciding body read, then the replan) in order, and that the count does not
// change with the provisioned languages or the authoring language; the draft the private SDK lays out, key by key in today's order;
// and the projection it answers, as today's route prepares it for its own create (only the SDK's per-create random step ids differ).
//   rule: readBody 2 GETs (the row's id, then RetrieveProcessWithWfomJson), prepareDraft 1 (the Attributes of the rule's fields)
//   bpf:  readBody 1 GET (the row's columns), prepareDraft 1 (the organization's language, which the SDK probes even when pinned)
const PRIVATE_GETS = Object.freeze({
  rule: {
    readBody: ['GET workflows(<id>)?$select=workflowid', 'GET workflows(<id>)/Microsoft.Dynamics.CRM.RetrieveProcessWithWfomJson'],
    prepareDraft: ["GET EntityDefinitions(LogicalName='new_ticket')/Attributes?$select=LogicalName%2CAttributeType%2CDisplayName%2CIsCustomAttribute&$filter=LogicalName%20eq%20%27new_status%27%20or%20LogicalName%20eq%20%27new_notes%27"],
  },
  bpf: {
    // A BPF's fetch also reads its process table's definition: whether it is a BPF table, and its privileges, from which the SDK
    // answers the roles granted the flow.
    readBody: ['GET workflows(<id>)?$select=workflowid%2Cname%2Cuniquename%2Cdescription%2Cprimaryentity%2Cstatecode%2Cstatuscode%2Ccategory%2Ctype%2Cbusinessprocesstype%2Cprocessorder%2Cxaml%2Cclientdata',
      "GET EntityDefinitions(LogicalName='new_ticketprocess')?$select=LogicalName,IsBPFEntity,Privileges"],
    prepareDraft: ['GET organizations?$select=languagecode'],
  },
});
const lineOf = (e) => `${e.method} ${e.path}${e.query}`;
// The SDK names each step of a rule's WFOM with a fresh random (version 4) id per create; the ids the build derives are version 5.
const unrandomized = (json) => json.replace(/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/gi, '<random>');

// The engine host's real readers part, each private operation's GETs on `wire` noted in order with its arguments and answer, and
// every draft a private SDK lays out (its createArtifact's arguments, serialized: key order included).
function privateObserved(t, wire) {
  const windows = [];
  const laid = [];
  let inside = 0;
  const make = makerSdk.createMakerSdk;
  t.mock.method(makerSdk, 'createMakerSdk', (options) => new Proxy(make(options), { get(target, key) {
    const v = Reflect.get(target, key);
    if (typeof v !== 'function') return v;
    return key === 'createArtifact' && inside ? async (...a) => { laid.push(JSON.stringify(a)); return v.apply(target, a); } : v.bind(target);
  } }));
  const real = engineBuildParts(ORIGIN).readers;
  const readers = Object.freeze({ ...real, workflowReclaim: (client, env, language) => {
    const ws = real.workflowReclaim(client, env, language);
    return Object.freeze(Object.fromEntries(Object.entries(ws).map(([op, fn]) => [op, async (...a) => {
      const from = wire.log.length;
      const w = { op, args: a, result: undefined, gets: null };
      inside += 1;
      try { w.result = await fn(...a); return w.result; } finally { inside -= 1; w.gets = wire.log.slice(from).map(lineOf); windows.push(w); }
    }])));
  } });
  return { readers, windows, laid };
}

for (const family of ['rule', 'bpf']) {
  test(`${family}: a reclaim's private workspace sends one fixed set of GETs over one provisioned language or two, and lays out today's draft in today's order`, async (t) => {
    const as = asOf(family);
    // Today's route over the same declaration: the draft its SDK lays out and the projection its prepared push sends.
    const today = {};
    const sdkOf = (sdk) => new Proxy(sdk, { get(target, key) {
      const v = Reflect.get(target, key);
      if (typeof v !== 'function') return v;
      if (key === 'createArtifact') return async (...a) => { today.draft ??= JSON.stringify(a); return v.apply(target, a); };
      if (key === 'preparePush') return async (...a) => { const p = await v.apply(target, a); today.projection ??= JSON.stringify(p.projection); return p; };
      return v.bind(target);
    } });
    const todayWire = createWorkflowWire();
    todayWire.script(isActivation, REFUSED_412);
    await todayBuild(as, { wire: todayWire, dir: makeTempDir('mb-reclaim-today-'), sdkOf });
    assert.equal(typeof today.draft, 'string');

    const wire = createWorkflowWire();
    wire.script(isActivation, REFUSED_412);
    const dir = makeTempDir('mb-reclaim-engine-');
    await engineBuild(as, { wire, dir });
    const [id] = wire.rows.keys();
    const masked = (lines) => lines.map((l) => l.split(id).join('<id>'));
    const { readers, windows, laid } = privateObserved(t, wire);
    const rerun = await engineBuild(as, { wire, dir, readers });
    assert.equal(chain(rerun.err || (rerun.out && rerun.out.error)), '', 'the rerun builds');
    assert.deepEqual(windows.map((w) => [w.op, masked(w.gets)]), [['readBody', PRIVATE_GETS[family].readBody], ['prepareDraft', PRIVATE_GETS[family].prepareDraft]], 'the deciding read, then the replan, each sending exactly its GETs');
    assert.deepEqual(laid, [today.draft], 'the one draft laid out is today\'s, key for key in today\'s order');
    assert.equal(unrandomized(JSON.stringify(windows[1].result)), unrandomized(today.projection), 'its projection is the one today\'s route prepares, field for field');

    // The same private workspace over the same rows, the organization provisioned with one language and with two, made for the
    // authoring language a build would resolve on each: the same GETs, and the provisioned languages are never asked for.
    for (const [languages, authoring] of [[[1033], 1033], [[1033, 1036], 1036]]) {
      const sent = [];
      const request = async (req) => {
        const from = wire.log.length;
        const answer = await wire.request(req);
        sent.push(...wire.log.slice(from).map(lineOf));
        return /RetrieveProvisionedLanguages/i.test(req.url) ? { statusCode: 200, headers: {}, body: JSON.stringify({ RetrieveProvisionedLanguages: languages }) } : answer;
      };
      const ws = engineBuildParts(ORIGIN).readers.workflowReclaim(clientOver({ request }), ORIGIN, authoring);
      const gets = {};
      for (const [op, a] of [['readBody', [family, id]], ['prepareDraft', windows[1].args]]) {
        const from = sent.length;
        assert.ok(await ws[op](...a), `${op} answers`);
        gets[op] = masked(sent.slice(from));
      }
      assert.deepEqual(gets, PRIVATE_GETS[family], `${languages.length} provisioned language(s), authoring ${authoring}`);
    }
  });
}
