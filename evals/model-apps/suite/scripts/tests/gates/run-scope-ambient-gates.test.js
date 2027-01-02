'use strict'; // @test area=gates layer=unit kind=behaviour
// The seven gates that once kept a run's state in an AsyncLocalStorage of their own keep no ambient store now: each reads a
// run's own facet from its requests (engine/context/request-scope.js), under engine/context/run-scope-gates.js, and each
// ambient enter is refused before its work runs (RUN_SCOPE_MISSING, nothing sent):
//   - two runs in one process, interleaved A, B, A, B with an await between each step, never read each other's scope;
//   - strict precedence: a request that carries a scope is judged by that scope alone. A scope without the gate's facet, or
//     with the facet null, is judged as one outside the facet; a facet another gate made is refused. A request that carries
//     no scope is judged as one outside every run;
//   - lifetime: a facet ends with the operation that made it, on success and on throw; a request sent later through its
//     view, a write that waited on its dispatch mark across the end, a later page of a read, or a handed push kept past its
//     create, is refused unsent.
// Every gate runs on Node and in a bare V8 realm (helpers/bare-lib.js), which has no async context, with the same answers: the
// views alone carry the runs on both. Assertions are on the requests that reached the wire.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { loadLibBare, PLUGIN } = require('../helpers/bare-lib.js');

const API = 'https://contoso.crm.dynamics.com/api/data/v9.2';
const ORDER = ['A', 'B', 'A', 'B'];
const LIB = (m) => require('../helpers/lib-or-host.js').libOrHost(m, path.join(PLUGIN, 'scripts'));
const RS = path.join(PLUGIN, 'engine', 'context', 'request-scope.js');
const GATES = path.join(PLUGIN, 'engine', 'context', 'run-scope-gates.js');
const plain = (v) => JSON.parse(JSON.stringify(v));

// One gate module in a realm: Node's own require, or a bare V8 realm with no async context. `scope` and `gates` are that
// realm's request-scope and run-scope-gates (a private-field stamp is read only by the class that made it, so a view must
// be made by the same module instance the gate reads). These are the command line's modules: they parse a URL with the
// WHATWG `URL` global and decode bytes with `Buffer`, which a bare realm lacks, so the realm is handed Node's two (a hosted
// build answers paths and bytes through the engine's own ports instead). Nothing async is handed in. A gate folded into the
// engine (FOLDED) is loaded in the bare realm from its engine file, the module its command-line path re-exports, with no host
// global at all: an empty realm, so the proof is the engine code's own.
const FOLDED = { 'configuration-transport': path.join(PLUGIN, 'engine', 'context', 'configuration-transport.js') };
const REALMS = {
  node: (m) => ({ name: 'node', lib: require(LIB(m)), scope: require(RS), gates: require(GATES), load: require }),
  bare: (m, extra = [], host = FOLDED[m] ? {} : { URL, Buffer }) => {
    const b = loadLibBare(FOLDED[m] || LIB(m), [RS, GATES, ...extra], host);
    return { name: 'bare', lib: b.exports, scope: b.load(RS), gates: b.load(GATES), load: b.load };
  },
};
const each = (title, fn) => { for (const realm of Object.keys(REALMS)) test(`${title} (${realm})`, () => fn(realm)); };

// Two runs take turns in ORDER: `turn(who)` waits for that run's next turn, then yields to the event loop once (the await
// between steps); `done()` hands the turn on. Each run stays inside its own scope across all its turns, so both are open at once.
function lockstep(order) {
  let at = 0;
  const parked = new Map();
  const nth = {};
  return {
    async turn(who) {
      const k = nth[who] || 0;
      nth[who] = k + 1;
      const idx = order.map((w, i) => (w === who ? i : -1)).filter((i) => i >= 0)[k];
      if (idx !== at) await new Promise((resolve) => parked.set(idx, resolve));
      await Promise.resolve();
    },
    done() {
      at += 1;
      const next = parked.get(at);
      if (next) { parked.delete(at); next(); }
    },
  };
}
async function interleave(runs, order = ORDER) {
  const ls = lockstep(order);
  const turnsOf = (who) => order.filter((w) => w === who).length;
  await Promise.all(Object.entries(runs).map(([who, enter]) => enter(async (step) => {
    for (let k = 0; k < turnsOf(who); k += 1) {
      await ls.turn(who);
      try { await step(k); } finally { ls.done(); }
    }
  })));
}

// A client of realm R whose every request is handed, as the plugin's client hands it, to `judge(req)` — `req` carries its
// scope both as `req.scope` (a screen's argument) and stamped (what a transport wrapper reads with scopeOf). `wire` lists what
// was judged: [method, path, verdict], where verdict is what `judge` answered (a status, a label) or `refused <code>`.
function wireClient(R, judge) {
  const wire = [];
  const client = {};
  for (const m of ['get', 'post', 'patch', 'delete']) {
    client[m] = async (url, ...rest) => {
      const at = m === 'get' || m === 'delete' ? 0 : 1;
      const s = R.scope.scopeOf(rest[at]);
      const body = at ? JSON.stringify(rest[0]) : undefined;
      const req = R.scope.withRequestScope({ method: m.toUpperCase(), url, body, headers: {}, scope: s }, s);
      const row = [req.method, url.slice(API.length)];
      wire.push(row);
      try {
        const verdict = await judge(req);
        row.push(verdict);
        return { status: 204, verdict };
      } catch (e) {
        row.push(`refused ${e.code}`);
        throw e;
      }
    };
  }
  return { client, wire };
}
const settled = (p) => Promise.resolve(p).then(() => 'ok', (e) => e.code || e.message);
const view = (R, client, facets) => R.scope.scopedClient(client, facets);
const throwing = (R, handle, before) => R.gates.runScoped(handle, async () => { await before(); throw Object.assign(new Error('boom'), { code: 'BOOM' }); });

test('no gate of the seven reaches node:async_hooks or takes a store from an ambient carrier', () => {
  for (const m of ['app-theme-reads', 'configuration-transport', 'creates-stable-build', 'managed-create-transport', 'managed-feature-contract', 'publication-barrier', 'workflow-effect-context']) {
    const source = fs.readFileSync(LIB(m), 'utf8');
    assert.doesNotMatch(source, /async_hooks|AsyncLocalStorage/, `${m} still names async_hooks`);
    assert.doesNotMatch(source, /ambient-context|new ambient\.Store\(\)/, `${m} still takes a store from the ambient carrier`);
  }
});

// ---- configuration write -------------------------------------------------------------------------------------------------
each('configuration write: two runs through their views, a scope without the facet is not in the send-once scope, an ambient enter is refused', async (realm) => {
  const R = REALMS[realm]('configuration-transport');
  const CT = R.lib;
  const { client, wire } = wireClient(R, (req) => CT.configurationSendOnce(req.method, req.url, req.scope));
  const run = CT.configurationWriteFacets();
  const views = { A: view(R, client, run.facets), B: view(R, client, { anotherRun: true }) };
  await interleave({
    A: (steps) => steps((k) => (k === 0 ? views.A.post(`${API}/a`, {}) : views.A.patch(`${API}/a`, {}))),
    B: (steps) => steps((k) => (k === 0 ? views.B.post(`${API}/b`, {}) : views.B.delete(`${API}/b`))),
  });
  await client.post(`${API}/plain`, {});
  await view(R, client, { configurationWrite: null }).post(`${API}/null`, {});
  assert.deepEqual(plain(wire), [['POST', '/a', true], ['POST', '/b', false], ['PATCH', '/a', true], ['DELETE', '/b', false], ['POST', '/plain', false], ['POST', '/null', false]]);
  // No realm keeps an ambient write: the enter refuses before its call runs (as the bare realm's always did).
  let ran = false;
  assert.equal(await settled(() => CT.withConfigurationWrite(() => { ran = true; })), 'ok', 'the thunk itself is not the enter');
  assert.equal(await settled(Promise.resolve().then(() => CT.withConfigurationWrite(() => { ran = true; }))), 'RUN_SCOPE_MISSING');
  assert.equal(ran, false);
  // On Node the base answered, inside its ambient write, [['POST', '/ambient', true], ['POST', '/scoped-other', 'refused
  // RUN_SCOPE_MISSING'], ['POST', '/scoped-null', 'refused RUN_SCOPE_MISSING']]. Inside a write over a view each request is
  // judged only by what it carries: the view's own is sent once; bare, another run's or a null write is an ordinary request.
  wire.length = 0;
  await CT.withConfigurationWriteView(async (v) => {
    await v(client).post(`${API}/ambient`, {});
    await client.post(`${API}/bare`, {});
    await settled(views.B.post(`${API}/scoped-other`, {}));
    await settled(view(R, client, { configurationWrite: null }).post(`${API}/scoped-null`, {}));
  });
  assert.deepEqual(plain(wire), [['POST', '/ambient', true], ['POST', '/bare', false], ['POST', '/scoped-other', false], ['POST', '/scoped-null', false]]);
});

// ---- workflow effect -----------------------------------------------------------------------------------------------------
const ROW = { A: 'aaaaaaaa-0000-4000-8000-00000000000a', B: 'bbbbbbbb-0000-4000-8000-00000000000b' };
const effectOf = (who) => ({ token: `t-${who}`, attemptToken: `a-${who}`, baseGeneration: 1, family: 'rule', key: who, rowId: ROW[who], effect: 'state', request: { shape: 'workflow-patch' }, desiredSha256: null, desiredState: 'Active', expectedVersion: null, state: 'definitely-unsent' });
const WORKFLOW_STORE = Object.freeze({
  snapshot: () => ({ envelope: { workflowEffects: ['A', 'B'].map(effectOf), attempts: ['A', 'B'].map((w) => ({ token: `a-${w}`, family: 'rule', key: w, baseGeneration: 1, root: { id: ROW[w] } })) } }),
  noteEffectOutcome() {}, markEffectDispatching() {},
});
const ACTIVATE = { statecode: 1, statuscode: 2 };

each('workflow effect: each run is held to its own effect, a scope without the facet is judged outside every effect, an ended view sends no write', async (realm) => {
  const R = REALMS[realm]('workflow-effect-context');
  const W = R.lib;
  const gate = W.createWorkflowEffectGate({ store: WORKFLOW_STORE });
  const { client, wire } = wireClient(R, (req) => (gate.screen(req) ? 'held' : 'plain'));
  const patch = (c, who) => settled(c.patch(`${API}/workflows(${ROW[who]})`, ACTIVATE));
  const runs = { A: W.workflowEffectFacets(effectOf('A')), B: W.workflowEffectFacets(effectOf('B')) };
  const views = { A: view(R, client, runs.A.facets), B: view(R, client, runs.B.facets) };
  await interleave({ A: (steps) => steps(() => patch(views.A, 'A')), B: (steps) => steps(() => patch(views.B, 'B')) });
  const sentOnce = 'refused managed-workflow-effect-mismatch';
  assert.deepEqual(plain(wire), [['PATCH', `/workflows(${ROW.A})`, 'held'], ['PATCH', `/workflows(${ROW.B})`, 'held'], ['PATCH', `/workflows(${ROW.A})`, sentOnce], ['PATCH', `/workflows(${ROW.B})`, sentOnce]]);

  // Lifetime: the write settles by throw; the view's later write is refused before the gate, a read still passes.
  wire.length = 0;
  const C = W.workflowEffectFacets(effectOf('A'));
  const late = view(R, client, C.facets);
  assert.equal(await settled(throwing(R, C, () => late.get(`${API}/workflows(${ROW.A})`))), 'BOOM');
  assert.equal(await patch(late, 'A'), 'RUN_SCOPE_ENDED');
  assert.deepEqual(plain(wire), [['GET', `/workflows(${ROW.A})`, 'plain'], ['PATCH', `/workflows(${ROW.A})`, 'refused RUN_SCOPE_ENDED']]);

  // No realm keeps an ambient effect: the enter refuses before its call runs, and a write whose scope carries no effect, or
  // no scope at all, is judged outside every effect.
  let ran = false;
  assert.equal(await settled(Promise.resolve().then(() => W.runWithWorkflowEffect(effectOf('A'), () => { ran = true; }))), 'RUN_SCOPE_MISSING');
  assert.equal(ran, false);
  wire.length = 0;
  await patch(view(R, client, { other: 1 }), 'A');
  await patch(view(R, client, { workflowEffect: null }), 'A');
  await patch(client, 'A');
  assert.deepEqual(plain(wire).map((r) => r[2]), ['plain', 'plain', 'plain']);
});

