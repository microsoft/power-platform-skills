'use strict'; // @test area=build layer=root kind=behaviour
// The build root's view and chart creation port (engine/build/create-port.js), the one caller of the lease's create pin, at the
// assembled root over a counted socket: the real SDK makes the draft in the lease's provision workspace, the readers part's draft
// check and dry create work out its body, the write root's one publication barrier pins it, and the real push sends it through the
// create child's own provision SDK. Pinned here: the order of a create (the local draft, then its body, then the pin, then the one
// push), what is refused unsent (a push not armed by its own pin, another row, a second push, a step after the create ended, a
// changed draft before its body is worked out), that a sibling create's lost pin leaves another's pin in force, and that with no
// latched store nothing of the caller's is read and nothing is called, worked out or sent, whatever the build's eligibility.
require('../helpers/own-temp-folder.js');
// Each lease's dry opener (engine/build/dry-opener.js), the create pins it makes and the run hooks those arm counted per opener. Wrapped
// before the root's leases module is loaded: that module takes the opener once, as it loads.
const dryOpener = require('../../../../../../plugins/model-apps/engine/build/dry-opener.js');
const openers = [];
const realOpener = dryOpener.createDryOpener;
dryOpener.createDryOpener = (...made) => {
  const opener = realOpener(...made);
  const counts = { pinFor: 0, hooks: 0 };
  openers.push(counts);
  const pinFor = (parts = {}) => {
    counts.pinFor += 1;
    const { run } = parts;
    const counted = Object.create(run, { materialisedHook: { value: (...args) => { counts.hooks += 1; return Reflect.apply(run.materialisedHook, run, args); } } });
    return opener.pinFor({ ...parts, run: counted });
  };
  return Object.freeze({ ...opener, pinFor });
};
const test = require('node:test');
const assert = require('node:assert/strict');
const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
const { makeBuildBases } = require('../../../../../../plugins/model-apps/scripts/host/build-root-bases.js');
const { engineBuildParts } = require('../../../../../../plugins/model-apps/scripts/host/engine-build-parts.js');
const { TERMINAL_CODES } = require('../../../../../../plugins/model-apps/engine/gates/build-ports.js');
const { secureBuildRoot, ORG, DEFS, control } = require('../helpers/secure-build-root.js');

const VIEW = 'a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1';
const CHART = 'c3c3c3c3-c3c3-4c3c-8c3c-c3c3c3c3c3c3';
const STORE = Object.freeze({ snapshot: () => ({}) });
const REFUSED = TERMINAL_CODES.REFUSED;
const SENT_NOTHING = Symbol.for('power-platform-skills.gate-refusal');
const failure = (p) => Promise.resolve(p).then(() => null, (e) => e);
const codeOf = async (p) => { const e = await failure(p); return e && e.code; };
const deferred = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };
const bodyOf = (post) => JSON.parse(post.body);

// The production readers part, its draft check and dry create logged in the order they run.
function loggedReaders() {
  const log = [];
  const real = engineBuildParts(ORG).readers;
  const readers = {
    ...real,
    localDraft: async (...args) => { log.push(`draft ${args[1]}`); return real.localDraft(...args); },
    dryCreate: (...made) => { const dry = real.dryCreate(...made); return async (...args) => { log.push(`dry ${args[1]}`); return dry(...args); }; },
  };
  return { readers, log };
}

// The production bases, each provision SDK a view derives from them numbered as it is made, and each push told by that number: the
// lease's own is made when the lease opens, a create child's when its scope does.
function numberedBases() {
  const derived = { count: 0 };
  const pushes = [];
  const bases = async (input, client) => {
    const real = await makeBuildBases(input, client);
    const base = real.provisionSdk;
    const provisionSdk = Object.create(base, { withTransport: { value: (...args) => {
      const sdk = Reflect.apply(base.withTransport, base, args);
      const n = derived.count++;
      return Object.create(sdk, { pushArtifact: { value: (...a) => { pushes.push(n); return Reflect.apply(sdk.pushArtifact, sdk, a); } } });
    } } });
    return Object.freeze({ ...real, provisionSdk });
  };
  return { bases, derived, pushes };
}

// The run's publication barrier, each pin it is asked to place counted.
function countedBarrier() {
  const real = createPublicationBarrier();
  const asks = { pinCreate: 0 };
  const barrier = Object.create(real);
  barrier.pinCreate = (...args) => { asks.pinCreate += 1; return real.pinCreate(...args); };
  return { barrier, asks };
}


