'use strict'; // @test area=build layer=unit kind=behaviour
// A stable view's or chart's apply on the engine route (engine/build/managed-lifecycle.js), through the physical port: its
// runner's `sealApply` is opened once per invocation, when its plan writes and before its attempt is prepared, with a binder of its own; the runner binds its composite create port
// to it and creates through the paired `run`. A create of a new root is handed `{acknowledgeFailedCreate}`, which notes the root
// acknowledged only when that same apply's own paired run saw the port answer `created` at the claim's reserved root — whatever
// another apply of the same root saw, whenever an answer arrives after the apply settled. The composite port here is a stand-in
// shaped as the stable create port's (creates-stable-build.js): `run(request, execute)` answering `{outcome, id}`, and `protects`.
require('../helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const { TERMINAL_CODES } = require('../../../../../../plugins/model-apps/engine/gates/build-ports.js');
const { grantLease, settled, MAIN, OTHER, H, ENV, APP, SOL } = require('../helpers/epoch-grant-lease.js');
const { openManagedContext } = require('../../../../../../plugins/model-apps/scripts/host/managed-bindings.js');

const ACCOUNT = Object.freeze({ type: 'table', table: 'account' });
const KEY = 'account/main';
const REFUSED = TERMINAL_CODES.REFUSED;
const created = (id = MAIN) => ({ outcome: 'created', id: `{${id.toUpperCase()}}` });
const codeOf = (fn) => { try { fn(); return 'no refusal'; } catch (e) { return e.code || `${e.name}: ${e.message}`; } };
const deferred = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };

// The composite port stand-in: it protects views, and answers each create with the next of `answers` (a value, or a promise).
const compositeOf = (answers, trace = []) => ({
  protects: (kind, key) => kind === 'view' && typeof key === 'string',
  run: async (request) => { trace.push(`run ${request.kind} ${request.key}`); return answers.shift(); },
});
// A view runner's feature for `key` on root `id` (a new root unless `edit`): `body({ arg, facet, n, run })` is its apply over the
// paired run its `sealApply` bound `port` to.
function viewOf(ctx, { key = KEY, id = MAIN, edit = false, port, body, seal }) {
  return ctx.feature({
    family: 'view', key, knownScopes: [ACCOUNT], knownIds: [id],
    plan: async () => ({
      root: { kind: 'view', key, id },
      expected: { proofVersion: 1, proofSchema: 'view-v1', rootId: id, baseProofSha256: null, sentProjectionSha256: H('b'), preservationSha256: H('c'), baseObservation: edit ? { rowVersion: '1', savedSha256: H('1') } : null, children: [] },
      declarationSha256: H('e'), publication: { scope: ACCOUNT, state: 'owed' },
    }),
    sealApply: seal || ((bind) => { const run = bind(port); return async (...args) => body({ arg: args[0], facet: args[1], n: args.length, run }); }),
  });
}
const attemptOf = (ctx, key = KEY) => ctx.real.snapshot().envelope.attempts.find((a) => a.key === key) || null;
const stateOf = (ctx, key = KEY) => { const a = attemptOf(ctx, key); return a ? { phase: a.phase, acknowledgedRoot: a.acknowledgedRoot } : null; };

test('its own create answered created at its reserved root, then a failed readback: the apply\'s acknowledgeFailedCreate notes the root acknowledged, once, in `saved`', async () => {
  await grantLease(async (ctx) => {
    const r = {};
    const status = await settled(ctx.runFeature(viewOf(ctx, { port: compositeOf([created()]), body: async ({ facet, run, n }) => {
      r.handed = { n, keys: Reflect.ownKeys(facet), arity: facet.acknowledgeFailedCreate.length, frozen: Object.isFrozen(facet) && Object.isFrozen(facet.acknowledgeFailedCreate) };
      await run({ kind: 'view', key: KEY });
      // The create's readback fails: the failure path acknowledges the create it saw before it rethrows.
      r.first = codeOf(() => facet.acknowledgeFailedCreate());
      r.second = codeOf(() => facet.acknowledgeFailedCreate());
      throw Object.assign(new Error('the readback failed'), { code: 'readback-failed' });
    } })));
    assert.deepEqual(r, { handed: { n: 2, keys: ['acknowledgeFailedCreate'], arity: 0, frozen: true }, first: 'no refusal', second: REFUSED });
    assert.equal(status, 'readback-failed');
    assert.deepEqual(stateOf(ctx), { phase: 'saved', acknowledgedRoot: true });
    assert.deepEqual(ctx.seen, [], 'nothing was sent');
  });
});