// ---- theme reads ---------------------------------------------------------------------------------------------------------
const APP = '11111111-1111-4111-8111-111111111111';
each('theme reads: each run counts on its own scope; a scope without the facet is plain, another guard\'s or an ended scope is refused unsent', async (realm) => {
  const R = REALMS[realm]('app-theme-reads');
  const T = R.lib;
  const { client, wire } = wireClient(R, () => 'sent');
  const guard = T.guardAppThemeReads(client);
  const sdk = T.markThemeReadGuarded({ withTransport: (wrap) => ({ client: wrap(guard) }) }, guard);
  const runs = { A: T.themeReadFacets(sdk, { appId: APP }), B: T.themeReadFacets(sdk, { appId: APP }) };
  const views = { A: view(R, guard, runs.A.facets), B: view(R, guard, runs.B.facets) };
  await interleave({
    A: (steps) => steps(() => views.A.post(`${API}/a`, {})),
    B: (steps) => steps((k) => (k === 0 ? views.B.delete(`${API}/b`) : null)),
  });
  await guard.post(`${API}/plain`, {});
  await view(R, guard, { other: 1 }).post(`${API}/other`, {});
  assert.deepEqual([runs.A.scope.writes, runs.B.scope.writes], [2, 1]);

  // Another guard's scope on this guard: refused before the send (the old code sent it, counted on neither).
  const stranger = T.guardAppThemeReads(wireClient(R, () => 'sent').client);
  const foreign = T.themeReadFacets(T.markThemeReadGuarded({}, stranger), { appId: APP });
  assert.equal(await settled(view(R, guard, foreign.facets).post(`${API}/foreign`, {})), 'RUN_SCOPE_FOREIGN');
  // Lifetime: ended by a throw, its view sends nothing, reads included.
  assert.equal(await settled(throwing(R, runs.A, () => views.A.post(`${API}/a`, {}))), 'BOOM');
  assert.equal(await settled(views.A.get(`${API}/after`)), 'RUN_SCOPE_ENDED');
  assert.equal(await settled(views.A.post(`${API}/after`, {})), 'RUN_SCOPE_ENDED');
  assert.deepEqual(plain(wire).map((r) => r[1]), ['/a', '/b', '/a', '/plain', '/other', '/a']);
  assert.equal(runs.A.scope.writes, 3);

  // A view made with themeReadView keeps the guard's mark; withThemeReadScope on it reuses its scope, and refuses once ended.
  const made = T.themeReadView(sdk, { appId: APP });
  let seen;
  await T.withThemeReadScope(made.sdk, { appId: APP }, async (s) => { seen = s; await made.sdk.client.post(`${API}/made`, {}); });
  assert.equal(seen, made.scope);
  assert.equal(made.scope.writes, 1);
  made.end();
  assert.equal(await settled(Promise.resolve().then(() => T.withThemeReadScope(made.sdk, { appId: APP }, () => {}))), 'RUN_SCOPE_ENDED');

  // No realm keeps an ambient theme scope: an enter outside a view refuses before its work runs, nothing sent. (The base, on
  // Node, opened one that counted `/ambient` on itself (1), refused a scoped request without the facet, and let `/scoped-b`
  // count on B (2).) A request without the facet, or with no scope, is the client's own: sent, counted on no scope.
  let ran = false;
  assert.equal(await settled(Promise.resolve().then(() => T.withThemeReadScope(sdk, { appId: APP }, () => { ran = true; }))), 'RUN_SCOPE_MISSING');
  assert.equal(ran, false);
  wire.length = 0;
  await guard.post(`${API}/ambient`, {});
  await view(R, guard, { other: 1 }).post(`${API}/scoped-other`, {});
  await views.B.post(`${API}/scoped-b`, {});
  assert.deepEqual(plain(wire).map((r) => r[1]), ['/ambient', '/scoped-other', '/scoped-b']);
  assert.equal(runs.B.scope.writes, 2);
});

// ---- managed create set --------------------------------------------------------------------------------------------------
const SET_STORE = Object.freeze({ snapshot() {}, sealRowDispatch() {} });
const setOf = (who, store = SET_STORE) => ({ store, entries: [{ token: who }], classify: () => null, label: `set ${who}`, deleteCode: `refused-${who}` });

each('managed create set: each run is screened in its own set; a scope without it is inert, another store\'s set refused, an ended set refuses', async (realm) => {
  const R = REALMS[realm]('managed-create-transport');
  const C = R.lib;
  const gate = C.createDeferredManagedCreateGate();
  gate.bind(SET_STORE);
  const { client, wire } = wireClient(R, (req) => (gate.screen(req) ? 'held' : 'plain'));
  const del = (c, p) => settled(c.delete(`${API}/${p}`));
  const runs = { A: C.managedCreateSetFacets(setOf('A')), B: C.managedCreateSetFacets(setOf('B')) };
  const views = { A: view(R, client, runs.A.facets), B: view(R, client, runs.B.facets) };
  await interleave({ A: (steps) => steps(() => del(views.A, 'a')), B: (steps) => steps(() => del(views.B, 'b')) });
  await del(client, 'plain');
  await del(view(R, client, { other: 1 }), 'other');
  const latched = 'refused managed-create-request-mismatch';
  assert.deepEqual(plain(wire).map((r) => r[2]), ['refused refused-A', 'refused refused-B', latched, latched, 'plain', 'plain']);
  assert.equal(runs.A.end().localError.code, 'refused-A');
  assert.equal(runs.B.end().localError.code, 'refused-B');

  wire.length = 0;
  const other = C.managedCreateSetFacets(setOf('X', Object.freeze({ snapshot() {}, sealRowDispatch() {} })));
  await del(view(R, client, other.facets), 'foreign');
  const D = C.managedCreateSetFacets(setOf('D'));
  const late = view(R, client, D.facets);
  assert.equal(await settled(throwing(R, D, () => late.get(`${API}/d`))), 'BOOM');
  await del(late, 'late');
  assert.deepEqual(plain(wire).map((r) => r[2]), [latched, 'plain', latched]);
  assert.equal(D.end().localError.code, 'managed-create-request-mismatch', 'the set ended with the refusal of its late DELETE');

  // The ambient enter: the old code screened its operation's DELETEs in the ambient set. Nothing holds a set beside the
  // requests now, so the enter refuses before its operation runs, on Node as on a bare host, nothing sent.
  wire.length = 0;
  let ran = false;
  const out = await C.runWithManagedCreateSet(setOf('A'), async () => { ran = true; await del(client, 'ambient'); });
  assert.deepEqual([out.error.code, ran, wire.length], ['RUN_SCOPE_MISSING', false, 0]);
});

// ---- dashboard create receipt --------------------------------------------------------------------------------------------
const FORM = { A: '11111111-2222-4333-8444-555555555555', B: '66666666-7777-4888-8999-aaaaaaaaaaaa' };
const formBody = (who) => ({ formid: FORM[who] });
const sha = (who) => createHash('sha256').update(JSON.stringify(formBody(who))).digest('hex');

each('dashboard create receipt: each run notes only its own create; a scope without it, another observer\'s or an ended receipt never notes', async (realm) => {
  const R = REALMS[realm]('managed-feature-contract');
  const F = R.lib;
  const make = () => {
    const notes = [];
    const observer = F.createAttemptSendObserver();
    const socket = [];
    const send = observer.wrap(async (req) => { socket.push(JSON.parse(req.body).formid.slice(0, 1)); return { statusCode: 204, headers: {}, body: '' }; });
    const storeOf = (who) => ({
      noteDashboardCreateDispatch(token) { notes.push(['dispatch', who, token]); return { dispatchToken: `d-${who}` }; },
      noteDashboardCreateAnswer(token) { notes.push(['answer', who, token]); },
    });
    const receipt = (who) => ({ store: storeOf(who), token: who, sendEpoch: 1, rootId: FORM[who], bodySha256: sha(who) });
    const { client, wire } = wireClient(R, async (req) => (await send(req)).statusCode);
    return { notes, observer, receipt, client, wire, socket };
  };
  const post = (c, who) => settled(c.post(`${API}/systemforms`, formBody(who)));
  const w = make();
  const runs = { A: w.observer.dashboardReceiptFacets(w.receipt('A')), B: w.observer.dashboardReceiptFacets(w.receipt('B')) };
  const views = { A: view(R, w.client, runs.A.facets), B: view(R, w.client, runs.B.facets) };
  const plan = { A: ['A', 'B'], B: ['B', 'A'] };
  await interleave({ A: (steps) => steps((k) => post(views.A, plan.A[k])), B: (steps) => steps((k) => post(views.B, plan.B[k])) });
  await post(view(R, w.client, { other: 1 }), 'A');
  assert.deepEqual(plain(w.notes), [['dispatch', 'A', 'A'], ['answer', 'A', 'A'], ['dispatch', 'B', 'B'], ['answer', 'B', 'B']]);

  // Another observer's receipt is refused here, unsent (the old code sent it as a create without a receipt).
  const stranger = make();
  const foreign = stranger.observer.dashboardReceiptFacets(stranger.receipt('A'));
  await post(view(R, w.client, foreign.facets), 'A');
  // Lifetime: the push throws; the view's later create is refused unsent.
  assert.equal(await settled(throwing(R, runs.A, () => Promise.resolve())), 'BOOM');
  await post(views.A, 'A');
  assert.deepEqual(plain(w.wire).map((r) => r[2]), [204, 204, 204, 204, 204, 409, 409]);
  assert.deepEqual(w.socket, ['1', '6', '6', '1', '1']);
  assert.equal(w.notes.length, 4);

  // A receipt opened around a push with no view is refused before the push runs, on either host.
  let ran = false;
  assert.equal(await settled(Promise.resolve().then(() => w.observer.withDashboardCreateReceipt(w.receipt('A'), async () => { ran = true; }))), 'RUN_SCOPE_MISSING');
  assert.equal(ran, false);
  // Outside every receipt, a scoped create with no receipt, a null one and a plain one are ordinary creates: sent, noted nowhere.
  const a = make();
  await post(view(R, a.client, { other: 1 }), 'A');
  await post(view(R, a.client, { dashboardCreateReceipt: null }), 'A');
  await post(a.client, 'A');
  assert.deepEqual([plain(a.notes), plain(a.wire).map((r) => r[2]), a.socket], [[], [204, 204, 204], ['1', '1', '1']]);
});

// ---- publication send permit ---------------------------------------------------------------------------------------------
const TABLE = { A: 'contact', B: 'account' };
const publishOf = (who) => ({ ParameterXml: `<importexportxml><entities><entity>${TABLE[who]}</entity></entities></importexportxml>` });

each('publication send permit: each run publishes under its own permit only; an ended permit sends nothing; the ambient permit is refused before its publish runs', async (realm) => {
  const R = REALMS[realm]('publication-barrier');
  const make = () => {
    const barrier = R.lib.createPublicationBarrier();
    for (const who of ['A', 'B']) barrier.hold(who, [{ type: 'table', table: TABLE[who] }], [], `${who}'s publish is being sent`);
    const socket = [];
    const gated = barrier.gateRequest(async (req) => { socket.push(String(req.body).match(/<entity>(\w+)<\/entity>/)[1]); return { statusCode: 204, headers: {}, body: '' }; });
    const { client, wire } = wireClient(R, async (req) => (await gated(req)).statusCode);
    const events = [];
    const permit = (who) => ({ token: who, scope: { type: 'table', table: TABLE[who] }, onDispatch: () => events.push(`dispatch ${who}`), onRefused: () => events.push(`refused ${who}`) });
    return { barrier, client, wire, socket, events, permit };
  };
  const publish = (c, who) => settled(c.post(`${API}/PublishXml`, publishOf(who)));
  const w = make();
  const runs = { A: w.barrier.sendPermitFacets(w.permit('A')), B: w.barrier.sendPermitFacets(w.permit('B')) };
  const views = { A: view(R, w.client, runs.A.facets), B: view(R, w.client, runs.B.facets) };
  await interleave({ A: (steps) => steps((k) => (k ? publish(views.A, 'A') : null)), B: (steps) => steps((k) => (k ? publish(views.B, 'B') : null)) });
  await publish(w.client, 'A');
  await publish(view(R, w.client, { other: 1 }), 'A');
  assert.deepEqual(w.socket, ['contact', 'account']);
  assert.deepEqual(w.events, ['dispatch A', 'dispatch B']);

  // Lifetime: a publication that settles by throw; a publish sent later through its view is refused unsent.
  const x = make();
  const C = x.barrier.sendPermitFacets(x.permit('A'));
  assert.equal(await settled(throwing(R, C, () => Promise.resolve())), 'BOOM');
  await publish(view(R, x.client, C.facets), 'A');
  assert.deepEqual([x.socket, x.events], [[], []]);
  assert.equal(plain(x.wire)[0][2], 409);

  // The ambient permit has no carrier on either realm now: refused before its publish runs, nothing dispatched or sent. (On Node it
  // once sent the plain publish inside it, answered 204 with 'dispatch A', and answered both scoped publishes 409 unsent; the command
  // line never entered it, its permits ride on the run's view as above.)
  const a = make();
  let ran = false;
  assert.equal(await settled(Promise.resolve().then(() => a.barrier.withSendPermit(a.permit('A'), async () => { ran = true; await publish(a.client, 'A'); }))), 'RUN_SCOPE_MISSING');
  assert.deepEqual([ran, a.socket, a.events, plain(a.wire).length], [false, [], [], 0]);
});

