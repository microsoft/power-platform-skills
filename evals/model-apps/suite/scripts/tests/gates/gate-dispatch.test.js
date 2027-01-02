'use strict'; // @test area=gates layer=unit kind=behaviour
// The explicit dispatch facets (engine/gates/dispatch-facets.js) on the per-run object (engine/gates/gate-run.js) — the
// dashboard create receipt, the publish permit, the attempt windows and the publication screen — loaded normally and
// inside a bare V8 context (no AsyncLocalStorage, no URL). The pairs against the ambient route (the publication barrier's
// gate over the attempt send observer) are scripts/tests/gates/gate-pairs-dispatch.test.js; this file holds what the explicit
// side alone must do: its wiring faults, its fast path, the barrier's answers it refuses, and the hand-off table — every
// place the facets hand control to code that is not the gate's (derived from the source by helpers/hand-off-points.js)
// followed by a full re-validation before the next effect.

const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadBare } = require('../../../engine/tests/helpers/bare-vm.js');
const { nodeUrlFacts } = require('../../../engine/tests/helpers/node-url-facts.js');
const { dataverseOrigin } = require('../../../../../../plugins/model-apps/engine/contract/dataverse-origin.js');
const S = require('../../../engine/tests/helpers/scope-fixtures.js');
const D = require('../../../engine/tests/helpers/dispatch-fixtures.js');
const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
const crypto = require('node:crypto');
const HP = require('../../../engine/tests/helpers/hand-off-points.js');
const PT = require('../../../../../../plugins/model-apps/engine/gates/publish-trim.js');

const ENTRIES = {
  run: 'gates/gate-run.js',
  df: 'gates/dispatch-facets.js',
  L: 'context/scope-lineage.js',
  workflow: 'context/workflow-effect-gate.js',
  transport: 'transport/http-client.js',
  hooks: 'transport/send-hooks.js',
  ros: 'transport/read-only-session.js',
};
const loaded = Object.fromEntries(Object.entries(ENTRIES).map(([k, rel]) => [k, require(`../../../../../../plugins/model-apps/engine/${rel}`)]));
const bare = loadBare(ENTRIES);

const nodeHost = {
  sha256Hex: (text) => crypto.createHash('sha256').update(text, 'utf8').digest('hex'),
  newToken: () => crypto.randomUUID(),
  decodeText: (raw) => (typeof raw === 'string' ? raw : raw ? Buffer.from(raw).toString('utf8') : ''),
  pathnameOf: (url) => { try { return new URL(url, S.ORG).pathname; } catch { return null; } },
};
// A call's outcome: 'ok', or the status of a final answer that is not a success (the client resolves every final answer,
// a local 409 included, as { status, headers, body }) with its error's message, or the error it threw.
const refusal = async (p) => {
  try {
    const v = await p;
    return v && Number.isInteger(v.status) && v.status >= 300 ? `${v.status}: ${v.body && v.body.error ? v.body.error.message : ''}` : 'ok';
  } catch (e) { return `${e.code || e.statusCode || e.name}: ${e.message}`; }
};
const refusalNow = (fn) => { try { fn(); return 'ok'; } catch (e) { return `${e.code || e.name}: ${e.message}`; } };
const ticks = async (n = 5) => { for (let i = 0; i < n; i += 1) await new Promise((r) => setImmediate(r)); };
const ACCOUNT = Object.freeze({ type: 'table', table: 'account' });
const ROWS = `${S.API}/accounts`;
const NOT_STARTED = () => ({ statusCode: 400, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { code: '0x80040217', message: 'not found' } }) });
const last = (url) => new URL(url).pathname.split('/').pop();

// One fenced client of `run` (role dataverse), its socket writing `handoff <method> <segment>` to `log` (and the body to
// `bodies`) and answering `respond(req)` — a reply, a promise of one, or nothing for the default: 204 for a write, an
// empty collection for a read. `compose(admit)` makes the client's admitScope from the run's own admission (send-hooks'
// composeAdmission, as the engine composes read policies with it); the admission alone when absent.
function clientOf(E, run, log, bodies, respond, compose = null, url = null) {
  const connection = run.connection('dataverse');
  const request = async (req) => {
    log.push(`handoff ${req.method} ${last(req.url)}`);
    bodies.push(req.body);
    await new Promise((r) => setImmediate(r));
    const scripted = respond ? await respond(req) : null;
    if (scripted) return scripted;
    return req.method === 'GET' ? { statusCode: 200, headers: { 'content-type': 'application/json' }, body: '{"value":[]}' } : { statusCode: 204, headers: {}, body: '' };
  };
  const gate = E.workflow.createWorkflowEffectKit(nodeHost).createWorkflowEffectGate({ store: S.emptyEffectStore() });
  const decisions = connection.decisions({ workflowEffectGate: gate });
  return E.transport.createHttpClient(S.ORG, {
    getToken: () => 'test-token-0123456789abcdefghijklmnopqrstuvwxyz', request: connection.fence(request),
    sleep: async () => {}, random: () => 0, now: () => 0, url: url || { parse: nodeUrlFacts }, parseDate: Date.parse, dataverseOrigin, ...decisions,
    ...(compose ? { admitScope: compose(decisions.admitScope) } : {}),
  });
}
function world(E, { kit = D.D_KIT, respond = null, compose = null, url = null } = {}) {
  const run = E.run.createGateRun(kit ? { dispatch: kit } : undefined);
  const log = [];
  const bodies = [];
  const clients = { dataverse: clientOf(E, run, log, bodies, respond, compose, url) };
  return { run, root: run.views({ clients }), log, bodies };
}
// A store of the attempt records writing its notes to `log` (receipt dispatch notes answer one token per epoch).
const plainStore = (log, tag = '') => ({
  noteAttemptDispatch: (token) => { log.push(`note ${tag}dispatch ${token}`); },
  noteAttemptNotStarted: (token) => { log.push(`note ${tag}not-started ${token}`); },
  holdEpoch: (token, epoch, handOff) => handOff(),
  noteDashboardCreateDispatch: (token, { sendEpoch }) => { log.push(`note ${tag}receipt-dispatch ${token}`); return { dispatchToken: `dt-${sendEpoch}` }; },
  noteDashboardCreateAnswer: (token) => { log.push(`note ${tag}receipt-answer ${token}`); },
});
const permitOf = (log, over = {}) => ({ token: 'p1', scope: ACCOUNT, role: 'dataverse', onDispatch: () => { log.push('permit dispatch'); }, onWithheld: () => log.push('permit withheld'), onRefused: () => log.push('permit refused'), ...over });
const publish = (v, tables = ['account']) => v.dataverse.post(`${S.API}/PublishXml`, D.publishOf(tables));
const createForm = (v) => v.dataverse.post(D.FORMS, D.FORM);
let w0 = null;