test('a view create through the lease\'s port: its draft is read before its body is worked out, pinned, and pushed once through its own child\'s provision SDK; every step out of order, of another row, again or after the create is refused unsent', async () => {
  const { readers, log } = loggedReaders();
  const numbered = numberedBases();
  const { barrier, asks } = countedBarrier();
  const r = await secureBuildRoot({ readers, bases: numbered.bases, barrier });
  try {
    r.built.latchBindingGroups({ store: STORE });
    const outcomes = {};
    let kept;
    let before;
    await r.built.withAttempt('attempt', async (lease) => {
      const artifact = await lease.provisionSdk.createArtifact('view', DEFS.view);
      before = numbered.derived.count;
      const answer = await r.inputs[0].runCreate({ kind: 'view', key: 'items', id: VIEW }, async (face) => {
        kept = face;
        assert.ok(Object.isFrozen(face));
        assert.deepEqual(Reflect.ownKeys(face), ['materialised', 'pushArtifact']);
        const early = await failure(face.pushArtifact('view', VIEW));
        outcomes.early = [early.code, early[SENT_NOTHING]];
        outcomes.otherKind = await codeOf(face.materialised({ kind: 'chart', id: VIEW, artifact }));
        outcomes.otherRow = await codeOf(face.materialised({ kind: 'view', id: CHART, artifact }));
        const pinning = face.materialised({ kind: 'view', id: VIEW.toUpperCase(), artifact });
        outcomes.whilePinning = await codeOf(face.pushArtifact('view', VIEW));
        outcomes.again = await codeOf(face.materialised({ kind: 'view', id: VIEW, artifact }));
        await pinning;
        outcomes.pushOtherRow = await codeOf(face.pushArtifact('view', CHART));
        outcomes.pushOtherKind = await codeOf(face.pushArtifact('chart', VIEW));
        const pushed = await face.pushArtifact('view', VIEW);
        outcomes.second = await codeOf(face.pushArtifact('view', VIEW));
        return { pushed };
      });
      outcomes.answer = answer.pushed.id;
      outcomes.keptPush = await codeOf(kept.pushArtifact('view', VIEW));
      outcomes.keptPin = await codeOf(kept.materialised({ kind: 'view', id: VIEW, artifact }));
      outcomes.reentered = await codeOf(r.inputs[0].runCreate({ kind: 'view', key: 'items', id: VIEW }, async () => { outcomes.reran = true; }));
    });
    assert.deepEqual(outcomes, {
      early: [REFUSED, { sentBefore: 0 }], otherKind: REFUSED, otherRow: REFUSED, whilePinning: REFUSED, again: REFUSED,
      pushOtherRow: REFUSED, pushOtherKind: REFUSED, second: REFUSED, answer: VIEW, keptPush: REFUSED, keptPin: REFUSED, reentered: REFUSED,
    }, 'only the one pin and the one push it armed went through');
    assert.deepEqual(log, ['draft view', 'dry view'], 'the local draft is read before its body is worked out, once');
    assert.equal(asks.pinCreate, 1, 'one pin, on the write root\'s barrier');
    const posts = r.posts();
    assert.equal(posts.length, 1, 'one create reached the socket');
    assert.match(posts[0].path, /^\/api\/data\/v9\.\d\/savedqueries\b/);
    assert.equal(bodyOf(posts[0]).savedqueryid, VIEW, 'at the reserved row: no id was minted');
    assert.equal(posts[0].headers['mscrm.solutionuniquename'], undefined, 'with the provision SDK\'s headers: no solution header');
    assert.equal(numbered.pushes.length, 1);
    assert.ok(numbered.pushes[0] >= before, 'pushed through an SDK derived for the create\'s own scope, not the lease\'s');
  } finally { await r.close(); }
});