// ---- stable create runs --------------------------------------------------------------------------------------------------
// creates-stable-build.js's per-create pin scope is read by the reconcilers' callbacks (materialised, push), never by a
// transport. `port.runScoped` hands it to `execute` as the create's own `{ materialised, push }` (the command line); `port.run`,
// which carried it ambient, keeps its export and refuses RUN_SCOPE_MISSING. Its closure derives a namespace id with SHA-1 over
// bytes as it loads, so the bare realm is handed Buffer and a hash port (helpers/bare-lib.js `host`); it still has no async context.
const V = { A: 'a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1', B: 'b2b2b2b2-b2b2-4b2b-8b2b-b2b2b2b2b2b2' };
function stableWorld(realm) {
  const extra = [LIB('create-request-body'), LIB('publication-barrier')];
  let load;
  if (realm === 'node') load = require;
  else load = loadLibBare(LIB('create-request-body'), [LIB('creates-stable-build'), ...extra], { URL, Buffer, bareHostCrypto: require('node:crypto') }).load;
  // The body a draft's push must carry is the SDK's serialisation of the draft; the fake workspace answers it (as
  // helpers/draft-pin-scenarios.js does), replaced before creates-stable-build.js reads it.
  const crb = load(LIB('create-request-body'));
  const original = crb.expectedCreateBody;
  crb.expectedCreateBody = (sdk, family, id, artifact) => ({ name: artifact.name, [family.idField]: id });
  if (realm === 'node') delete require.cache[LIB('creates-stable-build')];
  const S = load(LIB('creates-stable-build'));
  if (realm === 'node') { crb.expectedCreateBody = original; delete require.cache[LIB('creates-stable-build')]; }
  const drafts = new Map();
  const sdk = {
    listArtifacts: async () => [...drafts.values()].map((a) => ({ id: a.id })),
    diffArtifact: async (type, id) => ({ changes: drafts.has(id) ? [{ pointer: '', type: 'added', newValue: drafts.get(id) }] : [] }),
  };
  const barrier = load(LIB('publication-barrier')).createPublicationBarrier();
  const socket = [];
  const gated = barrier.gateRequest(async (req) => { socket.push(JSON.parse(req.body).name); return { statusCode: 204, headers: {}, body: '' }; });
  const store = Object.freeze({ snapshot: () => ({ envelope: { attempts: [{ family: 'view' }] } }), readGroup: () => ({ committed: null, pending: null }) });
  const stable = S.createStableCreates({ spec: {}, sdk, store, barrier, basePort: { run: (request, execute) => execute({ id: null, childIds: {} }) } });
  const draft = (id, name) => { const a = { id, name }; drafts.set(id, a); return a; };
  const push = async (id, name) => (await gated({ method: 'POST', url: `${API}/savedqueries`, headers: {}, body: JSON.stringify({ name, savedqueryid: id }) })).statusCode;
  return { stable, draft, push, socket, gated };
}

each('stable create runs: each create pins in its own scope through runScoped, a create that throws ends its pins, and the ambient run is refused before its create runs', async (realm) => {
  const w = stableWorld(realm);
  const out = [];
  const create = (who) => (steps) => w.stable.port.runScoped({ kind: 'view', key: who }, (ids, own) => steps(async (k) => {
    if (k === 0) await own.materialised({ kind: 'view', id: V[who], artifact: w.draft(V[who], `Declared ${who}`) });
    else out.push([who, await w.push(V[who], `Edited ${who}`), await w.push(V[who], `Declared ${who}`)]);
  }));
  await interleave({ A: create('A'), B: create('B') });
  // Each create's pin held its own draft only, and ended with its create: another body leaves afterwards.
  assert.deepEqual(plain(out), [['A', 409, 204], ['B', 409, 204]]);
  assert.deepEqual([await w.push(V.A, 'Later'), await w.push(V.B, 'Later')], [204, 204]);

  // A create that throws after its pin: the pin ends with it, and a materialise kept past it is refused.
  let kept;
  const thrown = await settled(w.stable.port.runScoped({ kind: 'view', key: 'A' }, async (ids, own) => {
    kept = own;
    await own.materialised({ kind: 'view', id: V.A, artifact: w.draft(V.A, 'Thrown') });
    throw Object.assign(new Error('boom'), { code: 'BOOM' });
  }));
  assert.equal(thrown, 'BOOM');
  assert.equal(await w.push(V.A, 'After'), 204);
  assert.equal(await settled(kept.materialised({ kind: 'view', id: V.A, artifact: w.draft(V.A, 'Late') })), 'create-local-draft-changed');
  assert.equal(await w.push(V.A, 'After again'), 204, 'the refused late materialise left no pin');

  // `port.run` has no scope to carry on either realm: refused before its create runs, nothing pinned or sent. A draft
  // materialised outside every create is tied to none, as it was outside an ambient one.
  const sent = w.socket.length;
  let ran = 0;
  assert.equal(await settled(w.stable.port.run({ kind: 'view', key: 'A' }, async () => { ran += 1; })), 'RUN_SCOPE_MISSING');
  assert.equal(await settled(w.stable.port.materialised({ kind: 'view', id: V.A, artifact: w.draft(V.A, 'Outside') })), 'create-local-draft-changed');
  assert.deepEqual([ran, w.socket.length, await w.push(V.A, 'Unpinned')], [0, sent, 204]);
});

// The build hands the stable port's scoped run to the view and chart reconcilers (engine/build/writer/run-form-retirement.js stableCtx), and the
// declared reconcile passes each create's own `{ materialised, push }` on to the reconciler's work (declared-reconcile.js
// createThroughPort). The push leaves through the build's provision SDK, which is solution-bound when the spec names a solution: a
// request derived from the SDK's (its MSCRM.SolutionUniqueName header added) is still held to the pin of the create it was handed by.
test('stable create runs: the declared reconcile hands each create its own pin scope, and a push through a solution-bound SDK is held to that pin', async () => {
  const { createThroughPort } = require('../../../../../../plugins/model-apps/engine/contract/declared-reconcile.js');
  const w = stableWorld('node');
  const ctx = { creates: { ...w.stable.port, run: w.stable.port.runScoped } };
  const bound = async (id, name) => (await w.gated({ method: 'POST', url: `${API}/savedqueries`, headers: { 'MSCRM.SolutionUniqueName': 'contoso_solution' }, body: JSON.stringify({ name, savedqueryid: id }) })).statusCode;
  let codes = null;
  await createThroughPort(ctx, { kind: 'view', key: 'A' }, async (ids, create) => {
    await create.materialised({ kind: 'view', id: V.A, artifact: w.draft(V.A, 'Declared A') });
    codes = [await create.push('view', V.A, () => bound(V.A, 'Edited A')), await create.push('view', V.A, () => bound(V.A, 'Declared A'))];
    return { outcome: 'saved' };
  });
  assert.deepEqual(codes, [409, 204], 'the edited body is refused unsent, the pinned draft is sent');
  assert.deepEqual(w.socket, ['Declared A']);
  assert.equal(await bound(V.A, 'Later'), 204, 'the pin ended with its create');
});

// The build's receipted dashboard create (dashboard-reconcile.js createReceipted) pushes through `view(sdk)` handed by
// withDashboardReceiptView, and its SDK is solution-bound when the spec names a solution. Each SDK derived from that view — the
// view itself, its `withTransport` child, its solution-free client, a view of the SDK's own client — still sends the exact create
// as the receipt's: noted dispatch then answer, as the ambient push of the old code did through the same SDK. A create sent through
// the view once its push is over is answered unsent.
test('dashboard create receipt over a view: a create through a solution-bound SDK, and every SDK derived from its view, is the receipt\'s, as the ambient push was', async () => {
  const F = require('../../../../../../plugins/model-apps/scripts/host/managed-feature-contract.js');
  const { transferRequestScope } = require(RS);
  const make = () => {
    const notes = [];
    const socket = [];
    const observer = F.createAttemptSendObserver();
    const send = observer.wrap(async (req) => { socket.push((req.headers || {})['MSCRM.SolutionUniqueName'] || null); return { statusCode: 204, headers: {}, body: '' }; });
    const post = async (url, body, options = {}) => {
      const res = await send(transferRequestScope(options, { method: 'POST', url, headers: { ...(options.headers || {}) }, body: JSON.stringify(body) }));
      return { status: res.statusCode, headers: res.headers, body: undefined };
    };
    const unused = async () => { throw new Error('not used'); };
    const httpClient = { post, get: unused, delete: unused, patch: unused, put: unused, postRaw: unused, patchRaw: unused };
    const sdk = require('../../../../../../plugins/model-apps/scripts/host/maker-sdk.js').createMakerSdk({ workspaceStorage: require('../helpers/bare-sdk.js').nodeMemoryStorage()('/ws'), instanceUrl: 'https://contoso.crm.dynamics.com', httpClient, solutionUniqueName: 'Contoso' });
    const store = { noteDashboardCreateDispatch(token) { notes.push(['dispatch', token]); return { dispatchToken: `d-${token}` }; }, noteDashboardCreateAnswer(token) { notes.push(['answer', token]); } };
    const receipt = (token) => ({ store, token, sendEpoch: 1, rootId: FORM.A, bodySha256: sha('A') });
    return { notes, socket, observer, sdk, receipt };
  };
  const derived = {
    view: (v, sdk) => v(sdk).dataverse,
    child: (v, sdk) => v(sdk).withTransport((t) => t).dataverse,
    unbound: (v, sdk) => v(sdk).dataverse.withoutSolution(),
    client: (v, sdk) => v(sdk.dataverse),
  };
  const w = make();
  let kept = null;
  for (const [kind, of] of Object.entries(derived)) {
    await w.observer.withDashboardReceiptView(w.receipt(kind), async (v) => { kept = of(v, w.sdk); await kept.post('/systemforms', formBody('A')); });
  }
  assert.deepEqual(w.notes, Object.keys(derived).flatMap((k) => [['dispatch', k], ['answer', k]]), 'each create is its receipt\'s');
  assert.deepEqual(w.socket, ['Contoso', 'Contoso', null, 'Contoso']);
  await settled(kept.post('/systemforms', formBody('A')));
  assert.deepEqual([w.socket.length, w.notes.length], [4, 8], 'the receipt ended with its push: a later create through its view is answered unsent, noted nowhere');
  // The old code pushed the same create through the solution-bound SDK itself, inside an ambient receipt, and sent and noted
  // what the view's first create did. That receipt now refuses before its push runs: nothing is sent or noted.
  const old = make();
  assert.throws(() => old.observer.withDashboardCreateReceipt(old.receipt('view'), () => old.sdk.dataverse.post('/systemforms', formBody('A'))), { code: 'RUN_SCOPE_MISSING' });
  assert.deepEqual([old.notes, old.socket], [[], []]);
});

// A workflow write of the build (workflow-drive.js sendOnce) leaves through `view(sdk)` or `view(httpClient)` handed by
// withWorkflowEffectView, and the build's SDK is solution-bound when the spec names a solution. Each SDK derived from that view
// sends the effect's one matching write and has any other refused unsent, as the ambient context of the old code did through
// the same SDK; a write sent through the view once the effect's call is over is answered unsent.
test('workflow effect over a view: a write through a solution-bound SDK, and every SDK derived from its view, is judged in its effect, as the ambient write was', async () => {
  const W = require(LIB('workflow-effect-context'));
  const { createAzHttpClient } = require(LIB('sdk-http-client'));
  const make = () => {
    const socket = [];
    const request = async (req) => { socket.push([req.method, req.url.slice(API.length), (req.headers || {})['MSCRM.SolutionUniqueName'] || null]); return { statusCode: 204, headers: {}, body: '' }; };
    const httpClient = createAzHttpClient('https://contoso.crm.dynamics.com', { getToken: () => 'test-token-0123456789abcdef', request, sleep: async () => {}, workflowEffectGate: W.createWorkflowEffectGate({ store: WORKFLOW_STORE }) });
    const sdk = require('../../../../../../plugins/model-apps/scripts/host/maker-sdk.js').createMakerSdk({ workspaceStorage: require('../helpers/bare-sdk.js').nodeMemoryStorage()('/ws'), instanceUrl: 'https://contoso.crm.dynamics.com', httpClient, solutionUniqueName: 'Contoso' });
    return { socket, httpClient, sdk };
  };
  const derived = {
    view: (v, w) => v(w.sdk).dataverse,
    child: (v, w) => v(w.sdk).withTransport((t) => t).dataverse,
    unbound: (v, w) => v(w.sdk).dataverse.withoutSolution(),
    client: (v, w) => v(w.sdk.dataverse),
    http: (v, w) => v(w.httpClient),
  };
  // The SDK answers the gate's refusal as a connection error; its cause is the gate's.
  const why = (p) => Promise.resolve(p).then(() => 'ok', (e) => { while (e.cause && e.cause.code) e = e.cause; return e.code; });
  const url = (who, c) => (c === 'http' ? `${API}/workflows(${ROW[who]})` : `/workflows(${ROW[who]})`);
  const w = make();
  const verdicts = [];
  let kept = null;
  for (const [kind, of] of Object.entries(derived)) {
    await W.withWorkflowEffectView(effectOf('A'), async (v) => {
      kept = of(v, w);
      verdicts.push(await why(kept.patch(url('B', kind), ACTIVATE)), await why(kept.patch(url('A', kind), ACTIVATE)));
    });
  }
  assert.deepEqual(verdicts, Object.keys(derived).flatMap(() => [W.MISMATCH, 'ok']), 'another row is refused unsent, the effect\'s own write is sent');
  assert.deepEqual(w.socket, [['PATCH', `/workflows(${ROW.A})`, 'Contoso'], ['PATCH', `/workflows(${ROW.A})`, 'Contoso'], ['PATCH', `/workflows(${ROW.A})`, null], ['PATCH', `/workflows(${ROW.A})`, 'Contoso'], ['PATCH', `/workflows(${ROW.A})`, null]]);
  assert.equal(await why(kept.patch(url('A', 'http'), ACTIVATE)), 'RUN_SCOPE_ENDED', 'the effect ended with its call: a later write through its view is answered unsent');
  assert.equal(w.socket.length, 5);
  // The ambient context these verdicts were first held to (the same writes through the solution-bound SDK itself) is gone:
  // opening it refuses before its call runs, and nothing reaches the socket.
  const old = make();
  assert.equal(await settled(Promise.resolve().then(() => W.runWithWorkflowEffect(effectOf('A'), () => old.sdk.dataverse.patch(url('A'), ACTIVATE)))), 'RUN_SCOPE_MISSING');
  assert.deepEqual(old.socket, []);
});

