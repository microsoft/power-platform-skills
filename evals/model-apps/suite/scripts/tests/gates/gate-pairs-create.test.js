'use strict'; // @test area=gates layer=root kind=behaviour
// The explicit managed create set facet (`managedCreateSet`, engine/gates/gate-run.js and create-facets.js over engine/gates/managed-create-set.js)
// and the explicit create run handle (`createRun`, over engine/gates/create-run.js) against the ambient route every
// caller uses today — host/managed-create-transport.js (runWithManagedCreateSet, composeWriteGates, AsyncLocalStorage) and
// host/creates-stable-build.js (port.run, materialised, its pin scopes in an AsyncLocalStorage) — paired in the harness
// of gate-pairs.test.js (helpers/gate-pairs.js): one scenario run in both modes, each recorded as one ordered trace, the
// explicit side the engine bundle evaluated in a strict realm. Each pair is parity, strengthened (with the control that
// gives the ambient trace back) or a witness, as gate-pairs.test.js's head defines them; each rule also has a mutation
// of the explicit side that turns its pair red. Nothing in the build is switched by this file.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const util = require('node:util');
const S = require('../helpers/request-scope-scenarios.js');
const G = require('../helpers/gate-pairs.js');
const R = require('../helpers/managed-rows.js');

const without = (result) => { const { trace: _t, ...rest } = result; return rest; };
// Each handoff of a trace as it left: [method, path, body] (a handoff line is "handoff <METHOD> <url> <json of headers and body>").
const wire = (trace) => trace.filter((l) => l.startsWith('handoff ')).map((l) => {
  const [, method, url, ...rest] = l.split(' ');
  return [method, G.short(url), JSON.parse(rest.join(' ')).body];
});
const handoffs = (trace) => trace.filter((l) => l.startsWith('handoff ')).map((l) => l.split(' ').slice(0, 3).join(' ').replace(/https:\/\/[^/]+\/api\/data\/v9\.\d\//, ''));
function assertParity(p, expected) {
  assert.deepEqual(p.lookups, [], 'the explicit side asked no ambient store');
  assert.deepEqual(p.explicit.trace, p.ambient.trace);
  assert.deepEqual(without(p.explicit), without(p.ambient));
  if (expected) assert.deepEqual(without(p.explicit), expected);
}
test.after(() => assert.equal(G.deniedCount(), 0, 'the explicit modules asked no ambient store'));
const pair = (scenario, opts = {}) => G.pair(scenario, { managedCreate: true, ...opts });
async function assertControl(scenario, opts = {}) {
  const c = await pair(scenario, opts);
  assertParity(c);
  return c;
}

const dirs = [];
test.after(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });
const newDir = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-pairs-create-')); dirs.push(d); return d; };

const API_URL = `${S.API}/customapis`;
const MEMBER_URL = `${S.API}/AddSolutionComponent`;
const json = (status, value) => ({ statusCode: status, headers: { 'content-type': 'application/json' }, body: JSON.stringify(value) });
// The service's answers: the deep insert is created (its answer names the API and its parameter), a membership is added.
const created = () => json(201, { customapiid: R.API, CustomAPIRequestParameters: [{ customapirequestparameterid: R.REQ, uniquename: 'p' }] });
const answers = (over = {}) => (key, n, req) => {
  if (over[key]) return over[key](n, req);
  if (key === 'POST customapis') return created();
  if (key === 'POST AddSolutionComponent') return { statusCode: 204, headers: {}, body: '' };
  return null;
};

// A store in its own folder with one attempt prepared and marked sending, and the set runWithManagedCreateSet takes.
function storeWithSet(over = {}) {
  const store = R.open(newDir());
  const [token] = store.prepareAttemptSet([R.apiPlan()]);
  const [entry] = store.markAttemptSetSending([{ token, expected: R.apiExpected() }]);
  const set = { store, entries: [entry], classify: R.apiClassifier(token), deleteCode: 'configuration-protected-removal-unsupported', ...(typeof over === 'function' ? over(token) : over) };
  return { store, token, entry, set };
}

// The set's outcome copied into this realm: what fn answered, the failures' codes and words, the facts as plain data.
const err = (e) => (e ? `${e.code || e.name}: ${e.message}` : null);
// A fact's attempt token is the store's random one: kept as whether it is the set's.
const outcome = (o, token) => ({
  value: o.value === undefined ? null : JSON.parse(JSON.stringify(o.value)), error: err(o.error), localError: err(o.localError),
  facts: JSON.parse(JSON.stringify(o.facts)).map((f) => ({ ...f, token: f.token === token ? 'the set\'s' : f.token })),
});
// What the store holds of the attempt after the scenario: each row's and effect's dispatched flag.
const sealedOf = (store) => {
  const a = store.snapshot().envelope.attempts.find((x) => x.family === 'customApi');
  return { rows: a.rowProtocol.rows.filter((r) => r.dispatched).map((r) => r.kind), effects: a.rowProtocol.effects.filter((e) => e.dispatched).map((e) => e.id) };
};

// ---- one set: prepared rows, a completion effect, the refusals ----

const OTHER = '77777777-7777-4777-8777-777777777777';
// One set's scenario: `body(raw, ctx)` runs in the set's scope; `ctx` holds the store, the set and the client. `atSend`
// is what the store held sealed at each physical handoff (read at the socket), so a seal made after its request left is
// seen. `bind: false` leaves the client's gate unbound; `store` replaces the store the client is bound to.
// `over` may be a function of the attempt's token (a classifier that needs it). `effect`: a workflow effect store
// (request-scope-scenarios.js fakeEffectStore) the client's workflow gate reads, the set opened inside its effect's scope,
// as a configuration step that writes a workflow opens it. `hold`: the set's store seals at once but answers a promise
// that settles when `hold.promise` does (a durable mark: a seal written and still being made durable). `wrap(store)`:
// the store the set and the client's gate read instead (a store whose seal answers oddly, or that another run claims).
async function inSet(mode, body, { answer = answers(), over = {}, bind = true, boundTo = null, effect = null, hold = null, wrap = null } = {}) {
  const made = storeWithSet(over);
  const { store, set, token } = made;
  if (hold) set.store = holding(store, hold);
  if (wrap) set.store = wrap(set.store);
  const atSend = [];
  const transport = (request) => (req) => { atSend.push(`${req.method} ${G.short(req.url)} ${JSON.stringify(sealedOf(store))}`); return request(req); };
  const client = G.world(mode, { answer, transport, store: effect ? effect.store : null });
  if (bind) mode.bindCreateStore(client, boundTo ? boundTo() : set.store);
  const open = (from) => mode.inCreateSet(client, set, (v) => body(v.raw, { store, set, token, client, view: v, mode }), from);
  const out = effect ? await mode.within(client, [['workflow', effect.effect]], (v) => open(v)) : await open(null);
  return { out: outcome(out, token), sealed: sealedOf(store), atSend };
}
// The store as a durable seal sees it: each seal is written at once, and its answer is a promise held until `hold.promise`
// settles; `hold.sealed` is resolved when the first is written.
function holding(store, hold) {
  const held = Object.create(store);
  held.sealRowDispatch = (args) => { const out = store.sealRowDispatch(args); hold.sealed.resolve(); return hold.promise.then(() => out); };
  return held;
}
const steps = (...list) => async (raw, ctx) => { const results = []; for (const step of list) results.push(await step(raw, ctx)); return results; };
const postApi = (body = R.apiBody()) => (raw) => S.settle(raw.post(API_URL, body));
const member = (id = R.API) => (raw) => S.settle(raw.post(MEMBER_URL, { ComponentId: id, ComponentType: 10134 }));
const del = () => (raw) => S.settle(raw.delete(`${API_URL}(${R.API})`));
const read = () => (raw) => S.settle(raw.get(`${API_URL}(${R.API})`));
const BOTH_SEALED = { rows: ['customApi', 'customApiRequestParameter'], effects: [R.API] };
const NONE_SEALED = { rows: [], effects: [] };

test('create set pairs: the deep insert and its membership — each sealed before it leaves, sent once, acknowledged — parity', async () => {
  const p = await pair((m) => inSet(m, steps(postApi(), member())));
  assertParity(p);
  assert.deepEqual(handoffs(p.explicit.trace), ['handoff POST customapis', 'handoff POST AddSolutionComponent']);
  assert.deepEqual(p.explicit.atSend, [
    `POST customapis ${JSON.stringify({ rows: BOTH_SEALED.rows, effects: [] })}`,
    `POST AddSolutionComponent ${JSON.stringify(BOTH_SEALED)}`,
  ], 'the store held each seal when its request was handed off');
  assert.deepEqual(p.explicit.out.facts.map((f) => [f.type, f.outcome, f.status]), [['row', 'acknowledged', 201], ['row', 'acknowledged', 201], ['effect', 'acknowledged', 204]]);
  assert.deepEqual(p.explicit.out.localError, null);
});

test('create set pairs: a DELETE is refused by the set\'s code, unsent, and is the set\'s first failure: nothing after it is sent — parity', async () => {
  const p = await pair((m) => inSet(m, steps(del(), postApi(), read())));
  assertParity(p);
  assert.deepEqual(handoffs(p.explicit.trace), ['handoff GET customapis(11111111-1111-4111-8111-111111111111)', 'handoff GET customapis(11111111-1111-4111-8111-111111111111)'], 'only the read leaves (retried after its 503)');
  assert.match(p.explicit.out.localError, /^configuration-protected-removal-unsupported: a DELETE was not sent: a protected create set never removes a row$/);
  assert.match(p.explicit.out.value[1], /refused|error/);
  assert.deepEqual(p.explicit.sealed, NONE_SEALED);
});

const REFUSALS = {
  'a $batch the set did not opt into': [(raw) => S.settle(raw.postRaw(`${S.API}/$batch`, '--b\r\n--b--\r\n', { headers: { 'Content-Type': 'multipart/mixed;boundary=b' } })), /a \$batch was not sent: a protected create set sends each change on its own/],
  'a write the classifier does not name': [(raw) => S.settle(raw.patch(`${S.API}/accounts(${S.ROW_A})`, { name: 'x' })), /a PATCH was not sent: it is not a change the protected create set prepared/],
  'a row under another id': [postApi(R.apiBody(OTHER)), /the customApi "contoso_api" of the managed customApi "contoso_api" is not prepared under the id/],
  'a row under another parent': [postApi(R.apiBody(R.API, R.REQ, OTHER)), /is sent under another parent than the one prepared/],
  'an effect the set did not prepare': [member(OTHER), /is not an effect the managed customApi "contoso_api" prepared/],
};
for (const [name, [step, why]] of Object.entries(REFUSALS)) {
  test(`create set pairs: ${name} is refused unsent, latched, and nothing of the set is sealed — parity`, async () => {
    const p = await pair((m) => inSet(m, steps(step, postApi())));
    assertParity(p);
    assert.deepEqual(handoffs(p.explicit.trace), []);
    assert.match(p.explicit.out.localError, why);
    assert.deepEqual(p.explicit.sealed, NONE_SEALED);
  });
}

test('create set pairs: a row sent twice in turn, and twice side by side — the second claim is refused, the first sent once — parity', async () => {
  const turn = await pair((m) => inSet(m, steps(postApi(), postApi())));
  assertParity(turn);
  assert.deepEqual(handoffs(turn.explicit.trace), ['handoff POST customapis']);
  assert.match(turn.explicit.out.localError, /was already sent once; it is not sent again/);
  const side = await pair((m) => inSet(m, (raw) => Promise.all([postApi()(raw), postApi()(raw)])));
  assertParity(side);
  assert.deepEqual(handoffs(side.explicit.trace), ['handoff POST customapis']);
  assert.match(side.explicit.out.localError, /was already sent once; it is not sent again/);
});

// A request sealed and handed off whose answer has not come when the set's function settles: an unknown fact, and the
// answer that arrives after the close is not read.
async function pendingAtClose(mode) {
  const handed = S.deferred();
  const held = S.deferred();
  const answer = answers({ 'POST customapis': async () => { handed.resolve(); await held.promise; return created(); } });
  let late;
  const r = await inSet(mode, async (raw) => { late = postApi()(raw); await handed.promise; return 'left running'; }, { answer });
  held.resolve();
  return { ...r, late: await late };
}
test('create set pairs: a send still unanswered when the set closes is an unknown fact; its late answer is not read — parity', async () => {
  const p = await pair(pendingAtClose);
  assertParity(p);
  assert.deepEqual(p.explicit.out.facts.map((f) => [f.kind, f.outcome, f.unanswered]), [['customApi', 'unknown', true], ['customApiRequestParameter', 'unknown', true]]);
  assert.equal(p.explicit.late, 'ok');
});

// The set's function leaves a write to start after it has settled.
async function afterClose(mode) {
  const done = S.deferred();
  const r = await inSet(mode, async (raw) => { setTimeout(() => postApi()(raw).then(done.resolve), 5); return 'scheduled'; });
  return { ...r, late: await done.promise };
}
test('create set pairs: a write started after its set closed — witness: refused unsent on both sides, by the closed scope before the set is asked (ambient: by the set; control: no revocation gives the set\'s own refusal)', async () => {
  const p = await pair(afterClose);
  const { late: lateE, ...e } = without(p.explicit);
  const { late: lateA, ...a } = without(p.ambient);
  assert.deepEqual(e, a, 'the same outcome: nothing sent, nothing sealed, nothing latched');
  assert.equal(lateA, 'error a POST was not sent: its create set has ended');
  assert.equal(lateE, 'error a POST was not sent: its scope is closed');
  assert.deepEqual(p.ambient.trace, ['offer POST customapis', 'refused POST customapis managed-create-request-mismatch: a POST was not sent: its create set has ended']);
  assert.deepEqual(p.explicit.trace, ['offer POST customapis', 'refused POST customapis gate-scope-refused: a POST was not sent: its scope is closed']);
  assert.deepEqual(p.explicit.sealed, NONE_SEALED);
  await assertControl(afterClose, { plant: 'no revoke' });
});
// ---- the composed gates: the workflow effect gate and the set's, one latch ----

const workflowWrite = (body) => (raw) => S.settle(raw.patch(`${S.API}/workflows(${S.ROW_A})`, body));
test('create set pairs: the workflow effect gate\'s refusal inside a set is the set\'s first failure, and nothing after it is sent — parity', async () => {
  const p = await pair(async (m) => {
    const f = S.fakeEffectStore(G.sha256Of);
    return inSet(m, steps(workflowWrite({ name: 'not the prepared body' }), postApi()), { effect: f });
  });
  assertParity(p);
  assert.deepEqual(handoffs(p.explicit.trace), []);
  assert.match(p.explicit.out.localError, /^managed-workflow-effect-mismatch: /);
  assert.deepEqual(p.explicit.sealed, NONE_SEALED);
});

// A classifier that also names the workflow PATCH an effect of the set: the workflow gate claims it as well.
const claimingWorkflows = (token) => ({ classify: (req) => (/\/workflows\(/.test(req.url) ? { type: 'effect', token, kind: 'membership', id: R.API } : R.apiClassifier(token)(req)) });
test('create set pairs: a request both gates claim is refused unsent — two owners — latched, and neither store is marked — parity', async () => {
  const p = await pair(async (m) => {
    const f = S.fakeEffectStore(G.sha256Of);
    const r = await inSet(m, steps(workflowWrite(f.body), postApi()), { effect: f, over: claimingWorkflows });
    return { ...r, effectState: f.effect.state };
  });
  assertParity(p);
  assert.deepEqual(handoffs(p.explicit.trace), []);
  assert.match(p.explicit.out.localError, /^managed-create-request-mismatch: a PATCH was not sent: two write gates both claim it$/);
  assert.equal(p.explicit.effectState, 'definitely-unsent');
  assert.deepEqual(p.explicit.sealed, NONE_SEALED);
});

test('create set pairs: a client whose gate is not bound, or is bound to another store, sends nothing of the set — parity', async () => {
  for (const opts of [{ bind: false }, { boundTo: () => R.open(newDir()) }]) {
    const p = await pair((m) => inSet(m, steps(postApi(), member()), opts));
    assertParity(p);
    assert.deepEqual(handoffs(p.explicit.trace), []);
    assert.match(p.explicit.out.localError, /^managed-create-request-mismatch: /);
    assert.deepEqual(p.explicit.sealed, NONE_SEALED);
  }
});

// A write beside the set (started outside it, while it is open), on the client's root view.
async function beside(mode) {
  const { store, set, token } = storeWithSet();
  const client = G.world(mode, { answer: answers() });
  mode.bindCreateStore(client, store);
  const opened = S.deferred();
  const inside = mode.inCreateSet(client, set, async (v) => { opened.resolve(); await S.tick(); return postApi()(v.raw); });
  const outside = (async () => { await opened.promise; return S.settle(mode.sharedRaw(client).patch(`${S.API}/accounts(${S.ROW_A})`, { name: 'x' })); })();
  const [out, o] = await Promise.all([inside, outside]);
  return { out: outcome(out, token), outside: o, sealed: sealedOf(store) };
}
test('create set pairs: a write beside an open set, on the root view, is not the set\'s: it is sent as before — parity', async () => {
  const p = await pair(beside);
  assertParity(p);
  assert.equal(p.explicit.outside, 'ok');
  assert.equal(p.explicit.out.localError, null);
  assert.deepEqual(handoffs(p.explicit.trace).filter((l) => l.includes('accounts')).length, 2, 'sent, and re-sent after its 503');
});

// The set's function starts a task that writes on the client's ROOT view (a producer that kept the root).
async function rootFromInside(mode) {
  let outside;
  const r = await inSet(mode, async (raw, ctx) => {
    outside = (async () => { await S.tick(); return S.settle(mode.sharedRaw(ctx.client).patch(`${S.API}/accounts(${S.ROW_A})`, { name: 'x' })); })();
    return postApi()(raw);
  });
  return { ...r, outside: await outside };
}
// The root view's write as it leaves on the explicit side: sent, and re-sent after its 503.
const ROOT_PATCH = ['PATCH', `accounts(${S.ROW_A})`, { text: '{"name":"x"}' }];
const patches = (trace) => wire(trace).filter(([m]) => m === 'PATCH');
function assertRootFromInside(p) {
  assert.deepEqual(patches(p.ambient.trace), [], 'ambient: the root write never leaves');
  assert.deepEqual(patches(p.explicit.trace), [ROOT_PATCH, ROOT_PATCH], 'explicit: it leaves as any write');
}
test('create set pairs: witness — a task the set\'s function starts that writes on the root view: ambient refuses it (the async context is inherited), explicit sends it (the root view is not the set\'s)', async () => {
  const p = await pair(rootFromInside);
  assert.deepEqual(p.lookups, []);
  assertRootFromInside(p);
  assert.match(p.ambient.out.localError, /a PATCH was not sent: it is not a change the protected create set prepared/);
  assert.equal(p.ambient.outside, 'error a PATCH was not sent: it is not a change the protected create set prepared');
  assert.equal(p.explicit.out.localError, null);
  assert.equal(p.explicit.outside, 'ok');
  assert.deepEqual(p.explicit.sealed, p.ambient.sealed, 'the set\'s own row is sealed and sent on both sides');
});

// ---- two attempts in one store: nested sets, overlapping sets ----

const API2 = '55555555-5555-4555-8555-555555555555';
const REQ2 = '66666666-6666-4666-8666-666666666666';
const KEY2 = 'contoso_api2';
const body2 = () => ({ ...R.apiBody(API2, REQ2), uniquename: KEY2 });
// One store with both attempts prepared and marked sending, and a set for each.
function twoSets() {
  const store = R.open(newDir());
  const tokens = store.prepareAttemptSet([R.apiPlan(), R.apiPlan({ key: KEY2, api: API2, req: REQ2 })]);
  const entries = store.markAttemptSetSending([{ token: tokens[0], expected: R.apiExpected() }, { token: tokens[1], expected: R.apiExpected({ key: KEY2, api: API2, req: REQ2 }) }]);
  const sets = tokens.map((token, i) => ({ store, entries: [entries[i]], classify: R.apiClassifier(token), deleteCode: 'configuration-protected-removal-unsupported' }));
  const names = (o) => outcomeOf2(o, tokens);
  return { store, tokens, sets, names };
}
const outcomeOf2 = (o, tokens) => {
  const one = outcome(o, tokens[0]);
  return { ...one, facts: one.facts.map((f) => ({ ...f, token: f.token === tokens[1] ? 'the second\'s' : f.token })) };
};
const sealedAll = (store) => Object.fromEntries(store.snapshot().envelope.attempts.filter((a) => a.family === 'customApi').map((a) => [a.key, {
  rows: a.rowProtocol.rows.filter((r) => r.dispatched).map((r) => r.kind), effects: a.rowProtocol.effects.filter((e) => e.dispatched).map((e) => e.id),
}]));

async function nested(mode) {
  const { store, sets, names } = twoSets();
  const client = G.world(mode, { answer: answers() });
  mode.bindCreateStore(client, store);
  let inner;
  const outer = await mode.inCreateSet(client, sets[0], async (v) => {
    inner = names(await mode.inCreateSet(client, sets[1], (w) => steps(postApi(body2()), postApi())(w.raw), v));
    return steps(postApi(), member())(v.raw);
  });
  return { outer: names(outer), inner, sealed: sealedAll(store) };
}
test('create set pairs: a set opened inside another has its own attempts, claims and latch; the outer one goes on after it — parity', async () => {
  const p = await pair(nested);
  assertParity(p);
  assert.match(p.explicit.inner.localError, /the customApi "contoso_api" of the managed customApi "contoso_api2" is not prepared|is not prepared under/);
  assert.equal(p.explicit.outer.localError, null, 'the inner refusal is not the outer set\'s failure');
  assert.deepEqual(p.explicit.sealed, { contoso_api: BOTH_SEALED, contoso_api2: { rows: BOTH_SEALED.rows, effects: [] } });
  assert.deepEqual(handoffs(p.explicit.trace), ['handoff POST customapis', 'handoff POST customapis', 'handoff POST AddSolutionComponent']);
});

// Two sets open at once on one client, each with its own deep insert held at the service until released in `order`;
// once its insert is answered, the first set also tries the second set's insert (another attempt's row).
async function overlapping(mode, order) {
  const { store, sets, names } = twoSets();
  const handed = { [R.API_KEY]: S.deferred(), [KEY2]: S.deferred() };
  const release = { [R.API_KEY]: S.deferred(), [KEY2]: S.deferred() };
  const answer = answers({ 'POST customapis': async (n, req) => { const k = JSON.parse(req.body).uniquename; handed[k].resolve(); await release[k].promise; return created(); } });
  const client = G.world(mode, { answer });
  mode.bindCreateStore(client, store);
  const done = [];
  const first = mode.inCreateSet(client, sets[0], async (v) => { const a = await postApi()(v.raw); const b = await postApi(body2())(v.raw); done.push('first'); return [a, b]; });
  const second = mode.inCreateSet(client, sets[1], async (v) => { const a = await postApi(body2())(v.raw); done.push('second'); return [a]; });
  await Promise.all([handed[R.API_KEY].promise, handed[KEY2].promise]);
  for (const k of order) { release[k].resolve(); await S.tick(); await S.tick(); }
  const [a, b] = await Promise.all([first, second]);
  return { first: names(a), second: names(b), done, sealed: sealedAll(store) };
}
for (const order of [[R.API_KEY, KEY2], [KEY2, R.API_KEY]]) {
  test(`create set pairs: two sets overlapping on one client, answered ${order.join(' then ')} — each its own; the first refuses the second's row — parity`, async () => {
    const p = await pair((m) => overlapping(m, order));
    assertParity(p);
    assert.deepEqual(p.explicit.first.value, ['ok', p.explicit.first.value[1]]);
    assert.match(p.explicit.first.localError, /is not prepared/);
    assert.equal(p.explicit.second.localError, null);
    assert.deepEqual(p.explicit.second.value, ['ok']);
    assert.deepEqual(p.explicit.sealed, { contoso_api: { rows: BOTH_SEALED.rows, effects: [] }, contoso_api2: { rows: BOTH_SEALED.rows, effects: [] } });
    assert.deepEqual(handoffs(p.explicit.trace), ['handoff POST customapis', 'handoff POST customapis']);
  });
}
// ---- the one $batch a set opted into: admitted part by part, atomically, sealed before it leaves ----

const B = require('../helpers/managed-batch.js');
// The edit's set over a $batch (managed-create-batch.js), every classifier call recorded; `ops` the change set's parts.
// `edits`: one bound edit for each side, made before the pair runs — boundEdit commits the API's create through the
// ambient create context, which is the fixture's doing, not the explicit side's.
const edits = async () => [await B.boundEdit(newDir()), await B.boundEdit(newDir())];
async function inBatch(mode, ops, made, { answer = () => B.answer(200, [B.rootPart(1), B.reqPart(2), B.respPart(3)]), drive: opts } = {}) {
  const { store, attempts, token } = made.shift();
  const classified = [];
  const drive = B.driver(token, opts);
  const set = { store, entries: attempts.map(({ token: t, epoch }) => ({ token: t, epoch })), classify: (req) => { classified.push(`${req.method} ${G.short(req.url)}`); return drive(req); }, batch: { apiBase: B.API9, solution: R.SOL } };
  const atSend = [];
  const dispatched = () => store.snapshot().envelope.attempts.filter((a) => a.family === 'customApi' && a.token === token).flatMap((a) => a.rowProtocol.rows.filter((r) => r.dispatched).map((r) => r.id)).sort();
  const transport = (request) => (req) => { atSend.push(dispatched()); return request(req); };
  const client = G.world(mode, { answer: (key) => (key === 'POST $batch' ? answer() : null), transport });
  mode.bindCreateStore(client, store);
  const out = await mode.inCreateSet(client, set, (v) => S.settle(v.raw.postRaw(B.BATCH_URL, B.changeset(ops), { headers: { 'Content-Type': `multipart/mixed;boundary=${B.BATCH_ID}` } })));
  const facts = JSON.parse(JSON.stringify(out.facts)).filter((f) => f.type === 'row').map((f) => [f.contentId, f.id, f.outcome, f.status]);
  return { value: out.value, localError: err(out.localError), facts, classified, atSend, dispatched: dispatched() };
}
test('create set pairs: the opted-in $batch — each part classified on its own, all sealed before the one request leaves, read by Content-ID — parity', async () => {
  const made = await edits();
  const p = await pair((m) => inBatch(m, [B.rootOp(), B.reqOp(), B.respOp()], made));
  assertParity(p);
  assert.equal(p.explicit.localError, null);
  assert.equal(p.explicit.classified.length, 3, 'one classification per part');
  assert.deepEqual(p.explicit.atSend, [[R.API, B.NEW_REQ, B.NEW_RESP].sort()], 'every part sealed when the request was handed off');
  assert.deepEqual(p.explicit.facts, [[1, R.API, 'acknowledged', 200], [2, B.NEW_REQ, 'acknowledged', 201], [3, B.NEW_RESP, 'acknowledged', 201]]);
});
test('create set pairs: a label edit on an environment with several languages — the bound child\'s PATCH and its SetLocLabels call — is sealed as one row and acknowledged by both parts — parity', async () => {
  const made = await edits();
  const p = await pair((m) => inBatch(m, [B.editOp(), B.labelOp()], made, { answer: () => B.answer(200, [B.editPart(1), B.labelPart(2)]), drive: { edit: { displayname: 'Alpha' } } }));
  assertParity(p);
  assert.equal(p.explicit.localError, null);
  assert.equal(p.explicit.classified.length, 1, 'the label call is folded into its row\'s PATCH, which alone is classified');
  assert.deepEqual(p.explicit.atSend, [[R.REQ]]);
  assert.deepEqual(p.explicit.facts, [[1, R.REQ, 'acknowledged', 200]]);
});
test('create set pairs: a $batch whose last part the set did not prepare is refused whole: every part asked, none sealed, nothing sent — parity', async () => {
  const made = await edits();
  const p = await pair((m) => inBatch(m, [B.rootOp(), B.reqOp(), B.respOp(), B.respOp(B.respBody({ customapiresponsepropertyid: OTHER, uniquename: 'More' }))], made));
  assertParity(p);
  assert.match(p.explicit.localError, /^managed-create-request-mismatch: /);
  assert.equal(p.explicit.classified.length, 4, 'the refusal came at the last part');
  assert.deepEqual(p.explicit.atSend, []);
  assert.deepEqual(p.explicit.dispatched, [], 'the parts admitted before it were not sealed');
});

// ---- a durable seal: held while the set closes ----

// The set's deep insert is sealed in a store whose seal is still being made durable when the set's function settles.
async function sealHeldAtClose(mode) {
  const hold = { sealed: S.deferred(), ...S.deferred() };
  let late;
  const r = await inSet(mode, async (raw) => { late = postApi()(raw); await hold.sealed.promise; return 'left sealing'; }, { hold });
  hold.resolve();
  return { ...r, late: await late };
}
const SEAL_AS_SYNC = { file: 'gates/managed-create-set.js', after: '    out = seal();\n', insert: '    if (isThenable(out)) out = undefined;\n' };
// The explicit facts also say the request never left (`handedOff: false`), which the ambient side cannot know.
const unhanded = (out) => ({ ...out, facts: out.facts.map(({ handedOff: _h, ...f }) => f) });
test('create set pairs: strengthened — a seal still being made durable when its set closes: ambient sends without waiting for it; explicit waits, then sends nothing; both count it unknown (control: a seal treated as written at once)', async () => {
  const p = await pair(sealHeldAtClose);
  assert.deepEqual(p.lookups, []);
  assert.deepEqual(handoffs(p.ambient.trace), ['handoff POST customapis']);
  assert.deepEqual(handoffs(p.explicit.trace), [], 'nothing leaves a set that closed while its seal was held');
  assert.deepEqual(unhanded(p.explicit.out), p.ambient.out, 'the same facts: both rows unknown, unanswered');
  assert.deepEqual(p.explicit.out.facts.map((f) => f.handedOff), [false, false], 'and known not to have left');
  assert.deepEqual(p.explicit.out.facts.map((f) => f.outcome), ['unknown', 'unknown']);
  assert.equal(p.ambient.late, 'ok');
  assert.match(p.explicit.late, /was sent after its create set ended; it was not sent/);
  await assertControl(sealHeldAtClose, { changes: [SEAL_AS_SYNC] });
});

// A seal that is written and answers anything but "recorded" (nothing): ambient sends on; explicit refuses it unsent.
const oddSeal = (store) => { const odd = Object.create(store); odd.sealRowDispatch = (a) => { store.sealRowDispatch(a); return false; }; return odd; };
const odd = (mode) => inSet(mode, steps(postApi(), member()), { wrap: oddSeal });
const SEAL_ANSWER_IGNORED = { file: 'gates/managed-create-set.js', after: '  const recorded = (v) => {\n', insert: '    return;\n' };
test('create set pairs: strengthened — a seal that answers false: ambient sends the row and its membership; explicit refuses the row unsent, nothing after it is sent, the rows stay unknown (control: the seal\'s answer ignored)', async () => {
  const p = await pair(odd);
  assert.deepEqual(p.lookups, []);
  assert.deepEqual(handoffs(p.ambient.trace), ['handoff POST customapis', 'handoff POST AddSolutionComponent']);
  assert.deepEqual(handoffs(p.explicit.trace), []);
  assert.match(p.explicit.out.localError, /^managed-create-request-mismatch: a row request was not sent: its seal did not answer that it was recorded \(it answered false\)$/);
  assert.deepEqual(p.explicit.out.facts.map((f) => [f.outcome, f.handedOff]), [['unknown', false], ['unknown', false]]);
  await assertControl(odd, { changes: [SEAL_ANSWER_IGNORED] });
});

// A seal held while a sibling request of the set is refused (a DELETE: the set's first failure), then released.
async function latchedWhileSealing(mode) {
  const hold = { sealed: S.deferred(), ...S.deferred() };
  return inSet(mode, async (raw) => {
    const post = postApi()(raw);
    await hold.sealed.promise;
    const d = await del()(raw);
    hold.resolve();
    return [await post, d];
  }, { hold });
}
const NO_SET_RECHECK = { file: 'gates/managed-create-set.js', after: '  const stillOpen = () => {\n', insert: '    return;\n' };
test('create set pairs: strengthened — a sibling latches the set while a seal is held: ambient sent the row before the seal settled; explicit rechecks at the handoff and sends nothing (control: a seal treated as written at once; mutation: no recheck by the set)', async () => {
  const p = await pair(latchedWhileSealing);
  assert.deepEqual(p.lookups, []);
  assert.deepEqual(handoffs(p.ambient.trace), ['handoff POST customapis']);
  assert.deepEqual(handoffs(p.explicit.trace), []);
  assert.match(p.explicit.out.value[0], /a row request was not sent: an earlier request of this create set failed locally/);
  assert.match(p.explicit.out.localError, /^configuration-protected-removal-unsupported: a DELETE was not sent/);
  await assertControl(latchedWhileSealing, { changes: [SEAL_AS_SYNC] });
  const m = await pair(latchedWhileSealing, { changes: [NO_SET_RECHECK] });
  assert.deepEqual(handoffs(m.explicit.trace), ['handoff POST customapis'], 'without the set\'s recheck the row leaves after the latch');
});

// The store as another run that claimed the set's attempt sees it once `reclaim()` is called: its send window at a later
// epoch (managed-bindings.js markAttemptSetSending opens one per claim).
function reclaimable(store) {
  const view = Object.create(store);
  let claimed = false;
  const claim = (snap) => {
    if (!claimed) return snap;
    const copy = JSON.parse(JSON.stringify(snap));
    for (const a of copy.envelope.attempts) a.sendWindow = { possible: 1, notStarted: 0, epoch: a.sendWindow ? a.sendWindow.epoch + 1 : 1 };
    return copy;
  };
  // Both the cached copy and a reread of the file show the claim: the store's state changed, whichever is read.
  view.snapshot = () => claim(store.snapshot());
  view.refresh = () => claim(store.refresh());
  view.reclaim = () => { claimed = true; };
  return view;
}
// The deep insert's reply held while another run claims the attempt, then answered 201.
async function replyAfterReclaim(mode) {
  const handed = S.deferred();
  const held = S.deferred();
  let store;
  let client;
  const answer = answers({ 'POST customapis': async () => { handed.resolve(); await held.promise; return created(); } });
  const r = await inSet(mode, async (raw, ctx) => {
    client = ctx.client;
    const post = postApi()(raw);
    await handed.promise;
    store.reclaim();
    held.resolve();
    return post;
  }, { answer, wrap: (s) => { store = reclaimable(s); return store; } });
  return { ...r, late: mode.name === 'ambient' ? [] : JSON.parse(JSON.stringify(mode.runOf(client).lateEvidence())).map((e) => [e.status, e.state]) };
}
const OWNED_ALWAYS = { file: 'gates/managed-create-set.js', after: '  const owned = (facts) => {\n', insert: '    return true;\n' };
test('create set pairs: strengthened — a reply that arrives after another run claimed the attempt: ambient reads it for the set (acknowledged); explicit keeps it as late evidence and the rows stay unknown (control: the set always owns its reply)', async () => {
  const p = await pair(replyAfterReclaim);
  assert.deepEqual(p.lookups, []);
  assert.deepEqual(p.explicit.trace, p.ambient.trace, 'the same request left, once');
  assert.deepEqual(p.ambient.out.facts.map((f) => f.outcome), ['acknowledged', 'acknowledged']);
  assert.deepEqual(p.explicit.out.facts.map((f) => [f.outcome, f.unanswered]), [['unknown', true], ['unknown', true]]);
  assert.deepEqual(p.explicit.late, [[201, 'superseded']]);
  const c = await pair(replyAfterReclaim, { changes: [OWNED_ALWAYS] });
  assert.deepEqual(c.explicit.trace, c.ambient.trace);
  assert.deepEqual(c.explicit.out, c.ambient.out);
});

// ---- witnesses: what the explicit facet does not cover by itself ----

test('create set pairs: witness — a producer that kept the ROOT view writes outside the set on the explicit side (\'root wired\'); ambient\'s process-wide context gates it', async () => {
  const p = await pair((m) => inSet(m, steps(postApi())), { plant: 'root wired' });
  assert.deepEqual(p.ambient.sealed, { rows: BOTH_SEALED.rows, effects: [] });
  assert.deepEqual(p.explicit.sealed, NONE_SEALED, 'sent unsealed: the facet is the view, not the process');
  assert.deepEqual(handoffs(p.explicit.trace), ['handoff POST customapis'], 'sent as any write');
  assert.deepEqual(p.explicit.atSend, [`POST customapis ${JSON.stringify(NONE_SEALED)}`]);
  assert.deepEqual(p.ambient.atSend, [`POST customapis ${JSON.stringify({ rows: BOTH_SEALED.rows, effects: [] })}`], 'ambient: sealed when it left');
  assert.deepEqual(wire(p.explicit.trace), wire(p.ambient.trace), 'the same request left on both sides');
  assert.deepEqual(wire(p.explicit.trace).map(([m, u]) => `${m} ${u}`), ['POST customapis']);
});

function assertOtherClient(p) {
  assert.deepEqual(wire(p.ambient.trace), [], 'ambient: nothing leaves');
  assert.deepEqual(wire(p.explicit.trace), [ROOT_PATCH, ROOT_PATCH], 'explicit: the other run\'s write leaves, and is re-sent after its 503');
}
// A second client's write made inside the first client's set (the second client's gate is not bound).
async function otherClient(mode) {
  const r = await inSet(mode, async (raw) => {
    const second = G.world(mode, { answer: answers() });
    return S.settle((mode.name === 'ambient' ? mode.sharedRaw(second) : mode.rootOf(second).raw).patch(`${S.API}/accounts(${S.ROW_A})`, { name: 'x' }));
  });
  return r;
}
test('create set pairs: witness — another client\'s write inside a set: ambient\'s context reaches every client in the process and refuses it; explicit leaves another run\'s client alone', async () => {
  const p = await pair(otherClient);
  assert.deepEqual(p.lookups, []);
  assertOtherClient(p);
  assert.match(p.ambient.out.value, /^error a PATCH was not sent: /);
  assert.equal(p.explicit.out.value, 'ok');
  assert.equal(p.explicit.out.localError, null);
});
// The two witnesses hold what left at the socket, not only what the caller was answered: an explicit side that answers
// the PATCH itself without handing it off (the caller still reads success) must fail both — at a decided handoff and at the
// direct fence alike.
const SUPPRESS_PATCH = [
  { file: 'gates/final-leave.js', after: '  function sealed(conn, d, expected, req, prepared, word, send, o, marked) {\n', insert: "    if (d.out.method === 'PATCH') return Promise.resolve({ statusCode: 204, headers: {}, body: '' });\n" },
  { file: 'gates/gate-run.js', after: '    if (stopped) return sender.answered(stopped);\n', insert: "    if (d.out.method === 'PATCH') return sender.answered({ statusCode: 204, headers: {}, body: '' });\n" },
];
test('create set pairs: the witnesses fail when the explicit side answers the PATCH without handing it off', async () => {
  const root = await pair(rootFromInside, { changes: SUPPRESS_PATCH });
  assert.equal(root.explicit.outside, 'ok', 'the caller cannot tell');
  assert.throws(() => assertRootFromInside(root));
  const other = await pair(otherClient, { changes: SUPPRESS_PATCH });
  assert.equal(other.explicit.out.value, 'ok', 'the caller cannot tell');
  assert.throws(() => assertOtherClient(other));
});
// ==== the create run: one stable create's pin scope (createRun) ====

// The body a draft's push must carry is the SDK's serialisation of the draft (host/create-request-body.js
// expectedCreateBody): replaced here, before host/creates-stable-build.js is loaded (it takes the function when it loads), by
// the scenario's fake SDK's own answer, which both sides then read — the ambient hook through the module, the explicit
// one through the host's `prepare` below.
const CRB_PATH = require.resolve('../../../../../../plugins/model-apps/scripts/host/create-request-body.js');
const CSB_PATH = require.resolve('../../../../../../plugins/model-apps/scripts/host/creates-stable-build.js');
assert.equal(require.cache[CSB_PATH], undefined, 'creates-stable-build.js is loaded after the stub below, not before');
require(CRB_PATH).expectedCreateBody = (sdk, family, id, artifact) => sdk.expected(family, id, artifact);
const { createStableCreates } = require(CSB_PATH);
const { readLocalCreateState } = require('../../../../../../plugins/model-apps/engine/managed/creates-local.js');
const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
const { intentSha256 } = require('../../../../../../plugins/model-apps/engine/contract/declared-reconcile.js');

// The protected families, as host/creates-stable-build.js FAMILY names their collection and id field.
const FAMILIES = Object.freeze({
  view: Object.freeze({ collection: 'savedqueries', idField: 'savedqueryid' }),
  chart: Object.freeze({ collection: 'savedqueryvisualizations', idField: 'savedqueryvisualizationid' }),
});
// A store the ambient adapter accepts (one pending view attempt, so createStableCreates answers an adapter for a spec with
// no declaration) and that both hooks read only as "there is a store".
const PIN_STORE = Object.freeze({ snapshot: () => ({ envelope: { attempts: [{ family: 'view' }] } }), readGroup: () => ({ committed: null, pending: null }) });
const V1 = 'a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1';
const V2 = 'b2b2b2b2-b2b2-4b2b-8b2b-b2b2b2b2b2b2';
const C1 = 'c3c3c3c3-c3c3-4c3c-8c3c-c3c3c3c3c3c3';

// The workspace a stable create reads (the maker SDK's listArtifacts / diffArtifact of a local draft, creates-local.js
// readLocalCreateState) and the body it serialises for a draft (`expected`): a draft { id, name } of `kind` becomes
// { name, <idField>: id }. `hold`: a promise the serialisation waits for (a metadata read still running); `asked` resolves
// when it is first asked.
function workspace() {
  const drafts = new Map();
  const w = { hold: null, asked: S.deferred() };
  w.sdk = {
    listArtifacts: async (type) => [...drafts.values()].filter((d) => d.kind === type).map((d) => ({ id: d.artifact.id })),
    diffArtifact: async (type, id) => ({ changes: drafts.has(id) ? [{ pointer: '', type: 'added', newValue: drafts.get(id).artifact }] : [] }),
    expected: async (family, id, artifact) => { w.asked.resolve(); if (w.hold) await w.hold; return { name: artifact.name, [family.idField]: id }; },
  };
  w.draft = (kind, id, name) => { const artifact = { id, name }; drafts.set(id, { kind, artifact }); return { kind, id, artifact }; };
  return w;
}
// The explicit hook's host half (`prepare`), as host/creates-stable-build.js materialised reads its evidence: the local
// draft is the one just made, the barrier gates a transport, and the body the push must carry.
const hostPrepare = (w, barrier) => async ({ kind, id, artifact, family }, refuse) => {
  const local = await readLocalCreateState(w.sdk, kind, id);
  if (local.state !== 'pending' || intentSha256(local.draft) !== intentSha256(artifact)) refuse('the local draft is not the one this build just made');
  if (!barrier.gatesTransport()) refuse('the create request cannot be tied to the draft this build made (no transport is checked by the publication barrier)');
  try {
    return await require(CRB_PATH).expectedCreateBody(w.sdk, { kind, collection: family.collection, idField: family.idField, load: 'create' }, id, artifact);
  } catch (e) {
    return refuse(`the create request the draft makes could not be worked out (${String((e && e.message) || e).slice(0, 200)})`);
  }
};

// One client of `mode` over the fake service, its transport met by one publication barrier's pins, and the create run of
// each side as one interface: `root` and each create's context { raw, materialise(draft), create(fn) } — `create` runs
// fn(ctx) in a fresh create's scope (ambient: the stable port's run; explicit: a createRun scope beneath the view).
// The first view create of a world is answered as a deadlock victim (final SQL number 1205, rolled back: nothing was
// created), so the client re-sends it and each physical send meets the pin. The world's own 503 is no vehicle for that:
// a 503 may sit in front of a create that ran, and a view or form create is never re-sent after one.
const DEADLOCK_VICTIM = Object.freeze({ statusCode: 500, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { code: '0x80044150', message: ' Sql error: Generic SQL error. CRM ErrorCode: -2147204784 Sql ErrorCode: -2146232060 Sql Number: 1205' } }) });
const rolledBackViewCreate = (key, n) => (key === 'POST savedqueries' && n === 1 ? DEADLOCK_VICTIM : null);
function creates(mode, { store = PIN_STORE, answer = rolledBackViewCreate } = {}) {
  const w = workspace();
  const barrier = createPublicationBarrier();
  const client = G.world(mode, { pinBarrier: barrier, answer });
  if (mode.name === 'ambient') {
    const stable = createStableCreates({ spec: {}, sdk: w.sdk, store, barrier, basePort: { run: (request, execute) => execute() } });
    const ctx = { raw: mode.sharedRaw(client) };
    ctx.materialise = (d) => stable.port.materialised(d);
    ctx.create = (fn, request = { kind: 'view', key: 'any' }) => stable.port.run(request, () => fn(ctx));
    return { w, barrier, client, root: ctx, refusals: () => null };
  }
  const run = mode.runOf(client);
  const hook = run.materialisedHook({ store, families: FAMILIES, prepare: hostPrepare(w, barrier) });
  const ctxOf = (v) => ({ raw: v.raw, materialise: (d) => hook(v, d), create: (fn) => v.withScope(run.createRun(), (c) => fn(ctxOf(c))) });
  return { w, barrier, client, root: ctxOf(mode.rootOf(client)), refusals: () => [...run.draftRefusals().keys()].map((k) => k.replace('\u0000', ' ')) };
}
const pushView = (raw, id, name) => S.settle(raw.post(`${S.API}/savedqueries`, { name, savedqueryid: id }));
const pushChart = (raw, id, name) => S.settle(raw.post(`${S.API}/savedqueryvisualizations`, { name, savedqueryvisualizationid: id }));
const settled = (p) => Promise.resolve(p).then(() => 'ok', (e) => `${e.code}: ${e.message}`);
const pinned = (status) => status === 'status 409';

