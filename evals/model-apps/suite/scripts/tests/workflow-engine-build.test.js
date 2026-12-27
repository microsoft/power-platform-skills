'use strict'; // @test area=features layer=root kind=behaviour

// A declared business rule and a declared business process flow built through the engine entry, its operations carrying the
// lease's workflow port: each create and each conditional activation is sent through the child the port hands its effect, the store
// the owner latched is bound by the port (no store is handed in), nothing is pushed on the lease's own SDK, and each settlement's
// managed lifecycle is run by the lease's bound runner for the provision base, on the lease's own dispatch: inside its apply every
// note and send goes through the keyed facet that runner hands it. The engine route builds them as today's route does: the same
// workflow requests, in the same order, fresh and after an activation whose answer was lost. Today's route is pinned beside it: it
// never reads a workflow port and hands the settlement no workflow effect.

const test = require('node:test');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const { noRootReads } = require('./helpers/build-root-witness.js');
// The engine host's own readers part: a reclaim of a refused activation reads and replans in its private workspace (workflowReclaim).
const { engineBuildParts } = require('../../../../../plugins/model-apps/scripts/host/engine-build-parts.js');
const { TERMINAL_CODES } = require('../../../../../plugins/model-apps/engine/gates/build-ports.js');
const { createWorkflowWire, ORIGIN } = require('./helpers/workflow-wire.js');
const { sdkOver } = require('./helpers/managed-wire.js');
const { makeTempDir } = require('./helpers/temp-dirs.js');
const { familiesThrough, ownFamilies, FAMILIES } = require('./helpers/sdk-views.js');
const { createPublicationBarrier } = require('../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
const { createAttemptSendObserver } = require('../../../../../plugins/model-apps/scripts/host/managed-feature-contract.js');
const { createDeferredWorkflowGate } = require('../../../../../plugins/model-apps/scripts/host/deferred-workflow-gate.js');
const { runSdkBuild, openBuildBindingGroups } = require('../../../../../plugins/model-apps/scripts/host/sdk-build.js');
const { workflowLifecycleRunner } = require('../../../../../plugins/model-apps/scripts/host/workflow-drive.js');
const { isTransientHalt } = require('../../../../../plugins/model-apps/scripts/build-model-app.js');
const rules = require('../../../../../plugins/model-apps/scripts/host/rule-settlement.js');
const flows = require('../../../../../plugins/model-apps/scripts/host/bpf-settlement.js');
// The two routes' builds of one declared rule or flow (`engineBuild`, `todayBuild`), shared with the hard-cut child.
const { RULE, FLOW, AS, SPEC, declared, chain, engineBuild, todayBuild, CUTS, cutThenReopen, withReuseWitness, blockedByReuse } = require('./helpers/workflow-reclaim-cut.js');

for (const kind of ['rule', 'bpf']) {
  const as = AS[kind];
  test(`a declared ${kind} built through the engine entry is created and activated through the workflow port's child, the latched store bound by the port`, async () => {
    const r = await engineBuild(as);
    assert.ifError(r.err);
    assert.deepEqual(r.used.sent, ['provision.pushPrepared', 'raw.patchIfMatch'], 'both writes go through the child');
    assert.equal(r.made.length, 2, `${r.made}`);
    assert.match(r.made[0], as.create);
    assert.match(r.made[1], /^PATCH \/workflows\([0-9a-f-]{36}\)$/);
    assert.ok(!r.read.includes('pushPrepared'), 'nothing is pushed on the lease\'s own SDK');
    assert.deepEqual(r.used.binds, [0, 0], 'the port binds the latched store as the build opens, and the phase asks it again; none is handed in');
    assert.ok(r.store.readGroup(as.family, as.key).committed.records.length > 0, 'the settlement committed');
  });

  // The runner hands the membership step its own port once the apply's window has closed: the solution component is added through
  // it, once, and never through the lease's SDK.
  test(`a declared ${kind} built through the engine entry is added to its solution once, through the runner's membership port`, async () => {
    const r = await engineBuild(as);
    assert.ifError(r.err);
    assert.deepEqual(r.sent.filter((m) => /AddSolutionComponent/.test(m)), ['POST /AddSolutionComponent']);
    assert.ok(!r.read.includes('addSolutionComponent'), 'nothing is added on the lease\'s own SDK');
  });

  test(`a declared ${kind} on the engine route whose operations carry no workflow port stops before any write, a port in the caller's options unused`, async () => {
    const r = await engineBuild(as, { portOf: () => ({}), caller: (port) => ({ workflow: port }) });
    assert.match(chain(r.err || (r.out && r.out.error)), /workflow-state-path-unavailable/);
    assert.deepEqual(r.made, [], 'nothing was written');
    assert.deepEqual(r.used, { sent: [], binds: [], effects: [], keyed: [] }, 'the caller\'s port is neither bound nor used');
  });

  // The port answers each bind in turn from `answers` (a value, or 'throw' for a lease that is no longer running), after
  // binding for real, so the order the build asks it in decides the outcome.
  const answering = (...answers) => (port) => ({
    workflow: Object.freeze({
      effect: port.effect,
      bindStore: () => {
        const real = port.bindStore();
        const a = answers.length ? answers.shift() : real;
        if (a === 'throw') throw Object.assign(new Error('the lease is no longer running'), { code: 'lease-finished' });
        return a;
      },
    }),
  });
  for (const [what, answers] of [['can no longer bind when its phase asks', [true, 'throw']], ['answers that its family is off', [false, false]]]) {
    test(`a declared ${kind} on the engine route whose workflow port ${what} stops typed before any write`, async () => {
      const r = await engineBuild(as, { portOf: answering(...answers) });
      const stop = r.err || (r.out && r.out.error);
      assert.match(chain(stop), /workflow-state-path-unavailable/);
      assert.equal(stop.phase, as.phase, 'the phase stops, not the build\'s opening');
      assert.deepEqual(r.made, [], 'nothing was written');
      assert.deepEqual(r.used.sent, []);
    });
  }

  test(`today's route never reads a workflow port, hands the ${kind} settlement no workflow effect and reads no runner from its input`, async (t) => {
    const mod = kind === 'rule' ? rules : flows;
    const name = kind === 'rule' ? 'settleDeclaredRule' : 'settleDeclaredBpf';
    const settle = mod[name];
    const inputs = [];
    const read = [];
    t.mock.method(mod, name, (...args) => { inputs.push(args); return settle(new Proxy(args[0], { get: (o, key) => { read.push(String(key)); return Reflect.get(o, key); } }), ...args.slice(1)); });
    const wire = createWorkflowWire();
    const barrier = createPublicationBarrier();
    const sendObserver = createAttemptSendObserver();
    const workflowEffectGate = createDeferredWorkflowGate();
    const { sdk } = await sdkOver(wire, { barrier, observer: sendObserver, workflowEffectGate });
    const dir = makeTempDir('wf-today-build-');
    const asked = [];
    const opts = new Proxy({
      sdk, apply: true, publish: false, workspaceDir: dir, appDir: dir, env: ORIGIN, warn: () => {},
      phases: [as.phase], publicationBarrier: barrier, sendObserver, workflowEffectGate,
    }, { get: (o, key) => { asked.push(String(key)); return Reflect.get(o, key); } });
    const mark = wire.log.length;
    await declared(as, () => runSdkBuild({ ...SPEC, ...as.extra }, opts));
    assert.equal(wire.log.slice(mark).filter((c) => c.method !== 'GET' && /\/workflows/.test(c.url)).length, 2, 'the create and the activation went out');
    assert.ok(!asked.includes('workflow'), 'no workflow port is read from the options');
    assert.equal(inputs.length, 1);
    assert.ok(!('workflowEffect' in inputs[0][0]), 'the settlement is handed no workflow effect');
    assert.equal(inputs[0][1], undefined, 'nor a bound runner: its lifecycle is runManagedFeature with the build\'s own observer');
    assert.ok(read.length > 0 && !read.includes('runFeature'), 'the settlement reads no runner from its input');
  });
}

// Both declared kinds in one engine build: each settlement runs its managed lifecycle on the one runner the lease carries for the
// provision base (its sends go through the provision SDK), each attempt marked, windowed on the lease's own dispatch, applied, closed,
// durably committed and ended, in that order, one settlement after the other. What only the build supplies — the store, an owner,
// a send observer, a barrier (which would carry the attempt's holds and releases instead of the latched store) — is never handed in.
const BOTH = { features: ['rules', 'bpf'], phases: ['business-rules', 'business-process-flows'], extra: { businessRules: [RULE], businessProcessFlows: [FLOW] } };
const LIFECYCLE = (family) => ['markSending', 'window', `apply ${family}`, 'close', 'commit', 'commitGroup', 'end'];
test('a declared rule and a declared flow in one engine build each run on the lease\'s provision runner: mark, window, apply, close, durable commit, end, in order', async (t) => {
  const settled = [];
  for (const [mod, name] of [[rules, 'settleDeclaredRule'], [flows, 'settleDeclaredBpf']]) {
    const settle = mod[name];
    t.mock.method(mod, name, (input, run) => { settled.push(run); return settle(input, run); });
  }
  const asked = [];
  const handed = [];
  const runners = new Map();
  const bound = (real) => ({ ...real, runners: (base) => {
    asked.push(base);
    if (!runners.has(base)) { const run = real.runners(base); runners.set(base, (feature) => { handed.push(feature); return run(feature); }); }
    return runners.get(base);
  } });
  const r = await engineBuild(BOTH, { bound });
  assert.ifError(r.err || (r.out && r.out.error));
  assert.deepEqual(r.trace, [...LIFECYCLE('rule'), ...LIFECYCLE('bpf')]);
  assert.deepEqual(asked, ['provision', 'provision']);
  assert.equal(settled.length, 2);
  assert.ok(settled.every((run) => run === runners.get('provision')), 'both settlements are handed the provision base\'s runner');
  assert.equal(handed.length, 2);
  for (const feature of handed) {
    assert.deepEqual(['store', 'barrier', 'sendObserver', 'dispatchOwner'].filter((k) => Object.hasOwn(feature, k)), [], `${feature.family}: nothing the build supplies`);
  }
  assert.equal(r.made.length, 4, `${r.made}`);
  for (const as of [AS.rule, AS.bpf]) assert.ok(r.store.readGroup(as.family, as.key).committed.records.length > 0, `${as.family} committed`);
});

// The store, owner and send observer are the build's to supply on the engine route. A settlement handed an observer of its own
// passes it on, unstripped, and the lease's runner refuses the attempt before it is prepared, marked or sent; an owner named in a
// feature is refused the same way.
for (const [kind, mod, name] of [['rule', rules, 'settleDeclaredRule'], ['bpf', flows, 'settleDeclaredBpf']]) {
  test(`an engine ${kind} settlement handed its own send observer is refused by the lease's runner, nothing prepared, marked or sent`, async (t) => {
    const settle = mod[name];
    t.mock.method(mod, name, (input, ...rest) => settle({ ...input, sendObserver: createAttemptSendObserver() }, ...rest));
    const r = await engineBuild(AS[kind]);
    assert.match(chain(r.err || (r.out && r.out.error)), new RegExp(`${TERMINAL_CODES.REFUSED}.*'sendObserver' is the build's to supply`));
    assert.deepEqual(r.trace, [], 'nothing was marked');
    assert.deepEqual([r.made, r.used.sent], [[], []], 'nothing was sent');
    assert.deepEqual(r.store.snapshot().envelope.attempts, [], 'nothing was prepared');
  });
}
test('a feature naming its own dispatch owner, run on the runner an engine settlement was handed, is refused before anything is marked', async (t) => {
  const settle = rules.settleDeclaredRule;
  const refusals = [];
  t.mock.method(rules, 'settleDeclaredRule', async (input, run) => {
    const runner = workflowLifecycleRunner({ runFeature: run, workflowEffect: input.workflowEffect, halt: input.halt, phase: input.phase, label: input.label });
    const owned = { phase: input.phase, family: 'rule', key: 'owned', label: input.label, knownScopes: [], knownIds: [], halt: input.halt, dispatchOwner: Object.freeze({}), apply: async () => { refusals.push('applied'); } };
    await runner(owned).then(() => refusals.push('ran'), (err) => refusals.push(err.code));
    return settle(input, run);
  });
  const r = await engineBuild(AS.rule);
  assert.ifError(r.err || (r.out && r.out.error));
  assert.deepEqual(refusals, [TERMINAL_CODES.REFUSED]);
  assert.deepEqual(r.trace, LIFECYCLE('rule'), 'only the settlement\'s own attempt was marked');
});

for (const kind of ['rule', 'bpf']) {
  // A lease with no carrier at all is refused by the engine entry before the body runs, so no phase is reached.
  test(`a declared ${kind} on the engine route whose lease carries no bound runner is refused before anything is prepared, marked or sent`, async () => {
    const r = await engineBuild(AS[kind], { bound: () => undefined });
    assert.match(chain(r.err || (r.out && r.out.error)), /build-ops-refused/);
    assert.deepEqual(r.trace, [], 'no lifecycle ran');
    assert.deepEqual([r.made, r.used.sent], [[], []], 'nothing was sent');
    assert.deepEqual(r.store.snapshot().envelope.attempts, [], 'nothing was prepared');
  });
}

// A carrier that answers no runner for the provision base is one wiring fault, whatever form it takes, so it is one typed stop:
// the common adapter's, raised through the settlement's own halt before anything is prepared, marked or sent. A carrier with no
// `runners` member at all never reaches the build: the engine entry refuses it as it is sealed, before the run begins.
const CARRIER_FAULTS = {
  'answers a runner that is not a function': (real) => ({ ...real, runners: () => 'provision' }),
  'answers a runner for another base only': (real) => ({ ...real, runners: (base) => (base === 'sdk' ? real.runners(base) : undefined) }),
  'refuses past its lease': (real) => ({ ...real, runners: () => { throw Object.assign(new Error('the lease has finished'), { code: TERMINAL_CODES.LEASE }); } }),
};
for (const kind of ['rule', 'bpf']) {
  test(`a declared ${kind} on the engine route whose carrier hands no runners is refused as the entry is sealed`, async () => {
    await assert.rejects(engineBuild(AS[kind], { bound: (real) => ({ ...real, runners: undefined }) }), { code: 'build-ops-refused' });
  });
  for (const [fault, bound] of Object.entries(CARRIER_FAULTS)) {
    test(`a declared ${kind} on the engine route whose carrier ${fault} stops with the common adapter's one code, nothing prepared, marked or sent`, async () => {
      const r = await engineBuild(AS[kind], { bound });
      const stop = r.err || (r.out && r.out.error);
      assert.equal(stop && stop.code, 'not-composed', chain(stop));
      assert.deepEqual(r.trace, [], 'no lifecycle ran');
      assert.deepEqual([r.made, r.used.sent], [[], []], 'nothing was sent');
      assert.deepEqual(r.store.snapshot().envelope.attempts, [], 'nothing was prepared');
    });
  }
}

test('the runner a settlement was handed refuses once its lease has finished', async (t) => {
  const kept = [];
  const settle = rules.settleDeclaredRule;
  t.mock.method(rules, 'settleDeclaredRule', (input, run) => { kept.push(run); return settle(input, run); });
  const r = await engineBuild(AS.rule);
  assert.ifError(r.err);
  assert.equal(kept.length, 1);
  await assert.rejects(kept[0]({ phase: 'business-rules' }), { code: TERMINAL_CODES.LEASE });
});

// A rule's write an earlier run started and never proved: its attempt is sending and its state effect is recorded, while the
// spec no longer declares the rule. The effect keeps the rule's row screened, so the store is still bound to the workflow gate.
const H = (c) => c.repeat(64);
function storedEffect(store) {
  const key = rules.ruleKey(RULE);
  const id = '33333333-3333-4333-8333-333333333333';
  const attempt = store.prepareAttempt({ family: 'rule', key, baseGeneration: null, root: { kind: 'business-rule', key, id }, knownScopes: [], declarationSha256: H('e') });
  store.markSending(attempt, { proofVersion: 1, proofSchema: 'rule-v1', rootId: id, baseProofSha256: null, sentProjectionSha256: H('b'), preservationSha256: H('c'), baseObservation: null, children: [] });
  store.recordWorkflowEffect({ attemptToken: attempt, baseGeneration: null, family: 'rule', key, rowId: id, effect: 'state', request: { method: 'PATCH', shape: 'workflow-patch' }, desiredState: 'Active', expectedVersion: 'W/"7"' });
}

test('an engine build that declares no rule or flow, its store holding no workflow effect, never touches the workflow port', async () => {
  const touched = [];
  const r = await engineBuild(AS.rule, { spec: SPEC, portOf: (port) => ({ workflow: new Proxy(port, { get: (t, key) => { touched.push(String(key)); return Reflect.get(t, key); } }) }) });
  assert.ifError(r.err);
  assert.deepEqual(touched, [], 'the port is neither bound nor read');
  assert.deepEqual(r.sent, []);
});

test('an engine build whose store holds an unproved workflow effect, no rule or flow declared, binds the latched store through the port and sends nothing for it', async () => {
  const r = await engineBuild(AS.rule, { spec: SPEC, seed: storedEffect });
  assert.deepEqual(r.used.binds, [0], 'the port binds the latched store once, as the build opens');
  assert.deepEqual(r.made, [], 'nothing is sent for the earlier run\'s effect');
  assert.ifError(r.err);
});

test('an engine build whose store holds an unproved workflow effect stops typed, before any request, when the port cannot bind (nothing latched)', async () => {
  const r = await engineBuild(AS.rule, { spec: SPEC, seed: storedEffect, latch: false });
  assert.ok(r.err, 'the build stops');
  assert.equal(r.err.code, 'workflow-state-path-unavailable', chain(r.err));
  assert.equal(r.err.phase, 'preflight');
  assert.equal(r.err.transient, false, 'a run again does not clear it');
  assert.ok(r.err.cause && r.err.cause.code, 'the port\'s refusal is its cause');
  assert.deepEqual(r.used.binds, [0]);
  assert.deepEqual(r.sent, [], 'nothing was sent');
});

// The stop's retry policy is its own, never the words of what it wraps: a port that fails to bind with a failure that reads as a
// transient service error is still a wiring fault of this attempt, which running the build's phases again cannot cure.
test('an engine build whose workflow port fails to bind with a transient-looking failure stops typed and is never run again', async () => {
  const failing = (port) => ({ workflow: Object.freeze({ effect: port.effect, bindStore: () => { throw Object.assign(new Error('SQL Timeout 503 try again later'), { code: 'ECONNRESET', statusCode: 503 }); } }) });
  const r = await engineBuild(AS.rule, { spec: SPEC, seed: storedEffect, portOf: failing });
  assert.equal(r.err && r.err.code, 'workflow-state-path-unavailable', chain(r.err));
  assert.equal(isTransientHalt(r.err), false, 'the build\'s loop does not run it again');
  assert.deepEqual(r.sent, [], 'nothing was sent');
});


// One route's workflow requests over one rule and one flow: run fresh, the rule's activation is lost before the service carries it
// out, so the run stops with that effect recorded and unconfirmed; the activation then arrives late, and the run is resumed.
async function freshThenResumed(run) {
  const wire = createWorkflowWire();
  const dir = makeTempDir('wf-routes-');
  wire.script((e) => e.method === 'PATCH', { error: 'socket hang up', code: 'ECONNRESET', unapplied: true });
  const first = await run({ wire, dir });
  const late = wire.log.find((e) => e.method === 'PATCH');
  await wire.request({ method: late.method, url: late.url, headers: late.headers, body: JSON.stringify(late.body) });
  const mark = wire.log.length;
  const second = await run({ wire, dir });
  return { first, second, lines: [wire.lines().slice(0, mark - 1), wire.lines(mark)] };
}

test('a declared rule and a declared flow build on the engine route with today\'s requests, fresh and after a lost activation, which is proved and never sent again', async () => {
  const today = await freshThenResumed((at) => todayBuild(BOTH, at));
  const engine = await freshThenResumed((at) => engineBuild(BOTH, at));
  const stop = (r) => chain(r.err || (r.out && r.out.error));
  for (const r of [today, engine]) {
    assert.match(stop(r.first), /managed-settlement-pending/, 'the lost activation stops the first run');
    assert.doesNotMatch(stop(r.first), /build-ops-refused/);
    assert.equal(stop(r.second), '', 'the resumed run builds');
    assert.deepEqual(r.lines[1].filter((l) => l.startsWith('PATCH')), ['PATCH workflows(<id>)'], 'only the flow is activated: the rule\'s activation is not sent again');
  }
  assert.deepEqual(engine.lines[0], today.lines[0], 'the fresh run sends and reads what today\'s route does');
  assert.deepEqual(engine.lines[1], today.lines[1], 'the resumed run sends and reads what today\'s route does');
});
// A rule whose create the environment refuses as switched off is skipped: inside its claimed apply the refusal is noted through
// the keyed facet, and the next run sends the same create once more under its own record through the facet's entrance — never
// the store or port the settlement was made with — with the requests today's route makes.
test('a rule refused as switched off is skipped through the keyed facet on the engine route, and its create is sent again once through it, with today\'s requests', async () => {
  const off = { statusCode: 400, body: { error: { code: '0x80040216', message: 'Business rules are not enabled' } }, unapplied: true };
  const twice = async (run) => {
    const wire = createWorkflowWire();
    const dir = makeTempDir('wf-skip-');
    wire.script((e) => /CreateProcess/.test(e.path), off);
    const first = await run({ wire, dir });
    const mark = wire.log.length;
    const second = await run({ wire, dir });
    return { first, second, lines: [wire.lines().slice(0, mark), wire.lines(mark)] };
  };
  const as = { ...AS.rule, phases: [AS.rule.phase] };
  const today = await twice((at) => todayBuild(as, at));
  const engine = await twice((at) => engineBuild(as, at));
  const stop = (r) => chain(r.err || (r.out && r.out.error));
  for (const r of [today, engine]) assert.deepEqual([stop(r.first), stop(r.second)], ['', ''], 'both runs build');
  assert.ok(engine.first.used.keyed.includes('noteEffectOutcome'), `the refusal is noted through the facet: ${engine.first.used.keyed}`);
  assert.deepEqual(engine.first.used.effects, ['keyed'], 'the refused create went through the facet');
  assert.deepEqual(engine.second.used.effects, ['keyed', 'keyed'], 'the create sent again, then its activation, through the facet');
  assert.deepEqual(engine.second.made.map((m) => m.split(' ')[0]), ['POST', 'PATCH']);
  assert.deepEqual(engine.lines, today.lines, 'both runs send and read what today\'s route does');
});

// The claim's continuity is the witness of the late activation: a write the apply makes on the latched store itself (here its
// `state-pending` note, without the invocation's key) between the create and the activation breaks it, and the activation's mark
// is refused under the lease it would write in, with nothing marked or sent — the write through the keyed facet is what lets it
// leave. A refused mark fails the effect's scope, which keeps it: the lease's retirement reports it, typed.
const BROKEN = 'managed-settlement-pending: another write broke the claim this invocation holds of the attempt; nothing was written';
const scopeKept = (r) => ((r.err && r.err.cleanup) || []).map((c) => `${c.error.code}: ${c.error.message}`);
for (const kind of ['rule', 'bpf']) {
  test(`a ${kind} whose apply writes its state-pending note on the latched store itself has its activation refused unsent`, async () => {
    let latched = null;
    let notes = 0;
    const raw = (keyed) => keyed && Object.freeze({ ...keyed, store: Object.freeze({ ...keyed.store, noteSaved: (token, note) => { notes += 1; return latched.noteSaved(token, note); } }) });
    const [wire, dir] = [createWorkflowWire(), makeTempDir('wf-latched-note-')];
    const r = await catching(engineBuild)(AS[kind], {
      wire, dir,
      seed: (store) => { latched = store; },
      bound: (real) => Object.freeze({ ...real, runners: (base) => { const run = real.runners(base); return (feature) => run({ ...feature, apply: (arg, keyed) => feature.apply(arg, raw(keyed)) }); } }),
    });
    assert.deepEqual(wire.log.filter((e) => e.method !== 'GET').map((e) => e.method), ['POST'], 'only the create left');
    assert.deepEqual(scopeKept(r), [BROKEN], 'the activation is refused at its mark, before it leaves');
    assert.equal(notes, 1, 'the note went to the latched store, not through the facet');
    const { envelope } = otherStore(AS[kind], dir).snapshot();
    const state = envelope.workflowEffects.find((e) => e.effect === 'state');
    assert.deepEqual([state.state, state.dispatchToken], ['definitely-unsent', null], 'nothing marked');
    assert.equal(envelope.attempts.length, 1, 'nothing is committed');
  });
}
// ----- An own activation the service refused 412 with the row left as it was proved. On the lease's runner a workflow write
// leaves only inside the window its invocation claimed; the next run's recovery holds no claim, so it may settle what a read
// proves but sends nothing itself. Only the lifecycle's reclaim, after one read finds the row still the Draft at the held ETag,
// takes a fresh claim and sends that one activation from its claimed apply. Today's route sends the activation once more from
// that recovery, as it always has. Counted at the physical port: the PATCHes that reached the wire, the effects opened, the
// attempt and its effects as the store keeps them.
const REFUSED_412 = { statusCode: 412, unapplied: true, body: { error: { code: '0x80060882', message: 'The version of the existing record doesn\'t match the RowVersion property provided.' } } };
// The row as the activation (a maker's, or this run's arriving late) leaves it: Active, at the next version.
const ACTIVATED = (row) => Object.assign(row, { statecode: 1, statuscode: 2, version: row.version + 1 });
const isActivation = (e) => e.method === 'PATCH' && e.body && e.body.statecode === 1;
const patchesFrom = (wire, from, to = wire.log.length) => wire.log.slice(from, to).filter((e) => e.method === 'PATCH').length;
const stopOf = (r) => chain(r.err || (r.out && r.out.error));
const keptOf = (r, as) => { const g = r.store.readGroup(as.family, as.key); return { attempt: g.pending && g.pending.token, effects: g.effects.map((e) => `${e.token} ${e.effect} ${e.state}`) }; };
const unclaimed = (r) => !r.trace.some((t) => t === 'window' || t === 'markSending' || t.startsWith('apply '));
// A run whose activation is answered by `first`, the row then changed by `between` (given the row and the first run), then the
// next run over the same workspace.
async function activationThenRerun(run, first, between = () => {}) {
  const wire = createWorkflowWire();
  const dir = makeTempDir('wf-activation-');
  wire.script(isActivation, first);
  const one = await run({ wire, dir });
  between([...wire.rows.values()].find((row) => row.statecode !== undefined) || [...wire.rows.values()][0], one);
  const mark = wire.log.length;
  const two = await run({ wire, dir });
  return { first: one, second: two, patches: [patchesFrom(wire, 0, mark), patchesFrom(wire, mark)], wire, mark };
}

for (const kind of ['rule', 'bpf']) {
  const as = { ...AS[kind], phases: [AS[kind].phase] };
  const noun = kind === 'rule' ? 'rule' : 'process flow';
  test(`a ${kind} activation refused 412 at the proved version is sent once more by the next run on both routes; on the engine route only under that run's own fresh claim`, async () => {
    const today = await activationThenRerun((at) => todayBuild(as, at), REFUSED_412);
    assert.deepEqual(today.patches, [1, 1], 'today\'s route: one activation per run');
    assert.match(stopOf(today.first), /a later run sends it again/);
    assert.equal(stopOf(today.second), '', 'today\'s route builds on the rerun');

    const engine = await activationThenRerun((at) => engineBuild(as, at), REFUSED_412);
    assert.deepEqual(engine.patches, [1, 1], 'the engine route: one activation per run');
    assert.match(stopOf(engine.first), /^managed-settlement-pending/);
    assert.match(stopOf(engine.first), /a later run sends it again/);
    assert.match(stopOf(engine.first), new RegExp(`activate the ${noun} yourself if it is as declared, then rerun`));
    assert.equal(stopOf(engine.second), '', 'the engine route builds on the rerun');
    assert.deepEqual(engine.second.used.effects, ['keyed'], 'the rerun\'s one activation went through its claimed apply\'s keyed facet');
  });

  for (const [what, first, between] of [
    ['refused 412, then activated by a maker', REFUSED_412, ACTIVATED],
    ['whose answer was lost, carried out late', { error: 'socket hang up', code: 'ECONNRESET', unapplied: true }, ACTIVATED],
  ]) {
    test(`a ${kind} activation ${what} is settled by the next run's recovery on the engine route with no activation sent and no claimed apply`, async () => {
      const engine = await activationThenRerun((at) => engineBuild(as, at), first, between);
      assert.match(stopOf(engine.first), /^managed-settlement-pending/);
      assert.equal(stopOf(engine.second), '', 'the rerun builds');
      assert.deepEqual(engine.patches, [1, 0], 'the rerun sends no activation');
      assert.deepEqual(engine.second.used.effects, [], 'no effect is opened');
      assert.ok(unclaimed(engine.second), `no window is claimed: ${engine.second.trace}`);
    });
  }

  for (const [what, between] of [
    ['its body changed by a maker', (row) => Object.assign(row, kind === 'rule' ? { description: 'Changed by a maker' } : { name: 'Ticket process (renamed elsewhere)' }, { version: row.version + 1 })],
    ['left Draft at another version', (row) => Object.assign(row, { version: row.version + 1 })],
  ]) {
    test(`a ${kind} activation refused 412 whose row is then ${what} is not sent from the next run on the engine route, and nothing new is recorded`, async () => {
      const engine = await activationThenRerun((at) => engineBuild(as, at), REFUSED_412, between);
      assert.deepEqual(engine.patches, [1, 0], 'the rerun sends no activation');
      assert.match(stopOf(engine.second), /^(create-completion-required|(rule|bpf)-drift)/);
      assert.deepEqual(engine.second.used.effects, [], 'no effect is opened');
      assert.ok(unclaimed(engine.second), `no window is claimed: ${engine.second.trace}`);
      assert.deepEqual(keptOf(engine.second, as), keptOf(engine.first, as), 'the attempt and its effects are kept as they were');
    });
  }
}

// The reclaim answers a refused activation before the recovery's `prove`, so the driver's refusal of an unclaimed write on the
// engine route is reached only when no reclaim is handed. Withholding the feature's Draft read keeps that refusal pinned: should
// the hand-off ever stop being supplied, the recovery must still send nothing outside a window its run claimed.
for (const kind of ['rule', 'bpf']) {
  const as = { ...AS[kind], phases: [AS[kind].phase] };
  test(`with no reclaim handed (its Draft read withheld) a ${kind}'s refused activation is not sent by the rerun's unclaimed recovery`, async () => {
    const strip = (f) => { const { activationPending, ...rest } = f; return rest; };
    const engine = await activationThenRerun((at) => engineBuild(as, { ...at, bound: wrapped(strip, []) }), REFUSED_412);
    assert.deepEqual(engine.patches, [1, 0], 'the rerun sends no activation');
    assert.match(stopOf(engine.second), /^managed-settlement-pending/);
    assert.match(stopOf(engine.second), /is not sent outside the window its run claims/);
    assert.deepEqual(engine.second.used.effects, [], 'no effect is opened');
    assert.ok(unclaimed(engine.second), `no window is claimed: ${engine.second.trace}`);
  });
}

// ----- The activation-only reclaim on the engine route. Every feature runner the lease binds is wrapped by `around` (what the
// lifecycle is handed), and every keyed facet a claimed apply is handed is kept in `facets`, so a test can reach a stale owner's.
const wrapped = (around, facets) => (real) => Object.freeze({ ...real, runners: (base) => {
  const run = real.runners(base);
  return typeof run === 'function' ? (feature) => run(around({ ...feature, apply: (arg, keyed) => { if (keyed) facets.push(keyed); return feature.apply(arg, keyed); } })) : run;
} });
const headerOf = (e, name) => (Object.entries(e.headers || {}).find(([k]) => k.toLowerCase() === name) || [])[1];
const groupOf = (store, as) => JSON.stringify(store.readGroup(as.family, as.key));
const refusalOf = async (fn) => { try { await fn(); } catch (e) { return e.code || e.message; } return null; };
for (const kind of ['rule', 'bpf']) {
  const as = { ...AS[kind], phases: [AS[kind].phase] };
  test(`with an activation-only reclaim, exactly one conditional PATCH under the new owner (${kind}): no create, and the stale owner sends nothing`, async () => {
    const facets = [];
    let held = null;
    const engine = await activationThenRerun((at) => engineBuild(as, { ...at, bound: wrapped((f) => f, facets) }), REFUSED_412, (_row, one) => {
      held = one.store.readGroup(as.family, as.key).effects.find((e) => e.effect === 'state');
    });
    assert.equal(stopOf(engine.second), '', 'the rerun builds');
    const rerun = engine.wire.log.slice(engine.mark);
    const patches = rerun.filter((e) => e.method === 'PATCH');
    assert.equal(patches.length, 1, 'one activation is sent');
    assert.ok(typeof held.expectedVersion === 'string' && held.expectedVersion, `the refused activation holds an ETag string: ${held.expectedVersion}`);
    assert.equal(headerOf(patches[0], 'if-match'), held.expectedVersion, 'it is held to that ETag, verbatim');
    assert.deepEqual(rerun.filter((e) => e.method === 'POST' && /\/workflows/.test(e.path)).map((e) => e.path), [], 'no create is sent');
    assert.deepEqual(engine.second.used.effects, ['keyed'], 'through the new owner\'s keyed facet');
    assert.ok(!engine.second.used.keyed.includes('recordWorkflowEffect'), `the stored activation is sent, no new one recorded: ${engine.second.used.keyed}`);
    assert.equal(engine.second.used.keyed.filter((m) => m === 'noteSaved').length, 1, 'its state-pending note goes through the new owner\'s facet');
    assert.equal(engine.second.trace.filter((t) => t === 'markSending').length, 1, 'one claim');
    const g = engine.second.store.readGroup(as.family, as.key);
    assert.ok(g.committed && !g.pending, 'the attempt is committed');
    assert.equal(facets.length, 2, 'one claimed apply per run');
    const from = engine.wire.log.length;
    assert.ok(await refusalOf(() => facets[0].store.noteSaved(held.attemptToken, { proof: null, acknowledgedRoot: true, phase: 'state-pending' })), 'the stale owner notes nothing');
    assert.ok(await refusalOf(() => facets[0].effect(held, () => { throw new Error('sent'); })), 'the stale owner opens nothing');
    assert.equal(engine.wire.log.length, from, 'and sends nothing');
  });

  test(`a write to the store between a ${kind}'s reclaim read and its claim refuses the claim: nothing marked, applied or sent, the attempt kept`, async () => {
    let latched = null;
    let kept = null;
    const other = '66666666-6666-4666-8666-666666666666';
    const write = (f) => (typeof f.activationPending !== 'function' ? f : { ...f, activationPending: async (o) => {
      const seen = await f.activationPending(o);
      const { root } = latched.readGroup(as.family, as.key).pending;
      latched.prepareAttempt({ family: as.family, key: 'other/written', baseGeneration: null, root: { kind: root.kind, key: 'other/written', id: other }, knownScopes: [], declarationSha256: 'e'.repeat(64) });
      return seen;
    } });
    const engine = await activationThenRerun((at) => engineBuild(as, { ...at, seed: (s) => { latched = s; }, bound: wrapped(write, []) }), REFUSED_412, (_row, one) => { kept = groupOf(one.store, as); });
    assert.deepEqual(engine.patches, [1, 0], 'the rerun sends no activation');
    assert.match(stopOf(engine.second), /managed-binding-generation-conflict/);
    assert.deepEqual(engine.second.used.effects, [], 'no effect is opened');
    assert.ok(!engine.second.trace.some((t) => t === 'window' || t.startsWith('apply ')), `no window, no apply: ${engine.second.trace}`);
    assert.equal(groupOf(engine.second.store, as), kept, 'the attempt and its effects are as the first run left them');
  });

  test(`a ${kind}'s row that moves between the reclaim's read and its claimed apply is not activated: the apply's own read refuses it`, async () => {
    let row = null;
    let kept = null;
    const move = (f) => (typeof f.activationPending !== 'function' ? f : { ...f, activationPending: async (o) => {
      const seen = await f.activationPending(o);
      row.version += 1;
      return seen;
    } });
    const engine = await activationThenRerun((at) => engineBuild(as, { ...at, bound: wrapped(move, []) }), REFUSED_412, (r, one) => { row = r; kept = keptOf(one, as); });
    assert.deepEqual(engine.patches, [1, 0], 'the rerun sends no activation');
    assert.match(stopOf(engine.second), /^create-completion-required/);
    assert.ok(engine.second.trace.includes(`apply ${as.family}`), 'the claimed apply ran');
    assert.deepEqual(engine.second.used.effects, [], 'no effect is opened');
    assert.deepEqual(keptOf(engine.second, as), kept, 'the attempt and its effects are kept');
  });
}

// Today's route over the same 412 and rerun, with every member read on its store, its send observer and its options recorded,
// and every module it requires. A reclaim of the refused activation is the engine route's alone, handed to the contract by the
// lifecycle as a private argument: today's route must read nothing it did not read before, never load the reclaim's module and make
// no private reclaim workspace.
async function todayRecorded(as, { wire, dir }, seen) {
  const Module = require('node:module');
  const barrier = createPublicationBarrier();
  const rec = (name, target) => new Proxy(Object.create(target), { get: (_t, k) => {
    seen[name].add(String(k));
    const v = Reflect.get(target, k);
    return typeof v === 'function' ? v.bind(target) : v;
  } });
  const sendObserver = rec('observer', createAttemptSendObserver());
  const workflowEffectGate = createDeferredWorkflowGate();
  const { sdk } = await sdkOver(wire, { barrier, observer: sendObserver, workflowEffectGate });
  const groups = openBuildBindingGroups({ ...SPEC, ...as.extra }, { apply: true, env: ORIGIN, workspaceDir: dir, appDir: dir, barrier });
  const bindingGroups = { ...groups, store: rec('store', groups.store) };
  const opts = rec('opts', { sdk, apply: true, publish: false, workspaceDir: dir, appDir: dir, env: ORIGIN, warn: () => {}, phases: as.phases, publicationBarrier: barrier, sendObserver, workflowEffectGate, bindingGroups });
  const load = Module._load;
  Module._load = function recorded(request, ...rest) { seen.loads.add(request); return load.call(this, request, ...rest); };
  try { return { out: await declared(as, () => runSdkBuild({ ...SPEC, ...as.extra }, opts)) }; } catch (err) { return { err }; } finally { Module._load = load; }
}
for (const kind of ['rule', 'bpf']) {
  const as = { ...AS[kind], phases: [AS[kind].phase] };
  test(`today's route over a ${kind} activation refused 412 and its rerun reads no new member, never loads the reclaim and makes no private workspace`, async (t) => {
    // Both settlements require the reclaim workspace's module (its privateDraft), so its load proves nothing: what the engine host's
    // private reader makes, one fresh memory storage per operation, is what today's route must never make.
    const made = t.mock.method(require('../../../../../plugins/model-apps/engine/support/memory-storage.js'), 'createMemoryStorage');
    const seen = { store: new Set(), observer: new Set(), opts: new Set(), loads: new Set() };
    let run = 0;
    const today = await activationThenRerun((at) => (run += 1) === 1 ? todayBuild(as, at) : todayRecorded(as, at, seen), REFUSED_412);
    assert.deepEqual(today.patches, [1, 1], 'today\'s route: one activation per run');
    assert.equal(stopOf(today.second), '', 'today\'s route builds on the rerun');
    assert.deepEqual([...seen.store].sort(), ['commitGroup', 'confirmEffect', 'incarnations', 'markEffectDispatching', 'noteAttemptDispatch', 'readGroup', 'snapshot']);
    assert.deepEqual([...seen.observer].sort(), ['installed', 'open', 'wrap']);
    assert.deepEqual([...seen.opts].sort(), ['allowDestructive', 'apply', 'authorizedAdoption', 'authorizedOverwrite', 'bindingGroups', 'buildLease', 'changedOnly',
      'concurrency', 'configurationQuarantineAcknowledgment', 'createdTables', 'creates', 'emit', 'env', 'environmentFingerprint', 'managedArtifacts', 'managedCreateGate',
      'owedLengths', 'phases', 'preResolvedLanguageCode', 'protectedConfiguration', 'provisionSdk', 'publicationBarrier', 'publicationSettle', 'publish', 'retryFreshRead',
      'sampleData', 'sdk', 'sendObserver', 'throttle', 'warn', 'workflowEffectGate', 'workspaceDir']);
    assert.ok(![...seen.loads].some((r) => /managed-activation-reclaim/.test(r)), 'the reclaim is not loaded');
    assert.equal(made.mock.callCount(), 0, 'and no private reclaim workspace is made (no memory storage)');
  });
}
// Today's route stages a create's local copy from the moment its clean check passes: a declaration whose compile then throws leaves
// the copy noted as staged, so the run's end inspects it again (the copy guard's restoreStaged, workflow-drive.js). Every SDK call
// is recorded, and the declaration throws only when read by the staging itself.
for (const kind of ['rule', 'bpf']) {
  test(`today's route notes a ${kind}'s copy staged before its declaration is compiled: a compile that throws leaves it inspected at the run's end`, async () => {
    const calls = [];
    const decl = kind === 'rule' ? RULE : FLOW;
    const field = kind === 'rule' ? 'conditionLogic' : 'stages';
    const faulty = new Proxy(decl, { get: (t, k) => {
      if (k === field && /stageCreate/.test(new Error().stack)) { calls.push('compile throws'); throw new Error('the declaration could not be compiled'); }
      return Reflect.get(t, k);
    } });
    const as = { ...AS[kind], phases: [AS[kind].phase], extra: kind === 'rule' ? { businessRules: [faulty] } : { businessProcessFlows: [faulty] } };
    const noted = (name, member) => (...a) => { calls.push(name); return member(...a); };
    const sdkOf = (sdk) => new Proxy(sdk, ownFamilies({ get: (t, k) => {
      if (k === FAMILIES) return familiesThrough(t, noted); // a call where the SDK places the member is recorded too
      const v = Reflect.get(t, k);
      return typeof v === 'function' ? (...a) => { calls.push(String(k)); return v.apply(t, a); } : v;
    } }));
    const wire = createWorkflowWire();
    const r = await todayBuild(as, { wire, dir: makeTempDir('wf-today-compile-'), sdkOf });
    assert.match(stopOf(r), /the declaration could not be compiled/);
    // A new flow also reads whether another flow holds its backing table (new_<name>) before it is staged.
    const reads = kind === 'bpf' ? ['queryRecords', 'queryRecords', 'queryRecords'] : ['queryRecords', 'queryRecords'];
    assert.deepEqual(calls, ['diffArtifact', ...reads, 'compile throws', 'diffArtifact'], 'checked, read, compiled, then inspected again');
    assert.deepEqual(wire.log.filter((e) => e.method !== 'GET').map(lineOf), [], 'nothing is written');
  });
}
// ----- The reclaim's store ledger and its rivals. Every write of the managed binding store is caught as the atomic writer hands it to
// the file system (apply-snapshot-store.js writeFileAtomic: openSync, writeFileSync(fd, text), renameSync) and parsed, so a test reads
// the revision ledger write by write. A transition is every field that changed, by path: the attempt under `attempt`, each effect
// under its kind; a dispatch token shows only whether it is held. The completion reserve's charge is kept apart (`used`).
async function ledgerOf(t, fn) {
  const envelopes = [];
  const real = fs.writeFileSync;
  const m = t.mock.method(fs, 'writeFileSync', function written(file, data, ...rest) {
    const text = Buffer.isBuffer(data) ? data.toString('utf8') : data;
    if (typeof text === 'string' && text.includes('"workflowEffects"')) {
      try { const e = JSON.parse(text); if (Number.isInteger(e.revision) && Array.isArray(e.attempts)) envelopes.push(e); } catch { /* not the store */ }
    }
    return real.call(this, file, data, ...rest);
  });
  try { return { result: await fn(), envelopes }; } finally { m.mock.restore(); }
}
const flat = (v, p, out) => {
  if (v !== null && typeof v === 'object' && Object.keys(v).length) for (const [k, x] of Object.entries(v)) flat(x, p ? `${p}.${k}` : k, out);
  else out[p] = p.endsWith('dispatchToken') && typeof v === 'string' ? '<held>' : JSON.stringify(v);
  return out;
};
function transitionsOf(envelopes, as) {
  const view = (env) => {
    const a = env.attempts.find((x) => x.family === as.family && x.key === as.key);
    const { revision, attempts, workflowEffects, ...rest } = env;
    return flat({ ...rest, attempt: a ? { ...a, completionReserve: undefined } : null, others: attempts.filter((x) => x !== a), ...Object.fromEntries(workflowEffects.map((e) => [e.effect, e])) }, '', {});
  };
  return envelopes.slice(1).map((next, i) => {
    const [x, y] = [view(envelopes[i]), view(next)];
    const a = envelopes[i].attempts.find((z) => z.family === as.family && z.key === as.key);
    const b = next.attempts.find((z) => z.family === as.family && z.key === as.key);
    if (a && !b) return `${next.revision} commit`;
    const changed = [...new Set([...Object.keys(x), ...Object.keys(y)])].filter((k) => x[k] !== y[k]).sort().map((k) => `${k} ${x[k]}->${y[k]}`);
    const used = a && b && a.completionReserve && b.completionReserve ? b.completionReserve.used - a.completionReserve.used : 0;
    return `${next.revision} ${changed.join(', ') || 'revision only'}${used ? ` (used +${used})` : ''}`;
  });
}

// A refused activation's rerun over `run` (`second`, given the wire, answers its activation), both runs' store writes caught: the
// ledger is the rerun's, from the last envelope the first run wrote. `around` wraps the rerun's features (`wrapped`).
async function reclaimLedger(t, as, { second = null, run = engineBuild, around = null, between = () => {} } = {}) {
  const envelopes = [];
  let n = 0;
  let from = 0;
  const engine = await activationThenRerun(async (at) => {
    if ((n += 1) === 2 && second) at.wire.script(isActivation, second);
    const opts = n === 2 && around ? { ...at, bound: wrapped(around(at), []) } : at;
    const caught = await ledgerOf(t, () => run(as, opts));
    if (n === 1) from = caught.envelopes.length;
    envelopes.push(...caught.envelopes);
    return caught.result;
  }, REFUSED_412, between);
  const seed = envelopes[from - 1];
  return { engine, seed, ledger: transitionsOf(envelopes.slice(from - 1), as).map((l) => l.replace(/"[0-9a-f]{64}"/g, '<sha>')) };
}
const { fingerprint } = require('../../../../../plugins/model-apps/engine/managed/managed-activation-reclaim.js');
// Another owner of the same workspace: a handle of its own, opened fresh so it reads the store as the disk now holds it.
const otherStore = (as, dir) => openBuildBindingGroups({ ...SPEC, ...as.extra }, { apply: true, env: ORIGIN, workspaceDir: dir, appDir: dir, barrier: createPublicationBarrier() }).store;
const pendingOf = (store, as) => store.snapshot().envelope.attempts.find((a) => a.family === as.family && a.key === as.key);
const stateOf = (store, as) => store.snapshot().envelope.workflowEffects.find((e) => e.family === as.family && e.key === as.key && e.effect === 'state');
// That owner's own reclaim of the attempt, against the store as `observation` fingerprinted it: its claim's epoch, or its refusal.
const rivalReclaim = (as, dir, observation) => {
  const store = otherStore(as, dir);
  const a = pendingOf(store, as);
  try { return store.markSending(a.token, a.expected, { observed: true, claim: 'reclaim', resumeObservation: observation(store) }, Object.freeze({})).epoch; } catch (e) { return e.code; }
};
const observed = (as) => (store) => fingerprint(store.snapshot().envelope, as.family, as.key);
// The rerun's features with hooks at the reclaim's windows: `read` after its Draft read (before its claim), `before` after its claim
// and before its claimed apply's state-pending note (the check), `after` after that note and before the activation is dispatched.
const windows = (hooks) => (f) => ({ ...f,
  ...(typeof f.activationPending === 'function' && hooks.read ? { activationPending: async (o) => { const seen = await f.activationPending(o); hooks.read(); return seen; } } : {}),
  apply: (arg, keyed) => f.apply(arg, keyed && Object.freeze({ ...keyed, store: Object.freeze({ ...keyed.store, noteSaved: (token, note) => {
    if (hooks.before) hooks.before(token);
    const r = keyed.store.noteSaved(token, note);
    if (hooks.after) hooks.after(token);
    return r;
  } }) })) });
const SAVED = (kind) => `attempt.phase "state-pending"->"saved", attempt.savedObservation.phase "state-pending"->"saved", attempt.savedObservation.proof null->undefined, `
  + `attempt.savedObservation.proof.expectedChildrenSha256 undefined->${kind === 'rule' ? 'null' : '<sha>'}, attempt.savedObservation.proof.preservationSha256 undefined-><sha>, `
  + `attempt.savedObservation.proof.savedSha256 undefined-><sha>, attempt.savedObservation.proof.semanticSha256 undefined-><sha> (used +${kind === 'rule' ? 321 : 383})`;
// A run whose lease's retirement may throw (a refused hand-off's count is its scope's cleanup), answered as its error.
const catching = (run) => async (...given) => { try { return await run(...given); } catch (err) { return { err }; } };
const settled = catching(engineBuild);
// The mark charges the dispatch token it holds, a UUID on both routes, so it costs the same on each.
const MARK = 'state.dispatchToken null-><held>, state.state "definitely-unsent"->"dispatching" (used +28)';
const UNSENT = 'state.dispatchToken <held>->null, state.state "dispatching"->"definitely-unsent"';
for (const kind of ['rule', 'bpf']) {
  const as = { ...AS[kind], phases: [AS[kind].phase] };
  test(`a ${kind} reclaim's store ledger: its state-pending note writes nothing, so every write changes a field (activated 12→19, refused again 12→17)`, async (t) => {
    const R = await reclaimLedger(t, as);
    assert.equal(stopOf(R.engine.second), '', 'the rerun builds');
    assert.deepEqual(R.engine.patches, [1, 1]);
    assert.equal(R.seed.revision, 12);
    assert.deepEqual(R.ledger, ['13 attempt.sendWindow.epoch 1->2', `14 ${MARK}`, '15 attempt.sendWindow.possible 1->2', '16 state.state "dispatching"->"confirmed"', `17 ${SAVED(kind)}`, '18 attempt.sendWindow.possible 2->3', '19 commit']);
    const F = await reclaimLedger(t, as, { second: REFUSED_412 });
    assert.match(stopOf(F.engine.second), /^managed-settlement-pending/);
    assert.deepEqual(F.engine.patches, [1, 1]);
    assert.equal(F.seed.revision, 12);
    assert.deepEqual(F.ledger, ['13 attempt.sendWindow.epoch 1->2', `14 ${MARK}`, '15 attempt.sendWindow.possible 1->2', '16 attempt.sendWindow.notStarted 1->2, attempt.sendWindow.possible 2->1', `17 ${UNSENT}`]);
    // Today's route over the same runs, which the reclaim never reaches: as it was.
    assert.deepEqual((await reclaimLedger(t, as, { run: todayBuild })).ledger, [`13 ${MARK}`, '14 state.state "dispatching"->"confirmed"', '15 commit']);
    assert.deepEqual((await reclaimLedger(t, as, { run: todayBuild, second: REFUSED_412 })).ledger, [`13 ${MARK}`, `14 ${UNSENT}`]);
  });

  test(`a rival reclaim of a ${kind} between its Draft read and its claim refuses ours: nothing written or sent by it, the rival's claim held`, async (t) => {
    let rival = null;
    const r = await reclaimLedger(t, as, { around: ({ dir }) => windows({ read: () => { rival = rivalReclaim(as, dir, observed(as)); } }) });
    assert.equal(rival, 2, 'the rival claims first');
    assert.deepEqual(r.engine.patches, [1, 0], 'ours sends no activation');
    assert.match(stopOf(r.engine.second), /managed-binding-generation-conflict/);
    assert.deepEqual(r.ledger, ['13 attempt.sendWindow.epoch 1->2'], 'only the rival\'s claim is written');
  });

  test(`a rival reclaim of a ${kind} just after our claim, before its check, refuses ours at the check: nothing marked or sent`, async (t) => {
    let rival = null;
    const r = await reclaimLedger(t, as, { around: ({ dir }) => windows({ before: () => { rival = rivalReclaim(as, dir, observed(as)); } }) });
    assert.equal(rival, 3, 'the rival claims over ours');
    assert.deepEqual(r.engine.patches, [1, 0], 'ours sends no activation');
    assert.match(stopOf(r.engine.second), /^managed-settlement-pending/);
    assert.deepEqual(r.ledger, ['13 attempt.sendWindow.epoch 1->2', '14 attempt.sendWindow.epoch 2->3'], 'ours wrote its claim alone');
  });

  test(`a foreign identical note of a ${kind} just after our claim, before its check, refuses ours at the check: the activation stays unsent, and a later reclaim sends it`, async (t) => {
    let dir = null;
    const r = await reclaimLedger(t, as, { around: (at) => { dir = at.dir; return windows({ before: (token) => otherStore(as, dir).noteSaved(token, { proof: null, acknowledgedRoot: true, phase: 'state-pending' }) }); } });
    assert.deepEqual(r.engine.patches, [1, 0], 'ours sends no activation');
    assert.match(stopOf(r.engine.second), /^managed-settlement-pending/);
    assert.deepEqual(r.ledger, ['13 attempt.sendWindow.epoch 1->2', '14 revision only'], 'the foreign note alone is written after the claim: no dispatch is marked');
    const held = stateOf(otherStore(as, dir), as);
    assert.deepEqual([held.state, held.dispatchToken], ['definitely-unsent', null]);
    const mark = r.engine.wire.log.length;
    const third = await engineBuild(as, { wire: r.engine.wire, dir });
    assert.equal(stopOf(third), '', 'a later reclaim builds');
    assert.equal(patchesFrom(r.engine.wire, mark), 1, 'and sends the activation once');
  });

  // The mark itself is the ownership proof: the check before it (the state-pending note) is a read, and a rival can claim between
  // that read and the mark. The mark is refused under the same record lease it would write in, so the store ends exactly as the
  // rival's claim left it: no dispatch token, no charge, no answer noted, no PATCH.
  const fileOf = (dir) => fs.readFileSync(otherStore(as, dir).file);
  test(`a rival that reclaims the ${kind} after our check and before our mark refuses the mark itself: nothing of ours written, charged or sent, and a later reclaim sends it once`, async (t) => {
    let [dir, seen, rival, left] = [null, null, null, null];
    const r = await reclaimLedger(t, as, { run: settled, around: (o) => { dir = o.dir; return windows({
      before: () => { seen = observed(as)(otherStore(as, dir)); },
      after: () => { rival = rivalReclaim(as, dir, () => seen); left = fileOf(dir); },
    }); } });
    assert.equal(rival, 3, 'the rival\'s claim, against the store as it read it after ours, succeeds: our check wrote nothing');
    assert.deepEqual(r.engine.patches, [1, 0], 'ours sends no activation');
    assert.deepEqual(scopeKept(r.engine.second), [BROKEN], 'its mark is refused, typed, and kept by its scope: no answer is noted');
    assert.deepEqual(r.ledger, ['13 attempt.sendWindow.epoch 1->2', '14 attempt.sendWindow.epoch 2->3'], 'nothing of ours after its claim: no mark, no charge, no answer noted');
    assert.ok(fileOf(dir).equals(left), 'the store is byte for byte as the rival\'s claim left it');
    const held = stateOf(otherStore(as, dir), as);
    assert.deepEqual([held.state, held.dispatchToken], ['definitely-unsent', null]);
    // The rival's claim is held by a handle that never sends; a later reclaim claims over it and sends the activation once.
    const from = JSON.parse(fileOf(dir).toString('utf8'));
    const mark = r.engine.wire.log.length;
    const third = await ledgerOf(t, () => engineBuild(as, { wire: r.engine.wire, dir }));
    assert.equal(stopOf(third.result), '', 'a later reclaim builds');
    assert.equal(patchesFrom(r.engine.wire, mark), 1, 'and sends the activation once');
    assert.deepEqual(transitionsOf([from, ...third.envelopes], as).map((l) => l.replace(/"[0-9a-f]{64}"/g, '<sha>')), ['15 attempt.sendWindow.epoch 3->4', `16 ${MARK}`,
      '17 attempt.sendWindow.possible 1->2', '18 state.state "dispatching"->"confirmed"', `19 ${SAVED(kind)}`, '20 attempt.sendWindow.possible 2->3', '21 commit'], 'one mark, one charge');
  });

  test(`a foreign write that keeps the ${kind}'s epoch, after our check and before our mark, refuses the mark: nothing of ours written or sent`, async (t) => {
    let [dir, left] = [null, null];
    const r = await reclaimLedger(t, as, { run: settled, around: (o) => { dir = o.dir; return windows({
      after: (token) => { otherStore(as, dir).noteSaved(token, { proof: null, acknowledgedRoot: true, phase: 'state-pending' }); left = fileOf(dir); },
    }); } });
    assert.deepEqual(r.engine.patches, [1, 0], 'ours sends no activation');
    assert.deepEqual(scopeKept(r.engine.second), [BROKEN], 'its mark is refused, typed, and kept by its scope: no answer is noted');
    assert.deepEqual(r.ledger, ['13 attempt.sendWindow.epoch 1->2', '14 revision only'], 'the foreign note alone is written after the claim, at the same epoch');
    assert.ok(fileOf(dir).equals(left), 'the store is byte for byte as the foreign note left it');
    const held = stateOf(otherStore(as, dir), as);
    assert.deepEqual([held.state, held.dispatchToken], ['definitely-unsent', null]);
  });

  // After a good mark the race is the final hand-off fence's: a rival's reclaim is refused (the effect is dispatching), and a mark
  // alone sends nothing. `hook` runs just after the rerun's mark returned (the latched store's own method, wrapped by `seed`).
  const afterMark = (hook) => {
    let n = 0;
    return (given, opts) => settled(given, { ...opts, seed: (store) => {
      if ((n += 1) !== 2) return;
      const mark = store.markEffectDispatching;
      store.markEffectDispatching = (...a) => { const out = mark.apply(store, a); hook(opts.dir); return out; };
    } });
  };
  test(`a rival's reclaim of the ${kind} just after our good mark is refused and writes nothing: ours sends once and settles as an unraced reclaim`, async (t) => {
    let [rival, left, after] = [null, null, null];
    const r = await reclaimLedger(t, as, { run: afterMark((dir) => { left = fileOf(dir); rival = rivalReclaim(as, dir, observed(as)); after = fileOf(dir); }) });
    assert.equal(rival, 'managed-settlement-pending', 'a dispatching activation is not reclaimed');
    assert.ok(after.equals(left), 'the refused rival wrote nothing');
    assert.equal(stopOf(r.engine.second), '', 'ours builds');
    assert.deepEqual(r.engine.patches, [1, 1]);
    assert.deepEqual(r.ledger, ['13 attempt.sendWindow.epoch 1->2', `14 ${MARK}`, '15 attempt.sendWindow.possible 1->2', '16 state.state "dispatching"->"confirmed"', `17 ${SAVED(kind)}`, '18 attempt.sendWindow.possible 2->3', '19 commit']);
  });

  // A reclaim whose hand-off the final fence refused after its good mark (a foreign write broke its continuity, its epoch kept):
  // its effect is unconfirmed with its dispatch token, never made sendable again. Reopened by either route with both actors
  // retired, over the Draft as it was it is not replayed and reports its remedy; over the matching Active row it is proved and
  // settles. No PATCH.
  test(`a ${kind} whose reclaim was refused at its hand-off after its good mark is reopened on both routes with no replay over the Draft and settled over the matching Active, with no PATCH`, async (t) => {
    let dir = null;
    const r = await reclaimLedger(t, as, { run: afterMark((d) => { dir = d; otherStore(as, d).noteSaved(pendingOf(otherStore(as, d), as).token, { proof: null, acknowledgedRoot: true, phase: 'state-pending' }); }) });
    assert.deepEqual(r.engine.patches, [1, 0], 'the refused hand-off sent nothing');
    assert.match(stopOf(r.engine.second), /^managed-settlement-pending .*\| gate-scope-refused a request was not handed off/, 'the final fence refuses it');
    assert.deepEqual(r.ledger, ['13 attempt.sendWindow.epoch 1->2', `14 ${MARK}`, '15 revision only', '16 attempt.sendWindow.possible 1->2', '17 state.state "dispatching"->"unconfirmed"'], 'its send counted, its refused hand-off noted unconfirmed with its token');
    const held = stateOf(otherStore(as, dir), as);
    assert.equal(held.state, 'unconfirmed');
    assert.ok(held.dispatchToken, 'its dispatch token is kept');
    const before = JSON.stringify(otherStore(as, dir).snapshot().envelope);
    assert.match(await refusalOf(() => otherStore(as, dir).noteEffectOutcome(held.token, 'definite-no-start', { dispatchToken: held.dispatchToken })), /stale/, 'a late answer cannot reset it');
    assert.equal(JSON.stringify(otherStore(as, dir).snapshot().envelope), before, 'nothing written');
    const copy = () => { const d = makeTempDir('wf-reopen-'); fs.cpSync(dir, d, { recursive: true }); return d; };
    const { wire } = r.engine;
    for (const route of [engineBuild, todayBuild]) {
      const d = copy();
      const mark = wire.log.length;
      const again = await catching(route)(as, { wire, dir: d });
      assert.equal(patchesFrom(wire, mark), 0, `${route.name}: no replay over the Draft`);
      assert.match(stopOf(again), /^managed-settlement-pending.*Active is not proved yet and is not sent again/, `${route.name} reports its remedy`);
      const kept = stateOf(otherStore(as, d), as);
      assert.deepEqual([kept.state, kept.dispatchToken], ['unconfirmed', held.dispatchToken], `${route.name} keeps the uncertain token`);
    }
    ACTIVATED([...wire.rows.values()].find((row) => row.statecode !== undefined));
    for (const route of [engineBuild, todayBuild]) {
      const d = copy();
      const mark = wire.log.length;
      const again = await catching(route)(as, { wire, dir: d });
      assert.equal(patchesFrom(wire, mark), 0, `${route.name}: no reactivation over the matching Active`);
      assert.equal(stopOf(again), '', `${route.name} proves and settles it`);
      assert.equal(stateOf(otherStore(as, d), as), undefined, `${route.name} commits the attempt`);
    }
  });
}

// ----- The reclaim's private workspace. Its deciding body read and its replan's create preparation run in a fresh SDK over fresh,
// bounded memory, made by the engine host's readers part (workflowReclaim) over the attempt lease's own GET-only session; the
// maker's durable workspace is written exactly as today's route writes it. Observed here: the real readers part, its private
// reader's operations timed against the wire (`windows`), every file system call any of them makes (`touched`), and the
// durable workspace's artifact writes (`copyOps`).
const memoryStorage = require('../../../../../plugins/model-apps/engine/support/memory-storage.js');
const FS_CALLS = ['open', 'readFile', 'writeFile', 'appendFile', 'rename', 'unlink', 'rm', 'rmdir', 'mkdir', 'mkdtemp', 'stat', 'lstat', 'readdir', 'access', 'copyFile', 'opendir', 'realpath'];
function observedReaders(t, wireOf, { prepare = null } = {}) {
  const seen = { windows: [], touched: [], made: [], inside: 0 };
  const touch = (name) => function traced(...a) { if (seen.inside) seen.touched.push(`${name} ${String(a[0])}`); };
  for (const n of FS_CALLS) {
    if (typeof fs.promises[n] === 'function') { const real = fs.promises[n]; const note = touch(`promises.${n}`); t.mock.method(fs.promises, n, function hooked(...a) { note(...a); return real.apply(this, a); }); }
    if (typeof fs[`${n}Sync`] === 'function') { const real = fs[`${n}Sync`]; const note = touch(`${n}Sync`); t.mock.method(fs, `${n}Sync`, function hooked(...a) { note(...a); return real.apply(this, a); }); }
  }
  const storage = t.mock.method(memoryStorage, 'createMemoryStorage');
  const real = engineBuildParts(ORIGIN).readers;
  const readers = Object.freeze({ ...real, workflowReclaim: (client, env, language) => {
    seen.made.push({ env, language });
    const ws = real.workflowReclaim(client, env, language);
    return Object.freeze(Object.fromEntries(Object.entries(ws).map(([op, fn]) => [op, async (...a) => {
      const wire = wireOf();
      const from = wire.log.length;
      seen.inside += 1;
      try { return op === 'prepareDraft' && prepare ? await prepare(fn, ...a) : await fn(...a); } finally {
        seen.inside -= 1;
        seen.windows.push({ op, family: a[0], entries: wire.log.slice(from) });
      }
    }])));
  } });
  return { seen, readers, storage };
}
const lineOf = (e) => `${e.method} ${e.path}${e.query}`;
// Every durable write, rename or delete of the SDK workspace's artifact pair (its id masked), a metadata write showing its ETag and
// refresh / observed generations.
async function copyOps(dir, fn) {
  const ops = [];
  const inside = (p) => typeof p === 'string' && p.startsWith(dir) && /business-|\.meta\.json/.test(p);
  const name = (p) => String(p).slice(dir.length).replace(/\\/g, '/').replace(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, '<id>').replace(/\.\d+\.[a-z0-9]+\.tmp$/, '.tmp');
  const was = {};
  for (const n of ['writeFile', 'rename', 'unlink', 'rm', 'copyFile']) {
    was[n] = fs.promises[n];
    fs.promises[n] = function noted(...a) {
      if (inside(a[0])) {
        let meta = '';
        if (n === 'writeFile' && /\.meta\.json/.test(a[0])) { const j = JSON.parse(String(a[1])); meta = ` ${j.etag} ${j.refreshGeneration}/${j.observedGeneration}`; }
        ops.push(`${n} ${name(a[0])}${n === 'rename' ? ` -> ${name(a[1])}` : ''}${meta}`);
      }
      return was[n].apply(this, a);
    };
  }
  try { return { result: await fn(), ops }; } finally { for (const n of Object.keys(was)) fs.promises[n] = was[n]; }
}
// A refused activation and its rerun over one maker workspace (`sdkDir`, kept across both runs), the rerun's durable copy writes caught;
// `again` answers the rerun's activation.
async function rerunOverOneWorkspace(run, as, { again = null, ...opts } = {}) {
  const sdkDir = makeTempDir('wf-maker-ws-');
  let n = 0;
  let ops = null;
  const r = await activationThenRerun(async (at) => {
    if ((n += 1) === 1) return run(as, { ...at, sdkDir, ...opts });
    if (again) at.wire.script(isActivation, again);
    const caught = await copyOps(sdkDir, () => run(as, { ...at, sdkDir, ...opts }));
    ops = caught.ops;
    return caught.result;
  }, REFUSED_412);
  return { ...r, ops, sdkDir };
}
// Today's route's metadata writes over one maker workspace (the rerun's), activated (R) or refused again (F): a rule's copy is fetched
// three times (the create's completion, the proof under the claim, the final proof) and ends at 5/5; a flow's ends 2/2 or 1/1.
const GENERATIONS = {
  rule: { R: ['W/"1" 4/3', 'W/"1" 4/3', 'W/"1" 4/4', 'W/"1" 5/4', 'W/"2" 5/4', 'W/"2" 5/5'], F: ['W/"1" 4/3', 'W/"1" 4/3', 'W/"1" 4/4', 'W/"1" 5/4', 'W/"1" 5/4', 'W/"1" 5/5'] },
  bpf: { R: ['W/"1" 1/1', 'W/"1" 2/1', 'W/"2" 2/1', 'W/"2" 2/2'], F: ['W/"1" 1/1', 'W/"1" 1/1'] },
};
for (const kind of ['rule', 'bpf']) {
  const as = { ...AS[kind], phases: [AS[kind].phase] };
  test(`a ${kind} reclaim reads and replans in private memory: the maker's workspace copy is written as today's route writes it, never deleted or staged, its generations and ETags the same`, async () => {
    for (const again of [null, REFUSED_412]) {
      const today = await rerunOverOneWorkspace(todayBuild, as, { again });
      const engine = await rerunOverOneWorkspace(engineBuild, as, { again });
      for (const r of [today, engine]) {
        assert.equal(stopOf(r.second) === '', !again, `the rerun ${again ? 'stops' : 'builds'}: ${stopOf(r.second)}`);
        assert.deepEqual(r.patches, [1, 1]);
      }
      assert.deepEqual(engine.ops.filter((o) => /^(unlink|rm|copyFile)/.test(o)), [], 'nothing of the maker\'s copy is deleted');
      assert.deepEqual(engine.ops, today.ops, 'the same durable writes, in order, with the same ETags and generations');
      const metas = engine.ops.filter((o) => o.startsWith('writeFile') && o.includes('.meta.json')).map((o) => o.split(' ').slice(-2).join(' '));
      assert.deepEqual(metas, GENERATIONS[kind][again ? 'F' : 'R'], 'the copy\'s metadata, write by write: ETag, refresh/observed generation');
    }
  });

  test(`a ${kind} reclaim's private reads are GETs on the lease's own socket, at the build's origin and language, its SDK made over fresh bounded memory and touching no file`, async (t) => {
    let wire = null;
    const { seen, readers, storage } = observedReaders(t, () => wire);
    const engine = await activationThenRerun((at) => { wire = at.wire; return engineBuild(as, { ...at, readers }); }, REFUSED_412);
    assert.equal(stopOf(engine.second), '', 'the rerun builds');
    assert.deepEqual(seen.windows.map((w) => `${w.op} ${w.family}`), [`readBody ${kind}`, `prepareDraft ${kind}`], 'one deciding read, one replan, in that order');
    assert.equal(seen.made.length, 2, 'a private reader per operation');
    assert.equal(storage.mock.callCount(), 2, 'one fresh memory storage per operation');
    for (const c of storage.mock.calls) assert.deepEqual(c.arguments, [{ maxBytes: 8 * 1024 * 1024, maxEntries: 4096 }]);
    assert.deepEqual(seen.touched, [], 'no file, temp folder or metadata is touched by the private SDK');
    // The rerun's own socket: every request its lease's session sends names the one host the run's origin is.
    const rerun = engine.wire.log.slice(engine.mark);
    const hosts = new Set(rerun.map((e) => e.headers.host));
    assert.equal(hosts.size, 1);
    assert.deepEqual(seen.made.map((m) => m.env), [`http://${[...hosts][0]}`, `http://${[...hosts][0]}`], 'made for the build\'s origin');
    assert.deepEqual(seen.made.map((m) => m.language), [1033, 1033], 'and its authoring language');
    // Each private read is a GET the build's own SDK makes too (in either run), with the same headers (the host aside: each run's
    // loopback listens on its own port).
    const outside = engine.wire.log.filter((e) => !seen.windows.some((w) => w.entries.includes(e)));
    const bare = (h) => { const { host, ...rest } = h; return rest; };
    for (const w of seen.windows) {
      assert.ok(w.entries.length > 0, `${w.op} reached the lease's socket`);
      for (const e of w.entries) {
        assert.ok(rerun.includes(e), `${w.op} is sent by the rerun: ${lineOf(e)}`);
        assert.equal(e.method, 'GET', `${w.op} sends only GETs: ${lineOf(e)}`);
        assert.ok(!Object.keys(e.headers).some((k) => /solutionuniquename/i.test(k)), `no solution header: ${lineOf(e)}`);
        const twin = outside.find((x) => lineOf(x) === lineOf(e));
        assert.ok(twin, `the same read is made by the build's own SDK: ${lineOf(e)}`);
        assert.deepEqual(bare(e.headers), bare(twin.headers), `with the same headers: ${lineOf(e)}`);
      }
    }
  });

  test(`a ${kind} reclaim's deciding read handed on past its lease is refused and sends nothing`, async () => {
    let kept = null;
    const keep = (f) => (typeof f.activationPending !== 'function' ? f : { ...f, activationPending: (o) => { kept = o.readBody; return f.activationPending(o); } });
    const engine = await activationThenRerun((at) => engineBuild(as, { ...at, bound: wrapped(keep, []) }), REFUSED_412);
    assert.equal(stopOf(engine.second), '', 'the rerun builds');
    assert.equal(typeof kept, 'function');
    const from = engine.wire.log.length;
    assert.ok(await refusalOf(() => kept()), 'the retained read is refused');
    assert.equal(engine.wire.log.length, from, 'and sends nothing');
  });

  for (const [what, prepare, stop] of [
    ['fails', async () => { throw Object.assign(new Error('the private storage is full'), { code: 'EQUOTA' }); }, /the private storage is full/],
    ['answers another projection', async (fn, ...a) => { const p = await fn(...a); return { ...p, name: `${p.name || ''} (another)` }; }, /./],
  ]) {
    test(`a ${kind} reclaim whose private replan ${what} authorizes no activation: nothing marked or sent, the attempt kept`, async (t) => {
      let wire = null;
      let kept = null;
      const { readers } = observedReaders(t, () => wire, { prepare });
      const engine = await activationThenRerun((at) => { wire = at.wire; return engineBuild(as, { ...at, readers }); }, REFUSED_412, (_row, one) => { kept = keptOf(one, as); });
      assert.deepEqual(engine.patches, [1, 0], 'the rerun sends no activation');
      assert.match(stopOf(engine.second), stop);
      assert.deepEqual(engine.second.used.effects, [], 'no effect is opened');
      assert.ok(!engine.second.trace.includes('markSending'), `nothing is claimed: ${engine.second.trace}`);
      assert.deepEqual(keptOf(engine.second, as), kept, 'the attempt and its effects are kept');
    });
  }
}

// The reclaim's ruled price, request by request: one deciding set — exactly today's read before its activation, sent before the claim
// — and one replan GET (a rule's Attributes of its fields, a flow's organization language), then today's rerun unchanged, its one
// PATCH at the same If-Match. Activated (R) or refused again (F), the same.
const REPLAN = {
  rule: "GET EntityDefinitions(LogicalName='new_ticket')/Attributes?$select=LogicalName%2CAttributeType%2CDisplayName%2CIsCustomAttribute&$filter=LogicalName%20eq%20%27new_status%27%20or%20LogicalName%20eq%20%27new_notes%27",
  bpf: 'GET organizations?$select=languagecode',
};
for (const kind of ['rule', 'bpf']) {
  const as = { ...AS[kind], phases: [AS[kind].phase] };
  test(`a ${kind} reclaim costs exactly one deciding set and one replan GET more than today's rerun, activated or refused again`, async (t) => {
    const linesOf = (r) => r.wire.log.slice(r.mark).map((e) => `${lineOf(e)}${headerOf(e, 'if-match') ? ` If-Match ${headerOf(e, 'if-match')}` : ''}`);
    for (const again of [null, REFUSED_412]) {
      const answer = (at) => { if (again && at.wire.log.length) at.wire.script(isActivation, again); };
      const today = await activationThenRerun((at) => { answer(at); return todayBuild(as, at); }, REFUSED_412);
      let wire = null;
      const { seen, readers } = observedReaders(t, () => wire);
      const engine = await activationThenRerun((at) => { wire = at.wire; answer(at); return engineBuild(as, { ...at, readers }); }, REFUSED_412);
      assert.equal(stopOf(engine.second), stopOf(today.second), 'the rerun ends as today\'s');
      const was = linesOf(today);
      const deciding = was.slice(0, was.findIndex((l) => l.startsWith('PATCH ')));
      assert.ok(deciding.length >= 3 && deciding.every((l) => l.startsWith('GET ')), `today's deciding reads: ${deciding}`);
      // The deciding set asks the workflow table's EntitySetName; the rerun's SDK remembers it, so today's rerun does not ask again.
      const asked = new Set(deciding.filter((l) => /\?\$select=EntitySetName$/.test(l)));
      assert.deepEqual(linesOf(engine), [...deciding, REPLAN[kind], ...was.filter((l) => !asked.has(l))], 'one deciding set, one replan GET, then today\'s rerun exactly');
      const ops = Object.fromEntries(seen.windows.map((w) => [w.op, w.entries.map(lineOf)]));
      assert.deepEqual(ops, { readBody: deciding.slice(2), prepareDraft: [REPLAN[kind]] }, 'the private reads: the body, then the replan');
    }
  });
}
// A readers part whose private reclaim reader refuses (a bare test reader's): the reclaim stops before its claim, nothing sent from
// the rerun but the reads that decided the activation was owed, and the store as the first run left it. It never falls back.
for (const kind of ['rule', 'bpf']) {
  const as = { ...AS[kind], phases: [AS[kind].phase] };
  test(`a ${kind} reclaim over a readers part whose private reader refuses stops before its claim, sending nothing and recording nothing`, async () => {
    let kept = null;
    const readers = Object.freeze({ ...engineBuildParts(ORIGIN).readers, workflowReclaim: noRootReads.workflowReclaim });
    const engine = await activationThenRerun((at) => engineBuild(as, { ...at, readers }), REFUSED_412, (_row, one) => { kept = groupOf(one.store, as); });
    assert.deepEqual(engine.patches, [1, 0], 'the rerun sends no activation');
    assert.notEqual(stopOf(engine.second), '');
    assert.deepEqual(engine.wire.log.slice(engine.mark).filter((e) => e.method !== 'GET').map(lineOf), [], 'and no write');
    assert.ok(!engine.second.trace.includes('markSending'), `nothing is claimed: ${engine.second.trace}`);
    assert.equal(groupOf(engine.second.store, as), kept, 'the attempt and its effects are as the first run left them');
  });
}

// ----- The lease's private reader, at its own gates. The engine host's reader is wrapped to act inside its operation (`inside`, given
// the client its lease handed it, the real operation and its arguments), and the lifecycle's one-shot callbacks are kept by the
// feature (`around`) and called again once their phase or plan is over, from inside the still-working lease (`after`). Each refusal
// is unsent: `sent` counts the requests made from the call to its end.
const READER_VERBS = ['post', 'patch', 'delete', 'put', 'postRaw', 'patchRaw'];
function gatedReaders(wireOf, inside) {
  const real = engineBuildParts(ORIGIN).readers;
  const made = [];
  const readers = Object.freeze({ ...real, workflowReclaim: (client, env, language) => {
    made.push(env);
    const ws = real.workflowReclaim(client, env, language);
    return Object.freeze(Object.fromEntries(Object.entries(ws).map(([op, fn]) => [op, (...a) => inside(op, client, () => fn(...a))])));
  } });
  return { readers, made };
}
const sentBy = async (wire, fn) => { const from = wire.log.length; const why = await refusalOf(fn); return { why, sent: wire.log.slice(from).map(lineOf) }; };
const answerOf = async (fn) => { try { await fn(); return 'answered'; } catch (e) { return e.code || e.message; } };
for (const kind of ['rule', 'bpf']) {
  const as = { ...AS[kind], phases: [AS[kind].phase] };
  test(`a ${kind} reclaim's private reader can send nothing but a GET through the client its lease hands it: every other verb is refused unsent`, async () => {
    let wire = null;
    const tried = [];
    const { readers } = gatedReaders(() => wire, async (op, client, run) => {
      for (const verb of READER_VERBS) tried.push([op, verb, await sentBy(wire, () => client[verb]('workflows', { name: 'written by a reader' }))]);
      return run();
    });
    const engine = await activationThenRerun((at) => { wire = at.wire; return engineBuild(as, { ...at, readers }); }, REFUSED_412);
    assert.equal(stopOf(engine.second), '', 'the rerun builds');
    assert.deepEqual(tried, ['readBody', 'prepareDraft'].flatMap((op) => READER_VERBS.map((verb) => [op, verb, { why: 'reader-get-only', sent: [] }])));
  });

  test(`a ${kind} reclaim whose lease is cancelled while its private read is in flight hands back no answer: its client refuses unsent, nothing claimed or recorded`, async () => {
    let wire = null;
    let root = null;
    let kept = null;
    const seen = {};
    const { readers } = gatedReaders(() => wire, async (op, client, run) => {
      const out = await run();
      root.cancel();
      seen.get = await sentBy(wire, () => client.get('workflows?$top=1'));
      return out;
    });
    const answered = (f) => (typeof f.activationPending !== 'function' ? f : { ...f, activationPending: (o) => f.activationPending({ ...o, readBody: async () => {
      try { const v = await o.readBody(); seen.answer = 'answered'; return v; } catch (e) { seen.answer = e.code; throw e; }
    } }) });
    let n = 0;
    const engine = await activationThenRerun((at) => { wire = at.wire; n += 1; return engineBuild(as, { ...at, ...(n === 2 ? { readers, rootOf: (r) => { root = r; }, bound: wrapped(answered, []) } : {}) }); }, REFUSED_412, (_row, one) => { kept = groupOf(one.store, as); });
    assert.deepEqual(engine.patches, [1, 0], 'the rerun sends no activation');
    assert.match(String(seen.get.why), /^lease-/, `the kept client is refused by its lease: ${seen.get.why}`);
    assert.deepEqual(seen.get.sent, [], 'and sends nothing');
    assert.match(String(seen.answer), /^lease-/, `the read's answer is refused, not handed back: ${seen.answer}`);
    assert.ok(!engine.second.trace.includes('markSending'), `nothing is claimed: ${engine.second.trace}`);
    assert.equal(groupOf(engine.second.store, as), kept, 'the attempt and its effects are as the first run left them');
  });

  // Cancelled before the deciding read is called, the lifecycle refuses it itself; cancelled after the call but before its task starts
  // (a task runs a turn later, build-ports.js runTask), the lease's own gate refuses it before a private reader is made.
  for (const [when, call] of [
    ['before the read is called', (o, root) => { root.cancel(); return o.readBody(); }],
    ['between the read\'s call and its start', (o, root) => { const read = o.readBody(); root.cancel(); return read; }],
  ]) {
    test(`a ${kind} reclaim whose lease is cancelled ${when} makes no private reader and sends nothing`, async () => {
      let wire = null;
      let root = null;
      let answer = null;
      let from = null;
      const { readers, made } = gatedReaders(() => wire, (_op, _client, run) => run());
      const cancel = (f) => (typeof f.activationPending !== 'function' ? f : { ...f, activationPending: (o) => f.activationPending({ ...o, readBody: async () => {
        from = wire.log.length;
        try { return await call(o, root); } catch (e) { answer = e.code; throw e; }
      } }) });
      let n = 0;
      const engine = await activationThenRerun((at) => { wire = at.wire; n += 1; return engineBuild(as, { ...at, readers, ...(n === 2 ? { rootOf: (r) => { root = r; }, bound: wrapped(cancel, []) } : {}) }); }, REFUSED_412);
      assert.equal(answer, when.startsWith('before') ? TERMINAL_CODES.REFUSED : 'lease-finishing', 'refused by the lifecycle, else by the lease\'s gate');
      assert.equal(made.length, 0, 'no private reader is made');
      assert.deepEqual(engine.wire.log.slice(from).map(lineOf), [], 'nothing is sent from the read on');
      assert.ok(!engine.second.trace.includes('markSending'), `nothing is claimed: ${engine.second.trace}`);
    });
  }

  test(`a ${kind} reclaim on a lease other than an attempt has no private reader: it refuses before anything is read or sent`, async () => {
    let wire = null;
    let kept = null;
    const { readers, made } = gatedReaders(() => wire, (_op, _client, run) => run());
    let n = 0;
    const engine = await activationThenRerun((at) => { wire = at.wire; n += 1; return engineBuild(as, { ...at, readers, ...(n === 2 ? { kind: 'post' } : {}) }); }, REFUSED_412, (_row, one) => { kept = groupOf(one.store, as); });
    assert.match(stopOf(engine.second), new RegExp(`^${TERMINAL_CODES.NOT_COMPOSED}.*the lease's private workspace, and it has none`));
    assert.deepEqual(engine.wire.log.slice(engine.mark).map(lineOf), [], 'nothing is read or sent');
    assert.deepEqual(engine.patches, [1, 0], 'the rerun sends no activation');
    assert.deepEqual(made, [], 'no private reader is made');
    assert.equal(groupOf(engine.second.store, as), kept, 'the attempt and its effects are as the first run left them');
  });

  test(`a ${kind} reclaim's deciding read kept past its phase, unused, is refused unsent while its lease still works`, async () => {
    let wire = null;
    let kept = null;
    let late = null;
    const { readers, made } = gatedReaders(() => wire, (_op, _client, run) => run());
    const skip = (f) => (typeof f.activationPending !== 'function' ? f : { ...f, activationPending: async (o) => { kept = o.readBody; return null; } });
    let n = 0;
    const engine = await activationThenRerun((at) => { wire = at.wire; n += 1; return engineBuild(as, { ...at, readers, ...(n === 2 ? { bound: wrapped(skip, []), after: async () => { late = await sentBy(wire, () => kept()); } } : {}) }); }, REFUSED_412);
    assert.equal(typeof kept, 'function');
    assert.deepEqual(late, { why: TERMINAL_CODES.REFUSED, sent: [] }, 'refused, and nothing sent');
    assert.equal(made.length, 0, 'no private reader is made');
    assert.deepEqual(engine.patches, [1, 0]);
  });

  test(`a ${kind} reclaim's replan preparation kept past its plan, unused, is refused unsent while its lease still works`, async () => {
    let wire = null;
    let kept = null;
    let late = null;
    const { readers, made } = gatedReaders(() => wire, (_op, _client, run) => run());
    const strip = (f) => (typeof f.plan !== 'function' ? f : { ...f, plan: (input, ...rest) => {
      if (!input || input.reclaiming !== true) return f.plan(input, ...rest);
      kept = input.prepareDraft;
      const { prepareDraft: _held, ...bare } = input;
      return f.plan(bare, ...rest);
    } });
    let n = 0;
    const engine = await activationThenRerun((at) => { wire = at.wire; n += 1; return engineBuild(as, { ...at, readers, ...(n === 2 ? { bound: wrapped(strip, []), after: async () => { late = await sentBy(wire, () => kept({})); } } : {}) }); }, REFUSED_412);
    assert.equal(typeof kept, 'function', 'the reclaiming plan was handed its preparation');
    assert.notEqual(stopOf(engine.second), '', 'a plan handed none refuses');
    assert.deepEqual(late, { why: TERMINAL_CODES.REFUSED, sent: [] }, 'refused, and nothing sent');
    assert.equal(made.length, 1, 'one private reader was made, for the deciding read');
    assert.deepEqual(engine.patches, [1, 0]);
  });
}

// A maker's unsent edit of the copy stops the reclaim at the clean-copy check, before it reads the row at all: the rerun sends what
// today's sends over the same edit (nothing), and no private reader is made. The feature's preflight checks the copy first, on every
// path (managed-feature-contract.js); the reclaim's own check before its reads (activationPending) holds without it.
for (const kind of ['rule', 'bpf']) {
  const as = { ...AS[kind], phases: [AS[kind].phase] };
  test(`a ${kind} reclaim over a maker's unsent edit of the copy refuses before any of its reads: today's requests, no private reader`, async () => {
    const dirOf = kind === 'rule' ? 'business-rules' : 'business-process-flows';
    const edit = (sdkDir) => {
      const [file] = fs.readdirSync(require('node:path').join(sdkDir, dirOf)).map((f) => require('node:path').join(sdkDir, dirOf, f));
      const copy = JSON.parse(fs.readFileSync(file, 'utf8'));
      fs.writeFileSync(file, JSON.stringify(kind === 'rule' ? { ...copy, description: 'A maker\'s unsent edit' } : { ...copy, name: 'Ticket process (a maker\'s unsent edit)' }, null, 2));
    };
    const over = async (run, extra = {}) => {
      const sdkDir = makeTempDir('wf-maker-ws-');
      return activationThenRerun((at) => run(as, { ...at, sdkDir, ...extra }), REFUSED_412, () => edit(sdkDir));
    };
    const today = await over(todayBuild);
    let wire = null;
    const { readers, made } = gatedReaders(() => wire, (_op, _client, run) => run());
    const engine = await over((a, at) => { wire = at.wire; return engineBuild(a, { ...at, readers }); });
    const linesOf = (r) => r.wire.log.slice(r.mark).map(lineOf);
    for (const r of [today, engine]) {
      assert.match(stopOf(r.second), /^create-completion-required.*the local copy of the/);
      assert.deepEqual(r.patches, [1, 0]);
    }
    assert.deepEqual(linesOf(engine), [], 'nothing: the row is not even read');
    assert.deepEqual(linesOf(today), [], 'as today\'s sends nothing');
    assert.equal(made.length, 0, 'no private reader is made');
  });
}

// ----- Hard cuts of an engine reclaim (helpers/workflow-reclaim-cut.js): the refused activation's rerun is a child process killed
// outright at `cut`, then reopened on each route over the real files and environment the kill left. Until the claim nothing the
// reclaim does reaches the maker's workspace, so a kill there leaves it byte for byte; after the claim its ordinary proof refreshes
// the copy in place, and nothing of it is ever deleted or staged. A reopen over the unchanged Draft activates it once with no
// create (once activated, it is proved with none); answered 412 it stops with that one activation; a row changed in between is not
// activated; and a maker's unsent edit of the copy stops the reclaim before its extra fetch, kept byte for byte on every route.
const BEFORE_CLAIM = ['fetch', 'staged', 'claim-before', 'claim-after'];
test('a hard-cut reopen may be replayed only when the same lock names a reused pid and no request was sent', async () => {
  const lock = require('node:path').join(makeTempDir('wf-reuse-'), 'build.lock');
  const owner = { pid: 4172, raw: '{"pid":4172}' };
  const refused = Object.assign(new Error(`build refused by ${lock}`), { code: 'build-locked' });
  for (const [onDisk, live, lines, expected] of [
    [owner.raw, true, [], true],
    [owner.raw, false, [], false],
    ['{"pid":4242}', true, [], false],
    [owner.raw, true, ['PATCH workflows'], false],
  ]) {
    fs.writeFileSync(lock, onDisk);
    const { reused } = await withReuseWitness(owner, lock, () => {
      fs.readFileSync(lock, 'utf8');
      try { process.kill(owner.pid, 0); } catch { /* the build would turn ESRCH into a gone verdict */ }
    }, { probe: () => { if (!live) throw Object.assign(new Error('no such process'), { code: 'ESRCH' }); } });
    assert.equal(blockedByReuse(refused, lines, reused, lock, owner.raw), expected);
  }
});
const CHANGED_ROW = (kind) => [
  (row) => Object.assign(row, kind === 'rule' ? { description: 'Changed by a maker' } : { name: 'Ticket process (renamed elsewhere)' }, { version: row.version + 1 }),
  (row) => Object.assign(row, { version: row.version + 1 }),
];
for (const kind of ['rule', 'bpf']) {
  for (const cut of CUTS) {
    test(`a ${kind} reclaim killed at "${cut}" leaves the maker's copy whole, and either route's reopen sends ${cut === 'sent' ? 'nothing' : 'its one activation'} and no create`, async () => {
      const c = await cutThenReopen(kind, cut);
      assert.deepEqual(c.cut.reached, { cut }, `the rerun is killed at ${cut}: ${c.cut.stderr}`);
      assert.equal(c.cut.outcome, null, 'and never finishes');
      assert.deepEqual([c.cut.patches, c.cut.creates], [cut === 'sent' ? 1 : 0, 0], `what the killed rerun sent: ${c.cut.sent}`);
      if (BEFORE_CLAIM.includes(cut)) assert.deepEqual(c.after, c.before, 'the maker\'s copy, byte for byte');
      else assert.deepEqual(Object.keys(c.after).sort(), Object.keys(c.before).sort(), 'the maker\'s copy: nothing deleted or staged');
      for (const route of ['engine', 'today']) {
        const r = await c.reopen(route);
        assert.equal(r.stop, '', `the ${route} route's reopen builds`);
        assert.deepEqual([r.patches, r.creates], [cut === 'sent' ? 0 : 1, 0], `the ${route} route's reopen: ${r.lines}`);
        assert.equal(r.row.statecode, 1, 'Active');
        if (cut === 'sent') continue;
        const refused = await c.reopen(route, { again: REFUSED_412 });
        assert.deepEqual([refused.patches, refused.creates, refused.row.statecode], [1, 0, 0], `answered 412 on the ${route} route`);
        assert.match(refused.stop, /^managed-settlement-pending/);
        for (const between of CHANGED_ROW(kind)) {
          const changed = await c.reopen(route, { between });
          assert.deepEqual([changed.patches, changed.creates], [0, 0], `a row changed in between, on the ${route} route`);
          assert.match(changed.stop, /^create-completion-required/);
        }
      }
    });
  }
  test(`a ${kind} reclaim over a maker's unsent edit of the copy stops before its extra fetch, the edit kept byte for byte and nothing sent on either route`, async () => {
    const dirOf = kind === 'rule' ? 'business-rules' : 'business-process-flows';
    const edit = (sdkDir) => {
      const [file] = fs.readdirSync(require('node:path').join(sdkDir, dirOf)).map((f) => require('node:path').join(sdkDir, dirOf, f));
      const copy = JSON.parse(fs.readFileSync(file, 'utf8'));
      fs.writeFileSync(file, JSON.stringify(kind === 'rule' ? { ...copy, description: 'A maker\'s unsent edit' } : { ...copy, name: 'Ticket process (a maker\'s unsent edit)' }, null, 2));
    };
    const c = await cutThenReopen(kind, 'fetch', { edit });
    assert.equal(c.cut.reached, null, 'the extra fetch is never made');
    assert.match(c.cut.outcome.stop, /^create-completion-required.*the local copy of the/);
    assert.deepEqual([c.cut.patches, c.cut.creates], [0, 0]);
    assert.ok(Object.values(c.before).some((text) => text.includes('unsent edit')));
    assert.deepEqual(c.after, c.before, 'the edit, byte for byte');
    for (const route of ['engine', 'today']) {
      const r = await c.reopen(route);
      assert.deepEqual([r.patches, r.creates], [0, 0], `nothing sent on the ${route} route`);
      assert.match(r.stop, /^create-completion-required.*the local copy of the/);
      assert.deepEqual(r.tree, c.before, `the edit, byte for byte, after the ${route} route's reopen`);
    }
  });
}