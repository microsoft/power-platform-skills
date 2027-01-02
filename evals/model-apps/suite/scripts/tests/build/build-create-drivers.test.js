'use strict'; // @test area=build layer=unit kind=behaviour
// The create drivers of the build root (scripts/host/build-create-drivers.js) under the terminal authority
// (engine/gates/build-ports.js `createTerminalAuthority`): every create the authority runs is one operation, minted when it is
// called (engine/gates/build-operations.js), with its own snapshot of the descriptor, its fixed parent and the one continuation
// it was paired with. A driver acts only for the operation it is handed together with that operation's own continuation; an
// exchanged, re-entered or retained pair is refused unsent and spends nothing. The plain driver runs the selected plain creation
// port once (the default route's pass-through port), which alone allocates the ids, and pushes through a real write root.

const test = require('node:test');
const assert = require('node:assert/strict');
const { createTerminalAuthority, TERMINAL_CODES } = require('../../../../../../plugins/model-apps/engine/gates/build-ports.js');
const { mintOperation, enterOperation, leaseParent, isLeaseParent } = require('../../../../../../plugins/model-apps/engine/gates/build-operations.js');
const { createTerminalOpener } = require('../../../../../../plugins/model-apps/engine/build/apply-lease-ports.js');
const { createCreateDrivers, createConfigurationOpener, createSetDrivers } = require('../../../../../../plugins/model-apps/scripts/host/build-create-drivers.js');
const { sealCheckedRun } = require('../../../../../../plugins/model-apps/scripts/host/managed-checked-run.js');
const { sealOperationSeam } = require('../../../../../../plugins/model-apps/scripts/host/configuration-protected-sets.js');
const { createPassthroughCreates } = require('../../../../../../plugins/model-apps/scripts/host/creates-passthrough.js');
const { evidencedRoot, serve } = require('../helpers/write-root-probe.js');
const { signal, arrives } = require('../helpers/arrival.js');

const TOKEN = 'eyJ0eXAiOiJKV1QiLCJhbGciOiJSUzI1NiJ9.build-create-drivers';
const sources = () => ({ dataverse: { audience: 'dataverse', getToken: () => TOKEN } });
const failure = (p) => Promise.resolve(p).then(() => null, (e) => e);
const codeOf = (p) => failure(p).then((e) => (e && e.code) || (e && e.message) || e);
const never = () => { throw new Error('not reached in these tests'); };
const GATE_REFUSAL = Symbol.for('power-platform-skills.gate-refusal');

async function org() {
  const server = await serve((s) => (s.method === 'POST' ? { status: 204, headers: { 'odata-entityid': `${server.origin}${s.path}(1)` } } : { status: 200, body: { value: [] } }));
  const posts = (name) => server.seen.filter((s) => s.method === 'POST' && s.path.endsWith(`/${name}`)).map((s) => JSON.parse(s.body.toString()));
  return Object.assign(server, { url: (name) => `${server.origin}/api/data/v9.2/${name}`, posts });
}

// A lease over a real root whose plain driver is the production one over a counting pass-through port. `handed` records what
// the authority hands the driver; `drive` decides when (and with what) the production driver is called.
function compose(server, { managed = false, store = null } = {}) {
  const root = evidencedRoot(server.origin, sources());
  root.connect('dataverse');
  const top = root.views();
  let n = 0;
  const runs = [];
  const port = createPassthroughCreates({ newId: () => `id-${(n += 1)}` });
  const creates = { run: (desc, execute) => { runs.push(desc); return port.run(desc, execute); } };
  const drivers = createCreateDrivers({ creates });
  const handed = [];
  const pushes = [];
  const lease = {
    live: true,
    ready: () => lease.live,
    store: () => store,
    managed,
    context: { claimValue: never },
    valueSet: never,
    open: never,
    drive: (op, enter) => drivers.plainDriver(op, enter),
    plainDriver: (op, enter) => { handed.push({ op, enter }); return lease.drive(op, enter); },
    openManagedSet: (op, _args, inner) => { handed.push({ op, set: true }); return inner(lease.child); },
    protectedDriver: (op, openSet, enter) => { handed.push({ op, openSet, enter }); return lease.protect(op, openSet, enter); },
    protect: (_op, openSet, enter) => openSet({ artifact: { kind: 'customApi', id: 'p-1' } }, (g) => enter({ id: 'p-1', childIds: {} }, g)),
    child: Object.freeze({ child: 'the set child' }),
    push: (kind, id, parent) => { pushes.push({ kind, id, parent }); return top.withScope(root.run.configurationWrite(), (cv) => cv.dataverse.post(server.url(`contoso_${kind}`), { id })); },
  };
  const authority = createTerminalAuthority({ postValue: never, deleteCode: 'unused' });
  return { lease, drivers, runs, handed, pushes, port: () => authority.port(lease) };
}