test('create run pairs: a draft pinned in its create is pushed when the request is its body — checked again on the re-send — parity', async () => {
  const p = await pair(async (m) => {
    const c = creates(m);
    const d = c.w.draft('view', V1, 'Declared');
    const out = await c.root.create(async (ctx) => [await settled(ctx.materialise(d)), await pushView(ctx.raw, V1, 'Declared')]);
    return { out, refused: c.refusals() };
  });
  assert.deepEqual(p.lookups, []);
  assert.deepEqual(p.explicit.trace, p.ambient.trace);
  assert.deepEqual(p.explicit.out, p.ambient.out);
  assert.deepEqual(p.explicit.out, ['ok', 'ok']);
  assert.equal(handoffs(p.explicit.trace).length, 2, 'sent, and re-sent after its deadlock victim: each send met the pin');
  assert.deepEqual(p.explicit.refused, []);
});

async function mismatchedPush(mode) {
  const c = creates(mode);
  const d = c.w.draft('view', V1, 'Declared');
  const out = await c.root.create(async (ctx) => [await settled(ctx.materialise(d)), await pushView(ctx.raw, V1, 'Edited by another process')]);
  return { out, refused: c.refusals() };
}
test('create run pairs: a push whose body is not its draft\'s is answered 409 unsent; the run records the draft\'s refusal — parity', async () => {
  const p = await pair(mismatchedPush);
  assert.deepEqual(p.explicit.trace, p.ambient.trace);
  assert.deepEqual(p.explicit.out, p.ambient.out);
  assert.deepEqual(p.explicit.out, ['ok', 'status 409']);
  assert.deepEqual(handoffs(p.explicit.trace), []);
  assert.deepEqual(p.explicit.refused, [`view ${V1}`], 'the release recorded the refused pin (the ambient map is not exposed)');
});