for (const [where, E] of [['node', loaded], ['bare vm', bare.exports]]) {
  test(`dispatch facets (${where}): wiring faults — an incomplete kit, a facet of a run made without one, a bad window or receipt, a view not of the run, a permit with no barrier, a barrier with no screen`, async () => {
    assert.match(refusalNow(() => E.run.createGateRun({ dispatch: { ...D.D_KIT, createAnswered: null } })), /^TypeError: dispatch: the dispatch kit needs createAnswered/);
    const bareRun = world(E, { kit: null });
    assert.match(refusalNow(() => bareRun.run.openAttemptWindow(plainStore([]), 'a', 1)), /^TypeError: openAttemptWindow: the run was made without the dispatch kit/);
    assert.match(refusalNow(() => bareRun.run.runDashboardReceipt(bareRun.root, D.receiptOf(plainStore([])), () => null)), /^TypeError: runDashboardReceipt: the run was made without the dispatch kit/);
    const w = world(E);
    assert.match(refusalNow(() => w.run.openAttemptWindow({}, 'a', 1)), /^TypeError: openAttemptWindow: a window needs the store/);
    assert.match(refusalNow(() => w.run.openAttemptWindow(plainStore([]), 'a', 0)), /^TypeError: openAttemptWindow: a window's epoch/);
    for (const over of [{ bodySha256: 'abc' }, { rootId: 'not a guid' }, { sendEpoch: 0 }, { store: {} }]) {
      assert.match(refusalNow(() => w.run.runDashboardReceipt(w.root, D.receiptOf(plainStore([]), over), () => null)), /^TypeError: runDashboardReceipt: a store/, JSON.stringify(Object.keys(over)));
    }
    assert.match(refusalNow(() => w.run.runDashboardReceipt({ ...w.root }, D.receiptOf(plainStore([])), () => null)), /^TypeError: runDashboardReceipt: a view of this run is required/);
    assert.match(refusalNow(() => w.run.runPublishPermit(w.root, permitOf([]), () => null)), /^TypeError: runPublishPermit: the run has no publication barrier/);
    assert.match(refusalNow(() => w.run.bindPublicationBarrier({})), /^TypeError: bindPublicationBarrier: a publication barrier/);
    // A barrier whose screen lacks a method leaves the run unbound (and its pins unbound with it): the real one binds after.
    const real = createPublicationBarrier();
    const partial = Object.assign(Object.create(real), { publishScreen: () => ({ ...real.publishScreen(), screen: undefined }) });
    assert.match(refusalNow(() => w.run.bindPublicationBarrier(partial)), /^TypeError: bindPublicationBarrier: the barrier's publishScreen\(\) lacks screen; the run is not bound to it/);
    assert.match(refusalNow(() => w.run.runPublishPermit(w.root, permitOf([]), () => null)), /no publication barrier/);
    assert.equal(refusalNow(() => w.run.bindPublicationBarrier(real)), 'ok');
    assert.equal(refusalNow(() => w.run.bindPublicationBarrier(real)), 'ok', 'the same barrier again is a no-op');
    assert.match(refusalNow(() => w.run.bindPublicationBarrier(createPublicationBarrier())), /^Error: bindPublicationBarrier: the run is already bound to another publication barrier/);
    assert.match(refusalNow(() => w.run.bindPinBarrier(createPublicationBarrier())), /already bound to another publication barrier/, 'the pins were bound with it');
  });

  test(`dispatch facets (${where}): with no barrier, no window and no receipt the send leaves as the fence hands it — in the same turn, the socket's own answer; a read leaves so under open windows too, a write is counted first`, () => {
    const owner = {};
    const notes = [];
    const facets = (dispatch) => E.df.createDispatchFacets({
      dispatch, owner, currentAttempt: () => null, viewLineages: new WeakMap(), handoffRefused: (why) => new Error(why), still: () => {}, bindPin: () => {}, pinStop: () => null,
    });
    const lineage = E.L.rootLineage(owner);
    const out = { method: 'POST', url: ROWS };
    const answer = { socket: true };
    const again = () => { throw new Error('handed to the fence again'); };
    // The attempt's issuance, as gate-run.js notes it and hands it with the send: a write is marked only under it.
    const issued = Object.freeze({ token: 'token' });
    const admissionOf = (method) => ({ lineage, method, url: ROWS, body: { kind: 'none' }, issued });
    assert.equal(facets(null).send(admissionOf('POST'), out, null, again, (o) => (o === out ? answer : null)), answer, 'the socket\'s answer itself, not a promise of it');
    const f = facets(D.D_KIT);
    f.methods.openAttemptWindow(plainStore(notes), 'attempt-1', 1);
    const get = { method: 'GET', url: ROWS };
    assert.equal(f.send(admissionOf('GET'), get, null, again, (o) => (o.method === 'GET' && o.url === get.url ? answer : null)), answer);
    // HEAD and OPTIONS are reads too (request-snapshot.js READS, the classification the run's window count uses): they
    // leave as the fence hands them, noted on no attempt window.
    for (const method of ['HEAD', 'OPTIONS']) {
      const read = { method, url: ROWS };
      assert.equal(f.send(admissionOf(method), read, null, again, (o) => (o.method === method && o.url === ROWS ? answer : null)), answer, method);
    }
    assert.deepEqual(notes, [], 'a read is counted nowhere');
    const order = [];
    const passes = [];
    // Past the fast path the socket is handed a copy of what was checked (the facets keep theirs private).
    const resend = (c) => { passes.push(c); return f.send(admissionOf('POST'), out, c, resend, (o) => { order.push('leave'); return o !== out && o.url === out.url ? answer : null; }, issued); };
    const sent = resend(null);
    assert.ok(sent && typeof sent.then === 'function', 'a counted write is answered once its reply was read');
    assert.deepEqual([...notes, ...order], ['note dispatch attempt-1', 'leave'], 'counted before it left');
    assert.equal(passes.length, 2, 'handed to the fence again once marked');
    return sent.then((v) => assert.equal(v, answer));
  });

  test(`dispatch facets (${where}): the barrier's answers are read fail-closed — a "trim" that changes more than the body, leaves a stale Content-Length, a junk screen answer or a reply with no integer status is refused, nothing sent; control: a trim of the body alone, its Content-Length the new body's, is sent`, async () => {
    // The barrier's trim (host/publication-barrier.js screenPublish): the body, and a Content-Length it carried set to the
    // new body's byte length.
    const trimTo = (out, tables, length = true) => {
      const body = JSON.stringify(D.publishOf(tables));
      const headers = Object.fromEntries(Object.entries(out.headers).map(([k, v]) => [k, length && k.toLowerCase() === 'content-length' ? String(Buffer.byteLength(body)) : v]));
      return { req: { ...out, headers, body } };
    };
    const bad = {
      'another method': (s, out) => ({ req: { ...out, method: 'PUT' } }),
      'another header': (s, out) => ({ req: { ...out, headers: { ...out.headers, 'x-added': '1' } } }),
      'a stale Content-Length': (s, out) => trimTo(out, ['account'], false),
      'a junk answer': () => 42,
      'a reply with no status': () => ({ answer: { statusCode: '409' } }),
    };
    const run = async (screen) => {
      const w = world(E);
      const real = createPublicationBarrier();
      const port = real.publishScreen();
      w.run.bindPublicationBarrier(Object.assign(Object.create(real), { publishScreen: () => ({ ...port, screen: (out, except) => screen(port.screen(out, except), out) }) }));
      return { result: await refusal(publish(w.root, ['account', 'contact'])), w };
    };
    for (const [name, screen] of Object.entries(bad)) {
      const { result, w } = await run(screen);
      assert.match(result, /not a trim of the one it screened|neither a request nor a reply/, name);
      assert.deepEqual(w.log, [], `${name}: nothing sent`);
    }
    const { result, w } = await run((s, out) => (String(out.body).includes('contact') ? trimTo(out, ['account']) : s));
    assert.equal(result, 'ok');
    assert.deepEqual(w.log, ['handoff POST PublishXml']);
    assert.ok(!String(w.bodies[0]).includes('contact'), 'the trim is what left');
  });

  // ---- the permit is one send's, and what leaves is what was checked ----

  // The facets driven directly, as the run's admission and handoff drive them: `send(lineage, tables)` admits a publish of
  // `tables` (the permit claimed, then the facts read, then let go for a non-publish — gate-run.js admit), hands it to the
  // facets, again once marked (`again`), and then to a socket that logs it (`leave`). `at(point, fn)` runs `fn` once,
  // synchronously, at one place where code that is not the gate's runs: 'admit' (between the claim and the facts read, where
  // the caller's header getters run), 'pin' (the run's pin screen), 'screen' (the barrier's) or 'onDispatch' (the permit's).
  // The barrier's own readers (isPublish, targets, own) throw if asked: the gate reads a publish itself.
  function directFacets() {
    const owner = {};
    const root = E.L.rootLineage(owner);
    const viewLineages = new WeakMap();
    const left = [];
    const hook = { point: null, fn: null };
    const fire = (point) => { if (hook.point === point && hook.fn) { const fn = hook.fn; hook.fn = null; fn(); } };
    const settled = new WeakSet();
    const f = E.df.createDispatchFacets({
      dispatch: D.D_KIT, owner, currentAttempt: () => null, viewLineages, handoffRefused: (why) => new Error(why), still: () => {}, bindPin: () => {}, pinStop: () => { fire('pin'); return null; }, claimLive: (c) => !settled.has(c),
    });
    const real = createPublicationBarrier();
    const asked = (name) => () => { throw new Error(`the gate asked the barrier's ${name}`); };
    f.methods.bindPublicationBarrier({ publishScreen: () => {
      const port = real.publishScreen();
      return { ...port, isPublish: asked('isPublish'), targets: asked('targets'), own: asked('own'), screen: (req, except) => { const out = port.screen(req, except); fire('screen'); return out; } };
    } });
    const view = { withScope: (handle, fn) => { const t = E.L.takeHandle(handle, owner); return Promise.resolve().then(() => fn(E.L.childLineage(root, t.facet, t.value))); } };
    viewLineages.set(view, root);
    const send = (lineage, tables) => {
      const body = JSON.stringify(D.publishOf(tables));
      const url = `${S.API}/PublishXml`;
      const claim = Object.freeze({});
      const admission = { lineage, method: 'POST', url, body: { kind: 'text', text: body }, conn: { role: 'dataverse' }, claim, issued: Object.freeze({ token: 'token' }) };
      f.reserve(claim, lineage, 'dataverse');
      fire('admit');
      f.admitted(admission);
      const req = { method: 'POST', url, headers: { 'Content-Type': 'application/json' }, body };
      const leave = (o) => { left.push(JSON.parse(o.body).ParameterXml); return { statusCode: 204, headers: {}, body: '' }; };
      const again = (c) => f.send(admission, req, c, again, leave, admission.issued);
      const settle = () => { settled.add(claim); };
      const p = Promise.resolve().then(() => f.send(admission, req, null, again, leave, admission.issued));
      p.then(settle, settle);
      return p;
    };
    const at = (point, fn) => { hook.point = point; hook.fn = fn; };
    return { left, send, at, fire, permit: (p, fn) => f.methods.runPublishPermit(view, p, fn) };
  }

  test(`dispatch facets (${where}): a permit is claimed for its first admission before any code that is not the gate's runs — a publish of the same permit started synchronously at the claim, the pin screen, the barrier's screen or onDispatch is answered sent once and the first admitted owns it; control: a publish of another permit started there leaves too`, async () => {
    for (const point of ['admit', 'pin', 'screen', 'onDispatch']) {
      const d = directFacets();
      const log = [];
      let inner = null;
      const outer = await d.permit(permitOf(log, { onDispatch: () => { log.push('permit dispatch'); d.fire('onDispatch'); } }), (lineage) => {
        d.at(point, () => { inner = d.send(lineage, ['account']); });
        return d.send(lineage, ['account']);
      });
      assert.equal(outer.statusCode, 204, `${point}: the first admitted publish leaves`);
      assert.ok(inner, `${point}: the inner publish was started there`);
      assert.equal((await inner).statusCode, 409, `${point}: the inner publish is answered sent once, locally`);
      assert.equal(d.left.length, 1, `${point}: one publish left`);
      assert.deepEqual(log, ['permit dispatch'], `${point}: one dispatch recorded`);

      let open;
      const gate = new Promise((r) => { open = r; });
      const c = directFacets();
      const other = [];
      let lineage2 = null;
      const second = c.permit(permitOf(other, { token: 'p2', scope: { type: 'table', table: 'contact' } }), (l) => { lineage2 = l; return gate; });
      await ticks(1);
      let elsewhere = null;
      await c.permit(permitOf(log, { onDispatch: () => { c.fire('onDispatch'); } }), (lineage) => { c.at(point, () => { elsewhere = c.send(lineage2, ['contact']); }); return c.send(lineage, ['account']); });
      assert.equal((await elsewhere).statusCode, 204, `${point}: another permit's publish is its own`);
      assert.equal(c.left.length, 2, point);
      assert.deepEqual(other, ['permit dispatch'], point);
      open();
      await second;
    }
  });

  // A world bound to a barrier the case steers: `state.lie(screened, shown)` replaces the screen's answer, and
  // `state.onPin(w, real, req)` runs once inside the run's pin screen, handed the request that screen was handed (the barrier's code: a cancel there is the last outside
  // act before a request's answer).
  function steeredWorld(opts) {
    const w = world(E, opts);
    const real = createPublicationBarrier();
    const port = real.publishScreen();
    const state = { lie: null, onPin: null, shown: [], asked: [] };
    w.run.bindPublicationBarrier(Object.assign(Object.create(real), {
      // The port's own classifier and target reader place a hold when asked: a gate that still ran them after its last
      // screen read would see a world it never screened. The gate classifies with its own code, so they are never asked.
      publishScreen: () => ({ ...port, isPublish: (r) => { state.asked.push('isPublish'); real.hold('asked', [CONTACT], [], 'asked'); return port.isPublish(r); }, targets: (r) => { state.asked.push('targets'); real.hold('asked', [CONTACT], [], 'asked'); return port.targets(r); }, screen: (out, except) => { state.shown.push(out); const s = port.screen(out, except); return state.lie ? state.lie(s, out) : s; } }),
      pinScreen: () => { const screen = real.pinScreen(); return (req) => { const out = screen(req); const on = state.onPin; state.onPin = null; if (on) on(w, real, req); return out; }; },
    }));
    return { w, real, state };
  }
  const CONTACT = Object.freeze({ type: 'table', table: 'contact' });
  const sends = (w) => w.log.filter((l) => l.startsWith('handoff ')).length;

  test(`dispatch facets (${where}): what leaves is the request admitted or the barrier's trim of it — another table, a field added to the trimmed body, or a change the barrier made to the request it was handed is refused, nothing sent, and a permit is not spent by it; control: the real trim leaves`, async () => {
    const UNPERMITTED = {
      'a trim to another table': (s, out) => ({ req: { ...out, body: JSON.stringify(D.publishOf(['lead'])) } }),
      'a trim with a field added to its body': (s) => ({ req: { ...s.req, body: JSON.stringify({ ...JSON.parse(s.req.body), extra: 1 }) } }),
      'a change to the body it was handed': (s, out) => { out.body = JSON.stringify(D.publishOf(['lead'])); return s; },
      'a change to the headers it was handed': (s, out) => { out.headers['x-added'] = '1'; return s; },
    };
    for (const [name, lie] of Object.entries(UNPERMITTED)) {
      const { w, real, state } = steeredWorld();
      real.hold('h-contact', [CONTACT], [], 'a held contact');
      state.lie = lie;
      assert.notEqual(await refusal(publish(w.root, ['account', 'contact'])), 'ok', name);
      assert.equal(sends(w), 0, `${name}: nothing sent`);
      state.lie = null;
      assert.equal(await refusal(publish(w.root, ['account', 'contact'])), 'ok', `${name}: control, the real trim`);
      assert.ok(!String(w.bodies[0]).includes('contact') && String(w.bodies[0]).includes('account'), `${name}: the trim is what left`);
    }
    const PERMITTED = {
      'a trim to another table': (s, out) => ({ req: { ...out, body: JSON.stringify(D.publishOf(['contact'])) } }),
      'a change to the body it was handed': (s, out) => { out.body = JSON.stringify(D.publishOf(['contact'])); return s; },
    };
    for (const [name, lie] of Object.entries(PERMITTED)) {
      const { w, real, state } = steeredWorld();
      real.hold('p1', [ACCOUNT], [], 'its own hold');
      state.lie = lie;
      const out = await w.run.runPublishPermit(w.root, permitOf(w.log), async (v) => {
        const first = await refusal(publish(v, ['account']));
        const firstSends = sends(w);
        state.lie = null;
        return [first, firstSends, await refusal(publish(v, ['account']))];
      });
      assert.notEqual(out[0], 'ok', name);
      assert.equal(out[1], 0, `${name}: nothing sent`);
      assert.equal(out[2], 'ok', `${name}: the permit was not spent by it`);
      assert.deepEqual(w.log, ['permit dispatch', 'handoff POST PublishXml'], name);
      assert.ok(!String(w.bodies[0]).includes('contact'), `${name}: the admitted publish is what left`);
    }
  });

  // A publish whose headers' getter runs `onRead` — the caller's code, run while the gate admits it (after the claim).
  const publishWith = (v, body, onRead) => v.dataverse.post(`${S.API}/PublishXml`, body, { headers: { get 'X-Probe'() { onRead(); return '1'; } } });

  test(`dispatch facets (${where}): a pin the caller's code places while its publish is admitted is seen before anything is marked or told — the exact publish naming the pinned row and a mismatching one are both stopped by the pin's 409, no dispatch recorded, onRefused untold and the permit neither spent nor refused; control: with no pin the exact one leaves and the mismatching one is refused, told once`, async () => {
    const scope = { type: 'dashboard', id: D.DASHBOARD };
    for (const pinned of [true, false]) {
      for (const exact of [true, false]) {
        const name = `${pinned ? 'pinned' : 'control'}, ${exact ? 'exact' : 'mismatching'}`;
        const { w, real, state } = steeredWorld();
        real.hold('p1', [scope], [], 'its own hold');
        let pin = null;
        const onRead = () => { if (pinned && !pin) pin = real.pinCreate({ collection: 'systemforms', idField: 'formid', id: D.DASHBOARD, matches: () => true }); };
        const body = exact ? D.publishOf([], [D.DASHBOARD]) : D.publishOf(['account'], [D.DASHBOARD]);
        const out = await w.run.runPublishPermit(w.root, permitOf(w.log, { scope }), async (v) => {
          const first = await refusal(publishWith(v, body, onRead));
          if (pin) pin.release();
          return [first, await refusal(publishWith(v, D.publishOf([], [D.DASHBOARD]), () => {}))];
        });
        if (pinned) {
          assert.match(out[0], /^409/, name);
          assert.equal(out[1], 'ok', `${name}: the pin neither spent nor refused the permit`);
          assert.deepEqual(w.log, ['permit dispatch', 'handoff POST PublishXml'], name);
        } else if (exact) {
          assert.equal(out[0], 'ok', name);
          assert.deepEqual(w.log, ['permit dispatch', 'handoff POST PublishXml'], name);
        } else {
          assert.notEqual(out[0], 'ok', name);
          assert.notEqual(out[1], 'ok', `${name}: refused for good`);
          assert.deepEqual(w.log, ['permit refused'], name);
        }
        // The port's target reader would be caller code between the pin check and onRefused; it never runs.
        assert.deepEqual(state.asked, [], `${name}: no caller-supplied classifier or target reader ran`);
      }
    }
  });

  test(`dispatch facets (${where}): the caller's refusal callback runs only after the run's last checks — a cancel made inside the run's pin screen (the last code before the answer) leaves onRefused untold, nothing sent; control: with no cancel it is told once`, async () => {
    for (const cancel of [true, false]) {
      const { w, real, state } = steeredWorld();
      real.hold('p1', [ACCOUNT], [], 'its own hold');
      let out = null;
      await refusal(w.run.runPublishPermit(w.root, permitOf(w.log), async (v) => {
        if (cancel) state.onPin = (x) => x.run.cancel();
        out = await refusal(publish(v, ['account', 'contact']));
      }));
      assert.ok(out && out !== 'ok', String(out));
      assert.deepEqual(w.log, cancel ? [] : ['permit refused'], cancel ? 'cancelled: no callback' : 'control');
    }
  });

  test(`dispatch facets (${where}): a hold placed after the last screen read — by a window's dispatch note (on a whole publish or on the trim of one), or by the permit's onDispatch — is seen before the socket: nothing leaves; control: with no hold it leaves`, async () => {
    for (const by of ['window', 'trimmed', 'onDispatch']) {
      for (const held of [true, false]) {
        const { w, real, state } = steeredWorld();
        const place = () => { if (held) real.hold('other', [ACCOUNT], [], 'another attempt'); };
        if (by !== 'onDispatch') {
          if (by === 'trimmed') real.hold('h-contact', [CONTACT], [], 'a held contact');
          w.run.openAttemptWindow({ ...plainStore(w.log), noteAttemptDispatch: (t) => { w.log.push(`note dispatch ${t}`); place(); } }, 'attempt-1', 1);
          await refusal(publish(w.root, by === 'trimmed' ? ['account', 'contact'] : ['account']));
        } else {
          real.hold('p1', [ACCOUNT], [], 'its own hold');
          await w.run.runPublishPermit(w.root, permitOf(w.log, { onDispatch: () => { w.log.push('permit dispatch'); place(); } }), (v) => refusal(publish(v, ['account'])));
        }
        assert.equal(sends(w), held ? 0 : 1, `${by}, ${held ? 'held' : 'control'}: ${w.log.join(' | ')}`);
        assert.deepEqual(state.asked, [], 'no caller-supplied classifier or target reader ran');
      }
    }
  });

  test(`dispatch facets (${where}): a trim is kept across the passes of one send — with contact held, a hold released by a window's dispatch note never widens what leaves: account alone, never both; under an account permit an account,contact publish is refused whole and for good, nothing sent; control: with the hold kept account leaves alone`, async () => {
    for (const release of [true, false]) {
      const { w, real } = steeredWorld();
      real.hold('h-contact', [CONTACT], [], 'a held contact');
      w.run.openAttemptWindow({ ...plainStore(w.log), noteAttemptDispatch: (t) => { w.log.push(`note dispatch ${t}`); if (release) real.release('h-contact'); } }, 'attempt-1', 1);
      assert.equal(await refusal(publish(w.root, ['account', 'contact'])), 'ok');
      assert.equal(sends(w), 1, w.log.join(' | '));
      assert.ok(String(w.bodies[0]).includes('account') && !String(w.bodies[0]).includes('contact'), `${release ? 'released' : 'control'}: account alone left: ${w.bodies[0]}`);
    }
    const { w, real } = steeredWorld();
    real.hold('p1', [ACCOUNT], [], 'its own hold');
    real.hold('h-contact', [CONTACT], [], 'a held contact');
    const out = await w.run.runPublishPermit(w.root, permitOf(w.log), async (v) => [await refusal(publish(v, ['account', 'contact'])), await refusal(publish(v, ['account']))]);
    assert.notEqual(out[0], 'ok');
    assert.notEqual(out[1], 'ok', 'refused for good');
    assert.deepEqual(w.log, ['permit refused'], 'nothing sent, no dispatch');
  });

  test(`dispatch facets (${where}): the gate owns the bytes that leave — a screen that changes in place the body it was shown changes nothing sent: UTF-8 bytes are shown as text, other bytes as a copy of their own, and the caller's bytes are untouched; control: the copy the screen held was changed`, async () => {
    for (const bytes of [[17, 18], [0xff, 18]]) {
      const { w, state } = steeredWorld();
      let seen = null;
      state.lie = (s, out) => { if (out.method === 'PATCH') { seen = out.body; if (seen && typeof seen === 'object') seen[0] = 23; } return s; };
      const sent = new Uint8Array(bytes);
      assert.equal(await refusal(w.root.dataverse.patchRaw(`${S.API}/accounts(${D.ROOT})/filecol`, sent)), 'ok', String(bytes));
      assert.equal(sends(w), 1, String(bytes));
      assert.deepEqual(Array.from(w.bodies[0]), bytes, `${bytes}: the admitted bytes left`);
      assert.deepEqual(Array.from(sent), bytes, `${bytes}: the caller's bytes are untouched`);
      if (bytes[0] === 17) assert.equal(typeof seen, 'string', 'UTF-8 bytes are shown as text');
      else assert.equal(seen[0], 23, 'control: the screen changed the copy it held');
    }
  });

  test(`dispatch facets (${where}): a trim decision on a request that is not a POST to PublishXml is refused — a receipted dashboard create whose body carries a ParameterXml, answered with the gate's own trim of it, sends nothing and records neither a dispatch nor an answer; control: passed as it is, it leaves and its answer is recorded`, async () => {
    const form = { ...D.FORM, ParameterXml: D.publishOf(['account', 'contact']).ParameterXml };
    for (const lie of [true, false]) {
      const { w, real, state } = steeredWorld();
      real.hold('h-contact', [CONTACT], [], 'a held contact');
      if (lie) state.lie = (s, out) => (last(out.url) === 'systemforms' ? { req: PT.applyTrim(out, { tables: new Set(['contact']), dashboards: new Set() }) } : s);
      const store = plainStore(w.log);
      const result = await refusal(w.run.runDashboardReceipt(w.root, D.receiptOf(store, { bodySha256: D.sha256Of(form) }), (v) => v.dataverse.post(D.FORMS, form)));
      const receiptNotes = w.log.filter((l) => l.startsWith('note receipt'));
      if (lie) {
        assert.match(result, /not a trim of the one it screened/);
        assert.equal(sends(w), 0);
        assert.deepEqual(receiptNotes, [], 'no dispatch, no answer');
      } else {
        assert.equal(result, 'ok');
        assert.equal(sends(w), 1);
        assert.deepEqual(receiptNotes, ['note receipt-dispatch attempt-1', 'note receipt-answer attempt-1']);
      }
    }
  });

  // ---- every note started is joined; a window is asked when its note's turn comes ----

  test(`dispatch facets (${where}): a not-started answer's notes are joined before the reply is delivered — a note held on an explicit latch keeps both the delivery and the run's drain pending until it is released, then the note settles, the reply is delivered and the run drains, in that order; a rejected one is caught (the attempt stays possibly applied), nothing unhandled; control: a closed window gets no note`, async () => {
    const unhandled = [];
    const onUnhandled = (e) => unhandled.push(e);
    process.on('unhandledRejection', onUnhandled);
    try {
      for (const mode of ['held', 'rejected', 'closed']) {
        const w = world(E, { respond: (req) => (req.method === 'POST' ? NOT_STARTED() : null) });
        const store = {
          ...plainStore(w.log),
          noteAttemptNotStarted: (token) => {
            w.log.push(`note not-started ${token}`);
            if (mode === 'rejected') return Promise.reject(new Error('not-started storage unavailable'));
            return latch.then(() => { w.log.push('noted not-started'); });
          },
        };
        let release;
        const latch = new Promise((r) => { release = r; });
        const win = w.run.openAttemptWindow(store, 'attempt-1', 1);
        if (mode === 'closed') win.close();
        const delivered = refusal(w.root.dataverse.post(ROWS, { name: 'a' })).then(() => { w.log.push('delivered'); });
        const drained = w.run.drain().then(() => { w.log.push('drained'); });
        await ticks(10);
        const notes = w.log.filter((l) => l.startsWith('note not-started'));
        if (mode === 'held') {
          // A missing event must fail here, not hide behind indexOf's -1: the latch holds both, then both must come.
          assert.deepEqual(w.log.filter((l) => /^(note not-started|noted|delivered|drained)/.test(l)), ['note not-started attempt-1'], `delivery and drain are both pending on the latch:\n${w.log.join('\n')}`);
        }
        release();
        await Promise.all([delivered, drained]);
        if (mode === 'closed') {
          assert.deepEqual(notes, [], 'control: a closed window records no not-started answer');
        } else {
          assert.equal(notes.length, 1, mode);
          if (mode === 'held') assert.deepEqual(w.log.filter((l) => /^(note not-started|noted|delivered|drained)/.test(l)), ['note not-started attempt-1', 'noted not-started', 'delivered', 'drained'], w.log.join('\n'));
        }
      }
      await new Promise((r) => setTimeout(r, 20));
      assert.deepEqual(unhandled.map(String), [], 'no rejection left unhandled');
    } finally {
      process.removeListener('unhandledRejection', onUnhandled);
    }
  });

  test(`dispatch facets (${where}): the reply is read against the facets' own copy of what left — a socket that changes the request it was handed does not change whether the answer says it was not started`, async () => {
    const w = world(E, { respond: (req) => { req.url = `${S.API}/$batch`; return NOT_STARTED(); } });
    w.run.openAttemptWindow(plainStore(w.log), 'attempt-1', 1);
    await refusal(w.root.dataverse.post(ROWS, { name: 'a' }));
    assert.ok(w.log.includes('note not-started attempt-1'), w.log.join('\n'));
  });

  test(`dispatch facets (${where}): a window is asked when its mark's turn comes — one ended while an earlier window's note was held gets no note, and its store, refusing, cannot stop the write; control: a window left open is noted`, async () => {
    for (const mode of ['ended', 'ended and refusing', 'open']) {
      const w = world(E);
      let release;
      const first = { ...plainStore(w.log), noteAttemptDispatch: (token) => { w.log.push(`note dispatch ${token}`); return new Promise((r) => { release = r; }); } };
      const second = { ...plainStore(w.log), noteAttemptDispatch: (token) => { w.log.push(`note dispatch ${token}`); if (mode === 'ended and refusing') throw new Error('ended window no longer accepts notes'); } };
      w.run.openAttemptWindow(first, 'w1', 1);
      const w2 = w.run.openAttemptWindow(second, 'w2', 1);
      const sent = refusal(w.root.dataverse.post(ROWS, { name: 'a' }));
      for (let i = 0; i < 50 && !release; i += 1) await ticks(1);
      assert.ok(release, 'the first note was started');
      if (mode !== 'open') w2.end();
      release();
      assert.equal(await sent, 'ok', mode);
      assert.equal(w.log.includes('note dispatch w2'), mode === 'open', `${mode}:\n${w.log.join('\n')}`);
      assert.equal(sends(w), 1, `${mode}: the write left`);
    }
  });

  // ---- every hand-off to code outside the gate is followed by a full re-validation ----

  // What code outside the gate may do before it returns control: cancel the run, start a new attempt, or open a window
  // (the last is no reason to stop: it is a mark owed — nothing may leave until it is counted on it).
  const ACTS = {
    cancel: (w) => w.run.cancel(),
    'a new attempt': (w) => w.run.newAttempt(),
    'a window opened': (w) => { w.run.openAttemptWindow(w.lateStore, 'late', 1); },
  };
  const BIND_ACTS = { 'another barrier bound': (w) => w.run.bindPublicationBarrier(createPublicationBarrier()) };

  // One row of HAND_OFF_ROWS run with `act`. Every kit reader, port method, store note and permit callback calls `hit`
  // (after its work), and the act runs at the first hit made while `row.key` is on the stack (or, for a row the scanner's
  // stack reading cannot place, at the hit `row.at` names; for a `hold` row, when that held answer settles). Answers the
  // log (handoffs, notes, callbacks in order) and where in it the act ran.
  async function atPoint(row, act) {
    const r = { fired: false, covers: [], at: 0, notes: 0, notesAtFire: 0, answersAtFire: 0, answers: 0, result: null, bound: null, log: null };
    let w = null;
    const fire = (frames) => {
      if (r.fired) return;
      r.fired = true;
      r.covers = frames ? HP_KEYS.filter((k) => !HP.isAsyncKey(k) && HP.onStack(k, frames)) : [];
      r.at = w.log.length;
      r.notesAtFire = r.notes;
      r.answersAtFire = r.answers;
      r.acted = act(w);
    };
    const hit = (name) => {
      if (r.fired || row.hold) return;
      if (!row.key) { if (row.at === name) fire(null); return; }
      const frames = HP.stackNow(HP.DISPATCH_MODULES);
      if (HP.onStack(row.key, frames)) fire(frames);
    };
    const held = (name, value) => (row.hold === name && !r.fired ? ticks(1).then(() => { fire(null); return value; }) : (hit(name), value));
    const kit = Object.freeze(Object.fromEntries(Object.entries(D.D_KIT).map(([k, v]) => [k, { [k](...a) { const out = v(...a); hit(k); return out; } }[k]])));
    const respond = row.respond === 'notStarted' ? () => NOT_STARTED() : null;
    w = world(E, { kit, respond });
    w.lateStore = plainStore(w.log, 'late ');
    const real = createPublicationBarrier();
    let screens = 0;
    const barrier = Object.assign(Object.create(real), {
      publishScreen: function publishScreen() {
        const port = real.publishScreen();
        hit('publishScreen');
        const own = port.own(ACCOUNT);
        const wrapped = Object.fromEntries(Object.entries(port).map(([k, v]) => [k, typeof v !== 'function' ? v : { [k](...a) {
          let out = v(...a);
          if (k === 'screen') {
            screens += 1;
            // A screen that says the permit's own scope is held but cuts nothing (what no real hold answers today; the facet
            // reads it as `permitted` does): withheld.
            if (row.hitOwn && screens >= row.hitOwn && !out.answer) out = { req: out.req, hit: [own] };
          }
          hit(k);
          return out;
        } }[k]]));
        return wrapped;
      },
      pinScreen: function pinScreen() { const s = real.pinScreen(); hit('pinScreen'); return function pinScreen(...a) { const out = s(...a); hit('pinScreen'); return out; }; },
    });
    r.bound = refusalNow(() => w.run.bindPublicationBarrier(barrier));
    r.log = w.log;
    if (row.shape === 'bind') return r;

    const fail = { markFails: 'noteDashboardCreateDispatch', latched: 'noteDashboardCreateDispatch', answerFails: 'noteDashboardCreateAnswer' }[row.shape];
    let failed = false;
    const note = (name, line, value) => {
      w.log.push(line);
      r.notes += 1;
      if (name === 'noteDashboardCreateAnswer') r.answers += 1;
      if (fail === name && !failed) { failed = true; throw new Error(`the store refused ${name}`); }
      return held(name, value);
    };
    const store = {
      noteAttemptDispatch: function noteAttemptDispatch(token) { return note('noteAttemptDispatch', `note dispatch ${token}`, undefined); },
      noteAttemptNotStarted: function noteAttemptNotStarted(token) { return note('noteAttemptNotStarted', `note not-started ${token}`, undefined); },
      holdEpoch: function holdEpoch(token, epoch, handOff) { return handOff(); },
      noteDashboardCreateDispatch: function noteDashboardCreateDispatch(token, { sendEpoch }) { return note('noteDashboardCreateDispatch', `note receipt-dispatch ${token}`, { dispatchToken: `dt-${sendEpoch}` }); },
      noteDashboardCreateAnswer: function noteDashboardCreateAnswer(token) { return note('noteDashboardCreateAnswer', `note receipt-answer ${token}`, undefined); },
    };
    const windows = row.windows === undefined ? (/^(receipt|answerFails|window|notStarted)$/.test(row.shape) ? 1 : 0) : row.windows;
    for (let i = 1; i <= windows; i += 1) w.run.openAttemptWindow(store, `attempt-${i}`, 1);
    const permit = {
      token: 'p1',
      scope: ACCOUNT,
      role: 'dataverse',
      onDispatch: function onDispatch() { w.log.push('permit dispatch'); r.notes += 1; return held('onDispatch', undefined); },
      onWithheld: function onWithheld() { w.log.push('permit withheld'); hit('onWithheld'); },
      onRefused: function onRefused() { w.log.push('permit refused'); hit('onRefused'); },
    };
    const fn = (send) => function fn(v) { w.scope = v; hit('fn'); return send(v); };
    const scoped = (p) => refusal((async () => p())());
    if (row.shape === 'receipt' || row.shape === 'answerFails' || row.shape === 'markFails') {
      r.result = await scoped(() => w.run.runDashboardReceipt(w.root, D.receiptOf(store), fn(createForm)));
    } else if (row.shape === 'latched') {
      r.result = await scoped(() => w.run.runDashboardReceipt(w.root, D.receiptOf(store), fn(async (v) => { r.first = await refusal(createForm(v)); return createForm(v); })));
    } else if (row.shape === 'window' || row.shape === 'notStarted') {
      r.result = await refusal(w.root.dataverse.post(ROWS, { name: 'a' }));
    } else if (row.shape === 'trim') {
      real.hold('h-contact', [{ type: 'table', table: 'contact' }], [], 'a held contact');
      r.result = await refusal(publish(w.root, ['account', 'contact']));
    } else {
      real.hold('p1', [ACCOUNT], [], 'its own hold');
      if (row.shape === 'withheld') real.hold('other', [ACCOUNT], [], 'another attempt');
      const tables = row.shape === 'refused' ? ['account', 'contact'] : ['account'];
      const send = row.shape === 'sentOnce' ? async (v) => { r.first = await refusal(publish(v)); return publish(v); } : (v) => publish(v, tables);
      r.result = await scoped(() => w.run.runPublishPermit(w.root, permit, fn(send)));
    }
    await ticks();
    return r;
  }

  const RECEIPTS = new Set(['receipt', 'answerFails', 'markFails', 'latched']);
  const after = (r) => r.log.slice(r.at);
  // What each act must show when it ran at the row's point. A cancel or a new attempt: nothing handed off after it,
  // nothing noted after it (no store note, no permit dispatch), and a receipt whose answer was not yet recorded throws —
  // its create is never acknowledged. A window opened: every write that left after it was counted on it first, once per
  // handoff (the observer sees raw re-sends). A barrier bound meanwhile: the binding in progress is refused.
  const EXPECT = {
    stop(r, row) {
      const sent = after(r).filter((l) => l.startsWith('handoff '));
      assert.deepEqual(sent, [], `nothing handed off after the act: ${JSON.stringify(after(r))}`);
      assert.equal(r.notes, r.notesAtFire, `nothing noted after the act: ${JSON.stringify(after(r))}`);
      if (RECEIPTS.has(row.shape) && r.answersAtFire === 0) assert.notEqual(r.result, 'ok', 'the receipt is not acknowledged');
    },
    window(r) {
      let counted = 0;
      for (const l of after(r)) {
        if (l === 'note late dispatch late') counted += 1;
        else if (l.startsWith('handoff ') && !l.startsWith('handoff GET')) {
          assert.ok(counted > 0, `a write left before it was counted on the window opened: ${JSON.stringify(after(r))}`);
          counted -= 1;
        }
      }
    },
    bind(r) { assert.match(r.bound, /bound to another publication barrier while this one was being bound/); },
  };
  const handoffCount = (r) => r.log.filter((l) => l.startsWith('handoff ')).length;
  const has = (r, line) => r.log.includes(line);
  const CONTROL = {
    receipt: (r) => { assert.equal(handoffCount(r), 1); assert.equal(r.result, 'ok'); assert.ok(has(r, 'note receipt-answer attempt-1')); assert.ok(r.log.indexOf('note receipt-dispatch attempt-1') < r.log.indexOf('handoff POST systemforms')); },
    answerFails: (r) => { assert.equal(handoffCount(r), 1); assert.match(r.result, /the store refused noteDashboardCreateAnswer/); },
    markFails: (r) => { assert.equal(handoffCount(r), 0); assert.match(r.result, /the store refused noteDashboardCreateDispatch/); },
    latched: (r) => { assert.equal(handoffCount(r), 0); assert.match(r.first, /^409/); assert.match(r.result, /the store refused noteDashboardCreateDispatch/); },
    window: (r) => { assert.equal(handoffCount(r), 1); assert.equal(r.result, 'ok'); assert.ok(has(r, 'note dispatch attempt-1')); },
    notStarted: (r, row) => { assert.equal(handoffCount(r), 1); assert.equal(r.log.filter((l) => l.startsWith('note not-started')).length, row.windows || 1); },
    permit: (r, row) => {
      if (row.hitOwn) { assert.equal(handoffCount(r), 0); assert.notEqual(r.result, 'ok'); return; }
      assert.equal(handoffCount(r), 1); assert.equal(r.result, 'ok'); assert.ok(has(r, 'permit dispatch'));
    },
    sentOnce: (r) => { assert.equal(handoffCount(r), 1); assert.equal(r.first, 'ok'); assert.match(r.result, /sent once/); },
    refused: (r) => { assert.equal(handoffCount(r), 0); assert.ok(has(r, 'permit refused')); assert.notEqual(r.result, 'ok'); },
    // Held whole by another attempt's hold: the barrier's local 204 (nothing left to publish), nothing sent.
    withheld: (r) => { assert.equal(handoffCount(r), 0); assert.ok(has(r, 'permit withheld')); },
    trim: (r) => { assert.equal(handoffCount(r), 1); assert.equal(r.result, 'ok'); },
    bind: (r) => assert.equal(r.bound, 'ok'),
  };
  const actsOf = (row) => (row.shape === 'bind' ? BIND_ACTS : ACTS);
  const expectOf = (row, name) => (row.shape === 'bind' ? 'bind' : name === 'a window opened' ? 'window' : 'stop');
  const label = (row) => `${row.key || `(by name) ${row.at}`} [${row.shape}${row.hold ? `, held ${row.hold}` : ''}${row.hitOwn ? `, own hit from screen ${row.hitOwn}` : ''}${row.windows ? `, ${row.windows} windows` : ''}]`;

  test(`dispatch hand-off points (${where}): a cancel, a new attempt or a window opened by the code at each hand-off point is seen before the next effect — nothing sent or noted after a stop, nothing left uncounted on the new window`, async () => {
    // Every cell is run and checked, and the cells that fail are listed together: one gap does not hide the others.
    const failed = [];
    for (const row of HAND_OFF_ROWS) {
      for (const [name, act] of Object.entries(actsOf(row))) {
        try {
          const r = await atPoint(row, act);
          assert.ok(r.fired, 'the act ran at the point');
          EXPECT[expectOf(row, name)](r, row);
          if (where === 'node') for (const k of [...r.covers, ...(row.key ? [row.key] : []), ...(row.declares || [])]) COVERED.add(k);
        } catch (e) {
          failed.push(`${label(row)} / ${name}: ${String(e.message).split('\n')[0]}`);
        }
      }
    }
    assert.deepEqual(failed, []);
  });

  test(`dispatch hand-off points (${where}): control — with an act that changes nothing at each point, the receipt is acknowledged, the window counted, the permit spent once and the barrier bound`, async () => {
    const failed = [];
    for (const row of HAND_OFF_ROWS) {
      try {
        const r = await atPoint(row, () => {});
        assert.ok(r.fired, 'the act ran at the point');
        CONTROL[/^(rescreen)$/.test(row.shape) ? 'permit' : row.shape](r, row);
      } catch (e) {
        failed.push(`${label(row)}: ${String(e.message).split('\n')[0]}`);
      }
    }
    assert.deepEqual(failed, []);
  });

  // The host closing the operation's own scope (`run.cancel(view)`) at each point met inside a receipt's or a permit's
  // scope — a note's answer held, a callback, a screen: nothing is sent or noted after it.
  test(`dispatch hand-off points (${where}): the scope closed by the host at each hand-off point inside it is seen before the next effect — nothing sent or noted after it`, async () => {
    const failed = [];
    let ran = 0;
    for (const row of HAND_OFF_ROWS) {
      if (row.shape === 'bind') continue;
      try {
        const r = await atPoint(row, (w) => (w.scope ? w.run.cancel(w.scope) : 'outside'));
        assert.ok(r.fired, 'the act ran at the point');
        if (r.acted === 'outside') continue;
        ran += 1;
        EXPECT.stop(r, row);
      } catch (e) {
        failed.push(`${label(row)}: ${String(e.message).split('\n')[0]}`);
      }
    }
    assert.deepEqual(failed, []);
    assert.equal(ran, 21, 'the points met inside a scope (a new row met there adds one)');
  });

  // ---- the openings of the explicit route, closed ----
  // The explicit dispatch facets carry an apply's sends, a build's and a teardown's (docs/architecture/guardrails.md,
  // "The explicit dispatch facets"). Each opening once pinned here as a "known gap:" test at its wrong
  // result is closed, and its test asserts the right one; KNOWN_GAPS (below the loop) is empty and only shrinks.

  // A call's claim is minted at its first controlled ingress — the view's method, before the view reads its options — and
  // takes the permit then, so a publish of the same permit started from any code of the caller's that the call runs on its
  // way to the socket is another call and finds the permit claimed: the options' getters (the view's copy of them), the
  // URL port (the client's parse of the URL), the body's serializer (http-client.js call) and a composed read policy
  // (send-hooks.js composeAdmission). The outer (first) call leaves, 204; the inner one is answered sent once, 409; one
  // socket. Control: started after the outer call is admitted, the outer call keeps it.
  test(`dispatch facets (${where}): a call's claim takes the permit at its first controlled ingress — a publish of the same permit started from the options' getters, the URL port, the body's serializer or a composed policy is answered sent once and the outer call leaves; control: started after the outer call is admitted, the outer call keeps it`, async () => {
    for (const from of ['options', 'url', 'serializer', 'policy', 'control']) {
      let start = null;
      const fire = () => { const go = start; start = null; if (go) go(); };
      const w = world(E, {
        compose: from === 'policy' ? (admit) => E.hooks.composeAdmission({ policies: [() => { fire(); }], admission: admit }) : null,
        url: from === 'url' ? { parse: (u) => { fire(); return nodeUrlFacts(u); } } : null,
      });
      const real = createPublicationBarrier();
      real.hold('p1', [ACCOUNT], [], 'its own hold');
      w.run.bindPublicationBarrier(real);
      let inner = null;
      const outer = await w.run.runPublishPermit(w.root, permitOf(w.log), (v) => {
        start = () => { inner = refusal(publish(v, ['account'])); };
        const body = from === 'serializer' ? { toJSON: () => { fire(); return D.publishOf(['account']); } } : D.publishOf(['account']);
        const options = from === 'options' ? { get headers() { fire(); return {}; } } : undefined;
        const sent = refusal(v.dataverse.post(`${S.API}/PublishXml`, body, options));
        if (from === 'control') fire();
        return sent;
      });
      assert.ok(inner, `${from}: the inner publish was started`);
      assert.deepEqual([outer.slice(0, 3), (await inner).slice(0, 3), sends(w)], ['ok', '409', 1], from);
      assert.deepEqual(w.log.filter((l) => l.startsWith('permit')), ['permit dispatch'], `${from}: one dispatch recorded`);
    }
  });

  // A checked read (read-only-session.js createCheckedTransport, bound to the view: its read policy runs below the view's
  // ingress) is a GET: it can never publish, so its claim takes no permit, and a publish its policy starts is the permit's
  // own — it leaves once, and the read is answered. (Today's result too: a GET never held a permit; pinned so a change that
  // let a read hold one, and so answer the publish it started "sent once", turns this red.)
  test(`dispatch facets (${where}): a checked read's claim takes no permit — a publish its read policy starts leaves once and the read is answered`, async () => {
    let start = null;
    const run = E.run.createGateRun({ dispatch: D.D_KIT });
    const log = [];
    const client = clientOf(E, run, log, [], null);
    // A read policy lists the entity sets its session's continuation chains compare (read-policy.js); this one reads accounts.
    const policy = { origin: S.ORG, entitySets: ['accounts'], admitCall: () => { const go = start; start = null; if (go) go(); } };
    const checked = E.ros.createCheckedTransport(client, { makeError: (code, message) => Object.assign(new Error(message), { code }), policy });
    const root = run.views({ clients: { dataverse: client }, derive: (c, bind) => ({ reads: bind(checked.client, 'dataverse') }) });
    run.bindPublicationBarrier(createPublicationBarrier());
    let inner = null;
    const outer = await run.runPublishPermit(root, permitOf(log), (v) => {
      start = () => { inner = refusal(publish(v, ['account'])); };
      return refusal(v.reads.get(ROWS));
    });
    assert.ok(inner, 'the publish was started by the read policy');
    assert.deepEqual([outer, await inner, log], ['ok', 'ok', ['permit dispatch', 'handoff POST PublishXml', 'handoff GET accounts']]);
  });

  // A call refused before it reaches the socket — by a composed policy, or by the URL port for another origin — lets its
  // claim go with it: the next publish of the permit is admitted and leaves, the permit dispatched once.
  test(`dispatch facets (${where}): a call refused before its handoff lets its claim go — after a policy's refusal or a URL of another origin, a publish of the permit leaves once`, async () => {
    for (const how of ['policy', 'origin']) {
      let refuse = true;
      const w = world(E, { compose: how === 'policy' ? (admit) => E.hooks.composeAdmission({ policies: [() => { if (refuse) { refuse = false; throw new Error('a policy refused it'); } }], admission: admit }) : null });
      w.run.bindPublicationBarrier(createPublicationBarrier());
      const out = await w.run.runPublishPermit(w.root, permitOf(w.log), async (v) => {
        const first = await refusal(how === 'policy' ? publish(v, ['account']) : v.dataverse.post('https://elsewhere.example.com/api/data/v9.2/PublishXml', D.publishOf(['account'])));
        const second = await refusal(publish(v, ['account']));
        return [first === 'ok' ? 'ok' : 'refused', second];
      });
      assert.deepEqual([out, w.log], [['refused', 'ok'], ['permit dispatch', 'handoff POST PublishXml']], how);
    }
  });

  // A call's claim is recognised through its ticket only. A 401 re-send of a publish is the same call, but the permit its
  // first send took was dispatched, and a dispatched permit is never given back (host/publication-barrier.js `permitted`):
  // the re-send is answered sent once, locally, one dispatch recorded. Options stamped for another call, handed to the
  // client again while that call still holds the permit, borrow nothing — the spent ticket is refused unsent.
  test(`dispatch facets (${where}): a re-send recognises its call's claim and a new call cannot borrow it — a 401 re-send of a dispatched publish is answered sent once, one socket, one dispatch recorded; options stamped for another call are refused, nothing sent`, async () => {
    let first = true;
    const w = world(E, { respond: (req) => (first && last(req.url) === 'PublishXml' ? ((first = false), { statusCode: 401, headers: {}, body: '' }) : null) });
    w.run.bindPublicationBarrier(createPublicationBarrier());
    const resent = await w.run.runPublishPermit(w.root, permitOf(w.log), (v) => refusal(publish(v, ['account'])));
    assert.deepEqual([resent.slice(0, 3), w.log], ['409', ['permit dispatch', 'handoff POST PublishXml']]);

    const run = E.run.createGateRun({ dispatch: D.D_KIT });
    const log = [];
    const client = clientOf(E, run, log, [], null);
    let stamped = null;
    let borrowed = null;
    const below = { ...client, post: (url, body, options) => { stamped = stamped || options; return client.post(url, body, options); } };
    const root = run.views({ clients: { dataverse: below } });
    run.bindPublicationBarrier(createPublicationBarrier());
    const out = await run.runPublishPermit(root, permitOf(log), (v) => {
      const outer = refusal(publish(v, ['account']));
      borrowed = refusal(client.post(`${S.API}/PublishXml`, D.publishOf(['account']), stamped));
      return outer;
    });
    assert.equal(out, 'ok');
    assert.match(await borrowed, /^gate-scope-refused: /, 'the borrowed ticket is refused');
    assert.deepEqual(log, ['permit dispatch', 'handoff POST PublishXml'], 'one publish left');
  });

  // A pin screen is handed a frozen copy of the request (create-facets.js atHandoff): what leaves is built from the gate's
  // own snapshot after every check, so a screen that tried to rewrite an effect-bearing header cannot change what leaves.
  test(`dispatch facets (${where}): what leaves is built from the gate's snapshot after the pin screen — a pin screen that tries to rewrite If-Match changes nothing sent; control: with no rewrite the admitted one leaves`, async () => {
    for (const rewrite of [true, false]) {
      const seen = [];
      const ifMatch = (h) => { const k = Object.keys(h || {}).find((n) => n.toLowerCase() === 'if-match'); return k ? h[k] : undefined; };
      const { w, state } = steeredWorld({ respond: (req) => { seen.push(ifMatch(req.headers)); return null; } });
      if (rewrite) state.onPin = (x, r, req) => { const k = Object.keys(req.headers).find((n) => n.toLowerCase() === 'if-match'); if (k && !Object.isFrozen(req.headers)) req.headers[k] = '"second"'; };
      const result = await refusal(w.root.dataverse.patch(`${S.API}/accounts(${D.ROOT})`, { name: 'a' }, { headers: { 'If-Match': '"first"' } }));
      assert.deepEqual([result, seen], ['ok', ['"first"']], rewrite ? 'the rewrite changed nothing sent' : 'control');
    }
  });

  // Prepare, join, revalidate (engine/gates/leave-loop.js): the barrier counts every change to its holds and pins
  // (publishScreen().watch tells the gate each one; it keeps the count), and the gate compares the count it read before its pins and screens at each exit — a
  // stale pass and a stale stop are both recomputed on the gate's state as it is now, before anything sticky is set or a
  // caller is told: (a) a hold the screen places after its own read: nothing leaves; (b) a hold it releases there: the
  // publish is screened again and leaves once, onWithheld untold; (c) a pin placed at the end of the last pin read: the
  // pin's 409, onRefused untold. Controls: the same act one read earlier is seen alike.
  test(`dispatch facets (${where}): holds and pins are re-read at both exits — (a) a hold the screen places after its read leaves nothing, (b) a hold it releases there lets the publish leave once, onWithheld untold, (c) a pin placed at the end of the last pin read answers the pin's 409, onRefused untold; controls: the same act one read earlier is seen`, async () => {
    for (const early of [false, true]) {
      const tag = early ? 'control' : 'the act after the last read';
      // (a) No permit, no window: the screen's pass is the last read before the socket.
      const a = steeredWorld();
      if (early) a.real.hold('late', [ACCOUNT], [], 'another attempt');
      else a.state.lie = (sc) => { a.state.lie = null; a.real.hold('late', [ACCOUNT], [], 'another attempt'); return sc; };
      await refusal(publish(a.w.root, ['account']));
      assert.equal(sends(a.w), 0, `(a) ${tag}`);
      // (b) A permit's scope held by another owner: its screen answers withheld, and then releases the hold.
      const b = steeredWorld();
      b.real.hold('p1', [ACCOUNT], [], 'its own hold');
      if (!early) {
        b.real.hold('other', [ACCOUNT], [], 'another attempt');
        b.state.lie = (sc) => { b.state.lie = null; b.real.release('other'); return sc; };
      }
      await b.w.run.runPublishPermit(b.w.root, permitOf(b.w.log), (v) => refusal(publish(v, ['account'])));
      assert.deepEqual(b.w.log, ['permit dispatch', 'handoff POST PublishXml'], `(b) ${tag}`);
      // (c) A mismatching publish under a dashboard permit: the pins are read at the fence and again by the facets; a pin
      // placed at the end of the first read is seen by the second (control), one placed at the end of the second is not.
      const c = steeredWorld();
      const scope = { type: 'dashboard', id: D.DASHBOARD };
      c.real.hold('p1', [scope], [], 'its own hold');
      const pinIt = () => { c.real.pinCreate({ collection: 'systemforms', idField: 'formid', id: D.DASHBOARD, matches: () => true }); };
      c.state.onPin = early ? pinIt : () => { c.state.onPin = pinIt; };
      const out = await c.w.run.runPublishPermit(c.w.root, permitOf(c.w.log, { scope }), (v) => refusal(v.dataverse.post(`${S.API}/PublishXml`, D.publishOf(['account'], [D.DASHBOARD]))));
      assert.deepEqual([out.slice(0, 3), c.w.log], ['409', []], `(c) ${tag}: ${out}`);
      assert.equal(sends(c.w), 0);
    }
  });

  // The loop's controls. A mark that awaits and then changes the barrier (an async onDispatch placing another hold) is
  // joined, and the pass after it is screened on the barrier as it is then: nothing leaves, onWithheld untold (the permit
  // was decided by its dispatch). A caller's callback that runs beyond the return (onWithheld releasing the hold that
  // withheld it) changes nothing decided: told once, the withheld answer kept (the barrier's 204: nothing left to publish),
  // nothing sent. A screen that changes the
  // barrier at every read never settles: refused after three rounds, nothing sent.
  test(`dispatch facets (${where}): the leave loop — a mark that awaits and then holds is joined and seen, nothing sent; a callback beyond the return changes nothing decided; a barrier that changes at every read is refused after three rounds, nothing sent`, async () => {
    const a = steeredWorld();
    a.real.hold('p1', [ACCOUNT], [], 'its own hold');
    const late = permitOf(a.w.log, { onDispatch: async () => { a.w.log.push('permit dispatch'); await null; a.real.hold('other', [ACCOUNT], [], 'another attempt'); } });
    const awaited = await a.w.run.runPublishPermit(a.w.root, late, (v) => refusal(publish(v, ['account'])));
    assert.deepEqual(a.w.log, ['permit dispatch'], `a mutated await: ${awaited}`);

    const b = steeredWorld();
    b.real.hold('p1', [ACCOUNT], [], 'its own hold');
    b.real.hold('other', [ACCOUNT], [], 'another attempt');
    const told = permitOf(b.w.log, { onWithheld: () => { b.w.log.push('permit withheld'); b.real.release('other'); } });
    const kept = await b.w.run.runPublishPermit(b.w.root, told, (v) => refusal(publish(v, ['account'])));
    assert.deepEqual(b.w.log, ['permit withheld'], `a callback beyond the return: ${kept}`);

    const c = steeredWorld();
    let n = 0;
    c.state.lie = (sc) => { n += 1; c.real.hold(`churn-${n}`, [CONTACT], [], 'a screen that changes the barrier'); return sc; };
    assert.match(await refusal(publish(c.w.root, ['account'])), /did not settle/);
    assert.equal(sends(c.w), 0, 'a barrier that never settles: nothing sent');
    assert.equal(n, 3, 'three rounds, then refused');

    // A barrier whose state does not change settles, however often it is called: a release of a hold that is not there,
    // after each screen read, changes nothing, so the publish is screened once and leaves once.
    const d = steeredWorld();
    let calls = 0;
    d.state.lie = (sc) => { calls += 1; d.real.release('missing'); d.real.block('', 'nothing'); return sc; };
    assert.equal(await refusal(publish(d.w.root, ['account'])), 'ok', 'a call that changes nothing is not a change');
    assert.deepEqual([sends(d.w), calls], [1, 1]);

    // The first pin read is decided again as the later ones are: a pin that releases itself while it answers its stop (its
    // matcher is the barrier's caller's code) stops nothing — no stale 409, the create leaves once. Control: a pin that stays
    // answers its 409, nothing sent.
    for (const free of [true, false]) {
      const e = steeredWorld();
      let pin = null;
      pin = e.real.pinCreate({ collection: 'systemforms', idField: 'formid', id: D.ROOT, matches: () => { if (free) pin.release(); return false; } });
      const got = await refusal(createForm(e.w.root));
      if (free) assert.deepEqual([got, sends(e.w)], ['ok', 1], 'a pin released inside its first read');
      else assert.deepEqual([got.slice(0, 3), sends(e.w)], ['409', 0], 'control: a pin that stays');
    }

    // Marks a pass prepared are not booked once one of them awaited: the next pass prepares them again on the barrier as it
    // is then. A hold placed during the first window's note withholds the publish, so the second window is never noted and
    // nothing is sent. Control: with no hold placed, both windows are noted and the publish leaves once.
    for (const holdIt of [true, false]) {
      const f = steeredWorld();
      const first = { ...plainStore(f.w.log), noteAttemptDispatch: async (t) => { f.w.log.push(`note dispatch ${t}`); await null; if (holdIt) f.real.hold('late', [ACCOUNT], [], 'another attempt'); } };
      f.w.run.openAttemptWindow(first, 'w1', 1);
      f.w.run.openAttemptWindow(plainStore(f.w.log), 'w2', 1);
      await refusal(publish(f.w.root, ['account']));
      const noted = f.w.log.filter((l) => l.startsWith('note dispatch'));
      if (holdIt) assert.deepEqual([noted, sends(f.w)], [['note dispatch w1'], 0], f.w.log.join('\n'));
      else assert.deepEqual([noted, sends(f.w)], [['note dispatch w1', 'note dispatch w2'], 1], f.w.log.join('\n'));
    }

    // The same with a note that answers at once: the hold it placed is a change of the barrier, seen before the next window
    // is noted — the pass is prepared again on the barrier as it is now, so the second window records no debt for a publish
    // the barrier withholds. Control: a note that places no hold lets both be noted and the publish leave once.
    for (const holdIt of [true, false]) {
      const f = steeredWorld();
      const first = { ...plainStore(f.w.log), noteAttemptDispatch: (t) => { f.w.log.push(`note dispatch ${t}`); if (holdIt) f.real.hold('late', [ACCOUNT], [], 'another attempt'); } };
      f.w.run.openAttemptWindow(first, 'w1', 1);
      f.w.run.openAttemptWindow(plainStore(f.w.log), 'w2', 1);
      await refusal(publish(f.w.root, ['account']));
      const noted = f.w.log.filter((l) => l.startsWith('note dispatch'));
      if (holdIt) assert.deepEqual([noted, sends(f.w)], [['note dispatch w1'], 0], `a note that answers at once\n${f.w.log.join('\n')}`);
      else assert.deepEqual([noted, sends(f.w)], [['note dispatch w1', 'note dispatch w2'], 1], f.w.log.join('\n'));
    }

    // A pass that joined its marks is progress, not churn: with no barrier and one window, two windows opened while the
    // previous window's note is held are each noted once, in order, and the write leaves once.
    const g = world(E);
    const order = [];
    const windowStore = (i) => ({ ...plainStore(g.log), noteAttemptDispatch: async () => { order.push(i); await null; if (i < 3) g.run.openAttemptWindow(windowStore(i + 1), `w${i + 1}`, 1); } });
    g.run.openAttemptWindow(windowStore(1), 'w1', 1);
    assert.equal(await refusal(g.root.dataverse.post(ROWS, { name: 'a' })), 'ok', 'three windows joined, then sent');
    assert.deepEqual([order, sends(g)], [[1, 2, 3], 1]);
  });

  // Whether a mark awaited is decided by ONE read of its answer's `then` (engine/context/mark-join.js untilSuspended): the
  // read that decides to wait is the read that decides no later mark starts before a fresh pass. A `then` that is not a
  // function at one read and is at the next would otherwise let a later mark start after a wait nobody counted as one.
  // Control: a plain promise suspends the pass, the hold placed while it waited is seen, and the second window is not noted.
  test(`dispatch facets (${where}): a mark's answer is read once to decide whether it awaited — a then that changes between reads starts no later mark, nothing sent; control: a promise mark suspends the pass`, async () => {
    for (const shifty of [true, false]) {
      const f = steeredWorld();
      let reads = 0;
      const hold = () => f.real.hold('late', [ACCOUNT], [], 'another attempt');
      const answer = shifty
        ? { get then() { reads += 1; return reads === 1 ? undefined : (ok) => { hold(); ok(); }; } }
        : Promise.resolve().then(hold);
      const first = { ...plainStore(f.w.log), noteAttemptDispatch: (t) => { f.w.log.push(`note dispatch ${t}`); return answer; } };
      f.w.run.openAttemptWindow(first, 'w1', 1);
      f.w.run.openAttemptWindow(plainStore(f.w.log), 'w2', 1);
      await refusal(publish(f.w.root, ['account']));
      const noted = f.w.log.filter((l) => l.startsWith('note dispatch'));
      assert.deepEqual([noted, sends(f.w)], [['note dispatch w1'], 0], `${shifty ? 'a shifting then' : 'control: a promise'}\n${f.w.log.join('\n')}`);
    }
  });

  // A screen answers a decision as a closed plain value, read once by the gate (engine/gates/leave-loop.js): { req } or
  // { req, hit } for a pass (hit: a list of names) or the gate's own trim, { answer } for a withhold — and the answer the
  // client is given is the gate's own, regenerated, never the object the screen handed over. A thenable, an extra field,
  // an accessor, a symbol key, failed reflection, a hit that is not a list of names, or a reply the gate would not give
  // itself (a 201, a 412, a 204 with a header, a 409 of another code or with a field more) is refused, nothing sent. A
  // create pin's answer is read the same way: only the pin's own 409. (c) The trim adapter compares header values typed
  // (request-snapshot.js sameHeaderValue), so a scalar "a,b" where the gate's own trim keeps the list ['a', 'b'] is not the
  // same trim (null).
  test(`dispatch facets (${where}): the screen's decision set is closed — (a) a thenable, an extra field, an accessor, a symbol key, failed reflection or a bad hit list is refused, (b) a reply the gate would not give itself is refused, (c) a scalar header in place of a list is not the gate's trim, (d) a pin answer that is not the pin's own 409 is refused; controls: a plain or null-prototype pass leaves, the barrier's withheld answers are answered, a header that differs is not a trim, the real pin's 409 is answered`, async () => {
    const JSON_TYPE = { 'content-type': 'application/json; charset=utf-8' };
    const withheld = (message, extra = {}) => ({ statusCode: 409, headers: { ...JSON_TYPE }, body: JSON.stringify({ error: { code: 'publication-withheld', message }, ...extra }) });
    const REFUSED = {
      'a thenable carrying the shown request': (sc, shown) => ({ req: shown, then: (ok) => ok({ answer: { statusCode: 409, headers: {}, body: '' } }) }),
      'an extra field': (sc, shown) => ({ req: shown, also: 1 }),
      'an accessor': (sc, shown) => Object.defineProperty({}, 'req', { get: () => shown, enumerable: true }),
      'a symbol key': (sc, shown) => ({ req: shown, [Symbol('x')]: 1 }),
      'failed reflection': (sc, shown) => new Proxy({ req: shown }, { ownKeys() { throw new Error('no keys today'); } }),
      'a hit that is not a list of names': (sc, shown) => ({ req: shown, hit: ['account', 42] }),
      'a hit that is not a list': (sc, shown) => ({ req: shown, hit: 'account' }),
      'an arbitrary 201': () => ({ answer: { statusCode: 201, headers: {}, body: '' } }),
      'a 412': () => ({ answer: { statusCode: 412, headers: {}, body: '' } }),
      'a 204 with a header': () => ({ answer: { statusCode: 204, headers: { etag: 'W/"1"' }, body: '' } }),
      'a 409 of another code': () => ({ answer: { statusCode: 409, headers: { ...JSON_TYPE }, body: JSON.stringify({ error: { code: 'publication-refused', message: 'm' } }) } }),
      'a 409 with a field more': () => ({ answer: withheld('m', { more: 1 }) }),
      'a 409 with no content type': () => ({ answer: { ...withheld('m'), headers: {} } }),
      'a reply with no integer status': () => ({ answer: { statusCode: '201', headers: {}, body: '' } }),
      'an answer beside a request': (sc, shown) => ({ req: shown, answer: withheld('m') }),
    };
    for (const [name, lie] of Object.entries(REFUSED)) {
      const t = steeredWorld();
      t.state.lie = lie;
      assert.match(await refusal(publish(t.w.root, ['account'])), /neither a request nor a reply/, name);
      assert.equal(sends(t.w), 0, `${name}: nothing sent`);
    }
    const PASSES = {
      'a plain pass': (sc, shown) => ({ req: shown }),
      'a pass with an empty hit list': (sc, shown) => ({ req: shown, hit: [] }),
      'a null-prototype pass': (sc, shown) => Object.assign(Object.create(null), { req: shown }),
    };
    for (const [name, lie] of Object.entries(PASSES)) {
      const t = steeredWorld();
      t.state.lie = lie;
      assert.deepEqual([await refusal(publish(t.w.root, ['account'])), sends(t.w)], ['ok', 1], `control: ${name} leaves`);
    }
    // The barrier's own answers: everything held (its 204, a success with nothing sent) and a withheld 409.
    const all = steeredWorld();
    all.real.hold('h', [ACCOUNT], [], 'a held account');
    assert.deepEqual([await refusal(publish(all.w.root, ['account'])), sends(all.w)], ['ok', 0], 'control: the barrier\'s 204');
    const held = steeredWorld();
    held.real.hold('h', [ACCOUNT], [], 'a held account');
    const unread = 'a publish request that could not be read was not sent: the publish of account is withheld in this run';
    assert.deepEqual([await refusal(held.w.root.dataverse.post(`${S.API}/PublishXml`, {})), sends(held.w)], [`409: ${unread}`, 0], 'control: the barrier\'s withheld 409');
    const shown = Object.freeze({ method: 'POST', url: `${S.API}/PublishXml`, headers: Object.freeze({ 'Content-Type': 'application/json', 'X-List': Object.freeze(['a', 'b']) }), body: JSON.stringify(D.publishOf(['account', 'contact'])) });
    const cut = { tables: new Set(['contact']), dashboards: new Set() };
    const built = PT.applyTrim(shown, cut);
    const as = (v) => PT.trimCut(shown, { ...built, headers: { ...built.headers, 'X-List': v } });
    assert.equal(as('a,b'), null, '(c) a scalar "a,b" in place of the list is not the trim');
    assert.equal(as('a;b'), null, '(c) control: a header that differs is not a trim');
    assert.deepEqual(PT.trimCut(shown, built), cut, '(c) control: the gate\'s own trim is');
    // (d) A pin screen's answer: only the pin's own 409 (host/publication-barrier.js refusePin) is answered.
    for (const [name, screen, expected] of [
      ['a bare 409', () => ({ statusCode: 409, headers: {}, body: '' }), /did not answer whether it may leave/],
      ['a 201', () => ({ statusCode: 201, headers: {}, body: '' }), /did not answer whether it may leave/],
      ['a thenable', () => ({ then: (ok) => ok(null) }), /did not answer whether it may leave/],
      ['control: the real pin', null, /^409: .* was not sent: the create of that row is pinned/],
    ]) {
      const w = world(E);
      const real = createPublicationBarrier();
      real.pinCreate({ collection: 'systemforms', idField: 'formid', id: D.ROOT, matches: () => false });
      w.run.bindPublicationBarrier(Object.assign(Object.create(real), screen ? { pinScreen: () => screen } : {}));
      assert.match(await refusal(createForm(w.root)), expected, name);
      assert.equal(sends(w), 0, `${name}: nothing sent`);
    }
  });

  // A decision is this request's, not recognised by its shape (leave-loop.js screenDecision): (a) the 204 of a publish of
  // nothing is answered only for a PublishXml whose whole target set the gate read — a PATCH or another create told 204 is
  // refused; (b) a 409 carries a reason of the closed list the barrier answers with, for the kind of request it answers it
  // for — a free text, or a publish-all reason for a PublishXml, is refused; (c) a pin screen that answers undefined has
  // not said a write may leave; (d) an answer object read before (another call's) is refused; (e) a trim's body longer
  // than the shown one's (plus MAX_BODY) is refused before it is parsed, and its headers are read into a null-prototype
  // record of the shown request's names only — an own `__proto__` header is refused, not dropped.
  test(`dispatch facets (${where}): a decision is tied to this request — (a) a 204 only for a read PublishXml, (b) a 409 reason only from the closed list for its kind, (c) undefined from a pin screen is not a pass, (d) a saved answer is refused, (e) a trim body is bounded before parsing and an own __proto__ header is refused; controls: the barrier's 204, its every-table 409, null from a pin screen`, async () => {
    const NOT_THIS = /the publication barrier answered a reply it does not give to this request/;
    const JSON_TYPE = { 'content-type': 'application/json; charset=utf-8' };
    const withheld = (message) => ({ statusCode: 409, headers: { ...JSON_TYPE }, body: JSON.stringify({ error: { code: 'publication-withheld', message } }) });
    const ALL = `${S.API}/PublishAllXml`;
    const EVERY = 'a publish of every table was not sent: the publish of account is withheld in this run';
    // (a) A 204 told for a request that is not a publish the gate read whole.
    for (const [name, call] of [['a PATCH', (v) => v.dataverse.patch(`${S.API}/accounts(${D.ROOT})`, { name: 'a' })], ['a create', (v) => v.dataverse.post(ROWS, { name: 'a' })], ['a publish of every table', (v) => v.dataverse.post(ALL, {})]]) {
      const t = steeredWorld();
      t.state.lie = () => ({ answer: { statusCode: 204, headers: {}, body: '' } });
      assert.match(await refusal(call(t.w.root)), NOT_THIS, `(a) ${name}`);
      assert.equal(sends(t.w), 0, `(a) ${name}: nothing sent`);
    }
    // (b) A 409 whose reason is not the barrier's for this kind of request.
    for (const [name, call, message] of [
      ['a free text on a publish of every table', (v) => v.dataverse.post(ALL, {}), 'held by the test'],
      ['the every-table reason on a PublishXml', (v) => publish(v), EVERY],
      ['the every-table reason with a name that is not one', (v) => v.dataverse.post(ALL, {}), 'a publish of every table was not sent: the publish of account\ncontact is withheld in this run'],
    ]) {
      const t = steeredWorld();
      t.state.lie = () => ({ answer: withheld(message) });
      assert.match(await refusal(call(t.w.root)), NOT_THIS, `(b) ${name}`);
      assert.equal(sends(t.w), 0, `(b) ${name}: nothing sent`);
    }
    const every = steeredWorld();
    every.real.hold('h', [ACCOUNT], [], 'a held account');
    assert.deepEqual([await refusal(every.w.root.dataverse.post(ALL, {})), sends(every.w)], [`409: ${EVERY}`, 0], 'control: the barrier\'s every-table 409');
    // (c) A pin screen's undefined; control: its null.
    for (const [name, answer, expected] of [['undefined', undefined, /did not answer whether it may leave/], ['control: null', null, /^ok$/]]) {
      const w = world(E);
      const real = createPublicationBarrier();
      w.run.bindPublicationBarrier(Object.assign(Object.create(real), { pinScreen: () => () => answer }));
      assert.match(await refusal(createForm(w.root)), expected, `(c) ${name}`);
    }
    // (d) The answer object of an earlier call, handed back for a later one; and a pin's 409 handed back again.
    const saved = steeredWorld();
    saved.real.hold('h', [ACCOUNT], [], 'a held account');
    let kept = null;
    saved.state.lie = (s) => { kept = kept || s; return kept; };
    assert.equal(await refusal(saved.w.root.dataverse.post(ALL, {})), `409: ${EVERY}`, '(d) control: the first call is answered');
    assert.match(await refusal(saved.w.root.dataverse.post(ALL, {})), NOT_THIS, '(d) the saved answer');
    const pinned = world(E);
    const pinReal = createPublicationBarrier();
    pinReal.pinCreate({ collection: 'systemforms', idField: 'formid', id: D.ROOT, matches: () => false });
    let pinKept = null;
    pinned.run.bindPublicationBarrier(Object.assign(Object.create(pinReal), { pinScreen: () => { const screen = pinReal.pinScreen(); return (req) => { pinKept = pinKept || screen(req); return pinKept; }; } }));
    assert.match(await refusal(createForm(pinned.root)), /^409: .* was not sent: the create of that row is pinned/, '(d) control: the pin\'s first 409');
    assert.match(await refusal(createForm(pinned.root)), /did not answer whether it may leave/, '(d) the pin\'s saved 409');
    assert.equal(sends(pinned), 0);
    // (e) A trim answered with a body far longer than the shown one is not parsed; an own __proto__ header is refused.
    const long = steeredWorld();
    long.state.lie = (s, out) => ({ req: { ...out, body: `${out.body}${' '.repeat(40000)}` } });
    const parse = JSON.parse;
    const parsed = [];
    JSON.parse = function (text, ...rest) { if (typeof text === 'string' && text.length > 40000) parsed.push(text.length); return Reflect.apply(parse, this, [text, ...rest]); };
    let longOut;
    try { longOut = await refusal(publish(long.w.root, ['account', 'contact'])); } finally { JSON.parse = parse; }
    assert.match(longOut, /not a trim of the one it screened/, '(e) the long body');
    if (where === 'node') assert.deepEqual(parsed, [], '(e) the long body was not parsed');
    const proto = steeredWorld();
    proto.real.hold('h', [CONTACT], [], 'a held contact');
    proto.state.lie = (s) => (s.req && s.hit && s.hit.length ? { ...s, req: { ...s.req, headers: Object.defineProperty({ ...s.req.headers }, '__proto__', { value: 'x', enumerable: true, writable: true, configurable: true }) } } : s);
    assert.match(await refusal(publish(proto.w.root, ['account', 'contact'])), /not a trim of the one it screened/, '(e) an own __proto__ header');
    assert.equal(sends(proto.w), 0);
    const trim = steeredWorld();
    trim.real.hold('h', [CONTACT], [], 'a held contact');
    assert.deepEqual([await refusal(publish(trim.w.root, ['account', 'contact'])), sends(trim.w)], ['ok', 1], '(e) control: the real trim leaves');
  });

  // The 204 of a publish of nothing is the gate's only on the barrier's own evidence for this request (leave-loop.js
  // screenDecision): the names the barrier withheld, minted for the very copy it was shown, exactly the whole target set the
  // gate reads from that copy. A bare 204 says nothing about which names were held. The evidence is the barrier's own record
  // of the cut it decided for that copy, read through the port the gate kept when it bound the barrier — never the envelope a
  // screen returns, which a screen wrapping the barrier's can write whole, matching names and all, with nothing held.
  test(`dispatch facets (${where}): an all-cut 204 needs the barrier's evidence for this request — a bare 204 for an unheld or a partly held publish, a full cut the barrier never decided, evidence minted for another request, a subset or a superset of the targets, or no cut list is refused, nothing sent; control: the real barrier holding every target answers 204 unsent`, async () => {
    const NOT_THIS = /the publication barrier answered a reply it does not give to this request/;
    const BARE = () => ({ answer: { statusCode: 204, headers: {}, body: '' } });
    for (const [name, held, lie] of [
      ['a bare 204 for an unheld publish', [], BARE],
      ['a bare 204 for a partly held publish', [CONTACT], BARE],
      ['a full cut the barrier never decided (nothing held)', [], (s, out) => ({ answer: { statusCode: 204, headers: {}, body: '' }, cut: ['account', 'contact'], of: out })],
      ['a full cut the barrier never decided (part held)', [CONTACT], (s, out) => ({ answer: { statusCode: 204, headers: {}, body: '' }, cut: ['account', 'contact'], of: out })],
      ['evidence minted for another request', [ACCOUNT, CONTACT], (s, out) => ({ ...s, of: { ...out } })],
      ['a subset of the targets', [ACCOUNT, CONTACT], (s) => ({ ...s, cut: ['contact'] })],
      ['a name the request does not publish', [ACCOUNT, CONTACT], (s) => ({ ...s, cut: [...(s.cut || []), 'lead'] })],
      ['no cut list', [ACCOUNT, CONTACT], (s) => ({ answer: s.answer, of: s.of })],
    ]) {
      const t = steeredWorld();
      if (held.length) t.real.hold('h', held, [], 'held');
      t.state.lie = lie;
      assert.match(await refusal(publish(t.w.root, ['account', 'contact'])), NOT_THIS, name);
      assert.equal(sends(t.w), 0, `${name}: nothing sent`);
    }
    const control = steeredWorld();
    control.real.hold('h', [ACCOUNT, CONTACT], [], 'held');
    assert.deepEqual([await refusal(publish(control.w.root, ['account', 'contact'])), sends(control.w)], ['ok', 0], 'control: the barrier\'s own evidence');
  });

  // A local 409 is rendered by the gate from a closed list of reasons and slots it checks itself (leave-loop.js pinAnswerOf):
  // no text a screen wrote reaches the caller. A change set's reading problem is the gate's own reading of its own copy.
  test(`dispatch facets (${where}): a pin's 409 is the gate's rendering — a change set problem that is not the gate's own reading, a part's method that is not a write, or a withheld name that is not a table or dashboard key is refused, nothing sent; control: the real pin's 409 for an unreadable change set`, async () => {
    const TAIL = ' was not sent: the create of that row is pinned to the draft this build made';
    const TYPE = 'multipart/mixed; boundary=batch_k';
    const batch = (v) => v.dataverse.postRaw(`${S.API}/$batch`, 'not a batch', { headers: { 'Content-Type': TYPE } });
    const pinned = (message) => ({ statusCode: 409, headers: { 'content-type': 'application/json; charset=utf-8' }, body: JSON.stringify({ error: { code: 'create-local-draft-changed', message } }) });
    for (const [name, message] of [
      ['a problem the gate does not read', `a change set that could not be read (call the help desk), which may carry it at ${D.ROOT}${TAIL}`],
      ['a part that only reads', `a GET of the row, in a change set at ${D.ROOT}${TAIL}`],
    ]) {
      const w = world(E);
      w.run.bindPublicationBarrier(Object.assign(Object.create(createPublicationBarrier()), { pinScreen: () => () => pinned(message) }));
      assert.match(await refusal(batch(w.root)), /did not answer whether it may leave/, name);
      assert.equal(sends(w), 0, `${name}: nothing sent`);
    }
    const w = world(E);
    const real = createPublicationBarrier();
    real.pinCreate({ collection: 'systemforms', idField: 'formid', id: D.ROOT, matches: () => true });
    w.run.bindPublicationBarrier(real);
    const expected = JSON.parse(real.pinScreen()({ method: 'POST', url: `${S.API}/$batch`, headers: { 'Content-Type': TYPE }, body: 'not a batch' }).body).error.message;
    assert.match(expected, /^a change set that could not be read \(.+\), which may carry it at /);
    // postRaw answers the body as its text; the refusal's message is read from it.
    const raw = async (p) => { const v = await p; return `${v.status}: ${JSON.parse(typeof v.body === 'string' ? v.body : JSON.stringify(v.body)).error.message}`; };
    assert.deepEqual([await raw(batch(w.root)), sends(w)], [`409: ${expected}`, 0], 'control: the real pin');
    const odd = steeredWorld();
    odd.state.lie = () => ({ answer: { statusCode: 409, headers: { 'content-type': 'application/json; charset=utf-8' }, body: JSON.stringify({ error: { code: 'publication-withheld', message: 'a publish of every table was not sent: the publish of visit:https://example.invalid is withheld in this run' } }) } });
    assert.match(await refusal(odd.w.root.dataverse.post(`${S.API}/PublishAllXml`, {})), /the publication barrier answered a reply it does not give to this request/, 'a withheld name that is not a key');
    assert.equal(sends(odd.w), 0);
  });

  // A publish is read only within fixed budgets, checked on its text before anything parses it (publish-request.js
  // withinBudget: 262,144 UTF-16 code units, 1,024 `<entity`/`<dashboard` openings) and again on the ParameterXml it
  // carries, where a JSON escape can spell `<`, before the barrier is asked. Each JSON.parse of a PublishXml payload is
  // counted, by whether the barrier or the gate made it: a body past either budget is refused before either parses it, an
  // escaped one before the barrier does, nothing sent, held or not; the barrier's trim of a publish within them leaves.
  test(`dispatch facets (${where}): a publish is read only within fixed budgets — a body past the size or the opening budget is refused before the gate's or the barrier's parser reads it, one whose escaped openings are past it before the barrier's, nothing sent; control: a trim just within both budgets leaves`, async () => {
    const OVER = /past the budget the gate reads a publish within/;
    const many = (n) => Array.from({ length: n }, (_, i) => `t${i}`).concat('contact');
    const escaped = (n) => ({ ParameterXml: `<importexportxml><entities>${many(n).map((t) => `\u003centity>${t}</entity>`).join('')}</entities></importexportxml>` });
    const parses = { gate: 0, barrier: 0 };
    // Whose parse it is, by the frame that made it: the barrier's screen, or the publish gate's own reading (engine/gates).
    // The workflow-effect gate's reading of a write body (engine/context/workflow-effect-gate.js) is a gate of its own.
    const whose = (stack) => (/publication-barrier\.js/.test(stack) ? 'barrier' : /engine[\\/]gates[\\/]/.test(stack.split('\n')[2] || '') ? 'gate' : null);
    const realms = [JSON, ...(where === 'bare vm' ? [require('node:vm').runInContext('JSON', bare.context)] : [])];
    const own = realms.map((J) => J.parse);
    realms.forEach((J, i) => {
      J.parse = function parse(text, ...rest) {
        const by = typeof text === 'string' && text.includes('ParameterXml') ? whose(new Error().stack) : null;
        if (by) parses[by] += 1;
        return own[i].call(this, text, ...rest);
      };
    });
    try {
      for (const [name, body, gate, held] of [
        ['a body past the size budget', { ...D.publishOf(['account', 'contact']), pad: 'x'.repeat(300000) }, 0, true],
        ['a body past the size budget, nothing held', { ...D.publishOf(['account']), pad: 'x'.repeat(300000) }, 0, false],
        ['more openings than the budget', D.publishOf(many(1100)), 0, true],
        ['more openings than the budget, spelled as JSON escapes', JSON.stringify(escaped(1100)).replace(/</g, '\\u003c'), 1, true],
      ]) {
        const t = steeredWorld();
        if (held) t.real.hold('h', [CONTACT], [], 'held');
        parses.gate = 0;
        parses.barrier = 0;
        assert.match(await refusal(t.w.root.dataverse.post(`${S.API}/PublishXml`, body)), OVER, name);
        assert.deepEqual([sends(t.w), parses.barrier, parses.gate], [0, 0, gate], `${name}: nothing sent; the barrier's and the gate's parses`);
      }
      const t = steeredWorld();
      t.real.hold('h', [CONTACT], [], 'held');
      parses.barrier = 0;
      parses.gate = 0;
      assert.deepEqual([await refusal(t.w.root.dataverse.post(`${S.API}/PublishXml`, D.publishOf(many(1000)))), sends(t.w)], ['ok', 1], 'control: within the budgets');
      assert.ok(parses.barrier > 0 && parses.gate > 0, `control: the barrier and the gate read it (${JSON.stringify(parses)})`);
    } finally {
      realms.forEach((J, i) => { J.parse = own[i]; });
    }
  });

  // A barrier method tells its change when it returns (barrier-changes.js), and code it runs before then — here an id's
  // toString, read while a hold registers its ids — can start a send. That send's decision would be made on a barrier half
  // changed, the count it compares not yet moved: the barrier tells the gate as soon as a change is under way, and a pass
  // decided while one is is refused, nothing sent. Control: started before the hold changed anything, the publish leaves.
  test(`dispatch facets (${where}): a publish decided while a barrier change is under way — started from inside a hold, after it registered an id — is refused, nothing sent; control: started before the hold changed anything, it leaves`, async () => {
    for (const [name, early, expected] of [['inside the change', false, [/barrier was changing/, 0]], ['control: before any change', true, [/^ok$/, 1]]]) {
      const w = world(E);
      const real = createPublicationBarrier();
      w.run.bindPublicationBarrier(real);
      let started = null;
      const id = { toString() { if (!started) started = publish(w.root, ['contact']); return D.DASHBOARD; } };
      real.hold('h', [CONTACT], early ? [id, D.ROOT] : [D.ROOT, id], 'held');
      const [said, sent] = [await refusal(started), sends(w)];
      assert.match(said, expected[0], name);
      assert.equal(sent, expected[1], `${name}: sends`);
    }
  });

  // The barrier keeps one cell saying a change is under way, set before any watcher is told and read by a gate however
  // late it bound (barrier-changes.js createChangeTally). A run bound while a change is open hears only its end, and a run
  // whose watcher comes after another's is told after that one's callback has run: either way a publish started then is
  // decided on a barrier half changed — `contact` not yet held — unless the gate reads the cell. Control: started outside
  // any change, the publish leaves.
  test(`dispatch facets (${where}): a change in progress is seen by a gate that binds late — a run bound during an open change, or told after an earlier watcher's callback started a publish, refuses it, nothing sent; control: outside any change it leaves`, async () => {
    const UNSETTLED_ = /barrier was changing/;
    {
      const real = createPublicationBarrier();
      let w = null;
      let started = null;
      const id = { toString() { if (!w) { w = world(E); w.run.bindPublicationBarrier(real); started = publish(w.root, ['contact']); } return D.DASHBOARD; } };
      real.hold('h', [CONTACT], [D.ROOT, id], 'held');
      assert.match(await refusal(started), UNSETTLED_, 'bound during an open change');
      assert.equal(sends(w), 0, 'bound during an open change: nothing sent');
    }
    {
      const real = createPublicationBarrier();
      const w = world(E);
      let started = null;
      real.publishScreen().watch((what) => { if (what === 'changing' && !started) started = publish(w.root, ['contact']); });
      w.run.bindPublicationBarrier(real);
      real.hold('h', [CONTACT], [], 'held');
      assert.match(await refusal(started), UNSETTLED_, 'told after an earlier watcher started a publish');
      assert.equal(sends(w), 0, 'told after an earlier watcher: nothing sent');
    }
    const real = createPublicationBarrier();
    const w = world(E);
    real.publishScreen().watch(() => {});
    w.run.bindPublicationBarrier(real);
    real.hold('h', [CONTACT], [], 'held');
    assert.deepEqual([await refusal(publish(w.root, ['account'])), sends(w)], ['ok', 1], 'control: outside any change');
  });

  // The receipt's identity is the gate's, read on its own copy of the bytes that leave (receipt-evidence.js ownsReceipt):
  // a direct POST whose path the gate reads as one canonical path to the systemforms collection (no \$batch), whose body
  // is a JSON object naming the root in `formid` and hashing (canonical JSON, engine/support/sha256.js) to the receipt's
  // hash, through the connection the receipt was issued for. Nothing the kit answers makes a request the receipt's: a
  // reader that would own anything is not asked. The right hash to another collection records nothing; the receipt's
  // create through a path the gate cannot read as one (a percent escape) or through another connection is refused,
  // nothing sent and nothing noted; control: the exact create records its dispatch and its answer.
  test(`dispatch facets (${where}): receipt identity is the gate's — a kit reader that owns anything is not asked; the right hash to another collection records nothing; a percent-spelled path or another connection is refused unsent; control: the exact create is noted`, async () => {
    const r = {};
    const owning = { ...D.D_KIT, receiptOwns: () => true };
    for (const [name, kit, push, receipt] of [
      ['an owning reader, another body', owning, (v) => v.dataverse.post(ROWS, { name: 'unrelated' }), {}],
      ['the right hash to another collection', D.D_KIT, (v) => v.dataverse.post(ROWS, D.FORM), {}],
      ['a percent-spelled path', D.D_KIT, (v) => v.dataverse.post(`${S.API}/system%66orms`, D.FORM), {}],
      ['another connection', D.D_KIT, (v) => v.dataverse.post(D.FORMS, D.FORM), { role: 'other' }],
      ['control', D.D_KIT, createForm, {}],
    ]) {
      const w = world(E, { kit });
      const out = await refusal(w.run.runDashboardReceipt(w.root, D.receiptOf(plainStore(w.log), receipt), push));
      r[name] = [out.split(':')[0], w.log];
    }
    assert.deepEqual(r, {
      'an owning reader, another body': ['ok', ['handoff POST accounts']],
      'the right hash to another collection': ['ok', ['handoff POST accounts']],
      'a percent-spelled path': ['gate-scope-refused', []],
      'another connection': ['gate-scope-refused', []],
      'control': ['ok', ['note receipt-dispatch attempt-1', 'handoff POST systemforms', 'note receipt-answer attempt-1']],
    });
  });

  // The reply's evidence is the gate's to accept: an acknowledgement is a complete 200, 201 or 204 the kit reads as the
  // create made, answering exactly true; a not-started answer is a complete refusal (an integer status of 400 or more) the
  // kit reads as not started, exactly true. A truthy answer, a promise, or a kit's true for a reply that is not one of
  // those records nothing; control: the real readers record both.
  test(`dispatch facets (${where}): a reply is acknowledged, or noted not started, only on a complete reply of its kind that the kit answers exactly true for — a truthy or promised answer, or true for a 202 or a 204, records nothing (controls: the real readers)`, async () => {
    const r = {};
    const ACCEPTED = () => ({ statusCode: 202, headers: {}, body: '' });
    for (const [name, kit, respond] of [
      ['create: "yes"', { ...D.D_KIT, createAnswered: () => 'yes' }, null],
      ['create: a promise of true', { ...D.D_KIT, createAnswered: () => Promise.resolve(true) }, null],
      ['create: true for a 202', { ...D.D_KIT, createAnswered: () => true }, ACCEPTED],
      ['create: control', D.D_KIT, null],
    ]) {
      const w = world(E, { kit, respond });
      const out = await refusal(w.run.runDashboardReceipt(w.root, D.receiptOf(plainStore(w.log)), createForm));
      r[name] = [out, w.log.filter((l) => l.startsWith('note receipt-answer'))];
    }
    for (const [name, kit, respond] of [
      ['not started: 1', { ...D.D_KIT, notStartedAnswer: () => 1 }, NOT_STARTED],
      ['not started: true for a 204', { ...D.D_KIT, notStartedAnswer: () => true }, null],
      ['not started: control', D.D_KIT, NOT_STARTED],
    ]) {
      const w = world(E, { kit, respond });
      const win = w.run.openAttemptWindow(plainStore(w.log), 'attempt-1', 1);
      await refusal(w.root.dataverse.post(ROWS, { name: 'a' }));
      win.end();
      r[name] = w.log.filter((l) => l.startsWith('note not-started'));
    }
    assert.deepEqual(r, {
      'create: "yes"': ['ok', []],
      'create: a promise of true': ['ok', []],
      'create: true for a 202': ['ok', []],
      'create: control': ['ok', ['note receipt-answer attempt-1']],
      'not started: 1': [],
      'not started: true for a 204': [],
      'not started: control': ['note not-started attempt-1'],
    });
  });

  // The receipt's target is the Web API's systemforms collection itself, `/api/data/v<major>.<minor>/systemforms` (the
  // SDK's query allowed): the receipt's create through a navigation path or a prefixed root that only ends in
  // `/systemforms` is refused unsent — the service may make the row there too, and the gate cannot tell. At the collection,
  // the body's own digest and `formid` decide: the root named with another digest, or the receipt's digest of another
  // `formid`, is not the receipt's create (it leaves and records nothing, as on today's route).
  test(`dispatch facets (${where}): the receipt's target is the exact systemforms collection — a navigation path or a prefixed root ending in it is refused unsent; at the collection another digest, or the receipt's digest of another formid, records nothing; control: the SDK's query is the receipt's`, async () => {
    const OTHER = Object.freeze({ ...D.FORM, formid: '1b7c5e3a-1d2f-4a6b-9c8d-7e6f5a4b3c2d' });
    const r = {};
    for (const [name, push, receipt] of [
      ['a navigation path', (v) => v.dataverse.post(`${S.API}/solutions(${D.ROOT})/systemforms`, D.FORM), {}],
      ['a prefixed root', (v) => v.dataverse.post(`${new URL(S.API).origin}/x/api/data/v9.2/systemforms`, D.FORM), {}],
      ['a version no client of the engine sends', (v) => v.dataverse.post(`${new URL(S.API).origin}/api/data/v99.99/systemforms`, D.FORM), {}],
      ['another digest at the collection', (v) => v.dataverse.post(D.FORMS, { ...D.FORM, name: 'Another' }), {}],
      ['the receipt\'s digest of another formid', (v) => v.dataverse.post(D.FORMS, OTHER), { bodySha256: D.sha256Of(OTHER) }],
      ['control: the SDK\'s query', (v) => v.dataverse.post(`${D.FORMS}?$select=formid`, D.FORM), {}],
      ['control: the SDK\'s version', (v) => v.dataverse.post(`${new URL(S.API).origin}/api/data/v9.0/systemforms`, D.FORM), {}],
    ]) {
      const w = world(E);
      const out = await refusal(w.run.runDashboardReceipt(w.root, D.receiptOf(plainStore(w.log), receipt), push));
      r[name] = [out.split(':')[0], w.log];
    }
    assert.deepEqual(r, {
      'a navigation path': ['gate-scope-refused', []],
      'a prefixed root': ['gate-scope-refused', []],
      'a version no client of the engine sends': ['gate-scope-refused', []],
      'another digest at the collection': ['ok', ['handoff POST systemforms']],
      'the receipt\'s digest of another formid': ['ok', ['handoff POST systemforms']],
      'control: the SDK\'s query': ['ok', ['note receipt-dispatch attempt-1', 'handoff POST systemforms', 'note receipt-answer attempt-1']],
      'control: the SDK\'s version': ['ok', ['note receipt-dispatch attempt-1', 'handoff POST systemforms', 'note receipt-answer attempt-1']],
    });
  });

  // The reply's evidence is the gate's own reading first (dispatch-facets.js, by the rules of the ambient readers in
  // host/managed-feature-contract.js), and only then the kit's: a kit that answers true for anything records nothing for a
  // 201 or an OData-EntityId naming another row, a reply cut off or failed in transport, a 5xx, or a refusal with no
  // Dataverse error code. An acknowledgement needs the root named — in the reply's `formid` or its OData-EntityId — except
  // the ambient reader's one case without a name, an empty 204.
  test(`dispatch facets (${where}): a kit that answers true for anything is not the evidence — a reply naming another row or no row (but an empty 204), cut off, failed, a 5xx, or a refusal with no error code records nothing`, async () => {
    const OTHER_ROW = '1b7c5e3a-1d2f-4a6b-9c8d-7e6f5a4b3c2d';
    const yes = { ...D.D_KIT, createAnswered: () => true, notStartedAnswer: () => true };
    const r = {};
    for (const [name, reply] of [
      ['create: a 201 naming another row', { statusCode: 201, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ formid: OTHER_ROW }) }],
      ['create: an OData-EntityId naming another row', { statusCode: 204, headers: { 'odata-entityid': `${D.FORMS}(${OTHER_ROW})` }, body: '' }],
      ['create: a cut-off 201', { statusCode: 201, headers: {}, body: '', incompleteResponse: true }],
      ['create: a 201 that failed in transport', { statusCode: 201, headers: {}, body: '', error: 'socket hang up' }],
      // A complete reply that names no row at all is the absence of a contradiction, not evidence that the root was made:
      // only an empty 204 is acknowledged without a row named (the ambient reader's case, kept).
      ['create: a 201 with an empty object and no entity id', { statusCode: 201, headers: { 'content-type': 'application/json' }, body: '{}' }],
      ['create: a 200 with an empty object and no entity id', { statusCode: 200, headers: { 'content-type': 'application/json' }, body: '{}' }],
      ['create: an empty 201 with no entity id', { statusCode: 201, headers: {}, body: '' }],
      ['create: control, a 201 naming the root', { statusCode: 201, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ formid: D.ROOT }) }],
      ['create: control, an empty object with an entity id naming the root', { statusCode: 201, headers: { 'odata-entityid': `${D.FORMS}(${D.ROOT})` }, body: '{}' }],
      ['create: control, an empty 204', { statusCode: 204, headers: {}, body: '' }],
    ]) {
      const w = world(E, { kit: yes, respond: () => reply });
      await refusal(w.run.runDashboardReceipt(w.root, D.receiptOf(plainStore(w.log)), createForm));
      r[name] = w.log.filter((l) => l.startsWith('note receipt-answer'));
    }
    for (const [name, reply] of [
      ['not started: a 503', { statusCode: 503, headers: {}, body: 'unavailable' }],
      ['not started: a 400 with no error code', { statusCode: 400, headers: {}, body: '{}' }],
      ['not started: a cut-off 400 with a code', { ...NOT_STARTED(), incompleteResponse: true }],
    ]) {
      const w = world(E, { kit: yes, respond: () => reply });
      const win = w.run.openAttemptWindow(plainStore(w.log), 'attempt-1', 1);
      await refusal(w.root.dataverse.post(ROWS, { name: 'a' }));
      win.end();
      r[name] = w.log.filter((l) => l.startsWith('note not-started'));
    }
    assert.deepEqual(r, {
      'create: a 201 naming another row': [],
      'create: an OData-EntityId naming another row': [],
      'create: a cut-off 201': [],
      'create: a 201 that failed in transport': [],
      'create: a 201 with an empty object and no entity id': [],
      'create: a 200 with an empty object and no entity id': [],
      'create: an empty 201 with no entity id': [],
      'create: control, a 201 naming the root': ['note receipt-answer attempt-1'],
      'create: control, an empty object with an entity id naming the root': ['note receipt-answer attempt-1'],
      'create: control, an empty 204': ['note receipt-answer attempt-1'],
      'not started: a 503': [],
      'not started: a 400 with no error code': [],
      'not started: a cut-off 400 with a code': [],
    });
  });

  // A store's hold of its epoch is the store's code: it may answer before it ran the hand-off, throw, catch what the
  // hand-off threw, or change the run's state before it calls back. None of these lets a request leave unheld.
  test(`dispatch facets (${where}): a store's hold that answers or throws before it ran the hand-off is refused, and its late call sends nothing; one that swallows the hand-off's throw does not make it a success`, async () => {
    const r = {};
    for (const [name, holdEpoch] of [
      ['answers, then calls later', (t, e, fn) => { queueMicrotask(() => { try { fn(); } catch { /* the late call is refused */ } }); }],
      ['throws, then calls later', (t, e, fn) => { queueMicrotask(() => { try { fn(); } catch { /* the late call is refused */ } }); throw new Error('hold failed'); }],
      ['swallows the hand-off\'s throw', (t, e, fn) => { w0.run.newAttempt(); try { return fn(); } catch { return 'swallowed'; } }],
      ['control: holds', (t, e, fn) => fn()],
    ]) {
      const w = world(E);
      w0 = w;
      w.run.openAttemptWindow({ ...plainStore(w.log), holdEpoch }, 'attempt-1', 1);
      const out = await refusal(w.root.dataverse.post(ROWS, { name: 'a' }));
      await ticks();
      r[name] = [out.replace(/ \(.*$/, ''), w.log.filter((l) => l.startsWith('handoff '))];
    }
    assert.deepEqual(r, {
      'answers, then calls later': [`gate-scope-refused: a request was not handed off: a store answered without running its hand-off`, []],
      'throws, then calls later': [`gate-scope-refused: a request was not handed off: the store no longer holds its attempt in the epoch it was marked under`, []],
      'swallows the hand-off\'s throw': [`gate-scope-refused: a request was not handed off: the attempt it was admitted in is over`, []],
      'control: holds': ['ok', ['handoff POST accounts']],
    });
  });

  test(`dispatch facets (${where}): a store's hold that places a publication hold or opens another attempt window before it calls back refuses the request, nothing sent (control: a hold that changes nothing)`, async () => {
    const r = {};
    for (const change of ['a publication hold', 'another window', 'a barrier already held, bound', 'nothing']) {
      const w = world(E);
      const real = createPublicationBarrier();
      // A barrier bound while the stores hold the request is a change too, though nothing told the run of its hold.
      if (change === 'a barrier already held, bound') real.hold('other', [ACCOUNT], [], 'another attempt');
      else w.run.bindPublicationBarrier(real);
      const holdEpoch = (t, e, fn) => {
        if (change === 'a publication hold') real.hold('other', [ACCOUNT], [], 'another attempt');
        if (change === 'another window') w.run.openAttemptWindow(plainStore(w.log, 'b '), 'attempt-2', 1);
        if (change === 'a barrier already held, bound') w.run.bindPublicationBarrier(real);
        return fn();
      };
      w.run.openAttemptWindow({ ...plainStore(w.log), holdEpoch }, 'attempt-1', 1);
      const out = await refusal(publish(w.root));
      r[change] = [out, w.log.filter((l) => l.startsWith('handoff '))];
    }
    const changed = `gate-scope-refused: a request was not handed off: the publication barrier or the attempt windows changed while its stores held it`;
    assert.deepEqual(r, {
      'a publication hold': [changed, []],
      'another window': [changed, []],
      'a barrier already held, bound': [changed, []],
      nothing: ['ok', ['handoff POST PublishXml']],
    });
  });

  test(`dispatch facets (${where}): a barrier already held, bound by a window's dispatch note, is a change — the pass marks nothing more, the next one is screened by it: nothing sent, the later window records no dispatch (control: a note that binds nothing)`, async () => {
    const r = {};
    for (const binds of [true, false]) {
      const w = world(E);
      const real = createPublicationBarrier();
      real.hold('other', [ACCOUNT], [], 'another attempt');
      const first = { ...plainStore(w.log, 'w1 '), noteAttemptDispatch: (token) => { w.log.push(`note w1 dispatch ${token}`); if (binds) w.run.bindPublicationBarrier(real); } };
      w.run.openAttemptWindow(first, 'attempt-1', 1);
      w.run.openAttemptWindow(plainStore(w.log, 'w2 '), 'attempt-2', 1);
      const out = await refusal(publish(w.root));
      await ticks();
      r[binds ? 'binds' : 'control'] = [out.split(':')[0], w.log.filter((l) => l.startsWith('handoff ') || l.startsWith('note '))];
    }
    assert.deepEqual(r.control, ['ok', ['note w1 dispatch attempt-1', 'note w2 dispatch attempt-2', 'handoff POST PublishXml']]);
    assert.deepEqual(r.binds[1], ['note w1 dispatch attempt-1']);
  });

  test(`dispatch facets (${where}): a dashboard receipt alone holds its own attempt's epoch through the port call — a store that cannot hold it sends nothing (control: it holds)`, async () => {
    const r = {};
    for (const holds of [false, true]) {
      const w = world(E);
      const store = { ...plainStore(w.log), holdEpoch: (t, e, fn) => { if (!holds) throw new Error('claimed by another run'); w.log.push(`hold ${t} ${e}`); return fn(); } };
      const out = await refusal(w.run.runDashboardReceipt(w.root, D.receiptOf(store), createForm));
      r[holds ? 'holds' : 'refuses'] = [out, w.log.filter((l) => l.startsWith('handoff ') || l.startsWith('hold '))];
    }
    assert.deepEqual(r, {
      refuses: [`gate-scope-refused: a request was not handed off: the store no longer holds its attempt in the epoch it was marked under (claimed by another run)`, []],
      holds: ['ok', ['hold attempt-1 1', 'handoff POST systemforms']],
    });
  });

  // A mark is the owner's record that its write may have been sent: one that fails (a throw, a rejection, or an answer
  // that is not "recorded") is kept by the scope of the request it was for, which settles with it even when its function
  // caught the request's failure — the permit is spent for good and nothing is sent. A not-started note is best-effort
  // (the attempt stays possibly applied) and is not kept.
  test(`dispatch facets (${where}): a publish journal or a window's dispatch note that fails — throws, rejects or answers false — fails its scope though its function swallowed it, and is the run's failure; nothing sent; control: a not-started note that fails is not kept, and marks that record fail nothing`, async () => {
    const BAD = {
      throws: () => { throw Object.assign(new Error('the journal is unwritable'), { name: 'StoreError' }); },
      rejects: () => Promise.reject(Object.assign(new Error('the journal is unwritable'), { name: 'StoreError' })),
      'answers false': () => false,
      'answers a promise of false': () => Promise.resolve(false),
      // A failure of nothing is still a failure: kept as an Error of its own, never read as "no failure".
      'throws nothing': () => { throw null; },
      'rejects with null': () => Promise.reject(null),
      'rejects with undefined': () => Promise.reject(undefined),
    };
    const swallowing = (send) => async (v) => { try { await send(v); } catch { /* the caller's own choice */ } return 'swallowed'; };
    const outcome = async (w, scoped) => [await scoped.then((v) => v, (e) => (e !== null && typeof e === 'object' ? `${e.name}: ${e.message}` : `not an Error: ${String(e)}`)), w.log.filter((l) => l.startsWith('handoff ')), w.run.failure() ? w.run.failure().name : null];
    const r = {};
    for (const [how, bad] of [...Object.entries(BAD), ['control: recorded', () => undefined]]) {
      const p = world(E);
      p.run.bindPublicationBarrier(createPublicationBarrier());
      r[`permit journal ${how}`] = await outcome(p, p.run.runPublishPermit(p.root, permitOf(p.log, { onDispatch: bad }), swallowing((v) => publish(v))));
      const q = world(E);
      q.run.openAttemptWindow({ ...plainStore(q.log), noteAttemptDispatch: bad }, 'attempt-1', 1);
      r[`window note ${how}`] = await outcome(q, q.root.withScope(q.run.configurationWrite(), swallowing((v) => v.dataverse.post(ROWS, { name: 'a' }))));
    }
    const n = world(E, { respond: () => NOT_STARTED() });
    n.run.openAttemptWindow({ ...plainStore(n.log), noteAttemptNotStarted: BAD.throws }, 'attempt-1', 1);
    r['control: a not-started note throws'] = await outcome(n, n.root.withScope(n.run.configurationWrite(), swallowing((v) => v.dataverse.post(ROWS, { name: 'a' }))));
    const valued = 'TypeError: a mark answered boolean, not "recorded": a mark answers nothing once its change is recorded';
    const nothing = 'Error: a mark or a note failed without giving a reason: it threw or rejected with nothing';
    const failed = (message, name) => [message, [], name];
    assert.deepEqual(r, {
      'permit journal throws': failed('StoreError: the journal is unwritable', 'StoreError'),
      'window note throws': failed('StoreError: the journal is unwritable', 'StoreError'),
      'permit journal rejects': failed('StoreError: the journal is unwritable', 'StoreError'),
      'window note rejects': failed('StoreError: the journal is unwritable', 'StoreError'),
      'permit journal answers false': failed(valued, 'TypeError'),
      'window note answers false': failed(valued, 'TypeError'),
      'permit journal answers a promise of false': failed(valued, 'TypeError'),
      'window note answers a promise of false': failed(valued, 'TypeError'),
      'permit journal throws nothing': failed(nothing, 'Error'),
      'window note throws nothing': failed(nothing, 'Error'),
      'permit journal rejects with null': failed(nothing, 'Error'),
      'window note rejects with null': failed(nothing, 'Error'),
      'permit journal rejects with undefined': failed(nothing, 'Error'),
      'window note rejects with undefined': failed(nothing, 'Error'),
      'permit journal control: recorded': ['swallowed', ['handoff POST PublishXml'], null],
      'window note control: recorded': ['swallowed', ['handoff POST accounts'], null],
      'control: a not-started note throws': ['swallowed', ['handoff POST accounts'], null],
    });
  });

  // A receipt's store error is the owner's (runDashboardReceipt throws it once its function settled): one of nothing is
  // still an error, never read as "no error".
  test(`dispatch facets (${where}): a dashboard receipt whose dispatch or answer note fails with nothing — throws or rejects with null or undefined — fails its owner though its function swallowed it; a failed dispatch note sends nothing; control: notes that record fail nothing`, async () => {
    const BAD = {
      'throws nothing': () => { throw null; },
      'rejects with null': () => Promise.reject(null),
      'rejects with undefined': () => Promise.reject(undefined),
    };
    const swallowing = (send) => async (v) => { try { await send(v); } catch { /* the caller's own choice */ } return 'swallowed'; };
    const r = {};
    for (const note of ['noteDashboardCreateDispatch', 'noteDashboardCreateAnswer']) {
      for (const [how, bad] of [...Object.entries(BAD), ['control: recorded', null]]) {
        const w = world(E);
        const store = plainStore(w.log);
        const out = await w.run.runDashboardReceipt(w.root, D.receiptOf(bad ? { ...store, [note]: bad } : store), swallowing(createForm))
          .then((v) => v, (e) => (e !== null && typeof e === 'object' ? `${e.name}: ${e.message}` : `not an Error: ${String(e)}`));
        r[`${note} ${how}`] = [out, w.log.filter((l) => l.startsWith('handoff '))];
      }
    }
    const nothing = 'Error: a mark or a note failed without giving a reason: it threw or rejected with nothing';
    assert.deepEqual(r, {
      'noteDashboardCreateDispatch throws nothing': [nothing, []],
      'noteDashboardCreateDispatch rejects with null': [nothing, []],
      'noteDashboardCreateDispatch rejects with undefined': [nothing, []],
      'noteDashboardCreateDispatch control: recorded': ['swallowed', ['handoff POST systemforms']],
      'noteDashboardCreateAnswer throws nothing': [nothing, ['handoff POST systemforms']],
      'noteDashboardCreateAnswer rejects with null': [nothing, ['handoff POST systemforms']],
      'noteDashboardCreateAnswer rejects with undefined': [nothing, ['handoff POST systemforms']],
      'noteDashboardCreateAnswer control: recorded': ['swallowed', ['handoff POST systemforms']],
    });
  });

  // A receipt's note is a required mark: its failure is kept by the receipt as it was first met (by presence, so a failure
  // of `false` is one), and by the lineage of the request and every one above it, as a journal's or a window's is — a scope
  // that catches the receipt scope's rejection still settles with it, and so does the run. The service's own answer is
  // still delivered to the push that asked.
  test(`dispatch facets (${where}): a dashboard receipt whose dispatch or answer note fails — with an Error, false, null or undefined — fails its owner, the scope that caught the owner's rejection, and the run; a failed dispatch note sends nothing, a failed answer note still delivers the service's answer; control: notes that record fail nothing`, async () => {
    const storeError = () => Object.assign(new Error('the receipt is unwritable'), { name: 'StoreError' });
    const BAD = {
      'throws an Error': () => { throw storeError(); },
      'rejects with an Error': () => Promise.reject(storeError()),
      'throws false': () => { throw false; },
      'rejects with false': () => Promise.reject(false),
      'rejects with null': () => Promise.reject(null),
      'rejects with undefined': () => Promise.reject(undefined),
    };
    const describe = (e) => (e !== null && typeof e === 'object' ? `${e.name}: ${e.message}` : `not an Error: ${String(e)}`);
    const r = {};
    for (const note of ['noteDashboardCreateDispatch', 'noteDashboardCreateAnswer']) {
      for (const [how, bad] of [...Object.entries(BAD), ['control: recorded', null]]) {
        const w = world(E);
        const store = plainStore(w.log);
        const answers = [];
        const push = async (v) => {
          try { answers.push((await createForm(v)).status); } catch (e) { answers.push(`threw ${describe(e)}`); }
          return 'pushed';
        };
        let owner = null;
        const parent = await w.root.withScope(w.run.configurationWrite(), async (v) => {
          owner = await w.run.runDashboardReceipt(v, D.receiptOf(bad ? { ...store, [note]: bad } : store), push).then((x) => x, (e) => `rejected: ${describe(e)}`);
          return 'caught';
        }).then((x) => x, (e) => `rejected: ${describe(e)}`);
        const f = w.run.failure();
        r[`${note} ${how}`] = { answers, owner, parent, sends: w.log.filter((l) => l.startsWith('handoff ')).length, run: f === null ? null : describe(f) };
      }
    }
    const nothing = 'Error: a mark or a note failed without giving a reason: it threw or rejected with nothing';
    const failed = (answer, error, sends) => ({ answers: [answer], owner: `rejected: ${error}`, parent: `rejected: ${error}`, sends, run: error });
    const store = 'StoreError: the receipt is unwritable';
    // A failure of false is kept as an Error too (scope-lineage.js failureOf): a reader asking by truth sees it.
    const lost = 'Error: a mark or a note failed with a value that reads as no failure (false): it is kept as this Error';
    assert.deepEqual(r, {
      'noteDashboardCreateDispatch throws an Error': failed(409, store, 0),
      'noteDashboardCreateDispatch rejects with an Error': failed(409, store, 0),
      'noteDashboardCreateDispatch throws false': failed(409, lost, 0),
      'noteDashboardCreateDispatch rejects with false': failed(409, lost, 0),
      'noteDashboardCreateDispatch rejects with null': failed(409, nothing, 0),
      'noteDashboardCreateDispatch rejects with undefined': failed(409, nothing, 0),
      'noteDashboardCreateDispatch control: recorded': { answers: [204], owner: 'pushed', parent: 'caught', sends: 1, run: null },
      'noteDashboardCreateAnswer throws an Error': failed(204, store, 1),
      'noteDashboardCreateAnswer rejects with an Error': failed(204, store, 1),
      'noteDashboardCreateAnswer throws false': failed(204, lost, 1),
      'noteDashboardCreateAnswer rejects with false': failed(204, lost, 1),
      'noteDashboardCreateAnswer rejects with null': failed(204, nothing, 1),
      'noteDashboardCreateAnswer rejects with undefined': failed(204, nothing, 1),
      'noteDashboardCreateAnswer control: recorded': { answers: [204], owner: 'pushed', parent: 'caught', sends: 1, run: null },
    });
  });
}

