'use strict'; // @test area=gates layer=unit kind=behaviour
// The explicit managed create set facet (`managedCreateSet`, engine/gates/managed-create-set.js) and the create run handle
// (`createRun`, engine/gates/create-run.js) on the per-run object (engine/gates/gate-run.js), loaded normally and inside a
// bare V8 context (no AsyncLocalStorage, no URL). The pairs against the ambient route (lib/managed-create-transport.js,
// lib/creates-stable-build.js) are scripts/tests/gate-pairs-create.test.js; this file holds what the explicit side alone
// must do: the sequences the ambient route cannot reach (a seal held at the close, a pin set after its create ended,
// a scope opened from a closed one) and the wiring faults it refuses.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { loadBare } = require('./helpers/bare-vm.js');
const { nodeUrlFacts } = require('./helpers/node-url-facts.js');
const { dataverseOrigin } = require('../../scripts/lib/dataverse-origin.js');
const S = require('../../scripts/tests/helpers/request-scope-scenarios.js');
const R = require('../../scripts/tests/helpers/managed-rows.js');
const MCT = require('../../scripts/lib/managed-create-transport.js');
const MCB = require('../../scripts/lib/managed-create-batch.js');
const { notStartedAnswer, dataverseErrorCode } = require('../../scripts/lib/managed-feature-contract.js');
const { apiPath } = require('../../scripts/lib/workflow-effect-context.js');
const { createPublicationBarrier } = require('../../scripts/lib/publication-barrier.js');
const CB = require('../../scripts/lib/configuration-create-bindings.js');
const CA = require('../../scripts/lib/configuration-artifacts.js');
const { createManagedCreateContext } = require('../../scripts/lib/managed-create-context.js');
const B = require('../../scripts/tests/helpers/managed-batch.js');
const HP = require('./helpers/hand-off-points.js');

const ENTRIES = {
  run: 'gates/gate-run.js',
  mc: 'gates/managed-create-set.js',
  cr: 'gates/create-run.js',
  workflow: 'context/workflow-effect-gate.js',
  transport: 'transport/http-client.js',
};
const loaded = Object.fromEntries(Object.entries(ENTRIES).map(([k, rel]) => [k, require(`../${rel}`)]));
const bare = loadBare(ENTRIES);

// The content readers the ambient gate reads with (as scripts/tests/helpers/gate-pairs.js hands them to its explicit side).
const KIT = Object.freeze({
  apiPath, sentProjection: MCT.sentProjection, answerOf: MCT.answerOf, batchConfig: MCB.batchConfig, parseCustomApiChangeset: MCB.parseCustomApiChangeset,
  constituentFault: MCB.constituentFault, readChangesetAnswer: MCB.readChangesetAnswer, MAX_BATCH_PARTS: MCB.MAX_BATCH_PARTS, ROLES: MCB.ROLES,
  notStartedAnswer, dataverseErrorCode,
});
const nodeHost = {
  sha256Hex: (text) => crypto.createHash('sha256').update(text, 'utf8').digest('hex'),
  newToken: () => crypto.randomUUID(),
  decodeText: (raw) => (typeof raw === 'string' ? raw : raw ? Buffer.from(raw).toString('utf8') : ''),
  pathnameOf: (url) => { try { return new URL(url, S.ORG).pathname; } catch { return null; } },
};
const dirs = [];
test.after(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });
const newDir = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-managed-create-')); dirs.push(d); return d; };
const refusal = async (p) => { try { await p; return 'ok'; } catch (e) { return `${e.code}: ${e.message}`; } };
const refusalNow = (fn) => { try { fn(); return 'ok'; } catch (e) { return `${e.code || e.name}: ${e.message}`; } };
// The set's facts copied into this realm (an array made in the bare context is not deep-equal to one made here).
const factsOf = (E, state) => JSON.parse(JSON.stringify(E.mc.setOutcome(state).facts));
const deferred = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };
// What a pin-only fake adds to be a barrier the run can watch (create-facets.js bindPinBarrier): a port whose watch the run
// registers its change count with, answering its cell that no change is under way. It never tells a change: these fakes
// place no pin while a pin is read.
const WATCHED = Object.freeze({ publishScreen: () => ({ watch() { return { open: false }; } }) });
const API_URL = `${S.API}/customapis`;
const created = () => ({ statusCode: 201, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ customapiid: R.API, CustomAPIRequestParameters: [{ customapirequestparameterid: R.REQ, uniquename: 'p' }] }) });

// A store with one attempt prepared and marked sending, and the set runWithManagedCreateSet takes over it.
function storeWithSet() {
  const store = R.open(newDir());
  const [token] = store.prepareAttemptSet([R.apiPlan()]);
  const [entry] = store.markAttemptSetSending([{ token, expected: R.apiExpected() }]);
  return { store, token, set: { store, entries: [entry], classify: R.apiClassifier(token), deleteCode: 'configuration-protected-removal-unsupported' } };
}
// One fenced client of `run` for `role`, its socket recording each handoff and answering the deep insert 201 (or what
// `respond(req)` answers: a response, a promise of one, or nothing for the default). `observer(req)`: a wrapper above the
// fence that awaits its promise before handing the request on (a send observer's own store work). `bypass`: a client whose
// request never reaches the fence, answered 201 by a local layer (no handoff, no service evidence).
function clientOf(E, run, role, handoffs, { respond = null, gateOver = null, observer = null, bypass = false } = {}) {
  const connection = run.connection(role);
  const request = async (req) => {
    handoffs.push(`${role === 'dataverse' ? '' : `${role} `}${req.method} ${new URL(req.url).pathname.split('/').pop()}`);
    await new Promise((r) => setImmediate(r));
    const scripted = respond ? await respond(req) : null;
    if (scripted) return scripted;
    return req.method === 'POST' ? created() : { statusCode: 204, headers: {}, body: '' };
  };
  const base = E.workflow.createWorkflowEffectKit(nodeHost).createWorkflowEffectGate({ store: S.emptyEffectStore() });
  const gate = gateOver ? Object.assign(Object.create(base), gateOver(base)) : base;
  const fence = connection.fence(request);
  const fenced = bypass ? async () => created() : fence;
  return E.transport.createHttpClient(S.ORG, {
    getToken: () => 'test-token-0123456789abcdefghijklmnopqrstuvwxyz', request: observer ? (req) => observer(req).then(() => fenced(req)) : fenced,
    sleep: async () => {}, random: () => 0, now: () => 0, url: { parse: nodeUrlFacts }, parseDate: Date.parse, dataverseOrigin, ...connection.decisions({ workflowEffectGate: gate }),
  });
}
// One run with the managed create kit and one client per role (clientOf), all recording into one list of handoffs.
function world(E, { kit = KIT, roles = ['dataverse'], ...opts } = {}) {
  const run = E.run.createGateRun(kit ? { managedCreate: kit } : undefined);
  const handoffs = [];
  const clients = Object.fromEntries(roles.map((role) => [role, clientOf(E, run, role, handoffs, opts)]));
  return { run, root: run.views({ clients }), handoffs };
}
const err = (e) => (e ? `${e.code || e.name}: ${e.message}` : null);
const ticks = async (n = 5) => { for (let i = 0; i < n; i += 1) await new Promise((r) => setImmediate(r)); };
// A Dataverse refusal that says the create never started (managed-feature-contract.js notStartedAnswer: a 400 with a code).
const notStarted = () => ({ statusCode: 400, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { code: '0x80040237', message: 'Duplicate.' } }) });
// The store as another run that claimed the attempt sees it: its send window at a later epoch (or opened, if there was none)
// — in its cached copy and in a reread of its file alike.
function reclaimed(store) {
  const view = Object.create(store);
  const claim = (snap) => {
    const copy = JSON.parse(JSON.stringify(snap));
    for (const a of copy.envelope.attempts) a.sendWindow = { possible: 1, notStarted: 0, epoch: a.sendWindow ? a.sendWindow.epoch + 1 : 1 };
    return copy;
  };
  view.snapshot = () => claim(store.snapshot());
  view.refresh = () => claim(store.refresh());
  return view;
}
// The store, until `reclaim()`: from then on as another run that claimed its attempts sees it (reclaimed).
function switchable(store) {
  const view = Object.create(store);
  let seen = store;
  view.snapshot = () => seen.snapshot();
  view.refresh = () => seen.refresh();
  view.reclaim = () => { seen = reclaimed(store); };
  return view;
}
// The store, its row seals answering `answer()` once each seal is written (sealed resolved): a promise, a value, a throw.
function sealingWith(store, answer, sealed = deferred()) {
  const view = Object.create(store);
  view.sealRowDispatch = (a) => { store.sealRowDispatch(a); sealed.resolve(); return answer(); };
  return view;
}
const apiReq = () => ({ method: 'POST', url: API_URL, body: JSON.stringify(R.apiBody()), headers: {} });
const outcomes = (E, state) => factsOf(E, state).map((f) => [f.kind, f.outcome, f.status, ...['unanswered', 'handedOff', 'unreadable', 'notStarted'].filter((k) => k in f).map((k) => `${k} ${f[k]}`)]);