// A create inside another: the inner one's end releases only its own pin.
async function nestedCreate(mode) {
  const c = creates(mode);
  const view = c.w.draft('view', V1, 'Outer');
  const chart = c.w.draft('chart', C1, 'Inner');
  const out = await c.root.create(async (outer) => {
    await outer.materialise(view);
    const inner = await outer.create(async (i) => [await settled(i.materialise(chart)), await pushChart(i.raw, C1, 'Changed')]);
    return { inner, afterInner: [await pushView(outer.raw, V1, 'Changed'), await pushChart(outer.raw, C1, 'Changed')] };
  });
  return { out, afterAll: await pushView(c.root.raw, V1, 'Changed'), refused: c.refusals() };
}
test('create run pairs: a create inside another owns fresh pins: its end releases its own, the outer pin holds until the outer ends — parity', async () => {
  const p = await pair(nestedCreate);
  assert.deepEqual(p.explicit.trace, p.ambient.trace);
  const { refused: _r, ...e } = p.explicit;
  const { refused: _a, ...a } = p.ambient;
  assert.deepEqual(e, a);
  assert.deepEqual(p.explicit.out, { inner: ['ok', 'status 409'], afterInner: ['status 409', 'ok'] }, 'the chart\'s pin ended with the inner create; the view\'s did not');
  assert.equal(p.explicit.afterAll, 'ok', 'the outer create\'s end released the view\'s pin');
});

