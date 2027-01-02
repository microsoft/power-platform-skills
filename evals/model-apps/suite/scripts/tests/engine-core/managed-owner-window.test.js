'use strict'; // @test area=engine-core layer=root kind=behaviour
// A managed attempt run with the build's owner half of its dispatch (engine/gates/build-dispatch.js createBuildDispatch
// `owner`) in place of the ambient send observer: runManagedFeature (host/managed-feature-contract.js) opens the attempt's
// window on the build's run after markSending, closes it after the change is applied, runs its durable commit THROUGH the
// owner, and ends the window only once that commit succeeded. A window whose commit failed is never ended: it trails, so a
// later mutation on the run is held against the attempt's epoch, which no longer sends, and is refused before it leaves.
// Over a real write root on the memory host, the real binding store and the real publication barrier.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createBuildDispatch, DISPATCH_CODES: C } = require('../../../../../../plugins/model-apps/engine/gates/build-dispatch.js');
const { createWriteRoot } = require('../../../../../../plugins/model-apps/engine/gates/write-root.js');
const { createMemoryHost } = require('../../../engine/tests/helpers/memory-host.js');
const { offerBinding } = require('../../../engine/tests/helpers/offer-binding.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { openManagedContext, CODES } = require('../../../../../../plugins/model-apps/scripts/host/managed-bindings.js');
const { runManagedFeature, createAttemptSendObserver } = require('../../../../../../plugins/model-apps/scripts/host/managed-feature-contract.js');
const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
const { environmentFingerprint } = require('../../../../../../plugins/model-apps/scripts/host/page-ownership-records.js');
const D = require('../helpers/gate-pairs-dispatch.js');
const S = require('../helpers/request-scope-scenarios.js');

const ENV = 'https://contoso.crm.dynamics.com';
const APP = 'contoso_app';
const SOL = 'contoso_solution';
const FP = environmentFingerprint(ENV);
const H = (c) => c.repeat(64);
const MAIN = '11111111-1111-4111-8111-111111111111';
const ACCOUNT = { type: 'table', table: 'account' };
const KEY = 'account/main';
const ACCOUNTS = '/api/data/v9.2/accounts';
const PROOF = { savedSha256: H('1'), semanticSha256: H('2'), preservationSha256: H('3'), expectedChildrenSha256: null };
const NO_EFFECTS = Object.freeze({ snapshot: () => ({ envelope: { workflowEffects: [], attempts: [] } }) });
const halt = (phase, label, code, { cause } = {}) => Object.assign(new Error(`${label}: ${code}`), { phase, code, cause });
const errorOf = async (p) => { try { await p; } catch (e) { return e; } return null; };
const codeOf = (fn) => { try { fn(); return 'no refusal'; } catch (e) { return e.code; } };
const settled = (p) => Promise.resolve(p).then((r) => (r && r.status) || r, (e) => e.code || `${e.name}: ${e.message}`);

// A write root over the memory host, as build-root-dispatch.test.js composes one; `attempts` lists what reached the host.
function world() {
  const host = createMemoryHost({ credentials: 'engine' });
  const attempts = [];
  const binding = offerBinding();
  const port = { ...host.ports.http, send: (call) => { const offer = binding.offerOf(call); const p = host.ports.http.send(call); attempts.push({ method: call.method, offer }); return p; } };
  const transport = {
    http: port, clock: host.ports.clock, entropy: host.ports.entropy, url: host.ports.url, cancel: host.ports.cancel,
    dataverseOrigin: (text) => (text.replace(/\/+$/, '') === S.ORG ? S.ORG : null),
    target: S.ORG, makeError: (code, message) => Object.assign(new Error(message), { code }), deadlineMs: host.time.now() + 600_000, maxResponseBytes: 1024 * 1024,
  };
  const evidence = { covers: (h) => h === port, attempts: () => attempts.slice(), offers: binding.offers };
  const root = createWriteRoot({ transport, evidence, effects: NO_EFFECTS, dispatch: D.D_KIT, sources: { dataverse: { audience: 'dataverse', getToken: () => 'owner-window-token-0123456789abcdef' } } });
  root.connect('dataverse');
  const views = root.views();
  const post = () => { host.http.expect({ method: 'POST', path: ACCOUNTS, anyBody: true, reply: { status: 204 } }); return settled(views.dataverse.post(`${S.ORG}${ACCOUNTS}`, { name: 'a' })); };
  const unanswered = () => settled(views.dataverse.post(`${S.ORG}${ACCOUNTS}`, { name: 'b' }));
  return { host, root, attempts, post, unanswered };
}

// The real binding store, with the calls named in `names` pushed to `trace` as they are made; `override` replaces members.
function tracedStore(store, trace, names, override = {}) {
  return new Proxy(store, {
    get(t, k) {
      if (Object.prototype.hasOwnProperty.call(override, k)) return override[k];
      const v = Reflect.get(t, k, t);
      if (typeof v !== 'function') return v;
      if (!names.includes(k)) return v.bind(t);
      return (...a) => { trace.push(k === 'markSending' ? `markSending observed=${a[2] && a[2].observed}` : k); return v.apply(t, a); };
    },
  });
}

// The owner half, as handed: each member traced, called through unchanged, and the handles it opened kept in `handles`.
function tracedOwner(owner, trace, handles) {
  return {
    window: (...a) => { trace.push(`window epoch=${a[1]}`); const h = owner.window(...a); handles.push(h); return h; },
    commit: (h, fn) => { trace.push('owner.commit'); return owner.commit(h, fn); },
    endCommitted: (h) => { trace.push('owner.endCommitted'); return owner.endCommitted(h); },
  };
}

function ports(w, trace) {
  const step = (name, fn) => async (...a) => { trace.push(name); return fn(...a); };
  return {
    phase: 'forms', family: 'form', key: KEY, knownScopes: [ACCOUNT], knownIds: [MAIN], halt,
    preflight: async () => undefined,
    resolve: async () => ({}),
    plan: async () => ({ root: { kind: 'form', key: KEY, id: MAIN }, expected: { proofVersion: 1, proofSchema: 'form-v1', rootId: MAIN, baseProofSha256: null, sentProjectionSha256: H('b'), preservationSha256: H('c'), baseObservation: null, children: [] }, declarationSha256: H('e'), publication: { scope: ACCOUNT, state: 'owed' } }),
    apply: step('apply', async () => { const status = await w.post(); trace.push(`POST ${status}`); return { sent: true }; }),
    prove: step('prove', async () => ({
      savedProof: { savedSha256: H('1') }, acknowledgedRoot: true, proof: PROOF, consumerState: { declaration: {}, children: {}, proofSchema: 'form-v1' },
      records: [{ formatVersion: 1, appUniqueName: APP, environmentFingerprint: FP, kind: 'form', key: KEY, id: MAIN, intentSha256: H('a'), origin: 'created' }],
      publication: { scope: ACCOUNT, state: 'owed', desiredSha256: H('d'), dispatchToken: null },
    })),
    ensureMembership: async () => undefined,
  };
}

const NAMES = ['markSending', 'noteAttemptDispatch', 'noteSaved', 'commitGroup'];

async function ownedRun({ failCommit = false, extra = {}, markAnswer } = {}) {
  const w = world();
  const trace = [];
  const handles = [];
  const barrier = createPublicationBarrier();
  const real = openManagedContext({ workspaceDir: makeTempDir('owner-window-'), environment: ENV, appUniqueName: APP, solutionUniqueName: SOL, barrier }).store;
  const failing = Object.assign(new Error('disk full'), { code: 'ENOSPC' });
  const override = failCommit ? { commitGroup: () => { trace.push('commitGroup'); throw failing; } } : {};
  // markSending recorded by the real store, its answer replaced (an answer that carries no epoch).
  if (markAnswer) override.markSending = (...a) => { trace.push('markSending'); real.markSending(...a); return markAnswer(); };
  const store = tracedStore(real, trace, NAMES, override);
  // The dispatch counts on the same store the attempt is recorded in: the one its owner was built over.
  const d = createBuildDispatch({ run: w.root.run, store, live: () => true });
  const releasing = new Proxy(barrier, { get: (t, k) => (k === 'release' ? (tok) => { trace.push('release'); return t.release(tok); } : (typeof t[k] === 'function' ? t[k].bind(t) : t[k])) });
  const out = await errorOf(runManagedFeature({ ...ports(w, trace), store, barrier: releasing, dispatchOwner: tracedOwner(d.owner, trace, handles), ...extra }));
  return { w, d, trace, handles, out, failing, real, barrier };
}

test('with the owner half: the window opens on the run after markSending, the change is counted before it leaves, and the commit runs through the owner, which then ends it', async () => {
  const r = await ownedRun();
  assert.equal(r.out, null, r.out && r.out.message);
  const epoch = (r.trace.find((t) => t.startsWith('window')) || '').split('=')[1];
  assert.match(epoch, /^[1-9]\d*$/, 'the window is opened under the epoch markSending answered');
  assert.deepEqual(r.trace, [
    'markSending observed=true', `window epoch=${epoch}`, 'apply', 'noteAttemptDispatch', 'POST 204', 'prove', 'noteSaved',
    'owner.commit', 'commitGroup', 'owner.endCommitted', 'release',
  ]);
  // Ended: a later mutation on the run is no longer counted on the attempt, and the window takes no second commit.
  r.trace.length = 0;
  assert.equal(await r.w.post(), 204);
  assert.deepEqual(r.trace, []);
  assert.equal(await settled(r.d.owner.commit(r.handles[0], async () => 'again')), C.ENDED);
  assert.equal((await r.w.root.end()).status, 'ok');
  r.w.host.assertDone();
});

test('with the owner half, a commit that fails leaves the window trailing: never ended, the end refused, a second commit refused, and a later mutation refused before it leaves', async () => {
  const r = await ownedRun({ failCommit: true });
  assert.equal(r.out && r.out.cause, r.failing);
  assert.deepEqual(r.trace.slice(-3), ['noteSaved', 'owner.commit', 'commitGroup']);
  assert.ok(!r.trace.includes('owner.endCommitted') && !r.trace.includes('release'), 'neither ended nor released');
  assert.equal(r.barrier.allowScope(ACCOUNT, 'after'), false, 'the attempt still holds its table');
  assert.equal(codeOf(() => r.d.owner.endCommitted(r.handles[0])), C.NOT_COMMITTED);
  assert.equal(await settled(r.d.owner.commit(r.handles[0], async () => 'again')), C.COMMITTED);
  r.trace.length = 0;
  const sent = r.w.attempts.length;
  assert.equal(await r.w.unanswered(), 'gate-scope-refused', 'the trailing window holds the epoch of an attempt that is no longer sending');
  assert.equal(r.w.attempts.length, sent, 'nothing left');
  assert.deepEqual(r.trace, ['noteAttemptDispatch'], 'still counted on the attempt, which refuses it');
  assert.equal((await r.w.root.end()).status, 'ok');
  r.w.host.assertDone();
});

// markSending answers an epoch; an answer that carries none is "none" (`null`), which the run holds fenced. It never reaches
// the owner as `undefined`, which the owner refuses: that is a window opened by a direct caller, never by a build attempt.
for (const [how, markAnswer] of [['answers no epoch', () => ({})], ['answers an undefined epoch', () => ({ epoch: undefined })], ['answers nothing', () => undefined], ['answers a null epoch', () => ({ epoch: null })]]) {
  test(`with the owner half, a markSending that ${how} opens the window under "none", never refused for a missing epoch`, async () => {
    const r = await ownedRun({ markAnswer });
    assert.equal(r.out, null, r.out && r.out.message);
    assert.deepEqual(r.trace.slice(0, 5), ['markSending', 'window epoch=null', 'apply', 'noteAttemptDispatch', 'POST gate-scope-refused'], 'opened under "none": the send is counted and, fenced, refused');
    assert.equal(r.w.attempts.length, 0, 'nothing left');
    assert.equal((await r.w.root.end()).status, 'ok');
  });
}

test('an owner half beside a send observer, or one that is not the owner\'s three members, is refused before anything is read or written', async () => {
  const observer = createAttemptSendObserver();
  observer.wrap(async () => ({ statusCode: 204, headers: {}, body: '' }));
  const w = world();
  const d = createBuildDispatch({ run: w.root.run, store: {}, live: () => true });
  for (const [name, extra] of [
    ['both', { sendObserver: observer, dispatchOwner: d.owner }],
    ['no commit', { dispatchOwner: { window: d.owner.window, endCommitted: d.owner.endCommitted } }],
    ['not functions', { dispatchOwner: { window: 1, commit: 2, endCommitted: 3 } }],
  ]) {
    const trace = [];
    const barrier = createPublicationBarrier();
    const real = openManagedContext({ workspaceDir: makeTempDir('owner-refused-'), environment: ENV, appUniqueName: APP, solutionUniqueName: SOL, barrier }).store;
    const e = await errorOf(runManagedFeature({ ...ports(w, trace), store: tracedStore(real, trace, NAMES), barrier, ...extra }));
    assert.equal(e && e.code, CODES.notSettled, name);
    assert.deepEqual(trace, [], `${name}: nothing ran`);
    assert.equal(real.snapshot().revision, 0, `${name}: nothing was prepared`);
  }
  assert.equal(w.attempts.length, 0);
  assert.equal((await w.root.end()).status, 'ok');
});