for (const [where, E] of [['node', loaded], ['bare vm', bare.exports]]) {
  test(`managed create set (${where}): a run made without the content kit, or with an incomplete one, refuses the facet as a wiring fault`, async () => {
    const w = world(E, { kit: null });
    assert.match(refusalNow(() => w.run.managedCreateSet(storeWithSet().set)), /^TypeError: managedCreateSet: the run was made without the managed create content kit/);
    await assert.rejects(w.run.runManagedCreateSet(w.root, storeWithSet().set, async () => {}), { name: 'TypeError' });
    assert.match(refusalNow(() => E.run.createGateRun({ managedCreate: { ...KIT, answerOf: null } })), /^TypeError: managedCreate: the content kit needs/);
  });

  test(`managed create set (${where}): the set's refusal a function caught is its localError, not its error; a throw of the function's own is its error`, async () => {
    const w = world(E);
    const { store, set } = storeWithSet();
    w.run.bindManagedCreateStore(store);
    const caught = await w.run.runManagedCreateSet(w.root, set, async (v) => refusal(v.dataverse.delete(`${API_URL}(${R.API})`)));
    assert.match(caught.value, /^configuration-protected-removal-unsupported: a DELETE was not sent/);
    assert.equal(caught.error, null);
    assert.equal(caught.localError.code, 'configuration-protected-removal-unsupported');
    const own = await w.run.runManagedCreateSet(w.root, storeWithSet().set, async () => { throw new Error('the function\'s own'); });
    assert.equal(own.error.message, 'the function\'s own');
    assert.equal(own.localError, null);
    assert.deepEqual(w.handoffs, []);
  });

  test(`managed create set (${where}): a set is not opened beneath a closed scope — its function never runs, nothing is sealed`, async () => {
    const w = world(E);
    const { store, set } = storeWithSet();
    w.run.bindManagedCreateStore(store);
    let escaped;
    await w.root.withScope(w.run.configurationWrite(), async (c) => { escaped = c; });
    let ran = false;
    const out = await w.run.runManagedCreateSet(escaped, set, async () => { ran = true; });
    assert.equal(ran, false);
    assert.match(`${out.error.code}: ${out.error.message}`, /^gate-scope-refused: a managedCreateSet scope was not opened: the scope it was opened from is closed$/);
    assert.equal(store.snapshot().envelope.attempts[0].rowProtocol.rows.filter((r) => r.dispatched).length, 0);
  });

  test(`managed create set (${where}): a send handle seals once; a second dispatch, and any request after the close, are refused and latched`, () => {
    const { store, set } = storeWithSet();
    const state = E.mc.createSetState(set, KIT);
    const h = E.mc.screenSet(state, store, { method: 'POST', url: API_URL, body: JSON.stringify(R.apiBody()), headers: {} });
    assert.equal(h.dispatching(), undefined, 'a store that seals at once: nothing to join');
    assert.match(refusalNow(() => h.dispatching()), /a send-once row request was about to be sent a second time/);
    assert.equal(state.errors.length, 1);
    E.mc.closeSet(state);
    assert.deepEqual(factsOf(E, state).map((f) => [f.kind, f.outcome]), [['customApi', 'unknown'], ['customApiRequestParameter', 'unknown']]);
    h.answered(created());
    assert.equal(E.mc.setOutcome(state).facts.length, 2, 'an answer after the close is not read');
    E.mc.closeSet(state);
    assert.equal(E.mc.setOutcome(state).facts.length, 2, 'a second close counts nothing twice');
    assert.match(refusalNow(() => E.mc.screenSet(state, store, { method: 'POST', url: API_URL, body: JSON.stringify(R.apiBody()), headers: {} })), /its create set has ended/);
    assert.equal(E.mc.screenSet(state, store, { method: 'GET', url: API_URL }), null, 'a read is not the set\'s');
  });

  test(`managed create set (${where}): a seal still held when the set closes counts as unknown, and once it settles nothing is sent`, async () => {
    const { store, set } = storeWithSet();
    const hold = deferred();
    const held = Object.create(store);
    held.sealRowDispatch = (a) => { const out = store.sealRowDispatch(a); return hold.promise.then(() => out); };
    const state = E.mc.createSetState({ ...set, store: held }, KIT);
    const h = E.mc.screenSet(state, held, { method: 'POST', url: API_URL, body: JSON.stringify(R.apiBody()), headers: {} });
    const join = h.dispatching();
    assert.match(refusalNow(() => h.dispatching()), /about to be sent a second time/, 'a second dispatch while the seal is held');
    E.mc.closeSet(state);
    assert.deepEqual(factsOf(E, state).map((f) => f.outcome), ['unknown', 'unknown']);
    hold.resolve();
    assert.match(await refusal(join), /^managed-create-request-mismatch: a row request was sent after its create set ended; it was not sent$/);
  });

  // The create run's hook over a recording barrier: each pin records its release; `prepare` may hold its evidence.
  // The body a draft's push must carry is `{ id }`, or `{ id, artifact }` when the draft names one.
  function pinWorld(E, { store = {}, hold = null, ...opts } = {}) {
    const w = world(E, opts);
    const pins = [];
    const prepared = [];
    const prepare = async ({ kind, id, artifact }) => { prepared.push(`${kind} ${id}`); if (hold) await hold.promise; return artifact === undefined ? { id } : { id, artifact }; };
    const pinCreate = ({ collection, id, matches }) => { const pin = { collection, id, released: false, refused: false, matches, release() { pin.released = true; } }; pins.push(pin); return pin; };
    w.run.bindPinBarrier({ pinScreen: () => () => null, pinCreate, ...WATCHED });
    const families = { view: { collection: 'savedqueries', idField: 'savedqueryid' } };
    const hook = w.run.materialisedHook({ store, families, prepare });
    return { ...w, pins, prepared, hook };
  }
  const V1 = 'a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1';
  const V2 = 'b2b2b2b2-b2b2-4b2b-8b2b-b2b2b2b2b2b2';

  test(`create run (${where}): a scope's own failure is what its caller gets — a clean-up error of its close (a pin's release failing) is attached to it, not thrown in its place (control: after a success the close's error is the outcome)`, async () => {
    for (const fails of [true, false]) {
      const w = pinWorld(E);
      const out = await w.root.withScope(w.run.createRun(), async (c) => {
        await w.hook(c, { kind: 'view', id: V1 });
        w.pins[0].release = () => { throw new Error('the barrier refused the release'); };
        if (fails) throw new Error('the function failed');
        return 'done';
      }).then((v) => v, (e) => e);
      if (fails) {
        assert.equal(out.message, 'the function failed');
        assert.match(String(out.closeError && out.closeError.message), /pins were not all released/);
      } else {
        assert.match(out.message, /pins were not all released/);
      }
    }
  });

  test(`create run (${where}): a nested create owns fresh pins; each end releases its own, recording the pins that refused a push`, async () => {
    const w = pinWorld(E);
    const seen = [];
    await w.root.withScope(w.run.createRun(), async (outer) => {
      await w.hook(outer, { kind: 'view', id: V1 });
      await outer.withScope(w.run.createRun(), async (inner) => {
        await w.hook(inner, { kind: 'view', id: V2 });
        seen.push(`inner holds ${inner.createRun.pinned}, outer ${outer.createRun.pinned}`);
        w.pins[1].refused = true;
      });
      seen.push(`inner released ${w.pins[1].released}, outer ${w.pins[0].released}`);
      assert.equal(w.pins[0].matches({ id: V1 }), true);
      assert.equal(w.pins[0].matches({ id: V1, name: 'more' }), false);
    });
    assert.deepEqual(seen, ['inner holds 1, outer 1', 'inner released true, outer false']);
    assert.equal(w.pins[0].released, true);
    assert.deepEqual([...w.run.draftRefusals().keys()], [`view\u0000${V2}`]);
  });

  test(`create run (${where}): a pin set after its create ended is refused — no pin, the draft's refusal recorded`, async () => {
    const hold = deferred();
    const w = pinWorld(E, { hold });
    let pending;
    let reader;
    await w.root.withScope(w.run.createRun(), async (c) => { reader = c.createRun; pending = refusal(w.hook(c, { kind: 'view', id: V1 })); await Promise.resolve(); });
    assert.equal(reader.active, false);
    hold.resolve();
    assert.match(await pending, /^create-local-draft-changed: view .*: the create request cannot be tied to the draft this build made \(its create ended before its draft was pinned\), so it was not sent/);
    assert.deepEqual(w.pins, []);
    assert.deepEqual([...w.run.draftRefusals().keys()], [`view\u0000${V1}`]);
  });

  test(`create run (${where}): outside a create a protected draft is refused; with no store, or for a family not protected, nothing is asked or pinned`, async () => {
    const w = pinWorld(E);
    assert.match(await refusal(w.hook(w.root, { kind: 'view', id: V1 })), /it is not pushed under the build's create port\), so it was not sent/);
    assert.deepEqual([w.pins, w.prepared], [[], []], 'refused before its evidence is read');
    const unprotected = pinWorld(E);
    assert.equal(await unprotected.root.withScope(unprotected.run.createRun(), (c) => unprotected.hook(c, { kind: 'form', id: V1 })), undefined);
    const storeless = pinWorld(E, { store: null });
    assert.equal(await storeless.root.withScope(storeless.run.createRun(), (c) => storeless.hook(c, { kind: 'view', id: V1 })), undefined);
    assert.deepEqual([unprotected.prepared, storeless.prepared, unprotected.pins, storeless.pins], [[], [], [], []]);
  });
  // ---- a seal's and a note's answers are joined and read: only "recorded" is success ----

  test(`managed create set (${where}): a seal that does not answer that it was recorded — false, a promise of false, a rejection — is refused, latched, and stays unknown`, async () => {
    const answers = { false: () => false, 'a promise of false': () => Promise.resolve(false), 'a rejection': () => Promise.reject(Object.assign(new Error('the disk is full'), { code: 'EIO' })) };
    const seen = {};
    for (const [name, answer] of Object.entries(answers)) {
      const { store, set } = storeWithSet();
      const odd = sealingWith(store, answer);
      const state = E.mc.createSetState({ ...set, store: odd }, KIT);
      const h = E.mc.screenSet(state, odd, apiReq());
      seen[name] = await refusal(Promise.resolve().then(() => h.dispatching()));
      assert.equal(state.errors.length, 1, `${name}: latched`);
      assert.match(refusalNow(() => h.recheck()), /was not sent: an earlier request of this create set failed locally/, `${name}: not handed off`);
      E.mc.closeSet(state);
      assert.deepEqual(outcomes(E, state), [['customApi', 'unknown', null, 'unanswered true', 'handedOff false'], ['customApiRequestParameter', 'unknown', null, 'unanswered true', 'handedOff false']], `${name}: may be recorded, so unknown`);
    }
    assert.match(seen.false, /^managed-create-request-mismatch: a row request was not sent: its seal did not answer that it was recorded \(it answered false\)$/);
    assert.match(seen['a promise of false'], /its seal did not answer that it was recorded \(it answered false\)$/);
    assert.equal(seen['a rejection'], 'EIO: the disk is full');
  });

  test(`managed create set (${where}): a not-started note is joined — its rows are notStarted only once it answers recorded; a held note at the close is unknown; a rejected one leaves the reply as read`, async () => {
    const run = async (note, { closeFirst = false } = {}) => {
      const { store, set } = storeWithSet();
      const view = Object.create(store);
      view.noteRowsNotStarted = note;
      const state = E.mc.createSetState({ ...set, store: view }, KIT);
      const h = E.mc.screenSet(state, view, apiReq());
      h.dispatching();
      h.handed();
      const joined = h.answered(notStarted());
      const before = factsOf(E, state).length;
      if (closeFirst) E.mc.closeSet(state);
      await joined;
      E.mc.closeSet(state);
      return { before, after: outcomes(E, state), joined: typeof (joined && joined.then) };
    };
    const hold = deferred();
    const held = run(() => hold.promise.then(() => undefined));
    await ticks();
    hold.resolve();
    const ok = await held;
    assert.deepEqual([ok.before, ok.joined], [0, 'function'], 'nothing is read before the note answers; the client joins it');
    assert.deepEqual(ok.after.map((f) => [f[0], f[3]]), [['customApi', 'notStarted true'], ['customApiRequestParameter', 'notStarted true']]);
    const atClose = await run(() => ticks().then(() => undefined), { closeFirst: true });
    assert.deepEqual(atClose.after, [['customApi', 'unknown', null, 'unanswered true'], ['customApiRequestParameter', 'unknown', null, 'unanswered true']], 'still being noted when the set closed');
    for (const note of [() => Promise.reject(new Error('no disk')), () => false, () => { throw new Error('no disk'); }]) {
      const r = await run(note);
      assert.ok(r.after.every((f) => !f.includes('notStarted true')), 'not notStarted: the reply as read, nothing more');
      assert.equal(r.after.length, 2);
    }
  });

  test(`managed create set (${where}): a reply its decoder cannot read is latched and counted unknown (unreadable)`, async () => {
    const { store, set } = storeWithSet();
    const state = E.mc.createSetState(set, { ...KIT, answerOf: () => { throw new Error('unreadable reply'); } });
    const h = E.mc.screenSet(state, store, apiReq());
    h.dispatching();
    h.handed();
    assert.match(refusalNow(() => h.answered(created())), /unreadable reply/);
    assert.equal(state.errors.length, 1);
    E.mc.closeSet(state);
    assert.deepEqual(outcomes(E, state), [['customApi', 'unknown', 201, 'unreadable true'], ['customApiRequestParameter', 'unknown', 201, 'unreadable true']]);
  });

  // ---- at the handoff and on the reply: the set still owns what it sealed ----

  // One run's set over `store` (bound), its function given the set's view.
  const runSet = async (w, made, store, fn) => {
    w.run.bindManagedCreateStore(store);
    return w.run.runManagedCreateSet(w.root, { ...made.set, store }, (v) => fn(v));
  };

  test(`managed create set (${where}): a request whose seal was held is rechecked at the handoff — a sibling's refusal latched meanwhile, or another run's claim of the attempt, and it never leaves`, async () => {
    for (const how of ['a sibling DELETE', 'a reclaimed attempt']) {
      const w = world(E);
      const made = storeWithSet();
      const hold = deferred();
      const sealed = deferred();
      const base = switchable(made.store);
      const store = sealingWith(base, () => hold.promise.then(() => undefined), sealed);
      const out = await runSet(w, made, store, async (v) => {
        const post = refusal(v.dataverse.post(API_URL, R.apiBody()));
        await sealed.promise;
        if (how === 'a sibling DELETE') await refusal(v.dataverse.delete(`${API_URL}(${R.API})`));
        else base.reclaim();
        hold.resolve();
        return post;
      });
      assert.deepEqual(w.handoffs, [], `${how}: nothing left`);
      assert.match(out.value, how === 'a sibling DELETE' ? /a row request was not sent: an earlier request of this create set failed locally/ : /a row request was not sent: its attempt was claimed by another run since it was sealed/);
      assert.ok(out.localError, `${how}: the set's failure`);
      assert.deepEqual(JSON.parse(JSON.stringify(out.facts)).map((f) => [f.outcome, f.handedOff]), [['unknown', false], ['unknown', false]], how);
    }
  });

  // The run's last reread of the store (the handoff's recheck) is a pre-check: another run writing the file after it —
  // here the attempt's window moved to another epoch, written to the file itself, not to this run's views — would still
  // see the request leave if nothing held the epoch through the port call. The run holds it under the store's lease
  // (epoch-hold.js): the file reread under that lease refuses, nothing leaves. Control: no write, the create leaves once.
  test(`managed create set (${where}): the exact epoch is held through the port call — another run's claim written to the store file after the run's last reread of it, and nothing leaves (control: no claim, it leaves once)`, async () => {
    for (const claim of [true, false]) {
      const w = world(E);
      const made = storeWithSet();
      const store = Object.create(made.store);
      let sealed = false;
      let wrote = false;
      store.sealRowDispatch = (a) => { const out = made.store.sealRowDispatch(a); sealed = true; return out; };
      store.refresh = () => {
        const view = made.store.refresh();
        if (claim && sealed && !wrote) {
          wrote = true;
          const raw = JSON.parse(fs.readFileSync(made.store.file, 'utf8'));
          raw.attempts[0].sendWindow.epoch += 1;
          fs.writeFileSync(made.store.file, JSON.stringify(raw, null, 2));
        }
        return view;
      };
      const out = await runSet(w, made, store, async (v) => refusal(v.dataverse.post(API_URL, R.apiBody())));
      assert.equal(wrote, claim);
      assert.deepEqual(w.handoffs, claim ? [] : ['POST customapis'], `${claim ? 'claimed' : 'control'}: ${out.value}`);
      if (claim) {
        assert.match(out.value, /no longer holds its attempt in the epoch it was marked under/);
        assert.deepEqual(JSON.parse(JSON.stringify(out.facts)).map((f) => [f.outcome, f.handedOff]), [['unknown', false], ['unknown', false]]);
      }
    }
  });

  test(`managed create set (${where}): the workflow gate's recheck refusing at the handoff is the set's first failure; nothing after it is sent`, async () => {
    const no = Object.assign(new Error('a POST was not sent: the workflow effect it is the dispatch of was settled meanwhile'), { code: 'managed-workflow-effect-mismatch' });
    const w = world(E, { gateOver: () => ({ recheck() { throw no; } }) });
    const made = storeWithSet();
    const out = await runSet(w, made, made.store, async (v) => [await refusal(v.dataverse.post(API_URL, R.apiBody())), await refusal(v.dataverse.post(`${S.API}/AddSolutionComponent`, { ComponentId: R.API, ComponentType: 10134 }))]);
    assert.deepEqual(w.handoffs, []);
    assert.equal(err(out.localError), err(no));
    assert.match(out.value[1], /failed locally/);
  });

  test(`managed create set (${where}): a reply held while the run starts a new attempt, or another run claims the attempt, is late evidence: nothing is read for the set, its rows stay unknown`, async () => {
    for (const how of ['newAttempt', 'reclaim']) {
      const handed = deferred();
      const reply = deferred();
      const w = world(E, { respond: async () => { handed.resolve(); await reply.promise; return created(); } });
      const made = storeWithSet();
      const store = switchable(made.store);
      const out = await runSet(w, made, store, async (v) => {
        const post = refusal(v.dataverse.post(API_URL, R.apiBody()));
        await handed.promise;
        if (how === 'newAttempt') w.run.newAttempt(); else store.reclaim();
        reply.resolve();
        return post;
      });
      assert.deepEqual(w.handoffs, ['POST customapis'], how);
      assert.deepEqual(JSON.parse(JSON.stringify(out.facts)).map((f) => [f.outcome, f.unanswered]), [['unknown', true], ['unknown', true]], `${how}: nothing read`);
      assert.deepEqual(JSON.parse(JSON.stringify(w.run.lateEvidence())).map((e) => [e.status, e.state]), [[201, 'superseded']], how);
    }
  });

  test(`managed create set (${where}): a set is opened only from a view the run made — a copy, a forwarding object or another run's view is a wiring fault; nothing runs or is sent`, async () => {
    const w = world(E);
    const other = world(E);
    let ran = false;
    for (const from of [{ ...w.root }, Object.create(w.root), other.root]) {
      await assert.rejects(w.run.runManagedCreateSet(from, storeWithSet().set, async () => { ran = true; }), (e) => e.name === 'TypeError' && /a view of this run is required/.test(e.message));
    }
    assert.equal(ran, false);
    assert.deepEqual([w.handoffs, other.handoffs], [[], []]);
  });

  // ---- the create run: authority after the evidence, one pin per draft, the run-wide screen, the hook as work ----

  test(`create run (${where}): a create that is cancelled, rolled over, or whose push scope closed while its evidence was read pins nothing`, async () => {
    for (const how of ['cancel', 'newAttempt', 'a closed scope beneath it']) {
      const hold = deferred();
      const w = pinWorld(E, { hold });
      let pending;
      let reader;
      let active = null;
      let result = null;
      // A cancelled run's scope may settle its withScope with the cancellation: what is asserted is read after it.
      await w.root.withScope(w.run.createRun(), async (c) => {
        reader = c.createRun;
        if (how === 'a closed scope beneath it') {
          await c.withScope(w.run.configurationWrite(), async (d) => { pending = refusal(w.hook(d, { kind: 'view', id: V1 })); await Promise.resolve(); });
        } else {
          pending = refusal(w.hook(c, { kind: 'view', id: V1 }));
          await Promise.resolve();
          w.run[how]();
          active = reader.active;
        }
        hold.resolve();
        result = await pending;
      }).catch(() => {});
      assert.match(result, /its create ended before its draft was pinned\), so it was not sent/, how);
      if (how !== 'a closed scope beneath it') assert.equal(active, false, `${how}: its reader no longer active`);
      assert.deepEqual([w.prepared, w.pins], [[`view ${V1}`], []], how);
    }
  });

  test(`create run (${where}): a draft materialised twice in its create keeps one pin, released at the end; another body the second time is refused`, async () => {
    const w = pinWorld(E);
    let second;
    await w.root.withScope(w.run.createRun(), async (c) => {
      await w.hook(c, { kind: 'view', id: V1 });
      await w.hook(c, { kind: 'view', id: V1 });
      assert.equal(c.createRun.pinned, 1);
      second = await refusal(w.hook(c, { kind: 'view', id: V1, artifact: 'edited' }));
    });
    assert.equal(w.pins.length, 1, 'one pin');
    assert.equal(w.pins[0].released, true, 'and it is released');
    assert.match(second, /it was materialised again in its create with another body than the one already pinned\), so it was not sent/);
  });

  test(`create run (${where}): the run's pins stop a write on every connection of the run, a write already waiting above the fence included; once released, both leave`, async () => {
    const gate = { wait: null };
    const w = world(E, { roles: ['dataverse', 'other'], observer: () => gate.wait || Promise.resolve() });
    w.run.bindPinBarrier(createPublicationBarrier());
    const hook = w.run.materialisedHook({ store: {}, families: { view: { collection: 'savedqueries', idField: 'savedqueryid' } }, prepare: async ({ id }) => ({ savedqueryid: id, name: 'Declared' }) });
    const push = (role) => S.settle(w.root[role].post(`${S.API}/savedqueries`, { savedqueryid: V1, name: 'Other' }));
    const results = [];
    await w.root.withScope(w.run.createRun(), async (c) => {
      // A write already waiting above the fence (a send observer's own store work) when the pin is set.
      const release = deferred();
      gate.wait = release.promise;
      const waiting = push('dataverse');
      await ticks();
      gate.wait = null;
      await hook(c, { kind: 'view', id: V1 });
      release.resolve();
      results.push(await waiting, await push('dataverse'), await push('other'));
    });
    assert.deepEqual(results, ['status 409', 'status 409', 'status 409']);
    assert.deepEqual(w.handoffs, [], 'a stopped write is never handed off');
    results.length = 0;
    results.push(await push('dataverse'), await push('other'));
    assert.deepEqual(results, ['ok', 'ok'], 'the create ended: its pin released');
    assert.deepEqual(w.handoffs, ['POST savedqueries', 'other POST savedqueries']);
  });

  test(`create run (${where}): a hook still reading its evidence is its view's pending work; a sibling's drain does not wait for it`, async () => {
    const hold = deferred();
    const w = pinWorld(E, { hold });
    await w.root.withScope(w.run.createRun(), async (c) => {
      const hooked = w.hook(c, { kind: 'view', id: V1 });
      assert.deepEqual([w.run.pending(c), w.run.pending('createRun'), w.run.pending(w.root)], [1, 1, 1]);
      await w.root.withScope(w.run.configurationWrite(), async (s) => {
        assert.equal(w.run.pending(s), 0);
        await w.run.drain(s);
      });
      let drained = false;
      const d = w.run.drain(c).then(() => { drained = true; });
      await ticks();
      assert.equal(drained, false, 'its own view waits for it');
      hold.resolve();
      await hooked;
      await d;
      assert.equal(w.run.pending(c), 0);
    });
  });
  // ---- a real configuration producer, through a set opened explicitly ----

  // The environment variable value the protected create driver posts after its definition (lib/configuration-create-bindings.js
  // postPlannedVariableValue), driven unchanged against the set's view through the adapter a producer is handed: bound to
  // the set's child view it is the set's sealed, acknowledged row; bound to the root (a producer that captured its parent)
  // it leaves as any write, unsealed — the facet is the view the producer is given, so the witness keeps both.
  test(`managed create set (${where}): witness — the real value producer, handed the set's child view, sends its row sealed and acknowledged; handed the root, it leaves unsealed`, async () => {
    const spec = { minimumPluginVersion: '2.21.0', solution: { uniqueName: 'ContosoSol', publisherPrefix: 'contoso' }, environmentVariables: [{ schemaName: 'contoso_ApiBase', type: 'string', defaultValue: 'x' }] };
    const ev = CB.planOf(spec, { kind: 'environmentVariable', key: 'contoso_ApiBase', bindings: CA.readDeploymentBindings({ EnvironmentVariables: [{ SchemaName: 'contoso_ApiBase', Value: 'private-value-7f3a' }] }, spec), solution: 'ContosoSol', componentTypes: {} });
    const valueRow = ev.plan.rows.find((r) => r.kind === 'environmentVariableValue');
    const adapter = (view) => ({ withoutSolution: () => ({ post: (p, body, options) => view.dataverse.post(`${S.API}${p}`, body, options) }) });
    const run = async (via) => {
      const store = R.open(newDir());
      const [attempt] = createManagedCreateContext({ store, notFoundCode: CB.NOT_FOUND_CODE }).begin([ev.plan]);
      const w = world(E, { respond: () => ({ statusCode: 201, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ environmentvariablevalueid: valueRow.id }) }) });
      w.run.bindManagedCreateStore(store);
      const set = { store, entries: [{ token: attempt.token, epoch: attempt.epoch }], classify: CB.createClassifier([{ token: attempt.token, planned: ev }]), deleteCode: CB.DELETE_CODE, label: 'configuration create' };
      const out = await w.run.runManagedCreateSet(w.root, set, (child) => refusal(CB.postPlannedVariableValue(adapter(via === 'child' ? child : w.root), ev)));
      const rows = store.snapshot().envelope.attempts[0].rowProtocol.rows;
      return { value: out.value, localError: err(out.localError), facts: JSON.parse(JSON.stringify(out.facts)).map((f) => [f.kind, f.outcome, f.status]), handoffs: w.handoffs, sealed: rows.filter((r) => r.dispatched).map((r) => r.kind) };
    };
    assert.deepEqual(await run('child'), { value: 'ok', localError: null, facts: [['environmentVariableValue', 'acknowledged', 201]], handoffs: ['POST environmentvariablevalues'], sealed: ['environmentVariableValue'] });
    assert.deepEqual(await run('root'), { value: 'ok', localError: null, facts: [], handoffs: ['POST environmentvariablevalues'], sealed: [] }, 'control: the captured root is not the set\'s');
  });

  // ---- a seal that may have written, the store's authoritative epoch, acknowledgements tied to a handoff ----

  test(`managed create set (${where}): a seal that throws at once after it may have written stays unknown; a throw the store raised before writing is a refusal with nothing to count`, () => {
    const coded = (code, more = {}) => () => Object.assign(new Error('the seal failed'), code ? { code } : {}, more);
    const cases = [
      ['an uncoded throw after the write', coded(null), true],
      ['a failed read-back (the file may already be replaced)', coded('managed-binding-write-failed'), true],
      ['a store that says it may have written', coded('managed-binding-store-busy', { refusedBeforeWrite: false }), true],
      ['a lease not obtained', coded('managed-binding-store-busy'), false],
      ['a store that says it wrote nothing', coded(null, { refusedBeforeWrite: true }), false],
    ];
    for (const [name, error, wrote] of cases) {
      const { store, set } = storeWithSet();
      const view = Object.create(store);
      view.sealRowDispatch = (a) => { if (wrote) store.sealRowDispatch(a); throw error(); };
      const state = E.mc.createSetState({ ...set, store: view }, KIT);
      const h = E.mc.screenSet(state, view, apiReq());
      assert.match(refusalNow(() => h.dispatching()), /the seal failed/, name);
      E.mc.closeSet(state);
      assert.deepEqual(outcomes(E, state), wrote ? [['customApi', 'unknown', null, 'unanswered true', 'handedOff false'], ['customApiRequestParameter', 'unknown', null, 'unanswered true', 'handedOff false']] : [], name);
    }
  });

  // A handle whose cached copy (snapshot) stays as this run last read the store, while a reread of the file (refresh)
  // shows, from `reclaim()` on, another run's claim of its attempts: only the reread is authoritative.
  function staleCache(store) {
    const view = Object.create(store);
    const later = reclaimed(store);
    let claimed = false;
    view.snapshot = () => store.snapshot();
    view.refresh = () => (claimed ? later.refresh() : store.refresh());
    view.reclaim = () => { claimed = true; };
    return view;
  }

  test(`managed create set (${where}): the store's epoch is read from its file, not a stale cached copy — at the handoff, on the reply and after a held note`, async () => {
    // At the handoff: the seal held while another run claims the attempt.
    {
      const w = world(E);
      const made = storeWithSet();
      const hold = deferred();
      const sealed = deferred();
      const base = staleCache(made.store);
      const store = sealingWith(base, () => hold.promise.then(() => undefined), sealed);
      const out = await runSet(w, made, store, async (v) => {
        const post = refusal(v.dataverse.post(API_URL, R.apiBody()));
        await sealed.promise;
        base.reclaim();
        hold.resolve();
        return post;
      });
      assert.deepEqual(w.handoffs, [], 'at the handoff: nothing left');
      assert.match(out.value, /its attempt was claimed by another run since it was sealed/);
    }
    // On the reply, and after a held not-started note: late evidence, nothing noted for the set.
    for (const how of ['reply', 'held note']) {
      const handed = deferred();
      const reply = deferred();
      const noteHold = deferred();
      const w = world(E, { respond: async () => { handed.resolve(); await reply.promise; return how === 'reply' ? created() : notStarted(); } });
      const made = storeWithSet();
      const base = staleCache(made.store);
      let store = base;
      if (how === 'held note') {
        store = Object.create(base);
        store.noteRowsNotStarted = (a) => { const out = base.noteRowsNotStarted(a); return noteHold.promise.then(() => out); };
      }
      const out = await runSet(w, made, store, async (v) => {
        const post = refusal(v.dataverse.post(API_URL, R.apiBody()));
        await handed.promise;
        if (how === 'reply') base.reclaim();
        reply.resolve();
        if (how === 'held note') { await ticks(); base.reclaim(); noteHold.resolve(); }
        return post;
      });
      assert.deepEqual(w.handoffs, ['POST customapis'], how);
      assert.deepEqual(JSON.parse(JSON.stringify(out.facts)).map((f) => [f.outcome, f.unanswered, f.notStarted]), [['unknown', true, undefined], ['unknown', true, undefined]], `${how}: nothing read`);
      assert.deepEqual(JSON.parse(JSON.stringify(w.run.lateEvidence())).map((e) => [e.status, e.state]), [[how === 'reply' ? 201 : 400, 'superseded']], how);
    }
  });

  test(`managed create set (${where}): an attempt the set took with no send window, opened by another run since, is refused before its seal — nothing sealed, nothing sent`, async () => {
    const store = R.open(newDir());
    const [token] = store.prepareAttemptSet([R.apiPlan()]);
    const [entry] = store.markAttemptSetSending([{ token, expected: R.apiExpected() }], { observed: false });
    assert.equal(entry.epoch, null);
    const made = { store, set: { store, entries: [entry], classify: R.apiClassifier(token), deleteCode: 'configuration-protected-removal-unsupported' } };
    const w = world(E);
    const view = staleCache(store);
    view.reclaim();
    const out = await runSet(w, made, view, (v) => refusal(v.dataverse.post(API_URL, R.apiBody())));
    assert.match(out.value, /its attempt was claimed by another run since its create set took it over/);
    assert.deepEqual(w.handoffs, []);
    assert.deepEqual(store.refresh().envelope.attempts[0].rowProtocol.rows.filter((r) => r.dispatched), [], 'nothing sealed');
    assert.deepEqual(JSON.parse(JSON.stringify(out.facts)), []);
    // An entry that omits the epoch of an attempt whose window is open: the store would skip its own epoch check for it.
    const omitted = storeWithSet();
    const w2 = world(E);
    const out2 = await runSet(w2, { set: { ...omitted.set, entries: [{ token: omitted.token }] } }, omitted.store, (v) => refusal(v.dataverse.post(API_URL, R.apiBody())));
    assert.match(out2.value, /its attempt was claimed by another run since its create set took it over/);
    assert.deepEqual([w2.handoffs, omitted.store.refresh().envelope.attempts[0].rowProtocol.rows.filter((r) => r.dispatched)], [[], []], 'nothing sealed or sent');
  });

  test(`managed create set (${where}): a not-started refusal noted by the real store is read as notStarted — the note un-seals the rows, and that is not taken for a lost seal`, async () => {
    const w = world(E, { respond: () => notStarted() });
    const made = storeWithSet();
    const out = await runSet(w, made, made.store, (v) => refusal(v.dataverse.post(API_URL, R.apiBody())));
    assert.deepEqual(w.handoffs, ['POST customapis']);
    assert.deepEqual(JSON.parse(JSON.stringify(out.facts)).map((f) => [f.kind, f.notStarted]), [['customApi', true], ['customApiRequestParameter', true]]);
    assert.deepEqual(JSON.parse(JSON.stringify(w.run.lateEvidence())), []);
    assert.equal(made.store.refresh().envelope.attempts[0].sendWindow.notStarted, 1);
  });

  test(`managed create set (${where}): only a request the fence handed to the socket is acknowledged — a local 201 above the fence and a create pin's 409 are no service evidence`, async () => {
    const local = world(E, { bypass: true });
    const a = storeWithSet();
    const bypassed = await runSet(local, a, a.store, (v) => refusal(v.dataverse.post(API_URL, R.apiBody())));
    const pinned = world(E);
    pinned.run.bindPinBarrier({ pinScreen: () => (out) => (out.method === 'POST' ? { statusCode: 409, headers: { 'content-type': 'application/json; charset=utf-8' }, body: JSON.stringify({ error: { code: 'create-local-draft-changed', message: 'pinned by the test' } }) } : null), pinCreate: () => ({ release() {} }), ...WATCHED });
    const b = storeWithSet();
    const stopped = await runSet(pinned, b, b.store, (v) => refusal(v.dataverse.post(API_URL, R.apiBody())));
    for (const [how, out, w] of [['a local 201', bypassed, local], ['a pin\'s 409', stopped, pinned]]) {
      assert.deepEqual(w.handoffs, [], how);
      assert.deepEqual(JSON.parse(JSON.stringify(out.facts)).map((f) => [f.outcome, f.handedOff]), [['unknown', false], ['unknown', false]], `${how}: sealed, never handed off, so unknown`);
    }
  });

  // The pin screen is the last code outside the gate before a direct hand-off, so the run's own liveness is read again
  // after it, on its own: with no dispatch facet engaged (a run made without the dispatch kit, a pin-only barrier), a run
  // cancelled from inside a screen that then answers "no pin" still sends nothing. Control: the same screen without the
  // cancel lets the write leave once.
  test(`create run (${where}): a run cancelled from inside its pin screen, which then answers no pin, sends nothing — with no dispatch facet engaged; control: the same screen without the cancel lets the write leave`, async () => {
    const r = {};
    for (const cancel of [true, false]) {
      const w = world(E);
      w.run.bindPinBarrier({ pinScreen: () => () => { if (cancel) w.run.cancel(); return null; }, pinCreate: () => ({ release() {} }), ...WATCHED });
      const out = await refusal(w.root.withScope(w.run.configurationWrite(), (v) => v.dataverse.patch(`${S.API}/accounts(${R.API})`, { name: 'a' })));
      r[cancel ? 'cancelled in the screen' : 'control'] = [out.split(':')[0], w.handoffs];
    }
    assert.deepEqual(r, {
      'cancelled in the screen': ['gate-scope-refused', []],
      'control': ['ok', ['PATCH accounts(' + R.API + ')']],
    });
  });

  test(`create run (${where}): a barrier whose pinScreen() answers no screen, or throws, is not bound — the protected hooks stay unavailable, and a good barrier binds after it`, () => {
    const families = { view: { collection: 'savedqueries', idField: 'savedqueryid' } };
    for (const [how, pinScreen] of [['no screen', () => null], ['a throw', () => { throw new Error('no screen today'); }]]) {
      const w = world(E);
      assert.notEqual(refusalNow(() => w.run.bindPinBarrier({ pinScreen, pinCreate: () => ({ release() {} }), ...WATCHED })), 'ok', how);
      assert.match(refusalNow(() => w.run.materialisedHook({ store: {}, families, prepare: async () => ({}) })), /no publication barrier to pin with/, `${how}: still unbound`);
      assert.equal(refusalNow(() => w.run.bindPinBarrier({ pinScreen: () => () => null, pinCreate: () => ({ release() {} }), ...WATCHED })), 'ok', `${how}: a good barrier binds after it`);
    }
  });

  // A pin read is revalidated on the count of the barrier's changes the run keeps (final-leave.js rechecked), and only a
  // barrier that tells its changes (publishScreen().watch) keeps that count moving: a barrier that cannot be watched would
  // have its pins read once, a pass decided on a barrier that changed meanwhile, so it is not bound at all.
  test(`create run (${where}): a barrier the run cannot watch — no publishScreen, one that answers no port, a port with no watch, or a watch that answers no cell — is not bound, the protected hooks stay unavailable; control: a watched barrier binds`, () => {
    const families = { view: { collection: 'savedqueries', idField: 'savedqueryid' } };
    const pinOnly = { pinScreen: () => () => null, pinCreate: () => ({ release() {} }) };
    for (const [how, extra] of [['no publishScreen', {}], ['no port', { publishScreen: () => null }], ['no watch', { publishScreen: () => ({ screen() {} }) }], ['a watch that answers no cell', { publishScreen: () => ({ watch() {} }) }]]) {
      const w = world(E);
      assert.match(refusalNow(() => w.run.bindPinBarrier({ ...pinOnly, ...extra })), /^TypeError: bindPinBarrier: .*watch/, how);
      assert.match(refusalNow(() => w.run.materialisedHook({ store: {}, families, prepare: async () => ({}) })), /no publication barrier to pin with/, `${how}: still unbound`);
    }
    assert.equal(refusalNow(() => world(E).run.bindPinBarrier({ ...pinOnly, ...WATCHED })), 'ok', 'control: a watched barrier binds');
  });

  // ---- every clean-up runs to its end: a step that throws is reported, and the steps after it still run ----

  // The real barrier, its pins wrapped: each release and each read of `refused` is recorded, and `fail` (a `release i` or a
  // `refused i`) throws instead — a release that throws before releasing, so its own pin stays. `answer` makes the failing
  // release answer instead of throwing: a rejected promise (and its pin stays), or, its pin released, a promise fulfilled
  // with nothing, a value, or a thenable (whose `then` counts its calls in `thens`).
  function recordedBarrier(fail = null, answer = 'throw') {
    const real = createPublicationBarrier();
    const calls = [];
    const thens = [];
    let n = 0;
    return {
      calls,
      thens,
      pinScreen: () => real.pinScreen(),
      publishScreen: () => real.publishScreen(),
      pinCreate(a) {
        const pin = real.pinCreate(a);
        const i = n;
        n += 1;
        return {
          release() {
            calls.push(`release ${i}`);
            if (fail !== `release ${i}`) return pin.release();
            if (answer === 'throw') throw new Error('the barrier failed to release');
            if (answer === 'rejected') return Promise.reject(new Error('the barrier failed to release, later'));
            pin.release();
            if (answer === 'fulfilled') return Promise.resolve();
            if (answer === 'value') return 'released';
            return { then() { thens.push(i); } };
          },
          get refused() { calls.push(`refused ${i}`); if (fail === `refused ${i}`) throw new Error('the pin could not be read'); return pin.refused; },
        };
      },
    };
  }
  const V3 = 'c3c3c3c3-c3c3-4c3c-8c3c-c3c3c3c3c3c3';
  // A create that pins `ids` over `barrier` and ends; answers how it ended, its reader's pin count after, and what a root
  // write to each id's row answered after it (`ok`, or the 409 a pin left behind stops it with).
  async function pinsReleased(E, ids, barrier) {
    const w = world(E);
    w.run.bindPinBarrier(barrier);
    const hook = w.run.materialisedHook({ store: {}, families: { view: { collection: 'savedqueries', idField: 'savedqueryid' } }, prepare: async ({ id }) => ({ savedqueryid: id, name: 'Declared' }) });
    let reader = null;
    const ended = await refusal(w.root.withScope(w.run.createRun(), async (c) => { reader = c.createRun; for (const id of ids) await hook(c, { kind: 'view', id }); }));
    const writes = [];
    for (const id of ids) writes.push(await S.settle(w.root.dataverse.post(`${S.API}/savedqueries`, { savedqueryid: id, name: 'Other' })));
    return { ended, pinned: reader.pinned, writes, handoffs: w.handoffs };
  }

  // Collects the rejections nobody handled while `fn` runs and a few turns after it (a release's rejected promise must be
  // observed by the clean-up, not left to the process).
  async function unhandledDuring(fn) {
    const seen = [];
    const on = (reason) => { seen.push(reason); };
    process.on('unhandledRejection', on);
    try {
      const out = await fn();
      for (let i = 0; i < 5; i += 1) await new Promise((r) => setImmediate(r));
      return { out, seen };
    } finally {
      process.off('unhandledRejection', on);
    }
  }

  test(`create run (${where}): a pin release that answers a rejected promise is a reported failure, not a success — the others are released, and its rejection is observed`, async () => {
    // Before: the teardown's promise went unread, so the close reported success and zero pins while the first pin, never
    // released, stopped a later root write to its row with 409.
    const barrier = recordedBarrier('release 0', 'rejected');
    const { out: r, seen } = await unhandledDuring(() => pinsReleased(E, [V1, V2], barrier));
    assert.match(r.ended, /^gate-cleanup-failed: .*pin 1 release \(gate-cleanup-answered\)/, 'reported by name');
    assert.doesNotMatch(r.ended, /pin 2 release/);
    assert.deepEqual(barrier.calls.filter((c) => c.startsWith('release')), ['release 0', 'release 1'], 'both releases attempted once');
    assert.notEqual(r.writes[0], 'ok', 'its pin may still be held, and is: the failure is the truth');
    assert.equal(r.writes[1], 'ok', 'the other row is free');
    assert.deepEqual(seen, [], 'the rejection is observed, not unhandled');
    const control = await pinsReleased(E, [V1, V2], recordedBarrier());
    assert.deepEqual([control.ended, control.writes], ['ok', ['ok', 'ok']]);
  });

  test(`create run (${where}): a pin release that throws does not cut the others short — the next pin is released, and a later root write to its row leaves`, async () => {
    // The first release does its work and then throws: before, the second was never attempted and its pin stopped the write.
    const real = createPublicationBarrier();
    const calls = [];
    const barrier = { pinScreen: () => real.pinScreen(), publishScreen: () => real.publishScreen(), pinCreate: (a) => { const pin = real.pinCreate(a); const i = calls.length; calls.push(i); return { refused: false, release() { calls.push(`release ${i}`); pin.release(); if (i === 0) throw new Error('the barrier failed after releasing'); } }; } };
    const r = await pinsReleased(E, [V1, V2], barrier);
    assert.match(r.ended, /^gate-cleanup-failed: .*pin 1 release/);
    assert.deepEqual(calls.filter((c) => typeof c === 'string'), ['release 0', 'release 1'], 'both releases attempted');
    assert.deepEqual([r.writes, r.handoffs], [['ok', 'ok'], ['POST savedqueries', 'POST savedqueries']], 'nothing left pinned');
    const control = await pinsReleased(E, [V1, V2], createPublicationBarrier());
    assert.deepEqual([control.ended, control.writes], ['ok', ['ok', 'ok']]);
  });

  // Each clean-up sequence of the two facets with a step that throws first, in the middle or last: every other step ran
  // once, the scope's bookkeeping is cleared, an unrelated root write is not blocked, and the failure is reported by name.
  const CLEANUPS = [
    ...['release', 'refused'].flatMap((step) => [0, 1, 2].map((at) => ({
      name: `a create's pins, ${step} of pin ${at + 1} of 3 throwing`,
      async check(E) {
        const barrier = recordedBarrier(`${step} ${at}`);
        const r = await pinsReleased(E, [V1, V2, V3], barrier);
        assert.match(r.ended, new RegExp(`^gate-cleanup-failed: .*pin ${at + 1} ${step === 'release' ? 'release' : 'refusal'}`), 'reported');
        assert.deepEqual(barrier.calls.slice().sort(), ['refused 0', 'refused 1', 'refused 2', 'release 0', 'release 1', 'release 2'], 'every step ran once');
        assert.equal(r.pinned, 0, 'the scope is cleared');
        // A release that threw before releasing leaves its own pin; every other row is free.
        assert.deepEqual(r.writes.filter((_, i) => !(step === 'release' && i === at)), ['ok', 'ok', ...(step === 'release' ? [] : ['ok'])], 'later root writes leave');
      },
    }))),
    // A release must be done when it returns (as the ambient route calls it): any answer but nothing is a failed step,
    // reported by name at once, and never read — a thenable's `then` is not called.
    ...['rejected', 'fulfilled', 'value', 'thenable'].flatMap((answer) => [0, 1, 2].map((at) => ({
      name: `a create's pins, the release of pin ${at + 1} of 3 answering ${answer}`,
      async check(E) {
        const barrier = recordedBarrier(`release ${at}`, answer);
        const { out: r, seen } = await unhandledDuring(() => pinsReleased(E, [V1, V2, V3], barrier));
        assert.match(r.ended, new RegExp(`^gate-cleanup-failed: .*pin ${at + 1} release \\(gate-cleanup-answered\\)`), 'reported');
        assert.equal((r.ended.match(/release \(/g) || []).length, 1, 'only that step reported');
        assert.deepEqual(barrier.calls.slice().sort(), ['refused 0', 'refused 1', 'refused 2', 'release 0', 'release 1', 'release 2'], 'every step ran once');
        assert.equal(r.pinned, 0, 'the scope is cleared');
        assert.deepEqual(r.writes.filter((_, i) => !(answer === 'rejected' && i === at)), answer === 'rejected' ? ['ok', 'ok'] : ['ok', 'ok', 'ok'], 'later root writes leave');
        assert.deepEqual([barrier.thens, seen], [[], []], 'nothing read off the answer; no rejection left unhandled');
      },
    }))),
    ...[0, 1, 2].map((at) => ({
      name: `a set's close, the facts of request ${at + 1} of 3 throwing`,
      check(E) {
        const { set } = storeWithSet();
        const state = E.mc.createSetState(set, KIT);
        const ran = [];
        for (const i of [0, 1, 2]) state.handles.push(() => { ran.push(i); if (i === at) throw new Error('its facts could not be read'); return [{ type: 'row', i }]; });
        assert.match(refusalNow(() => E.mc.closeSet(state)), new RegExp(`^gate-cleanup-failed: .*request ${at + 1} facts`), 'reported');
        assert.deepEqual(ran, [0, 1, 2], 'every step ran once');
        assert.equal(state.closed, true, 'closed');
        assert.deepEqual(JSON.parse(JSON.stringify(E.mc.setOutcome(state).facts)).map((f) => f.i), [0, 1, 2].filter((i) => i !== at), 'the others\' facts kept');
        E.mc.closeSet(state);
        assert.deepEqual(ran, [0, 1, 2], 'a second close runs nothing again');
      },
    })),
    {
      name: 'a pin made for a create that ended while it was made, its release throwing',
      async check(E) {
        const w = world(E);
        let released = 0;
        w.run.bindPinBarrier({ pinScreen: () => () => null, pinCreate: () => { w.run.cancel(); return { release() { released += 1; throw new Error('the barrier failed to release'); } }; }, ...WATCHED });
        const hook = w.run.materialisedHook({ store: {}, families: { view: { collection: 'savedqueries', idField: 'savedqueryid' } }, prepare: async ({ id }) => ({ savedqueryid: id }) });
        let failure = null;
        await w.root.withScope(w.run.createRun(), async (c) => { try { await hook(c, { kind: 'view', id: V1 }); } catch (e) { failure = e; } }).catch(() => {});
        assert.match(failure && failure.message, /its create ended before its draft was pinned/, 'still refused');
        assert.match(failure.cleanup && `${failure.cleanup.code}: ${failure.cleanup.message}`, /^gate-cleanup-failed: .*pin release/, 'reported');
        assert.equal(released, 1, 'released once');
        assert.deepEqual([...w.run.draftRefusals().keys()], [`view\u0000${V1}`], 'the refusal recorded');
      },
    },
    {
      name: 'a pin made for a create that ended while it was made, its release answering a rejected promise',
      async check(E) {
        const w = world(E);
        let released = 0;
        w.run.bindPinBarrier({ pinScreen: () => () => null, pinCreate: () => { w.run.cancel(); return { release() { released += 1; return Promise.reject(new Error('the barrier failed to release, later')); } }; }, ...WATCHED });
        const hook = w.run.materialisedHook({ store: {}, families: { view: { collection: 'savedqueries', idField: 'savedqueryid' } }, prepare: async ({ id }) => ({ savedqueryid: id }) });
        let failure = null;
        const { seen } = await unhandledDuring(() => w.root.withScope(w.run.createRun(), async (c) => { try { await hook(c, { kind: 'view', id: V1 }); } catch (e) { failure = e; } }).catch(() => {}));
        assert.match(failure && failure.message, /its create ended before its draft was pinned/, 'still refused');
        assert.match(failure.cleanup && `${failure.cleanup.code}: ${failure.cleanup.message}`, /^gate-cleanup-failed: .*pin release \(gate-cleanup-answered\)/, 'reported');
        assert.deepEqual([released, seen], [1, []], 'released once; its rejection observed');
      },
    },
  ];
  test(`gate clean-up (${where}): each clean-up sequence with a step that throws or answers anything but nothing first, in the middle or last — every other step ran once, the scope is cleared, nothing left blocks, the failure reported`, async () => {
    const failed = [];
    for (const row of CLEANUPS) {
      try { await row.check(E); } catch (e) { failed.push(`${row.name}: ${String(e.message).split('\n')[0]}`); }
    }
    assert.deepEqual(failed, []);
  });

  // ---- every hand-off to code outside the gate is followed by a full re-validation ----

  // What code outside the gate may do to the run before it returns control: cancel it, start a new attempt, or (inside a
  // set, over a `switchable` store) let another run claim the set's attempt.
  const ACTS = {
    cancel: (w) => w.run.cancel(),
    'a new attempt': (w) => w.run.newAttempt(),
    'another run\'s claim': (w, store) => store.reclaim(),
  };
  const SENDS = {
    row: (v) => refusal(v.dataverse.post(API_URL, R.apiBody())),
    effect: (v) => refusal(v.dataverse.post(`${S.API}/AddSolutionComponent`, { ComponentId: R.API, ComponentType: 10134 })),
    batch: (v) => refusal(v.dataverse.postRaw(B.BATCH_URL, B.changeset([B.rootOp(), B.reqOp(), B.respOp()]), { headers: { 'Content-Type': `multipart/mixed;boundary=${B.BATCH_ID}` } })),
  };
  SENDS.handle = SENDS.batch;
  const OTHER_BARRIER = { pinScreen: () => () => null, pinCreate: () => ({ release() {} }), ...WATCHED };

  // One row of HAND_OFF_ROWS run with `act`. Every callback, store method and content reader the set or the create is
  // given calls `hit` (after doing its work; a store read before it, so a claim made there is what it reads), and the
  // act runs at the first hit made while `row.key` is on the stack — AT the point the row names. Answers what was handed
  // off before and after the act, the set's facts, every hand-off point on the stack when the act ran (the row covers
  // them) and how many not-started notes were written before it.
  async function atPoint(row, act) {
    const r = { fired: false, covers: [], sentAtFire: 0, notesAtFire: 0, notes: 0, sealsAtFire: 0, seals: 0, result: null, kept: null, facts: [], bound: null };
    let w = null;
    let sw = null;
    const fire = (frames) => {
      if (r.fired) return;
      r.fired = true;
      r.covers = frames ? HP_KEYS.filter((k) => !HP.isAsyncKey(k) && HP.onStack(k, frames)) : [];
      r.sentAtFire = w.handoffs.length;
      r.notesAtFire = r.notes;
      r.sealsAtFire = r.seals;
      r.acted = act(w, sw);
    };
    const hit = (name) => {
      if (r.fired || row.hold) return;
      if (!row.key) { if (row.at === name) fire(null); return; }
      const frames = HP.stackNow();
      if (HP.onStack(row.key, frames)) fire(frames);
    };
    const kit = Object.freeze(Object.fromEntries(Object.entries(KIT).map(([k, v]) => [k, typeof v === 'function' ? { [k](...a) { const out = v(...a); hit(k); return out; } }[k] : v])));
    const respond = row.respond === 'notStarted' ? () => notStarted()
      : row.shape === 'batch' || row.shape === 'handle' ? (req) => (req.url.endsWith('$batch') ? B.answer(200, [B.rootPart(1), B.reqPart(2), B.respPart(3)]) : null) : null;
    const gateOver = (base) => ({
      screen(...a) { const out = base.screen(...a); hit('screen'); return out; },
      recheck(...a) { const out = base.recheck(...a); hit('recheck'); return out; },
    });
    const observer = async function observer() { hit('observer'); };
    w = world(E, { kit, respond, gateOver, observer });
    const pins = [];
    const barrier = {
      pinScreen: function pinScreen() { hit('pinScreen'); return function pinScreen() { hit('pinScreen'); return null; }; },
      pinCreate: function pinCreate() { const pin = { released: false, release() { pin.released = true; } }; pins.push(pin); hit('pinCreate'); return pin; },
      publishScreen: function publishScreen() { hit('publishScreen'); return { watch: function watch() { hit('watch'); return { open: false }; } }; },
    };
    r.bound = refusalNow(() => w.run.bindPinBarrier(barrier));
    if (row.shape === 'bind') return r;
    if (row.shape === 'create') {
      const families = { view: { get collection() { hit('family'); return 'savedqueries'; }, idField: 'savedqueryid' } };
      const prepare = async function prepare({ id }) {
        const out = { get id() { hit('normalizer'); return id; } };
        if (row.hold === 'prepare') return ticks(1).then(() => { fire(null); return out; });
        hit('prepare');
        return out;
      };
      const hook = w.run.materialisedHook({ store: {}, families, prepare });
      await w.root.withScope(w.run.createRun(), async (c) => {
        w.scope = c;
        r.result = row.push ? await refusal(c.dataverse.post(`${S.API}/savedqueries`, { savedqueryid: V1 })) : await refusal(hook(c, { kind: 'view', id: V1 }));
        r.kept = pins.filter((p) => !p.released).length;
      }).catch(() => {});
      r.handoffs = w.handoffs.slice();
      return r;
    }
    let real;
    let set;
    if (row.shape === 'batch' || row.shape === 'handle') {
      const e = await B.boundEdit(newDir());
      real = e.store;
      set = { entries: e.attempts.map(({ token, epoch }) => ({ token, epoch })), classify: B.driver(e.token), batch: { apiBase: B.API9, solution: R.SOL } };
    } else {
      const made = storeWithSet();
      real = made.store;
      set = made.set;
    }
    const own = set.classify;
    sw = switchable(real);
    const store = Object.create(sw);
    for (const name of ['refresh', 'snapshot']) store[name] = { [name](...a) { hit(name); return sw[name](...a); } }[name];
    // A store with no refresh is read by its snapshot (managed-create-set.js current).
    if (row.noRefresh) store.refresh = undefined;
    for (const name of ['sealRowDispatch', 'markRowEffectDispatch', 'noteRowsNotStarted']) {
      store[name] = { [name](...a) {
        const out = sw[name](...a);
        if (name === 'noteRowsNotStarted') r.notes += 1;
        else r.seals += 1;
        if (row.hold === name && !r.fired) return ticks(1).then(() => { fire(null); return out; });
        hit(name);
        return out;
      } }[name];
    }
    const send = SENDS[row.shape];
    const view = { ...set, store, classify: function classify(...a) { const out = own(...a); hit('classify'); return out; } };
    w.run.bindManagedCreateStore(store);
    if (row.shape === 'handle') {
      let inner = null;
      // withScope refuses a stale handle by throwing at once: read as the refusal it is.
      const outer = await refusal((async () => w.root.withScope(w.run.managedCreateSet(view), async function fn(v) { w.scope = v; hit('fn'); inner = await send(v); }))());
      r.result = inner || outer;
    } else {
      // `hold: 'fn'`: the act runs when the operation's answer settles, before the set resumes and closes.
      const out = await w.run.runManagedCreateSet(w.root, view, function fn(v) {
        w.scope = v;
        hit('fn');
        const sent = send(v);
        return row.hold === 'fn' ? sent.then((x) => ticks(1).then(() => { fire(null); return x; })) : sent;
      });
      r.result = out.value;
      r.facts = JSON.parse(JSON.stringify(out.facts));
    }
    r.handoffs = w.handoffs.slice();
    r.notStartedNoted = real.refresh().envelope.attempts.reduce((n, a) => n + ((a.sendWindow && a.sendWindow.notStarted) || 0), 0);
    return r;
  }

  // What each kind of row must show when the act ran at its point: a set seals and sends nothing after it, no fact is read as
  // acknowledged or not started (a seal made before it unknown, and not handed off if nothing had left); no not-started
  // note is written for a run that was cancelled or rolled over (another run's claim cannot stop a note on the real store
  // — that needs the store's own lease, an item before activation). A create keeps no pin and sends nothing.
  const EXPECT = {
    set(r, name, row) {
      assert.equal(r.handoffs.length, r.sentAtFire, `nothing handed off after the act: ${JSON.stringify(r.handoffs)}`);
      assert.equal(r.seals, r.sealsAtFire, 'nothing sealed after the act');
      // An act after the operation's own answer: what was answered before it stands, and nothing follows it.
      if (row.answered) {
        assert.equal(r.sentAtFire, 1, 'handed off before the act');
        assert.ok(r.facts.length > 0 && r.facts.every((f) => f.outcome === 'acknowledged'), JSON.stringify(r.facts));
        return;
      }
      assert.ok(r.facts.every((f) => f.outcome === 'unknown' && !f.notStarted), `unknown, never acknowledged or notStarted: ${JSON.stringify(r.facts.map((f) => [f.outcome, f.notStarted]))}`);
      if (r.sentAtFire === 0) assert.ok(r.facts.every((f) => f.handedOff !== true), 'never handed off');
      if (name !== 'another run\'s claim' && r.notesAtFire === 0) assert.equal(r.notStartedNoted, 0, 'no not-started note');
    },
    create(r, name, row) {
      assert.notEqual(r.result, 'ok', 'refused');
      if (!row.push) assert.match(r.result, /its create ended before its draft was pinned/);
      assert.ok(r.kept === null || r.kept === 0, 'no pin kept');
      assert.deepEqual(r.handoffs, [], 'nothing left');
    },
    bind(r) { assert.match(r.bound, /bound to another publication barrier while this one was being bound/); },
  };
  const CONTROL = {
    set(r, row) {
      assert.equal(r.handoffs.length, 1, 'handed off once');
      if (row.shape === 'handle') { assert.equal(r.result, 'ok'); return; }
      assert.ok(r.facts.length > 0 && r.facts.every((f) => (row.respond === 'notStarted' ? f.notStarted === true : f.outcome === 'acknowledged')), JSON.stringify(r.facts));
    },
    create(r, row) {
      assert.equal(r.result, 'ok');
      if (row.push) assert.deepEqual(r.handoffs, ['POST savedqueries']);
      else assert.equal(r.kept, 1, 'pinned');
    },
    bind(r) { assert.equal(r.bound, 'ok'); },
  };
  const kindOf = (row) => (row.shape === 'create' || row.shape === 'bind' ? row.shape : 'set');
  const actsOf = (row) => (row.shape === 'bind' ? { 'another barrier bound': (w) => w.run.bindPinBarrier(OTHER_BARRIER) }
    : row.shape === 'create' ? { cancel: ACTS.cancel, 'a new attempt': ACTS['a new attempt'] } : ACTS);
  const label = (row) => row.key || `(beyond the scanner) ${row.at}`;

  test(`gate hand-off points (${where}): a cancel, a new attempt or another run's claim made by the code at each hand-off point is seen before the next effect — nothing is sent, the outcome unknown or refused`, async () => {
    // Every cell is run and checked, and the cells that fail are listed together: one gap does not hide the others.
    const failed = [];
    for (const row of HAND_OFF_ROWS) {
      for (const [name, act] of Object.entries(actsOf(row))) {
        try {
          const r = await atPoint(row, act);
          assert.ok(r.fired, 'the act ran at the point');
          EXPECT[kindOf(row)](r, name, row);
          if (where === 'node') for (const k of [...r.covers, ...(row.key ? [row.key] : []), ...(row.declares || [])]) COVERED.add(k);
        } catch (e) {
          failed.push(`${label(row)} [${row.shape}${row.respond ? `, ${row.respond}` : ''}] / ${name}: ${String(e.message).split('\n')[0]}`);
        }
      }
    }
    assert.deepEqual(failed, []);
  });

  test(`gate hand-off points (${where}): control — with an act that changes nothing at each point, the set's rows are acknowledged (or noted), the create pins its draft and the barrier binds`, async () => {
    const failed = [];
    for (const row of HAND_OFF_ROWS) {
      try {
        const r = await atPoint(row, () => {});
        assert.ok(r.fired, 'the act ran at the point');
        CONTROL[kindOf(row)](r, row);
      } catch (e) {
        failed.push(`${label(row)} [${row.shape}]: ${String(e.message).split('\n')[0]}`);
      }
    }
    assert.deepEqual(failed, []);
  });

  // The host closing the operation's own scope (`run.cancel(view)`) at each point met inside it — a store's answer held,
  // a callback, a reader: the scope's set or create is closed with it, and nothing is sealed, pinned or sent after. Of the
  // three awaits of the create path, two are rows executed here (`await fn`, `await prepare`); the third,
  // `await from.withScope`, is not a wait this test acts at: it is an exemption (EXEMPT below), met only after the set's
  // scope has closed, when nothing more is sent.
  test(`gate hand-off points (${where}): the scope closed by the host at each hand-off point inside it is seen before the next effect — nothing is sealed, pinned or sent, the outcome unknown or refused`, async () => {
    const failed = [];
    let ran = 0;
    for (const row of HAND_OFF_ROWS) {
      if (row.shape === 'bind') continue;
      try {
        const r = await atPoint(row, (w) => (w.scope ? w.run.cancel(w.scope) : 'outside'));
        assert.ok(r.fired, 'the act ran at the point');
        if (r.acted === 'outside') continue;
        ran += 1;
        EXPECT[kindOf(row)](r, 'its scope closed', row);
      } catch (e) {
        failed.push(`${label(row)} [${row.shape}${row.respond ? `, ${row.respond}` : ''}]: ${String(e.message).split('\n')[0]}`);
      }
    }
    assert.deepEqual(failed, []);
    assert.equal(ran, 39, 'the points met inside a scope (a new row met there adds one)');
  });
}

