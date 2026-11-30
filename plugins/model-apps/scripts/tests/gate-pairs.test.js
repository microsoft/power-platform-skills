'use strict'; // @test area=gates layer=root kind=transition
// The explicit write gates (engine/gates/gate-run.js) against the ambient ones every caller uses today, facet by facet:
// configuration send-once (C) and the workflow effect (W). Each pair runs one scenario in both modes and compares the
// ordered trace (helpers/gate-pairs.js): offers, token requests, handoffs with their full target, headers and unmasked
// body, answers, refusals with their reasons, and marks. A pair is one of:
//   parity       — the traces are equal, and the explicit side's modules asked no ambient store (they cannot: it is
//                  denied to them, and every attempt is recorded);
//   strengthened — the explicit side differs on purpose; the difference is asserted exactly, with the control that
//                  shows what carries it (a plant that removes the fence, the revocation or the cancel gives the ambient
//                  trace back);
//   witness      — the two differ because the explicit side is not wired the way the ambient one reaches it (a producer
//                  that holds the root), or is per-run where the ambient one is process-wide; asserted exactly, so a
//                  change to either side is seen. Nothing in the build is switched by this file.

const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('./helpers/request-scope-scenarios.js');
const G = require('./helpers/gate-pairs.js');

const { API, ROW_A, ROW_B, settle } = S;
const handoffs = (trace) => trace.filter((l) => l.startsWith('handoff '));
const without = (result) => { const { trace: _t, ...rest } = result; return rest; };
const SCOPE_CLOSED = 'gate-scope-refused: a request was not handed off: its scope closed before it left';

function assertParity(p, expected) {
  assert.deepEqual(p.lookups, [], 'the explicit side asked no ambient store');
  assert.deepEqual(p.explicit.trace, p.ambient.trace);
  assert.deepEqual(without(p.explicit), without(p.ambient));
  if (expected) assert.deepEqual(without(p.explicit), expected);
}
// Over the whole file, too: a lookup made outside any pair (a store built at load, a timer that fires late) is seen. The
// test below that provokes two lookups on purpose is the only other source.
let provoked = 0;
test.after(() => assert.equal(G.deniedCount() - provoked, 0, 'the explicit modules asked no ambient store'));
// A strengthened pair's control: with the plant, the explicit side gives the ambient trace back.
async function assertControl(scenario, plant, opts = {}) {
  const c = await G.pair(scenario, { ...opts, plant });
  assertParity(c);
  return c;
}

// ---- the shared scenarios (request-scope-scenarios.js), with each mark answered plainly and as a promise ----
// A promised mark is recorded a turn later, so in a scenario that sends side by side another request may leave while it
// is pending: the trail's order is pinned for plain marks (the trail every store gives today); with promised marks the
// two modes must still give the same trace, and the same outcomes and marks.

const AFTER_CLOSE = new Set(['afterScope']);
for (const marks of ['plain', 'promise']) {
  // A configuration write marks nothing, so its scenarios run once.
  for (const [name, run] of marks === 'plain' ? Object.entries(S.CONFIGURATION_SCENARIOS) : []) {
    if (AFTER_CLOSE.has(name)) continue;
    test(`gate pairs, configuration: ${name} — parity`, async () => {
      assertParity(await G.pair((m) => run(m)), S.CONFIGURATION_EXPECTED[name]);
    });
  }
  for (const [name, run] of Object.entries(S.WORKFLOW_SCENARIOS)) {
    if (AFTER_CLOSE.has(name)) continue;
    test(`gate pairs, workflow effect, ${marks} marks: ${name} — parity`, async () => {
      const p = await G.pair((m) => run(m, G.sha256Of), { marks });
      const { trail, ...rest } = S.WORKFLOW_EXPECTED[name];
      assertParity(p, marks === 'plain' ? S.WORKFLOW_EXPECTED[name] : null);
      assert.deepEqual({ outcomes: p.explicit.outcomes, marks: p.explicit.marks }, rest);
      assert.deepEqual([...p.explicit.trail].sort(), [...trail].sort());
    });
  }
}

