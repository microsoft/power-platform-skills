'use strict'; // @test area=engine-core layer=root kind=behaviour
// One checked-set implementation (host/managed-create-context.js runChecked): a managed create context's bookkeeping of a
// set — the stopped check, the entries it hands the set, acceptResult, the root receipts, the partial-root candidates and
// the facts it keeps — is written once, and the executor that opens the set is its argument. Today's `ctx.run` is that
// implementation over today's executor (withManagedCreateSetView; runWithManagedCreateSet on the ambient side); the engine hands its own (the run's runManagedCreateSet,
// over a view). Each scenario runs three ways — today's `ctx.run`, runChecked over today's executor, runChecked over the
// engine's real set in its strict realm (helpers/gate-pairs.js) — and must answer, keep and receipt exactly the same,
// while the engine run never reaches today's executor.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const S = require('../helpers/request-scope-scenarios.js');
const G = require('../helpers/gate-pairs.js');
const R = require('../helpers/managed-rows.js');
const MCT = require('../../../../../../plugins/model-apps/scripts/host/managed-create-transport.js');

// Today's executor is trapped before the context module is loaded (it keeps the function it was loaded with): every call
// of it is counted, so an engine run that reached it is seen.
assert.equal(require.cache[require.resolve('../../../../../../plugins/model-apps/scripts/host/managed-create-context.js')], undefined, 'the context module is loaded after the trap');
let todayCalls = 0;
for (const name of ['runWithManagedCreateSet', 'withManagedCreateSetView']) {
  const realSet = MCT[name];
  MCT[name] = function todaysSet(...args) {
    todayCalls += 1;
    return realSet.apply(this, args);
  };
}
const { createManagedCreateContext } = require('../../../../../../plugins/model-apps/scripts/host/managed-create-context.js');
const { checkedRunOf } = require('../../../../../../plugins/model-apps/scripts/host/managed-checked-run.js');

const dirs = [];
test.after(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });
const newDir = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'managed-checked-set-')); dirs.push(d); return d; };

const API_URL = `${S.API}/customapis`;
const MEMBER_URL = `${S.API}/AddSolutionComponent`;
const json = (status, value) => ({ statusCode: status, headers: { 'content-type': 'application/json' }, body: JSON.stringify(value) });
const created = () => json(201, { customapiid: R.API, CustomAPIRequestParameters: [{ customapirequestparameterid: R.REQ, uniquename: 'p' }] });
const answers = (over = {}) => (key, n, req) => {
  if (over[key]) return over[key](n, req);
  if (key === 'POST customapis') return created();
  if (key === 'POST AddSolutionComponent') return { statusCode: 204, headers: {}, body: '' };
  return null;
};

// The plan of one Custom API and its request parameter, as a driver hands it to begin.
const plan = () => ({
  family: 'customApi', key: R.API_KEY, baseGeneration: null, declarationSha256: R.H('e'),
  rows: [
    { kind: 'customApi', key: R.API_KEY, id: R.API, parentId: null, mode: 'create', expectedSha256: R.H('7') },
    { kind: 'customApiRequestParameter', key: JSON.stringify([R.API_KEY, 'request:p']), id: R.REQ, parentId: R.API, mode: 'create', expectedSha256: R.H('8') },
  ],
  members: [{ kind: 'customApi', id: R.API, componentType: 10134 }, { kind: 'customApiRequestParameter', id: R.REQ, componentType: 10135 }],
  effects: [{ kind: 'membership', id: R.API }, { kind: 'membership', id: R.REQ }],
});

const err = (e) => (e ? `${e.code || e.name}: ${e.message}` : null);
// Everything random (the store's attempt tokens) or a time is replaced by what it is, so three stores compare.
function plain(value, token) {
  return JSON.parse(JSON.stringify(value === undefined ? null : value), (k, v) => {
    if (v === token) return 'the set\'s';
    if (typeof v === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d/.test(v)) return 'a time';
    return v;
  });
}

const deepInsert = async (raw) => [
  await S.settle(raw.post(API_URL, R.apiBody())),
  await S.settle(raw.post(MEMBER_URL, { ComponentId: R.API })),
  await S.settle(raw.post(MEMBER_URL, { ComponentId: R.REQ })),
];