test('no own created answer at its reserved root, an argument, or an apply that settled: acknowledgeFailedCreate is refused and writes nothing; an edit is handed its one argument', async () => {
  const r = {};
  const cases = {
    'answered saved': { answers: [{ outcome: 'saved', id: MAIN }], request: { kind: 'view', key: KEY } },
    'created at another root': { answers: [created(OTHER)], request: { kind: 'view', key: KEY } },
    'created for another group': { answers: [created()], request: { kind: 'view', key: 'account/other' } },
    'a create the port does not protect': { answers: [created()], request: { kind: 'chart', key: KEY } },
    'no create at all': { answers: [], request: null },
  };
  for (const [name, { answers, request }] of Object.entries(cases)) {
    await grantLease(async (ctx) => {
      let code;
      await settled(ctx.runFeature(viewOf(ctx, { port: compositeOf(answers), body: async ({ facet, run }) => {
        if (request) await run(request);
        code = codeOf(() => facet.acknowledgeFailedCreate());
        throw new Error('the readback failed');
      } })));
      r[name] = { code, state: stateOf(ctx) };
    });
  }
  // An argument is refused without spending its own observation: the call without one still notes it.
  await grantLease(async (ctx) => {
    const codes = [];
    await settled(ctx.runFeature(viewOf(ctx, { port: compositeOf([created()]), body: async ({ facet, run }) => {
      await run({ kind: 'view', key: KEY });
      codes.push(codeOf(() => facet.acknowledgeFailedCreate({ root: MAIN })), codeOf(() => facet.acknowledgeFailedCreate()));
      throw new Error('the readback failed');
    } })));
    r['with an argument, then without'] = { code: codes, state: stateOf(ctx) };
  });
  // A facet kept past its apply, its observation recorded while the apply was live.
  await grantLease(async (ctx) => {
    let kept;
    await settled(ctx.runFeature(viewOf(ctx, { port: compositeOf([created()]), body: async ({ facet, run }) => { kept = facet; await run({ kind: 'view', key: KEY }); throw new Error('the readback failed'); } })));
    r['kept past its apply'] = { code: codeOf(() => kept.acknowledgeFailedCreate()), state: stateOf(ctx) };
  });
  await grantLease(async (ctx) => {
    let n;
    await settled(ctx.runFeature(viewOf(ctx, { edit: true, port: compositeOf([]), body: async (a) => { n = a.n; throw new Error('stop'); } })));
    r.edit = n;
  });
  const none = { code: REFUSED, state: { phase: 'sending', acknowledgedRoot: false } };
  assert.deepEqual(r, {
    'answered saved': none, 'created at another root': none, 'created for another group': none, 'a create the port does not protect': none, 'no create at all': none,
    'with an argument, then without': { code: [REFUSED, 'no refusal'], state: { phase: 'saved', acknowledgedRoot: true } },
    'kept past its apply': none,
    edit: 1,
  });
});

test('the acknowledgement is noted under the claim\'s own token and epoch and keeps the claim\'s witness; a create the port does not protect records nothing', async () => {
  let real = null;
  const [notes, r] = [[], {}];
  await grantLease(async (ctx) => {
    real = ctx.real;
    await settled(ctx.runFeature(viewOf(ctx, { port: compositeOf([created(), created()]), body: async ({ facet, run }) => {
      await run({ kind: 'view', key: KEY });
      facet.acknowledgeFailedCreate();
      const a = attemptOf(ctx);
      const [token, note, key] = notes[0];
      r.note = { n: notes.length, token: token === a.token, epoch: Number.isSafeInteger(note.epoch) && note.epoch === a.sendWindow.epoch };
      // The membership the owner grants in `saved` is held only while the claim's key keeps its witness at the file's revision.
      const grant = { kind: 'membership', componentId: MAIN, solution: SOL, live: () => true };
      r.witness = codeOf(() => ctx.real.holdEpoch(a.token, a.sendWindow.epoch, () => { throw Object.assign(new Error('held'), { code: 'held' }); }, grant, key));
      // A second own created answer after it is spent records no second acknowledgement.
      await run({ kind: 'view', key: KEY });
      r.second = codeOf(() => facet.acknowledgeFailedCreate());
      throw new Error('the readback failed');
    } })));
  }, { override: { noteSaved: (...a) => { notes.push(a); return real.noteSaved(...a); } } });
  await grantLease(async (ctx) => {
    await settled(ctx.runFeature(viewOf(ctx, { port: { protects: () => false, run: async () => created() }, body: async ({ facet, run }) => {
      await run({ kind: 'view', key: KEY });
      r.unprotected = codeOf(() => facet.acknowledgeFailedCreate());
      throw new Error('the readback failed');
    } })));
    r.state = stateOf(ctx);
  });
  assert.deepEqual(r, { note: { n: 1, token: true, epoch: true }, witness: 'held', second: REFUSED, unprotected: REFUSED, state: { phase: 'sending', acknowledgedRoot: false } });
});

