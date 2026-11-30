'use strict'; // @test area=features layer=root kind=behaviour
// A declared dashboard's create on the engine route (lib/dashboard-reconcile.js createReceipted, wired by
// lib/dashboard-recovery-workspace.js createWiring): the body its push would send is asked of its selection's dry create (the
// lease face's `dry`, never worked out over the SDK it was given), the whole local draft is compared and hashed first, the
// apply's own `prepareDashboardReceipt` is handed both hashes before anything is sent, and the one create POST runs inside the
// one-use receipt it returns, on the facet that receipt hands, pinned to the body the dry create answered. A missing piece is an
// incomplete composition, refused coded before the draft is assembled or anything is sent: an engine create is never sent
// unreceipted, nor its body worked out the way today's route does.
//
// Through the real maker SDK bundle, the plugin's real HTTP client and the run's real publication barrier, over the in-memory
// Dataverse of helpers/managed-wire.js. The lease is stood in for by a coordinator whose runner is today's managed runner handing
// the apply a second argument, and a face whose `dry` answers today's body (or a planted other one). Today's route is locked by
// the recording oracle and dashboard-settlement-real-bundle.test.js.
const crypto = require('node:crypto');
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeTempDir } = require('./helpers/temp-dirs.js');
const { createManagedWire, sdkOver } = require('./helpers/managed-wire.js');
const { canonicalJson } = require('../../engine/contract/declared-reconcile.js');
const { openManagedContext } = require('../lib/managed-bindings.js');
const { createPublicationBarrier } = require('../lib/publication-barrier.js');
const { createAttemptSendObserver, runManagedFeature } = require('../lib/managed-feature-contract.js');
const { withDashboardWorkspaceScope, boundCoordinator, declaredScope } = require('../lib/dashboard-recovery-workspace.js');
const { expectedCreateBody } = require('../lib/create-request-body.js');
const { receiptStandIn } = require('./helpers/dashboard-receipt-stand-in.js');
const { ENV, APP, SOL, catalogFor, declared, settle } = require('./helpers/dashboard-maker-run.js');

const FAMILY = Object.freeze({ kind: 'dashboard', collection: 'systemforms', idField: 'formid', load: 'write' });
const D = declared([{ key: 'open', type: 'list', view: 'Open cases' }]);
const ID = catalogFor(D).identityFor('dashboard', 'ops').derivedId;
const SCOPE = Object.freeze({ purpose: 'dashboard', operation: 'build', base: 'provision', target: ID });
const hash = (v) => crypto.createHash('sha256').update(canonicalJson(v)).digest('hex');
const creates = (wire) => wire.log.filter((e) => e.method === 'POST' && /^systemforms$/i.test(e.path));
const codesOf = (err) => { const out = []; for (let e = err; e && out.length < 6; e = e.cause) out.push(e.code); return out; };

async function world() {
  const wire = createManagedWire({ platform: { createPublishesDashboardCaptions: false } });
  const barrier = createPublicationBarrier();
  const obs = createAttemptSendObserver();
  const { sdk } = await sdkOver(wire, { barrier, observer: obs });
  const { store } = openManagedContext({ workspaceDir: makeTempDir('dash-dry-'), environment: ENV, appUniqueName: APP, solutionUniqueName: SOL, barrier });
  return { wire, barrier, sdk, store, observer: obs };
}

// The create body today's route sends for D, and its hash: a settle handed the build's observer, its one create POST read back.
async function todaysCreate() {
  const w = await world();
  await settle(w, D);
  const [post] = creates(w.wire);
  return { body: post.body, sha: hash(post.body) };
}

// The engine route's settle of D over `w`: a lease stand-in whose runner hands every apply the lifecycle's receipt (stood in for:
// helpers/dashboard-receipt-stand-in.js), or `receipt` instead ('none': one argument), and whose face answers `dry` (absent: the
// four members only). The build's observer is installed on the transport and supplied by the runner, as a bound runner supplies its own, never handed to
// the settle: the create is receipted only through the receipt handed to its apply.
async function engineSettle(w, { dry, receipt = 'given', barrier = w.barrier, events = [] } = {}) {
  const prepared = [];
  const face = Object.freeze({ ready: () => true, receiptReady: () => true, receipt: () => undefined, permit: () => undefined, ...(dry ? { dry: async (...a) => { events.push('dry'); return dry(...a); } } : {}) });
  const handed = (args, arg) => (receipt === 'given' ? receiptStandIn({ store: args.store, observer: w.observer, sdk: w.sdk, arg, events, prepared }) : receipt);
  return withDashboardWorkspaceScope({
    sourceSdk: w.sdk,
    coordinator: boundCoordinator({ workspaces: (scope) => {
      assert.deepEqual(scope, SCOPE);
      return { register: () => undefined, close: () => undefined, runFeature: (args) => runManagedFeature({ ...args, sendObserver: w.observer, apply: (arg) => (receipt === 'none' ? args.apply(arg) : args.apply(arg, handed(args, arg))) }) };
    } }, SCOPE, () => face),
  }, async (scope) => {
    const out = await settle(w, D, { workspaceScope: scope, sendObserver: null, barrier, approvals: {} }).catch((err) => ({ err }));
    return { out, prepared, events };
  });
}
test('the engine create asks its selection\'s dry create for the body, compares and hashes the whole draft before preparing its receipt, and sends the one POST inside it: the body today\'s route sends, byte for byte', async () => {
  const today = await todaysCreate();
  const w = await world();
  const asked = [];
  const { out, prepared, events } = await engineSettle(w, { dry: async (kind, id, artifact) => { asked.push({ kind, id, artifact }); return expectedCreateBody(w.sdk, FAMILY, id, artifact); } });
  assert.equal(out.err, undefined, String(out.err && out.err.stack));
  assert.deepEqual(out.result, { committed: true, recovered: false }, 'its own acknowledged create, bound with no adoption approval');
  assert.deepEqual(events, ['dry', 'prepare', 'receipt', 'push'], 'the dry create, then the receipt prepared, then the push inside it');
  assert.equal(asked.length, 1);
  assert.deepEqual([asked[0].kind, asked[0].id], ['dashboard', ID]);
  assert.deepEqual(prepared, [{ rootId: ID, draftSha256: hash(asked[0].artifact), bodySha256: today.sha }], 'the hashes of the draft the dry create was asked for, and of today\'s body');
  assert.equal(Object.keys(prepared[0]).join(), 'rootId,draftSha256,bodySha256');
  const posts = creates(w.wire);
  assert.equal(posts.length, 1);
  assert.equal(canonicalJson(posts[0].body), canonicalJson(today.body), 'the wire body is today\'s');
});