// Two creates side by side, each holding its pin until released in `order`; then each pushes a changed body of the other.
async function overlappingCreates(mode, order) {
  const c = creates(mode);
  const drafts = { [V1]: c.w.draft('view', V1, 'One'), [V2]: c.w.draft('view', V2, 'Two') };
  const go = { [V1]: S.deferred(), [V2]: S.deferred() };
  const ready = { [V1]: S.deferred(), [V2]: S.deferred() };
  const after = [];
  const one = (id, other) => c.root.create(async (ctx) => {
    await ctx.materialise(drafts[id]);
    ready[id].resolve();
    await go[id].promise;
    after.push(`${id === V1 ? 'one' : 'two'} pushes the other: ${await pushView(c.root.raw, other, 'Changed')}`);
  });
  const both = Promise.all([one(V1, V2), one(V2, V1)]);
  await Promise.all([ready[V1].promise, ready[V2].promise]);
  for (const id of order) { go[id].resolve(); await S.tick(); await S.tick(); await S.tick(); }
  await both;
  return { after, refused: c.refusals() };
}
for (const order of [[V1, V2], [V2, V1]]) {
  test(`create run pairs: two creates side by side, ending ${order[0] === V1 ? 'one then two' : 'two then one'}: one\'s end never releases the other\'s pin — parity`, async () => {
    const p = await pair((m) => overlappingCreates(m, order));
    assert.deepEqual(p.explicit.trace, p.ambient.trace);
    assert.deepEqual(p.explicit.after, p.ambient.after);
    const [first, second] = order[0] === V1 ? ['one', 'two'] : ['two', 'one'];
    assert.deepEqual(p.explicit.after, [`${first} pushes the other: status 409`, `${second} pushes the other: ok`]);
  });
}