test('a changed draft is refused create-local-draft-changed before its body is worked out, and its push is refused: nothing reaches the socket', async () => {
  const { readers, log } = loggedReaders();
  const r = await secureBuildRoot({ readers });
  try {
    r.built.latchBindingGroups({ store: STORE });
    const outcomes = [];
    await r.built.withAttempt('attempt', async (lease) => {
      const artifact = await lease.provisionSdk.createArtifact('view', DEFS.view);
      await r.inputs[0].runCreate({ kind: 'view', key: 'items', id: VIEW }, async (face) => {
        outcomes.push(await codeOf(face.materialised({ kind: 'view', id: VIEW, artifact: { ...artifact, name: 'Altered' } })));
        outcomes.push(await codeOf(face.pushArtifact('view', VIEW)));
        outcomes.push(await codeOf(face.materialised({ kind: 'view', id: VIEW, artifact })));
      });
    });
    assert.deepEqual(outcomes, ['create-local-draft-changed', REFUSED, REFUSED], 'a pin that failed arms nothing and is not retried');
    assert.deepEqual(log, ['draft view'], 'no body was worked out');
    assert.deepEqual(r.seen, [], 'nothing was sent, not even the body\'s metadata read');
  } finally { await r.close(); }
});

test('a sibling create whose pin is lost leaves another create\'s pin in force: the altered body never arrives, the declared one is pushed, the sibling\'s push is refused', async () => {
  const r = await secureBuildRoot();
  try {
    r.built.latchBindingGroups({ store: STORE });
    const pinned = deferred();
    const lost = deferred();
    const outcomes = {};
    await r.built.withAttempt('attempt', async (lease) => {
      const view = await lease.provisionSdk.createArtifact('view', DEFS.view);
      const chart = await lease.provisionSdk.createArtifact('chart', DEFS.chart);
      const port = r.inputs[0].runCreate;
      await Promise.all([
        port({ kind: 'view', key: 'items', id: VIEW }, async (face) => {
          await face.materialised({ kind: 'view', id: VIEW, artifact: view });
          pinned.resolve();
          await lost.promise;
          outcomes.altered = await control(lease, 'view', { savedqueryid: VIEW, name: 'Altered' });
          outcomes.pushed = (await face.pushArtifact('view', VIEW)).id;
        }),
        port({ kind: 'chart', key: 'by-kind', id: CHART }, async (face) => {
          await pinned.promise;
          outcomes.chartPin = await codeOf(face.materialised({ kind: 'chart', id: CHART, artifact: { ...chart, name: 'Altered' } }));
          outcomes.chartPush = await codeOf(face.pushArtifact('chart', CHART));
          lost.resolve();
        }),
      ]);
    });
    assert.deepEqual(outcomes, { chartPin: 'create-local-draft-changed', chartPush: REFUSED, altered: 409, pushed: VIEW });
    const posts = r.posts();
    assert.equal(posts.length, 1, 'only the declared view reached the socket');
    assert.equal(bodyOf(posts[0]).savedqueryid, VIEW);
    assert.equal(bodyOf(posts[0]).name, 'Declared Items');
  } finally { await r.close(); }
});

test('with no latched store a create is refused protected-store-missing before its target is read or its work called, whatever the build\'s eligibility: no draft check, no body, no pin, nothing sent; a lease that is not ready is refused first', async () => {
  for (const managed of [true, false]) {
    const { readers, log } = loggedReaders();
    const { barrier, asks } = countedBarrier();
    const r = await secureBuildRoot({ managed, readers, barrier });
    try {
      const traps = [];
      const target = new Proxy({ kind: 'view', key: 'items', id: VIEW }, Object.fromEntries(['get', 'has', 'ownKeys', 'getOwnPropertyDescriptor', 'getPrototypeOf'].map((trap) => [trap, (...args) => { traps.push(trap); return Reflect[trap](...args); }])));
      const calls = { work: 0 };
      let port;
      let code;
      await r.built.withAttempt('attempt', async (lease) => {
        await lease.provisionSdk.createArtifact('view', DEFS.view);
        port = r.inputs[0].runCreate;
        code = await codeOf(port(target, async () => { calls.work += 1; }));
      });
      assert.equal(code, TERMINAL_CODES.STORE_MISSING, `managed: ${managed}`);
      // After its lease, with still no store: refused as not ready, the lease checked before the store.
      assert.equal(await codeOf(port(target, async () => { calls.work += 1; })), TERMINAL_CODES.LEASE);
      // After its lease: refused as not ready, before the store or the target.
      r.built.latchBindingGroups({ store: STORE });
      assert.equal(await codeOf(port(target, async () => { calls.work += 1; })), TERMINAL_CODES.LEASE);
      assert.deepEqual({ traps, calls, log, pins: asks.pinCreate, seen: r.seen }, { traps: [], calls: { work: 0 }, log: [], pins: 0, seen: [] });
    } finally { await r.close(); }
  }
});