// ---- the hand-off table covers every hand-off point the facets' source has ----

// The points no row needs, each with its kind and its reason (a pattern is a callee, `X.*` a callee's receiver, or a
// whole key `<file>: <fn> > <callee>`). The kinds keep apart what cannot leave the engine from what does and is answered
// for elsewhere:
//   engine     engine code over engine values that calls nothing it is given: no host code runs;
//   checked    may run host code (a coercion, a getter), but only where the next effect is preceded by the full check
//              (dispatching's claimable and authorised, materialised's authority, the handoff's rechecks);
//   delegated  gate-run.js's code, whose own checks follow (its workflow send handle, its scopes);
//   cleanup    a clean-up step under the total runner (engine/gates/cleanup.js): the next effect is the next release,
//              wanted however the run ended — the clean-up table above runs each sequence with a throwing step.
const EXEMPT_KINDS = ['engine', 'checked', 'delegated', 'cleanup'];
const EXEMPT = [
  ['L.*', 'engine', 'engine/context/scope-lineage.js: reads and mints of the run\'s own lineages'],
  ['workflowEffectOf', 'engine', 'engine/context: reads the scope\'s workflow effect'],
  ['currentAttempt', 'engine', 'gate-run.js\'s own (it makes the facets): its attempt counter'],
  ['handoffRefused', 'engine', 'gate-run.js\'s own: makes its refusal'],
  ['late', 'engine', 'gate-run.js\'s own: keeps a reply that is no longer the set\'s'],
  ['track', 'engine', 'gate-run.js\'s own: counts a view\'s call'],
  ['done', 'engine', 'gate-run.js\'s own: ends that count; the hook\'s answer is returned as is'],
  ['create-facets.js: setLatched > out.then', 'engine', 'the join of a seal\'s mark (mark-join.js, a native promise): its handler only latches a rejection'],
  ['managed-create-set.js: stillSealed > held', 'engine', 'the set\'s own record of a held seal'],
  ['ours', 'engine', 'create-facets.js\'s authority check: reads the attempt counter and the lineage'],
  ['authorised', 'engine', 'create-facets.js\'s authority check: reads the attempt counter and the lineage'],
  ['stillOurs', 'engine', 'the set handle\'s authority check (ours, then the set\'s close)'],
  ['create-run.js: active > live', 'engine', 'create-facets.js\'s lineage check (decorate)'],
  ['create-run.js: materialised > authority', 'engine', 'create-facets.js\'s lineage reads (authority)'],
  ['normalizeGuid', 'checked', 'coerces a value it is not handed as text (an object\'s toString is host code): called in the set\'s screens and readers, and for a draft\'s key before its create\'s first authority check — a cancel there is seen before the seal or the pin'],
  ['pinReads.*', 'checked', 'engine/gates/leave-loop.js: reads a pin screen\'s answer once, closed, against the closed list of the pin\'s reasons for this request: the pin screen it answers for is the `pinStop > pinScreen` row'],
  ['canonicalJson', 'checked', 'runs a body\'s toJSON and getters: in materialised before the authority is asked again; in a pin\'s matcher, inside the pin screen the handoff rechecks after (the normaliser row fires there)'],
  ['create-facets.js: screenInSet > effectHandle', 'delegated', 'gate-run.js\'s workflow send handle: its hand-offs are gate-run\'s'],
  ['inner.dispatching', 'delegated', 'gate-run.js\'s workflow send handle'],
  ['inner.answered', 'delegated', 'gate-run.js\'s workflow send handle'],
  ['from.withScope', 'delegated', 'a view the run made (runManagedCreateSet refuses any other): gate-run.js opens the scope, and the operation it runs is the `fn` row'],
  ['create-facets.js: runManagedCreateSet > await from.withScope', 'engine', 'the set\'s scope has closed (its requests counted at the close): what follows reads the set\'s own state into its outcome and sends nothing; the act when the operation\'s answer settles is the `await fn` row'],
  ['runCleanup', 'cleanup', 'the clean-up runner: every step runs once, whatever the ones before it did'],
  ['create-run.js: run > pin.release', 'cleanup', 'a pin\'s release, a step of a create\'s end or of a pin made for a create that ended'],
  ['managed-create-set.js: run > pending', 'cleanup', 'a request counted at its set\'s close'],
  ['create-facets.js: close > CR.releasePinScope', 'cleanup', 'a create scope\'s end: its pins released'],
  ['create-facets.js: close > MC.closeSet', 'cleanup', 'a set\'s close: its requests counted'],
];
const USED = new Set();
const exemptSite = ({ file, fn, callee }) => {
  // An await is a point whatever it awaits: control leaves the gate until outside code settles it, so `await x(…)` is
  // not the synchronous `x` this list exempts — only an exemption naming the await's own key matches it.
  const bare = callee;
  const key = `${file}: ${fn} > ${bare}`;
  const hitBy = EXEMPT.find(([p]) => (p.includes(': ') ? p === key : callee.startsWith('await ') ? false : p.endsWith('.*') ? bare.startsWith(p.slice(0, -1)) : bare === p));
  if (hitBy) USED.add(hitBy[0]);
  return Boolean(hitBy);
};
const HP_KEYS = HP.handOffPoints({ exempt: exemptSite }).map((p) => p.key);
// The points the Node realm's table test ran its act at (or on the stack then), and declared.
const COVERED = new Set();
// The points no row covers. An `await x` is its own point: the act at the call `x` runs before `x` hands control away,
// not when what it answered settles and the gate resumes.
const uncovered = (keys) => keys.filter((k) => !COVERED.has(k));