// One scenario: a context over a fresh store begins the plan, then sends the deep insert and its memberships through
// `via` — 'run' (today's ctx.run) or 'checked' (runChecked over `mode`'s own set: today's on the ambient side, the run's
// runManagedCreateSet on the engine side). `store(s)` may answer a store the context reads instead of the real one.
async function scenario(mode, via, opts = {}) {
  const { answer = answers(), body = deepInsert, store: wrap = (s) => s, twice = false } = opts;
  const acceptResult = 'acceptResult' in opts ? opts.acceptResult : () => true;
  const real = R.open(newDir());
  const store = wrap(real);
  const ctx = createManagedCreateContext({ store, notFoundCode: 'configuration-row-not-found' });
  const attempts = ctx.begin([plan()]);
  const { token } = attempts[0];
  const client = G.world(mode, { answer });
  mode.bindCreateStore(client, store);
  const args = { attempts, classify: R.apiClassifier(token), deleteCode: 'configuration-protected-removal-unsupported', label: 'customApi set', acceptResult };
  const calls = todayCalls;
  const once = () => (via === 'run'
    ? ctx.run(args, (view) => body(view(mode.sharedRaw(client))))
    : checkedRunOf(ctx)(args, (set, fn) => mode.inCreateSet(client, set, fn), (view) => body(view.raw)));
  const outs = [await once()];
  if (twice) outs.push(await once());
  const result = outs.map((o) => ({ ...o, value: o.value, error: err(o.error), localError: err(o.localError) }));
  return {
    out: plain(result, token),
    kept: plain(ctx.facts(token), token),
    attempts: plain(real.snapshot().envelope.attempts, token),
    todayCalls: todayCalls - calls,
  };
}

const handoffs = (trace) => trace.filter((l) => l.startsWith('handoff ')).map((l) => l.split(' ').slice(0, 3).join(' '));
// Today's ctx.run on its own ambient side, then runChecked on both sides of a pair: the three must agree in every answer,
// fact, receipt and handoff; the engine side asks no ambient store and never calls today's executor.
async function three(opts) {
  const a = G.ambientMode({ managedCreate: true });
  const today = await scenario(a, 'run', opts);
  const p = await G.pair((m) => scenario(m, 'checked', opts), { managedCreate: true });
  assert.deepEqual(p.lookups, [], 'the engine side asked no ambient store');
  assert.equal(p.explicit.todayCalls, 0, 'today\'s executor is never reached on the engine side');
  assert.ok(today.todayCalls > 0 && p.ambient.todayCalls === today.todayCalls, 'today\'s side opens each set through today\'s executor');
  const strip = ({ todayCalls: _c, trace: _t, ...rest }) => rest;
  assert.deepEqual(strip(p.ambient), strip(today), 'runChecked over today\'s executor answers exactly as ctx.run');
  assert.deepEqual(strip(p.explicit), strip(today), 'runChecked over the engine\'s set answers exactly as ctx.run');
  assert.deepEqual(handoffs(p.explicit.trace), handoffs(a.trace));
  assert.deepEqual(handoffs(p.ambient.trace), handoffs(a.trace));
  return today;
}

const outcomes = (r, i = 0) => r.out[i].facts.map((f) => [f.type, f.outcome]);

test('one checked set: acknowledged and accepted — checked, root receipted, facts kept as acknowledged, on either executor', async () => {
  const r = await three();
  assert.equal(r.out[0].checked, true);
  assert.deepEqual(outcomes(r), [['row', 'acknowledged'], ['row', 'acknowledged'], ['effect', 'acknowledged'], ['effect', 'acknowledged']]);
  assert.deepEqual(r.kept.map((f) => f.outcome), ['acknowledged', 'acknowledged', 'acknowledged', 'acknowledged']);
});

test('one checked set: the operation rejected after its send — not checked, its acknowledgements kept unchecked', async () => {
  const r = await three({ body: async (raw) => { await deepInsert(raw); throw Object.assign(new Error('the push failed after it sent'), { code: 'push-failed' }); } });
  assert.equal(r.out[0].checked, false);
  assert.equal(r.out[0].error, 'push-failed: the push failed after it sent');
  assert.deepEqual(r.kept.filter((f) => f.type === 'row').map((f) => f.outcome), ['unchecked', 'unchecked']);
});

test('one checked set: a send unanswered when the set closes is unknown — never checked, even when acceptResult accepts', async () => {
  const handed = S.deferred();
  const held = S.deferred();
  const r = await three({
    answer: answers({ 'POST customapis': async () => { handed.resolve(); await held.promise; return created(); } }),
    body: async (raw) => { raw.post(API_URL, R.apiBody()).catch(() => {}); await handed.promise; return 'left running'; },
  });
  held.resolve();
  assert.equal(r.out[0].checked, false);
  assert.deepEqual(r.out[0].facts.map((f) => f.outcome), ['unknown', 'unknown']);
});