test('configuration write and managed create set over views: a write through a solution-bound SDK, and every SDK derived from their views, is sent once and screened in its set, as the ambient write was', async () => {
  const M = require(LIB('managed-create-transport'));
  const CT = require(LIB('configuration-transport'));
  const { createAzHttpClient } = require(LIB('sdk-http-client'));
  const make = () => {
    const socket = [];
    const request = async (req) => { socket.push([req.method, req.url.slice(API.length), (req.headers || {})['MSCRM.SolutionUniqueName'] || null]); return { statusCode: 503, headers: {}, body: '' }; };
    const gate = M.createDeferredManagedCreateGate();
    gate.bind(SET_STORE);
    const httpClient = createAzHttpClient('https://contoso.crm.dynamics.com', { getToken: () => 'test-token-0123456789abcdef', request, sleep: async () => {}, sendOnce: CT.configurationSendOnce, workflowEffectGate: gate });
    const sdk = require('../../../../../../plugins/model-apps/scripts/host/maker-sdk.js').createMakerSdk({ workspaceStorage: require('../helpers/bare-sdk.js').nodeMemoryStorage()('/ws'), instanceUrl: 'https://contoso.crm.dynamics.com', httpClient, solutionUniqueName: 'Contoso' });
    return { socket, httpClient, sdk };
  };
  const derived = {
    view: (v, w) => v(w.sdk).dataverse,
    child: (v, w) => v(w.sdk).withTransport((t) => t).dataverse,
    unbound: (v, w) => v(w.sdk).dataverse.withoutSolution(),
    client: (v, w) => v(w.sdk.dataverse),
    http: (v, w) => v(w.httpClient),
  };
  const why = (p) => Promise.resolve(p).then(() => 'ok', (e) => { while (e.cause && e.cause.code) e = e.cause; return e.code || e.statusCode || e.status || 'failed'; });
  const url = (c) => (c === 'http' ? `${API}/systemforms` : '/systemforms');
  // Per kind: a PATCH in the send-once scope alone, then a DELETE in a create set with the scope nested either way round
  // (configuration-protected.js completeValueOnce opens the scope outside the set; an artifact push opens it inside).
  const w = make();
  const verdicts = [];
  for (const [kind, of] of Object.entries(derived)) {
    await CT.withConfigurationWriteView(async (c) => { verdicts.push(await why(of(c, w).patch(url(kind), {}))); });
    await M.withManagedCreateSetView(setOf('A'), (m) => CT.withConfigurationWriteView(async (c) => { verdicts.push(await why(of((t) => c(m(t)), w).delete(url(kind)))); }));
    await CT.withConfigurationWriteView((c) => M.withManagedCreateSetView(setOf('B'), async (m) => { verdicts.push(await why(of((t) => m(c(t)), w).delete(url(kind)))); }));
  }
  assert.deepEqual(w.socket, [['PATCH', '/systemforms', 'Contoso'], ['PATCH', '/systemforms', 'Contoso'], ['PATCH', '/systemforms', null], ['PATCH', '/systemforms', 'Contoso'], ['PATCH', '/systemforms', null]], 'each write sent once, no DELETE sent');
  assert.deepEqual(verdicts.filter((v, i) => i % 3 !== 0), Object.keys(derived).flatMap(() => ['refused-A', 'refused-B']), 'each DELETE refused unsent in its own set');
  // The old code: the same requests through the solution-bound SDK itself, inside the ambient scopes, answered 'ok' (sent
  // once), refused-A and refused-B, and sent the one PATCH — the views' answers. Neither ambient enter has anything to carry
  // its scope on any more: the write's refuses before its operation runs, nothing sent.
  const old = make();
  let ran = false;
  assert.throws(() => CT.withConfigurationWrite(async () => { ran = true; await old.sdk.dataverse.patch('/systemforms', {}); }), { code: 'RUN_SCOPE_MISSING' });
  for (const who of ['A', 'B']) {
    assert.throws(() => CT.withConfigurationWrite(() => M.runWithManagedCreateSet(setOf(who), async () => { ran = true; await old.sdk.dataverse.delete('/systemforms'); })), { code: 'RUN_SCOPE_MISSING' });
  }
  assert.deepEqual([verdicts.slice(0, 3), ran, old.socket, w.socket[0]], [['ok', 'refused-A', 'refused-B'], false, [], ['PATCH', '/systemforms', 'Contoso']], 'the views answer as the ambient writes did; the ambient enters send nothing');
  // Without the scope the same PATCH is retried: the view, not the client, made it send once.
  const bare = make();
  await why(bare.sdk.dataverse.patch('/systemforms', {}));
  assert.ok(bare.socket.length > 1);
});

// The theme run of a build and a verify (engine/build/writer/run-notes.js themeRunOf, verify-model-app.js: host/app-theme-reads.js
// ambientThemeRunFor over its `ambientThemeReads` port) opens each theme operation over a theme read view of the guarded SDK,
// which is solution-bound when the spec names a solution. A write through that view, or any SDK derived from it, is sent
// through the guarded client and counted on the operation's scope, as the same write through the SDK itself was inside the
// ambient scope; a nested step reuses the scope; once the operation is over its view sends nothing.
test('theme read over a view: a write through a guarded, solution-bound SDK, and every SDK derived from its view, is counted on the operation\'s scope, as the ambient write was', async () => {
  const themeReads = require('../../../../../../plugins/model-apps/scripts/host/app-theme-reads.js');
  const make = () => {
    const socket = [];
    const raw = Object.fromEntries(['get', 'delete', 'post', 'patch', 'put', 'postRaw', 'patchRaw'].map((m) => [m, async (url, ...rest) => {
      const options = rest[m === 'get' || m === 'delete' ? 0 : 1] || {};
      socket.push([m, url.slice(API.length), (options.headers || {})['MSCRM.SolutionUniqueName'] || null]);
      return { status: 204, headers: {}, body: undefined };
    }]));
    const guarded = themeReads.guardAppThemeReads(raw);
    const sdk = require('../../../../../../plugins/model-apps/scripts/host/maker-sdk.js').createMakerSdk({ workspaceStorage: require('../helpers/bare-sdk.js').nodeMemoryStorage()('/ws'), instanceUrl: 'https://contoso.crm.dynamics.com', httpClient: guarded, solutionUniqueName: 'Contoso' });
    return { socket, sdk: themeReads.markThemeReadGuarded(sdk, guarded) };
  };
  const derived = {
    view: (v) => v.dataverse,
    child: (v) => v.withTransport((t) => t).dataverse,
    unbound: (v) => v.dataverse.withoutSolution(),
  };
  const w = make();
  let kept = null;
  let outer = null;
  const counted = await themeReads.ambientThemeReads.open(w.sdk, { appId: APP }, async (scope, v) => {
    outer = scope;
    assert.notEqual(v, w.sdk, 'the work is handed a view, not the shared SDK');
    assert.equal(themeReads.isThemeReadGuarded(v), true, 'the view keeps the guard');
    for (const of of Object.values(derived)) { kept = of(v); await kept.post('/webresourceset', {}); }
    await themeReads.ambientThemeReads.open(v, { appId: APP }, async (inner, nested) => { assert.equal(inner, scope, 'a nested step is the same scope'); await nested.dataverse.post('/webresourceset', {}); });
    return scope.writes;
  });
  assert.equal(counted, 4, 'each write counted on the operation\'s scope');
  assert.deepEqual(w.socket, [['post', '/webresourceset', 'Contoso'], ['post', '/webresourceset', 'Contoso'], ['post', '/webresourceset', null], ['post', '/webresourceset', 'Contoso']]);
  // The SDK answers the guard's refusal as a connection error; its cause is the guard's.
  const why = (p) => Promise.resolve(p).then(() => 'ok', (e) => { while (e.cause && e.cause.code) e = e.cause; return e.code; });
  assert.equal(await why(kept.post('/webresourceset', {})), 'RUN_SCOPE_ENDED', 'the scope ended with its operation: a later write through its view is refused unsent');
  assert.equal(w.socket.length, 4);
  assert.equal(outer.writes, 4);
  // The base answered the same writes through the solution-bound SDK itself, inside its ambient scope, with the count and the
  // requests asserted above (4; Contoso, Contoso, null, Contoso). That enter now refuses before its work runs, nothing sent.
  const old = make();
  let ran = false;
  assert.equal(await why(Promise.resolve().then(() => themeReads.withThemeReadScope(old.sdk, { appId: APP }, async () => { ran = true; await old.sdk.dataverse.post('/webresourceset', {}); }))), 'RUN_SCOPE_MISSING');
  assert.deepEqual([ran, old.socket], [false, []]);
});

// No ambient carrier is left for any host: no plugin module outside the tests loads node:async_hooks, in any form, or names
// AsyncLocalStorage, so no run's state can follow an await anywhere but on the requests of the view it is handed. The reader is
// the architecture checker's (helpers/architecture.js scanSource: the specifier as a string literal, however it is loaded, and
// the class by name), over every source file (.js, .cjs, .mjs) the ambient-use ratchet reads.
const arch = require('../helpers/architecture.js');
const carrierLines = (src) => { const facts = arch.scanSource(src); return [...facts.asyncHooks, ...facts.asyncLocalStorage]; };
const relOf = (abs) => path.relative(PLUGIN, abs).split(path.sep).join('/');
test('no product module loads node:async_hooks in any form: there is no ambient carrier on any host', () => {
  const sources = ['scripts', 'engine', 'hooks'].flatMap((dir) => arch.listSources(path.join(PLUGIN, dir)));
  // .cjs and .mjs files are read too (architecture-checker.test.js plants one of each); the vendored SDK is not product code.
  assert.ok(sources.length > 100, 'the scan reads the product');
  assert.deepEqual(sources.filter((abs) => carrierLines(fs.readFileSync(abs, 'utf8')).length).map(relOf), []);
  for (const planted of [
    "const { AsyncLocalStorage } = require('node:async_hooks');",
    'const hooks = require(`async_hooks`);',
    "import { AsyncLocalStorage } from 'node:async_hooks';",
    "const hooks = await import('node:async_hooks');",
    "const hooks = process.getBuiltinModule('node:async_hooks');",
    "const hooks = module.require('async_hooks');",
    'const store = new hooks.AsyncLocalStorage();',
  ]) assert.ok(carrierLines(planted).length, planted);
  assert.deepEqual(carrierLines("// require('node:async_hooks')\nconst why = 'see node:async_hooks';"), [], 'a comment or a mention is not a load');
  assert.equal(fs.existsSync(path.join(PLUGIN, 'scripts', 'host', 'ambient-context.js')), false);
});