// ---- the known gaps of the explicit route only shrink ----

// The "known gap:" tests in the loop above, by name: each an opening of the explicit dispatch route pinned at today's
// result. Every one is closed (the list is empty and the ceiling 0); an opening found later is closed, not listed (the
// ceiling is never raised), so the explicit route is activated only with this list empty.
const KNOWN_GAPS = Object.freeze([]);
const KNOWN_GAP_CEILING = 0;
// A known-gap test's title as this file writes it: `dispatch facets (${where}): known gap: <name> — <what>`. Built from
// parts so that this line and the controls below are not titles themselves.
const GAP_HEAD = ['test(`dispatch facets (${where}): ', 'known', ' gap: '];
const GAP_TITLE = new RegExp(`${GAP_HEAD.join('').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^\u2014\`]+?) \u2014`, 'g');
const gapNames = (src) => [...new Set([...src.matchAll(GAP_TITLE)].map((m) => m[1]))].sort();

test('dispatch facets: the known gaps are exactly the listed ones, and the list only shrinks; negative control — a known-gap test added without a name in the list, or a listed gap whose test is gone, is a mismatch', () => {
  const src = fs.readFileSync(__filename, 'utf8');
  const listed = [...KNOWN_GAPS].sort();
  assert.deepEqual(gapNames(src), listed, 'every known-gap test is listed, and every listed gap has its test');
  assert.ok(KNOWN_GAPS.length <= KNOWN_GAP_CEILING, 'the ceiling only goes down: lower it when a gap closes, never raise it');
  // Negative controls on a planted gap: its test added without its name in the list is a mismatch; with its name listed
  // it matches, and the same list with the test gone is a mismatch again.
  const title = (name) => `  ${GAP_HEAD.join('')}${name} \u2014 x\`, () => {});\n`;
  const planted = src + title('an opening nobody listed');
  assert.notDeepEqual(gapNames(planted), listed, 'an unlisted gap');
  const plantedList = [...listed, 'an opening nobody listed'].sort();
  assert.deepEqual(gapNames(planted), plantedList, 'control: the planted gap, listed, matches');
  assert.notDeepEqual(gapNames(src), plantedList, 'a listed gap whose test is gone');
});
// ---- the hand-off table covers every hand-off point the dispatch facets' source has ----