// One pin met by the root view, a second client of the run over the same barrier, and that client's PATCH.
async function everyClient(m) {
    const c = creates(m);
    const d = c.w.draft('view', V1, 'Declared');
    const second = G.world(m, { pinBarrier: c.barrier });
    const secondRaw = m.name === 'ambient' ? m.sharedRaw(second) : m.rootOf(second).raw;
    return { out: await c.root.create(async (ctx) => {
      await ctx.materialise(d);
      return [await pushView(c.root.raw, V1, 'Root'), await pushView(secondRaw, V1, 'Second client'), await S.settle(secondRaw.patch(`${S.API}/savedqueries(${V1})`, { name: 'x' }))];
    }) };
}
test('create run pairs: a pin is met by every client — the root view, a second client over the same barrier — parity', async () => {
  const p = await pair(everyClient);
  assert.deepEqual(p.explicit, p.ambient);
  assert.deepEqual(p.explicit.out, ['status 409', 'status 409', 'status 409']);
});

test('create run pairs: a draft of a family that is not protected: nothing is pinned and it passes, as today — parity', async () => {
  const p = await pair(async (m) => {
    const c = creates(m);
    const d = c.w.draft('form', V1, 'Form');
    return { out: await c.root.create(async (ctx) => [await settled(ctx.materialise(d)), await pushView(ctx.raw, V1, 'Anything')]) };
  });
  assert.deepEqual(p.explicit, p.ambient);
  assert.deepEqual(p.explicit.out, ['ok', 'ok']);
});