// Nor does a gate keep a run's scope in a module-level slot, the other way state follows a run without being handed: the seven
// gate modules (engine half and old-path binding), the modules that make the Node adapters a binding hands its gate, and the
// host files that make them for a run, hold no top-level `let` / `var` and no collection that starts empty at top level to be
// filled later — the engine's module-state rule
// (helpers/architecture.js engineFileFindings), read the same way for the scripts/lib and scripts/host files.
const GATE_FILES = [
  'engine/context/configuration-transport.js', 'scripts/host/configuration-transport.js',
  'engine/managed/workflow-effect-context.js', 'scripts/host/workflow-effect-context.js',
  'engine/features/app/app-theme-reads.js', 'scripts/host/app-theme-reads.js',
  'engine/managed/managed-feature-contract.js', 'scripts/host/managed-feature-contract.js',
  'scripts/host/creates-stable-build.js', 'scripts/host/managed-create-transport.js',
  'engine/gates/publication-barrier.js', 'scripts/host/publication-barrier.js', 'scripts/host/publication-pin-screen-ports.js', 'scripts/host/withhold-all-batch-ports.js',
  'engine/build/apply-lease-ports.js', 'engine/build/apply-root-leases.js', 'scripts/host/build-root-leases.js', 'scripts/host/build-write-parts.js', 'scripts/host/engine-build-parts.js',
];
// The one module-level state allowed, and why it is not a run's scope: the theme binding's per-SDK theme run (a WeakMap keyed on
// the SDK object) and the per-client key proof (a WeakSet of client objects). Each is keyed on the object a run was handed, so two
// builds in one process (two SDKs) share nothing, and it holds nothing past that object's life. Its lifetime is pinned by
// app-theme-reads.test.js ("per-base theme runs: …"). Any other slot here, or a new one in this file, fails.
const ALLOWED_SLOTS = { 'scripts/host/app-theme-reads.js': ['ambientRuns', 'provenKeyClients'] };
const moduleSlots = (file, src) => arch.engineFileFindings(src, { file, layer: 'context', resolveTarget: (spec) => spec, inEngine: () => true, sdk: '' })
  .filter((v) => v.rule === 'module-state')
  .map((v) => { const named = /declares `([^`]+)` as an empty collection/.exec(v.message); return named ? named[1] : `${/top-level `(\w+)`/.exec(v.message)[1]}@${v.line}`; });
test('no gate module, binding or gate-making host file keeps a run scope in a module-level slot', () => {
  for (const file of GATE_FILES) {
    assert.deepEqual(moduleSlots(file, fs.readFileSync(path.join(PLUGIN, file), 'utf8')), ALLOWED_SLOTS[file] || [], file);
  }
  // A planted slot fails: a `let` assigned at run entry, or an empty registry filled there.
  assert.deepEqual(moduleSlots('scripts/lib/planted.js', "'use strict';\nlet currentScope = null;\nfunction enter(scope, work) { currentScope = scope; return work(); }\n"), ['let@2']);
  assert.deepEqual(moduleSlots('scripts/host/planted.js', "const activeRuns = new Map();\nconst seen = [];\nconst scopes = new WeakMap();\n"), ['activeRuns', 'seen', 'scopes']);
});

each('requireFacet: a request that carries no scope, a scope without the facet, or the facet null, is refused by name', (realm) => {
  const { scopedClient, facetOf, requireFacet } = REALMS[realm]('configuration-transport').scope;
  assert.throws(() => requireFacet({}, 'workflowEffect'), (e) => e.code === 'RUN_SCOPE_MISSING');
  let options;
  scopedClient({ get: (url, o) => { options = o; } }, { other: 1, workflowEffect: null }).get(API);
  assert.throws(() => requireFacet(options, 'workflowEffect'), (e) => e.code === 'RUN_SCOPE_MISSING', 'a null facet is no authority');
  assert.throws(() => requireFacet(options, 'absent'), (e) => e.code === 'RUN_SCOPE_MISSING');
  assert.equal(facetOf(options, 'other'), 1);
  assert.equal(requireFacet(options, 'other'), 1);
});

// ---- missing authority is a refusal; nothing outlives its operation -----------------------------------------------------
// A scoped request that lacks the authority the operation it runs in holds is refused before it is sent (never judged as
// an ordinary request, never by the ambient value); a write admitted before its operation ended, a later page of a read, a
// handed hook kept past its create, are refused once the operation is over. On a bare host no ambient operation can exist
// (its enter is refused, pinned above), so there only the scoped cases apply; the ambient ones run on Node.
const deferred = () => { let release; const p = new Promise((r) => { release = r; }); return { p, release }; };

each('publication permit: a scoped publish under an ended permit of any barrier is answered unsent; the ambient permit is refused before its publishes run', async (realm) => {
  const R = REALMS[realm]('publication-barrier');
  const barrier = R.lib.createPublicationBarrier();
  barrier.hold('B', [{ type: 'table', table: 'account' }], [], 'B\'s publish is being sent');
  const socket = [];
  const gated = barrier.gateRequest(async (req) => { socket.push(String(req.body).match(/<entity>(\w+)<\/entity>/)[1]); return { statusCode: 204, headers: {}, body: '' }; });
  const { client, wire } = wireClient(R, async (req) => (await gated(req)).statusCode);
  const events = [];
  const permit = (who, table) => ({ token: who, scope: { type: 'table', table }, onDispatch: () => events.push(`dispatch ${who}`), onRefused: () => events.push(`refused ${who}`) });
  const publish = (c) => settled(c.post(`${API}/PublishXml`, publishOf('A')));
  // A permit of another barrier, ended: its publication is over, so nothing is sent under it (the old code screened it as
  // an ordinary publish of an unheld table, and sent it).
  const other = R.lib.createPublicationBarrier().sendPermitFacets(permit('X', 'contact'));
  other.end();
  await publish(view(R, client, other.facets));
  assert.deepEqual([plain(wire).map((r) => r[2]), socket, events], [[409], [], []]);
  // With no ambient permit, a scoped publish with none is an ordinary request: contact is not held, so it is sent.
  await publish(view(R, client, { other: 1 }));
  assert.deepEqual(socket, ['contact']);
  wire.length = 0;
  socket.length = 0;
  // B's ambient permit has no carrier now, on either realm: refused before its publishes run, nothing sent or noted. (On Node the
  // five publishes below once ran inside it and were answered 409, 409, 409, 204, 409 — only A's own sent, with 'dispatch A' and
  // 'refused B'.) Outside it each is what it is anywhere else: an ordinary publish of an unheld table, an ended permit's refusal, or
  // A's own permit.
  const live = R.lib.createPublicationBarrier().sendPermitFacets(permit('Y', 'contact'));
  const mine = barrier.sendPermitFacets(permit('A', 'contact'));
  const five = async () => {
    await publish(view(R, client, {}));
    await publish(view(R, client, { publicationSendPermit: null }));
    await publish(view(R, client, live.facets));
    // A valid permit of this barrier is its own authority: A's publish of contact is sent and recorded as A's.
    await publish(view(R, client, mine.facets));
    await publish(client);
  };
  let ran = false;
  assert.equal(await settled(Promise.resolve().then(() => barrier.withSendPermit(permit('B', 'account'), async () => { ran = true; await five(); }))), 'RUN_SCOPE_MISSING');
  assert.deepEqual([ran, plain(wire).length, socket, events], [false, 0, [], []]);
  await five();
  // Contact is not held and another barrier's live permit is no authority here, so all five are sent; only A's is recorded as A's.
  assert.deepEqual(plain(wire).map((r) => r[2]), [204, 204, 204, 204, 204]);
  assert.deepEqual([socket, events], [['contact', 'contact', 'contact', 'contact', 'contact'], ['dispatch A']]);
});

// The old code also answered unsent a scoped create with no receipt, a null one or another root's sent inside an ambient push
// that held a receipt: the async context told the gate a receipt was in force. A receipt now lives only on its own view, so
// beside a push over that view those creates are what they are anywhere else, ordinary creates, and only the receipt's own is
// held to it (here refused by its store, unsent). The command line never opened an ambient receipt (dashboard-reconcile.js
// pushes over withDashboardReceiptView), so its route is unchanged.
test('dashboard receipt: beside a push over a receipt\'s view, a scoped create with no receipt, a null one, or another root\'s is an ordinary create; the receipt\'s own is held to it', async () => {
  const R = REALMS.node('managed-feature-contract');
  const observer = R.lib.createAttemptSendObserver();
  const socket = [];
  const send = observer.wrap(async (req) => { socket.push(JSON.parse(req.body).formid.slice(0, 1)); return { statusCode: 204, headers: {}, body: '' }; });
  const notes = [];
  const receipt = (who, refuse) => ({ store: {
    noteDashboardCreateDispatch(token) { if (refuse) throw Object.assign(new Error('the epoch moved'), { code: 'EPOCH' }); notes.push(['dispatch', token]); return { dispatchToken: `d-${token}` }; },
    noteDashboardCreateAnswer(token) { notes.push(['answer', token]); },
  }, token: who, sendEpoch: 1, rootId: FORM[who], bodySha256: sha(who) });
  const { client, wire } = wireClient(R, async (req) => (await send(req)).statusCode);
  const post = (c) => settled(c.post(`${API}/systemforms`, formBody('B')));
  const other = observer.dashboardReceiptFacets(receipt('A'));
  const out = await settled(observer.withDashboardReceiptView(receipt('B', true), async (own) => {
    await post(view(R, client, {}));
    await post(view(R, client, { dashboardCreateReceipt: null }));
    await post(view(R, client, other.facets));
    // The receipt's own create, through its view: its dispatch refused by the store.
    await post(own(client));
  }));
  assert.equal(out, 'EPOCH');
  assert.deepEqual([plain(wire).map((r) => r[2]), socket, notes], [[204, 204, 204, 409], ['6', '6', '6'], []]);
  // Outside the push the same scoped create through another root's receipt is an ordinary, unprotected create.
  await post(view(R, client, other.facets));
  assert.deepEqual(socket, ['6', '6', '6', '6']);
});

test('ambient permit and receipt: neither has an ambient form, so no continuation of one exists to send; the scoped counterparts are refused once their operation ends', async () => {
  // An ambient store's value followed every async descendant of its run(), even one released after run() returned or threw: a
  // continuation started inside an ambient permit once sent its publish after the permit ended (answered 204, 'dispatch'). The
  // command line never entered that permit (its publishes ride on the run's view), and the ambient enter now refuses before its
  // publish runs, so no such continuation exists. A run that sends through its own view gets the full rule: its facet ends with
  // its operation.
  const P = REALMS.node('publication-barrier');
  const barrier = P.lib.createPublicationBarrier();
  barrier.hold('A', [{ type: 'table', table: 'contact' }], [], 'A');
  const socket = [];
  const gated = barrier.gateRequest(async () => { socket.push('contact'); return { statusCode: 204, headers: {}, body: '' }; });
  const { client, wire } = wireClient(P, async (req) => (await gated(req)).statusCode);
  const events = [];
  const permit = () => ({ token: 'A', scope: { type: 'table', table: 'contact' }, onDispatch: () => events.push('dispatch') });
  const gate = deferred();
  let later;
  assert.throws(() => barrier.withSendPermit(permit(), async () => { later = gate.p.then(() => settled(client.post(`${API}/PublishXml`, publishOf('A')))); }), { code: 'RUN_SCOPE_MISSING' });
  gate.release();
  assert.deepEqual([later, socket, events], [undefined, [], []]);
  const scoped = barrier.sendPermitFacets(permit());
  const kept = view(P, client, scoped.facets);
  await P.gates.runScoped(scoped, async () => {});
  await settled(kept.post(`${API}/PublishXml`, publishOf('A')));
  assert.deepEqual([plain(wire).map((r) => r[2]), socket, events], [[409], [], []]);

  const F = REALMS.node('managed-feature-contract');
  const observer = F.lib.createAttemptSendObserver();
  const sent = [];
  const send = observer.wrap(async () => { sent.push('create'); return { statusCode: 204, headers: {}, body: '' }; });
  const notes = [];
  const receipt = { store: { noteDashboardCreateDispatch() { notes.push('dispatch'); return { dispatchToken: 'd' }; }, noteDashboardCreateAnswer() { notes.push('answer'); } }, token: 'A', sendEpoch: 1, rootId: FORM.A, bodySha256: sha('A') };
  const r = wireClient(F, async (req) => (await send(req)).statusCode);
  // The receipt has no ambient form left: opened around a push with no view it refuses before the push runs, so no
  // continuation of it exists to send. Its scoped counterpart is refused once its operation ends.
  let ran = false;
  assert.throws(() => observer.withDashboardCreateReceipt(receipt, async () => { ran = true; }), { code: 'RUN_SCOPE_MISSING' });
  assert.equal(ran, false);
  const own = observer.dashboardReceiptFacets(receipt);
  const v = view(F, r.client, own.facets);
  assert.equal(await settled(throwing(F, own, () => Promise.resolve())), 'BOOM');
  await settled(v.post(`${API}/systemforms`, formBody('A')));
  assert.deepEqual([plain(r.wire).map((x) => x[2]), sent, notes], [[409], [], []]);
});

each('stable create: a handed push kept past its create, ended by value or by throw, is refused before its callback runs', async (realm) => {
  const w = stableWorld(realm);
  for (const ending of ['value', 'throw']) {
    let kept;
    const inside = [];
    const out = await settled(w.stable.port.runScoped({ kind: 'view', key: 'A' }, async (ids, own) => {
      kept = own;
      await own.materialised({ kind: 'view', id: V.A, artifact: w.draft(V.A, 'Declared') });
      inside.push(await own.push('view', V.A, () => w.push(V.A, 'Edited')));
      if (ending === 'throw') throw Object.assign(new Error('boom'), { code: 'BOOM' });
    }));
    assert.equal(out, ending === 'throw' ? 'BOOM' : 'ok');
    assert.deepEqual(inside, [409], 'inside its create the pin refuses another body');
    const before = w.socket.length;
    let called = false;
    assert.equal(await settled(kept.push('view', V.A, () => { called = true; return w.push(V.A, 'Edited'); })), 'RUN_SCOPE_ENDED');
    assert.deepEqual([called, w.socket.length], [false, before]);
  }
});

each('workflow effect: a scoped write admitted before its operation ended, held at its dispatch mark across the end, is not sent', async (realm) => {
  const R = REALMS[realm]('workflow-effect-context');
  const W = R.lib;
  let mark;
  let reached;
  const store = Object.freeze({ ...WORKFLOW_STORE, markEffectDispatching() { reached(); mark = deferred(); return mark.p; } });
  const gate = W.createWorkflowEffectGate({ store });
  const socket = [];
  // As engine/transport/http-client.js sends: screen, wait for the handle's dispatch mark, then the transport.
  const { client } = wireClient(R, async (req) => {
    const handle = gate.screen(req);
    const marked = handle ? handle.dispatching() : null;
    if (marked) await marked;
    socket.push(req.url);
    return handle ? 'held' : 'plain';
  });
  const patch = (c) => settled(c.patch(`${API}/workflows(${ROW.A})`, ACTIVATE));
  for (const ending of ['value', 'throw']) {
    const run = W.workflowEffectFacets(effectOf('A'));
    const v = view(R, client, run.facets);
    let inflight;
    const atMark = new Promise((r) => { reached = r; });
    const work = async () => { inflight = patch(v); await atMark; if (ending === 'throw') throw Object.assign(new Error('boom'), { code: 'BOOM' }); };
    assert.equal(await settled(R.gates.runScoped(run, work)), ending === 'throw' ? 'BOOM' : 'ok');
    mark.release();
    assert.equal(await inflight, 'RUN_SCOPE_ENDED');
    assert.deepEqual(socket, []);
  }
});

each('theme reads: a read in flight when its scope ends sends no later page and counts nothing more; a nested view borrows its parent\'s scope', async (realm) => {
  const R = REALMS[realm]('app-theme-reads');
  const T = R.lib;
  const PAGE = `${API}/appsettings?$select=${encodeURIComponent('appsettingid,value,_settingdefinitionid_value')}&$filter=${encodeURIComponent(`_parentappmoduleid_value eq ${APP} and (_settingdefinitionid_value eq 22222222-2222-4222-8222-222222222222)`)}`;
  const link = (n) => `${API}/appsettings?$skiptoken=${n}`;
  const log = [];
  const held = new Map();
  const ok = (value, next) => ({ status: 200, headers: {}, body: next ? { value, '@odata.nextLink': next } : { value } });
  const answers = { [PAGE]: ok([], link(2)), [link(2)]: ok([], link(3)), [link(3)]: ok([]) };
  const client = {
    async get(at) { log.push(at); const h = held.get(at); if (h) await h.p; return answers[at]; },
    async post(at) { log.push(at); return { status: 204, headers: {}, body: null }; },
  };
  const guard = T.guardAppThemeReads(client);
  const sdk = T.markThemeReadGuarded({ withTransport: (wrap) => ({ client: wrap(guard) }) }, guard);
  for (const [stop, sent, reads] of [[PAGE, [PAGE], 0], [link(2), [PAGE, link(2)], 1]]) {
    log.length = 0;
    held.clear();
    held.set(stop, deferred());
    const run = T.themeReadFacets(sdk, { appId: APP });
    let inflight;
    await R.gates.runScoped(run, async () => { inflight = settled(view(R, guard, run.facets).get(PAGE)); await Promise.resolve(); });
    held.get(stop).release();
    assert.equal(await inflight, 'RUN_SCOPE_ENDED');
    assert.deepEqual([log, run.scope.reads], [sent, reads]);
  }

  // themeReadView asked again on a run's own view borrows that view's scope; it has no lifetime of its own to outlive it.
  const made = T.themeReadView(sdk, { appId: APP });
  const nested = T.themeReadView(made.sdk, { appId: APP });
  assert.equal(nested.scope, made.scope);
  await nested.sdk.client.post(`${API}/nested`, {});
  assert.equal(made.scope.writes, 1);
  nested.end();
  assert.equal(Object.keys(await settled(nested.sdk.client.post(`${API}/still`, {}))).length > 0, true);
  made.end();
  assert.equal(await settled(nested.sdk.client.post(`${API}/after`, {})), 'RUN_SCOPE_ENDED');
  assert.throws(() => T.themeReadView(made.sdk, { appId: APP }), (e) => e.code === 'RUN_SCOPE_ENDED');
  assert.equal(made.scope.writes, 2);

  // No realm keeps an ambient scope to leave a read in flight in. (The base, on Node, judged such a read to its end: 3 pages
  // sent, 1 read counted.) The enter refuses before its work runs, and an unscoped read is the client's own: one page, unjudged.
  log.length = 0;
  let ran = false;
  assert.equal(await settled(Promise.resolve().then(() => T.withThemeReadScope(sdk, { appId: APP }, () => { ran = true; }))), 'RUN_SCOPE_MISSING');
  assert.equal(ran, false);
  assert.equal(await settled(guard.get(PAGE)), 'ok');
  assert.deepEqual(log, [PAGE]);
});

// ---- a protected operation's descendants keep its authority ------------------------------------------------------------
// A child view of a run's view (or a request it sends with options of its own scope) that names one of the run's facets null,
// false or undefined does not drop it: the request is still judged by the run's facet, never as ordinary traffic. A child may
// still name another facet object (a nested operation, as a nested ambient run did), which each gate checks as its own.
each('a child of a protected view, or a request it sends, naming the run\'s facet null, false or undefined, is still judged by the run\'s facet', async (realm) => {
  {
    const R = REALMS[realm]('configuration-transport');
    const { client, wire } = wireClient(R, (req) => R.lib.configurationSendOnce(req.method, req.url, req.scope));
    const parent = view(R, client, R.lib.configurationWriteFacets().facets);
    for (const none of [null, false, undefined]) await view(R, parent, { configurationWrite: none }).post(`${API}/child`, {});
    await parent.post(`${API}/own`, {}, R.scope.withRequestScope({}, { configurationWrite: null }));
    assert.deepEqual(plain(wire).map((r) => r[2]), [true, true, true, true], 'configuration write');
  }
  {
    const R = REALMS[realm]('workflow-effect-context');
    const gate = R.lib.createWorkflowEffectGate({ store: WORKFLOW_STORE });
    const { client, wire } = wireClient(R, (req) => (gate.screen(req) ? 'held' : 'plain'));
    const parent = view(R, client, R.lib.workflowEffectFacets(effectOf('A')).facets);
    await settled(view(R, parent, { workflowEffect: null }).patch(`${API}/workflows(${ROW.A})`, ACTIVATE));
    await settled(parent.patch(`${API}/workflows(${ROW.A})`, ACTIVATE, R.scope.withRequestScope({}, { workflowEffect: false })));
    assert.deepEqual(plain(wire).map((r) => r[2]), ['held', 'refused managed-workflow-effect-mismatch'], 'workflow effect: its one send, then refused as a second');
  }
  {
    const R = REALMS[realm]('app-theme-reads');
    const T = R.lib;
    const guard = T.guardAppThemeReads(wireClient(R, () => 'sent').client);
    const run = T.themeReadFacets(T.markThemeReadGuarded({}, guard), { appId: APP });
    const parent = view(R, guard, run.facets);
    await view(R, parent, { appThemeReadScope: null }).post(`${API}/child`, {});
    await parent.post(`${API}/own`, {}, R.scope.withRequestScope({}, { appThemeReadScope: undefined }));
    assert.equal(run.scope.writes, 2, 'theme reads: both counted on the run\'s scope');
  }
  {
    const R = REALMS[realm]('managed-create-transport');
    const gate = R.lib.createDeferredManagedCreateGate();
    gate.bind(SET_STORE);
    const { client, wire } = wireClient(R, (req) => (gate.screen(req) ? 'held' : 'plain'));
    const run = R.lib.managedCreateSetFacets(setOf('A'));
    const parent = view(R, client, run.facets);
    await settled(view(R, parent, { managedCreateSet: null }).delete(`${API}/child`));
    await settled(parent.delete(`${API}/own`, R.scope.withRequestScope({}, { managedCreateSet: 0 })));
    assert.deepEqual(plain(wire).map((r) => r[2]), ['refused refused-A', 'refused managed-create-request-mismatch'], 'managed create set');
    assert.equal(run.end().localError.code, 'refused-A');
  }
  {
    const R = REALMS[realm]('managed-feature-contract');
    const observer = R.lib.createAttemptSendObserver();
    const sent = [];
    const send = observer.wrap(async () => { sent.push('create'); return { statusCode: 204, headers: {}, body: '' }; });
    const notes = [];
    const store = { noteDashboardCreateDispatch(t) { notes.push(`dispatch ${t}`); return { dispatchToken: 'd' }; }, noteDashboardCreateAnswer(t) { notes.push(`answer ${t}`); } };
    const { client } = wireClient(R, async (req) => (await send(req)).statusCode);
    const run = observer.dashboardReceiptFacets({ store, token: 'A', sendEpoch: 1, rootId: FORM.A, bodySha256: sha('A') });
    await view(R, view(R, client, run.facets), { dashboardCreateReceipt: null }).post(`${API}/systemforms`, formBody('A'));
    assert.deepEqual([sent, notes], [['create'], ['dispatch A', 'answer A']], 'dashboard receipt: the create is noted on the run\'s receipt');
  }
  {
    const R = REALMS[realm]('publication-barrier');
    const barrier = R.lib.createPublicationBarrier();
    barrier.hold('A', [{ type: 'table', table: 'contact' }], [], 'A\'s publish is being sent');
    const socket = [];
    const gated = barrier.gateRequest(async () => { socket.push('contact'); return { statusCode: 204, headers: {}, body: '' }; });
    const { client } = wireClient(R, async (req) => (await gated(req)).statusCode);
    const events = [];
    const run = barrier.sendPermitFacets({ token: 'A', scope: { type: 'table', table: 'contact' }, onDispatch: () => events.push('dispatch') });
    await settled(view(R, view(R, client, run.facets), { publicationSendPermit: null }).post(`${API}/PublishXml`, publishOf('A')));
    assert.deepEqual([socket, events], [['contact'], ['dispatch']], 'publication permit: sent under the run\'s permit, not withheld as an ordinary publish');
  }
});

// ---- liveness at the dispatch boundary -----------------------------------------------------------------------------------
// A scoped write admitted while its operation was live, and still waiting at its dispatch mark, must not be handed to the
// transport once the operation has ended — whenever the end falls: before the mark's own check, or after it and before the
// client's next step. The client sends as engine/transport/http-client.js does, with the send hooks it uses
// (engine/transport/send-hooks.js): wait for the joined mark, check the handle once more in the same turn, hand over. The run
// is ended after `n` further turns of the job queue, for every `n` until the request leaves while live; it is never handed
// over after the end. Node also runs the plugin's real client (host/sdk-http-client.js) over the same schedule.
const SEND_HOOKS = path.join(PLUGIN, 'engine', 'transport', 'send-hooks.js');
const yieldTurns = async (n) => { for (let i = 0; i < n; i += 1) await Promise.resolve(); };
async function sweepEnd(attempt) {
  const seen = [];
  for (let n = 0; n < 60 && !seen.includes('sent live'); n += 1) seen.push(await attempt(n));
  return seen;
}
function boundaryClient(R, SH, screen) {
  let over = false;
  const handed = [];
  const { client } = wireClient(R, async (req) => {
    const handle = screen(req);
    const marked = SH.dispatching(handle);
    if (marked) await marked;
    SH.leaving(handle);
    handed.push(over ? 'sent after end' : 'sent live');
    return 'sent';
  });
  return { client, handed, end: () => { over = true; } };
}

each('workflow effect and managed create set: a scoped write waiting at its dispatch mark is never handed to the transport after its operation ended', async (realm) => {
  const cases = {
    'workflow effect': () => {
      const R = REALMS[realm]('workflow-effect-context', [SEND_HOOKS]);
      let mark;
      let reached;
      const store = Object.freeze({ ...WORKFLOW_STORE, markEffectDispatching() { mark = deferred(); reached(); return mark.p; } });
      const gate = R.lib.createWorkflowEffectGate({ store });
      const run = R.lib.workflowEffectFacets(effectOf('A'));
      const b = boundaryClient(R, R.load(SEND_HOOKS), (req) => gate.screen(req));
      const atMark = new Promise((r) => { reached = r; });
      return { R, run, b, atMark, release: () => mark.release(), send: (v) => v.patch(`${API}/workflows(${ROW.A})`, ACTIVATE) };
    },
    'managed create set': () => {
      const R = REALMS[realm]('managed-create-transport', [SEND_HOOKS]);
      let mark;
      let reached;
      const claim = { screen: (req) => (req.method === 'GET' ? null : { dispatching() { mark = deferred(); reached(); return mark.p; }, answered() {} }) };
      const gate = R.lib.composeWriteGates(claim);
      const run = R.lib.managedCreateSetFacets(setOf('A'));
      const b = boundaryClient(R, R.load(SEND_HOOKS), (req) => gate.screen(req));
      const atMark = new Promise((r) => { reached = r; });
      return { R, run, b, atMark, release: () => mark.release(), send: (v) => v.post(`${API}/rows`, {}) };
    },
  };
  for (const [name, make] of Object.entries(cases)) {
    const seen = await sweepEnd(async (n) => {
      const w = make();
      const inflight = settled(w.send(view(w.R, w.b.client, w.run.facets)));
      await w.atMark;
      w.release();
      await yieldTurns(n);
      w.run.end();
      w.b.end();
      const out = await inflight;
      return w.b.handed.length ? w.b.handed[0] : out;
    });
    assert.ok(!seen.includes('sent after end'), `${name}: handed over after its operation ended at turn ${seen.indexOf('sent after end')}`);
    assert.ok(seen.includes('RUN_SCOPE_ENDED') && seen.includes('sent live'), `${name}: the sweep spans the window (${seen.join(', ')})`);
  }
});

test('workflow effect: the plugin\'s HTTP client never hands a scoped write to its socket after the operation ended at its dispatch mark', async () => {
  const W = require(LIB('workflow-effect-context'));
  const { createAzHttpClient } = require(LIB('sdk-http-client'));
  const RS_NODE = require(RS);
  const seen = await sweepEnd(async (n) => {
    let mark;
    let reached;
    const atMark = new Promise((r) => { reached = r; });
    const store = Object.freeze({ ...WORKFLOW_STORE, markEffectDispatching() { mark = deferred(); reached(); return mark.p; } });
    let over = false;
    const handed = [];
    const request = async () => { handed.push(over ? 'sent after end' : 'sent live'); return { statusCode: 204, headers: {}, body: '' }; };
    const client = createAzHttpClient('https://contoso.crm.dynamics.com', { getToken: () => 'test-token-0123456789abcdef', request, sleep: async () => {}, workflowEffectGate: W.createWorkflowEffectGate({ store }) });
    const run = W.workflowEffectFacets(effectOf('A'));
    const inflight = settled(RS_NODE.scopedClient(client, run.facets).patch(`${API}/workflows(${ROW.A})`, ACTIVATE));
    await atMark;
    mark.release();
    await yieldTurns(n);
    run.end();
    over = true;
    const out = await inflight;
    return handed.length ? handed[0] : out;
  });
  assert.ok(!seen.includes('sent after end'), `handed over after its operation ended at turn ${seen.indexOf('sent after end')}`);
  assert.ok(seen.includes('RUN_SCOPE_ENDED') && seen.includes('sent live'), `the sweep spans the window (${seen.join(', ')})`);
});

each('stable create: a push admitted while its create was live and still pending when the create ended never sends its create afterwards', async (realm) => {
  const w = stableWorld(realm);
  for (const ending of ['value', 'throw']) {
    const held = deferred();
    let pending;
    const out = await settled(w.stable.port.runScoped({ kind: 'view', key: 'A' }, async (ids, own) => {
      await own.materialised({ kind: 'view', id: V.A, artifact: w.draft(V.A, 'Declared') });
      pending = own.push('view', V.A, async () => { await held.p; return w.push(V.A, 'Declared'); });
      if (ending === 'throw') throw Object.assign(new Error('boom'), { code: 'BOOM' });
    }));
    assert.equal(out, ending === 'throw' ? 'BOOM' : 'ok');
    const before = w.socket.length;
    held.release();
    assert.equal(await pending, 409, 'the late delivery is answered unsent');
    assert.equal(w.socket.length, before);
    assert.equal(await w.push(V.A, 'Later'), 204, 'once the late push settled, the row is free again');
  }
});

// Two admitted pushes may share one completion (work a batch coordinator joins): each admitted row is fenced on its own.
each('stable create: two admitted pushes that share one pending completion are each fenced when their create ends', async (realm) => {
  const w = stableWorld(realm);
  for (const ending of ['value', 'throw']) {
    const held = deferred();
    let shared;
    const out = await settled(w.stable.port.runScoped({ kind: 'view', key: 'AB' }, async (ids, own) => {
      await own.materialised({ kind: 'view', id: V.A, artifact: w.draft(V.A, 'Declared A') });
      await own.materialised({ kind: 'view', id: V.B, artifact: w.draft(V.B, 'Declared B') });
      shared = (async () => { await held.p; return [await w.push(V.A, 'Declared A'), await w.push(V.B, 'Declared B')]; })();
      own.push('view', V.A, () => shared);
      own.push('view', V.B, () => shared);
      if (ending === 'throw') throw Object.assign(new Error('boom'), { code: 'BOOM' });
    }));
    assert.equal(out, ending === 'throw' ? 'BOOM' : 'ok');
    const before = w.socket.length;
    held.release();
    assert.deepEqual(await shared, [409, 409], `${ending}: neither row's late create is sent`);
    assert.equal(w.socket.length, before);
    assert.deepEqual([await w.push(V.A, 'Later'), await w.push(V.B, 'Later')], [204, 204], 'once the shared push settled, both rows are free again');
  }
});