test('gate pairs, workflow effect: a mark answered as a promise is the plain mark a turn later — a pending mark holds its request and is not a refusal', async () => {
  // Scenarios that send one request at a time give the very same trace; the others give the same events, and only a
  // request that does not wait on the mark may overtake it.
  const SEQUENTIAL = new Set(['nestedSecondWrite', 'mismatch', 'outside']);
  for (const [name, run] of Object.entries(S.WORKFLOW_SCENARIOS)) {
    if (AFTER_CLOSE.has(name)) continue;
    const plain = await G.pair((m) => run(m, G.sha256Of), { marks: 'plain' });
    const promised = await G.pair((m) => run(m, G.sha256Of), { marks: 'promise' });
    if (SEQUENTIAL.has(name)) assert.deepEqual(promised.explicit.trace, plain.explicit.trace, name);
    else assert.deepEqual([...promised.explicit.trace].sort(), [...plain.explicit.trace].sort(), name);
    const t = promised.explicit.trace;
    for (let i = 0; i < t.length; i += 1) {
      if (!t[i].startsWith('mark dispatching')) continue;
      const done = t.indexOf(t[i].replace(/^mark /, 'marked '), i);
      assert.ok(done > i, `${name}: the mark is recorded`);
      const between = t.slice(i, done);
      assert.ok(!between.some((l) => l.startsWith('handoff PATCH') || l.startsWith('refused handoff')), `${name}: the marked write is neither handed off nor refused while its mark is pending`);
      assert.match(t.slice(done).find((l) => l.startsWith('handoff PATCH')) || '', /workflows\(/, `${name}: the write leaves after its mark`);
    }
  }
});

// A sibling issued in the same turn as the effect's write keeps its place: a plain mark adds no turn, so the write
// leaves first; a promised mark holds only its own write, and the sibling goes ahead.
async function sameTurn(mode) {
  const f = S.fakeEffectStore(G.sha256Of);
  const client = G.world(mode, { store: f.store });
  const outcomes = await mode.within(client, [['workflow', f.effect]], (v) => {
    const write = settle(v.raw.patch(`${API}/workflows(${ROW_A})`, f.body));
    const read = settle(v.raw.get(`${API}/workflows(${ROW_B})`));
    return Promise.all([write, read]);
  });
  return { outcomes, marks: f.marks };
}
for (const marks of ['plain', 'promise']) {
  test(`gate pairs, workflow effect, ${marks} marks: a sibling issued in the same turn keeps its order — parity, order pinned`, async () => {
    const p = await G.pair(sameTurn, { marks });
    assertParity(p, { outcomes: ['status 503', 'ok'], marks: ['dispatching effect-1', 'unconfirmed effect-1'] });
    const order = p.explicit.trace.filter((l) => /^(handoff|mark dispatching|marked dispatching)/.test(l)).map((l) => l.split(' ').slice(0, 3).join(' '));
    assert.deepEqual(order.slice(0, 4), marks === 'plain'
      ? ['mark dispatching effect-1', 'marked dispatching effect-1', `handoff PATCH ${API}/workflows(${ROW_A})`, `handoff GET ${API}/workflows(${ROW_B})`]
      : ['mark dispatching effect-1', `handoff GET ${API}/workflows(${ROW_B})`, 'marked dispatching effect-1', `handoff PATCH ${API}/workflows(${ROW_A})`]);
  });
}

// ---- Use after close (strengthened). New work on a closed scope is refused; the ambient scope follows the timer. ----

test('gate pairs, configuration: afterScope — strengthened: a write scheduled in the scope and sent after it closed is refused (ambient: sent once; control: no revocation)', async () => {
  const scenario = (m) => S.CONFIGURATION_SCENARIOS.afterScope(m);
  const p = await G.pair(scenario);
  assert.deepEqual(p.lookups, []);
  assert.deepEqual(without(p.ambient), S.CONFIGURATION_EXPECTED.afterScope, 'the ambient scope follows the timer and the write leaves');
  assert.deepEqual(p.explicit.trail, []);
  assert.deepEqual(p.explicit.outcomes, ['scheduled', 'error a POST was not sent: its scope is closed']);
  assert.deepEqual(p.explicit.trace, ['offer POST customapis', 'refused POST customapis gate-scope-refused: a POST was not sent: its scope is closed']);
  await assertControl(scenario, 'no revoke');
});

test('gate pairs, workflow effect: afterScope — strengthened: the effect\'s write sent after its scope closed is refused, unmarked (ambient: sent and marked; control: no revocation)', async () => {
  const scenario = (m) => S.WORKFLOW_SCENARIOS.afterScope(m, G.sha256Of);
  const p = await G.pair(scenario);
  assert.deepEqual(p.lookups, []);
  assert.deepEqual(without(p.ambient), S.WORKFLOW_EXPECTED.afterScope);
  assert.deepEqual([p.explicit.trail, p.explicit.marks], [[], []]);
  assert.deepEqual(p.explicit.trace, [`offer PATCH workflows(${ROW_A})`, `refused PATCH workflows(${ROW_A}) gate-scope-refused: a PATCH was not sent: its scope is closed`]);
  await assertControl(scenario, 'no revoke');
});

// ---- A store that fails to record a mark or an answer note (strengthened, declared). ----
// Today's route passes the store's failure on to the operation, in place of the reply, and the scope's outcome is what
// the operation made of it (here: swallowed, so 'ok'). The explicit route keeps the failure on the scope that owns the
// effect: a failed note answers nothing, so the operation is handed the real reply (the 503) and the scope fails with the
// store's error; a failed mark is passed on as well (its request is not sent). Neither route sends the effect again, and
// the record is the same on both. Whether today's route is ever made the same is decided where it is retired; a maker
// sees the same outcome on both through the workflow driver (workflow-drive-routes.test.js).
const DOWN = 'the records port is down';
async function storeFails(mode, which) {
  const f = S.fakeEffectStore(G.sha256Of);
  f.store[which === 'note' ? 'noteEffectOutcome' : 'markEffectDispatching'] = () => { throw Object.assign(new Error(DOWN), { code: 'records-port-down' }); };
  const client = G.world(mode, { store: f.store });
  let seen = null;
  const scope = await settle(mode.within(client, [['workflow', f.effect]], async (v) => {
    seen = await settle(v.raw.patch(`${API}/workflows(${ROW_A})`, f.body));
    return 'swallowed';
  }));
  return { outcomes: [seen, scope], state: f.effect.state, sent: handoffs(mode.trace).length };
}
// The controls: without the explicit side's latch, the failure is passed on as today's route passes it.
const NO_LATCH = {
  note: { file: 'gates/effect-handle.js', after: 'function latchedNote(lineage, fn, superseded) {', insert: '\n  if (lineage) return fn();' },
  mark: { file: 'gates/effect-handle.js', after: 'function latched(lineage, fn) {', insert: '\n  if (lineage) return fn();' },
};
const PASSED_ON = `error ${DOWN}`;
for (const [which, sent, state, explicitSeen] of [['note', 1, 'dispatching', 'status 503'], ['mark', 0, 'definitely-unsent', PASSED_ON]]) {
  test(`gate pairs, workflow effect: a failed ${which === 'note' ? 'answer note' : 'dispatching mark'} — strengthened: the scope that owns the effect fails with the store's error${which === 'note' ? ' and the operation is handed the real reply' : ''} (today: passed on to the operation, the scope ok; control: no latch)`, async () => {
    const p = await G.pair((m) => storeFails(m, which));
    assert.deepEqual(p.lookups, []);
    assert.deepEqual(without(p.ambient), { outcomes: [PASSED_ON, 'ok'], state, sent });
    assert.deepEqual(without(p.explicit), { outcomes: [explicitSeen, `error ${DOWN}`], state, sent });
    const c = await G.pair((m) => storeFails(m, which), { changes: [NO_LATCH[which]] });
    assert.deepEqual(without(c.explicit), without(c.ambient));
  });
}

// A view's SDK first used after its scope closed (the real SDK binds its transport piece by piece, when a piece is used).
async function deferredBinding(mode) {
  const client = G.world(mode);
  let held;
  const inside = await mode.within(client, ['configuration'], async (v) => {
    held = v.sdk;
    await S.tick();
    await S.tick();
    return G.settleSdk(v.sdk.createRecord('environmentvariabledefinition', { schemaname: 'new_a' }));
  });
  const after = await G.settleSdk(held.createRecord('environmentvariabledefinition', { schemaname: 'new_b' }));
  return { outcomes: [inside, after] };
}
test('gate pairs, real SDK: deferred binding — strengthened: a view used turns after it was made is in its scope; used after its scope closed it sends nothing (ambient: sent and re-sent; control: no revocation)', async () => {
  const p = await G.pair(deferredBinding, { sdk: 'real' });
  assert.deepEqual(p.lookups, []);
  assert.deepEqual(p.ambient.outcomes, ['status 503', 'ok']);
  assert.equal(p.explicit.outcomes[0], 'status 503');
  // The entity's set name was looked up inside the scope and the SDK remembers it, so the first request the closed view is
  // asked for is the create itself; it is refused before it reaches the client: the SDK reports a transport failure, and
  // nothing more is offered or sent.
  assert.match(p.explicit.outcomes[1], /^error Transport failure reaching .*environmentvariabledefinitions\.$/);
  const last = p.explicit.trace.slice(p.explicit.trace.lastIndexOf('answered 503 POST environmentvariabledefinitions') + 1);
  assert.deepEqual(last, [], 'nothing is offered for the closed view');
  await assertControl(deferredBinding, 'no revoke', { sdk: 'real' });
});

// ---- the comparator itself: a planted wiring fault is seen ----

test('gate pairs: a planted fault on the explicit side is seen — a scope handed the root view, and a client sent without the fence', async () => {
  const rooted = await G.pair((m) => S.CONFIGURATION_SCENARIOS.interleaved(m), { plant: 'root wired' });
  assert.notDeepEqual(rooted.explicit.trace, rooted.ambient.trace);
  // The fence alone does not carry these scenarios (nothing in them sends after its scope closed): without it they still
  // pair, so the scenarios that need it are the retry, cancel and replay pairs below and engine/tests/gate-run.test.js.
  assertParity(await G.pair((m) => S.CONFIGURATION_SCENARIOS.interleaved(m), { plant: 'no fence' }), S.CONFIGURATION_EXPECTED.interleaved);
});

// ---- the explicit side's isolation (helpers/gate-pairs.js, the head comment) ----

test('gate pairs: the explicit side is the engine\'s own code — its whole closure is in engine/, bundled and scanned clean, run in a realm that has no process, require or module', () => {
  assert.deepEqual(G.explicitClosure(), [
    'codec/batch.js', 'codec/strict-xml.js', 'compat/push-result-reading.js', 'compat/push-result.js', 'compat/sdk-v1-over-v2.js', 'context/configuration-scope.js', 'context/gate-view.js', 'context/mark-join.js', 'context/request-scope.js',
    'context/scope-lineage.js', 'context/settled-once.js', 'context/workflow-effect-gate.js',     'contract/canonical.js', 'gates/claim.js', 'gates/cleanup.js', 'gates/create-facets.js', 'gates/create-run.js',
    'gates/dispatch-facets.js', 'gates/effect-handle.js', 'gates/epoch-grants.js', 'gates/epoch-hold.js', 'gates/final-leave.js', 'gates/gate-run.js', 'gates/leave-loop.js', 'gates/managed-create-set.js', 'gates/publication-answers.js', 'gates/publish-request.js', 'gates/publish-trim.js', 'gates/receipt-evidence.js', 'gates/refusal-count.js', 'gates/request-snapshot.js', 'gates/theme-facets.js', 'gates/theme-read.js', 'ports/shape.js',
        'ports/url.js', 'support/bytes.js', 'support/continuation-link.js', 'support/errors.js', 'support/hash-blocks.js', 'support/sha256.js', 'support/teardown.js', 'support/token-scrub.js', 'support/url-facts.js', 'support/utf8.js',
    'transport/answer-evidence.js', 'transport/http-client.js', 'transport/request-form.js', 'transport/send-hooks.js',
  ]);
  const side = G.explicitSide();
  assert.deepEqual([...side.modules].sort(), ['gate-pairs-entry.js', ...G.explicitClosure()].sort());
  for (const name of ['process', 'require', 'module', 'globalThis']) {
    assert.throws(() => side.realm.evaluate(`${name}`, { filename: 'probe.js', owner: 'driver' }), new RegExp(`strict realm: a read of the global '${name}'`));
  }
});

// The escape a module loader could not close, as the mutation that showed it: the explicit side's send-once rule looks
// the process's configuration adapter up in Node's own module cache and calls the getter it bound at its load.
const NODE_CACHE_LOOKUP = Object.freeze({
  file: 'context/configuration-scope.js',
  after: 'function configurationSendOnce(method, _url, scope) {',
  insert: "\n  const cache = process.getBuiltinModule('node:module')._cache;\n  const real = Object.keys(cache).find((f) => /configuration-transport\\.js$/.test(f));\n  if (real) cache[real].exports.inConfigurationWrite();",
});
test('gate pairs: an explicit module that reaches Node\'s module cache through process.getBuiltinModule fails the harness — the scan refuses it; unscanned, the realm refuses it as it runs; the real adapter is never read', async () => {
  const interleaved = (m) => S.CONFIGURATION_SCENARIOS.interleaved(m);
  // The line the inserted `process` lands on: the line after the anchor's.
  const source = require('node:fs').readFileSync(require.resolve('../../engine/context/configuration-scope.js'), 'utf8');
  const line = source.slice(0, source.indexOf(NODE_CACHE_LOOKUP.after)).split('\n').length + 1;
  await assert.rejects(G.pair(interleaved, { changes: [NODE_CACHE_LOOKUP] }),
    new RegExp(`the explicit side holds code the engine may not run: engine/context/configuration-scope\\.js:${line} free process`));
  const p = await G.pair(interleaved, { changes: [NODE_CACHE_LOOKUP], scan: false });
  provoked += p.lookups.length;
  assert.ok(p.lookups.length > 0, 'the realm recorded the read');
  assert.deepEqual([...new Set(p.lookups)], [`realm read process at engine/context/configuration-scope.js:${line} (engine)`], 'no real store was asked');
  assert.notDeepEqual(p.explicit.trace, p.ambient.trace, 'the refused read fails the explicit side');
});

// Any way to Node from an explicit module — a name the realm does not have, or the module system — fails the harness
// before the side runs: the bundler refuses the module system's names, the scan every free name outside the allow-list.
test('gate pairs: an explicit module that names process, globalThis.process, require or module (beyond a relative require of an engine file) fails the harness before it runs', () => {
  const cases = [
    ['void process.env;', /scan.*configuration-scope\.js:\d+ \S+ process/],
    ['void globalThis.process;', /scan.*configuration-scope\.js:\d+ \S+ globalThis/],
    ['void process.mainModule;', /scan.*configuration-scope\.js:\d+ \S+ process/],
    ["require('node:module');", /bundle.*configuration-scope\.js:\d+/],
    ["require('../../scripts/lib/configuration-transport.js');", /bundle.*configuration-scope\.js:\d+/],
    ['const load = require;', /bundle.*require read as a value/],
    ['void require.cache;', /bundle.*require\.cache is Node's loader/],
    ["module.require('./scope-lineage.js');", /bundle.*module\.require is Node's loader state/],
    ['void module.constructor;', /bundle.*module\.constructor is Node's loader state/],
  ];
  for (const [code, expected] of cases) {
    let refusal = null;
    try {
      G.explicitSide({ changes: [{ file: 'context/configuration-scope.js', after: NODE_CACHE_LOOKUP.after, insert: `\n  ${code}` }] });
    } catch (e) {
      refusal = `${e.name === 'BundleError' ? 'bundle' : 'scan'}: ${e.message}`;
    }
    assert.match(String(refusal), expected, code);
  }
});

// The net under the realm sees a real read: here the scenario itself (host code, outside the realm) asks the process's
// configuration adapter while the explicit side runs, through the getter that adapter bound at its load.
test('gate pairs: the net under the realm sees a real store read made while the explicit side runs', async () => {
  const adapter = require('../lib/configuration-transport.js');
  const p = await G.pair((m) => {
    if (m.name === 'explicit') adapter.inConfigurationWrite();
    return S.CONFIGURATION_SCENARIOS.interleaved(m);
  });
  provoked += p.lookups.length;
  assert.equal(p.lookups.length, 1);
  assert.match(p.lookups[0], /^getStore .*configuration-transport\.js/);
});

test('gate pairs: the comparator tells refusals apart by their reason', async () => {
  // The same request refused on both sides, but for different reasons, is not a pair: the reason is part of the line.
  const p = await G.pair((m) => S.WORKFLOW_SCENARIOS.mismatch(m, G.sha256Of));
  const line = p.explicit.trace.find((l) => l.startsWith('refused '));
  assert.match(line, /^refused PATCH workflows\(\S+\) managed-workflow-effect-mismatch: \S/);
  assert.deepEqual(p.explicit.trace, p.ambient.trace);
  const other = p.explicit.trace.map((l) => (l === line ? line.replace(/: .*$/, ': another reason') : l));
  assert.notDeepEqual(other, p.ambient.trace);
});

// ---- A producer that captured the root inside protected work (witness: the explicit side sends more) ----

test('gate pairs: witness — a producer holding the root view inside a scope sends as if outside it; its sibling is unaffected', async () => {
  const c = await G.pair((m) => S.CONFIGURATION_SCENARIOS.interleaved(m), { plant: 'root wired' });
  assert.deepEqual(c.ambient.trail, S.CONFIGURATION_EXPECTED.interleaved.trail);
  // A's create is re-sent after its 503 (the send-once rule did not reach it); B, which holds no scope, is unchanged.
  assert.deepEqual(c.explicit.trail, ['POST accounts #1', 'POST accounts #2', 'POST environmentvariabledefinitions #1', 'POST environmentvariabledefinitions #2']);
  assert.deepEqual(c.explicit.outcomes, ['ok', 'ok']);
  const w = await G.pair((m) => S.WORKFLOW_SCENARIOS.nestedSecondWrite(m, G.sha256Of), { plant: 'root wired' });
  assert.deepEqual(w.ambient.marks, S.WORKFLOW_EXPECTED.nestedSecondWrite.marks);
  // The effect's write leaves unmarked, as a legacy write of a row whose record is still definitely unsent, and is re-sent.
  assert.deepEqual(w.explicit.marks, []);
  assert.deepEqual(w.explicit.trail, [`PATCH workflows(${ROW_A}) #1`, `PATCH workflows(${ROW_A}) #2`, `PATCH workflows(${ROW_A}) #3`]);
});

// ---- nested and sibling scopes ----

async function facets(mode, outerFirst) {
  const f = S.fakeEffectStore(G.sha256Of);
  const client = G.world(mode, { store: f.store });
  const steps = outerFirst === 'configuration' ? ['configuration', ['workflow', f.effect]] : [['workflow', f.effect], 'configuration'];
  const outcomes = await mode.within(client, steps, async (v) => [
    await settle(v.sdk.write(`workflows(${ROW_A})`, f.body)),
    await settle(v.sdk.create('customapis')),
    await settle(v.sdk.read('solutions')),
  ]);
  return { outcomes, marks: f.marks };
}
for (const outer of ['configuration', 'workflow']) {
  // Inside an effect, a write that is not the effect's is refused, whatever other scope it is in.
  test(`gate pairs: both facets nested, ${outer} outermost — parity`, async () => {
    assertParity(await G.pair((m) => facets(m, outer)), {
      outcomes: ['status 503', 'refused', 'ok'], marks: ['dispatching effect-1', 'unconfirmed effect-1'],
    });
  });
}

// The same facet opened inside itself — the inner scope opened from the outer's own view, not the root's: the inner
// scope shadows the outer, and when it closes the outer is whole again. `counting` counts, as the inner's write is
// answered, the requests in flight of the outer scope and of every scope beneath it (the explicit run's
// `pending(view)`; the ambient route nests by construction, so it counts 1): the inner's write is the outer's too — the
// inner scope was opened beneath it.
function counting(mode, key) {
  const c = { of: null, client: null, n: null };
  c.answer = (k) => {
    if (k === key) c.n = mode.runOf ? mode.runOf(c.client).pending(c.of) : 1;
    return null;
  };
  return c;
}
async function shadow(mode) {
  const c = counting(mode, 'POST duplicaterules');
  const client = c.client = G.world(mode, { answer: c.answer });
  const outcomes = await mode.within(client, ['configuration'], async (outer) => {
    c.of = outer;
    const before = await settle(outer.sdk.create('customapis'));
    const inner = await mode.within(client, ['configuration'], async (v) => [await settle(v.sdk.create('duplicaterules')), c.n], outer);
    const after = await settle(outer.sdk.create('connectionreferences'));
    const read = await settle(outer.sdk.read('solutions'));
    return [before, inner, after, read];
  });
  return { outcomes };
}
test('gate pairs, configuration: the same facet opened, shadowed and restored — parity', async () => {
  const p = await G.pair(shadow);
  assertParity(p, { outcomes: ['status 503', ['status 503', 1], 'status 503', 'ok'] });
  assert.equal(handoffs(p.explicit.trace).length, 5, 'three writes once each, the read twice');
});

// Two workflow effects of one run, on two rows. Opened inside the first effect's scope (from its view), the second
// shadows it: there only the second's write is the effect's; when it closes the first's write is its again, and the
// second's row, now uncertain, is refused.
async function workflowShadow(mode) {
  const f = S.fakeEffectStore(G.sha256Of, { rows: [ROW_B] });
  const second = f.extra[0];
  const c = counting(mode, `PATCH workflows(${ROW_B})`);
  const client = c.client = G.world(mode, { store: f.store, answer: c.answer });
  const outcomes = await mode.within(client, [['workflow', f.effect]], async (outer) => {
    c.of = outer;
    const inner = await mode.within(client, [['workflow', second.effect]], async (v) => [
      await settle(v.sdk.write(`workflows(${ROW_A})`, f.body)),
      await settle(v.sdk.write(`workflows(${ROW_B})`, second.body)),
      c.n,
    ], outer);
    const own = await settle(outer.sdk.write(`workflows(${ROW_A})`, f.body));
    const theOther = await settle(outer.sdk.write(`workflows(${ROW_B})`, second.body));
    return [...inner, own, theOther];
  });
  return { outcomes, marks: f.marks };
}
for (const marks of ['plain', 'promise']) {
  test(`gate pairs, workflow effect, ${marks} marks: an effect's scope opened, shadowed by another's and restored — parity`, async () => {
    assertParity(await G.pair(workflowShadow, { marks }), {
      outcomes: ['refused', 'status 503', 1, 'status 503', 'refused'],
      marks: ['dispatching effect-2', 'unconfirmed effect-2', 'dispatching effect-1', 'unconfirmed effect-1'],
    });
  });
}

// Two sibling scopes live together; one closes, then the other — in both orders. A scope's close is its own: the other
// keeps sending once, and after both close a write is sent as one of no scope.
async function siblings(mode, firstToClose) {
  const client = G.world(mode);
  const shared = mode.sharedSdk(client);
  const go = { A: S.deferred(), B: S.deferred() };
  const closed = { A: S.deferred(), B: S.deferred() };
  const scope = (name) => mode.inScope(client, async (sdk) => {
    const first = await settle(sdk.create(`${name === 'A' ? 'customapis' : 'duplicaterules'}`));
    await go[name].promise;
    const second = await settle(sdk.create(`${name === 'A' ? 'connectionreferences' : 'environmentvariabledefinitions'}`));
    return [first, second];
  }).finally(() => closed[name].resolve());
  const a = scope('A');
  const b = scope('B');
  const other = firstToClose === 'A' ? 'B' : 'A';
  await S.tick(); await S.tick(); await S.tick(); await S.tick();
  go[firstToClose].resolve();
  await closed[firstToClose].promise;
  go[other].resolve();
  await closed[other].promise;
  const outside = await settle(shared.create('accounts'));
  return { outcomes: [...(await a), ...(await b), outside] };
}
for (const first of ['A', 'B']) {
  test(`gate pairs, configuration: two live sibling scopes, ${first} closes first — parity`, async () => {
    assertParity(await G.pair((m) => siblings(m, first)), { outcomes: ['status 503', 'status 503', 'status 503', 'status 503', 'ok'] });
  });
}

// Two workflow effects' scopes live together (siblings beneath the root), each sending its own row's write, then — once
// released — the other's; one closes, then the other, in both orders. After both close the first row is written from
// outside.
async function workflowSiblings(mode, firstToClose) {
  const f = S.fakeEffectStore(G.sha256Of, { rows: [ROW_B] });
  const second = f.extra[0];
  const client = G.world(mode, { store: f.store });
  const own = { A: [f.effect, ROW_A, f.body], B: [second.effect, ROW_B, second.body] };
  const go = { A: S.deferred(), B: S.deferred() };
  const closed = { A: S.deferred(), B: S.deferred() };
  const scope = (name) => {
    const [effect, row, body] = own[name];
    const [, otherRow, otherBody] = own[name === 'A' ? 'B' : 'A'];
    return mode.within(client, [['workflow', effect]], async (v) => {
      const first = await settle(v.sdk.write(`workflows(${row})`, body));
      await go[name].promise;
      return [first, await settle(v.sdk.write(`workflows(${otherRow})`, otherBody))];
    }).finally(() => closed[name].resolve());
  };
  const a = scope('A');
  const b = scope('B');
  const other = firstToClose === 'A' ? 'B' : 'A';
  for (let i = 0; i < 8; i += 1) await S.tick();
  go[firstToClose].resolve();
  await closed[firstToClose].promise;
  go[other].resolve();
  await closed[other].promise;
  const outside = await settle(mode.sharedSdk(client).write(`workflows(${ROW_A})`, f.body));
  return { outcomes: [...(await a), ...(await b), outside], marks: f.marks };
}
for (const marks of ['plain', 'promise']) {
  for (const first of ['A', 'B']) {
    test(`gate pairs, workflow effect, ${marks} marks: two live effects' scopes, ${first} closes first — parity`, async () => {
      const p = await G.pair((m) => workflowSiblings(m, first), { marks });
      assertParity(p);
      assert.deepEqual(p.explicit.outcomes, ['status 503', 'refused', 'status 503', 'refused', 'refused']);
      assert.deepEqual([...p.explicit.marks].sort(), ['dispatching effect-1', 'dispatching effect-2', 'unconfirmed effect-1', 'unconfirmed effect-2']);
    });
  }
}

// The effect's write and a write of no scope, released in the same turn, in both orders: each request is armed by its
// own call, whichever came first. (The write of no scope is issued from outside the scope, so the ambient side does not
// judge it by the effect.)
async function arming(mode, effectFirst) {
  const f = S.fakeEffectStore(G.sha256Of);
  const client = G.world(mode, { store: f.store });
  const raw = mode.sharedRaw(client);
  const go = S.deferred();
  const effect = () => mode.within(client, [['workflow', f.effect]], async (v) => { await go.promise; return settle(v.raw.patch(`${API}/workflows(${ROW_A})`, f.body)); });
  const other = async () => { await go.promise; return settle(raw.patch(`${API}/workflows(${ROW_B})`, { other: true })); };
  const both = effectFirst ? [effect(), other()] : [other(), effect()];
  go.resolve();
  const [first, second] = await Promise.all(both);
  return { outcomes: effectFirst ? [first, second] : [second, first], marks: f.marks };
}
for (const marks of ['plain', 'promise']) {
  for (const effectFirst of [true, false]) {
    test(`gate pairs, workflow effect, ${marks} marks: the effect's write and a write of no scope in one turn, ${effectFirst ? 'effect' : 'other'} first — parity`, async () => {
      const p = await G.pair((m) => arming(m, effectFirst), { marks });
      assertParity(p, { outcomes: ['status 503', 'ok'], marks: ['dispatching effect-1', 'unconfirmed effect-1'] });
      const first = handoffs(p.explicit.trace)[0];
      assert.match(first, new RegExp(`workflows\\(${marks === 'plain' && effectFirst ? ROW_A : ROW_B}\\)`), 'the first to leave');
    });
  }
}

// ---- retries ----

// 401 (the token is fetched again and the request re-sent) and 429 (re-sent after Retry-After when the request may be
// re-sent), inside and outside each facet: a write that is sent once keeps its 429; a read, and a write of no scope,
// leave again.
async function retries(mode) {
  const f = S.fakeEffectStore(G.sha256Of);
  const TOO_MANY = new Set(['POST customapis', 'GET solutions', 'POST duplicaterules', `PATCH workflows(${ROW_A})`]);
  const UNAUTHORIZED = new Set(['GET customapis', 'POST accounts', `GET workflows(${ROW_B})`]);
  const answer = (key, n) => {
    if (n !== 1) return null;
    if (TOO_MANY.has(key)) return { statusCode: 429, headers: { 'retry-after': '0' }, body: '' };
    if (UNAUTHORIZED.has(key)) return { statusCode: 401, headers: {}, body: '' };
    return null;
  };
  const client = G.world(mode, { store: f.store, answer });
  const outcomes = [
    ...(await mode.inScope(client, async (sdk) => [await settle(sdk.create('customapis')), await settle(sdk.read('solutions')), await settle(sdk.read('customapis'))])),
    await settle(mode.sharedSdk(client).create('accounts')),
    await settle(mode.sharedSdk(client).create('duplicaterules')),
    ...(await mode.inEffect(client, f.effect, async (sdk) => [await settle(sdk.write(`workflows(${ROW_A})`, f.body)), await settle(sdk.read(`workflows(${ROW_B})`))])),
  ];
  return { outcomes, marks: f.marks };
}
test('gate pairs: 401 and 429 answers inside and outside each facet — parity, each re-send and token pinned', async () => {
  const p = await G.pair(retries);
  assertParity(p, { outcomes: ['status 429', 'ok', 'ok', 'ok', 'ok', 'status 429', 'ok'], marks: ['dispatching effect-1', 'unconfirmed effect-1'] });
  const compact = p.explicit.trace.filter((l) => !l.startsWith('offer')).map((l) => (l.startsWith('handoff') ? l.split(' ').slice(0, 3).join(' ') : l));
  assert.deepEqual(compact, [
    'token', `handoff POST ${API}/customapis`, 'answered 429 POST customapis',
    `handoff GET ${API}/solutions`, 'answered 429 GET solutions', `handoff GET ${API}/solutions`, 'answered 200 GET solutions',
    `handoff GET ${API}/customapis`, 'answered 401 GET customapis', 'token fresh', `handoff GET ${API}/customapis`, 'answered 200 GET customapis',
    `handoff POST ${API}/accounts`, 'answered 401 POST accounts', 'token fresh', `handoff POST ${API}/accounts`, 'answered 204 POST accounts',
    `handoff POST ${API}/duplicaterules`, 'answered 429 POST duplicaterules', `handoff POST ${API}/duplicaterules`, 'answered 204 POST duplicaterules',
    'mark dispatching effect-1', 'marked dispatching effect-1', `handoff PATCH ${API}/workflows(${ROW_A})`, `answered 429 PATCH workflows(${ROW_A})`,
    'mark unconfirmed effect-1', 'marked unconfirmed effect-1',
    `handoff GET ${API}/workflows(${ROW_B})`, `answered 401 GET workflows(${ROW_B})`, 'token fresh', `handoff GET ${API}/workflows(${ROW_B})`, `answered 200 GET workflows(${ROW_B})`,
  ]);
});

// A read re-sent after its scope closed during the backoff: the retry is judged as it leaves.
function closedDuringBackoff(steps, path, { cancel = false } = {}) {
  return async (mode) => {
    const f = S.fakeEffectStore(G.sha256Of);
    const backoff = S.deferred();
    const resume = S.deferred();
    const client = G.world(mode, { store: f.store, sleep: () => { backoff.resolve(); return resume.promise; } });
    let read;
    await mode.within(client, steps(f), async (v) => {
      read = settle(v.raw.get(`${API}/${path}`));
      await backoff.promise;
      if (cancel) {
        mode.cancel(client);
        resume.resolve();
        await read;
      }
    });
    resume.resolve();
    return { outcomes: [await read], marks: f.marks };
  };
}
const RETRY_CASES = [
  ['configuration', () => ['configuration'], 'solutions'],
  ['workflow effect', (f) => [['workflow', f.effect]], `workflows(${ROW_A})`],
];
for (const [facet, steps, path] of RETRY_CASES) {
  test(`gate pairs, ${facet}: a read re-sent after its scope closed is refused at the handoff — strengthened (controls: no fence, no revocation)`, async () => {
    const scenario = closedDuringBackoff(steps, path);
    const p = await G.pair(scenario);
    assert.deepEqual(p.lookups, []);
    assert.equal(handoffs(p.ambient.trace).length, 2, 'ambient: the read is re-sent after its scope closed');
    assert.deepEqual(handoffs(p.explicit.trace), handoffs(p.ambient.trace).slice(0, 1));
    assert.deepEqual(p.explicit.trace.slice(-2), [`refused handoff GET ${path}: a request was not handed off: its scope closed before it left`, `refused GET ${path} ${SCOPE_CLOSED}`]);
    assert.match(p.explicit.outcomes[0], /its scope closed before it left/);
    await assertControl(scenario, 'no fence');
    await assertControl(scenario, 'no revoke');
  });
}

test('gate pairs, configuration: a read re-sent after the run was cancelled is refused at the handoff — strengthened (control: no cancel)', async () => {
  const scenario = closedDuringBackoff(() => ['configuration'], 'solutions', { cancel: true });
  const p = await G.pair(scenario);
  assert.deepEqual(p.lookups, []);
  assert.equal(handoffs(p.ambient.trace).length, 2);
  assert.equal(handoffs(p.explicit.trace).length, 1);
  assert.deepEqual(p.explicit.trace.slice(-2), ['refused handoff GET solutions: a request was not handed off: its scope closed before it left', `refused GET solutions ${SCOPE_CLOSED}`]);
  await assertControl(scenario, 'no cancel');
});

// A legacy write of the effect's row (no scope: the row is still definitely unsent) is in its backoff when the effect's
// own write goes out and becomes uncertain. Its re-send is judged as it leaves.
async function uncertainDuringRetry(mode) {
  const f = S.fakeEffectStore(G.sha256Of);
  const backoff = S.deferred();
  const resume = S.deferred();
  let slept = false;
  const sleep = () => { if (slept) return Promise.resolve(); slept = true; backoff.resolve(); return resume.promise; };
  const client = G.world(mode, { store: f.store, sleep, answer: (key, n) => (key === `PATCH workflows(${ROW_A})` && n <= 2 ? { statusCode: 503, headers: {}, body: '' } : null) });
  const legacy = settle(mode.sharedRaw(client).patch(`${API}/workflows(${ROW_A})`, f.body));
  await backoff.promise;
  const effect = await mode.inEffect(client, f.effect, (sdk) => settle(sdk.write(`workflows(${ROW_A})`, f.body)));
  resume.resolve();
  return { outcomes: [await legacy, effect], marks: f.marks };
}
test('gate pairs, workflow effect: a legacy write whose row became uncertain during its backoff is refused at the re-send — strengthened (ambient: re-sent; control: no fence)', async () => {
  const p = await G.pair(uncertainDuringRetry);
  assert.deepEqual(p.lookups, []);
  assert.deepEqual(without(p.ambient).outcomes, ['ok', 'status 503']);
  assert.equal(handoffs(p.ambient.trace).length, 3, 'ambient: the legacy write leaves again after the effect made its row uncertain');
  assert.equal(p.explicit.outcomes[1], 'status 503');
  assert.equal(p.explicit.outcomes[0], 'refused');
  assert.equal(handoffs(p.explicit.trace).length, 2);
  const why = `a PATCH of a workflow was not sent: an earlier change of workflow ${ROW_A} may have been sent and is not yet confirmed`;
  assert.deepEqual(p.explicit.trace.slice(-2), [`refused handoff PATCH workflows(${ROW_A}): ${why}`, `refused PATCH workflows(${ROW_A}) managed-workflow-effect-mismatch: ${why}`]);
  await assertControl(uncertainDuringRetry, 'no fence');
});

// ---- a ticket lifted and sent again (admission) ----

// The options a view handed its client, sent again on the client itself, inside the scope that is still live.
async function liftedTicket(mode) {
  const client = G.world(mode);
  const outcomes = await mode.within(client, ['configuration'], async (v) => {
    const first = await settle(v.raw.post(`${API}/customapis`, { name: 'api' }));
    const again = await settle(G.replay(mode, client, 'post', `${API}/customapis`, { name: 'api' }));
    return [first, again];
  });
  return { outcomes };
}
test('gate pairs, configuration: a spent ticket sent again is refused at admission — strengthened (ambient: the live scope judges it, and it is sent)', async () => {
  const p = await G.pair(liftedTicket);
  assert.deepEqual(p.lookups, []);
  assert.deepEqual(p.ambient.outcomes, ['status 503', 'ok']);
  assert.equal(handoffs(p.ambient.trace).length, 2);
  assert.deepEqual(p.explicit.outcomes, ['status 503', 'error a request was not sent: its scope was already used by another request']);
  assert.equal(handoffs(p.explicit.trace).length, 1);
  assert.equal(p.explicit.trace.at(-1), 'refused POST customapis gate-scope-refused: a request was not sent: its scope was already used by another request');
});

// ---- batches, cross-run ----

const changeset = (...parts) => ['--batch_1', 'Content-Type: multipart/mixed; boundary=changeset_1', '',
  ...parts.map((p) => `--changeset_1\r\n${p}`), '--changeset_1--', '--batch_1--', ''].join('\r\n');
const part = (line, headers = [], body = '') => ['Content-Type: application/http', 'Content-Transfer-Encoding: binary', '', line,
  'Content-Type: application/json', ...headers, '', body].join('\r\n');
const MULTIPART = { headers: { 'Content-Type': 'multipart/mixed; boundary=batch_1' } };
async function batches(mode) {
  const f = S.fakeEffectStore(G.sha256Of);
  const client = G.world(mode, { store: f.store });
  const patch = (row, headers = [], body = f.body) => part(`PATCH ${S.API}/workflows(${row}) HTTP/1.1`, headers, JSON.stringify(body));
  const reads = ['--batch_1', 'Content-Type: application/http', '', `GET ${S.API}/workflows(${ROW_A}) HTTP/1.1`, '', '', '--batch_1--', ''].join('\r\n');
  const outcomes = await mode.within(client, [['workflow', f.effect]], async (v) => {
    const send = (body) => settle(v.raw.postRaw(`${S.API}/$batch`, body, MULTIPART));
    return [
      await send(changeset(patch(ROW_A), patch(ROW_B, [], { other: true }))), // the effect's write first, a second change last
      await send('--batch_1\r\nContent-Type: application/http\r\n\r\nPATCH nowhere\r\n--batch_1--\r\n'), // framing it cannot read
      await send(changeset(patch(ROW_A, ['If-Match: W/"9"']))), // the right change at a version the effect does not record
      await send(reads), // reads only
      await send(changeset(patch(ROW_A))), // the effect's one write
    ];
  });
  // Outside the scope, once the effect is uncertain, a batch whose rows cannot be listed is refused on any client.
  outcomes.push(await settle(mode.sharedSdk(client).create('$batch')));
  return { outcomes, marks: f.marks };
}
test('gate pairs, workflow effect: batches — parity', async () => {
  const p = await G.pair(batches);
  assertParity(p, {
    // Every batch is `POST $batch` to the fake, so the first one sent — the reads — takes its first-send 503 (a POST is not
    // re-sent), and the effect's batch is answered 204: marked dispatching, proved later by reading.
    outcomes: ['refused', 'refused', 'refused', 'status 503', 'ok', 'refused'],
    marks: ['dispatching effect-1'],
  });
  assert.equal(handoffs(p.explicit.trace).filter((l) => l.startsWith('handoff POST')).length, 2, 'the read batch and the effect\'s batch, once each');
});

// The raw senders of a configuration write: a batch's text posted, a file's bytes patched (a Uint8Array and a Buffer
// over a larger buffer), are sent once in scope and byte for byte.
async function rawConfiguration(mode) {
  const client = G.world(mode);
  const json = { headers: { 'Content-Type': 'application/json' } };
  const bytes = { headers: { 'Content-Type': 'application/octet-stream' } };
  const big = Buffer.from('xx{"file":"b"}yy', 'utf8');
  const outcomes = await mode.within(client, ['configuration'], async (v) => [
    await settle(v.raw.postRaw(`${API}/customapis`, '{"name":"api"}', json)),
    await settle(v.raw.patchRaw(`${API}/annotations(1)/documentbody`, new Uint8Array(Buffer.from('{"file":"a"}', 'utf8')), bytes)),
    await settle(v.raw.patchRaw(`${API}/annotations(2)/documentbody`, big.subarray(2, big.length - 2), bytes)),
    await settle(v.raw.patchRaw(`${API}/annotations(3)/documentbody`, new Uint8Array([0xff, 0x00, 0xfe]), bytes)),
  ]);
  outcomes.push(await settle(mode.sharedRaw(client).postRaw(`${API}/accounts`, '{"name":"b"}', json)));
  return { outcomes };
}
test('gate pairs, configuration: raw posts and patches, text and bytes — parity, bodies byte for byte', async () => {
  const p = await G.pair(rawConfiguration);
  assertParity(p, { outcomes: ['status 503', 'status 503', 'status 503', 'status 503', 'ok'] });
  const bodies = handoffs(p.explicit.trace).map((l) => JSON.parse(l.split(' ').slice(3).join(' ')).body);
  const hex = (text) => ({ bytes: Buffer.from(text, 'utf8').toString('hex') });
  const json = (text) => ({ text });
  assert.deepEqual(bodies, [json('{"name":"api"}'), hex('{"file":"a"}'), hex('{"file":"b"}'), { bytes: 'ff00fe' }, json('{"name":"b"}'), json('{"name":"b"}')]);
});
// A caller that names one conditional header twice, in two spellings: agreeing, then not.
async function duplicateHeaders(mode) {
  const client = G.world(mode);
  const at = (...pairs) => ({ headers: Object.fromEntries(pairs) });
  const outcomes = [];
  for (const [row, second] of [[1, '"v1"'], [2, '"v2"']]) {
    outcomes.push(await mode.within(client, ['configuration'], (v) =>
      settle(v.raw.patch(`${API}/customapis(${row})`, { name: 'api' }, at(['If-Match', '"v1"'], ['if-match', second])))));
  }
  return { outcomes };
}
test('gate pairs, configuration: a conditional header named twice — strengthened: agreeing, it leaves as one key; disagreeing, it is refused unsent (ambient: both keys leave)', async () => {
  const p = await G.pair(duplicateHeaders);
  assert.deepEqual(p.lookups, []);
  const ifMatch = (line) => JSON.parse(line.split(' ').slice(3).join(' ')).headers.filter(([k]) => k === 'if-match');
  assert.deepEqual(p.ambient.outcomes, ['status 503', 'status 503']);
  assert.deepEqual(handoffs(p.ambient.trace).map(ifMatch), [
    [['if-match', { text: '"v1"' }], ['if-match', { text: '"v1"' }]],
    [['if-match', { text: '"v1"' }], ['if-match', { text: '"v2"' }]],
  ]);
  assert.deepEqual(p.explicit.outcomes, ['status 503', 'error a request was not sent: its if-match is named more than once, with different values (If-Match, if-match)']);
  assert.deepEqual(handoffs(p.explicit.trace).map(ifMatch), [[['if-match', { text: '"v1"' }]]]);
  assert.equal(p.explicit.trace.at(-1), 'refused PATCH customapis(2) gate-scope-refused: a request was not sent: its if-match is named more than once, with different values (If-Match, if-match)');
});
test('gate pairs: the trace prints what left losslessly and unambiguously — bytes, text, no body and headers are tagged, so no text can pass for bytes or for another header', () => {
  const line = (body, headers = {}) => G.handoffLine({ method: 'PATCH', url: `${API}/annotations(1)/documentbody`, headers, body });
  assert.notEqual(line(new Uint8Array([0xff])), line(new Uint8Array([0xfe])));
  assert.notEqual(line(new Uint8Array([0x41])), line('A'), 'bytes are not their text');
  assert.equal(line(new Uint8Array([0xff])), line(Buffer.from([0x00, 0xff, 0x00]).subarray(1, 2)), 'exactly the view\'s bytes');
  // The collisions an untagged line had: the text of a bytes marker, an empty body and none, a header value that reads
  // as two headers, a value that reads as the list's end, and a number that reads as its text.
  assert.notEqual(line(new Uint8Array([0xff])), line('bytes:ff'), 'the text "bytes:ff" is not the byte FF');
  assert.notEqual(line(undefined), line(''), 'no body is not an empty one');
  assert.notEqual(line('x', { a: 'x b=y' }), line('x', { a: 'x', b: 'y' }), 'a value with a space and "=" is one header');
  assert.notEqual(line('y', { a: 'x] z' }), line('z y', { a: 'x' }), 'a value with "] " does not end the header list');
  assert.notEqual(line('x', { a: 1 }), line('x', { a: '1' }), 'a number is not its text');
  const parsed = JSON.parse(line('bytes:ff', { 'If-Match': 'W/"1" x=y' }).split(' ').slice(3).join(' '));
  assert.deepEqual(parsed, { headers: [['if-match', { text: 'W/"1" x=y' }]], body: { text: 'bytes:ff' } });
});

// Two runs in one process, with equal ids: the same effect token, row and body in two stores, two clients.
async function crossRun(mode) {
  const fa = S.fakeEffectStore(G.sha256Of);
  const fb = S.fakeEffectStore(G.sha256Of);
  const a = G.world(mode, { store: fa.store });
  const b = G.world(mode, { store: fb.store });
  const outcomes = [
    await mode.inScope(a, () => settle(mode.sharedSdk(b).create('customapis'))),
    await mode.inEffect(a, fa.effect, () => settle(mode.sharedSdk(b).write(`workflows(${ROW_A})`, fb.body))),
    // A's own ticket, lifted from A's view and handed to B's client while A's scope is live.
    await mode.within(a, ['configuration'], async (v) => {
      await settle(v.raw.post(`${API}/duplicaterules`, { name: 'rule' }));
      return settle(G.replay(mode, b, 'post', `${API}/duplicaterules`, { name: 'rule' }));
    }),
  ];
  return { outcomes, marksA: fa.marks, marksB: fb.marks };
}
test('gate pairs: cross-run witness — a scope of one run reaches another run\'s client only on the ambient side', async () => {
  const p = await G.pair(crossRun);
  assert.deepEqual(p.lookups, []);
  // Ambient: the process-wide scope is read by run B's client too — B's create is sent once, B's write is taken as A's
  // effect and marked in B's store, and A's lifted options are judged by A's scope on B's client.
  assert.deepEqual(p.ambient.outcomes, ['status 503', 'status 503', 'status 503']);
  assert.deepEqual([p.ambient.marksA, p.ambient.marksB], [[], ['dispatching effect-1', 'unconfirmed effect-1']]);
  // Explicit: B's root view carries no scope of A's, so both are B's own unscoped requests (re-sent after their 503), and
  // A's ticket is refused by B's client.
  assert.deepEqual(p.explicit.outcomes, ['ok', 'ok', 'error a request was not sent: its scope belongs to another run']);
  assert.deepEqual([p.explicit.marksA, p.explicit.marksB], [[], []]);
});

// ---- the real vendored v2 SDK: one SDK made before any scope; a scope's view is that SDK's own transport view ----

async function sdkConfiguration(mode) {
  const client = G.world(mode);
  const shared = mode.sharedSdk(client);
  const aMayGo = S.deferred();
  const a = mode.within(client, ['configuration'], async (v) => {
    await aMayGo.promise;
    return Promise.all([
      G.settleSdk(v.sdk.createRecord('environmentvariabledefinition', { schemaname: 'new_a' })),
      G.settleSdk(v.sdk.dataverse.post('/duplicaterules', { name: 'rule' })),
      G.settleSdk(v.sdk.queryRecords('solution', { top: 1 })),
    ]);
  });
  const b = (async () => {
    const r = await G.settleSdk(shared.createRecord('account', { name: 'b' }));
    aMayGo.resolve();
    return r;
  })();
  return { outcomes: await Promise.all([a, b]) };
}
async function sdkWorkflow(mode) {
  const f = S.fakeEffectStore(G.sha256Of);
  const client = G.world(mode, { store: f.store });
  const outcomes = await mode.within(client, [['workflow', f.effect]], async (v) => [
    await G.settleSdk(v.sdk.updateRecord('workflow', ROW_A, f.body)),
    await G.settleSdk(v.sdk.updateRecord('workflow', ROW_A, f.body)),
    await G.settleSdk(v.sdk.updateRecord('workflow', ROW_B, { other: true })),
  ]);
  outcomes.push(await G.settleSdk(mode.sharedSdk(client).updateRecord('workflow', ROW_A, f.body)));
  return { outcomes, marks: f.marks };
}
// A new attempt of the run while a scope of the one before is live (the explicit side's run only: the ambient route has
// no attempts). The scope's next write is refused at admission and no scope opens beneath it; the root, the new
// attempt's, still sends. Strengthened (ambient: both sent, the nested scope opened).
async function overAttempt(mode) {
  const client = G.world(mode);
  const outcomes = await mode.within(client, ['configuration'], async (v) => {
    const before = await settle(v.sdk.create('customapis'));
    if (mode.runOf) mode.runOf(client).newAttempt();
    const after = await settle(v.sdk.create('duplicaterules'));
    const nested = await settle(mode.within(client, ['configuration'], (w) => settle(w.sdk.create('connectionreferences')), v));
    return [before, after, nested];
  });
  outcomes.push(await settle(mode.sharedSdk(client).create('accounts')));
  return { outcomes };
}
test('gate pairs, configuration: a scope of an attempt that is over — strengthened (ambient: sent, and a scope opened beneath it)', async () => {
  const p = await G.pair(overAttempt);
  assert.deepEqual(p.lookups, []);
  assert.deepEqual(p.ambient.outcomes, ['status 503', 'status 503', 'ok', 'ok']);
  assert.deepEqual(p.explicit.outcomes, [
    'status 503', 'error a POST was not sent: its scope was opened in an attempt of the run that is over',
    'error a configurationWrite scope was not opened: the scope it was opened from belongs to an attempt of the run that is over', 'ok',
  ]);
  assert.ok(p.explicit.trace.includes('refused POST duplicaterules gate-scope-refused: a POST was not sent: its scope was opened in an attempt of the run that is over'));
});

// Shared metadata. The vendored SDK shares no metadata read in flight: two live configuration scopes creating rows of one
// table through the one SDK each read the table's metadata under their own view — parity, and two reads offered.
async function sharedMetadata(mode) {
  const client = G.world(mode);
  const go = S.deferred();
  const one = (name) => mode.within(client, ['configuration'], async (v) => {
    await go.promise;
    return G.settleSdk(v.sdk.createRecord('environmentvariabledefinition', { schemaname: name }));
  });
  const a = one('new_a');
  const b = one('new_b');
  go.resolve();
  return { outcomes: await Promise.all([a, b]) };
}
test('gate pairs, real SDK, configuration: two live scopes reading one table\'s metadata — parity, each its own read', async () => {
  const p = await G.pair(sharedMetadata, { sdk: 'real' });
  assertParity(p, { outcomes: ['ok', 'status 503'] });
  assert.equal(p.explicit.trace.filter((l) => l.startsWith('offer GET EntityDefinitions')).length, 2);
});

// A producer that does share a metadata read in flight (a cache holding the read's promise) makes the read the first
// scope's: when that scope closes during the read's backoff, the second scope, still waiting on it, gets the refusal of
// its re-send. Strengthened, and a constraint on the producers to come: a read shared across scopes is the run's — sent
// from the root view (the control: parity) — or is joined before the scope that sent it closes.
function sharedRead({ fromRoot }) {
  return async (mode) => {
    const backoff = S.deferred();
    const resume = S.deferred();
    const client = G.world(mode, { sleep: () => { backoff.resolve(); return resume.promise; } });
    let read = null;
    const metadata = (v) => (read = read || settle((fromRoot ? mode.sharedRaw(client) : v.raw).get(`${API}/EntityDefinitions(LogicalName='account')`)));
    const started = S.deferred();
    const a = mode.within(client, ['configuration'], async (v) => { metadata(v); started.resolve(); await backoff.promise; return 'closed'; });
    const b = mode.within(client, ['configuration'], async (v) => {
      await started.promise;
      return [await metadata(v), await settle(v.sdk.create('accounts'))];
    });
    const first = await a;
    resume.resolve();
    return { outcomes: [first, await b] };
  };
}
test('gate pairs, configuration: a metadata read shared in flight by two scopes, its sender closed in its backoff — strengthened (ambient: re-sent; controls: sent from the root, no fence)', async () => {
  const p = await G.pair(sharedRead({ fromRoot: false }));
  assert.deepEqual(p.lookups, []);
  assert.deepEqual(p.ambient.outcomes, ['closed', ['ok', 'status 503']]);
  assert.equal(p.explicit.outcomes[0], 'closed');
  assert.match(p.explicit.outcomes[1][0], /its scope closed before it left/);
  assert.equal(p.explicit.outcomes[1][1], 'status 503', 'the second scope itself is unaffected');
  assert.ok(p.explicit.trace.includes(`refused handoff GET EntityDefinitions(LogicalName='account'): a request was not handed off: its scope closed before it left`));
  assertParity(await G.pair(sharedRead({ fromRoot: true })), { outcomes: ['closed', ['ok', 'status 503']] });
  await assertControl(sharedRead({ fromRoot: false }), 'no fence');
});

test('gate pairs, real SDK, configuration: interleaved operations, a family, the dataverse client and a read — parity', async () => {
  assertParity(await G.pair(sdkConfiguration, { sdk: 'real' }), { outcomes: [['status 503', 'status 503', 'ok'], 'ok'] });
});
for (const marks of ['plain', 'promise']) {
  test(`gate pairs, real SDK, workflow effect, ${marks} marks: the one write, a second, another row, then the row from outside — parity`, async () => {
    assertParity(await G.pair(sdkWorkflow, { sdk: 'real', marks }), {
      outcomes: ['status 503', 'refused', 'refused', 'refused'], marks: ['dispatching effect-1', 'unconfirmed effect-1'],
    });
  });
}
