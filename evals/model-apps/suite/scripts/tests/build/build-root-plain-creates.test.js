'use strict'; // @test area=build layer=root kind=behaviour

// The plain creation port of the build root: the terminal part's `plainCreates()` (engine-build-parts.js: the pass-through port,
// host/creates-passthrough.js) is called by the root only, once per plain lease, at the first ready open of that lease's terminal
// port, and its `run` is what the lease's plain driver allocates ids with. A protected-eligible build never asks for it: its creates
// are the protected port's, or refused before their descriptor is read. Nothing a family is handed leads to the factory or its port.

require('../helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const { TERMINAL_CODES, LEASE_CODES } = require('../../../../../../plugins/model-apps/engine/gates/build-ports.js');
const { createPassthroughCreates } = require('../../../../../../plugins/model-apps/scripts/host/creates-passthrough.js');
const { engineBuildParts } = require('../../../../../../plugins/model-apps/scripts/host/engine-build-parts.js');
const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
const { openManagedContext } = require('../../../../../../plugins/model-apps/scripts/host/managed-bindings.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { MC_KIT } = require('../helpers/gate-pairs.js');
const { witness, TERMINAL, failure, reachable } = require('../helpers/build-root-witness.js');

const ENV = 'https://contoso.crm.dynamics.com';
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CONFIGURATION = Object.freeze({ approvals: Object.freeze([]), retirements: Object.freeze([]), bindings: null });
const viewOf = (w) => w.counts.inputs.configuration[w.counts.inputs.configuration.length - 1];
const writes = (server) => server.seen.filter((s) => s.method !== 'GET').length;
const codeOf = (p) => failure(p).then((e) => (e && e.code) || e);
const storeOf = () => openManagedContext({ workspaceDir: makeTempDir('root-plain-creates-'), environment: ENV, appUniqueName: 'contoso_app', solutionUniqueName: 'contoso', barrier: createPublicationBarrier() }).store;

// The terminal part with its plain creation factory counted: `make` answers what each call returns (the production recipe by default).
function countedTerminal(make = () => engineBuildParts(ENV).terminal.plainCreates()) {
  const calls = [];
  // The production hookup maker, so a protected-eligible build's lease really opens its terminal port.
  const terminal = Object.freeze({ ...TERMINAL, protectedConfigurationFor: engineBuildParts(ENV).terminal.protectedConfigurationFor, plainCreates: (...args) => { calls.push(args); return make(); } });
  return { calls, terminal };
}

async function world({ managed = false, make, kit = true, configuration } = {}) {
  const { calls, terminal } = countedTerminal(make);
  const w = await witness({ managed, terminal, configuration, writeRootExtra: { barrier: createPublicationBarrier(), ...(kit ? { managedCreate: MC_KIT } : {}) } });
  const done = async () => { try { await w.built.settle({ r: { ok: true }, thrown: null }); } finally { await w.server.close(); } };
  return { w, calls, done };
}

test('the production recipe is the pass-through port, frozen, made afresh at each call and allocating nothing until run', () => {
  const { plainCreates } = engineBuildParts(ENV).terminal;
  const first = plainCreates();
  assert.deepEqual(Reflect.ownKeys(first), ['run']);
  assert.ok(Object.isFrozen(first) && typeof first.run === 'function');
  assert.notEqual(plainCreates(), first);
  assert.equal(String(first.run), String(createPassthroughCreates().run), 'the pass-through port\'s own run');
});

test('two creates in each of two ready plain leases, one over a store: one factory call per lease and none at mint; one root and one id per child key; one callback with no grant; the envelope and a thrown error as they were', async () => {
  const { w, calls, done } = await world();
  try {
    assert.equal(calls.length, 0, 'nothing is asked at the root\'s make');
    const ids = [];
    for (const [n, store] of [[1, null], [2, storeOf()]]) {
      if (store) w.built.latchBindingGroups({ store });
      await w.built.withAttempt('attempt', async () => {
        assert.equal(calls.length, n - 1, 'nothing is asked while the lease is minted');
        const seen = [];
        const answer = await viewOf(w).creates.run({ kind: 'webresource', key: `a${n}`, childKeys: ['c1', 'c2'] }, async (...args) => { seen.push(args); return `made ${n}`; });
        assert.equal(seen.length, 1, 'one callback');
        const [given, grant, writer] = seen[0];
        assert.equal(grant, undefined, 'a plain create is handed no grant');
        assert.equal(typeof writer.push, 'function');
        assert.match(given.id, GUID);
        assert.deepEqual(Object.keys(given.childIds).sort(), ['c1', 'c2']);
        ids.push(given.id, ...Object.values(given.childIds));
        assert.equal(answer.result.outcome, 'created');
        assert.equal(answer.result.id, given.id);
        assert.equal(answer.result.result, `made ${n}`, 'the callback\'s own result inside the port\'s envelope');
        const thrown = { boom: n };
        assert.equal(await failure(viewOf(w).creates.run({ kind: 'webresource', key: `b${n}` }, async () => { throw thrown; })), thrown, 'the identical thrown value');
        assert.equal(calls.length, n, 'one factory call for the lease, at its first open');
      });
    }
    assert.ok(ids.every((id) => GUID.test(id)) && new Set(ids).size === ids.length, 'every id is the port\'s own, and distinct');
    assert.deepEqual(calls, [[], []], 'called with no arguments');
    assert.equal(writes(w.server), 0, 'nothing was pushed');
    for (const value of reachable(...w.counts.inputs.configuration, ...Object.values(w.counts.inputs))) assert.notEqual(value, TERMINAL.plainCreates);
  } finally { await done(); }
});

test('a malformed plain creation port, or a factory that throws, refuses not-composed before an id is allocated, a callback runs or anything is sent, and is asked once per lease', async () => {
  let getterRuns = 0;
  const run = createPassthroughCreates().run;
  const thrown = new Error('the factory failed');
  const cases = [
    ['nothing', () => undefined],
    ['a function', () => Object.freeze(Object.assign(() => {}, { run }))],
    ['no run', () => Object.freeze({})],
    ['run not a function', () => Object.freeze({ run: 'run' })],
    ['an extra member', () => Object.freeze({ run, protects: () => true })],
    ['a symbol-keyed member', () => Object.freeze({ run, [Symbol('x')]: 1 })],
    ['run behind a getter', () => Object.freeze(Object.defineProperty({}, 'run', { enumerable: true, get() { getterRuns += 1; return run; } }))],
    ['run inherited', () => Object.freeze(Object.create({ run }))],
    ['a throwing factory', () => { throw thrown; }],
  ];
  for (const [what, make] of cases) {
    const { w, calls, done } = await world({ make });
    try {
      await w.built.withAttempt('attempt', async () => {
        const ran = [];
        const first = await failure(viewOf(w).creates.run({ kind: 'webresource', key: 'k', childKeys: ['c'] }, async () => { ran.push(1); }));
        const second = await failure(viewOf(w).claimValue('t', {}, {}));
        assert.equal(first, second, `${what}: the same failure, kept for the lease`);
        assert.equal(what === 'a throwing factory' ? first : first.code, what === 'a throwing factory' ? thrown : TERMINAL_CODES.NOT_COMPOSED, what);
        assert.deepEqual(ran, [], `${what}: no callback`);
        assert.equal(calls.length, 1, `${what}: asked once`);
      });
      assert.equal(writes(w.server), 0, what);
    } finally { await done(); }
  }
  assert.equal(getterRuns, 0, 'a getter is never run');
});

test('a protected-eligible build never asks for the plain port: with no store, or no managed create kit, a create refuses before its descriptor is read; with both, over the real hookup, neither a protected nor an unprotected kind is created plainly', async () => {
  for (const [what, store, kit, kind] of [['no store', false, true], ['no kit', true, false], ['store and kit', true, true, 'environmentVariable'], ['an unprotected kind', true, true, 'webresource']]) {
    const { w, calls, done } = await world({ managed: true, kit, configuration: CONFIGURATION });
    try {
      if (store) w.built.latchBindingGroups({ store: storeOf() });
      await w.built.withAttempt('attempt', async () => {
        let reads = 0;
        const desc = new Proxy({ kind: 'environmentVariable', key: 'contoso_x' }, { get(t, k) { reads += 1; return t[k]; }, getOwnPropertyDescriptor(t, k) { reads += 1; return Reflect.getOwnPropertyDescriptor(t, k); }, ownKeys(t) { reads += 1; return Reflect.ownKeys(t); } });
        const ran = [];
        const code = await codeOf(viewOf(w).creates.run(store && kit ? { kind, key: 'contoso_x' } : desc, async () => { ran.push(1); }));
        if (!(store && kit)) {
          assert.equal(code, TERMINAL_CODES.STORE_MISSING, what);
          assert.equal(reads, 0, `${what}: the descriptor is not read`);
        }
        else assert.notEqual(code, null, `${what}: not created`);
        assert.deepEqual(ran, [], `${what}: no callback`);
      });
      assert.equal(calls.length, 0, `${what}: the plain factory is never asked`);
      assert.equal(writes(w.server), 0, what);
    } finally { await done(); }
  }
});

// The lease's own create port, sealed beside its SDKs (`ref.creates`) for the engine entry to hand the build body: the same plain
// allocator, asked lazily and once per lease on its own account, checked against its lease at every call.
const sealedCreates = (w) => w.counts.sealed[w.counts.sealed.length - 1].ref.creates;
const watched = () => {
  let reads = 0;
  const desc = new Proxy({ kind: 'appTheme', key: 'theme' }, { get(t, k) { reads += 1; return t[k]; }, getOwnPropertyDescriptor(t, k) { reads += 1; return Reflect.getOwnPropertyDescriptor(t, k); }, ownKeys(t) { reads += 1; return Reflect.ownKeys(t); } });
  return { desc, reads: () => reads };
};

test('the sealed create port: frozen, nothing asked at mint or by an unused lease, one factory call at its first create, nested creates each their own id; past its lease, or an earlier lease\'s, it refuses before the descriptor is read', async () => {
  const { w, calls, done } = await world();
  try {
    await w.built.withAttempt('pre', async () => {
      assert.ok(Object.isFrozen(sealedCreates(w)) && typeof sealedCreates(w).run === 'function');
    });
    assert.equal(calls.length, 0, 'a lease that creates nothing asks for no allocator');
    let earlier;
    const ids = [];
    await w.built.withAttempt('attempt', async () => {
      earlier = sealedCreates(w);
      assert.equal(calls.length, 0, 'nothing is asked while the lease is minted');
      const answer = await earlier.run({ kind: 'fieldSecurityProfile', key: 'p', childKeys: ['c'] }, async ({ id, childIds }, grant) => {
        assert.equal(grant, undefined, 'no grant');
        ids.push(id, childIds.c);
        const inner = await earlier.run({ kind: 'formPageEmbed', key: 'e' }, async ({ id: innerId }) => { ids.push(innerId); return 'inner'; });
        assert.equal(inner.result, 'inner');
        return 'outer';
      });
      assert.deepEqual([answer.outcome, answer.id, answer.childIds.c], ['created', ids[0], ids[1]]);
      assert.equal(answer.result, 'outer', 'the callback\'s own result inside the allocator\'s envelope, as the allocator answers it');
      await earlier.run({ kind: 'appTheme', key: 'theme' }, async ({ id }) => { ids.push(id); });
      assert.equal(calls.length, 1, 'one factory call for the lease');
    });
    assert.ok(ids.length === 4 && ids.every((id) => GUID.test(id)) && new Set(ids).size === 4, 'every id the allocator\'s own, and distinct');
    const ran = [];
    const after = watched();
    assert.equal(await codeOf(earlier.run(after.desc, async () => { ran.push(1); })), LEASE_CODES.FINISHED, 'kept past its lease');
    await w.built.withAttempt('post', async () => {
      assert.notEqual(sealedCreates(w), earlier, 'each lease its own port');
      const kept = watched();
      assert.equal(await codeOf(earlier.run(kept.desc, async () => { ran.push(1); })), LEASE_CODES.FINISHED, 'an earlier lease\'s, inside the next');
      assert.equal(after.reads() + kept.reads(), 0, 'the descriptor is never read');
    });
    assert.deepEqual(ran, [], 'no callback');
    assert.equal(calls.length, 1, 'a refused create asks for nothing');
    assert.equal(writes(w.server), 0, 'nothing was pushed');
  } finally { await done(); }
});

test('a lease\'s create port called for the first time after its lease ends is refused finished: no factory call, no descriptor read, no callback', async () => {
  const { w, calls, done } = await world();
  try {
    let unused;
    await w.built.withAttempt('pre', async () => { unused = sealedCreates(w); });
    const ran = [];
    const after = watched();
    assert.equal(await codeOf(unused.run(after.desc, async () => { ran.push(1); })), LEASE_CODES.FINISHED);
    assert.equal(calls.length, 0, 'no allocator is made for a lease that has ended');
    assert.equal(after.reads(), 0, 'the descriptor is never read');
    assert.deepEqual(ran, [], 'no callback');
    assert.equal(writes(w.server), 0, 'nothing was pushed');
  } finally { await done(); }
});

test('a malformed allocator, or a factory that throws, refuses the sealed create port not-composed before a callback runs, asked once for the lease', async () => {
  const thrown = new Error('the factory failed');
  for (const [what, make] of [['nothing', () => undefined], ['no run', () => Object.freeze({})], ['run inherited', () => Object.freeze(Object.create({ run: createPassthroughCreates().run }))], ['a throwing factory', () => { throw thrown; }]]) {
    const { w, calls, done } = await world({ make });
    try {
      await w.built.withAttempt('attempt', async () => {
        const ran = [];
        const first = await failure(sealedCreates(w).run({ kind: 'appTheme', key: 'theme' }, async () => { ran.push(1); }));
        const second = await failure(sealedCreates(w).run({ kind: 'appTheme', key: 'theme' }, async () => { ran.push(1); }));
        assert.equal(first, second, `${what}: the same failure, kept for the lease`);
        assert.equal(first.code, TERMINAL_CODES.NOT_COMPOSED, what);
        if (what === 'a throwing factory') assert.equal(first.cause, thrown, 'the factory\'s own error as its cause');
        assert.deepEqual(ran, [], `${what}: no callback`);
        assert.equal(calls.length, 1, `${what}: asked once`);
      });
      assert.equal(writes(w.server), 0, what);
    } finally { await done(); }
  }
});