// The points no row needs, each with its kind and its reason (the kinds of scripts/tests/gates/gate-managed-create.test.js):
//   engine     engine code over engine values that calls nothing it is given: no host code runs;
//   checked    may run host code (a coercion, a getter), but only where the next effect is preceded by the full check;
//   delegated  gate-run.js's code, whose own checks follow;
//   cleanup    a clean-up step under the total runner (engine/gates/cleanup.js).
const EXEMPT_KINDS = ['engine', 'checked', 'delegated', 'cleanup'];
const EXEMPT = [
  ['L.*', 'engine', 'engine/context/scope-lineage.js: reads and mints of the run\'s own lineages'],
  ['currentAttempt', 'engine', 'gate-run.js\'s own (it makes the facets): its attempt counter'],
  ['handoffRefused', 'engine', 'gate-run.js\'s own: makes its refusal'],
  ['still', 'engine', 'the run\'s last checks (final-leave.js): the attempt, the lineage, the call and the set, nothing of anyone else\'s'],
  ['claimLive', 'engine', 'engine/gates/claim.js live: the run\'s own claim state (its maps, the attempt counter, the lineage), nothing of anyone else\'s'],
  ['joinMarks', 'engine', 'engine/context/mark-join.js: runs the marks it is handed in order; each is a closure of this module whose outside calls are points of their own (send, mark, receiptMark, delivered)'],
  ['transferRequestScope', 'engine', 'engine/context/request-scope.js: moves the request scope onto the copy'],
  ['dispatch-facets.js: guard > m', 'engine', 'one of send\'s marks, a closure of send whose outside calls are points of send, mark and receiptMark'],
  ['dispatch-facets.js: runDashboardReceipt > (…).then', 'engine', 'the scope\'s promise (gate-run.js withScope, a native promise): its handlers only rethrow the receipt\'s kept error'],
  ['normalizeGuid', 'checked', 'coerces the root id (an object\'s toString is host code): after the attempt is read and before the scope is opened, which withScope refuses for a cancelled run or a stale attempt'],
  ['dispatch-facets.js: delivered > keep', 'engine', 'a closure of delivered: it keeps the store\'s error and calls done, whose outside calls are points of notStarted (the notStarted rows); an acknowledged reply is a 2xx, which notStarted reads as no evidence without asking anyone'],
  ['dispatch-facets.js: keep > done', 'engine', 'the same closure\'s call of done (above)'],
  ['permitOwn', 'checked', 'engine/gates/publication-answers.js reads the permit\'s scope (a getter is host code): after the attempt is read and before the scope is opened, which withScope refuses for a cancelled run or a stale attempt'],
  ['B.*', 'engine', 'engine/support/bytes.js: copies bytes the facets hold into a fresh array of their own'],
  ['grants.fenceOf', 'engine', 'engine/gates/epoch-grants.js: matches the frozen request the facets checked against this run\'s own grant tables and its connection\'s effect record, and answers the window\'s fence or a frozen copy carrying a grant; it calls nothing it is given now, but a membership grant\'s `live` is the lifecycle\'s closure, which the store calls later, at the leave, under its lease'],
  ['grants.own', 'engine', 'engine/gates/epoch-grants.js: records which window a minted handle belongs to, in its own table'],
  ['decisions.*', 'checked', 'engine/gates/leave-loop.js: reads the screen\'s answer once, closed (a Proxy\'s trap is host code), into the run\'s decision, and generates every local answer from one: the pins and the run\'s last checks are asked again before anything is marked, answered or sent'],
  ['(…).sentCreateOf', 'engine', 'engine/contract/sent-create.js: reads the method, the URL and the text of the request the facets checked and hashes them; anything that is no text it answers null for'],
  ['leaving', 'engine', 'the copy the socket is handed: a spread of the frozen request the facets checked'],
  ['from.withScope', 'delegated', 'a view of this run (viewOfRun): gate-run.js opens the scope, and the operation it runs is the `fn` rows'],
  ['again', 'delegated', 'gate-run.js handoff: the fence again, every check from the top (the window-opened act shows a window met there is marked)'],
  ['leave', 'delegated', 'gate-run.js handoff\'s tail: the physical handoff, counted there'],
  ['runCleanup', 'cleanup', 'the clean-up runner: every not-started note tried once; each step asks the run and its window again (the run row)'],
];
const USED = new Set();
const exemptSite = ({ file, fn, callee }) => {
  // An await is a point whatever it awaits: control leaves the gate until outside code settles it, so `await still(…)`
  // is not the synchronous `still` this list exempts.
  if (callee.startsWith('await ')) return false;
  const plain = callee;
  const key = `${file}: ${fn} > ${plain}`;
  const hitBy = EXEMPT.find(([p]) => (p.includes(': ') ? p === key : p.endsWith('.*') ? plain.startsWith(p.slice(0, -1)) : plain === p));
  if (hitBy) USED.add(hitBy[0]);
  return Boolean(hitBy);
};
const HP_KEYS = HP.handOffPoints({ exempt: exemptSite, modules: HP.DISPATCH_MODULES }).map((p) => p.key);
const COVERED = new Set();
const uncovered = (keys) => keys.filter((k) => !COVERED.has(k));