const MC_ = 'managed-create-set.js: ';
const CF_ = 'create-facets.js: ';
const CR_ = 'create-run.js: ';
// The hand-off table. `key`: a point as the scanner derives it (the act runs at the first hit with it on the stack);
// `hold`: a store method whose answer is held a tick, the act run when it settles — for a point reached only then
// (`key` is that `await` or `.then`, with the others it reaches in `declares`); `at`: a point the scanner cannot see (a
// getter, a wrapper above the fence), fired by name. `shape`: what is sent — `row` (a deep insert in a set), `effect`
// (a membership action), `batch` (the opted-in $batch), `handle` (a set opened by its handle), `create` (a stable
// create's draft through the hook, or with `push` a write a pin screens) or `bind` (the barrier's binding).
const HAND_OFF_ROWS = [
  { key: `${CF_}runManagedCreateSet > fn`, shape: 'row' },
  { key: `${CF_}runManagedCreateSet > await fn`, hold: 'fn', shape: 'row', answered: true },
  { key: `${MC_}screenSet > state.classify`, shape: 'row' },
  { key: `${MC_}screenSet > state.kit.apiPath`, shape: 'row' },
  { key: `${MC_}screenSet > checkRows`, shape: 'row' },
  { key: `${MC_}current > store.snapshot`, shape: 'row', noRefresh: true },
  { key: `${CF_}screenInSet > admission.conn.gate.screen`, shape: 'row' },
  { key: `${MC_}dispatching > claimable`, shape: 'row' },
  { key: `${MC_}seal > store.sealRowDispatch`, shape: 'row' },
  { key: `${MC_}sealMark > (…).then`, hold: 'sealRowDispatch', shape: 'row' },
  { key: null, at: 'observer', shape: 'row' },
  { key: `${CF_}run > recheck`, shape: 'row' },
  { key: `${CF_}pinStop > pinScreen`, shape: 'row' },
  { key: `${CF_}run > inSet.m.recheck`, shape: 'row' },
  { key: `${MC_}answered > lost`, shape: 'row' },
  { key: `${MC_}answered > lost`, shape: 'row', respond: 'notStarted' },
  { key: `${MC_}onAnswer > kit.answerOf`, shape: 'row' },
  { key: `${MC_}refusedUnstarted > kit.notStartedAnswer`, shape: 'row', respond: 'notStarted' },
  { key: `${MC_}refusedUnstarted > store.noteRowsNotStarted`, shape: 'row', respond: 'notStarted' },
  { key: `${MC_}noted > kit.dataverseErrorCode`, shape: 'row', respond: 'notStarted' },
  { key: `${MC_}refusedUnstarted > (…).then`, hold: 'noteRowsNotStarted', shape: 'row', respond: 'notStarted', declares: [`${MC_}onAnswer > refused.then`, `${MC_}answered > (…).then`] },
  { key: `${MC_}answered > place`, shape: 'row' },
  { key: `${MC_}screenSet > effectHandle`, shape: 'effect' },
  { key: `${MC_}seal > store.markRowEffectDispatch`, shape: 'effect' },
  { key: `${MC_}onAnswer > state.kit.answerOf`, shape: 'effect' },
  { key: `${MC_}createSetState > kit.batchConfig`, shape: 'batch' },
  { key: `${MC_}batchHandle > current`, shape: 'batch' },
  { key: `${MC_}batchHandle > kit.parseCustomApiChangeset`, shape: 'batch' },
  { key: `${MC_}batchHandle > state.classify`, shape: 'batch' },
  { key: `${MC_}batchHandle > kit.constituentFault`, shape: 'batch' },
  { key: `${MC_}batchHandle > kit.sentProjection`, shape: 'batch' },
  { key: `${MC_}batchHandle > checkRows`, shape: 'batch' },
  { key: `${MC_}batchHandle > attemptOf`, shape: 'batch' },
  { key: `${MC_}onAnswer > kit.readChangesetAnswer`, shape: 'batch' },
  { key: `${CF_}managedCreateSet > mintSet`, shape: 'handle' },
  { key: `${CR_}materialised > prepare`, shape: 'create', declares: [`${CF_}materialisedHook > hook`] },
  { key: `${CR_}materialised > await prepare`, hold: 'prepare', shape: 'create' },
  { key: null, at: 'normalizer', shape: 'create' },
  { key: null, at: 'family', shape: 'create' },
  { key: `${CR_}materialised > pinCreate`, shape: 'create' },
  { key: `${CF_}pinStop > pinScreen`, shape: 'create', push: true },
  { key: `${CF_}bindPinBarrier > next.pinScreen`, shape: 'bind' },
  { key: `${CF_}bindPinBarrier > next.publishScreen`, shape: 'bind' },
];