async function outsideCreate(mode) {
  const c = creates(mode);
  const d = c.w.draft('view', V1, 'Declared');
  return { hook: await settled(c.root.materialise(d)), push: await pushView(c.root.raw, V1, 'Anything'), refused: c.refusals() };
}
test('create run pairs: a draft materialised outside any create is refused, pins nothing, and the run records why — parity', async () => {
  const p = await pair(outsideCreate);
  assert.deepEqual(p.explicit.trace, p.ambient.trace);
  assert.equal(p.explicit.hook, p.ambient.hook);
  assert.match(p.explicit.hook, /^create-local-draft-changed: view .*it is not pushed under the build's create port\), so it was not sent/);
  assert.equal(p.explicit.push, 'ok');
  assert.deepEqual(p.explicit.refused, [`view ${V1}`]);
});

// The create's function leaves its hook running (the body's serialisation, a metadata read, held) and ends; the read
// answers after the create's scope has ended. Then the root pushes the row with another body, and with the draft's.
async function latePin(mode) {
  const c = creates(mode);
  const d = c.w.draft('view', V1, 'Declared');
  let hook;
  const release = S.deferred();
  c.w.hold = release.promise;
  await c.root.create(async (ctx) => { hook = settled(ctx.materialise(d)); await c.w.asked.promise; });
  release.resolve();
  return { hook: await hook, other: await pushView(c.root.raw, V1, 'Other'), refused: c.refusals() };
}
const PIN_ANYWAY = { file: 'gates/create-run.js', after: '    const before = authority(view);\n', insert: '    if (before.scope) authority = () => before;\n' };
// The ambient create ended its pins with its scope too (a per-run state ends with the operation that made it, on either
// carrier): it used to install this late pin, which nobody released and which held the row for the rest of the run.
test('create run pairs: a pin set after its create ended is refused on both carriers, and holds nothing — parity (control: pin anyway on the explicit carrier)', async () => {
  const p = await pair(latePin);
  assert.deepEqual(p.lookups, []);
  assert.deepEqual(p.explicit.trace, p.ambient.trace);
  for (const mode of ['ambient', 'explicit']) {
    assert.match(p[mode].hook, /^create-local-draft-changed: .*its create ended before its draft was pinned\), so it was not sent/);
    assert.equal(p[mode].other, 'ok');
  }
  assert.deepEqual(p.explicit.refused, [`view ${V1}`]);
  const c = await pair(latePin, { changes: [PIN_ANYWAY] });
  assert.equal(c.explicit.hook, 'ok');
  assert.equal(c.explicit.other, 'status 409', 'control: a late pin outlives its create');
  assert.notEqual(c.explicit.other, c.ambient.other);
});