test('two same-row creates in different parent lineages: exchanged, re-entered and retained continuations are refused unsent with both unspent; each genuine pair then creates once with the ids its port allocated', async () => {
  const server = await org();
  try {
    const { lease, drivers, runs, handed, pushes, port: mk } = compose(server);
    const port = mk();
    const both = signal();
    const release = signal();
    lease.drive = async (op, enter) => {
      if (handed.length === 2) both.arrive();
      await release.arrived;
      return drivers.plainDriver(op, enter);
    };
    const worked = [];
    const work = (name) => async (ids, grant, writer) => { worked.push([name, ids.id, grant]); await writer.push(); return `${name}-done`; };
    const descA = { kind: 'customApi', key: 'row', identity: { parentId: 'P1' }, childKeys: ['c'] };
    const descB = { kind: 'customApi', key: 'row', identity: { parentId: 'P2' }, childKeys: ['c'] };
    const runA = port.creates.run(descA, work('A'));
    const runB = port.creates.run(descB, work('B'));
    await arrives(both.arrived, Promise.all([runA, runB]), 'both creates reach their driver');
    const [a, b] = handed;
    assert.notEqual(a.op, b.op, 'same-row operations have their own identities');
    assert.equal(await codeOf(drivers.plainDriver(a.op, b.enter)), TERMINAL_CODES.REFUSED);
    assert.equal(await codeOf(drivers.plainDriver(b.op, a.enter)), TERMINAL_CODES.REFUSED);
    assert.equal(await codeOf(drivers.plainDriver({ ...a.op }, a.enter)), TERMINAL_CODES.REFUSED, 'a copied operation is not the operation');
    assert.deepEqual([runs.length, worked.length, pushes.length], [0, 0, 0], 'nothing was run, entered or pushed');
    release.arrive();
    const [outA, outB] = await Promise.all([runA, runB]);
    assert.equal(await codeOf(drivers.plainDriver(a.op, a.enter)), TERMINAL_CODES.REFUSED, 'an ended operation is not entered again');
    assert.equal(await codeOf(a.enter({ id: 'id-1', childIds: {} }, undefined)), TERMINAL_CODES.REFUSED, 'a retained continuation does not run after its create');
    assert.deepEqual(runs, [descA, descB], 'the port saw each operation\'s own descriptor');
    assert.ok(runs.every((d, i) => d !== [descA, descB][i] && Object.isFrozen(d) && Object.isFrozen(d.identity) && Object.isFrozen(d.childKeys)), 'an owned, frozen snapshot');
    assert.deepEqual(worked, [['A', 'id-1', undefined], ['B', 'id-3', undefined]]);
    assert.deepEqual(outA.result, { outcome: 'created', id: 'id-1', childIds: { c: 'id-2' }, ids: { id: 'id-1', childIds: { c: 'id-2' } }, result: 'A-done' });
    assert.deepEqual(outB.result, { outcome: 'created', id: 'id-3', childIds: { c: 'id-4' }, ids: { id: 'id-3', childIds: { c: 'id-4' } }, result: 'B-done' });
    assert.deepEqual([outA.settled, outB.settled], ['done', 'done']);
    assert.deepEqual(pushes.map((p) => [p.id, isLeaseParent(p.parent, lease.ready)]), [['id-1', true], ['id-3', true]], 'each pushed once under its fixed parent');
    assert.deepEqual(server.posts('contoso_customApi'), [{ id: 'id-1' }, { id: 'id-3' }]);
  } finally {
    await server.close();
  }
});