const F_ = 'dispatch-facets.js: ';
// The hand-off table. `key`: a point as the scanner derives it (the act runs at the first hit with it on the stack);
// `hold`: a note or callback whose answer is held a tick, the act run when it settles — for a point reached only then;
// `at`: a hit by name, for a point the stack reading cannot place (`bindPin` is create-facets.js's bindPinBarrier, handed
// in under another name), with the point it stands for in `declares`. `shape`: what is sent — `receipt` (the dashboard's
// create in its receipt, a window open), `answerFails` / `markFails` / `latched` (its answer note, its dispatch note, or a
// second create after that failed), `window` / `notStarted` (a write under open windows, answered 204 or "not started"),
// `permit` / `sentOnce` / `refused` / `withheld` (a publish under a permit: one, twice, naming more, held by another),
// `trim` (an unpermitted publish under an ordinary hold) or `bind` (the barrier's binding). `hitOwn`: from that screen on,
// the barrier answers the permit's own scope held without a cut.
const HAND_OFF_ROWS = [
  { key: `${F_}runDashboardReceipt > fn`, shape: 'receipt' },
  { key: `${F_}screened > port.screen`, shape: 'receipt' },
  { key: `${F_}sendOne > pinStop`, shape: 'receipt' },
  { key: `${F_}receiptMark > receipt.store.noteDashboardCreateDispatch`, shape: 'receipt' },
  { key: `${F_}receiptMark > (…).then`, hold: 'noteDashboardCreateDispatch', shape: 'receipt' },
  { key: `${F_}sendOne > w.store.noteAttemptDispatch`, shape: 'receipt' },
  { key: `${F_}delivered > kit.createAnswered`, shape: 'receipt', declares: [`${F_}sendOne > (…).then`] },
  { key: `${F_}delivered > receipt.store.noteDashboardCreateAnswer`, shape: 'receipt' },
  { key: `${F_}delivered > note.then`, hold: 'noteDashboardCreateAnswer', shape: 'receipt' },
  { key: `${F_}sendOne > w.store.noteAttemptDispatch`, shape: 'window' },
  { key: `${F_}sendOne > w.store.noteAttemptDispatch`, shape: 'window', windows: 2 },
  { key: `${F_}sendOne > joined.then`, hold: 'noteAttemptDispatch', shape: 'window' },
  { key: `${F_}notStarted > kit.notStartedAnswer`, shape: 'notStarted', respond: 'notStarted' },
  { key: `${F_}run > w.store.noteAttemptNotStarted`, shape: 'notStarted', respond: 'notStarted', windows: 2 },
  { key: `${F_}run > (…).then`, hold: 'noteAttemptNotStarted', shape: 'notStarted', respond: 'notStarted', windows: 2 },
  { key: `${F_}done > notes.then`, hold: 'noteAttemptNotStarted', shape: 'notStarted', respond: 'notStarted' },
  { key: `${F_}runPublishPermit > fn`, shape: 'permit' },
  { key: `${F_}sendOne > pinStop`, shape: 'permit' },
  { key: `${F_}screened > port.screen`, shape: 'permit' },
  { key: `${F_}mark > permit.onDispatch`, shape: 'permit' },
  { key: `${F_}sendOne > joined.then`, hold: 'onDispatch', shape: 'permit' },
  { key: `${F_}screened > port.screen`, shape: 'permit', hitOwn: 1 },
  { key: `${F_}screened > port.screen`, shape: 'permit', hitOwn: 2 },
  { key: `${F_}runPublishPermit > fn`, shape: 'sentOnce' },
  { key: `${F_}sendOne > pinStop`, shape: 'refused' },
  { key: `${F_}after > permit.onRefused`, shape: 'refused' },
  { key: `${F_}after > permit.onWithheld`, shape: 'withheld' },
  { key: `${F_}issued > port.cutFor`, shape: 'withheld' },
  { key: `${F_}sendOne > screened`, shape: 'trim' },
  { key: `${F_}bindPublicationBarrier > next.publishScreen`, shape: 'bind' },
  { key: null, at: 'pinScreen', shape: 'bind', declares: [`${F_}bindPublicationBarrier > bindPin`] },
];

