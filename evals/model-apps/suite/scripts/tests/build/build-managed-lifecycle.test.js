'use strict'; // @test area=build layer=unit kind=behaviour
// The managed lifecycle of a build lease (engine/build/managed-lifecycle.js): the bound runner a family's managed settle calls in
// place of runManagedFeature. It runs the REAL runManagedFeature over the REAL lease publication and build dispatch, on a write
// root over the memory host with the real binding store, and hands the attempt the owner half of the selection fixed after the
// feature's preflight: a base workspace's (creates, forms, rules, process flows) or the latest one a workspace scope registered
// (a dashboard's source, or its isolate once its preflight activated one). The owner is taken once per selection, fenced to the
// lease, and ends a window only after that window's own durable commit succeeded. What only the build may supply (an owner, a
// send observer, the store) is refused from a feature before anything is prepared, marked or sent.
require('../helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const { createManagedLifecycle } = require('../../../../../../plugins/model-apps/engine/build/managed-lifecycle.js');
const { createLeasePublication } = require('../../../../../../plugins/model-apps/engine/build/apply-lease-ports.js');
const { TERMINAL_CODES } = require('../../../../../../plugins/model-apps/engine/gates/build-ports.js');
const { createWriteRoot } = require('../../../../../../plugins/model-apps/engine/gates/write-root.js');
const { createMemoryHost } = require('../../../engine/tests/helpers/memory-host.js');
const { offerBinding } = require('../../../engine/tests/helpers/offer-binding.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { openManagedContext } = require('../../../../../../plugins/model-apps/scripts/host/managed-bindings.js');
const { createAttemptSendObserver, runManagedFeature } = require('../../../../../../plugins/model-apps/scripts/host/managed-feature-contract.js');
const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
const { environmentFingerprint } = require('../../../../../../plugins/model-apps/scripts/host/page-ownership-records.js');
const D = require('../helpers/gate-pairs-dispatch.js');
const S = require('../helpers/request-scope-scenarios.js');
const { witness, TERMINAL } = require('../helpers/build-root-witness.js');
const { ROOT_OWNED_OPTS } = require('../../../../../../plugins/model-apps/engine/build/entry-pair.js');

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
const BASES = Object.freeze({ provision: Object.freeze({ name: 'provision' }), sdk: Object.freeze({ name: 'sdk' }) });
const NAMES = ['markSending', 'noteAttemptDispatch', 'noteSaved', 'commitGroup'];
const ORDER = ['markSending', 'window', 'apply', 'noteAttemptDispatch', 'POST 204', 'prove', 'noteSaved', 'owner.commit', 'commitGroup', 'owner.endCommitted', 'release'];
const halt = (phase, label, code, { cause } = {}) => Object.assign(new Error(`${label}: ${code}`), { phase, code, cause });
const errorOf = async (p) => { try { await p; } catch (e) { return e; } return null; };
const settled = (p) => Promise.resolve(p).then((r) => (r && r.status) || r, (e) => e.code || `${e.name}: ${e.message}`);
const mint = () => Object.freeze(Object.create(null));

// The real binding store, with the calls named in NAMES pushed to `trace`; `override` replaces members.
function tracedStore(store, trace, override = {}) {
  return new Proxy(store, {
    get(t, k) {
      if (Object.prototype.hasOwnProperty.call(override, k)) return override[k];
      const v = Reflect.get(t, k, t);
      if (typeof v !== 'function') return v;
      if (!NAMES.includes(k)) return v.bind(t);
      return (...a) => { trace.push(k); return v.apply(t, a); };
    },
  });
}

// One lease: a write root over the memory host, a scope of its run as the lease's view, the lease publication over it, and the
// lifecycle over that publication. The owner taker the lifecycle is handed is traced (which selection, and each owner member), so
// the test sees which selection's dispatch an attempt counted on; `attempts` lists what reached the host. The root is ended and the
// host checked even when the body throws.
// `reclaimWorkspace` is the attempt lease's private reclaim workspace (build-root-leases.js); by default a recorder that answers
// an empty body and a projection, and `null` composes the lifecycle without one.
async function lease(body, { failCommit = false, storeOf, override, reclaimWorkspace, effects } = {}) {
  const ws = [];
  const privateWs = reclaimWorkspace !== undefined ? reclaimWorkspace : async (op, family, id, ...given) => { ws.push([op, family, id, ...given]); return op === 'readBody' ? { id } : { projection: true }; };
  const host = createMemoryHost({ credentials: 'engine' });
  const attempts = [];
  const binding = offerBinding();
  const port = { ...host.ports.http, send: (call) => { binding.offerOf(call); attempts.push(call.method); return host.ports.http.send(call); } };
  const transport = {
    http: port, clock: host.ports.clock, entropy: host.ports.entropy, url: host.ports.url, cancel: host.ports.cancel,
    dataverseOrigin: (text) => (text.replace(/\/+$/, '') === S.ORG ? S.ORG : null),
    target: S.ORG, makeError: (code, message) => Object.assign(new Error(message), { code }), deadlineMs: host.time.now() + 600_000, maxResponseBytes: 1024 * 1024,
  };
  const evidence = { covers: (h) => h === port, attempts: () => [], offers: binding.offers };
  const root = createWriteRoot({ transport, evidence, effects: NO_EFFECTS, dispatch: D.D_KIT, sources: { dataverse: { audience: 'dataverse', getToken: () => 'lifecycle-token-0123456789abcdef' } } });
  root.connect('dataverse');
  const top = root.views();
  const trace = [];
  const takes = [];
  const barrier = createPublicationBarrier();
  const real = openManagedContext({ workspaceDir: makeTempDir('managed-lifecycle-'), environment: ENV, appUniqueName: APP, solutionUniqueName: SOL, barrier }).store;
  const failing = Object.assign(new Error('disk full'), { code: 'ENOSPC' });
  const over = { ...(override ? override(trace, real) : {}) };
  if (failCommit) over.commitGroup = () => { trace.push('commitGroup'); throw failing; };
  const store = tracedStore(real, trace, over);
  const state = { live: true, store: storeOf ? storeOf(store) : () => store };
  const releasing = new Proxy(barrier, { get: (t, k) => (k === 'release' ? (tok) => { trace.push('release'); return t.release(tok); } : (typeof t[k] === 'function' ? t[k].bind(t) : t[k])) });
  const post = (status = 204) => { host.http.expect({ method: 'POST', path: ACCOUNTS, anyBody: true, reply: { status } }); return settled(top.dataverse.post(`${S.ORG}${ACCOUNTS}`, { name: 'a' })); };
  try {
    await top.withScope(root.run.attempt(), async (view) => {
      const lp = createLeasePublication({ run: root.run, store: () => state.store(), live: () => state.live, from: view, bases: BASES });
      const takeOwner = (pub, sel) => {
        takes.push(sel);
        const owner = lp.takeOwner(pub, sel);
        return {
          window: (...a) => { trace.push('window'); return owner.window(...a); },
          commit: (h, fn) => { trace.push('owner.commit'); return owner.commit(h, fn); },
          endCommitted: (h) => { trace.push('owner.endCommitted'); return owner.endCommitted(h); },
        };
      };
      // The real runner, as the root's terminal part hands it in production.
      const lc = createManagedLifecycle({ ...lp, takeOwner, store: () => state.store(), live: () => state.live, bases: BASES, operation: 'build', runManagedFeature, ...(privateWs ? { reclaimWorkspace: privateWs } : {}), ...(effects ? { effects: effects(real) } : {}) });
      // The feature's own ports, as a family hands them to its settle; `apply` sends one change.
      const feature = (extra = {}, { key = KEY, id = MAIN } = {}) => ({
        phase: 'forms', family: 'form', key, knownScopes: [ACCOUNT], knownIds: [id], halt, barrier: releasing,
        preflight: async () => { trace.push('preflight'); },
        resolve: async () => ({}),
        plan: async () => ({ root: { kind: 'form', key, id }, expected: { proofVersion: 1, proofSchema: 'form-v1', rootId: id, baseProofSha256: null, sentProjectionSha256: H('b'), preservationSha256: H('c'), baseObservation: null, children: [] }, declarationSha256: H('e'), publication: { scope: ACCOUNT, state: 'owed' } }),
        apply: async () => { trace.push('apply'); trace.push(`POST ${await post()}`); return { sent: true }; },
        prove: async () => {
          trace.push('prove');
          return {
            savedProof: { savedSha256: H('1') }, acknowledgedRoot: true, proof: PROOF, consumerState: { declaration: {}, children: {}, proofSchema: 'form-v1' },
            records: [{ formatVersion: 1, appUniqueName: APP, environmentFingerprint: FP, kind: 'form', key, id, intentSha256: H('a'), origin: 'created' }],
            publication: { scope: ACCOUNT, state: 'owed', desiredSha256: H('d'), dispatchToken: null },
          };
        },
        ensureMembership: async () => undefined,
        ...extra,
      });
      await body({ lc, lp, takeOwner, feature, trace, takes, attempts, real, store, state, failing, post, ws, unanswered: () => settled(top.dataverse.post(`${S.ORG}${ACCOUNTS}`, { name: 'b' })) });
    });
  } finally {
    assert.equal((await root.end()).status, 'ok');
  }
  host.assertDone();
}

test('a base workspace\'s runner: mark, window, apply, close, the durable commit through the owner, then the end, in order, on the base selection\'s own dispatch', async () => {
  await lease(async ({ lc, lp, feature, trace, takes, attempts }) => {
    const runFeature = lc.managed('provision');
    assert.equal(typeof runFeature, 'function');
    assert.ok(Object.isFrozen(runFeature) && Object.isFrozen(lc));
    assert.deepEqual(Reflect.ownKeys(lc).sort(), ['managed', 'ordinary', 'producer', 'retire', 'viewWitness', 'workspaces'], 'nothing answers the owner taker');
    assert.equal(lc.producer, lp.publication);
    assert.equal(lc.managed('provision'), runFeature, 'one runner per base');
    assert.notEqual(lc.managed('sdk'), runFeature);
    assert.throws(() => lc.managed('other'), { code: TERMINAL_CODES.NOT_COMPOSED });
    // The runner is handed in, never loaded here: without it, or with anything but a function, no lifecycle is made.
    for (const given of [{}, { runManagedFeature: undefined }, { runManagedFeature: {} }]) {
      const args = { ...lp, takeOwner: () => null, store: () => null, live: () => true, bases: BASES, operation: 'build' };
      delete args.runManagedFeature;
      assert.throws(() => createManagedLifecycle({ ...args, ...given }), { code: TERMINAL_CODES.NOT_COMPOSED });
    }
    assert.equal(await errorOf(runFeature(feature())), null);
    assert.deepEqual(trace, ['preflight', ...ORDER]);
    assert.equal(takes.length, 1, 'the base selection\'s owner, taken at the first window');
    assert.deepEqual(attempts, ['POST']);
  });
});

test('a workspace scope\'s runner counts on the selection its scope registered last, fixed once the feature\'s preflight (which may isolate) is done', async () => {
  await lease(async ({ lc, lp, feature, trace, takes }) => {
    const scope = lc.workspaces({ purpose: 'dashboard', operation: 'build', base: 'provision' });
    assert.deepEqual(Reflect.ownKeys(scope).sort(), ['close', 'register', 'runFeature']);
    const [source, isolate] = [mint(), mint()];
    scope.register(source, BASES.provision);
    assert.equal(lp.publication(source).ready(), true, 'registered through the lease publication itself');
    const preflight = async () => { trace.push('preflight'); scope.register(isolate, Object.freeze({ name: 'isolated' })); };
    assert.equal(await errorOf(scope.runFeature(feature({ preflight }))), null);
    assert.deepEqual(trace, ['preflight', ...ORDER]);
    assert.deepEqual(takes, [isolate], 'the isolate\'s owner, never the source\'s it replaced');
    assert.throws(() => lp.publication(source), { code: TERMINAL_CODES.REFUSED });
  });
});

// A cached owner does not outlive its selection's registration: each window looks the fixed selection up again, so a selection
// revoked after an earlier attempt took its owner (its scope closed, its source replaced by an isolate, the lease publication
// retired) opens no window, and nothing of the attempt is applied or sent.
const SECOND = ['account/second', '22222222-2222-4222-8222-222222222222'];
const codesOf = (e) => { const out = []; for (let x = e; x && out.length < 5; x = x.cause) out.push(x.code); return out; };
test('a selection revoked after its owner was taken is refused at the window: a scope closed, or its source replaced, mid-attempt sends nothing', async () => {
  for (const revoke of ['close', 'isolate']) {
    await lease(async ({ lc, feature, trace, takes, attempts }) => {
      const scope = lc.workspaces({ purpose: 'dashboard', operation: 'build', base: 'provision' });
      const source = mint();
      scope.register(source, BASES.provision);
      assert.equal(await errorOf(scope.runFeature(feature())), null);
      assert.deepEqual(takes, [source], 'the source\'s owner, taken and kept');
      trace.length = 0;
      const resolve = async () => {
        if (revoke === 'close') scope.close(); else scope.register(mint(), Object.freeze({ name: 'isolated' }));
        return {};
      };
      const e = await errorOf(scope.runFeature(feature({ resolve }, { key: SECOND[0], id: SECOND[1] })));
      assert.ok(codesOf(e).includes(TERMINAL_CODES.REFUSED), `${revoke}: ${codesOf(e).join(', ')}`);
      assert.ok(!trace.includes('window') && !trace.includes('apply'), `${revoke}: ${trace.join(', ')}`);
      assert.deepEqual([attempts, takes.length], [['POST'], 1], `${revoke}: only the first attempt sent`);
    });
  }
});

test('a base workspace\'s runner is looked up again at each window: once the lease publication has retired its selection, the cached owner opens nothing', async () => {
  await lease(async ({ lc, lp, feature, trace, takes, attempts }) => {
    const runFeature = lc.managed('provision');
    assert.equal(await errorOf(runFeature(feature())), null);
    trace.length = 0;
    const resolve = async () => { lp.retire(); return {}; };
    const e = await errorOf(runFeature(feature({ resolve }, { key: SECOND[0], id: SECOND[1] })));
    assert.ok(codesOf(e).includes(TERMINAL_CODES.REFUSED), codesOf(e).join(', '));
    assert.ok(!trace.includes('window') && !trace.includes('apply'), trace.join(', '));
    assert.deepEqual([attempts, takes.length], [['POST'], 1]);
  });
});

test('one owner take per selection for the lease: a later attempt opens its own window on the owner already taken', async () => {
  await lease(async ({ lc, feature, trace, takes }) => {
    const runFeature = lc.managed('sdk');
    assert.equal(await errorOf(runFeature(feature())), null);
    trace.length = 0;
    assert.equal(await errorOf(runFeature(feature({}, { key: 'account/second', id: '22222222-2222-4222-8222-222222222222' }))), null);
    assert.ok(trace.includes('window') && trace.includes('owner.endCommitted'), trace.join(', '));
    assert.equal(takes.length, 1);
  });
});

test('what only the build supplies is refused from a feature before anything is prepared, marked or sent: an owner, a send observer, a store not the latched one', async () => {
  const observer = createAttemptSendObserver();
  let getters = 0;
  const getter = (key) => Object.defineProperty({}, key, { enumerable: true, get: () => { getters += 1; return undefined; } });
  const cases = (store) => [
    ['an owner, even undefined', { dispatchOwner: undefined }, TERMINAL_CODES.REFUSED],
    ['a send observer', { sendObserver: observer }, TERMINAL_CODES.REFUSED],
    ['a send observer behind a getter', getter('sendObserver'), TERMINAL_CODES.REFUSED],
    ['an owner behind a getter', getter('dispatchOwner'), TERMINAL_CODES.REFUSED],
    ['a store behind a getter', getter('store'), TERMINAL_CODES.REFUSED],
    ['another store', { store: openManagedContext({ workspaceDir: makeTempDir('managed-foreign-'), environment: ENV, appUniqueName: APP, solutionUniqueName: SOL, barrier: createPublicationBarrier() }).store }, TERMINAL_CODES.REFUSED],
    ['the latched store itself', { store }, null],
  ];
  await lease(async ({ lc, feature, trace, takes, attempts, real, store }) => {
    for (const [what, extra, code] of cases(store).slice(0, -1)) {
      const e = await errorOf(lc.managed('provision')(Object.defineProperties(feature(), Object.getOwnPropertyDescriptors(extra))));
      assert.equal(e && e.code, code, what);
      assert.deepEqual([trace, takes, attempts, real.snapshot().revision], [[], [], [], 0], `${what}: nothing ran`);
    }
    assert.equal(getters, 0, 'no getter ran');
    const [, extra] = cases(store).at(-1);
    assert.equal(await errorOf(lc.managed('provision')(Object.defineProperties(feature(), Object.getOwnPropertyDescriptors(extra)))), null, 'the store the build latched may be named');
  });
});

test('a missing store, a lease no longer ready or retired, and a selection revoked before preflight ends refuse the attempt before it is prepared, marked or sent', async () => {
  await lease(async ({ lc, feature, trace, takes, attempts, real, state }) => {
    const latched = state.store;
    state.store = () => null;
    assert.equal((await errorOf(lc.managed('provision')(feature()))).code, TERMINAL_CODES.STORE_MISSING);
    state.store = latched;
    state.live = false;
    assert.equal((await errorOf(lc.managed('provision')(feature()))).code, TERMINAL_CODES.LEASE);
    state.live = true;
    const scope = lc.workspaces({ purpose: 'dashboard', operation: 'build', base: 'provision' });
    assert.equal((await errorOf(scope.runFeature(feature()))).code, TERMINAL_CODES.REFUSED, 'a scope that registered nothing');
    scope.register(mint(), BASES.provision);
    scope.close();
    assert.equal((await errorOf(scope.runFeature(feature()))).code, TERMINAL_CODES.REFUSED, 'a scope that has ended');
    assert.deepEqual([trace.filter((t) => t !== 'preflight'), takes, attempts, real.snapshot().revision], [[], [], [], 0]);
    lc.retire();
    trace.length = 0;
    assert.equal((await errorOf(lc.managed('provision')(feature()))).code, TERMINAL_CODES.LEASE);
    assert.deepEqual(trace, []);
  });
});

test('a failed durable commit leaves the window trailing: never ended, and a later mutation is refused before it leaves', async () => {
  await lease(async ({ lc, feature, trace, failing, attempts, unanswered }) => {
    const e = await errorOf(lc.managed('provision')(feature()));
    assert.equal(e && e.cause, failing);
    assert.deepEqual(trace.slice(-3), ['noteSaved', 'owner.commit', 'commitGroup']);
    assert.ok(!trace.includes('owner.endCommitted') && !trace.includes('release'));
    assert.equal(await unanswered(), 'gate-scope-refused');
    assert.deepEqual(attempts, ['POST']);
  }, { failCommit: true });
});

test('retired before its commit, the attempt\'s durable commit is never run; retired during an admitted commit, the commit and its end drain as one', async () => {
  let lc;
  await lease(async (w) => {
    lc = w.lc;
    const f = w.feature();
    const proved = f.prove;
    f.prove = async (...a) => { const r = await proved(...a); lc.retire(); return r; };
    const e = await errorOf(lc.managed('provision')(f));
    assert.equal(e && e.code, TERMINAL_CODES.LEASE, e && e.message);
    assert.ok(!w.trace.includes('commitGroup') && !w.trace.includes('owner.commit'), w.trace.join(', '));
  });
  await lease(async (w) => {
    lc = w.lc;
    assert.equal(await errorOf(lc.managed('provision')(w.feature())), null);
    assert.deepEqual(w.trace, ['preflight', ...ORDER]);
  }, { override: (trace, real) => ({ commitGroup: (...a) => { trace.push('commitGroup'); lc.retire(); return real.commitGroup(...a); } }) });
});

// The owner half the runner hands runManagedFeature, kept by a caller past its attempt: the lifecycle is handed a runner that
// records the owner and the window it opened, then runs the real one unchanged.
function retainingRunner() {
  const kept = [];
  const run = (args) => {
    const owner = args.dispatchOwner;
    const kept1 = { owner, handles: [] };
    kept.push(kept1);
    return runManagedFeature({ ...args, dispatchOwner: { ...owner, window: (...a) => { const h = owner.window(...a); kept1.handles.push(h); return h; } } });
  };
  return { run, kept };
}

test('a kept owner ends no window its own commit did not earn, and commits nothing once the lease retired, its durable commit never run', async () => {
  const fresh = retainingRunner();
  await lease(async ({ lp, takeOwner, feature, trace, state, failing }) => {
    const lc = createManagedLifecycle({ ...lp, takeOwner, store: () => state.store(), live: () => state.live, bases: BASES, operation: 'build', runManagedFeature: fresh.run });
    assert.equal((await errorOf(lc.managed('provision')(feature()))).cause, failing);
    const [{ owner, handles: [failed] }] = fresh.kept;
    assert.ok(Object.isFrozen(owner) && Object.isFrozen(failed));
    const reached = trace.length;
    assert.throws(() => owner.endCommitted(failed), { code: 'window-not-committed' }, 'a failed commit licenses no end');
    assert.throws(() => owner.endCommitted(Object.freeze({ close() {} })), { code: 'window-not-committed' });
    let ran = 0;
    assert.equal(await settled(owner.commit(Object.freeze({}), async () => { ran += 1; })), 'window-not-owned');
    lc.retire();
    assert.equal(await settled(owner.commit(failed, async () => { ran += 1; })), TERMINAL_CODES.LEASE);
    assert.equal(ran, 0, 'no retained commit ran its callback');
    assert.deepEqual(trace.slice(reached), [], 'each refused by the lifecycle, before the owner it took was reached');
    assert.throws(() => owner.window('token', 1), { code: TERMINAL_CODES.LEASE });
  }, { failCommit: true });
});

test('the root carries its lease\'s runners to the build body through the sealer alone: no maker is handed one, and they end with the lease', async () => {
  // The runner the root's terminal part hands in, recording what each attempt is run with.
  const runs = [];
  const terminal = Object.freeze({ ...TERMINAL, runManagedFeature: async (args) => { runs.push(args); return 'ran'; } });
  const w = await witness({ terminal });
  try {
    const store = Object.freeze({ snapshot: () => ({}) });
    w.built.latchBindingGroups({ store });
    let bound;
    await w.built.withAttempt('attempt', async () => {
      const { ref, ops } = w.counts.sealed.at(-1);
      bound = ref.bound;
      assert.deepEqual(Reflect.ownKeys(bound).sort(), ['configurationView', 'creationPort', 'ordinary', 'runners', 'workspaces'], 'carried under a name no build option has (the build takes a `managed` option of its own)');
            // A carried member a caller could also hand as an option would let the caller's value stand in for the lease's own.
            for (const key of Reflect.ownKeys(bound)) assert.ok(ROOT_OWNED_OPTS.includes(key), `the engine entry refuses, and the root strips, a caller's '${String(key)}'`);
      // No guard is composed for an ordinary publish yet, so the root admits none: fail closed, nothing registered or sent.
      const sel = Object.freeze({});
      assert.throws(() => bound.ordinary(sel, { dashboardId: '55555555-5555-4555-8555-555555555555', token: 'hold-1' }), { code: TERMINAL_CODES.REFUSED });
      assert.throws(() => ops.publication(sel), { code: TERMINAL_CODES.REFUSED });
      assert.equal(typeof bound.runners('sdk'), 'function');
      assert.equal(await bound.runners('sdk')({ key: 'k' }), 'ran', 'the runner runs the terminal part\'s managed feature runner');
      assert.equal(runs.length, 1);
      assert.equal(Object.getPrototypeOf(runs[0].store), store, 'the latched store, behind the invocation\'s keyed claim and saved note');
      assert.equal(runs[0].key, 'k');
      assert.deepEqual(Reflect.ownKeys(runs[0].dispatchOwner).sort(), ['commit', 'endCommitted', 'window']);
      assert.equal(ROOT_OWNED_OPTS.includes('managed'), false, 'the engine entry still takes the build\'s own `managed` option');
      assert.equal(ROOT_OWNED_OPTS.includes('creates'), true, 'but never a caller\'s `creates` (its create port): the lease\'s own is sealed beside its SDKs, and is not its `creationPort`');
      assert.deepEqual(Reflect.ownKeys(bound.workspaces({ purpose: 'dashboard', operation: 'receipt', base: 'provision' })).sort(), ['close', 'register', 'runFeature']);
      assert.equal(Object.values(ops).some((port) => port && (Object.hasOwn(port, 'runFeature') || Object.hasOwn(port, 'register'))), false, 'no family port carries a runner');
    });
    assert.equal((await errorOf(bound.runners('sdk')({}))).code, TERMINAL_CODES.LEASE, 'a runner kept past its lease runs nothing');
    assert.equal(w.server.seen.length, 0);
  } finally {
    await w.built.settle({ r: { ok: true }, thrown: null });
    await w.server.close();
  }
});

// The activation reclaim (engine/managed/managed-activation-reclaim.js): a rule or process flow whose activation was answered 412 is
// sent again only through the reclaim the lifecycle hands runManagedFeature privately, on a base selection, when the
// feature's read-only `activationPending` reads its Draft still at the held version: one fresh claim (epoch 2, the stale
// invocation's witness refused), then its keyed `apply` under `reclaiming`. Every other case recovers through `prove`.
const { refusedActivation } = require('../helpers/refused-activation.js');
const { CODES } = require('../../../../../../plugins/model-apps/scripts/host/managed-bindings.js');
const HELD = Object.freeze(new Error('held at apply'));
const PROVED = Object.freeze(new Error('held at prove'));
const flagsOf = (o) => ['continuing', 'resuming', 'reclaiming'].filter((f) => o && o[f] === true);
const epochOf = (store) => store.snapshot().envelope.attempts[0].sendWindow.epoch;
const holdCode = (s, epoch, key) => { try { s.store.holdEpoch(s.token, epoch, () => {}, { kind: 'activation', rowId: s.root.id, live: () => true }, key); } catch (e) { return e.code; } return null; };
function reclaiming(feature, s, calls, { answer = 'draft-at-version', ...extra } = {}) {
  return feature({
    phase: 'rules', family: s.family, key: s.key, knownScopes: [], knownIds: [s.root.id],
    resolve: async (input) => { calls.push(['resolve', ...flagsOf(input)]); return { mode: 'create', id: s.root.id }; },
    plan: async (input) => { calls.push(['plan', ...flagsOf(input)]); return { root: s.root, expected: s.expected, declarationSha256: H('e') }; },
    apply: async (arg, facet) => { calls.push(['apply', ...flagsOf(arg), typeof (facet && facet.effect)]); throw HELD; },
    prove: async (input) => { calls.push(['prove', input.recovering]); throw PROVED; },
    activationPending: async (o) => { calls.push(['activationPending', o.rowId, o.expectedVersion, o.expected.rootId]); return answer; },
    reclaim: undefined,
    ...extra,
  });
}
const causes = (e) => { const out = []; for (let x = e; x && out.length < 6; x = x.cause) out.push(x); return out; };

for (const family of ['rule', 'bpf']) {
  test(`${family}: a refused activation read as a Draft at its held version is claimed afresh and handed to its keyed apply under \`reclaiming\`; prove is not reached`, async () => {
    await lease(async ({ lc, feature, trace, real }) => {
      const s = refusedActivation(real, { family });
      const calls = [];
      const e = await errorOf(lc.managed('sdk')(reclaiming(feature, s, calls)));
      assert.ok(causes(e).includes(HELD), String(e && e.message));
      assert.deepEqual(calls, [['activationPending', s.root.id, 'W/"1234"', s.root.id], ['resolve', 'reclaiming'], ['plan', 'reclaiming'], ['apply', 'reclaiming', 'function']]);
      assert.equal(trace.filter((t) => t === 'markSending').length, 1);
      assert.equal(epochOf(real), 2);
      assert.equal(holdCode(s, 2, s.K0), CODES.pending, 'the invocation whose activation was refused is never revived');
    });
  });
}

// The claim a keyed activation mark carries is the one its window opened with, frozen there. A reading of the store at mark time
// (here one whose attempt shows another epoch) never supplies it, so an invocation cannot claim what it did not open. The send
// reaches the ingress as production's does — the real gate's screen of the keyed record, then its mark — and stops at the mark.
test('the keyed activation mark carries its window\'s frozen claim, not one read from the store when it marks', async () => {
  const crypto = require('node:crypto');
  const { createWorkflowEffectKit, openWorkflowEffect } = require('../../../../../../plugins/model-apps/engine/context/workflow-effect-gate.js');
  const host = { sha256Hex: (t) => crypto.createHash('sha256').update(t, 'utf8').digest('hex'), newToken: () => crypto.randomUUID(), decodeText: (b) => (typeof b === 'string' ? b : new TextDecoder().decode(b)), pathnameOf: (u) => { try { return new URL(u).pathname; } catch { return null; } } };
  const MARKED = Object.freeze(new Error('marked'));
  const marks = [];
  let skew = false;
  const skewed = (snap) => (!skew ? snap : { ...snap, envelope: { ...snap.envelope, attempts: snap.envelope.attempts.map((a) => (a.sendWindow ? { ...a, sendWindow: { ...a.sendWindow, epoch: 9 } } : a)) } });
  const effects = (real) => {
    const gate = createWorkflowEffectKit(host).createWorkflowEffectGate({ store: real });
    return async (rec) => gate.screen({ method: 'PATCH', url: `${S.ORG}/api/data/v9.2/workflows(${rec.rowId})`, body: new TextEncoder().encode(JSON.stringify({ statecode: 1, statuscode: 2 })), headers: { 'If-Match': rec.expectedVersion }, scope: { workflowEffect: openWorkflowEffect(rec) } }).dispatching();
  };
  const override = (trace, real) => ({ snapshot: () => skewed(real.snapshot()), markEffectDispatching: (...a) => { marks.push(a); throw MARKED; } });
  await lease(async ({ lc, feature, real }) => {
    const s = refusedActivation(real);
    const calls = [];
    const apply = async (arg, facet) => {
      const rec = real.snapshot().envelope.workflowEffects.find((x) => x.token === s.state.token);
      skew = true;
      try { calls.push(await settled(facet.effect(rec, () => undefined))); } finally { skew = false; }
      throw HELD;
    };
    const e = await errorOf(lc.managed('sdk')(reclaiming(feature, s, calls, { apply })));
    assert.ok(causes(e).includes(HELD), String(e && e.message));
    assert.equal(epochOf(real), 2, 'the window opened at epoch 2');
    assert.equal(marks.length, 1, 'the one mark reached the ingress');
    assert.equal(marks[0][0], s.state.token);
    assert.deepEqual(marks[0][3], { token: s.token, epoch: 2 }, 'the window\'s claim, not the epoch the store answers now');
    assert.ok(Object.isFrozen(marks[0][3]));
  }, { override, effects });
});

test('a write between the reclaim\'s reading and its claim refuses the claim: nothing marked, no apply, no prove', async () => {
  await lease(async ({ lc, feature, real }) => {
    const s = refusedActivation(real);
    const calls = [];
    const activationPending = async () => {
      real.prepareAttempt({ family: 'rule', key: 'contact/other', baseGeneration: null, root: { kind: 'business-rule', key: 'contact/other', id: '55555555-5555-4555-8555-555555555555' }, knownScopes: [], declarationSha256: H('e') });
      return 'draft-at-version';
    };
    const e = await errorOf(lc.managed('sdk')(reclaiming(feature, s, calls, { activationPending })));
    assert.ok(causes(e).some((x) => x.code === CODES.conflict), String(e && e.message));
    assert.deepEqual(calls, [['resolve', 'reclaiming'], ['plan', 'reclaiming']]);
    assert.equal(epochOf(real), 1);
    const st = real.snapshot().envelope.workflowEffects.find((x) => x.token === s.state.token);
    assert.deepEqual([st.state, st.dispatchToken], ['definitely-unsent', null]);
  });
});

test('no reclaim without a Draft at the held version, an attempt of that shape, or the feature\'s own read: the recovery proves, nothing is marked', async () => {
  const cases = [
    ['a Draft at another version', {}, { answer: 'other' }, true],
    ['an answer of another shape', {}, { answer: { seen: 'draft-at-version' } }, true],
    ['no Draft read', {}, { activationPending: undefined }, false],
    ['a caller-named reclaim', {}, { activationPending: undefined, reclaim: async () => ({ observation: {} }), reclaimActivation: async () => true }, false],
    ['an activation whose answer proves no refusal', { stop: 'unconfirmed' }, {}, false],
    ['an activation still dispatching', { stop: 'dispatching' }, {}, false],
  ];
  for (const [name, setup, extra, read] of cases) {
    await lease(async ({ lc, feature, trace, real }) => {
      const s = refusedActivation(real, setup);
      const calls = [];
      const e = await errorOf(lc.managed('sdk')(reclaiming(feature, s, calls, extra)));
      assert.ok(causes(e).includes(PROVED), `${name}: ${e && e.message}`);
      assert.deepEqual(calls.map((c) => c[0]), [...(read ? ['activationPending'] : []), 'prove'], name);
      assert.equal(trace.includes('markSending'), false, name);
      assert.equal(epochOf(real), 1, name);
    });
  }
});

test('a reclaim whose plan differs from the one recorded sends nothing and leaves the store\'s bytes as they were', async () => {
  await lease(async ({ lc, feature, trace, real }) => {
    const s = refusedActivation(real);
    const before = require('node:fs').readFileSync(real.file);
    const calls = [];
    const plan = async () => ({ root: s.root, expected: { ...s.expected, sentProjectionSha256: H('9') }, declarationSha256: H('e') });
    const e = await errorOf(lc.managed('sdk')(reclaiming(feature, s, calls, { plan })));
    assert.ok(causes(e).some((x) => x.code === CODES.completion), String(e && e.message));
    assert.equal(trace.includes('markSending'), false);
    assert.deepEqual(require('node:fs').readFileSync(real.file), before);
  });
});
test('a workspace scope\'s runner is handed no reclaim: the recovery proves, the Draft is not read, nothing is marked', async () => {
  await lease(async ({ lc, feature, trace, real }) => {
    const s = refusedActivation(real);
    const scope = lc.workspaces({ purpose: 'dashboard', operation: 'build', base: 'provision' });
    scope.register(mint(), BASES.provision);
    const calls = [];
    const e = await errorOf(scope.runFeature(reclaiming(feature, s, calls)));
    assert.ok(causes(e).includes(PROVED), String(e && e.message));
    assert.deepEqual(calls.map((c) => c[0]), ['prove']);
    assert.equal(trace.includes('markSending'), false);
  });
});

// The reclaim's private workspace (build-root-leases.js): the lifecycle fixes the family and row from the eligible attempt before
// the first private call, hands the deciding read only `readBody()` and the reclaiming replan only `prepareDraft(draft)`, each once
// and only while its phase is live; a retained, repeated or foreign-shaped call, or a plan that is not the armed replan, opens nothing.
for (const family of ['rule', 'bpf']) {
  test(`${family}: the deciding read is handed one phase-bound readBody, and only the reclaiming replan its one prepareDraft, for the attempt's own row`, async () => {
    await lease(async ({ lc, feature, ws, real }) => {
      const s = refusedActivation(real, { family });
      const calls = [];
      const kept = {};
      const activationPending = async (o) => {
        assert.deepEqual(Object.keys(o).sort(), ['expected', 'expectedVersion', 'readBody', 'rowId', 'token']);
        assert.ok(Object.isFrozen(o.readBody));
        kept.readBody = o.readBody;
        assert.equal((await errorOf(o.readBody('another-row'))).code, TERMINAL_CODES.REFUSED, 'it is handed no row, family or kind to choose');
        assert.deepEqual(await o.readBody(), { id: s.root.id });
        assert.equal((await errorOf(o.readBody())).code, TERMINAL_CODES.REFUSED, 'once');
        calls.push('activationPending');
        return 'draft-at-version';
      };
      const plan = async (input) => {
        calls.push(['plan', ...flagsOf(input), typeof input.prepareDraft]);
        kept.prepareDraft = input.prepareDraft;
        assert.equal((await errorOf(input.prepareDraft())).code, TERMINAL_CODES.REFUSED, 'with exactly its draft');
        assert.deepEqual(await input.prepareDraft({ status: 'Draft' }), { projection: true });
        assert.equal((await errorOf(input.prepareDraft({ status: 'Draft' }))).code, TERMINAL_CODES.REFUSED, 'once');
        return { root: s.root, expected: s.expected, declarationSha256: H('e') };
      };
      const e = await errorOf(lc.managed('sdk')(reclaiming(feature, s, calls, { activationPending, plan })));
      assert.ok(causes(e).includes(HELD), String(e && e.message));
      assert.deepEqual(calls, ['activationPending', ['resolve', 'reclaiming'], ['plan', 'reclaiming', 'function'], ['apply', 'reclaiming', 'function']]);
      assert.deepEqual(ws, [['readBody', family, s.root.id], ['prepareDraft', family, s.root.id, { status: 'Draft' }]], 'the attempt\'s own family and row, fixed before the first call');
      for (const [name, fn] of Object.entries(kept)) assert.equal((await errorOf(name === 'readBody' ? fn() : fn({}))).code, TERMINAL_CODES.REFUSED, `a retained ${name} opens nothing`);
      assert.equal(ws.length, 2);
    });
  });
}

test('no replan but the armed reclaiming one is handed a preparation: an unarmed read, another answer or a caller\'s own `reclaiming` opens nothing', async () => {
  // A Draft at another version: the read was handed its readBody, the recovery proves, and no plan is armed.
  await lease(async ({ lc, feature, ws, real }) => {
    const s = refusedActivation(real);
    const calls = [];
    const e = await errorOf(lc.managed('sdk')(reclaiming(feature, s, calls, { activationPending: async (o) => { await o.readBody(); return 'other'; } })));
    assert.ok(causes(e).includes(PROVED), String(e && e.message));
    assert.deepEqual(ws.map((w) => w[0]), ['readBody']);
  });
  // A first attempt whose feature names `reclaiming` itself: no reclaim, no read, and its plan is handed no preparation.
  await lease(async ({ lc, feature, ws }) => {
    const seen = [];
    const plan = feature().plan;
    await errorOf(lc.managed('provision')(feature({ family: 'rule', reclaiming: true, prepareDraft: undefined, activationPending: async () => 'draft-at-version',
      plan: async (input) => { seen.push(Object.hasOwn(input, 'prepareDraft')); return plan(input); } })));
    assert.deepEqual(seen, [false], 'its plan ran, handed no preparation');
    assert.deepEqual(ws, []);
  });
});

test('a reclaim the lease composed no private workspace for refuses before its read, claim or send; other work does not need one', async () => {
  await lease(async ({ lc, feature, trace, real }) => {
    const s = refusedActivation(real);
    const calls = [];
    const e = await errorOf(lc.managed('sdk')(reclaiming(feature, s, calls)));
    assert.equal(e && e.code, TERMINAL_CODES.NOT_COMPOSED, String(e && e.message));
    assert.deepEqual(calls, [], 'nothing read, resolved, planned or applied');
    assert.equal(trace.includes('markSending'), false);
    assert.equal(epochOf(real), 1);
  }, { reclaimWorkspace: null });
  await lease(async ({ lc, feature, trace }) => {
    assert.equal(await errorOf(lc.managed('provision')(feature())), null);
    assert.deepEqual(trace, ['preflight', ...ORDER]);
  }, { reclaimWorkspace: null });
  await lease(async ({ lp }) => {
    for (const reclaimWorkspace of [null, {}, 'ws']) {
      assert.throws(() => createManagedLifecycle({ ...lp, takeOwner: () => null, store: () => null, live: () => true, bases: BASES, operation: 'build', runManagedFeature, reclaimWorkspace }), { code: TERMINAL_CODES.NOT_COMPOSED });
    }
  });
});

test('a readBody kept past its lease reads nothing', async () => {
  await lease(async ({ lc, feature, ws, real }) => {
    const s = refusedActivation(real);
    let kept = null;
    const activationPending = async (o) => { kept = o.readBody; lc.retire(); return 'other'; };
    await errorOf(lc.managed('sdk')(reclaiming(feature, s, [], { activationPending })));
    assert.equal((await errorOf(kept())).code, TERMINAL_CODES.REFUSED);
    assert.deepEqual(ws, []);
  });
});
// A resume carries a store fingerprint only as this invocation took it, before its own absence read: one a caller hands the
// keyed store is refused there and never reaches the store, so no feature can open a window over a file it did not read.
test('a fingerprint a caller hands the keyed store\'s resume never reaches the store', async () => {
  const { fingerprint } = require('../../../../../../plugins/model-apps/engine/managed/managed-activation-reclaim.js');
  const reached = [];
  await lease(async ({ lp, takeOwner, feature, state, real }) => {
    const token = real.prepareAttempt({ family: 'rule', key: 'account/hide', baseGeneration: null, root: { kind: 'business-rule', key: 'account/hide', id: MAIN }, knownScopes: [], declarationSha256: H('e') });
    const runner = async (args) => {
      const seen = fingerprint(real.snapshot().envelope, 'rule', 'account/hide');
      return args.store.markSending(token, { proofVersion: 1 }, { observed: true, claim: 'resume', resumeObservation: seen });
    };
    const lc = createManagedLifecycle({ ...lp, takeOwner, store: () => state.store(), live: () => state.live, bases: BASES, operation: 'build', runManagedFeature: runner });
    const e = await errorOf(lc.managed('sdk')(feature()));
    assert.equal(e && e.code, TERMINAL_CODES.REFUSED, String(e && e.message));
    assert.deepEqual(reached, [], 'the store was not asked');
  }, { override: (trace, real) => ({ markSending: (...a) => { reached.push(a); return real.markSending(...a); } }) });
});

// The maker's stop is told again only from this invocation's own refused activation mark, found by identity in the apply's
// cause chain within its bound: another pending stop, its causes deeper than that bound, keeps its own text.
test('a pending stop that is not the refused mark\'s keeps its own text, however deep its cause chain', async () => {
  const MARKED = Object.assign(new Error('marked'), { code: CODES.pending });
  const OTHER = 'another settlement is still pending for this attempt';
  const override = () => ({ markEffectDispatching: () => { throw MARKED; } });
  const crypto = require('node:crypto');
  const { createWorkflowEffectKit, openWorkflowEffect } = require('../../../../../../plugins/model-apps/engine/context/workflow-effect-gate.js');
  const host = { sha256Hex: (t) => crypto.createHash('sha256').update(t, 'utf8').digest('hex'), newToken: () => crypto.randomUUID(), decodeText: (b) => (typeof b === 'string' ? b : new TextDecoder().decode(b)), pathnameOf: (u) => { try { return new URL(u).pathname; } catch { return null; } } };
  const effects = (real) => {
    const gate = createWorkflowEffectKit(host).createWorkflowEffectGate({ store: real });
    return async (rec) => gate.screen({ method: 'PATCH', url: `${S.ORG}/api/data/v9.2/workflows(${rec.rowId})`, body: new TextEncoder().encode(JSON.stringify({ statecode: 1, statuscode: 2 })), headers: { 'If-Match': rec.expectedVersion }, scope: { workflowEffect: openWorkflowEffect(rec) } }).dispatching();
  };
  await lease(async ({ lc, feature, real }) => {
    const s = refusedActivation(real);
    const apply = async (arg, facet) => {
      const rec = real.snapshot().envelope.workflowEffects.find((x) => x.token === s.state.token);
      await errorOf(facet.effect(rec, () => undefined));
      let deep = new Error('the first cause');
      for (let i = 0; i < 9; i += 1) deep = new Error(`hop ${i}`, { cause: deep });
      throw Object.assign(new Error(OTHER, { cause: deep }), { code: CODES.pending });
    };
    const e = await errorOf(lc.managed('sdk')(reclaiming(feature, s, [], { apply })));
    assert.ok(causes(e).some((x) => x.code === CODES.pending && x.message === OTHER), String(e && e.message));
    assert.ok(!causes(e).some((x) => /this run sent no activation/.test(x.message)));
  }, { override, effects });
});