test('an operation is entered once: a driver re-entered while it runs, and a continuation called twice, are refused unsent', async () => {
  const server = await org();
  try {
    const { lease, drivers, runs, port: mk } = compose(server);
    const inside = [];
    lease.drive = (op, enter) => drivers.plainDriver(op, async (ids, g) => {
      inside.push(await codeOf(drivers.plainDriver(op, enter)));
      const first = await enter(ids, g);
      inside.push(await codeOf(enter(ids, g)));
      return first;
    });
    // The wrapper above is not the operation's own continuation, so the production driver refuses it before running the port.
    assert.equal(await codeOf(mk().creates.run({ kind: 'customApi', key: 'k' }, () => 'never')), TERMINAL_CODES.REFUSED);
    assert.deepEqual([runs.length, inside.length], [0, 0]);
    const twice = [];
    const doubled = { run: async (desc, execute) => { const first = await execute({ id: 'x-1', childIds: {} }); twice.push(await codeOf(execute({ id: 'x-2', childIds: {} }))); return first; } };
    const again = createCreateDrivers({ creates: doubled });
    const reentered = [];
    lease.drive = async (op, enter) => {
      const running = again.plainDriver(op, enter);
      reentered.push(await codeOf(again.plainDriver(op, enter)));
      const out = await running;
      reentered.push(await codeOf(again.plainDriver(op, enter)));
      return out;
    };
    let ran = 0;
    const out = await mk().creates.run({ kind: 'customApi', key: 'k' }, async () => { ran += 1; return 'ok'; });
    assert.deepEqual([out.result, ran, twice, reentered], ['ok', 1, [TERMINAL_CODES.REFUSED], [TERMINAL_CODES.REFUSED, TERMINAL_CODES.REFUSED]]);
  } finally {
    await server.close();
  }
});

test('an operation lives only as long as its create and its lease: a driver entered, or a continuation run, after either ended is refused unsent', async () => {
  const server = await org();
  try {
    const { lease, drivers, runs, handed, port: mk } = compose(server);
    let ran = 0;
    lease.drive = () => Promise.resolve('not driven');
    const out = await mk().creates.run({ kind: 'customApi', key: 'k' }, () => { ran += 1; });
    assert.equal(out.result, 'not driven');
    const [{ op, enter }] = handed;
    assert.equal(await codeOf(enter({ id: 'x-1', childIds: {} }, undefined)), TERMINAL_CODES.REFUSED, 'a continuation never run is not run after its create');
    assert.equal(await codeOf(drivers.plainDriver(op, enter)), TERMINAL_CODES.REFUSED, 'an operation never entered is not entered after its create');
    lease.drive = async (live, paired) => {
      lease.live = false;
      const codes = [await codeOf(drivers.plainDriver(live, paired)), await codeOf(paired({ id: 'x-2', childIds: {} }, undefined))];
      lease.live = true;
      return codes;
    };
    const ended = await mk().creates.run({ kind: 'customApi', key: 'k' }, () => { ran += 1; });
    assert.deepEqual(ended.result, [TERMINAL_CODES.LEASE, TERMINAL_CODES.REFUSED]);
    assert.deepEqual([ran, runs.length], [0, 0]);
  } finally {
    await server.close();
  }
});