test('dispatch hand-off points: every point the dispatch facets\' source has is a row of the hand-off table or a reasoned exemption, and nothing in the table is stale', () => {
  assert.deepEqual(uncovered(HP_KEYS), [], 'points with no row that fired at them, and no exemption');
  const named = HAND_OFF_ROWS.flatMap((row) => [...(row.key ? [row.key] : []), ...(row.declares || [])]);
  assert.deepEqual(named.filter((k) => !HP_KEYS.includes(k)), [], 'rows naming a point the source no longer has');
  assert.deepEqual(EXEMPT.map(([p]) => p).filter((p) => !USED.has(p)), [], 'exemptions that match no call');
  assert.deepEqual(EXEMPT.filter(([, kind]) => !EXEMPT_KINDS.includes(kind)).map(([p]) => p), [], 'every exemption has a kind');
});

test('dispatch hand-off points: negative control — an outside call or an await added to the dispatch facets is a point no row covers yet', () => {
  const GATES = path.join(PLUGIN_ROOT, 'engine', 'gates');
  const edit = ['    still(admission);\n    const counts =', '    still(admission);\n    port.flush();\n    const counts ='];
  const read = (file) => {
    const text = fs.readFileSync(path.join(GATES, file), 'utf8').replace(/\r\n/g, '\n');
    if (file !== 'dispatch-facets.js') return text;
    assert.equal(text.split(edit[0]).length, 2, 'the edit\'s anchor is found once');
    return text.replace(edit[0], edit[1]).replace('  function notStarted(admission, sent, o, res, receipt) {\n', '  async function notStarted(admission, sent, o, res, receipt) {\n    await settle();\n');
  };
  const missing = uncovered(HP.handOffPoints({ exempt: exemptSite, read, modules: HP.DISPATCH_MODULES }).map((p) => p.key));
  assert.ok(missing.includes(`${F_}sendOne > port.flush`), JSON.stringify(missing));
  assert.ok(missing.includes(`${F_}notStarted > await settle`), JSON.stringify(missing));
});