// A view made over a SOLUTION-BOUND SDK's client (as the plain dashboard publish makes over `provision.dataverse`, which is the
// solution-bound SDK when no provision SDK is handed in: build-writer/call-inputs.js) is ABOVE the SDK's entry, which copies a
// request's options to add a header: the solution header on a write, `Consistency: Strong` on a metadata read, the batch's
// boundary (engine/transport/sdk-facade.js). Each copy keeps the request's scope, so the transport sees the run's facets and
// the header; a copy that dropped it would send the request as ordinary traffic, and its gate would withhold or misjudge it.
// Every SDK derived from one is the same: a child view, a view of `withoutSolution()`, and a `withTransport` view below it.
const SDK_REALMS = {
  node: () => ({ create: require('../../../../../../plugins/model-apps/scripts/host/maker-sdk.js').createMakerSdk, storage: require('../helpers/bare-sdk.js').nodeMemoryStorage(), scope: require(RS) }),
  bare: () => {
    const { realm, sdk, memoryStorage } = require('../helpers/bare-sdk.js').bareSdkRealm();
    return { create: sdk.createMakerSdk, storage: memoryStorage, scope: realm.require('engine/context/request-scope.js') };
  },
};
for (const realm of Object.keys(SDK_REALMS)) {
  test(`a solution-bound SDK keeps a request's scope through each copy of its options, for every SDK derived from it (${realm})`, async () => {
    const R = SDK_REALMS[realm]();
    const seen = [];
    const at = { get: 1, delete: 1, post: 2, patch: 2, put: 2, postRaw: 2, patchRaw: 2 };
    const httpClient = Object.fromEntries(Object.keys(at).map((m) => [m, async (url, ...rest) => {
      const options = rest[at[m] - 1] || {};
      const headers = options.headers || {};
      seen.push([m, url.slice(API.length), plain(R.scope.scopeOf(options)), headers['MSCRM.SolutionUniqueName'] || headers.Consistency || headers['Content-Type'] || null]);
      return { status: 204, headers: {}, body: undefined };
    }]));
    const sdk = R.create({ workspaceStorage: R.storage('/ws'), instanceUrl: 'https://contoso.crm.dynamics.com', httpClient, solutionUniqueName: 'Contoso' });
    const A = { permit: 'A' };
    const view = R.scope.scopedClient(sdk.dataverse, A);
    await view.post('/PublishXml', {});
    await view.patch('/systemforms(1)', {});
    await view.put('/systemforms(1)/name', {});
    await view.patchRaw('/annotations(1)/documentbody', 'x');
    await view.delete('/systemforms(1)');
    await view.get('/EntityDefinitions');
    await sdk.dataverse.getAbsolute(`${API}/EntityDefinitions`, R.scope.withRequestScope({}, A));
    await sdk.dataverse.postBatch('--b--', 'b', R.scope.withRequestScope({}, A));
    await R.scope.scopedClient(view, { receipt: 'B' }).post('/PublishXml', {});
    await R.scope.scopedClient(sdk.dataverse.withoutSolution(), A).post('/PublishXml', {});
    await sdk.withTransport((t) => R.scope.scopedClient(t, A)).dataverse.post('/PublishXml', {});
    assert.deepEqual(seen, [
      ['post', '/PublishXml', A, 'Contoso'],
      ['patch', '/systemforms(1)', A, 'Contoso'],
      ['put', '/systemforms(1)/name', A, 'Contoso'],
      ['patchRaw', '/annotations(1)/documentbody', A, 'Contoso'],
      ['delete', '/systemforms(1)', A, 'Contoso'],
      ['get', '/EntityDefinitions', A, 'Strong'],
      ['get', '/EntityDefinitions', A, 'Strong'],
      ['postRaw', '/$batch', A, 'multipart/mixed;boundary=b'],
      ['post', '/PublishXml', { permit: 'A', receipt: 'B' }, 'Contoso'],
      ['post', '/PublishXml', A, null],
      ['post', '/PublishXml', A, 'Contoso'],
    ]);
  });
}