// The real reconcilers' call (engine/managed/view-reconcile.js and engine/managed/chart-reconcile.js createOnPort) on the port the production
// managed maker made: the context's `managedPort` holds that port's `creates` alone, and its `creates` is a pass-through port that
// hands each create its reserved row and reads the push's outcome as the outer stable composite would (that composite, which
// interprets the outcome, is the build's own: this port only runs the pin and the push).
const { applyViewReconcile } = require('../../../../../../plugins/model-apps/engine/managed/view-reconcile.js');
const { applyChartReconcile } = require('../../../../../../plugins/model-apps/engine/managed/chart-reconcile.js');
const withoutId = ({ id, ...rest }) => rest;
const PLANS = Object.freeze({
  view: { action: 'create', refused: [], unknown: [], key: 'items', intent: { entity: 'contoso_item', name: DEFS.view.name }, createArtifact: withoutId(DEFS.view) },
  chart: { action: 'create', refused: [], unknown: [], key: 'by-kind', intent: { entity: 'contoso_item', name: DEFS.chart.name }, createArtifact: withoutId(DEFS.chart) },
});
const passThrough = Object.freeze({
  run: async (request, execute) => {
    const id = DEFS[request.kind].id;
    const out = await execute({ id, childIds: {} });
    return { outcome: out.outcome === 'saved' ? 'created' : out.outcome, id, childIds: {} };
  },
});
const reconcile = (kind, sdk, M) => (kind === 'view' ? applyViewReconcile : applyChartReconcile)(PLANS[kind], { sdk }, { creates: passThrough, managedPort: { creates: M.creates } });
const ownMembers = (fn) => Reflect.ownKeys(fn).filter((k) => k !== 'length' && k !== 'name');

