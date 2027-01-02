'use strict'; // @test area=gates layer=unit kind=behaviour
// The per-run object of the explicit write gates (engine/gates/gate-run.js) driving the engine's own HTTP client: the
// scopes it opens, the admission and the handoff fence each of its connections injects, the one-send protocol with marks
// that answer a value or a promise, and the run's pending work, windows and late evidence — loaded normally and inside a
// bare V8 context.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const vm = require('node:vm');
const { loadBare } = require('../../../engine/tests/helpers/bare-vm.js');
const { nodeUrlFacts } = require('../../../engine/tests/helpers/node-url-facts.js');
const { dataverseOrigin } = require('../../../../../../plugins/model-apps/engine/contract/dataverse-origin.js');
const S = require('../../../engine/tests/helpers/scope-fixtures.js');
const { D_KIT, publishOf } = require('../../../engine/tests/helpers/dispatch-fixtures.js');
const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');

const ENTRIES = {
  run: 'gates/gate-run.js',
  lineage: 'context/scope-lineage.js',
  scope: 'context/request-scope.js',
  workflow: 'context/workflow-effect-gate.js',
  canonical: 'contract/canonical.js',
  transport: 'transport/http-client.js',
  form: 'transport/request-form.js',
  evidence: 'transport/answer-evidence.js',
  readCalls: 'gates/read-calls.js',
};
const loaded = Object.fromEntries(Object.entries(ENTRIES).map(([k, rel]) => [k, require(`../../../../../../plugins/model-apps/engine/${rel}`)]));
const bare = loadBare(ENTRIES);

// Bytes of any realm (the client hands a request body of bytes on as a view of the caller's buffer) read as UTF-8.
const utf8 = (raw) => (raw === null || raw === undefined ? '' : typeof raw === 'string' ? raw
  : ArrayBuffer.isView(raw) ? Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength).toString('utf8') : String(raw));