// An await is a point whatever it awaits: awaiting the exempt `still`, or a plain value, after the last check still
// gives control away before the socket, and neither the exemption of `still` nor the row of a synchronous call stands in.
test('dispatch hand-off points: negative control — `await still(admission)` or `await 0` in a send is a point no row covers, not the exempt synchronous call', () => {
  const GATES = path.join(PLUGIN_ROOT, 'engine', 'gates');
  const anchor = '    still(admission);\n    const counts =';
  for (const [inserted, point] of [['await still(admission);', 'await still'], ['still(admission);\n    await 0;', 'await 0']]) {
    const read = (file) => {
      const text = fs.readFileSync(path.join(GATES, file), 'utf8').replace(/\r\n/g, '\n');
      if (file !== 'dispatch-facets.js') return text;
      assert.equal(text.split(anchor).length, 2, 'the edit\'s anchor is found once');
      return text.replace('  function sendOne(admission, fixed, c, again, leave) {', '  async function sendOne(admission, fixed, c, again, leave) {')
        .replace(anchor, `    ${inserted}\n    const counts =`);
    };
    const missing = uncovered(HP.handOffPoints({ exempt: exemptSite, read, modules: HP.DISPATCH_MODULES }).map((p) => p.key));
    assert.ok(missing.includes(`${F_}sendOne > ${point}`), `${point}: ${JSON.stringify(missing)}`);
  }
});