// The view a managed publish sends through (engine/context/run-scope-gates.js scopedView, handed by publishManagedScope): over a
// guarded SDK it is that SDK's child over a scoped transport, and it keeps the theme read guard's mark (it sends through
// the same guarded client), so a theme operation handed it still accepts it — the view never bypasses the guard. Every SDK
// derived from the view (its `withTransport` child, its solution-free client) keeps the view's facets, over a solution-bound SDK too.
test('scopedView: a view of a guarded, solution-bound SDK keeps the theme read guard, and every SDK derived from it keeps its facets', async () => {
  const { scopedView } = require('../../../../../../plugins/model-apps/engine/context/run-scope-gates.js');
  const themeReads = require('../../../../../../plugins/model-apps/scripts/host/app-theme-reads.js');
  const { scopeOf, scopedClient } = require(RS);
  const seen = [];
  const raw = Object.fromEntries(['get', 'delete', 'post', 'patch', 'put', 'postRaw', 'patchRaw'].map((m) => [m, async (url, ...rest) => {
    const options = rest[m === 'get' || m === 'delete' ? 0 : 1] || {};
    seen.push([m, url.slice(API.length), plain(scopeOf(options)), (options.headers || {})['MSCRM.SolutionUniqueName'] || null]);
    return { status: 204, headers: {}, body: undefined };
  }]));
  const guarded = themeReads.guardAppThemeReads(raw);
  const make = (httpClient, extra = {}) => require('../../../../../../plugins/model-apps/scripts/host/maker-sdk.js').createMakerSdk({ workspaceStorage: require('../helpers/bare-sdk.js').nodeMemoryStorage()('/ws'), instanceUrl: 'https://contoso.crm.dynamics.com', httpClient, ...extra });
  const sdk = themeReads.markThemeReadGuarded(make(guarded, { solutionUniqueName: 'Contoso' }), guarded);
  const A = { permit: 'A' };
  const view = scopedView(sdk, A);
  assert.equal(themeReads.isThemeReadGuarded(view), true, 'the view keeps the guard');
  assert.equal(themeReads.isThemeReadGuarded(scopedView(themeReads.markThemeReadGuarded(make(guarded), guarded), A)), true, 'unbound too');
  assert.equal(themeReads.isThemeReadGuarded(scopedView(make(raw), A)), false, 'and grants none');
  await view.dataverse.post('/PublishXml', {});
  await view.withTransport((t) => scopedClient(t, { receipt: 'B' })).dataverse.post('/PublishXml', {});
  await view.dataverse.withoutSolution().post('/PublishXml', {});
  await scopedView(sdk.dataverse, A).post('/PublishXml', {});
  assert.deepEqual(seen, [
    ['post', '/PublishXml', A, 'Contoso'],
    ['post', '/PublishXml', { permit: 'A', receipt: 'B' }, 'Contoso'],
    ['post', '/PublishXml', A, null],
    ['post', '/PublishXml', A, 'Contoso'],
  ]);
});

// ---- a view does not outlive its callback; nested views compose -----------------------------------------------------------
// The plugin's HTTP client (engine/transport/http-client.js, loaded in the realm beside the gate so it reads the same scope
// stamps) asks a request's scope on EVERY attempt, in the turn it hands it to the socket (send-hooks.js `leaving`): a fenced
// facet (a theme read scope, a configuration write run) whose operation has ended stops it unsent. Each socket answers from
// `answers` in turn; `sleep` resolves at once, or (`hold`) waits until the test releases it, so a retry can be scheduled inside
// an operation and dispatched after.
const HTTP = path.join(PLUGIN, 'engine', 'transport', 'http-client.js');
const { nodeUrlFacts } = require('../../../engine/tests/helpers/node-url-facts.js');
function realmClient(R, answers, { hold = false } = {}) {
  const sent = [];
  const sleeps = [];
  const client = R.load(HTTP).createHttpClient('https://contoso.crm.dynamics.com', {
    request: async (o) => { sent.push(`${o.method} ${o.url.slice(API.length)}`); return answers.shift(); },
    getToken: () => 'test-token-0123456789abcdef',
    now: () => 0,
    random: () => 0.5,
    sleep: () => { if (!hold) return Promise.resolve(); const d = deferred(); sleeps.push(d); return d.p; },
    parseDate: (text) => Date.parse(text),
    dataverseOrigin: (text) => (text === 'https://contoso.crm.dynamics.com' ? text : null),
    url: { parse: (text) => nodeUrlFacts(text) },
  });
  return { client, sent, sleeps };
}
const answer = (statusCode, body = '') => ({ statusCode, headers: {}, body });
const untilSleep = async (sleeps) => { for (let i = 0; i < 200 && !sleeps.length; i += 1) await Promise.resolve(); assert.equal(sleeps.length, 1, 'the retry is scheduled'); };
const sdkOver = (c) => ({ client: c, withTransport: (wrap) => sdkOver(wrap(c)) });

each('theme read: a retry the client scheduled inside the operation is not sent after the operation ended, by value or by throw', async (realm) => {
  const R = REALMS[realm]('app-theme-reads', [HTTP, SEND_HOOKS]);
  const T = R.lib;
  for (const ending of ['value', 'throw']) {
    const { client, sent, sleeps } = realmClient(R, [answer(503), answer(200, '{"value":[]}')], { hold: true });
    const guard = T.guardAppThemeReads(client);
    const sdk = T.markThemeReadGuarded(sdkOver(guard), guard);
    const run = T.themeReadFacets(sdk, { appId: APP });
    let inflight;
    const work = async () => { inflight = settled(view(R, guard, run.facets).get(`${API}/accounts`)); await untilSleep(sleeps); };
    assert.equal(await settled(ending === 'value' ? R.gates.runScoped(run, work) : throwing(R, run, work)), ending === 'value' ? 'ok' : 'BOOM');
    sleeps[0].release();
    // Before the fence the retry left after the operation (`ok`, two sends): the scope counted nothing of it.
    assert.deepEqual([await inflight, sent], ['RUN_SCOPE_ENDED', ['GET /accounts']], ending);
  }
});

each('configuration write: a view kept past its operation, by value, by a settled promise or by throw, sends nothing more', async (realm) => {
  const R = REALMS[realm]('configuration-transport', [HTTP, SEND_HOOKS]);
  const CT = R.lib;
  for (const ending of ['value', 'promise', 'throw']) {
    // The write sent inside is answered 204; the one a kept view would send after is answered 503, so a retry would show as a second send.
    const { client, sent } = realmClient(R, ending === 'promise' ? [answer(204), answer(503)] : [answer(503), answer(204)]);
    let kept;
    const take = (v) => { kept = v(client); };
    if (ending === 'value') assert.equal(CT.withConfigurationWriteView((v) => { take(v); return 'done'; }), 'done');
    if (ending === 'promise') assert.equal(await CT.withConfigurationWriteView(async (v) => { take(v); await kept.post(`${API}/inside`, {}); return 'done'; }), 'done');
    if (ending === 'throw') assert.throws(() => CT.withConfigurationWriteView((v) => { take(v); throw Object.assign(new Error('boom'), { code: 'BOOM' }); }), (e) => e.code === 'BOOM');
    const inside = ending === 'promise' ? ['POST /inside'] : [];
    // Before the lifetime the kept view still sent its write after the operation (this client, with no send-once hook, resent it after the 503).
    assert.deepEqual([await settled(kept.patch(`${API}/accounts(1)`, {})), sent], ['RUN_SCOPE_ENDED', inside], ending);
  }
  // A promise the operation answers settles the promise the caller is handed, and the view ends before the caller's continuation runs.
  const { client, sent } = realmClient(R, [answer(204)]);
  let kept;
  const handed = CT.withConfigurationWriteView((v) => { kept = v(client); return Promise.resolve('done'); });
  assert.equal(await handed, 'done');
  assert.deepEqual([await settled(kept.post(`${API}/late`, {})), sent], ['RUN_SCOPE_ENDED', []]);
});