test('the descriptor\'s own data fields are read once, into the operation\'s snapshot: a later change by the caller is not seen; a getter (never run), a nested function, a value that is not plain data, a cycle, nesting past the bound or a Proxy trap that throws is refused typed and unsent before the driver; a Proxy is read once, through its traps, into an owned copy', async () => {
  const server = await org();
  try {
    const { lease, runs, handed, port: mk } = compose(server);
    const identity = { parentId: 'P1', name: 'n' };
    const desc = { kind: 'customApi', key: 'row', identity, childKeys: ['c'] };
    const out = await mk().creates.run(desc, async (ids, g, writer) => { identity.name = 'changed'; desc.childKeys.push('d'); await writer.push(); return 'ok'; });
    assert.deepEqual(runs, [{ kind: 'customApi', key: 'row', identity: { parentId: 'P1', name: 'n' }, childKeys: ['c'] }]);
    assert.equal(out.result.result, 'ok');
    let ran = 0;
    const bad = [
      { get kind() { ran += 1; lease.live = false; return 'customApi'; }, key: 'k' },
      { kind: 'customApi', key: 'k', identity: { get parentId() { ran += 1; return 'P1'; } } },
      { kind: 'customApi', key: 'k', identity: { parentId: 'P1', name: () => 'n' } },
      { kind: 'customApi', key: 'k', identity: { parentId: 'P1', name: new Proxy({}, new Proxy({}, { get() { throw new Error('trap'); } })) } },
      { kind: 'customApi', key: 'k', identity: (() => { const c = { parentId: 'P1' }; c.self = c; return c; })() },
      { kind: 'customApi', key: 'k', identity: Array.from({ length: 100 }).reduce((inner) => ({ inner }), { parentId: 'P1' }) },
      { kind: 'customApi', key: 'k', identity: { parentId: 'P1', name: new Map() } },
      { kind: 'customApi', key: 'k', childKeys: [Symbol('c')] },
    ];
    const before = handed.length;
    for (const [i, d] of bad.entries()) {
      const e = await failure(mk().creates.run(d, () => 'never'));
      assert.equal(e && e.code, TERMINAL_CODES.REFUSED, `descriptor ${i}`);
      assert.deepEqual(e[GATE_REFUSAL], { sentBefore: 0 }, `descriptor ${i} is marked as having sent nothing`);
    }
    assert.equal(ran, 0, 'no getter of the caller\'s ran');
    assert.equal(lease.live, true);
    assert.deepEqual([handed.length, runs.length], [before, 1], 'the driver was not asked');
    const proxied = new Proxy({ parentId: 'P1' }, {});
    const copied = await mk().creates.run({ kind: 'customApi', key: 'p', identity: proxied }, async (ids, g, writer) => { proxied.parentId = 'P2'; await writer.push(); return 'ok'; });
    assert.equal(copied.result.result, 'ok');
    assert.deepEqual(runs[1].identity, { parentId: 'P1' }, 'the Proxy was copied once; a later change through it is not seen');
    assert.notEqual(runs[1].identity, proxied);
    assert.ok(Object.isFrozen(runs[1].identity));
  } finally {
    await server.close();
  }
});

test('plain is never chosen for a protected-eligible build: without its store the create stops; a protected operation handed to the plain driver is refused unspent and its protected create then runs, pushing under its set\'s child', async () => {
  const server = await org();
  try {
    const missing = compose(server, { managed: true, store: null });
    assert.equal(await codeOf(missing.port().creates.run({ kind: 'customApi', key: 'k' }, () => 'never')), TERMINAL_CODES.STORE_MISSING);
    assert.deepEqual([missing.runs.length, missing.handed.length], [0, 0]);
    const managed = compose(server, { managed: true, store: Object.freeze({ name: 'store' }) });
    const tried = [];
    const protect = managed.lease.protect;
    managed.lease.protect = async (op, openSet, enter) => {
      tried.push(await codeOf(managed.drivers.plainDriver(op, enter)));
      return protect(op, openSet, enter);
    };
    const out = await managed.port().creates.run({ kind: 'customApi', key: 'k' }, async (ids, g, writer) => { await writer.push(g); return ids.id; });
    assert.deepEqual([tried, managed.runs.length, out.result, out.settled], [[TERMINAL_CODES.REFUSED], 0, 'p-1', 'done']);
    const [driven, opened] = managed.handed;
    assert.equal(opened.op, driven.op, 'the managed set is opened for the same operation');
    assert.deepEqual(managed.pushes.map((p) => [p.id, p.parent]), [['p-1', managed.lease.child]], 'the protected push names the set\'s child, never the lease');
  } finally {
    await server.close();
  }
});