for (const [title, opts, why] of [
  ['selection hands no dry create', { dry: null }, /its dashboard selection hands the create no dry create/],
  ['apply is handed no receipt', { receipt: 'none' }, /its apply hands the create no receipt to prepare/],
  ['handed receipt cannot be prepared', { receipt: Object.freeze({}) }, /its apply hands the create no receipt to prepare/],
]) {
  test(`an engine create whose ${title} is refused coded before the draft is assembled: no dry create, no receipt, no POST`, async () => {
    const w = await world();
    const { out, prepared, events } = await engineSettle(w, { dry: async () => { throw new Error('never asked'); }, ...opts });
    assert.ok(out.err, 'refused');
    assert.ok(codesOf(out.err).includes('not-composed'), `coded: ${codesOf(out.err)}`);
    assert.match(String(out.err.message) + String(out.err.cause && out.err.cause.message), why);
    assert.deepEqual([prepared, events, creates(w.wire).length], [[], [], 0]);
  });
}

test('an engine create over a barrier that cannot pin a create to its body is refused coded: no dry create, no receipt, no POST', async () => {
  const w = await world();
  const barrier = new Proxy(w.barrier, { get: (t, k) => (k === 'pinCreate' ? undefined : t[k]) });
  const { out, prepared, events } = await engineSettle(w, { dry: async (k, id, a) => expectedCreateBody(w.sdk, FAMILY, id, a), barrier });
  assert.ok(codesOf(out.err).includes('not-composed'), `coded: ${codesOf(out.err)}`);
  assert.match(String(out.err.message) + String(out.err.cause && out.err.cause.message), /its barrier cannot pin the create to its body/);
  assert.deepEqual([prepared, events, creates(w.wire).length], [[], [], 0]);
});

test('a dry create that fails or answers another row is a draft not worked out: refused before the receipt is prepared, nothing sent', async () => {
  for (const dryOf of [() => async () => { throw new Error('the lease refused'); }, (w) => async (k, id, a) => ({ ...(await expectedCreateBody(w.sdk, FAMILY, id, a)), formid: '77777777-0000-4000-8000-000000000007' })]) {
    const w = await world();
    const { out, prepared, events } = await engineSettle(w, { dry: dryOf(w) });
    assert.ok(codesOf(out.err).includes('create-local-draft-changed'), `coded: ${codesOf(out.err)}`);
    assert.deepEqual([prepared, events, creates(w.wire).length], [[], ['dry'], 0]);
  }
});

test('a dry create whose body is not the one the push sends: the receipt is prepared for the dry body, the pin refuses the other, and no create POST leaves', async () => {
  const w = await world();
  const { out, prepared, events } = await engineSettle(w, { dry: async (k, id, a) => ({ ...(await expectedCreateBody(w.sdk, FAMILY, id, a)), description: 'not what the push sends' }) });
  assert.ok(codesOf(out.err).includes('create-local-draft-changed'), `coded: ${codesOf(out.err)}`);
  assert.match(String(out.err.message) + String(out.err.cause && out.err.cause.message), /the create the push sent was not the one recorded/);
  assert.equal(prepared.length, 1);
  assert.deepEqual(events, ['dry', 'prepare', 'receipt', 'push']);
  assert.equal(creates(w.wire).length, 0, 'the pinned create never reached the wire');
});

test('the dashboard scope names its declared create target only when its settle can create that row: no committed group, no pinned id, no name match, no other pending root', () => {
  const base = Object.freeze({ purpose: 'dashboard', operation: 'build', base: 'provision' });
  const named = (declared) => declaredScope(base, { catalog: catalogFor(D), key: 'ops', group: null, pinned: undefined, found: null, ...declared });
  assert.deepEqual(named({}), { ...base, target: ID });
  assert.deepEqual(named({ group: { committed: null, pending: { expected: { rootId: `{${ID.toUpperCase()}}` } } } }), { ...base, target: ID }, 'its own pending create');
  for (const [why, declared] of [
    ['a committed group binds it', { group: { committed: { root: { id: ID } }, pending: null } }],
    ['the spec pins its id', { pinned: '55555555-0000-4000-8000-000000000001' }],
    ['its name found a row', { found: '55555555-0000-4000-8000-000000000001' }],
    ['another root is pending', { group: { committed: null, pending: { expected: { rootId: '55555555-0000-4000-8000-000000000001' } } } }],
    ['the catalog has no such key', { key: 'other' }],
  ]) assert.equal(named(declared), base, why);
});