// The callback may answer a thenable that is not a native promise. Its lifetime is that of the thenable's settlement, read
// with promise semantics: a `then` that throws (as a getter or when called) ends the view and reaches the caller as the
// error, and a thenable that settles later keeps the view live until it does, then hands its value on.
each('configuration write: a callback answering a foreign thenable ends the view when it settles or throws, never before', async (realm) => {
  const R = REALMS[realm]('configuration-transport', [HTTP, SEND_HOOKS]);
  const CT = R.lib;
  const call = (f) => { try { return settled(f()); } catch (e) { return settled(Promise.reject(e)); } };
  const boom = () => Object.assign(new Error('boom'), { code: 'BOOM' });
  for (const shape of ['getter', 'method', 'rejects']) {
    const { client, sent } = realmClient(R, [answer(503), answer(204)]);
    let kept;
    const thenable = {
      getter: () => ({ get then() { throw boom(); } }),
      method: () => ({ then() { throw boom(); } }),
      rejects: () => ({ then(ok, fail) { Promise.resolve().then(() => fail(boom())); } }),
    }[shape];
    assert.equal(await call(() => CT.withConfigurationWriteView((v) => { kept = v(client); return thenable(); })), 'BOOM', shape);
    // Before, a throwing `then` left the view live: the kept view's PATCH went out (204, one send).
    assert.deepEqual([await settled(kept.patch(`${API}/accounts(1)`, {})), sent], ['RUN_SCOPE_ENDED', []], shape);
  }
  // A deferred thenable whose `then` returns nothing: the caller waits for its value, and the view stays live until then.
  const { client, sent } = realmClient(R, [answer(204), answer(204)]);
  let kept;
  let settle;
  const handed = CT.withConfigurationWriteView((v) => { kept = v(client); return { then(ok) { settle = () => ok(7); } }; });
  let value = 'pending';
  Promise.resolve(handed).then((v) => { value = v; });
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
  // Before, the caller was handed `undefined` here, ahead of the thenable's settlement.
  assert.equal(value, 'pending');
  assert.equal(await settled(kept.post(`${API}/while-live`, {})), 'ok');
  settle();
  assert.equal(await handed, 7);
  assert.deepEqual([await settled(kept.post(`${API}/late`, {})), sent], ['RUN_SCOPE_ENDED', ['POST /while-live']]);
  // What a thenable's `then` returns is not its result (promise semantics never read it): one that returns a thenable that rejects
  // still settles only through the functions it was handed. Before, the returned object was adopted: the caller's promise rejected
  // with its error ahead of the settlement, and the view ended while the operation was still running.
  {
    const { client, sent } = realmClient(R, [answer(204), answer(204)]);
    let kept;
    let finish;
    const handed = CT.withConfigurationWriteView((v) => {
      kept = v(client);
      return { then(ok) { finish = ok; return { then(_, no) { no(new Error('ignored return value')); } }; } };
    });
    let state = 'pending';
    Promise.resolve(handed).then((v) => { state = v; }, (e) => { state = e.message; });
    for (let i = 0; i < 20; i += 1) await Promise.resolve();
    assert.equal(state, 'pending');
    assert.equal(await settled(kept.patch(`${API}/accounts(1)`, {})), 'ok');
    finish(7);
    assert.equal(await handed, 7);
    assert.deepEqual([await settled(kept.post(`${API}/late`, {})), sent], ['RUN_SCOPE_ENDED', ['PATCH /accounts(1)']]);
  }
  // An ordinary value is still answered synchronously.
  assert.equal(CT.withConfigurationWriteView(() => 7), 7);
});

each('nested views compose: a theme read view re-entered through a configuration write view of it is the same operation, and counts on it', async (realm) => {
  const R = REALMS[realm]('app-theme-reads', [LIB('configuration-transport')]);
  const T = R.lib;
  const CT = R.load(LIB('configuration-transport'));
  const client = { async get() { return { status: 200, headers: {}, body: { value: [] } }; }, async post() { return { status: 204, headers: {}, body: null }; } };
  const guard = T.guardAppThemeReads(client);
  const sdk = T.markThemeReadGuarded(sdkOver(guard), guard);
  const made = T.themeReadView(sdk, { appId: APP });
  let nested;
  await CT.withConfigurationWriteView(async (c) => {
    nested = T.themeReadView(c(made.sdk), { appId: APP });
    await nested.sdk.client.post(`${API}/inner`, {});
  });
  // Before the view mark was carried, the inner view opened a second scope: the outer counted 0 writes, the inner 1.
  assert.equal(nested.scope, made.scope);
  assert.equal(made.scope.writes, 1);
  let ambientScope;
  await CT.withConfigurationWriteView((c) => T.withThemeReadScope(c(made.sdk), { appId: APP }, async (s) => { ambientScope = s; }));
  assert.equal(ambientScope, made.scope);
  made.end();
});

each('a child scope naming a facet with a value of another kind keeps the outer facet: "true" never replaces the configuration write', async (realm) => {
  const R = REALMS[realm]('configuration-transport');
  const CT = R.lib;
  const { client, wire } = wireClient(R, (req) => CT.configurationSendOnce(req.method, req.url, req.scope));
  const outer = view(R, client, { configurationWrite: true });
  await view(R, outer, { configurationWrite: 'true' }).post(`${API}/string`, {});
  await view(R, outer, { configurationWrite: 1 }).post(`${API}/number`, {});
  await outer.post(`${API}/a`, {}, R.scope.withRequestScope({}, { configurationWrite: 'true' }));
  // Before, the string replaced the boolean and the write was judged outside the send-once scope (false).
  assert.deepEqual(plain(wire), [['POST', '/string', true], ['POST', '/number', true], ['POST', '/a', true]]);
  // A root scope is taken as it is given: with no outer facet there is nothing to keep.
  wire.length = 0;
  await view(R, client, { configurationWrite: 'true' }).post(`${API}/root`, {}).catch(() => {});
  assert.notDeepEqual(plain(wire), [['POST', '/root', true]]);
});

each('a child scope naming an object of the same type that is no operation\'s facet keeps the live outer facet', async (realm) => {
  const R = REALMS[realm]('app-theme-reads', [HTTP, SEND_HOOKS]);
  const T = R.lib;
  const { client, sent } = realmClient(R, [answer(200, '{"value":[]}'), answer(200, '{"value":[]}'), answer(200, '{"value":[]}')]);
  const guard = T.guardAppThemeReads(client);
  const sdk = T.markThemeReadGuarded(sdkOver(guard), guard);
  const run = T.themeReadFacets(sdk, { appId: APP });
  const parent = view(R, guard, run.facets);
  assert.equal(await settled(parent.get(`${API}/parent`)), 'ok');
  // Before, the plain `{}` (an object, like the facet) replaced the parent's live facet: RUN_SCOPE_FOREIGN, nothing sent.
  assert.equal(await settled(view(R, parent, { appThemeReadScope: {} }).get(`${API}/child`)), 'ok');
  assert.equal(await settled(parent.get(`${API}/a`, R.scope.withRequestScope({}, { appThemeReadScope: {} }))), 'ok');
  assert.deepEqual(sent, ['GET /parent', 'GET /child', 'GET /a']);
  // A facet another operation opened still replaces it, and is judged as its own: another guard's scope is refused unsent.
  const stranger = T.guardAppThemeReads({ get: async () => ({}) });
  const foreign = T.themeReadFacets(T.markThemeReadGuarded({}, stranger), { appId: APP });
  assert.equal(await settled(view(R, parent, foreign.facets).get(`${API}/foreign`)), 'RUN_SCOPE_FOREIGN');
  assert.deepEqual(sent, ['GET /parent', 'GET /child', 'GET /a']);
  run.end();
  foreign.end();
});

// P and D judge only some requests of their view (a publish; a dashboard create), at the transport's `request` wrapper, which
// the client calls on EVERY attempt: a re-send the client scheduled inside the operation is answered there, unsent, once the
// permit or receipt has ended — the same answer a view kept past its operation gets. Neither facet is fenced (request-scope.js
// Lifetime), so every other request of the view leaves as it always did. A publish, like a row create, is re-sent only as a
// SQL deadlock victim (http-client.js SQL_DEADLOCK_VICTIM), so that is the re-send each case schedules.
each('publication permit and dashboard receipt: a re-send the client scheduled inside the operation never reaches the socket after it ended', async (realm) => {
  const cases = {
    'publication permit': (socket) => {
      const R = REALMS[realm]('publication-barrier', [HTTP, SEND_HOOKS]);
      const barrier = R.lib.createPublicationBarrier();
      barrier.hold('A', [{ type: 'table', table: 'contact' }], [], 'A');
      const run = barrier.sendPermitFacets({ token: 'A', scope: { type: 'table', table: 'contact' }, onDispatch: () => {} });
      return { R, run, request: barrier.gateRequest(socket), first: answer(500, JSON.stringify({ error: { message: 'Sql Number: 1205 deadlock victim' } })), send: (v) => v.post(`${API}/PublishXml`, publishOf('A')) };
    },
    'dashboard receipt': (socket) => {
      const R = REALMS[realm]('managed-feature-contract', [HTTP, SEND_HOOKS]);
      const observer = R.lib.createAttemptSendObserver();
      const request = observer.wrap(socket);
      const store = { noteDashboardCreateDispatch: () => ({ dispatchToken: 'd' }), noteDashboardCreateAnswer() {} };
      const run = observer.dashboardReceiptFacets({ store, token: 'A', sendEpoch: 1, rootId: FORM.A, bodySha256: sha('A') });
      return { R, run, request, first: answer(500, JSON.stringify({ error: { message: 'Sql Number: 1205 deadlock victim' } })), send: (v) => v.post(`${API}/systemforms`, formBody('A')) };
    },
  };
  for (const [name, make] of Object.entries(cases)) {
    const socket = [];
    const answers = [];
    const w = make(async (o) => { socket.push(`${o.method} ${o.url.slice(API.length)}`); return answers.shift(); });
    answers.push(w.first, answer(204));
    const sleeps = [];
    const client = w.R.load(HTTP).createHttpClient('https://contoso.crm.dynamics.com', {
      request: w.request,
      getToken: () => 'test-token-0123456789abcdef', now: () => 0, random: () => 0.5,
      sleep: () => { const d = deferred(); sleeps.push(d); return d.p; },
      parseDate: (text) => Date.parse(text),
      dataverseOrigin: (text) => (text === 'https://contoso.crm.dynamics.com' ? text : null),
      url: { parse: (text) => nodeUrlFacts(text) },
    });
    let inflight;
    await w.R.gates.runScoped(w.run, async () => { inflight = w.send(view(w.R, client, w.run.facets)).then((res) => res.status, (e) => e.code || e.message); await untilSleep(sleeps); });
    sleeps[0].release();
    // The re-send is answered by the gate (an HTTP 409 it makes itself, as for a view kept past its operation), never by the socket.
    assert.deepEqual([await inflight, socket.length], [409, 1], `${name}: ${socket.join(', ')}`);
  }
});

// The managed scope publish rides on one permit or the other: the producer half's (`publication`) or the barrier's request
// permit (`sendPermitFacets`, carried on the run's view). The member is read where it always was, at the send after the hold
// (managed-publication.test.js pins a member offered only while held), so a gate that can issue neither is refused there:
// its layers were read and its hold taken, but the publisher never runs, nothing is journaled or sent, and the hold ends. No
// gate's own withSendPermit runs the publish in their place, so no publish leaves outside a run's view.
test('a managed scope publish with neither the producer\'s permit nor the barrier\'s request permit is refused unsent', async () => {
  const M = require('../../../../../../plugins/model-apps/scripts/host/managed-feature-contract.js');
  const { createMemoryManagedStore } = require('../../../engine/tests/helpers/memory-managed-store.js');
  const store = createMemoryManagedStore();
  const MAIN = '11111111-1111-4111-8111-111111111111';
  store.seed('form', 'account/main', { generation: 1, root: { kind: 'form', key: 'account/main', id: MAIN }, records: [], publication: { scope: { type: 'table', table: 'account' }, state: 'owed', desiredSha256: 'd'.repeat(64), dispatchToken: null } });
  const seen = [];
  const client = { get: async (url) => { seen.push(`get ${url}`); return { statusCode: 599, headers: {}, body: '' }; } };
  const readers = { form: async () => { seen.push('read'); return { savedSha256: 'd'.repeat(64), publishedSha256: '0'.repeat(64) }; } };
  const gate = {};
  for (const op of ['allowScope', 'blockScope', 'hold', 'release', 'quarantine', 'registerKnown']) gate[op] = (...a) => { seen.push(op); return store[op](...a); };
  gate.withSendPermit = async (permit, publish) => { seen.push('withSendPermit'); permit.onDispatch(); return publish(); };
  const publish = async () => { seen.push('publish'); return { publish: { kind: 'submitted' } }; };
  await assert.rejects(
    M.publishManagedScope({ store, barrier: gate, scope: { type: 'table', table: 'account' }, groups: [{ family: 'form', key: 'account/main' }], client, readers, publish, newToken: () => 'publish-1', settle: { delaysMs: [1], sleep: async () => {} } }),
    (e) => e.code === 'managed-not-settled' && /sendPermitFacets/.test(e.message),
  );
  assert.deepEqual(seen, ['read', 'allowScope', 'hold', 'release']);
  assert.deepEqual(store.trace.filter((t) => /Dispatch|Outcome|confirm/.test(JSON.stringify(t))), []);
});