test('gate hand-off points: every point the facets\' source has is a row of the hand-off table or a reasoned exemption, and nothing in the table is stale', () => {
  assert.deepEqual(uncovered(HP_KEYS), [], 'points with no row that fired at them, and no exemption');
  const named = HAND_OFF_ROWS.flatMap((row) => [...(row.key ? [row.key] : []), ...(row.declares || [])]);
  assert.deepEqual(named.filter((k) => !HP_KEYS.includes(k)), [], 'rows naming a point the source no longer has');
  assert.deepEqual(EXEMPT.map(([p]) => p).filter((p) => !USED.has(p)), [], 'exemptions that match no call');
  assert.deepEqual(EXEMPT.filter(([, kind]) => !EXEMPT_KINDS.includes(kind)).map(([p]) => p), [], 'every exemption has a kind');
});

test('gate hand-off points: negative control — an outside call or an await added to a facet module is a point no row covers yet', () => {
  const GATES = path.join(__dirname, '..', 'gates');
  const edits = {
    'managed-create-set.js': ['    s.sealing = true;\n', '    store.flush();\n    s.sealing = true;\n'],
    'create-run.js': ['    const pin = pinCreate(', '    await settle();\n    const pin = pinCreate('],
  };
  const read = (file) => {
    const text = fs.readFileSync(path.join(GATES, file), 'utf8').replace(/\r\n/g, '\n');
    if (!edits[file]) return text;
    assert.equal(text.split(edits[file][0]).length, 2, `${file}: the edit's anchor is found once`);
    return text.replace(edits[file][0], edits[file][1]);
  };
  const missing = uncovered(HP.handOffPoints({ exempt: exemptSite, read }).map((p) => p.key));
  assert.ok(missing.includes(`${MC_}dispatching > store.flush`), JSON.stringify(missing));
  assert.ok(missing.some((k) => k.startsWith(CR_) && k.endsWith('> await settle')), JSON.stringify(missing));
});

// An await of an exempt call is not the exempt call: `await authority(view)` before the pin gives control away after the
// last check, and neither the exemption of `authority` nor a row of the synchronous call stands in for it.
test('gate hand-off points: negative control — awaiting an exempt call, or a plain value, in a create is a point no row covers', () => {
  const GATES = path.join(__dirname, '..', 'gates');
  const anchor = '    const after = authority(view);\n';
  for (const [inserted, point] of [['    const after = await authority(view);\n', 'await authority'], ['    await 0;\n    const after = authority(view);\n', 'await 0']]) {
    const read = (file) => {
      const text = fs.readFileSync(path.join(GATES, file), 'utf8').replace(/\r\n/g, '\n');
      if (file !== 'create-run.js') return text;
      assert.equal(text.split(anchor).length, 2, 'the edit\'s anchor is found once');
      return text.replace(anchor, inserted);
    };
    const missing = uncovered(HP.handOffPoints({ exempt: exemptSite, read }).map((p) => p.key));
    assert.ok(missing.includes(`${CR_}materialised > ${point}`), `${point}: ${JSON.stringify(missing)}`);
  }
});