test('an exact edit\'s operation owns exactly its target — its own kind, key and id, never an inherited field or a getter — and is entered only by its own receiver', () => {
  const reads = { id: 0 };
  const target = Object.assign(Object.create({ extra: 'x' }), { kind: 'customApi', key: 'k', id: 'ID-1' });
  const lease = { ready: () => true };
  const { op } = mintOperation({ operation: 'exact-edit', mode: 'protected', lease, parent: lease, desc: target, alive: () => true });
  assert.deepEqual(op.desc, { kind: 'customApi', key: 'k', id: 'ID-1' });
  const inherited = mintOperation({ operation: 'exact-edit', mode: 'protected', lease, parent: lease, desc: Object.create(target), alive: () => true });
  assert.deepEqual(inherited.op.desc, {}, 'an inherited field is not the descriptor\'s own');
  const getter = { kind: 'customApi', key: 'k', get id() { reads.id += 1; return 'ID-1'; } };
  assert.throws(() => mintOperation({ operation: 'exact-edit', mode: 'protected', lease, parent: lease, desc: getter, alive: () => true }),
    (e) => e.code === TERMINAL_CODES.REFUSED && e[GATE_REFUSAL].sentBefore === 0);
  assert.equal(reads.id, 0, 'the getter was not run');
  assert.throws(() => enterOperation({ ...op }, { mode: 'protected' }), (e) => e.code === TERMINAL_CODES.REFUSED);
  assert.equal(enterOperation(op, { mode: 'protected' }), op);
  assert.throws(() => mintOperation({ operation: 'delete', mode: 'plain', lease, parent: lease, desc: target, alive: () => true }), TypeError);
});

test('an operation is known by the identity the authority minted, never by its own members: a forged one with its own enter, a copy, a wrapper or a derived object is refused before the driver does anything', async () => {
  const lease = { ready: () => true };
  const desc = { kind: 'customApi', key: 'row' };
  const { op, pair } = mintOperation({ operation: 'create', mode: 'plain', lease, parent: lease, desc, alive: () => true });
  const enter = pair('continuation', async () => 'ran');
  const runs = [];
  const drivers = createCreateDrivers({ creates: { run: (d, execute) => { runs.push(d); return execute({ id: 'id-1', childIds: {} }); } } });
  const forged = Object.freeze({ operation: 'create', mode: 'plain', parent: lease, desc, enter() { return this; } });
  for (const fake of [forged, { ...op }, new Proxy(op, {}), Object.create(op)]) {
    assert.equal(await codeOf(drivers.plainDriver(fake, enter)), TERMINAL_CODES.REFUSED);
    assert.throws(() => enterOperation(fake, { mode: 'plain', continuation: enter }), (e) => e.code === TERMINAL_CODES.REFUSED);
  }
  assert.deepEqual(runs, [], 'the creation port was never asked');
  assert.equal(await drivers.plainDriver(op, enter), 'ran', 'the minted operation, still unspent, is driven');
});

// Everything reachable from `start` through own properties (read by descriptor: no getter runs) and prototypes, short of the
// shared built-in prototypes a plain object or array has.
function reachable(start) {
  const seen = new Set();
  const walk = (v) => {
    if (v === null || (typeof v !== 'object' && typeof v !== 'function') || seen.has(v) || v === Object.prototype || v === Array.prototype) return;
    seen.add(v);
    walk(Object.getPrototypeOf(v));
    for (const key of Reflect.ownKeys(v)) {
      const d = Object.getOwnPropertyDescriptor(v, key);
      if ('value' in d) walk(d.value);
      else { walk(d.get); walk(d.set); }
    }
  };
  walk(start);
  return seen;
}