test('one checked set: a result acceptResult refuses, or one it throws on, or no acceptResult — acknowledged but unchecked', async () => {
  for (const acceptResult of [() => false, () => { throw new Error('unreadable'); }, undefined, () => 'true']) {
    const r = await three({ acceptResult });
    assert.equal(r.out[0].checked, false);
    assert.deepEqual(r.kept.filter((f) => f.type === 'row').map((f) => f.outcome), ['unchecked', 'unchecked']);
  }
});

test('one checked set: a root receipt the store cannot write is the run\'s local failure, and the next run is refused unsent', async () => {
  const failing = (s) => { const w = Object.create(s); w.noteSaved = () => { throw Object.assign(new Error('the store is read-only'), { code: 'store-read-only' }); }; return w; };
  const r = await three({ store: failing, twice: true });
  assert.equal(r.out[0].checked, false);
  assert.equal(r.out[0].localError, 'store-read-only: the store is read-only');
  assert.deepEqual(r.out[1], { error: null, localError: 'store-read-only: the store is read-only', facts: [], checked: false });
});

test('one checked set: runChecked without an executor is refused — it never defaults to today\'s, and nothing is opened or run', async () => {
  const store = R.open(newDir());
  const ctx = createManagedCreateContext({ store, notFoundCode: 'configuration-row-not-found' });
  const attempts = ctx.begin([plan()]);
  const calls = todayCalls;
  let ran = 0;
  for (const executeSet of [undefined, null, {}, 'runWithManagedCreateSet']) {
    await assert.rejects(checkedRunOf(ctx)({ attempts, classify: R.apiClassifier(attempts[0].token), acceptResult: () => true }, executeSet, () => { ran += 1; }), /runChecked needs the executor of the set/);
  }
  assert.equal(todayCalls, calls);
  assert.equal(ran, 0);
  assert.deepEqual(ctx.facts(attempts[0].token), []);
});
// An executor that answers an acknowledged create of the set's root without sending anything, and carries an extra field.
// Only a call with a set is one: anything else (the view a run hands its operation) is refused before it is recorded.
const forged = (calls) => async (set) => {
  const { token } = set.entries[0];
  calls.push(set.label);
  return { value: 'ok', error: null, localError: null, facts: [{ type: 'row', token, kind: 'customApi', key: R.API_KEY, id: R.API, mode: 'create', outcome: 'acknowledged' }], raw: 'the executor\'s own' };
};
const fresh = () => {
  const store = R.open(newDir());
  const ctx = createManagedCreateContext({ store, notFoundCode: 'configuration-row-not-found' });
  const attempts = ctx.begin([plan()]);
  return { store, ctx, attempts, args: { attempts, classify: R.apiClassifier(attempts[0].token), label: 'customApi set', acceptResult: () => true } };
};
const receipted = (store) => /"acknowledgedRoot":true/.test(JSON.stringify(store.snapshot()));

test('the context takes no executor: its run with a third argument is today\'s, and no public member reaches a forged one', async () => {
  const calls = [];
  const one = fresh();
  const before = todayCalls;
  await one.ctx.run(one.args, () => 'nothing sent', forged(calls));
  assert.equal(todayCalls - before, 1, 'today\'s executor ran the set');
  const names = Object.keys(one.ctx).filter((n) => typeof one.ctx[n] === 'function');
  assert.ok(!names.includes('runChecked'), names.join(','));
  for (const name of names) {
    const { store, ctx, args } = fresh();
    for (const call of [[args, forged(calls), () => {}], [args, () => {}, forged(calls)], [forged(calls)]]) {
      try { await ctx[name](...call); } catch { /* a refusal is fine; a forged receipt is not */ }
    }
    assert.equal(receipted(store), false, `${name}: no root receipted`);
  }
  assert.deepEqual(calls, [], 'the forged executor was never called');
});

test('the sealed checked run answers exactly its five fields, frozen, and is handed only for a context its module made', async () => {
  const { store, ctx, args } = fresh();
  const calls = [];
  const out = await checkedRunOf(ctx)(args, forged(calls), () => {});
  assert.deepEqual(calls, ['customApi set']);
  assert.deepEqual(Object.keys(out), ['value', 'error', 'localError', 'facts', 'checked'], 'nothing else the executor carried');
  assert.equal(out.checked, true);
  assert.ok(Object.isFrozen(out));
  assert.ok(receipted(store), 'the sealed form is the one that takes an executor');
  for (const notContext of [undefined, null, {}, 'ctx', { ...ctx }, new Proxy(ctx, {}), Object.create(ctx)]) assert.throws(() => checkedRunOf(notContext), TypeError);
});