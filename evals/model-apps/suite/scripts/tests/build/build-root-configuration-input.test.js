'use strict'; // @test area=build layer=root kind=behaviour

// The configuration family's input on the build root (scripts/host/build-create-drivers.js createConfigurationInput): its write
// scope and four lazy entrances to the lease's terminal port, which the root opens over members and a context of its own. A plain
// build composes and writes configuration with no managed create context; a protected-eligible build makes its one hookup at the
// first entrance that needs it, over the store it latched, and refuses every entrance before anything is opened, claimed or sent
// while it has none. Nothing the family is handed leads to the store, the context, the hookup, a view or the run.

require('../helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const { TERMINAL_CODES } = require('../../../../../../plugins/model-apps/engine/gates/build-ports.js');
const { engineBuildParts } = require('../../../../../../plugins/model-apps/scripts/host/engine-build-parts.js');
const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
const { openManagedContext } = require('../../../../../../plugins/model-apps/scripts/host/managed-bindings.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { MC_KIT } = require('../helpers/gate-pairs.js');
const { witness, TERMINAL, failure, reachable } = require('../helpers/build-root-witness.js');

const codeOf = (p) => failure(p).then((e) => (e && e.code) || (e && e.message) || e);
const ENV = 'https://contoso.crm.dynamics.com';
const CONFIGURATION = Object.freeze({ approvals: Object.freeze([]), retirements: Object.freeze([]), bindings: null });
const viewOf = (w) => w.counts.inputs.configuration[w.counts.inputs.configuration.length - 1];
const writes = (server) => server.seen.filter((s) => s.method !== 'GET').length;
const entrances = (view, ran) => [
  view.creates.run({ kind: 'webresource', key: 'k' }, async () => { ran.push('create'); }),
  view.edits.run({ kind: 'webresource', key: 'k', id: '00000000-0000-0000-0000-000000000001' }, async () => { ran.push('edit'); }),
  view.claimValue('t', { id: 'r', parentId: 'd', capture: null, declarationSha256: 'sha' }, { planned: {}, key: 'v' }),
  view.valueWrite({}, {}, { label: 'x' }),
];

// A build over the real terminal part's protected hookup maker, counted, with the managed create kit and the carrier.
async function world({ managed = true, configuration = CONFIGURATION, maker = null } = {}) {
  const made = [];
  const real = engineBuildParts(ENV).terminal.protectedConfigurationFor;
  const terminal = Object.freeze({ ...TERMINAL, protectedConfigurationFor: (...args) => { const hookup = maker ? maker(made, () => real(...args)) : real(...args); made.push(hookup); return hookup; } });
  const w = await witness({ managed, terminal, configuration, writeRootExtra: { barrier: createPublicationBarrier(), managedCreate: MC_KIT } });
  const store = openManagedContext({ workspaceDir: makeTempDir('root-config-input-'), environment: ENV, appUniqueName: 'contoso_app', solutionUniqueName: 'contoso', barrier: createPublicationBarrier() }).store;
  const done = async () => { try { await w.built.settle({ r: { ok: true }, thrown: null }); } finally { await w.server.close(); } };
  return { w, store, made, done };
}

test('a plain build composes its configuration input with no managed create context: its write scope opens, and no hookup is made or claim answered', async () => {
  const { w, store, made, done } = await world({ managed: false, configuration: undefined });
  try {
    w.built.latchBindingGroups({ store });
    await w.built.withAttempt('attempt', async () => {
      const view = viewOf(w);
      assert.ok(Object.isFrozen(view));
      assert.deepEqual(Reflect.ownKeys(view), ['runC', 'claimValue', 'valueWrite', 'creates', 'edits']);
      let scoped = null;
      assert.equal(await view.runC(async (cv) => { scoped = cv; return 'ran'; }), 'ran', 'the configuration scope opens');
      assert.equal(typeof scoped.dataverse.post, 'function', 'with a session to write through');
      assert.equal(await codeOf(view.claimValue('t', {}, {})), TERMINAL_CODES.STORE_MISSING, 'the root\'s refusal: a plain build claims nothing');
    });
    assert.equal(made.length, 0, 'no hookup was made');
    assert.equal(writes(w.server), 0);
  } finally { await done(); }
});

test('a protected-eligible build with no store, or one its run refused, refuses every entrance before a hookup is made, a callback runs or anything is sent', async () => {
  for (const latch of [null, 'refused']) {
    const { w, made, done } = await world();
    try {
      // A store the gate accepts but the run cannot bind (no row seal): latched, and refused at the first protected use.
      if (latch === 'refused') w.built.latchBindingGroups({ store: Object.freeze({ snapshot: () => ({}) }) });
      let kept;
      for (const kind of ['attempt', 'post']) {
        await w.built.withAttempt(kind, async () => {
          const ran = [];
          kept = kept || viewOf(w);
          assert.deepEqual(await Promise.all(entrances(viewOf(w), ran).map(codeOf)), Array(4).fill(TERMINAL_CODES.STORE_MISSING), String(latch));
          assert.deepEqual(ran, [], 'no callback ran');
        });
      }
      // The lease is checked before the store: an entrance kept past its lease is refused as that, whatever the build latched.
      await w.built.withAttempt('post', async () => {
        assert.deepEqual(await Promise.all(entrances(kept, []).map(codeOf)), Array(4).fill(TERMINAL_CODES.LEASE), String(latch));
      });
      assert.equal(made.length, 0, 'no hookup was made');
      assert.equal(writes(w.server), 0, 'nothing was sent');
    } finally { await done(); }
  }
});

test('two leases over one latched store make one hookup, at the first entrance that needs it; a lease\'s entrance kept past it refuses unsent', async () => {
  const { w, store, made, done } = await world();
  try {
    w.built.latchBindingGroups({ store });
    assert.equal(made.length, 0, 'nothing is made at the latch');
    const claims = [];
    let kept;
    for (const kind of ['attempt', 'post']) {
      await w.built.withAttempt(kind, async () => {
        kept = kept || viewOf(w);
        assert.equal(made.length, kind === 'attempt' ? 0 : 1, 'nothing is made while a lease is minted');
        // Twice in a lease: the second entrance goes through the port the first one opened.
        for (let i = 0; i < 2; i += 1) claims.push(await failure(viewOf(w).claimValue('contoso_unknown', { id: 'r', parentId: 'd', capture: null, declarationSha256: 'sha' }, { planned: {}, key: 'v' })));
      });
    }
    assert.equal(made.length, 1, 'one hookup across both leases');
    assert.equal(made[0].store, store, 'over the store the build latched');
    // The claim reached the hookup's own context in both leases: its own refusal of a token it has no binding for, not the root's.
    assert.ok(claims.every((e) => e && ![TERMINAL_CODES.STORE_MISSING, TERMINAL_CODES.NOT_COMPOSED, TERMINAL_CODES.LEASE].includes(e.code)), claims.map(String).join());
    assert.equal(new Set(claims.map((e) => e.message)).size, 1);
    await w.built.withAttempt('post', async () => {
      assert.equal(await codeOf(kept.claimValue('contoso_unknown', {}, {})), TERMINAL_CODES.LEASE, 'the first lease\'s entrance, kept');
    });
    assert.equal(writes(w.server), 0);
  } finally { await done(); }
});

test('a later lease claims through the first lease\'s context: a value the first lease claimed is refused as already claimed by this run, and a claimValue put on that context afterwards is never called', async () => {
  const { w, store, made, done } = await world();
  try {
    // One unfinished create in the store, so a claim of its token reaches the context's own state: the context records the
    // token as claimed by this run before the store checks the claim (and refuses it here, its capture being none).
    const id = '11111111-2222-4333-8444-555555555555';
    const token = store.prepareAttempt({
      family: 'view', key: 'account/held', root: { kind: 'view', key: 'account/held', id }, baseGeneration: null,
      expected: { proofVersion: 1, proofSchema: 'view-v1', rootId: id, baseProofSha256: null, sentProjectionSha256: 'a'.repeat(64), preservationSha256: 'a'.repeat(64), baseObservation: null, children: [] },
      knownScopes: [{ type: 'table', table: 'account' }], declarationSha256: 'b'.repeat(64),
    });
    w.built.latchBindingGroups({ store });
    const claim = () => failure(viewOf(w).claimValue(token, { id: 'r', parentId: 'd', capture: null, declarationSha256: 'sha' }, { planned: {}, key: 'v' }));
    let first;
    let second;
    let swapped = 0;
    await w.built.withAttempt('attempt', async () => { first = await claim(); });
    // The context is not frozen, so a holder can replace its member; the root claims through the one it checked.
    made[0].ctx.claimValue = () => { swapped += 1; return { family: 'view', key: 'account/held', token, epoch: 1, expected: null }; };
    await w.built.withAttempt('post', async () => { second = await claim(); });
    assert.ok(first && !/already sent or claimed/.test(first.message), `the first claim reached the store: ${first && first.message}`);
    assert.match(second && second.message, /already sent or claimed by this run/, 'the second lease sees the first lease\'s claim');
    assert.equal(swapped, 0, 'the member put on the context later was never called');
    assert.equal(made.length, 1);
    assert.equal(writes(w.server), 0);
  } finally { await done(); }
});

test('a hookup the maker failed to make stays that failure for a later lease: the same error object, the maker asked once', async () => {
  const broken = new Error('the hookup could not be made');
  let asked = 0;
  const { w, store, made, done } = await world({ maker: (_made, make) => { asked += 1; if (asked === 1) throw broken; return make(); } });
  try {
    w.built.latchBindingGroups({ store });
    const answers = [];
    for (const kind of ['attempt', 'post']) {
      await w.built.withAttempt(kind, async () => { answers.push(await failure(viewOf(w).valueWrite({}, {}, { label: 'x' }))); });
    }
    assert.deepEqual(answers, [broken, broken]);
    assert.equal(answers[1], broken, 'the identical object');
    assert.equal(asked, 1, 'asked once across both leases');
    assert.equal(made.length, 0);
    assert.equal(writes(w.server), 0);
  } finally { await done(); }
});

test('nothing the configuration maker is handed leads to the store, the hookup, its context, a view or the run', async () => {
  const { w, store, made, done } = await world();
  try {
    w.built.latchBindingGroups({ store });
    await w.built.withAttempt('attempt', async () => { await failure(viewOf(w).valueWrite({}, {}, { label: 'x' })); });
    assert.equal(made.length, 1, 'the hookup was made');
    const all = reachable(...w.counts.inputs.configuration);
    for (const held of [store, made[0], made[0].ctx, made[0].gate]) assert.equal(all.has(held), false);
    for (const value of all) {
      for (const name of ['withScope', 'configurationWrite', 'runManagedCreateSet', 'sealRowDispatch', 'snapshot', 'open', 'port']) {
        assert.equal(Object.hasOwn(value, name), false, `nothing reachable has a '${name}'`);
      }
    }
  } finally { await done(); }
});