test('the operation a family-supplied member is handed reaches no store, view, run or lease: its plain parent is an opaque token with no members, the one parent the lease\'s push is handed', async () => {
  const server = await org();
  try {
    for (const managed of [false, true]) {
      const store = Object.freeze({ name: 'the latched store' });
      const { lease } = compose(server, { managed, store: managed ? store : null });
      const authority = createTerminalAuthority({ postValue: never, deleteCode: 'unused' });
      const opener = createTerminalOpener({ port: authority.port, ready: lease.ready, store: lease.store, managed, context: lease.context });
      const seenOps = [];
      const parents = [];
      const { open, openManagedSet, protectedDriver, plainDriver, push } = lease;
      const port = opener.open({
        valueSet: never, open,
        openManagedSet: (op, args, inner) => { seenOps.push(op); return openManagedSet(op, args, inner); },
        protectedDriver: (op, openSet, enter) => { seenOps.push(op); return protectedDriver(op, openSet, enter); },
        plainDriver: (op, enter) => { seenOps.push(op); return plainDriver(op, enter); },
        push: (kind, id, parent) => { parents.push(parent); return push(kind, id, parent); },
        rowSeen: never, readRow: never,
      });
      const out = await port.creates.run({ kind: 'customApi', key: 'k', childKeys: [] }, async (ids, g, writer) => { await writer.push(g); return 'ok'; });
      assert.equal(out.settled, 'done');
      assert.ok(seenOps.length > 0);
      const parent = seenOps[0].parent;
      assert.deepEqual([Reflect.ownKeys(parent), Object.getPrototypeOf(parent), Object.isFrozen(parent)], [[], null, true], 'the parent is an opaque, frozen token');
      for (const op of seenOps) {
        const all = reachable(op);
        assert.ok(![store, lease, lease.store, lease.ready, lease.open, lease.child].some((v) => all.has(v)), 'no store, liveness, lease or view is reachable from the operation');
        assert.ok(![...all].some((v) => typeof v === 'function'), 'nothing callable is reachable from the operation');
      }
      assert.deepEqual(parents, managed ? [lease.child] : [parent], managed ? 'a protected push names its set\'s child' : 'a plain push names the operation\'s token');
    }
  } finally {
    await server.close();
  }
});

test('the plain driver needs a creation port, and passes on the port\'s own error unchanged', async () => {
  for (const given of [undefined, {}, { creates: {} }, { creates: { run: 'f' } }]) {
    assert.throws(() => createCreateDrivers(given), (e) => e.code === TERMINAL_CODES.NOT_COMPOSED);
  }
  const server = await org();
  try {
    const { lease, port: mk } = compose(server);
    const boom = new Error('the port failed');
    const failing = createCreateDrivers({ creates: { run: async () => { throw boom; } } });
    lease.drive = (op, enter) => failing.plainDriver(op, enter);
    assert.equal(await failure(mk().creates.run({ kind: 'customApi', key: 'k' }, () => 'never')), boom);
  } finally {
    await server.close();
  }
});

const TARGET = '3a1702cb-1136-59c6-96b3-52696e89c8a3';
const OTHER = '4b2813dc-2247-4ad7-a7b4-63707f9ad9b4';

// A protected create driven by the production set drivers with fakes around them: a context sealed with a checked run that
// records the arguments it is handed and runs its set's callback over one child; a port sealed with a body that opens its push
// set with `artifact` and enters with `ids` (or `body(api)`, run instead); and the authority's side — the paired opener opens
// the operation's one set through the drivers (after `before(api)`), the paired continuation records the family's work.
function fakeProtected({ artifact = { kind: 'customApi', id: TARGET }, ids = { id: TARGET, childIds: {} }, childKeys = [], args = {}, body = null, before = null } = {}) {
  const log = { checked: [], froms: [], opened: 0, works: [] };
  const lease = { ready: () => true };
  const child = Object.freeze({ sdk: {} });
  const view = { withScope: (w, fn) => fn(Object.freeze({ scope: w })) };
  const run = { configurationWrite: () => 'cw', runManagedCreateSet: (from, set, fn) => { log.froms.push(from); return fn(child); } };
  const ctx = sealCheckedRun({ managedPort: {} }, async (given, executeSet, fn) => {
    log.checked.push(given);
    const value = await executeSet({}, fn);
    return { value, error: null, localError: null, facts: [], checked: true };
  });
  const port = {};
  let open = null;
  const api = {};
  sealOperationSeam(port, ctx, {
    run: (_desc, enter) => {
      if (body) return body(api);
      const opening = open;
      return opening({ label: 'create', ...args, artifact }, (g) => enter(ids, g));
    },
    update: never,
  }, (o) => { open = o; });
  const drivers = createSetDrivers({ opener: createConfigurationOpener({ run, view, ready: lease.ready }), ctx, provisionOf: (c) => c.sdk, port });
  let alive = true;
  const { op, pair } = mintOperation({ operation: 'create', mode: 'protected', lease, parent: leaseParent(lease), desc: { kind: 'customApi', key: 'k', childKeys }, alive: () => alive });
  const grant = Object.freeze(Object.create(null));
  const opener = pair('opener', async (given, send) => {
    log.opened += 1;
    if (before) await before(api);
    return drivers.openManagedSet(op, given, () => send(grant));
  });
  const enter = pair('continuation', async (handed, g) => { log.works.push({ ids: handed, grant: g }); return 'worked'; });
  Object.assign(api, { drivers, op, view, kill: () => { alive = false; } });
  return { log, drivers, op, view, drive: () => drivers.protectedDriver(op, opener, enter) };
}