test('through the real reconcilers on the production maker\'s port: the maker is handed the lease\'s checked set and its creation port and nothing else (no dry create, SDK or opener), and a view and a chart are each pinned and pushed once at their reserved rows', async () => {
  const { readers, log } = loggedReaders();
  const r = await secureBuildRoot({ managed: false, readers });
  try {
    r.built.latchBindingGroups({ store: STORE });
    const out = {};
    await r.built.withAttempt('attempt', async (lease) => {
      const [input] = r.inputs;
      const [M] = r.ports;
      assert.ok(Object.isFrozen(input));
      assert.deepEqual(Reflect.ownKeys(input), ['runSet', 'runCreate']);
      for (const name of ['runSet', 'runCreate']) assert.deepEqual(ownMembers(input[name]), [], `its ${name} carries nothing of its own`);
      assert.ok(Object.isFrozen(M) && Object.isFrozen(M.creates));
      assert.deepEqual([Reflect.ownKeys(M), Reflect.ownKeys(M.creates)], [['set', 'creates'], ['run']]);
      assert.deepEqual([M.set === input.runSet, M.creates.run === input.runCreate], [true, true], 'the port is the input, projected');
      for (const kind of ['view', 'chart']) out[kind] = await reconcile(kind, lease.provisionSdk, M);
    });
    for (const kind of ['view', 'chart']) {
      assert.deepEqual(out[kind].saved.map((x) => [x.kind, x.id, x.created]), [[kind, DEFS[kind].id, true]], JSON.stringify(out[kind]));
      assert.deepEqual(out[kind].refused, []);
    }
    assert.deepEqual(log, ['draft view', 'dry view', 'draft chart', 'dry chart'], 'each draft is read before its body is worked out');
    const posts = r.posts();
    assert.deepEqual(posts.map((p) => [p.path.split('?')[0].replace(/^\/api\/data\/v9\.\d\//, ''), Object.values(bodyOf(p)).includes(p.path.includes('visualization') ? CHART : VIEW)]), [['savedqueries', true], ['savedqueryvisualizations', true]]);
    assert.ok(posts.every((p) => p.headers['mscrm.solutionuniquename'] === undefined), 'pushed through the provision SDK');
  } finally { await r.close(); }
});

test('a create whose answer is lost after its one push stays unknown through the real reconciler, and the port answers the push\'s own failure, never a refusal: no second create is sent', async () => {
  const r = await secureBuildRoot({ answer: (request) => (request.method === 'POST' ? { drop: true } : null) });
  try {
    r.built.latchBindingGroups({ store: STORE });
    let out;
    let thrown;
    await r.built.withAttempt('attempt', async (lease) => {
      const [M] = r.ports;
      out = await reconcile('view', lease.provisionSdk, M);
      const artifact = await lease.provisionSdk.createArtifact('chart', DEFS.chart);
      thrown = await failure(M.creates.run({ kind: 'chart', key: 'by-kind', id: CHART }, async (face) => {
        await face.materialised({ kind: 'chart', id: CHART, artifact });
        return face.pushArtifact('chart', CHART);
      }));
    });
    assert.deepEqual(out.saved, []);
    assert.deepEqual([out.refused, out.unknown.map((u) => u.code)], [[], ['view-write-unknown']], 'unknown, never created or refused');
    assert.ok(thrown instanceof Error, 'the push failed');
    assert.notEqual(thrown.code, REFUSED);
    assert.equal(thrown[SENT_NOTHING], undefined, 'and is not marked as sent nothing');
    assert.notEqual(thrown.preSend, true);
    assert.deepEqual(r.posts().map((p) => p.path.split('?')[0].replace(/^\/api\/data\/v9\.\d\//, '')), ['savedqueries', 'savedqueryvisualizations'], 'one create each, never sent again');
  } finally { await r.close(); }
});

test('a create of the same row started again from inside its own work is refused unsent before its work runs: the row is reserved before the first create\'s work is called, and one create is sent', async () => {
  const r = await secureBuildRoot();
  try {
    r.built.latchBindingGroups({ store: STORE });
    const inner = { ran: 0 };
    let refusal;
    let pushed;
    await r.built.withAttempt('attempt', async (lease) => {
      const artifact = await lease.provisionSdk.createArtifact('view', DEFS.view);
      const port = r.inputs[0].runCreate;
      pushed = await port({ kind: 'view', key: 'items', id: VIEW }, async (face) => {
        await face.materialised({ kind: 'view', id: VIEW, artifact });
        // The same row, under another key and spelled in upper case: still the one reserved row.
        refusal = await failure(port({ kind: 'view', key: 'again', id: VIEW.toUpperCase() }, async (again) => {
          inner.ran += 1;
          await again.materialised({ kind: 'view', id: VIEW, artifact });
          return again.pushArtifact('view', VIEW);
        }));
        return face.pushArtifact('view', VIEW);
      });
    });
    assert.deepEqual(refusal ? [refusal.code, refusal[SENT_NOTHING], inner.ran] : ['went through', inner.ran], [REFUSED, { sentBefore: 0 }, 0], 'refused before its work was called');
    assert.equal(pushed.id, VIEW);
    assert.equal(r.posts().length, 1, 'one create reached the socket');
  } finally { await r.close(); }
});

test('work a create leaves in flight is drained before the create ends: a push its work did not await keeps its child and its answer, and a pin it did not await settles before the create ends, after which its push is refused unsent', async () => {
  const arrived = deferred();
  const gate = deferred();
  const r = await secureBuildRoot({ answer: (request) => (request.method === 'POST' && /savedqueries/.test(request.path) ? (arrived.resolve(), gate.promise.then(() => null)) : null) });
  try {
    r.built.latchBindingGroups({ store: STORE });
    const order = [];
    let pushed;
    let value;
    await r.built.withAttempt('attempt', async (lease) => {
      const artifact = await lease.provisionSdk.createArtifact('view', DEFS.view);
      const creating = r.inputs[0].runCreate({ kind: 'view', key: 'items', id: VIEW }, async (face) => {
        await face.materialised({ kind: 'view', id: VIEW, artifact });
        pushed = face.pushArtifact('view', VIEW);
        pushed.then(() => order.push('push answered'), () => order.push('push failed'));
        return 'returned';
      }).then((v) => { order.push('create ended'); return v; });
      // The POST is at the socket and its answer held: the create, whose work has returned, has not ended. (A create that ends
      // first is told by the order below rather than left waiting.)
      await Promise.race([arrived.promise, creating]);
      await new Promise((resolve) => { setTimeout(resolve, 100); });
      order.push('answer released');
      gate.resolve();
      value = await creating;
    });
    assert.deepEqual(order, ['answer released', 'push answered', 'create ended'], 'the create ended only once its push was answered');
    assert.equal(value, 'returned', 'with its work\'s own answer');
    assert.equal((await pushed).id, VIEW, 'and the push its answer: its child was not closed under it');
    assert.equal(r.posts().length, 1);

    const pinOrder = [];
    let kept;
    let pinning;
    await r.built.withAttempt('attempt', async (lease) => {
      const artifact = await lease.provisionSdk.createArtifact('chart', DEFS.chart);
      await r.inputs[1].runCreate({ kind: 'chart', key: 'by-kind', id: CHART }, async (face) => {
        kept = face;
        pinning = face.materialised({ kind: 'chart', id: CHART, artifact });
        pinning.then(() => pinOrder.push('pin settled'), () => pinOrder.push('pin failed'));
        return 'returned';
      });
      pinOrder.push('create ended');
      await pinning;
      pinOrder.push(await codeOf(kept.pushArtifact('chart', CHART)));
    });
    assert.deepEqual(pinOrder, ['pin settled', 'create ended', REFUSED], 'the pin was drained, and its create, once ended, pushes nothing');
    assert.equal(r.posts().length, 1, 'nothing was sent after the drain');
  } finally { await r.close(); }
});

test('a target that is not a view or chart row with a key is refused unsent before its work runs, a child is opened or anything of the draft is read: an id that is no GUID, an empty or missing key, an accessor key or id (never run, not even after the lease and store checks); an upper-case GUID is the row', async () => {
  const { readers, log } = loggedReaders();
  const numbered = numberedBases();
  const { barrier, asks } = countedBarrier();
  const r = await secureBuildRoot({ readers, bases: numbered.bases, barrier });
  try {
    const gets = [];
    const accessor = (name, value) => Object.defineProperty({ kind: 'view', key: 'items', id: VIEW }, name, { get: () => { gets.push(name); return value; }, enumerable: true });
    const targets = {
      'no GUID': { kind: 'view', key: 'items', id: 'not-a-row' },
      'empty key': { kind: 'view', key: '', id: VIEW },
      'missing key': { kind: 'view', id: VIEW },
      'accessor key': accessor('key', 'items'),
      'accessor id': accessor('id', VIEW),
    };
    const calls = { work: 0 };
    const outcomes = {};
    let children;
    let refusedCost;
    let upper;
    await r.built.withAttempt('attempt', async (lease) => {
      const artifact = await lease.provisionSdk.createArtifact('view', DEFS.view);
      const port = r.inputs[0].runCreate;
      children = numbered.derived.count;
      for (const [name, target] of Object.entries(targets)) outcomes[`${name}, no store`] = await codeOf(port(target, async () => { calls.work += 1; }));
      r.built.latchBindingGroups({ store: STORE });
      for (const [name, target] of Object.entries(targets)) {
        const e = await failure(port(target, async () => { calls.work += 1; }));
        outcomes[name] = e ? [e.code, e[SENT_NOTHING]] : 'went through';
      }
      children = numbered.derived.count - children;
      refusedCost = { log: [...log], pins: asks.pinCreate, seen: [...r.seen] };
      upper = await port({ kind: 'view', key: 'items', id: VIEW.toUpperCase() }, async (face) => {
        await face.materialised({ kind: 'view', id: VIEW, artifact });
        return face.pushArtifact('view', VIEW.toUpperCase());
      });
    });
    const unsent = [REFUSED, { sentBefore: 0 }];
    assert.deepEqual(outcomes, {
      ...Object.fromEntries(Object.keys(targets).map((name) => [`${name}, no store`, TERMINAL_CODES.STORE_MISSING])),
      ...Object.fromEntries(Object.keys(targets).map((name) => [name, unsent])),
    });
    assert.deepEqual({ work: calls.work, gets, children, ...refusedCost }, { work: 0, gets: [], children: 0, log: [], pins: 0, seen: [] }, 'nothing was called, read, opened, pinned or sent');
    assert.equal(upper.id, VIEW, 'an upper-case GUID names the row');
    assert.equal(r.posts().length, 1);
  } finally { await r.close(); }
});

test('each lease\'s create pin is made once, when the lease is, and arms its run hook once, at its first create: two creates on each of two leases make one pin and one hook per lease, and a lease opened costs nothing more', async () => {
  const r = await secureBuildRoot();
  try {
    r.built.latchBindingGroups({ store: STORE });
    const counts = [];
    for (const [n, kind] of [[0, 'view'], [1, 'chart']]) {
      const first = openers.length;
      await r.built.withAttempt('attempt', async (lease) => {
        const minted = openers.slice(first).map((c) => ({ ...c }));
        const created = [];
        for (const key of ['first', 'second']) {
          const id = key === 'first' ? DEFS[kind].id : (kind === 'view' ? CHART.replace(/c/g, 'b') : VIEW.replace(/a/g, 'd'));
          const artifact = await lease.provisionSdk.createArtifact(kind, { ...DEFS[kind], id, name: `${DEFS[kind].name} ${key}` });
          created.push(await r.inputs[n].runCreate({ kind, key, id }, async (face) => {
            await face.materialised({ kind, id, artifact });
            return face.pushArtifact(kind, id);
          }).then((x) => x.id, (e) => e.code));
        }
        counts.push({ minted, created, after: openers.slice(first).map((c) => ({ ...c })) });
      });
    }
    assert.deepEqual(counts.map((c) => c.minted), [[{ pinFor: 1, hooks: 0 }], [{ pinFor: 1, hooks: 0 }]], 'each lease made its one pin as it opened, and armed nothing');
    assert.deepEqual(counts.map((c) => c.after), [[{ pinFor: 1, hooks: 1 }], [{ pinFor: 1, hooks: 1 }]], 'two creates on a lease made no second pin and armed one hook');
    assert.deepEqual(counts.map((c) => c.created), [[VIEW, CHART.replace(/c/g, 'b')], [CHART, VIEW.replace(/a/g, 'd')]], 'each create went through');
    assert.equal(r.posts().length, 4);
  } finally { await r.close(); }
});

test('a refused step its work never awaited is no unhandled rejection: the create ends with its work\'s answer, and the refusal is still its caller\'s to see', async () => {
  const r = await secureBuildRoot();
  const unhandled = [];
  const note = (reason) => { unhandled.push(reason && reason.code); };
  process.on('unhandledRejection', note);
  try {
    r.built.latchBindingGroups({ store: STORE });
    let ignored;
    let value;
    await r.built.withAttempt('attempt', async () => {
      value = await r.inputs[0].runCreate({ kind: 'view', key: 'items', id: VIEW }, async (face) => {
        ignored = face.pushArtifact('view', VIEW);
        await new Promise((resolve) => { setImmediate(resolve); });
        return 'returned';
      });
    });
    await new Promise((resolve) => { setImmediate(resolve); });
    assert.deepEqual(unhandled, [], 'no unhandled rejection');
    assert.equal(value, 'returned');
    assert.equal(await codeOf(ignored), REFUSED, 'the refusal is still there for its caller');
    assert.deepEqual(r.posts(), []);
  } finally { process.off('unhandledRejection', note); await r.close(); }
});

test('the SDK\'s retry of the one push stays in its create\'s scope and pin: a service protection refusal then the create\'s answer, two POSTs of the declared body, one create; its pins are released once it ends', async () => {
  let refusedOnce = false;
  // The one answer a write is sent again after: a service protection 429 (0x80072322, too many requests) that asks for a wait, which
  // the service gives before it runs the request. A deadlock victim's 500 and a 503 are handed back after one send: neither is a
  // retry vehicle for a create.
  const r = await secureBuildRoot({ answer: (request) => {
    if (request.method !== 'POST' || !/savedqueries/.test(request.path) || refusedOnce) return null;
    refusedOnce = true;
    return { status: 429, headers: { 'retry-after': '1' }, body: { error: { code: '0x80072322', message: 'Number of requests exceeded the limit of 6000 over time window of 300 seconds.' } } };
  } });
  try {
    r.built.latchBindingGroups({ store: STORE });
    let pushed;
    let altered;
    await r.built.withAttempt('attempt', async (lease) => {
      const artifact = await lease.provisionSdk.createArtifact('view', DEFS.view);
      pushed = await r.inputs[0].runCreate({ kind: 'view', key: 'items', id: VIEW }, async (face) => {
        await face.materialised({ kind: 'view', id: VIEW, artifact });
        return face.pushArtifact('view', VIEW);
      });
      altered = await control(lease, 'view', { savedqueryid: VIEW, name: 'Altered' });
    });
    assert.equal(pushed.id, VIEW, 'one create, at the reserved row');
    const posts = r.posts().map((p) => [p.path.split('?')[0].replace(/^\/api\/data\/v9\.\d\//, ''), bodyOf(p).savedqueryid, bodyOf(p).name]);
    assert.deepEqual(posts.slice(0, 2), [['savedqueries', VIEW, 'Declared Items'], ['savedqueries', VIEW, 'Declared Items']], 'the push and its retry, both of the declared body');
    assert.equal(altered, 204, 'its pins were released once the create ended');
  } finally { await r.close(); }
});