// Two applies over the same reserved root (two leases, the same kind, group and id), their creates overlapping and answered in the
// reverse order of entry: each observation is its own apply's, bound before its create was entered — never found by kind, group or
// id — so only the apply whose own create was answered created acknowledges, whichever answered first.
test('two overlapping applies of the same reserved root, answered in reverse order: only the apply whose own create was answered created acknowledges', async () => {
  for (const createdOne of [0, 1]) {
    const answers = [deferred(), deferred()];
    const entered = [deferred(), deferred()];
    const [codes, states] = [[], []];
    const one = (i) => grantLease(async (ctx) => {
      const port = { protects: () => true, run: async () => { entered[i].resolve(); return answers[i].promise; } };
      await settled(ctx.runFeature(viewOf(ctx, { port, body: async ({ facet, run }) => {
        await run({ kind: 'view', key: KEY });
        codes[i] = codeOf(() => facet.acknowledgeFailedCreate());
        throw new Error('the readback failed');
      } })));
      states[i] = stateOf(ctx);
    });
    const both = Promise.all([one(0), one(1)]);
    await Promise.all(entered.map((d) => d.promise));
    answers[1].resolve(createdOne === 1 ? created() : { outcome: 'saved', id: MAIN });
    await new Promise((r) => setImmediate(r));
    answers[0].resolve(createdOne === 0 ? created() : { outcome: 'saved', id: MAIN });
    await both;
    const [ack, none] = [{ phase: 'saved', acknowledgedRoot: true }, { phase: 'sending', acknowledgedRoot: false }];
    assert.deepEqual({ codes, states }, createdOne === 0
      ? { codes: ['no refusal', REFUSED], states: [ack, none] }
      : { codes: [REFUSED, 'no refusal'], states: [none, ack] });
  }
});

// A write placed just before a keyed write, each breaking the claim's continuity: a raw write of the build's own handle, a write
// carrying another key (another invocation's), and another process's write of the same file.
const interposers = {
  'a raw write of the same handle': (ctx, a) => ctx.real.noteAttemptDispatch(a.token, a.sendWindow.epoch),
  'another key\'s write': (ctx, a) => ctx.real.noteAttemptDispatch(a.token, a.sendWindow.epoch, Object.freeze({})),
  'another process\'s write': (ctx, a) => openManagedContext({ workspaceDir: ctx.dir, environment: ENV, appUniqueName: APP, solutionUniqueName: SOL }).store.noteAttemptDispatch(a.token, a.sendWindow.epoch),
};

test('a write that breaks the claim\'s continuity just before the acknowledgement: it is refused as lost ownership, before anything is written', async () => {
  const r = {};
  for (const [name, interpose] of Object.entries(interposers)) {
    await grantLease(async (ctx) => {
      let code;
      await settled(ctx.runFeature(viewOf(ctx, { port: compositeOf([created()]), body: async ({ facet, run }) => {
        await run({ kind: 'view', key: KEY });
        interpose(ctx, attemptOf(ctx));
        const revision = ctx.real.snapshot().envelope.revision;
        code = codeOf(() => facet.acknowledgeFailedCreate());
        r[name] = { code, written: ctx.real.snapshot().envelope.revision !== revision };
        throw new Error('the readback failed');
      } })));
      r[name].state = stateOf(ctx);
    });
  }
  const refused = { code: 'managed-settlement-pending', written: false, state: { phase: 'sending', acknowledgedRoot: false } };
  assert.deepEqual(r, Object.fromEntries(Object.keys(interposers).map((k) => [k, refused])));
});

test('a created answer that arrives after its apply settled records nothing: the facet kept from it is refused and writes nothing', async () => {
  await grantLease(async (ctx) => {
    const late = deferred();
    let [kept, pending] = [null, null];
    await settled(ctx.runFeature(viewOf(ctx, { port: compositeOf([late.promise]), body: async ({ facet, run }) => {
      kept = facet;
      pending = run({ kind: 'view', key: KEY });
      throw new Error('the apply stopped before its create answered');
    } })));
    late.resolve(created());
    assert.deepEqual(await pending, created(), 'the port\'s own answer is handed back');
    assert.equal(codeOf(() => kept.acknowledgeFailedCreate()), REFUSED);
    assert.deepEqual(stateOf(ctx), { phase: 'sending', acknowledgedRoot: false });
  });
});