test('the operation\'s one set is the checked run\'s, opened from the lease\'s view, without the authority\'s artifact link, over its own copy of the arguments', async () => {
  const attempts = [{ claim: 1 }];
  const f = fakeProtected({ args: { attempts, deleteCode: 'gone' } });
  const answer = await f.drive();
  assert.deepEqual([answer.value, answer.checked, f.log.works.length], ['worked', true, 1]);
  const [given] = f.log.checked;
  assert.equal(Object.hasOwn(given, 'artifact'), false, 'no artifact reaches the checked run');
  assert.deepEqual(given, { label: 'create', attempts: [{ claim: 1 }], deleteCode: 'gone' });
  assert.notEqual(given.attempts, attempts, 'its own copy of the attempts');
  assert.deepEqual(f.log.froms, [f.view], 'opened from the lease\'s view');
});

test('the protected driver binds the operation to the GUID its set opened: an artifact with no GUID is refused before the set opens; a root id other than that GUID, even the same one in upper case, is refused before the family\'s work', async () => {
  for (const id of [undefined, null, 'not-a-guid', 42]) {
    const f = fakeProtected({ artifact: { kind: 'customApi', id }, ids: { id, childIds: {} } });
    const answer = await f.drive();
    assert.equal(answer.localError && answer.localError.code, TERMINAL_CODES.REFUSED, String(id));
    assert.deepEqual([f.log.opened, f.log.checked.length, f.log.works.length], [0, 0, 0], `${String(id)}: no set opened, nothing worked`);
  }
  for (const id of [OTHER, TARGET.toUpperCase(), undefined]) {
    const f = fakeProtected({ ids: { id, childIds: {} } });
    const answer = await f.drive();
    assert.equal(answer.localError && answer.localError.code, TERMINAL_CODES.REFUSED, String(id));
    assert.deepEqual([f.log.opened, f.log.works.length], [1, 0], `${String(id)}: the family's work never ran`);
  }
});

test('the family\'s work is handed a frozen copy of the ids that were checked, never a second read of the caller\'s object', async () => {
  let reads = 0;
  const ids = { get id() { reads += 1; return reads === 1 ? TARGET : OTHER; }, childIds: { a: OTHER } };
  const f = fakeProtected({ ids, childKeys: ['a'] });
  await f.drive();
  const [{ ids: handed }] = f.log.works;
  assert.deepEqual([handed.id, handed.childIds, reads], [TARGET, { a: OTHER }, 1]);
  assert.ok(Object.isFrozen(handed) && Object.isFrozen(handed.childIds) && handed !== ids);
});

test('the operation\'s one set is spent only by a valid opening: a call with no inner function is refused and leaves it to open', async () => {
  let bad = null;
  const f = fakeProtected({ before: async (api) => { bad = await failure(api.drivers.openManagedSet(api.op, {}, 'not a function')); } });
  const answer = await f.drive();
  assert.ok(bad instanceof TypeError);
  assert.deepEqual([answer.value, f.log.checked.length], ['worked', 1]);
});

test('a set is opened only for an operation inside its protected driver and still live: one retained after its driver ended, or whose create has ended while it is driven, is refused unsent', async () => {
  const ended = fakeProtected({ body: async () => 'no set' });
  assert.equal(await ended.drive(), 'no set');
  assert.equal(await codeOf(ended.drivers.openManagedSet(ended.op, {}, never)), TERMINAL_CODES.REFUSED, 'after its driver ended');
  let inside = null;
  const dead = fakeProtected({ body: async (api) => { api.kill(); inside = await codeOf(api.drivers.openManagedSet(api.op, {}, never)); return 'done'; } });
  await dead.drive();
  assert.equal(inside, TERMINAL_CODES.REFUSED, 'a create that has ended');
  assert.deepEqual([ended.log.checked.length, dead.log.checked.length], [0, 0], 'no set ran');
});