// A draft materialised twice in its create (its push serialised twice), pushed with its body; the create ends; then the
// root pushes the row with another body.
async function repeatedDraft(mode) {
  const c = creates(mode);
  const d = c.w.draft('view', V1, 'Declared');
  const out = await c.root.create(async (ctx) => [await settled(ctx.materialise(d)), await settled(ctx.materialise(d)), await pushView(ctx.raw, V1, 'Declared')]);
  return { out, after: await pushView(c.root.raw, V1, 'Other'), refused: c.refusals() };
}
const PIN_AGAIN = { file: 'gates/create-run.js', after: '    const { scope } = after;\n', insert: '    scope.wants.delete(k);\n' };
test('create run pairs: a draft materialised twice in its create keeps its one pin, released at the create\'s end — parity (control: pin again loses the first pin, the row stays held)', async () => {
  const p = await pair(repeatedDraft);
  assert.deepEqual(p.lookups, []);
  assert.deepEqual(p.explicit.trace, p.ambient.trace);
  assert.deepEqual([p.explicit.out, p.explicit.after], [p.ambient.out, p.ambient.after]);
  assert.deepEqual(p.explicit.out, ['ok', 'ok', 'ok']);
  assert.equal(p.ambient.after, 'ok');
  assert.deepEqual(p.explicit.refused, []);
  const c = await pair(repeatedDraft, { changes: [PIN_AGAIN] });
  assert.deepEqual(c.explicit.out, ['ok', 'ok', 'ok']);
  assert.equal(c.explicit.after, 'status 409', 'control: the first pin outlives its create');
  assert.equal(c.ambient.after, 'ok');
});

// A draft materialised again in its create with another body: refused, its first pin kept for its push and released at the
// create's end.
async function changedDraft(mode) {
  const c = creates(mode);
  const d = c.w.draft('view', V1, 'Declared');
  const out = await c.root.create(async (ctx) => {
    const first = await settled(ctx.materialise(d));
    const e = c.w.draft('view', V1, 'Edited');
    return [first, await settled(ctx.materialise(e)), await pushView(ctx.raw, V1, 'Declared'), await pushView(ctx.raw, V1, 'Edited')];
  });
  return { out, after: await pushView(c.root.raw, V1, 'Other') };
}
test('create run pairs: a draft materialised again in its create with another body is refused, its first pin kept and released — parity', async () => {
  const p = await pair(changedDraft);
  assert.deepEqual(p.lookups, []);
  assert.deepEqual(p.explicit, p.ambient);
  assert.match(p.ambient.out[1], /^create-local-draft-changed: .*materialised again in its create with another body/);
  assert.deepEqual([p.ambient.out[2], p.ambient.after], ['ok', 'ok']);
  assert.ok(pinned(p.ambient.out[3]), p.ambient.out[3]);
});

// The create's function leaves a push to start after its create has ended (its pin released).
async function pushAfterRelease(mode) {
  const c = creates(mode);
  const d = c.w.draft('view', V1, 'Declared');
  const done = S.deferred();
  await c.root.create(async (ctx) => { await ctx.materialise(d); setTimeout(() => pushView(ctx.raw, V1, 'Other').then(done.resolve), 5); });
  return { late: await done.promise, handed: null };
}
test('create run pairs: strengthened — a push left to run after its create ended: ambient sends it unpinned, explicit refuses it unsent (control: no revocation)', async () => {
  const p = await pair(pushAfterRelease);
  assert.deepEqual(p.lookups, []);
  assert.equal(p.ambient.late, 'ok');
  assert.equal(handoffs(p.ambient.trace).length, 2);
  assert.match(p.explicit.late, /^error a POST was not sent: its scope is closed/);
  assert.deepEqual(handoffs(p.explicit.trace), []);
  await assertControl(pushAfterRelease, { plant: 'no revoke' });
});
// ==== the barrier's pin screen on its own (publication-barrier.js pinScreen), against gateRequest ====