// The port call a transport prepares of a decided request, as engine/transport/legacy-request.js `prepare` views it: the method
// upper-cased, the target without its fragment, the headers in Node's form (request-form.js), the body's bytes; frozen.
const portCall = (E, r) => Object.freeze({
  method: String(r.method || 'GET').toUpperCase(), url: String(r.url).split('#')[0], headers: Object.freeze(E.form.requestHeaders(r.headers)),
  ...(r.body ? { body: typeof r.body === 'string' ? new TextEncoder().encode(r.body) : new Uint8Array(r.body) } : {}),
});
const nodeHost = {
  sha256Hex: (text) => crypto.createHash('sha256').update(text, 'utf8').digest('hex'),
  newToken: () => crypto.randomUUID(),
  decodeText: utf8,
  pathnameOf: (url) => { try { return new URL(url, S.ORG).pathname; } catch { return null; } },
};
const TOKEN = 'test-token-0123456789abcdefghijklmnopqrstuvwxyz';
const MISMATCH = 'managed-workflow-effect-mismatch';
const turn = () => new Promise((r) => setImmediate(r));
const pathOf = (url) => new URL(url).pathname.replace(/^\/api\/data\/v9\.2\//, '');

// A socket that records each handoff (and its body) and answers from `answer(req, n)` (default 204), after `wait` when given.
function socketOf({ answer = () => ({ statusCode: 204, headers: {}, body: '' }), wait = null } = {}) {
  const handoffs = [];
  const bodies = [];
  const request = async (req) => {
    handoffs.push(`${req.method} ${pathOf(req.url)}`);
    bodies.push(utf8(req.body));
    const n = handoffs.length;
    if (wait) await wait(req, n);
    else await turn();
    return answer(req, n);
  };
  return { request, handoffs, bodies };
}

// A world: one run and, per role, one connection — its fence under the role's socket (`wrap` may put a wrapper above it),
// its decisions making the role's client, with a workflow effect gate over `store` or, for a client given no effect, over
// a store that holds none — and the root view over the clients (`viewClients` may change what the views are made over).
// `decided`: the role's socket is a port of its own, reached through the gate's decision (`handoffCheck`) instead of the fence.
function world(E, { socket = socketOf(), store = null, sleep = async () => {}, fence = true, roles = ['dataverse'], decide = (d) => d, wrap = (r) => r, viewClients = (c) => c, gate = (g) => g, decided = false, dispatch = null, pending = null, typedRefusals = false } = {}) {
  const options = dispatch || typedRefusals ? Object.assign({}, dispatch ? { dispatch } : {}, typedRefusals ? { typedRefusals } : {}) : undefined;
  const run = pending === null ? E.run.createGateRun(options) : E.run.createGateRun(options, pending);
  const kit = E.workflow.createWorkflowEffectKit(nodeHost);
  const clients = {};
  const fences = {};
  for (const role of roles) {
    const connection = run.connection(role);
    const check = decided ? connection.handoffCheck((prepared) => socket.request(prepared)) : null;
    fences[role] = !decided ? connection.fence(socket.request) : async (req) => {
      const d = check(req);
      return d.answer ? d.answer : d.leave(portCall(E, d.request));
    };
    const deps = connection.decisions({ workflowEffectGate: gate(kit.createWorkflowEffectGate({ store: store || S.emptyEffectStore() })) });
    clients[role] = E.transport.createHttpClient(S.ORG, {
      getToken: () => TOKEN, request: wrap(fence ? fences[role] : socket.request, role), sleep, random: () => 0, now: () => 0,
      url: { parse: nodeUrlFacts }, parseDate: Date.parse, dataverseOrigin, ...decide(deps),
    });
  }
  const root = run.views({ clients: viewClients(clients), derive: (c) => ({ sdk: S.fakeSdk(c.dataverse) }) });
  return { run, root, clients, socket, fences };
}
const sha256Of = (E) => (body) => nodeHost.sha256Hex(E.canonical.canonicalJson(body));
const codeOf = async (p) => { try { await p; return 'ok'; } catch (e) { return e !== null && e !== undefined ? e.code || e.message : String(e); } };
// The refusal with its reason: two refusals for different reasons must not read alike.
const refusal = async (p) => { try { await p; return 'ok'; } catch (e) { return `${e.code}: ${e.message}`; } };
// Every value `headers` gives `name` (lowercase), in any spelling; and the first, or null.
const valuesOf = (headers, name) => Object.keys(headers || {}).filter((k) => k.toLowerCase() === name).map((k) => String(headers[k]));
const valueOf = (headers, name) => { const [v] = valuesOf(headers, name); return v === undefined ? null : v; };
const refusalNow = (fn) => { try { fn(); return 'ok'; } catch (e) { return `${e.code}: ${e.message}`; } };
// A store whose dispatch mark waits for `held` (a store over a remote records port, answering a promise).
function holdMark(f) {
  let release;
  const held = new Promise((r) => { release = r; });
  const base = f.store.markEffectDispatching.bind(f.store);
  f.store.markEffectDispatching = (token, dispatchToken) => held.then(() => base(token, dispatchToken));
  return () => release();
}

for (const [where, E] of [['node', loaded], ['bare vm', bare.exports]]) {
  const REFUSED = E.lineage.SCOPE_REFUSED;
  const handoffRefused = (why) => `${REFUSED}: a request was not handed off: ${why}`;

  test(`gate run (${where}): scopes nest from the view they are opened on, shadow and restore a facet, close when their function settles, and refuse foreign or spent handles`, async () => {
    const w = world(E);
    const other = world(E);
    const seen = [];
    const capture = (label, view) => view.dataverse.post(`${S.API}/x`, {}).then(() => seen.push(label));
    const cw = w.run.configurationWrite();
    let escaped;
    await w.root.withScope(cw, async (c) => {
      escaped = c;
      await capture('c', c);
      await c.withScope(w.run.configurationWrite(), (cc) => capture('c+c', cc));
      // The inner scope of the same facet has closed; the outer one is what it was.
      await capture('c again', c);
    });
    assert.deepEqual(seen, ['c', 'c+c', 'c again']);
    assert.equal(await codeOf(escaped.dataverse.post(`${S.API}/x`, {})), REFUSED, 'a closed child sends nothing new');
    assert.equal(await codeOf(escaped.withScope(w.run.configurationWrite(), async () => 'x')), REFUSED, 'nothing opens beneath a closed scope');
    assert.throws(() => w.root.withScope(cw, async () => {}), (e) => e.code === REFUSED, 'a handle opens once');
    assert.throws(() => w.root.withScope(other.run.configurationWrite(), async () => {}), (e) => e.code === REFUSED, 'another run\'s handle');
    assert.throws(() => w.root.withScope(w.run.configurationWrite(), () => { throw new Error('boom'); }), /boom/);
    assert.deepEqual(Object.keys(w.root).sort(), ['dataverse', 'sdk', 'withScope']);
    assert.deepEqual(w.socket.handoffs, ['POST x', 'POST x', 'POST x']);
  });

  test(`gate run (${where}): a scope settles in exactly as many turns as before its close could fail — a fulfilled and a refused function, beside a marker`, async () => {
    // A theme read scope and a read call settle through this same chain (theme-read-session.js, read-calls.js), so a scope
    // that settled sooner or later would reorder the work beside it. Three turns more than its function's: this is the
    // order the read scopes have always given.
    const w = world(E);
    const log = [];
    const ok = w.root.withScope(w.run.configurationWrite(), () => Promise.resolve('ok')).then((v) => log.push(v));
    const no = w.root.withScope(w.run.configurationWrite(), () => Promise.reject(new Error('read failed'))).catch((e) => log.push(e.message));
    const marker = new Promise((r) => { let i = 0; const tick = () => { log.push(++i); if (i === 8) r(); else queueMicrotask(tick); }; queueMicrotask(tick); });
    await Promise.all([ok, no, marker]);
    // In the bare realm the function's promise is the host's, adopted across realms: two turns more, as it always was.
    const at = where === 'node' ? 4 : 6;
    assert.deepEqual(log, [...[1, 2, 3, 4, 5, 6, 7, 8].slice(0, at), 'ok', 'read failed', ...[1, 2, 3, 4, 5, 6, 7, 8].slice(at)]);
  });

  test(`gate run (${where}): a read scope observes its function's promise once, as it always has — a read call's scope and a registered read call`, async () => {
    // The function's promise, of the realm the gate runs in, is observed by the scope's own chain: reading its `then` a
    // second time is an observable difference (a `then` accessor may answer differently, or throw).
    const RealmPromise = where === 'node' ? Promise : vm.runInContext('Promise', bare.context);
    const readOnce = (value) => {
      const p = RealmPromise.resolve(value);
      let reads = 0;
      Object.defineProperty(p, 'then', { get() { reads += 1; if (reads > 1) throw new Error('its then was read twice'); return RealmPromise.prototype.then; } });
      return { p, reads: () => reads };
    };
    const w = world(E);
    const f = readOnce('ok');
    const got = await refusal(Promise.resolve().then(() => w.root.withScope(w.run.readCall(Object.freeze({})), () => f.p)));
    assert.deepEqual([got, f.reads()], ['ok', 1]);

    // A registered read call (read-calls.js) holds its scope open until it ends: each promise its open made is observed
    // by one `then` at most.
    const run = E.run.createGateRun();
    const root = run.views({ clients: { dataverse: { get() { throw new Error('no request is sent'); } } }, derive: () => ({ seen: (sdk) => sdk }) });
    const calls = E.readCalls.readCallsOf({ record: { gateRun: run, checked: { endCall() {} } }, base: root, made: {}, makeError: (code, message) => new Error(message) });
    const proto = RealmPromise.prototype;
    const real = proto.then;
    const thens = new Map();
    proto.then = function then(...args) { thens.set(this, (thens.get(this) || 0) + 1); return Reflect.apply(real, this, args); };
    let call;
    try { call = calls.open(); } finally { proto.then = real; }
    call.end('done');
    assert.deepEqual([...thens.values()].filter((n) => n > 1), [], 'no promise of the open is observed twice');
  });

  test(`gate run (${where}): every client of a run screens workflow writes — a workflow scope refuses a write that is not its effect, and a client whose gate was taken away hands off nothing`, async () => {
    const f = S.fakeEffectStore(sha256Of(E));
    // The client's gate holds no effect: inside the scope, an unrelated create is not the effect, so it is refused unsent.
    const w = world(E);
    const out = await w.root.withScope(w.run.workflowEffect(f.effect), (c) => refusal(c.dataverse.post(`${S.API}/x`, {})));
    assert.equal(out, `${MISMATCH}: the body of businessRules "r1" was not sent: no persisted effect has its token`);
    const ungated = world(E, { decide: (d) => ({ ...d, workflowEffectGate: null }) });
    assert.equal(await refusal(ungated.root.dataverse.get(`${S.API}/y`)), handoffRefused('its client did not screen it'));
    assert.deepEqual([w.socket.handoffs, ungated.socket.handoffs], [[], []]);
    const run = E.run.createGateRun();
    const connection = run.connection('dataverse');
    assert.throws(() => connection.decisions({}), { name: 'TypeError' }, 'a connection is not made without a gate');
    assert.throws(() => connection.decisions({ workflowEffectGate: { screen: () => null } }), { name: 'TypeError' }, 'nor with a gate that cannot screen again at the handoff');
    assert.throws(() => run.connection('dataverse'), /one connection/);
  });

  test(`gate run (${where}): a scope's ticket lifted from its request is refused through any client but the one view call it was issued for; a request with no ticket is not a root request`, async () => {
    const lifted = [];
    const socket = socketOf();
    const w = world(E, { socket: { ...socket, request: async (req) => { lifted.push(E.scope.scopeOf(req)); return socket.request(req); } }, roles: ['dataverse', 'commandState'] });
    const other = world(E);
    await w.root.withScope(w.run.configurationWrite(), (c) => c.dataverse.post(`${S.API}/a`, {}));
    const stolen = lifted[0];
    assert.equal(stolen.configurationWrite, true);
    const reuse = (client) => refusal(client.post(`${S.API}/b`, {}, E.scope.withRequestScope({}, stolen)));
    // Lifted onto options its own call never handed on, it is a borrowed ticket, whether or not its call spent it.
    assert.equal(await reuse(w.clients.dataverse), `${REFUSED}: a request was not sent: its ticket is not on the options its own call handed on`);
    assert.equal(await reuse(w.clients.commandState), `${REFUSED}: a request was not sent: its scope was issued for the dataverse client, not the commandState one`);
    assert.equal(await reuse(other.clients.dataverse), `${REFUSED}: a request was not sent: its scope belongs to another run`);
    assert.equal(await codeOf(w.clients.dataverse.post(`${S.API}/c`, {}, E.scope.withRequestScope({}, { configurationWrite: true }))), REFUSED, 'an unbound scope');
    assert.equal(await refusal(w.clients.dataverse.post(`${S.API}/e`, {})), `${REFUSED}: a request was not sent: it carries no scope of this run`);
    // Through the view of an ancestor of its scope (the root) the ticket is never replaced by the root's: it is not on the
    // options its own call handed on, so the root's view refuses it unsent. Through any other view it is refused there
    // too (engine/tests/gate-theme-read.test.js).
    assert.equal(await refusal(w.root.dataverse.post(`${S.API}/d`, {}, E.scope.withRequestScope({}, stolen))), `${REFUSED}: a POST was not sent: it carries a ticket its own call did not hand on`);
    assert.deepEqual(socket.handoffs, ['POST a']);
  });

  test(`gate run (${where}): a request is handed off only with a ticket its own connection admitted, unchanged, once per send`, async () => {
    const r = {};
    let captured = null;
    const notes = {};
    const w = world(E, {
      roles: ['dataverse', 'commandState'],
      decide: (d) => { if (!notes.dataverse) notes.dataverse = d.noteIssued; return d; },
      wrap: (fenced, role) => (req) => {
        if (role !== 'dataverse') return fenced(req);
        const out = fenced(req);
        if (/customapis/.test(req.url)) {
          r.twice = refusalNow(() => fenced(req));
          // The hand-off spent the attempt's credential; issued another, as a next attempt would be, the copy meets the
          // send-once rule itself.
          notes.dataverse(TOKEN, E.scope.scopeOf(req));
          r.copyOfOnce = refusalNow(() => fenced(E.scope.withRequestScope({ ...req }, E.scope.scopeOf(req))));
          r.otherConnection = refusalNow(() => w.fences.commandState(req));
          r.lostTicket = refusalNow(() => fenced({ ...req }));
          r.retargeted = refusalNow(() => fenced(E.scope.withRequestScope({ ...req, url: `${S.API}/solutions` }, E.scope.scopeOf(req))));
        }
        return out;
      },
      // The view of commandState sends through the dataverse client, whose admission refuses its ticket: never admitted.
      viewClients: (c) => ({ ...c, commandState: { get: (url, options) => { captured = E.scope.scopeOf(options); return c.dataverse.get(url, options); } } }),
    });
    await w.root.withScope(w.run.configurationWrite(), (c) => c.dataverse.post(`${S.API}/customapis`, {}));
    assert.equal(await refusal(w.root.commandState.get(`${S.API}/y`)), `${REFUSED}: a request was not sent: its scope was issued for the commandState client, not the dataverse one`);
    r.neverAdmitted = refusalNow(() => w.fences.commandState(E.scope.withRequestScope({ method: 'GET', url: `${S.API}/y`, headers: {}, body: null }, captured)));
    let last;
    const w2 = world(E, { wrap: (fenced) => (req) => { last = req; return fenced(req); } });
    await w2.root.dataverse.get(`${S.API}/z`);
    r.settled = refusalNow(() => w2.fences.dataverse(last));
    assert.deepEqual(r, {
      twice: handoffRefused('it was already handed off once'),
      copyOfOnce: handoffRefused('it is sent once, and it has already left'),
      otherConnection: handoffRefused('it was admitted by another client of the run'),
      lostTicket: handoffRefused('it carries no ticket of this run'),
      retargeted: handoffRefused('it is not the request that was screened (its target changed)'),
      neverAdmitted: handoffRefused('its ticket was never admitted'),
      settled: handoffRefused('its call has already settled'),
    });
    assert.deepEqual(w.socket.handoffs, ['POST customapis']);
  });

  // The slot a write root gives the run (write-root.js `pending`), read where the port is: inside the socket. A decided request
  // leaves with its admission's identity in it — the same for every attempt of one call (here a 401 re-send), another for an
  // identical second call — and the slot is put back after, as it was before (a value already there kept, not cleared). A send
  // through the fence (`connection.fence`, no prepared call) leaves the slot as it is: the root's port never sees one.
  test(`gate run (${where}): a decided request leaves with its admission's identity in the run's slot, one per call across its re-sends, and the slot put back; a fence send leaves the slot alone`, async () => {
    const BEFORE = Object.freeze({ before: true });
    const inside = [];
    const slot = Object.seal(Object.assign(Object.create(null), { offer: BEFORE }));
    const seen = (answer) => {
      const base = socketOf({ answer: (req, n) => answer(n) });
      return { ...base, request: (req) => { inside.push(slot.offer); return base.request(req); } };
    };
    const statuses = (n) => ({ statusCode: n === 1 ? 401 : 204, headers: {}, body: '' });
    const w = world(E, { decided: true, pending: slot, socket: seen(statuses) });
    await w.root.dataverse.patch(`${S.API}/accounts(1)`, { name: 'same' });
    await w.root.dataverse.patch(`${S.API}/accounts(1)`, { name: 'same' });
    assert.deepEqual(w.socket.handoffs, ['PATCH accounts(1)', 'PATCH accounts(1)', 'PATCH accounts(1)']);
    const [first, resent, sibling] = inside;
    assert.ok(first !== BEFORE && first !== null && typeof first === 'object');
    assert.equal(resent, first, 'a 401 re-send is an attempt of the same call');
    assert.ok(sibling !== first && sibling !== BEFORE && sibling !== null, 'an identical second call is another send');
    assert.deepEqual([Object.isFrozen(first), Object.getPrototypeOf(first), Reflect.ownKeys(first), JSON.stringify(first)], [true, null, [], '{}']);
    assert.equal(slot.offer, BEFORE, 'the slot is put back as it was');
    inside.length = 0;
    const fenced = world(E, { pending: slot, socket: seen(() => ({ statusCode: 204, headers: {}, body: '' })) });
    await fenced.root.dataverse.patch(`${S.API}/accounts(1)`, { name: 'same' });
    assert.deepEqual([fenced.socket.handoffs, inside, slot.offer], [['PATCH accounts(1)'], [BEFORE], BEFORE]);
    // A port that throws as the request enters it: the slot is put back as it was all the same.
    inside.length = 0;
    const threw = world(E, { decided: true, pending: slot, socket: { ...socketOf(), request: () => { inside.push(slot.offer); throw new Error('the socket threw'); } } });
    assert.notEqual(await codeOf(threw.root.dataverse.patch(`${S.API}/accounts(1)`, { name: 'same' })), 'ok');
    assert.ok(inside.length >= 1 && inside.every((o) => o === inside[0]) && inside[0] !== BEFORE && inside[0] !== null);
    assert.equal(slot.offer, BEFORE, 'a send that threw puts the slot back as it was');
  });

  test(`gate run (${where}): a new attempt ends the admissions of the one before — a retry admitted in it is not handed off (control: without the fence it is)`, async () => {
    for (const fence of [true, false]) {
      let backoff;
      const inBackoff = new Promise((r) => { backoff = r; });
      let resume;
      const sleep = () => { backoff(); return new Promise((r) => { resume = r; }); };
      const socket = socketOf({ answer: (_req, n) => (n === 1 ? { statusCode: 503, headers: {}, body: '' } : { statusCode: 200, headers: {}, body: '{}' }) });
      const w = world(E, { socket, sleep, fence });
      const read = refusal(w.root.dataverse.get(`${S.API}/solutions`));
      await inBackoff;
      w.run.newAttempt();
      resume();
      assert.equal(await read, fence ? handoffRefused('the attempt it was admitted in is over') : 'ok');
      assert.deepEqual(socket.handoffs, fence ? ['GET solutions'] : ['GET solutions', 'GET solutions']);
      // A request of the new attempt is admitted in it.
      assert.equal(await refusal(w.root.dataverse.get(`${S.API}/accounts`)), 'ok');
    }
  });

  test(`gate run (${where}): the universal workflow screen is asked again at every send — a retry, a 401 re-send, a batch held above the fence — of a row that became uncertain meanwhile (control: without the fence it leaves)`, async () => {
    const patchA = `${S.API}/workflows(${S.ROW_A})`;
    const batch = ['--batch_1', 'Content-Type: multipart/mixed; boundary=changeset_1', '', '--changeset_1', 'Content-Type: application/http',
      'Content-Transfer-Encoding: binary', '', `PATCH ${patchA} HTTP/1.1`, 'Content-Type: application/json', '', '{"x":1}', '--changeset_1--', '--batch_1--', ''].join('\r\n');
    for (const how of ['retry', '401', 'held batch']) {
      for (const fence of [true, false]) {
        const f = S.fakeEffectStore(sha256Of(E));
        const between = S.deferred(); // the root request has been screened and waits for its next handoff
        const go = S.deferred();
        const sleep = () => { between.resolve(); return go.promise; };
        let first = true;
        const socket = socketOf({
          wait: async (req) => {
            if (how === '401' && first && req.method === 'PATCH' && !/"name"/.test(utf8(req.body))) { first = false; between.resolve(); await go.promise; } else await turn();
          },
          answer: (req, n) => {
            if (n === 1 && how === 'retry') return { statusCode: 503, headers: {}, body: '' };
            if (n === 1 && how === '401') return { statusCode: 401, headers: {}, body: '' };
            return { statusCode: 204, headers: {}, body: '' };
          },
        });
        const w = world(E, {
          socket, sleep, store: f.store, fence,
          wrap: (r) => (how === 'held batch' ? (req) => (/\$batch/.test(req.url) ? (between.resolve(), go.promise.then(() => r(req))) : r(req)) : r),
        });
        const root = how === 'held batch'
          ? refusal(w.root.dataverse.postRaw(`${S.API}/$batch`, batch, { headers: { 'Content-Type': 'multipart/mixed; boundary=batch_1' } }))
          : refusal(w.root.dataverse.patch(patchA, { x: 1 }));
        await between.promise;
        // Meanwhile the effect's own write leaves under its scope: its row is now uncertain.
        assert.equal(await w.root.withScope(w.run.workflowEffect(f.effect), (c) => refusal(c.dataverse.patch(patchA, f.body))), 'ok');
        go.resolve();
        const out = await root;
        const verb = how === 'held batch' ? 'POST' : 'PATCH';
        if (fence) {
          assert.equal(out, `${MISMATCH}: a ${verb} of a workflow was not sent: an earlier change of workflow ${S.ROW_A} may have been sent and is not yet confirmed`, how);
        } else {
          assert.equal(out, 'ok', `${how}: the control — without the fence the request leaves`);
        }
        const rootSends = socket.bodies.filter((b) => !/"name"/.test(b)).length;
        assert.equal(rootSends, (how === 'held batch' ? 0 : 1) + (fence ? 0 : 1), how);
      }
    }
  });

  // The caller's bytes are changed in its own buffer while the mark is held (the client hands on a view of them); the
  // If-Match by a wrapper above the fence (as the publication barrier rewrites a request) after the screen.
  test(`gate run (${where}): what leaves is what was screened — the caller's bytes changed while the mark is held, or an If-Match rewritten above the fence, send nothing (control: without the fence the changed request leaves)`, async () => {
    for (const what of ['body', 'If-Match']) {
      for (const fence of [true, false]) {
        const f = S.fakeEffectStore(sha256Of(E));
        f.effect.expectedVersion = 'W/"1"';
        const release = holdMark(f);
        const rewrite = (r) => (req) => r(E.scope.withRequestScope({ ...req, headers: { ...req.headers, 'If-Match': 'W/"2"' } }, E.scope.scopeOf(req)));
        const w = world(E, { store: f.store, fence, wrap: what === 'If-Match' ? rewrite : (r) => r });
        const bytes = Buffer.from(JSON.stringify(f.body), 'utf8');
        const options = { headers: { 'If-Match': 'W/"1"', 'Content-Type': 'application/json' } };
        const out = await w.root.withScope(w.run.workflowEffect(f.effect), async (c) => {
          const sent = refusal(c.dataverse.patchRaw(`${S.API}/workflows(${S.ROW_A})`, bytes, options));
          await turn();
          await turn();
          if (what === 'body') bytes[2] = 0x4e; // "name" -> "Name", in the caller's own buffer
          release();
          return sent;
        });
        if (fence) {
          assert.equal(out, handoffRefused(`it is not the request that was screened (its ${what === 'body' ? 'body' : 'if-match'} changed)`));
          assert.deepEqual(w.socket.handoffs, []);
        } else {
          assert.deepEqual(w.socket.handoffs, [`PATCH workflows(${S.ROW_A})`], 'the control: the changed request leaves');
          if (what === 'body') assert.match(w.socket.bodies[0], /"Name"/);
        }
        assert.notEqual(f.effect.state, 'definitely-unsent', 'the mark is never rolled back');
      }
    }
  });

  // What leaves holds to what was admitted, typed: a header the caller sent as a list is not the same header as one value
  // that prints alike (a duplicate so spelled is refused at the admission, a rewrite above the fence at the handoff), and no
  // header leaves that was not admitted beyond the ones the client writes itself (Authorization, Content-Length, and its
  // defaults as it writes them).
  test(`gate run (${where}): a request leaves only with the headers it was admitted with, typed — a list named again as one value that prints alike, a list rewritten so above the fence, a header added there or a client default changed there are refused, nothing sent; control: unchanged, it leaves`, async () => {
    const LIST = ['a', 'b'];
    const above = {
      'a list rewritten as one value': (h) => ({ ...h, 'X-List': 'a,b' }),
      'a header added': (h) => ({ ...h, 'X-Added': '1' }),
      'a default changed': (h) => ({ ...h, Accept: 'text/html' }),
      control: (h) => h,
    };
    const results = {};
    for (const [label, edit] of Object.entries(above)) {
      const socket = socketOf();
      const wrap = (r) => (req) => r(E.scope.withRequestScope({ ...req, headers: edit({ ...req.headers }) }, E.scope.scopeOf(req)));
      const w = world(E, { socket, wrap });
      results[label] = [await refusal(w.root.dataverse.post(`${S.API}/x`, { a: 1 }, { headers: { 'X-List': LIST } })), socket.handoffs.length];
    }
    const socket = socketOf();
    const w = world(E, { socket });
    results['named again as one value'] = [await refusal(w.root.dataverse.post(`${S.API}/x`, { a: 1 }, { headers: { 'X-List': LIST, 'x-list': 'a,b' } })), socket.handoffs.length];
    assert.deepEqual(results, {
      'a list rewritten as one value': [handoffRefused('it is not the request that was screened (its x-list changed)'), 0],
      'a header added': [handoffRefused('it is not the request that was screened (its x-added was not admitted)'), 0],
      'a default changed': [handoffRefused('it is not the request that was screened (its accept changed)'), 0],
      control: ['ok', 1],
      'named again as one value': [`${REFUSED}: a request was not sent: its x-list is named more than once, with different values (X-List, x-list)`, 0],
    });
  });

  // The workflow effect's mark answered as a plain value, a promise in each way it settles, or a throw: the request leaves
  // only after its mark has settled successfully, and a failed mark leaves it unsent — and is kept by the scope.
  const MARK_MODES = {
    plain: () => undefined,
    resolved: () => Promise.resolve(),
    delayed: () => new Promise((r) => setTimeout(r, 5)),
    'sync throw': () => { throw Object.assign(new Error('mark failed'), { code: 'mark-failed' }); },
    rejected: () => Promise.reject(Object.assign(new Error('mark failed'), { code: 'mark-failed' })),
    'delayed rejection': () => new Promise((_, r) => setTimeout(() => r(Object.assign(new Error('mark failed'), { code: 'mark-failed' })), 5)),
  };
  for (const [mode, mark] of Object.entries(MARK_MODES)) {
    test(`gate run (${where}): a workflow effect mark answered ${mode} — the write leaves after it, or not at all`, async () => {
      const f = S.fakeEffectStore(sha256Of(E));
      const order = [];
      const base = f.store.markEffectDispatching.bind(f.store);
      f.store.markEffectDispatching = (token, dispatchToken) => {
        order.push('mark started');
        const out = mark();
        const done = () => { order.push('mark settled'); base(token, dispatchToken); };
        if (out && typeof out.then === 'function') return out.then(done, (e) => { order.push('mark failed'); throw e; });
        done();
        return out;
      };
      const socket = socketOf();
      const w = world(E, { store: f.store, socket: { ...socket, request: (req) => { order.push('handoff'); return socket.request(req); } } });
      let out;
      const scoped = await codeOf(w.root.withScope(w.run.workflowEffect(f.effect), async (c) => { out = await codeOf(c.sdk.write(`workflows(${S.ROW_A})`, f.body)); }));
      const fails = /throw|reject/.test(mode);
      assert.equal(out, fails ? 'mark-failed' : 'ok');
      assert.equal(scoped, out, 'a failed mark the function swallowed is the scope\'s outcome');
      assert.deepEqual(order, fails ? ['mark started', 'mark failed'].filter((x, i) => mode !== 'sync throw' || i === 0) : ['mark started', 'mark settled', 'handoff']);
      assert.deepEqual(socket.handoffs, fails ? [] : [`PATCH workflows(${S.ROW_A})`]);
      assert.equal(f.effect.state, fails ? 'definitely-unsent' : 'dispatching');
    });
  }

  test(`gate run (${where}): a failed answer note is kept by the scope and the run, though its function swallowed it; a refusal is not kept`, async () => {
    const f = S.fakeEffectStore(sha256Of(E));
    f.store.noteEffectOutcome = () => { throw Object.assign(new Error('the store is unavailable'), { code: 'store-down' }); };
    const w = world(E, { store: f.store, socket: socketOf({ answer: () => ({ statusCode: 503, headers: {}, body: '' }) }) });
    const scoped = refusal(w.root.withScope(w.run.workflowEffect(f.effect), async (c) => { await codeOf(c.sdk.write(`workflows(${S.ROW_A})`, f.body)); return 'swallowed'; }));
    assert.equal(await scoped, 'store-down: the store is unavailable');
    assert.equal(w.run.failure().code, 'store-down');
    const g = S.fakeEffectStore(sha256Of(E));
    const v = world(E, { store: g.store });
    const refused = await v.root.withScope(v.run.workflowEffect(g.effect), async (c) => {
      assert.equal(await codeOf(c.sdk.write(`workflows(${S.ROW_B})`, g.body)), MISMATCH);
      return 'swallowed';
    });
    assert.equal(refused, 'swallowed', 'a refusal is the caller\'s to handle');
    assert.equal(v.run.failure(), null);
  });

  test(`gate run (${where}): a scope closed while its mark is held sends nothing (control: without the fence, exactly one handoff)`, async () => {
    for (const fence of [true, false]) {
      const f = S.fakeEffectStore(sha256Of(E));
      const release = holdMark(f);
      const w = world(E, { store: f.store, fence });
      let sent;
      await w.root.withScope(w.run.workflowEffect(f.effect), async (c) => {
        sent = refusal(c.sdk.write(`workflows(${S.ROW_A})`, f.body));
        await turn();
        await turn();
      });
      // The scope has closed with its write still waiting on the mark; the mark now completes.
      release();
      const out = await sent;
      await w.run.drain();
      if (fence) {
        assert.equal(out, handoffRefused('its scope closed before it left'));
        assert.deepEqual(w.socket.handoffs, []);
        // The mark is never rolled back: the effect stays uncertain, so it is proved by reading, never sent again.
        assert.notEqual(f.effect.state, 'definitely-unsent');
      } else {
        assert.deepEqual(w.socket.handoffs, [`PATCH workflows(${S.ROW_A})`], 'the negative control: the planted missing recheck lets one write leave');
      }
    }
  });

  // Only a run that types its refusals (a build write root's) marks them with its count; every other run's refusal is plain.
  for (const typedRefusals of [true, false]) test(`gate run (${where}): cancelling the run during a held mark closes admission at once (${typedRefusals ? 'a run that types its refusals marks it' : 'any other run leaves it unmarked'})`, async () => {
    const f = S.fakeEffectStore(sha256Of(E));
    const release = holdMark(f);
    const w = world(E, { store: f.store, typedRefusals });
    const scope = w.root.withScope(w.run.workflowEffect(f.effect), (c) => c.sdk.write(`workflows(${S.ROW_A})`, f.body).then(() => null, (e) => e));
    await turn();
    await turn();
    w.run.cancel();
    assert.equal(await codeOf(w.root.dataverse.get(`${S.API}/y`)), REFUSED, 'the root view is closed with the run');
    release();
    const err = await scope;
    assert.equal(`${err.code}: ${err.message}`, handoffRefused('its scope closed before it left'));
    const mark = err[Symbol.for('power-platform-skills.gate-refusal')];
    if (typedRefusals) assert.equal((mark || {}).sentBefore, 0, 'marked where the run refused it, with the count of the scope it was admitted in');
    else assert.equal(mark, undefined, 'a run that does not type its refusals marks nothing');
    assert.deepEqual(w.socket.handoffs, []);
  });

  // The store's own code runs between the screen that admits a workflow effect and the mark of its dispatch; a scope closed
  // or an attempt ended there refuses the dispatch before anything is marked. A build classes what its pushes left by the
  // mark, so that refusal carries the count of the scope the effect was admitted in (not the scope around it, whose own
  // write left); every other run's refusal stays as it was.
  for (const typedRefusals of [true, false]) {
    for (const [why, end] of [['its scope closed', (w, child) => w.run.cancel(child)], ['the attempt it was admitted in is over', (w) => w.run.newAttempt()]]) {
      test(`gate run (${where}): a workflow effect refused before its dispatch is marked (${why}) ${typedRefusals ? 'carries the count of the scope it was admitted in' : 'is left unmarked'}`, async () => {
        const f = S.fakeEffectStore(sha256Of(E));
        const w = world(E, { store: f.store, typedRefusals });
        const snapshot = f.store.snapshot.bind(f.store);
        let armed = null;
        f.store.snapshot = (...a) => { const end_ = armed; armed = null; if (end_) end_(); return snapshot(...a); };
        let err;
        await w.root.withScope(w.run.configurationWrite(), async (c) => {
          await c.dataverse.post(`${S.API}/x`, {});
          await c.withScope(w.run.workflowEffect(f.effect), async (child) => {
            armed = () => end(w, child);
            err = await child.sdk.write(`workflows(${S.ROW_A})`, f.body).then(() => null, (e) => e);
          }).catch(() => {});
        }).catch(() => {});
        assert.equal(`${err && err.code}: ${err && err.message}`, `${REFUSED}: a workflow effect was not sent: ${why} before its dispatch was marked`);
        const mark = err[Symbol.for('power-platform-skills.gate-refusal')];
        if (typedRefusals) assert.equal((mark || {}).sentBefore, 0, 'the admitted scope sent nothing; the write around it is not its count');
        else assert.equal(mark, undefined, 'a run that does not type its refusals marks nothing');
        assert.deepEqual(w.socket.handoffs, ['POST x'], 'only the write before the effect left');
        assert.equal(f.effect.state, 'definitely-unsent', 'nothing was marked');
      });
    }
  }

  test(`gate run (${where}): cancelling one view closes that view and its children, never the root; anything else is refused`, async () => {
    const w = world(E);
    let seen;
    const scope = w.root.withScope(w.run.workflowEffect(S.fakeEffectStore(sha256Of(E)).effect), async (child) => {
      w.run.cancel(child);
      seen = await codeOf(child.dataverse.get(`${S.API}/x`));
    });
    await scope.catch(() => {});
    assert.equal(seen, REFUSED, 'the cancelled view refuses at once');
    assert.equal(await codeOf(w.root.dataverse.get(`${S.API}/y`)), 'ok', 'the root view is still open');
    assert.deepEqual(w.socket.handoffs, ['GET y']);
    for (const bad of [{}, w.clients.dataverse, null]) assert.throws(() => w.run.cancel(bad), /a view of this run is required/);
  });

  test(`gate run (${where}): a connection's handoff check decides, then hands the prepared call to the send it captured, once; it is its one fence, and refuses a closed scope`, async () => {
    const socket = socketOf();
    const run = E.run.createGateRun();
    const kit = E.workflow.createWorkflowEffectKit(nodeHost);
    const connection = run.connection('dataverse');
    assert.throws(() => connection.handoffCheck(), /a send of a prepared call is required/);
    const check = connection.handoffCheck((prepared) => socket.request(prepared));
    assert.equal(check.length, 1, 'the decision takes the request alone');
    assert.throws(() => connection.fence(socket.request), /one fence/);
    assert.throws(() => connection.handoffCheck(socket.request), /one fence/);
    const decisions = [];
    const request = async (req) => {
      const decided = check(req);
      decisions.push(Object.keys(decided).join());
      if (decided.answer) return decided.answer;
      const prepared = portCall(E, decided.request);
      const sent = decided.leave(prepared);
      assert.throws(() => decided.leave(prepared), /its decision was already used/);
      return sent;
    };
    const client = E.transport.createHttpClient(S.ORG, {
      getToken: () => TOKEN, request, sleep: async () => {}, random: () => 0, now: () => 0, url: { parse: nodeUrlFacts }, parseDate: Date.parse,
      dataverseOrigin, ...connection.decisions({ workflowEffectGate: kit.createWorkflowEffectGate({ store: S.emptyEffectStore() }) }),
    });
    const root = run.views({ clients: { dataverse: client } });
    assert.equal(await codeOf(root.dataverse.get(`${S.API}/a`)), 'ok');
    assert.deepEqual(decisions, ['request,leave']);
    assert.throws(() => check({ method: 'GET', url: `${S.API}/b`, headers: {} }), 'a request with no ticket is never decided sendable');
    run.cancel();
    assert.equal(await codeOf(root.dataverse.get(`${S.API}/c`)), REFUSED);
    assert.deepEqual(socket.handoffs, ['GET a'], 'nothing the check refused reached the socket');
  });

  // The physical hand-off (final-leave.js `commit`): the sender's final word, then the gate's own last checks, then the prepared
  // port call held to what was decided, and only then the books and the send. Each case refuses with nothing booked or sent:
  // a sender that stops at the last moment, a port call whose header, target or body is not the decided request's, one
  // carrying a member besides, and a decision never used (its port call could not be made). The control lets one go.
  test(`gate run (${where}): the physical hand-off asks its sender's final word, the gate's last checks and the prepared call against the decision before its books: a write it stops is counted nowhere (control: one it lets go is)`, async () => {
    const CHANGES = {
      'stopped at the last moment': null,
      'a header added after the decision': (p) => ({ ...p, headers: Object.freeze({ ...p.headers, 'X-Late': '1' }) }),
      'an Authorization recased into a second line': (p) => ({ ...p, headers: Object.freeze({ ...p.headers, authorization: [p.headers.Authorization] }) }),
      'another target': (p) => ({ ...p, url: `${p.url}2` }),
      'its bytes changed': (p) => ({ ...p, body: new TextEncoder().encode('{"a":1}') }),
      'a member besides': (p) => ({ ...p, cancel: null }),
      'never used': 'unused',
      control: (p) => p,
    };
    for (const [label, change] of Object.entries(CHANGES)) {
      const socket = socketOf();
      const run = E.run.createGateRun();
      const kit = E.workflow.createWorkflowEffectKit(nodeHost);
      const connection = run.connection('dataverse');
      const check = connection.handoffCheck((prepared) => socket.request(prepared));
      const asked = [];
      const last = Object.freeze({
        asks: (facts) => { asked.push(`asks ${facts.method} ${Object.isFrozen(facts)}`); },
        decides: (facts) => { asked.push(`decides ${facts.method} ${Object.isFrozen(facts)}`); },
        holds: (prepared) => {
          asked.push(`holds ${Object.isFrozen(prepared)}`);
          if (change === null) throw Object.assign(new Error('closed at the last moment'), { code: 'CLOSED' });
        },
      });
      const request = async (req) => {
        const decided = check(req);
        if (decided.answer) return decided.answer;
        if (change === 'unused') return { statusCode: 599, headers: {}, body: '' };
        const prepared = portCall(E, decided.request);
        return decided.leave(change === null ? prepared : Object.freeze(change(prepared)), last);
      };
      const client = E.transport.createHttpClient(S.ORG, {
        getToken: () => TOKEN, request, sleep: async () => {}, random: () => 0, now: () => 0, url: { parse: nodeUrlFacts }, parseDate: Date.parse,
        dataverseOrigin, ...connection.decisions({ workflowEffectGate: kit.createWorkflowEffectGate({ store: S.emptyEffectStore() }) }),
      });
      const window = run.openWindow();
      const root = run.views({ clients: { dataverse: client } });
      const out = await codeOf(root.dataverse.post(`${S.API}/x`, {}));
      const lets = label === 'control';
      // The sender's pure reads are asked in the block of checks and, for a request that reaches its books, once more under the
      // stores' holds (none here) just before them: a store's hold is outside code, and may close the sender.
      const holds = lets ? ['holds true', 'holds true'] : ['holds true'];
      assert.deepEqual(asked, change === 'unused' ? [] : ['asks POST true', 'decides POST true', ...holds], `${label}: asked at the hand-off, with frozen facts (a write decided again after the callbacks)`);
      if (change === null) assert.equal(out, 'CLOSED', label);
      else if (!lets && change !== 'unused') assert.equal(out, REFUSED, label);
      assert.equal(window.count, lets ? 1 : 0, `${label}: a write that did not leave is counted nowhere`);
      assert.deepEqual(socket.handoffs, lets ? ['POST x'] : [], label);
    }
  });

  // A decision is made on the dispatch facets as they are then: engaged, they run inside its leave (decided-dispatch.test.js);
  // not engaged, none runs. One bound after the decision — a publication barrier, or an attempt window — was never
  // screened or marked for this request, so it does not ride the decision's leave: what the decision saw bound is carried
  // to the books, which refuse a decision made before a later binding (nothing booked, nothing sent).
  test(`gate run (${where}): a dispatch facet bound after a decision was made does not ride its leave — a barrier holding the published table, or an attempt window, bound between the decision and the leave sends nothing (control: nothing bound, it is sent)`, async () => {
    const CASES = {
      'a barrier that holds the published table': (run) => {
        const barrier = createPublicationBarrier();
        barrier.hold('elsewhere', ['account'], [], 'held by another publication');
        run.bindPublicationBarrier(barrier);
      },
      'an attempt window': (run) => run.openAttemptWindow({ noteAttemptDispatch: () => {}, noteAttemptNotStarted: () => {}, holdEpoch: (t, e, fn) => fn() }, 'attempt-1', 1),
      'control: nothing bound': () => {},
    };
    const r = {};
    for (const [name, bind] of Object.entries(CASES)) {
      const socket = socketOf();
      const run = E.run.createGateRun({ dispatch: D_KIT });
      const kit = E.workflow.createWorkflowEffectKit(nodeHost);
      const connection = run.connection('dataverse');
      const check = connection.handoffCheck((prepared) => socket.request(prepared));
      const request = async (req) => {
        const decided = check(req);
        if (decided.answer) return decided.answer;
        bind(run);
        return decided.leave(portCall(E, decided.request));
      };
      const client = E.transport.createHttpClient(S.ORG, {
        getToken: () => TOKEN, request, sleep: async () => {}, random: () => 0, now: () => 0, url: { parse: nodeUrlFacts }, parseDate: Date.parse,
        dataverseOrigin, ...connection.decisions({ workflowEffectGate: kit.createWorkflowEffectGate({ store: S.emptyEffectStore() }) }),
      });
      const root = run.views({ clients: { dataverse: client } });
      r[name] = [await refusal(root.dataverse.post(`${S.API}/PublishXml`, publishOf(['account']))), socket.handoffs.slice()];
    }
    const stale = handoffRefused('a dispatch facet was bound after its decision was made, and was never screened or marked for it');
    assert.deepEqual(r, {
      'a barrier that holds the published table': [stale, []],
      'an attempt window': [stale, []],
      'control: nothing bound': ['ok', ['POST PublishXml']],
    });
  });

  test(`gate run (${where}): a read re-sent after its scope closed is not handed off again (control: without the fence it is)`, async () => {
    for (const fence of [true, false]) {
      let backoff;
      const inBackoff = new Promise((r) => { backoff = r; });
      let resume;
      const sleep = () => { backoff(); return new Promise((r) => { resume = r; }); };
      const socket = socketOf({ answer: (_req, n) => (n === 1 ? { statusCode: 503, headers: {}, body: '' } : { statusCode: 200, headers: {}, body: '{}' }) });
      const w = world(E, { socket, sleep, fence });
      let read;
      await w.root.withScope(w.run.configurationWrite(), async (c) => {
        read = codeOf(c.dataverse.get(`${S.API}/solutions`));
        await inBackoff;
      });
      resume();
      const out = await read;
      assert.deepEqual(socket.handoffs, fence ? ['GET solutions'] : ['GET solutions', 'GET solutions']);
      assert.equal(out, fence ? REFUSED : 'ok');
    }
  });

  test(`gate run (${where}): an answer that arrives after the scope closed is recorded against the dispatch it was sent for`, async () => {
    for (const [status, ifMatch, expected] of [[204, null, 'dispatching'], [412, 'W/"1"', 'definitely-unsent']]) {
      const f = S.fakeEffectStore(sha256Of(E));
      f.effect.expectedVersion = ifMatch;
      let answer;
      const answered = new Promise((r) => { answer = r; });
      const socket = socketOf({ wait: () => answered, answer: () => ({ statusCode: status, headers: {}, body: '' }) });
      const w = world(E, { store: f.store, socket });
      let sent;
      await w.root.withScope(w.run.workflowEffect(f.effect), async (c) => {
        sent = codeOf(c.dataverse.patch(`${S.API}/workflows(${S.ROW_A})`, f.body, ifMatch ? { headers: { 'If-Match': ifMatch } } : {}));
        await turn();
        await turn();
      });
      assert.deepEqual(socket.handoffs, [`PATCH workflows(${S.ROW_A})`], 'handed off before the scope closed');
      answer();
      await sent;
      assert.equal(f.effect.state, expected);
      assert.deepEqual(f.marks, status === 204 ? ['dispatching effect-1'] : ['dispatching effect-1', 'definite-no-start effect-1']);
      assert.deepEqual(Array.from(w.run.lateEvidence()), []);
    }
  });

  test(`gate run (${where}): a reply settles only its own dispatch in its own attempt — a late 412 after the effect became unconfirmed, was dispatched again, or a new attempt began is kept as evidence and changes nothing`, async () => {
    const CASES = {
      'the effect became unconfirmed': { meanwhile: (f) => { f.effect.state = 'unconfirmed'; }, state: 'unconfirmed', token: 'ours' },
      'a newer dispatch': { meanwhile: (f) => { f.effect.dispatchToken = 'newer'; }, state: 'dispatching', token: 'newer' },
      'a new attempt': { meanwhile: (_f, w) => { w.run.newAttempt(); }, state: 'dispatching', token: 'ours' },
    };
    for (const [name, c] of Object.entries(CASES)) {
      const f = S.fakeEffectStore(sha256Of(E));
      f.effect.expectedVersion = 'W/"1"';
      let answer;
      let sentFor = null;
      const answered = new Promise((r) => { answer = r; });
      const w = world(E, { store: f.store, socket: socketOf({ wait: () => answered, answer: () => ({ statusCode: 412, headers: {}, body: '' }) }) });
      await w.root.withScope(w.run.workflowEffect(f.effect), async (v) => {
        const sent = codeOf(v.dataverse.patch(`${S.API}/workflows(${S.ROW_A})`, f.body, { headers: { 'If-Match': 'W/"1"' } }));
        await turn();
        await turn();
        const ours = f.effect.dispatchToken;
        sentFor = ours;
        c.meanwhile(f, w);
        answer();
        assert.equal(await sent, 'ok', 'the 412 is the caller\'s answer');
        assert.equal(f.effect.state, c.state, name);
        assert.equal(f.effect.dispatchToken, c.token === 'ours' ? ours : 'newer', name);
      });
      assert.deepEqual(f.marks, ['dispatching effect-1'], `${name}: no outcome was noted`);
      assert.deepEqual(Array.from(w.run.lateEvidence(), (e) => [e.token, e.status, e.dispatchToken === sentFor]), [['effect-1', 412, true]], `${name}: kept with the dispatch it was sent for`);
    }
  });

  test(`gate run (${where}): a request stopped after its effect was marked is unconfirmed, with a fact that it was not handed off, whatever a layer above the fence answered for it — and the next run does not send it again (control: a 412 the socket answered is definitely unsent, and sent again)`, async () => {
    // `above`: the status a wrapper above the fence answers for the request itself, never handing it on; null hands it on.
    const CASES = {
      'its scope closed while the mark was held': { hold: true, above: null },
      'a layer above the fence answered 412': { hold: false, above: 412 },
      'a layer above the fence answered 204': { hold: false, above: 204 },
      'the socket answered 412 (control)': { hold: false, above: null },
    };
    const patch = (v, f) => codeOf(v.dataverse.patch(`${S.API}/workflows(${S.ROW_A})`, f.body, { headers: { 'If-Match': 'W/"1"' } }));
    const r = {};
    for (const [name, c] of Object.entries(CASES)) {
      const f = S.fakeEffectStore(sha256Of(E));
      f.effect.expectedVersion = 'W/"1"';
      const release = c.hold ? holdMark(f) : null;
      const wrap = (fence) => (c.above === null ? fence : async () => ({ statusCode: c.above, headers: {}, body: '' }));
      const w = world(E, { store: f.store, socket: socketOf({ answer: () => ({ statusCode: 412, headers: {}, body: '' }) }), wrap });
      let sent;
      await w.root.withScope(w.run.workflowEffect(f.effect), async (v) => {
        sent = patch(v, f);
        if (c.hold) {
          await turn();
          await turn();
        } else await sent;
      });
      if (release) release();
      await sent;
      await w.run.drain();
      const facts = typeof w.run.notHandedOff === 'function' ? Array.from(w.run.notHandedOff(), (e) => [e.token, e.status, e.handedOff, e.dispatchToken === f.effect.dispatchToken]) : 'none';
      const state = f.effect.state;
      const next = world(E, { store: f.store });
      await next.root.withScope(next.run.workflowEffect(f.effect), (v) => patch(v, f));
      r[name] = [w.socket.handoffs.length, state, facts, next.socket.handoffs.length];
    }
    assert.deepEqual(r, {
      'its scope closed while the mark was held': [0, 'unconfirmed', [['effect-1', null, false, true]], 0],
      'a layer above the fence answered 412': [0, 'unconfirmed', [['effect-1', 412, false, true]], 0],
      'a layer above the fence answered 204': [0, 'unconfirmed', [['effect-1', 204, false, true]], 0],
      'the socket answered 412 (control)': [1, 'definitely-unsent', [], 1],
    });
  });

  test(`gate run (${where}): a workflow effect whose view is cancelled while it is screened is not marked — nothing nobody sent becomes a debt (control: screened in an open view, it is marked and leaves)`, async () => {
    const r = {};
    for (const cancelIt of [true, false]) {
      const f = S.fakeEffectStore(sha256Of(E));
      const before = f.effect.state;
      let view = null;
      let w = null;
      w = world(E, { store: f.store, gate: (g) => ({ ...g, screen: (req) => { const out = g.screen(req); if (cancelIt && view) w.run.cancel(view); return out; } }) });
      const out = await codeOf(w.root.withScope(w.run.workflowEffect(f.effect), (v) => { view = v; return codeOf(v.dataverse.patch(`${S.API}/workflows(${S.ROW_A})`, f.body)); }));
      await w.run.drain();
      r[cancelIt ? 'cancelled' : 'control'] = [out, w.socket.handoffs.length, f.effect.state === before ? 'as it was' : f.effect.state, f.marks.slice()];
    }
    assert.deepEqual(r, {
      cancelled: ['ok', 0, 'as it was', []],
      control: ['ok', 1, 'dispatching', ['dispatching effect-1']],
    });
  });

  test(`gate run (${where}): a handed-off effect is settled by the reply of the attempt that left, never by what a layer above the fence made of it — only the socket's own complete 412 makes it definitely unsent`, async () => {
    // `socket`: the status the socket answers; `above`: what a wrapper above the fence answers instead — a status it puts in
    // place of the socket's once that came (`then`), or one it answers before the socket's reply came (`early`).
    const CASES = {
      'the socket answered 204, a layer above answered 412': { socket: 204, above: { then: 412 } },
      'the socket answered 412, a layer above answered 204': { socket: 412, above: { then: 204 } },
      'a layer above answered 412 before the socket answered 204': { socket: 204, above: { early: 412 } },
      'the socket answered 412 (control)': { socket: 412, above: null },
      'the socket answered 204 (control)': { socket: 204, above: null },
    };
    const patch = (v, f) => codeOf(v.dataverse.patch(`${S.API}/workflows(${S.ROW_A})`, f.body, { headers: { 'If-Match': 'W/"1"' } }));
    const r = {};
    for (const [name, c] of Object.entries(CASES).flatMap(([n, c]) => [[`${n}, at the fence`, c], [`${n}, through a decision`, { ...c, decided: true }]])) {
      const f = S.fakeEffectStore(sha256Of(E));
      f.effect.expectedVersion = 'W/"1"';
      let late = null;
      const wrap = (fence) => (c.above === null ? fence
        : c.above.then ? async (req) => ({ ...(await fence(req)), statusCode: c.above.then })
          : async (req) => { late = fence(req); return { statusCode: c.above.early, headers: {}, body: '' }; });
      const w = world(E, { store: f.store, socket: socketOf({ answer: () => ({ statusCode: c.socket, headers: {}, body: '' }) }), wrap, decided: c.decided === true });
      await w.root.withScope(w.run.workflowEffect(f.effect), (v) => patch(v, f));
      if (late) await late;
      await w.run.drain();
      const answers = Array.from(w.run.effectAnswers(), (e) => [e.status, e.handedOff]);
      const state = f.effect.state;
      const next = world(E, { store: f.store });
      await next.root.withScope(next.run.workflowEffect(f.effect), (v) => patch(v, f));
      r[name] = [w.socket.handoffs.length, state, answers, next.socket.handoffs.length];
    }
    const EXPECTED = {
      'the socket answered 204, a layer above answered 412': [1, 'dispatching', [[204, true]], 0],
      'the socket answered 412, a layer above answered 204': [1, 'definitely-unsent', [[412, true]], 1],
      'a layer above answered 412 before the socket answered 204': [1, 'unconfirmed', [[null, true]], 0],
      'the socket answered 412 (control)': [1, 'definitely-unsent', [[412, true]], 1],
      'the socket answered 204 (control)': [1, 'dispatching', [[204, true]], 0],
    };
    assert.deepEqual(r, Object.fromEntries(Object.entries(EXPECTED).flatMap(([n, v]) => [[`${n}, at the fence`, v], [`${n}, through a decision`, v]])));
  });

  test(`gate run (${where}): a handed-off effect is settled by what its attempt's reply was when it came — a layer above that edits the very reply object afterwards changes nothing, an incomplete 412 proves nothing, and the port's thenable is read once`, async () => {
    // `edit`: the status a wrapper above the fence writes into the reply object the fence handed it (no copy); `incomplete`:
    // the socket's 412 says its response was cut off; `thenable`: the socket answers a bare thenable whose `then` may be read once.
    const CASES = {
      'the socket answered 204, a layer above edited it to 412': { socket: 204, edit: 412 },
      'the socket answered 412, a layer above edited it to 204': { socket: 412, edit: 204 },
      'the socket answered an incomplete 412': { socket: 412, incomplete: true },
      'the socket answered 412 through a thenable read once': { socket: 412, thenable: true },
      'the socket answered 204 through a thenable read once': { socket: 204, thenable: true },
    };
    const patch = (v, f) => codeOf(v.dataverse.patch(`${S.API}/workflows(${S.ROW_A})`, f.body, { headers: { 'If-Match': 'W/"1"' } }));
    const r = {};
    for (const [name, c] of Object.entries(CASES).flatMap(([n, c]) => [[`${n}, at the fence`, c], [`${n}, through a decision`, { ...c, decided: true }]])) {
      const f = S.fakeEffectStore(sha256Of(E));
      f.effect.expectedVersion = 'W/"1"';
      const socket = socketOf({ answer: () => ({ statusCode: c.socket, headers: {}, body: '', ...(c.incomplete ? { incompleteResponse: true } : {}) }) });
      let reads = 0;
      const request = !c.thenable ? socket.request : (req) => {
        const answer = socket.request(req);
        const t = {};
        Object.defineProperty(t, 'then', { get() { reads += 1; if (reads > 1) throw new Error('its then was read twice'); return (ok, ko) => answer.then(ok, ko); } });
        return t;
      };
      const wrap = (fence) => (c.edit ? async (req) => { const res = await fence(req); res.statusCode = c.edit; return res; } : fence);
      const w = world(E, { store: f.store, socket: { ...socket, request }, wrap, decided: c.decided === true });
      const out = await w.root.withScope(w.run.workflowEffect(f.effect), (v) => patch(v, f));
      await w.run.drain();
      const answers = Array.from(w.run.effectAnswers(), (e) => [e.status, e.handedOff, e.accepted]);
      const state = f.effect.state;
      const next = world(E, { store: f.store });
      await next.root.withScope(next.run.workflowEffect(f.effect), (v) => patch(v, f));
      r[name] = [out, socket.handoffs.length, state, answers, next.socket.handoffs.length, ...(c.thenable ? [reads] : [])];
    }
    const EXPECTED = {
      'the socket answered 204, a layer above edited it to 412': ['ok', 1, 'dispatching', [[204, true, true]], 0],
      'the socket answered 412, a layer above edited it to 204': ['ok', 1, 'definitely-unsent', [[412, true, true]], 1],
      'the socket answered an incomplete 412': ['ok', 1, 'unconfirmed', [[412, true, true]], 0],
      'the socket answered 412 through a thenable read once': ['ok', 1, 'definitely-unsent', [[412, true, true]], 1, 1],
      'the socket answered 204 through a thenable read once': ['ok', 1, 'dispatching', [[204, true, true]], 0, 1],
    };
    assert.deepEqual(r, Object.fromEntries(Object.entries(EXPECTED).flatMap(([n, v]) => [[`${n}, at the fence`, v], [`${n}, through a decision`, v]])));
  });

  test(`gate run (${where}): a handed-off effect is settled by its reply's final settlement, which no store's lease is handed — a lease that edits the reply, a thenable adopting a promise that says 412 but brings 204 or that rejects with null, and a cut-off 412 whose error is not words prove no replay`, async () => {
    // `lease`: an attempt window is open whose store's hold edits to 412 whatever its hand-off returned, once that came (the
    // window's facets engage only at the fence); `adopt`: the socket answers a bare thenable, read once, called once, that
    // resolves with a promise — one carrying `statusCode: 412` and fulfilling with 204, or `Promise.reject(null)`; `reply`:
    // what the socket answers.
    const CASES = {
      'a window\'s lease edits the 204 its hand-off returned to 412': { lease: true, fence: true },
      'a window\'s lease that edits nothing (control)': { lease: false, fence: true },
      'a thenable adopting a promise that says 412 and brings 204': { adopt: 'says 412' },
      'a thenable adopting a rejection with null': { adopt: 'reject null' },
      'a cut-off 412 whose error is an empty list': { reply: { statusCode: 412, headers: {}, body: '', incompleteResponse: true, error: [] } },
    };
    const patch = (v, f) => codeOf(v.dataverse.patch(`${S.API}/workflows(${S.ROW_A})`, f.body, { headers: { 'If-Match': 'W/"1"' } }));
    const r = {};
    const forms = ([n, c]) => (c.fence ? [[n, c]] : [[`${n}, at the fence`, c], [`${n}, through a decision`, { ...c, decided: true }]]);
    for (const [name, c] of Object.entries(CASES).flatMap(forms)) {
      const f = S.fakeEffectStore(sha256Of(E));
      f.effect.expectedVersion = 'W/"1"';
      const socket = socketOf({ answer: () => (c.reply ? { ...c.reply } : { statusCode: 204, headers: {}, body: '' }) });
      const request = !c.adopt ? socket.request : (req) => {
        const answer = socket.request(req);
        let reads = 0;
        const t = {};
        Object.defineProperty(t, 'then', {
          get() {
            reads += 1;
            if (reads > 1) throw new Error('its then was read twice');
            return (ok) => answer.then((res) => ok(c.adopt === 'says 412' ? Object.assign(Promise.resolve(res), { statusCode: 412 }) : Promise.reject(null)));
          },
        });
        return t;
      };
      const w = world(E, { store: f.store, socket: { ...socket, request }, decided: c.decided === true, ...(c.fence ? { dispatch: D_KIT } : {}) });
      if (c.fence) {
        const holdEpoch = (token, epoch, handOff) => {
          const out = handOff();
          if (c.lease && out && typeof out.then === 'function') out.then((res) => { if (res) res.statusCode = 412; });
          return out;
        };
        w.run.openAttemptWindow({ noteAttemptDispatch() {}, noteAttemptNotStarted() {}, holdEpoch }, 'attempt-1', 1);
      }
      await w.root.withScope(w.run.workflowEffect(f.effect), (v) => patch(v, f));
      await w.run.drain();
      const answers = Array.from(w.run.effectAnswers(), (e) => [e.status, e.handedOff, e.accepted]);
      const state = f.effect.state;
      const next = world(E, { store: f.store });
      await next.root.withScope(next.run.workflowEffect(f.effect), (v) => patch(v, f));
      r[name] = [socket.handoffs.length, state, answers, next.socket.handoffs.length];
    }
    const EXPECTED = {
      'a window\'s lease edits the 204 its hand-off returned to 412': [1, 'dispatching', [[204, true, true]], 0],
      'a window\'s lease that edits nothing (control)': [1, 'dispatching', [[204, true, true]], 0],
      'a thenable adopting a promise that says 412 and brings 204': [1, 'dispatching', [[204, true, true]], 0],
      'a thenable adopting a rejection with null': [1, 'unconfirmed', [[null, true, null]], 0],
      'a cut-off 412 whose error is an empty list': [1, 'unconfirmed', [[412, true, true]], 0],
    };
    assert.deepEqual(r, Object.fromEntries(Object.entries(EXPECTED).flatMap(([n, v]) => forms([n, CASES[n]]).map(([k]) => [k, v]))));
  });

  test(`gate run (${where}): each answer of a marked effect keeps three facts apart — handed to the port, accepted by it (its call returned without a throw), dispatched (the port's own evidence) — and none of them makes the effect sendable again`, async () => {
    // `port`: what the captured port method does with the request; `above`: a status a wrapper above the fence answers itself.
    const stamped = (kind) => () => E.evidence.stampAnswerEvidence({ error: `the port said ${kind}` }, { kind, cause: 'cancelled', diagnosed: false });
    const CASES = {
      'the socket answered 204': { port: null },
      'the port answered that nothing left': { port: stamped('not-sent') },
      'the port answered no answer': { port: stamped('no-answer') },
      'the port threw at once': { port: 'throw' },
      // An async function turns its port's throw into a rejection (as legacy-request.js sendCall does): the call returned,
      // and that is not the port's acceptance.
      'the port threw inside an async layer': { port: 'reject' },
      // A rejection is a rejection whatever it rejects with: the port's acceptance is never read from the value.
      'the port rejected with null': { port: 'reject null' },
      'a layer above the fence answered 204': { above: 204 },
    };
    const r = {};
    for (const [name, c] of Object.entries(CASES).flatMap(([n, c]) => [[n, c], [`${n}, through a decision`, { ...c, decided: true }]])) {
      const f = S.fakeEffectStore(sha256Of(E));
      f.effect.expectedVersion = 'W/"1"';
      const socket = socketOf();
      const port = c.port === 'throw' ? (req) => { socket.handoffs.push(`${req.method} ${pathOf(req.url)}`); throw new Error('the port threw'); }
        : c.port === 'reject' ? async (req) => { socket.handoffs.push(`${req.method} ${pathOf(req.url)}`); throw new Error('the port threw'); }
        : c.port === 'reject null' ? (req) => { socket.handoffs.push(`${req.method} ${pathOf(req.url)}`); return Promise.reject(null); }
        : c.port ? (req) => { socket.handoffs.push(`${req.method} ${pathOf(req.url)}`); return Promise.resolve(c.port()); } : socket.request;
      const wrap = (fence) => (c.above ? async () => ({ statusCode: c.above, headers: {}, body: '' }) : fence);
      const w = world(E, { store: f.store, socket: { ...socket, request: port }, wrap, decided: c.decided === true });
      await w.root.withScope(w.run.workflowEffect(f.effect), (v) => codeOf(v.dataverse.patch(`${S.API}/workflows(${S.ROW_A})`, f.body, { headers: { 'If-Match': 'W/"1"' } })));
      await w.run.drain();
      const facts = typeof w.run.effectAnswers === 'function' ? Array.from(w.run.effectAnswers(), (e) => [e.status, e.handedOff, e.accepted, e.dispatched]) : 'none';
      const state = f.effect.state;
      const next = world(E, { store: f.store });
      await next.root.withScope(next.run.workflowEffect(f.effect), (v) => codeOf(v.dataverse.patch(`${S.API}/workflows(${S.ROW_A})`, f.body, { headers: { 'If-Match': 'W/"1"' } })));
      r[name] = [socket.handoffs.length, state, facts, next.socket.handoffs.length];
    }
    // Dispatched is never inferred from a status: no port gives evidence of bytes written yet, so a 204 leaves it unknown.
    const EXPECTED = {
      'the socket answered 204': [1, 'dispatching', [[204, true, true, null]], 0],
      'the port answered that nothing left': [1, 'unconfirmed', [[null, true, true, false]], 0],
      'the port answered no answer': [1, 'unconfirmed', [[null, true, true, null]], 0],
      'the port threw at once': [1, 'unconfirmed', [[null, true, false, null]], 0],
      'the port threw inside an async layer': [1, 'unconfirmed', [[null, true, null, null]], 0],
      'the port rejected with null': [1, 'unconfirmed', [[null, true, null, null]], 0],
      'a layer above the fence answered 204': [0, 'unconfirmed', [[204, false, false, false]], 0],
    };
    assert.deepEqual(r, Object.fromEntries(Object.entries(EXPECTED).flatMap(([n, v]) => [[n, v], [`${n}, through a decision`, v]])));
  });

  test(`gate run (${where}): pending work is counted per facet; revocation, draining and the end of a window are three different things`, async () => {
    const gate = S.deferred();
    const w = world(E, { socket: socketOf({ wait: () => gate.promise }) });
    const window = w.run.openWindow();
    const sent = [];
    await w.root.withScope(w.run.configurationWrite(), async (c) => {
      sent.push(codeOf(c.dataverse.post(`${S.API}/customapis`, {})));
      await turn();
    });
    sent.push(codeOf(w.root.dataverse.get(`${S.API}/solutions`)));
    await turn();
    assert.deepEqual([w.run.pending(), w.run.pending('configurationWrite'), w.run.pending('workflowEffect')], [2, 1, 0]);
    assert.deepEqual([window.count, window.ended], [1, false], 'the create, not the read, was handed off inside the window');
    window.end();
    sent.push(codeOf(w.root.dataverse.post(`${S.API}/accounts`, {})));
    await turn();
    assert.deepEqual([window.count, window.ended], [1, true], 'an ended window counts nothing more, and revoked nothing: the root still sends');
    const second = w.run.openWindow();
    w.run.cancel();
    assert.equal(second.ended, false, 'revocation does not end a window');
    assert.equal(w.run.pending(), 3, 'nor does it settle what already left');
    let drained = false;
    const draining = w.run.drain('configurationWrite').then(() => { drained = true; });
    await turn();
    assert.equal(drained, false);
    gate.resolve();
    await draining;
    assert.equal(w.run.pending('configurationWrite'), 0);
    assert.deepEqual(await Promise.all(sent), ['ok', 'ok', 'ok']);
    await w.run.drain();
    assert.equal(w.run.pending(), 0);
  });

  test(`gate run (${where}): drain settles once every request the views handed on has settled`, async () => {
    let release;
    const socket = socketOf({ wait: () => new Promise((r) => { release = r; }) });
    const w = world(E, { socket });
    let done = false;
    const sent = w.root.dataverse.get(`${S.API}/z`).then(() => { done = true; });
    const drained = w.run.drain().then(() => done);
    await turn();
    release();
    assert.equal(await drained, true);
    await sent;
  });

  // Authority is issued for one attempt: a handle, a child scope and an unspent ticket of an attempt that is over carry
  // nothing into the next one; the root, which belongs to the run, goes on sending.
  test(`gate run (${where}): a handle, a child scope and a lifted ticket of an attempt that is over are refused in the next one (control: in their own attempt they are not)`, async () => {
    const w = world(E);
    const stale = w.run.configurationWrite();
    w.run.newAttempt();
    const r = { handle: refusalNow(() => w.root.withScope(stale, async () => {})) };
    await w.root.withScope(w.run.configurationWrite(), async (c) => {
      r.before = await refusal(c.dataverse.post(`${S.API}/before`, {}));
      w.run.newAttempt();
      r.send = await refusal(c.dataverse.post(`${S.API}/after`, {}));
      r.open = await refusal(c.withScope(w.run.configurationWrite(), async () => 'opened'));
      r.root = await refusal(w.root.dataverse.post(`${S.API}/root`, {}));
    });
    // A ticket a view issued but whose call never reached the client, posted on the client itself later: in the next
    // attempt it is refused for its attempt, and in its own (the control) as a borrowed ticket — never sent either way.
    for (const next of [false, true]) {
      let captured = null;
      const v = world(E, { viewClients: (c) => ({ ...c, dataverse: { get: c.dataverse.get, post: (_url, _body, options) => { captured = E.scope.scopeOf(options); return Promise.resolve(); } } }) });
      await v.root.dataverse.post(`${S.API}/kept`, {});
      if (next) v.run.newAttempt();
      r[next ? 'lifted' : 'lifted, control'] = [await refusal(v.clients.dataverse.post(`${S.API}/lifted`, {}, E.scope.withRequestScope({}, captured))), v.socket.handoffs.length];
    }
    assert.deepEqual(r, {
      handle: `${REFUSED}: a configurationWrite scope was not opened: its handle was minted in an attempt of the run that is over`,
      before: 'ok',
      send: `${REFUSED}: a POST was not sent: its scope was opened in an attempt of the run that is over`,
      open: `${REFUSED}: a configurationWrite scope was not opened: the scope it was opened from belongs to an attempt of the run that is over`,
      root: 'ok',
      lifted: [`${REFUSED}: a request was not sent: its scope was issued in an attempt of the run that is over`, 0],
      'lifted, control': [`${REFUSED}: a request was not sent: its ticket is not on the options its own call handed on`, 0],
    });
    assert.deepEqual(w.socket.handoffs, ['POST before', 'POST root']);
  });

  // The fence holds a workflow effect's send to the dispatch its own mark minted — never to one read back from the record —
  // and asks again whether the record is still the effect it was screened as and whether another change of its row
  // became uncertain. (A workflow effect is sent once: the client re-sends it for nothing, so a re-send could only come
  // from a wrapper above the fence, which the fence refuses as already handed off.)
  test(`gate run (${where}): a workflow effect leaves only for the dispatch its mark minted, as the effect it was screened as, while no other change of its row is uncertain — after its mark and after every wrapper above the fence`, async () => {
    const CASES = {
      'its record holds another dispatch once the mark applied': {
        mark: (f, base) => (t, d) => Promise.resolve().then(() => { base(t, d); f.effect.dispatchToken = 'replaced'; }),
        out: `kept ${MISMATCH}: a workflow effect was not sent: its record holds another dispatch than the one its mark recorded after its dispatch was marked`,
        sends: 0,
      },
      'another change of its row became uncertain during the mark': {
        others: [{ token: 'effect-2', attemptToken: 'attempt-1', rowId: S.ROW_A, effect: 'state', state: 'definitely-unsent' }],
        mark: (f, base) => (t, d) => Promise.resolve().then(() => { base(t, d); f.others[0].state = 'unconfirmed'; }),
        out: `${MISMATCH}: the body of businessRules "r1" was not sent: another change of workflow ${S.ROW_A} may have been sent and is not yet confirmed`,
        sends: 0,
      },
      'its persisted effect changed during the mark': {
        mark: (f, base) => (t, d) => Promise.resolve().then(() => { base(t, d); f.effect.expectedVersion = 'W/"9"'; }),
        out: `${MISMATCH}: the body of businessRules "r1" was not sent: its record is no longer the effect it was screened as`,
        sends: 0,
      },
      'its record holds another dispatch when a wrapper above the fence hands it on': {
        wrap: (f) => (r) => (req) => { f.effect.dispatchToken = 'replaced'; return r(req); },
        out: `${MISMATCH}: the body of businessRules "r1" was not sent: its record is no longer the dispatch it was marked for`,
        sends: 0,
      },
    };
    const results = {};
    const expected = {};
    for (const [name, c] of Object.entries(CASES)) {
      const f = S.fakeEffectStore(sha256Of(E), { others: c.others || [] });
      if (c.mark) f.store.markEffectDispatching = c.mark(f, f.store.markEffectDispatching.bind(f.store));
      const socket = socketOf();
      const w = world(E, { store: f.store, socket, wrap: c.wrap ? c.wrap(f) : (r) => r });
      // A refusal at the handoff is the caller's; a record that moved under the mark fails the mark, which the scope keeps.
      const out = await w.root.withScope(w.run.workflowEffect(f.effect), (v) => refusal(v.dataverse.patch(`${S.API}/workflows(${S.ROW_A})`, f.body)))
        .then((v) => v, (e) => `kept ${e.code}: ${e.message}`);
      results[name] = [out, socket.handoffs.length];
      expected[name] = [c.out, c.sends];
    }
    assert.deepEqual(results, expected);
  });

  // The screen reads the headers the request leaves with: the client's default Content-Type included, and nothing a wrapper
  // above the fence rewrote after the screen.
  test(`gate run (${where}): what is screened is what leaves, headers included — the client's Content-Type is screened, and a rewritten Content-Type is not handed off (control: without the fence it is)`, async () => {
    const screened = [];
    const w = world(E, { gate: (g) => ({ ...g, screen: (facts) => { screened.push(valueOf(facts.headers, 'content-type')); return g.screen(facts); } }) });
    const sent = [];
    const seeing = world(E, { wrap: (r) => (req) => { sent.push(valueOf(req.headers, 'content-type')); return r(req); } });
    for (const v of [w, seeing]) {
      await v.root.dataverse.post(`${S.API}/json`, { a: 1 });
      await v.root.dataverse.patchRaw(`${S.API}/bytes`, Uint8Array.from([1, 2]), {});
    }
    const r = { screened, sent };
    for (const fence of [true, false]) {
      const rewrite = (fenced) => (req) => fenced(E.scope.withRequestScope({ ...req, headers: { ...req.headers, 'Content-Type': 'text/plain' } }, E.scope.scopeOf(req)));
      const v = world(E, { fence, wrap: rewrite });
      r[fence ? 'rewritten' : 'rewritten, control'] = [await refusal(v.root.dataverse.post(`${S.API}/x`, { a: 1 })), v.socket.handoffs.length];
    }
    assert.deepEqual(r, {
      screened: ['application/json; charset=utf-8', 'application/octet-stream'],
      sent: ['application/json; charset=utf-8', 'application/octet-stream'],
      rewritten: [handoffRefused('it is not the request that was screened (its content-type changed)'), 0],
      'rewritten, control': ['ok', 1],
    });
    assert.deepEqual(w.socket.handoffs, ['POST json', 'PATCH bytes']);
  });

  // The caller's headers are read ONCE, into one canonical snapshot: each own enumerable name, its value read once, one
  // entry per name whatever its spelling (the client's own spelling of a name it knows), conflicting spellings refused by
  // name before anything is sent. The screen, every re-check, every re-send and the handoff use that snapshot, and the
  // client builds the request from it: a header that answers differently each time it is read is one value, and a name
  // given twice in agreement leaves as one key.
  test(`gate run (${where}): the caller's headers are read once into one canonical snapshot — a header that changes between reads is one value; duplicate and mixed-case names leave as one key when they agree, and are refused unsent when they do not`, async () => {
    // A header whose every read answers the next of `values`, and the number of reads.
    const flipping = (name, values) => {
      let n = 0;
      return { headers: Object.defineProperty({}, name, { enumerable: true, get: () => values[n++ % values.length] }), reads: () => n };
    };
    const CONDITIONAL = {
      'if-match': (v, headers) => v.patch(`${S.API}/x`, {}, { headers }),
      'if-none-match': (v, headers) => v.get(`${S.API}/x`, { headers }),
      'content-type': (v, headers) => v.post(`${S.API}/x`, { a: 1 }, { headers }),
    };
    const CANONICAL = { 'if-match': 'If-Match', 'if-none-match': 'If-None-Match', 'content-type': 'Content-Type' };
    const SPELLED = { 'if-match': ['If-Match', 'IF-MATCH', 'iF-mAtCh'], 'if-none-match': ['If-None-Match', 'if-none-match', 'IF-None-MATCH'], 'content-type': ['Content-Type', 'content-type', 'CONTENT-type'] };
    const VALUES = { 'if-match': ['W/"1"', 'W/"2"'], 'if-none-match': ['"v1"', '"v2"'], 'content-type': ['application/json; charset=utf-8', 'text/plain'] };
    const keysOf = (headers, name) => Object.keys(headers || {}).filter((k) => k.toLowerCase() === name);
    const results = {};
    const expected = {};
    for (const [name, send] of Object.entries(CONDITIONAL)) {
      const [one, two] = VALUES[name];
      const [plain, upper, mixed] = SPELLED[name];
      // label -> [the headers and their read count (made afresh for each send), the one value the header leaves with, or null: refused]
      const CASES = {
        'changing between reads': [() => flipping(plain, [one, two]), one],
        'named twice, different values': [() => ({ headers: { [plain]: one, [upper]: two } }), null],
        'named twice, one value': [() => ({ headers: { [plain]: one, [upper]: one } }), one],
        'mixed case, once': [() => ({ headers: { [mixed]: one } }), one],
      };
      for (const [label, [make, leaves]] of Object.entries(CASES)) {
        const screened = [];
        const sent = [];
        const socket = socketOf();
        const w = world(E, {
          socket: { ...socket, request: (req) => { sent.push(keysOf(req.headers, name).map((k) => `${k}: ${req.headers[k]}`)); return socket.request(req); } },
          gate: (g) => ({ ...g, screen: (facts) => { screened.push(valuesOf(facts.headers, name)); return g.screen(facts); } }),
        });
        const given = make();
        const out = await refusal(send(w.root.dataverse, given.headers));
        // What became of the request, every key and value of the header as it left (none when nothing left), what was
        // screened, and how often a changing header was read.
        results[`${name}, ${label}`] = [out === 'ok' ? 'sent' : out, sent.length ? sent : null, screened, given.reads ? given.reads() : '-'];
        expected[`${name}, ${label}`] = leaves === null
          ? [`${REFUSED}: a request was not sent: its ${name} is named more than once, with different values (${plain}, ${upper})`, null, [], '-']
          : ['sent', [[`${CANONICAL[name]}: ${leaves}`]], [[leaves]], given.reads ? 1 : '-'];
      }
    }
    // The client adds its own Content-Type only when the request has none: a caller's lowercase one is the request's
    // Content-Type, and leaves as the one key, agreeing with the client's default or not.
    for (const [label, value] of [['agrees', 'application/json; charset=utf-8'], ['disagrees', 'text/plain']]) {
      const sent = [];
      const socket = socketOf();
      const w = world(E, { socket: { ...socket, request: (req) => { sent.push(keysOf(req.headers, 'content-type').map((k) => `${k}: ${req.headers[k]}`)); return socket.request(req); } } });
      results[`content-type spelled lowercase, ${label} with the client's`] = [await refusal(w.root.dataverse.post(`${S.API}/x`, { a: 1 }, { headers: { 'content-type': value } })), sent];
      expected[`content-type spelled lowercase, ${label} with the client's`] = ['ok', [[`Content-Type: ${value}`]]];
    }
    assert.deepEqual(results, expected);
  });

  // The snapshot is the only read: a getter on every header, and on the options' `headers` itself, is run once across the
  // screen, the re-check at each handoff, a 401 re-send and a re-send after a 503 — and every handoff carries the snapshot.
  test(`gate run (${where}): a getter on every caller header runs exactly once across screening, every re-check, a 401 re-send, a status re-send and every handoff`, async () => {
    const counting = (entries) => {
      const reads = { headers: 0 };
      const headers = {};
      for (const [k, v] of entries) {
        reads[k] = 0;
        Object.defineProperty(headers, k, { enumerable: true, get: () => { reads[k] += 1; return v; } });
      }
      const options = Object.defineProperty({}, 'headers', { enumerable: true, get: () => { reads.headers += 1; return headers; } });
      return { options, reads };
    };
    const SENDS = {
      'PATCH, If-Match twice in agreement': [(v, o) => v.patch(`${S.API}/x`, { a: 1 }, o), [['If-Match', 'W/"1"'], ['if-match', 'W/"1"'], ['Prefer', 'return=representation'], ['X-Custom', 'c']]],
      'GET, If-None-Match': [(v, o) => v.get(`${S.API}/x`, o), [['If-None-Match', '"v1"'], ['Prefer', 'odata.include-annotations="*"']]],
    };
    const results = {};
    const expected = {};
    for (const [label, [send, entries]] of Object.entries(SENDS)) {
      const recheck = [];
      const sent = [];
      const statuses = [401, 503, 200];
      const socket = socketOf({ answer: (req, n) => ({ statusCode: statuses[n - 1], headers: {}, body: n === 3 && req.method === 'GET' ? '{}' : '' }) });
      const w = world(E, {
        socket: { ...socket, request: (req) => { sent.push(Object.entries(req.headers).filter(([k]) => k !== 'Authorization').map(([k, v]) => `${k}: ${v}`)); return socket.request(req); } },
        gate: (g) => ({ ...g, recheck: (facts, own) => { recheck.push(Object.keys(facts.headers).length); return g.recheck(facts, own); } }),
      });
      const { options, reads } = counting(entries);
      const out = await refusal(send(w.root.dataverse, options));
      const keys = [...new Set(entries.map(([k]) => (k.toLowerCase() === 'if-match' ? 'If-Match' : k)))];
      results[label] = { out, reads, handoffs: sent.length, rechecks: recheck.length, oneSnapshot: sent.every((s) => JSON.stringify(s) === JSON.stringify(sent[0])), keys: sent[0].filter((s) => keys.some((k) => s.startsWith(`${k}: `))) };
      expected[label] = {
        out: 'ok', reads: Object.fromEntries([['headers', 1], ...entries.map(([k]) => [k, 1])]), handoffs: 3, rechecks: 3, oneSnapshot: true,
        keys: keys.map((k) => `${k}: ${entries.find(([e]) => e.toLowerCase() === k.toLowerCase())[1]}`),
      };
    }
    assert.deepEqual(results, expected);
  });
  // An answer note, like a mark, answers nothing once it is recorded: any other answer, a throw of the gate while it
  // judges the reply, is a failure the scope keeps; and a note the store refuses because the record moved on while the
  // note waited (a 412 that would make an unconfirmed effect sendable again) changes nothing and is kept as evidence.
  test(`gate run (${where}): an answer note that answers a value, a gate that throws judging a reply, or a store that fails the note is kept as a failure; a 412 note the store refuses because the effect became unconfirmed or confirmed meanwhile is late evidence`, async () => {
    const send = async (f, w) => {
      const out = await w.root.withScope(w.run.workflowEffect(f.effect), async (v) => { await codeOf(v.dataverse.patch(`${S.API}/workflows(${S.ROW_A})`, f.body, { headers: { 'If-Match': 'W/"1"' } })); return 'swallowed'; })
        .then((v) => v, (e) => `${e.name}: ${e.message}`);
      return [out, w.run.failure() && w.run.failure().name];
    };
    const answer412 = () => socketOf({ answer: () => ({ statusCode: 412, headers: {}, body: '' }) });
    const effectStore = () => {
      const f = S.fakeEffectStore(sha256Of(E));
      f.effect.expectedVersion = 'W/"1"';
      return f;
    };
    const r = {};
    const valued = effectStore();
    valued.store.noteEffectOutcome = () => true;
    r.valued = await send(valued, world(E, { store: valued.store, socket: answer412() }));
    // The dispatch mark's answer is read inside the scope's latch too: one that is not "recorded" fails the scope though
    // its function swallowed the request's rejection, and nothing is sent.
    for (const [how, answer] of [['markedFalse', () => false], ['markedPromiseOfFalse', () => Promise.resolve(false)]]) {
      const marked = effectStore();
      const mark = marked.store.markEffectDispatching.bind(marked.store);
      marked.store.markEffectDispatching = (...a) => { mark(...a); return answer(); };
      const w = world(E, { store: marked.store, socket: answer412() });
      r[how] = [...(await send(marked, w)), w.socket.handoffs.length];
    }
    const judged = effectStore();
    let left = false;
    const throwing = world(E, {
      store: judged.store,
      socket: { ...answer412(), request: async () => { left = true; return { statusCode: 412, headers: {}, body: '' }; } },
      gate: (g) => ({ ...g, effectRecord: (t) => { if (left) throw Object.assign(new Error('the store is unreadable'), { name: 'StoreError' }); return g.effectRecord(t); } }),
    });
    r.judged = await send(judged, throwing);
    // The 412's note held by the store while the record moves on to `state`.
    const overtaken = async (state) => {
      const held = effectStore();
      const noting = S.deferred();
      const go = S.deferred();
      const base = held.store.noteEffectOutcome.bind(held.store);
      held.store.noteEffectOutcome = (...args) => { noting.resolve(); return go.promise.then(() => base(...args)); };
      const w = world(E, { store: held.store, socket: answer412() });
      const out = send(held, w);
      await noting.promise;
      held.effect.state = state;
      go.resolve();
      return [...(await out), held.effect.state, Array.from(w.run.lateEvidence(), (e) => [e.token, e.status, e.state])];
    };
    r.late = await overtaken('unconfirmed');
    r.confirmed = await overtaken('confirmed');
    const failing = effectStore();
    failing.store.noteEffectOutcome = () => { throw Object.assign(new Error('the store is unwritable'), { name: 'StoreError' }); };
    r.failed = await send(failing, world(E, { store: failing.store, socket: answer412() }));
    assert.deepEqual(r, {
      valued: ['TypeError: a mark answered boolean, not "recorded": a mark answers nothing once its change is recorded', 'TypeError'],
      markedFalse: ['TypeError: a mark answered boolean, not "recorded": a mark answers nothing once its change is recorded', 'TypeError', 0],
      markedPromiseOfFalse: ['TypeError: a mark answered boolean, not "recorded": a mark answers nothing once its change is recorded', 'TypeError', 0],
      judged: ['StoreError: the store is unreadable', 'StoreError'],
      // A late 412 does not make an unknown outcome sendable again.
      late: ['swallowed', null, 'unconfirmed', [['effect-1', 412, 'unconfirmed']]],
      // Nor does it fail the scope of an effect a read confirmed while the note waited: the reply came too late to matter.
      confirmed: ['swallowed', null, 'confirmed', [['effect-1', 412, 'confirmed']]],
      // A store that fails the note for itself is a failure the scope keeps.
      failed: ['StoreError: the store is unwritable', 'StoreError'],
    });
  });

  // The first required note that fails is the scope's outcome, kept on its owner — and only there: the caller is handed
  // the real reply (it was the service's, and is not replaced by the note's error), a sibling scope is not cancelled, and
  // the effect is left as the failed note left it, so nothing makes it sendable again (control: a note that is recorded).
  test(`gate run (${where}): a failed answer note latches on its scope — the caller still gets the real reply, a sibling is not cancelled, and the effect is not sent again`, async () => {
    const r = {};
    for (const how of ['note fails', 'control: note recorded']) {
      const f = S.fakeEffectStore(sha256Of(E));
      f.effect.expectedVersion = 'W/"1"';
      if (how === 'note fails') f.store.noteEffectOutcome = () => { throw Object.assign(new Error('the store is unwritable'), { name: 'StoreError' }); };
      const socket = socketOf({ answer: (req) => (/workflows/.test(req.url) ? { statusCode: 412, headers: {}, body: '' } : { statusCode: 204, headers: {}, body: '' }) });
      const w = world(E, { store: f.store, socket });
      let seen = null;
      const sibling = S.deferred();
      const scoped = w.root.withScope(w.run.workflowEffect(f.effect), async (v) => {
        try { seen = await v.dataverse.patch(`${S.API}/workflows(${S.ROW_A})`, f.body, { headers: { 'If-Match': 'W/"1"' } }).then((res) => (res ? res.status || res.statusCode : res)); } catch (e) { seen = e.message; }
        await sibling.promise;
        return 'swallowed';
      }).then((v) => v, (e) => `${e.name}: ${e.message}`);
      const otherOut = await w.root.withScope(w.run.configurationWrite(), (v) => codeOf(v.dataverse.post(`${S.API}/accounts`, {})));
      sibling.resolve();
      r[how] = [seen, await scoped, otherOut, f.effect.state, w.run.failure() && w.run.failure().name];
    }
    assert.deepEqual(r, {
      'note fails': [412, 'StoreError: the store is unwritable', 'ok', 'dispatching', 'StoreError'],
      'control: note recorded': [412, 'swallowed', 'ok', 'definitely-unsent', null],
    });
  });

  test(`gate run (${where}): pending work is counted per view — a scope's and every scope beneath it, never a sibling's — while its request is handed off`, async () => {
    const at = [];
    const views = {};
    let w;
    const socket = socketOf();
    w = world(E, {
      socket: {
        ...socket,
        request: (req) => {
          at.push([w.run.pending(), w.run.pending(w.root), w.run.pending(views.a), w.run.pending(views.inner), w.run.pending(views.b), w.run.pending('configurationWrite')]);
          return socket.request(req);
        },
      },
    });
    await w.root.withScope(w.run.configurationWrite(), (a) => {
      views.a = a;
      return w.root.withScope(w.run.configurationWrite(), async (b) => {
        views.b = b;
        await a.withScope(w.run.configurationWrite(), async (inner) => {
          views.inner = inner;
          await inner.dataverse.post(`${S.API}/x`, {});
        });
        await a.dataverse.post(`${S.API}/y`, {});
      });
    });
    assert.deepEqual(at, [[1, 1, 1, 1, 0, 1], [1, 1, 1, 0, 0, 1]]);
    assert.throws(() => w.run.pending({}), { name: 'TypeError' });
    assert.equal(w.run.pending(views.a), 0);
  });
}