test('a stable runner that writes with no create port observer is not composed: refused before its attempt is prepared; one that plans nothing is not refused; a port is bound once', async () => {
  const r = {};
  for (const family of ['view', 'chart']) {
    await grantLease(async (ctx) => {
      const status = await settled(ctx.runFeature(ctx.feature({ family, key: KEY, knownScopes: [ACCOUNT], plan: async () => ({ root: { kind: family, key: KEY, id: MAIN }, expected: { proofVersion: 1, proofSchema: `${family}-v1`, rootId: MAIN, baseProofSha256: null, sentProjectionSha256: H('b'), preservationSha256: H('c'), baseObservation: null, children: [] }, declarationSha256: H('e'), publication: { scope: ACCOUNT, state: 'owed' } }) })));
      r[family] = { status, attempts: ctx.real.snapshot().envelope.attempts.length, sent: ctx.seen.length };
    });
  }
  await grantLease(async (ctx) => {
    const out = await ctx.runFeature(ctx.feature({ family: 'view', key: KEY, knownScopes: [ACCOUNT], plan: async () => ({ noop: true }) }));
    r.noop = out.result;
  });
  await grantLease(async (ctx) => {
    const codes = [];
    await settled(ctx.runFeature(viewOf(ctx, { seal: (bind) => { bind(compositeOf([])); codes.push(codeOf(() => bind(compositeOf([])))); return async () => { throw new Error('stop'); }; } })));
    r.bound = codes;
  });
  await grantLease(async (ctx) => { r.sealed = await settled(ctx.runFeature(viewOf(ctx, { seal: () => 'not an apply' }))); });
  await grantLease(async (ctx) => { r.port = await settled(ctx.runFeature(viewOf(ctx, { seal: (bind) => { bind({ run: async () => created() }); return async () => ({}); } }))); });
  const NOT = TERMINAL_CODES.NOT_COMPOSED;
  assert.deepEqual(r, { view: { status: NOT, attempts: 0, sent: 0 }, chart: { status: NOT, attempts: 0, sent: 0 }, noop: { noop: true }, bound: [REFUSED], sealed: NOT, port: NOT });
});

test('a stable runner is sealed once, before its attempt is prepared: one that binds no port, answers no apply or binds a port without protects is not composed, nothing prepared', async () => {
  const r = {};
  const seals = {
    'binds no port': () => async () => ({}),
    'answers no apply': (bind) => { bind(compositeOf([])); return 'not an apply'; },
    'binds a port without protects': (bind) => { bind({ run: async () => created() }); return async () => ({}); },
    'binds, then answers its apply': (bind) => { bind(compositeOf([])); return async () => { throw new Error('stop'); }; },
  };
  for (const [name, seal] of Object.entries(seals)) {
    await grantLease(async (ctx) => {
      const at = [];
      const status = await settled(ctx.runFeature(viewOf(ctx, { seal: (bind) => { at.push(ctx.real.snapshot().envelope.attempts.length); return seal(bind); } })));
      r[name] = { status: name.startsWith('binds, then') ? 'its apply ran' : status, sealed: at, attempts: ctx.real.snapshot().envelope.attempts.length };
    });
  }
  const NOT = { status: TERMINAL_CODES.NOT_COMPOSED, sealed: [0], attempts: 0 };
  assert.deepEqual(r, { 'binds no port': NOT, 'answers no apply': NOT, 'binds a port without protects': NOT, 'binds, then answers its apply': { status: 'its apply ran', sealed: [0], attempts: 1 } });
});

test('an acknowledgement spent on its failure path cannot answer a normal return: the apply is refused, one saved note, no membership sent', async () => {
  let real = null;
  const saves = [];
  await grantLease(async (ctx) => {
    real = ctx.real;
    const feature = {
      ...viewOf(ctx, { port: compositeOf([created()]), body: async ({ facet, run }) => {
        await run({ kind: 'view', key: KEY });
        facet.acknowledgeFailedCreate();
        return { sent: true };
      } }),
      ensureMembership: async (arg, m) => { if (m) await m.addSolutionComponent({ componentId: MAIN, componentType: 26, solutionUniqueName: SOL }); },
    };
    const status = await settled(ctx.runFeature(feature));
    assert.deepEqual({ status, saves, state: stateOf(ctx), sent: ctx.seen.length }, { status: REFUSED, saves: ['saved'], state: { phase: 'saved', acknowledgedRoot: true }, sent: 0 });
  }, { override: { noteSaved: (...a) => { saves.push((a[1] && a[1].phase) || 'saved'); return real.noteSaved(...a); } } });
});