// pinScreen is the first check gateRequest makes, taken out for a transport the explicit gates compose. Over one corpus
// of requests — the pinned create, another body, other rows, reads, a publish, change sets, unreadable bodies — both
// barriers, pinned alike, must stop the same requests with the same answer and mark their pins alike; with no pin, or
// after its release, both let everything through (gateRequest to its transport, nothing blocked: no publish is screened).
test('barrier differential: pinScreen stops exactly what gateRequest\'s pin check stops, with the same 409, and marks the pins alike', async () => {
  const ORG = 'https://contoso.crm.dynamics.com/api/data/v9.2';
  const url = `${ORG}/savedqueries?$select=savedqueryid`;
  const body = { name: 'Declared Items', fetchxml: '<fetch/>', savedqueryid: V1 };
  const batch = (part) => ({ method: 'POST', url: `${ORG}/$batch`, headers: { 'Content-Type': 'multipart/mixed; boundary=batch_p' },
    body: ['--batch_p', 'Content-Type: multipart/mixed; boundary=changeset_p', '', '--changeset_p', 'Content-Type: application/http', 'Content-Transfer-Encoding: binary', 'Content-ID: 1', '', part, '--changeset_p--', '--batch_p--', ''].join('\r\n') });
  const corpus = [
    { method: 'POST', url, body: JSON.stringify(body) },
    { method: 'POST', url, body: JSON.stringify({ ...body, name: 'Edited' }) },
    { method: 'POST', url, body: '{not json' },
    { method: 'POST', url, body: JSON.stringify({ name: 'No id' }) },
    { method: 'POST', url, body: JSON.stringify({ name: 'Another row', savedqueryid: V2 }) },
    { method: 'GET', url: `${ORG}/savedqueries(${V1})` },
    { method: 'HEAD', url: `${ORG}/savedqueries(${V1})` },
    { method: 'PATCH', url: `${ORG}/savedqueries(${V1})?$select=savedqueryid`, body: JSON.stringify({ name: 'Edited' }) },
    { method: 'PATCH', url: `${ORG}/savedqueries(${V2})`, body: JSON.stringify({ name: 'Other' }) },
    { method: 'DELETE', url: `${ORG}/savedqueries({${V1.toUpperCase()}})` },
    { method: 'POST', url: `${ORG}/AddSolutionComponent`, body: JSON.stringify({ ComponentId: V1.replace(/-/g, '').toUpperCase() }) },
    { method: 'POST', url: `${ORG}/PublishXml`, body: JSON.stringify({ ParameterXml: '<importexportxml><entities><entity>contoso_item</entity></entities></importexportxml>' }) },
    batch(`POST /api/data/v9.2/savedqueries HTTP/1.1\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(body)}`),
    batch(`PATCH savedqueries(${V1}) HTTP/1.1\r\nContent-Type: application/json\r\n\r\n{"name":"Edited"}`),
    batch(`POST savedqueries HTTP/1.1\r\nContent-Type: application/json\r\n\r\n{"savedqueryid":"${V2}"}`),
    { method: 'POST', url: `${ORG}/$batch`, headers: { 'content-type': 'multipart/mixed; boundary=batch_p' }, body: 'not a batch' },
  ];
  const SENT = Object.freeze({ statusCode: 299, headers: {}, body: 'sent' });
  const sides = () => {
    const ambient = createPublicationBarrier();
    const explicit = createPublicationBarrier();
    const gate = ambient.gateRequest(async () => SENT);
    const screen = explicit.pinScreen();
    assert.equal(explicit.gatesTransport(), true, 'asking for the screen gates the transport, as gateRequest does');
    const pin = (b) => b.pinCreate({ collection: 'savedqueries', idField: 'savedqueryid', id: V1.toUpperCase(), matches: (x) => JSON.stringify(x) === JSON.stringify(body) });
    return { ambient, explicit, gate, screen, pin };
  };
  const flags = (pin) => ({ checked: pin.checked, refused: pin.refused });
  let stopped = 0;
  for (const req of corpus) {
    const s = sides();
    const [pa, pe] = [s.pin(s.ambient), s.pin(s.explicit)];
    const a = await s.gate({ headers: {}, ...req });
    const e = s.screen({ headers: {}, ...req });
    assert.deepEqual(e === null ? SENT : e, a, `${req.method} ${req.url}`);
    assert.deepEqual(flags(pe), flags(pa), `${req.method} ${req.url}: the pins marked alike`);
    if (e) stopped += 1;
    pa.release();
    pe.release();
    assert.deepEqual([await s.gate({ headers: {}, ...req }), s.screen({ headers: {}, ...req })], [SENT, null], 'a released pin stops nothing');
  }
  assert.ok(stopped >= 8 && stopped < corpus.length, `the corpus both stops and passes requests (${stopped} of ${corpus.length} stopped)`);
});
// ==== one mutation per rule: each turns its pair red ====

// A pair is red when its explicit side, built with the mutation, no longer sends or answers as the ambient one does.
const red = (p) => !util.isDeepStrictEqual(p.explicit.trace, p.ambient.trace) || !util.isDeepStrictEqual(without(p.explicit), without(p.ambient));
const MC_FILE = 'gates/managed-create-set.js';
const CR_FILE = 'gates/create-run.js';
const RUN_FILE = 'gates/create-facets.js';
// The create run's scenarios less the explicit run's refusal record (the ambient one is not exposed: compared on its own above).
const sends = (scenario) => async (m) => { const { refused: _r, ...rest } = await scenario(m); return rest; };
const MUTATIONS = [
  ['the set refuses a DELETE', (m) => inSet(m, steps(del(), postApi(), read())),
    { file: MC_FILE, after: '    if (state.store && state.store !== bound) throw mismatch(`a ${m} was not sent: the create set belongs to another binding store than the gate\'s`);\n', insert: '    if (m === \'DELETE\') return null;\n' }],
  ['each mutation is sealed before it leaves', (m) => inSet(m, steps(postApi(), member())),
    { file: MC_FILE, after: 'function sealMark(state, what, seal, s) {\n', insert: '  seal = () => undefined;\n' }],
  ['the first failure is latched: nothing after it is sent', (m) => inSet(m, steps(del(), postApi(), read())),
    { file: MC_FILE, after: 'function latchSet(state, e) {\n', insert: '  return;\n' }],
  ['a second claim of a row is refused', (m) => inSet(m, steps(postApi(), postApi())),
    { file: MC_FILE, after: 'function checkRows(state, store, c) {\n  if (!Array.isArray(c.rows) || c.rows.length === 0) throw mismatch(\'a row request names no row; it was not sent\');\n  const a = attemptOf(store, c.token);\n', insert: '  for (const x of a.rowProtocol.rows) x.dispatched = false;\n  state.sent.clear();\n' }],
  ['a send pending at the close is an unknown fact', pendingAtClose,
    { file: MC_FILE, after: 'function closeSet(state) {\n', insert: '  return;\n' }],
  ['a request both gates claim is refused', async (m) => { const f = S.fakeEffectStore(G.sha256Of); const r = await inSet(m, steps(workflowWrite(f.body), postApi()), { effect: f, over: claimingWorkflows }); return { ...r, effectState: f.effect.state }; },
    { file: RUN_FILE, after: '      const managed = MC.screenSet(set, store, req);\n', insert: '      if (workflow && managed) return { w: workflow, m: null };\n' }],
  ['every part of a $batch is sealed before it leaves', 'batch',
    { file: MC_FILE, after: '  const entry = state.entries.get(token);\n', insert: '  store = Object.assign(Object.create(store), { sealRowDispatch: (a) => Object.getPrototypeOf(store).sealRowDispatch({ ...a, rows: a.rows.slice(0, 1) }) });\n' }],
  ['a nested set has its own latch', nested,
    { file: RUN_FILE, after: '    const state = MC.createSetState(set, kit);\n', insert: '    if (!sets.firstErrors) sets.firstErrors = state.errors; else state.errors = sets.firstErrors;\n' }],
  ['a create\'s end releases its pins', sends(nestedCreate),
    { file: CR_FILE, after: 'function releasePinScope(scope, refusals) {\n', insert: '  return;\n' }],
  ['a nested create owns fresh pins', sends(nestedCreate),
    { file: RUN_FILE, after: '        pinScopes.set(key, CR.createPinScope());\n', insert: '        if (!pinScopes.first) pinScopes.first = pinScopes.get(key); else pinScopes.set(key, pinScopes.first);\n' }],
  ['a protected draft outside a create is refused', sends(outsideCreate),
    { file: CR_FILE, after: '    const before = authority(view);\n', insert: '    if (before.why) return;\n' }],
  ['a pin is met by every client of the run', everyClient,
    { file: RUN_FILE, after: '  const pinStop = (out) => {\n', insert: '    return null;\n' }],
  ['a draft is pinned to the body its push must carry', sends(mismatchedPush),
    { file: CR_FILE, after: '    const want = canonicalJson(expected);\n', insert: '    pinCreate = () => ({ release() {}, refused: false });\n' }],
];
for (const [rule, scenario, change] of MUTATIONS) {
  test(`gate mutations: breaking "${rule}" turns its pair red`, async () => {
    // A $batch fixture is one bound edit per side, made before its pair runs (see `edits`): a fresh pair for each run.
    const run = async () => {
      if (scenario !== 'batch') return scenario;
      const made = await edits();
      return (m) => inBatch(m, [B.rootOp(), B.reqOp(), B.respOp()], made);
    };
    assertParity(await pair(await run()));
    assert.ok(red(await pair(await run(), { changes: [change] })), `the mutation of "${rule}" left the pair at parity`);
  });
}