// The window's dispatch note is the store's last word on its epoch before the socket, and a pre-check of what follows:
// another run claiming the attempt after it (here the attempt's window moved to another epoch) would still see the write
// leave if nothing held the epoch through the port call. The run holds it under the store's own hold (epoch-hold.js): the
// store asked to hold the window's exact epoch refuses, nothing leaves. Control: no claim, the request leaves once, counted on
// the window, inside the hold. The store here is a memory one; that the file store's lease rereads the file and refuses a
// claim written to it is scripts/tests/engine-core/managed-epoch-hold.test.js.
test('dispatch facets: the exact epoch of a window is held through the port call — another run\'s claim after the window\'s dispatch note, and nothing leaves (control: no claim, it leaves once, inside the hold)', async () => {
  for (const claim of [true, false]) {
    const w = world(loaded);
    const held = { epoch: 1, possible: 0 };
    const store = {
      noteAttemptDispatch: (token, epoch) => {
        held.possible += 1;
        w.log.push(`note dispatch ${token} ${epoch}`);
        if (claim) held.epoch += 1;
      },
      noteAttemptNotStarted: () => { held.possible -= 1; },
      holdEpoch: (token, epoch, handOff) => {
        w.log.push(`hold ${token} ${epoch}`);
        if (held.epoch !== epoch) throw new Error(`the attempt ${token} is sending in epoch ${held.epoch}, not ${epoch}`);
        handOff();
        w.log.push('let go');
      },
    };
    w.run.openAttemptWindow(store, 'attempt-1', 1);
    const out = await refusal(w.root.dataverse.post(ROWS, { name: 'a' }));
    assert.deepEqual(w.log, claim
      ? ['note dispatch attempt-1 1', 'hold attempt-1 1']
      : ['note dispatch attempt-1 1', 'hold attempt-1 1', 'handoff POST accounts', 'let go'], `${claim ? 'claimed' : 'control'}: ${out}`);
    if (claim) assert.match(out, /no longer holds its attempt in the epoch it was marked under \(the attempt attempt-1 is sending in epoch 2, not 1\)/);
    else assert.equal(out, 'ok');
    assert.equal(held.possible, 1, 'counted before the hold: the write may have left');
  }
});
