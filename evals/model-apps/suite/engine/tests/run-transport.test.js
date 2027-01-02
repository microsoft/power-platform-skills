'use strict'; // @test area=hosts layer=unit kind=pin
// engine/transport/run-transport.js: the Dataverse transport of one run, made from the invocation's ports, and the ONE fence every
// attempt of a session's client passes before it reaches the port. Each case runs the real HTTP client (http-client.js) over the
// strict in-memory host (helpers/memory-host.js) and its one-attempt http port, so a request the case did not declare fails it, the
// host's log shows every send, sleep and token read, and `host.assertDone()` fails a case that leaves a sleep waiting.

const test = require('node:test');
const assert = require('node:assert/strict');
const { createMemoryHost } = require('./helpers/memory-host.js');
const {
  createRunTransport, HOST_SIGNING_UNSUPPORTED, AUDIENCE_UNSERVED, TARGET_UNPINNED, SIGNATURE_FOREIGN, DISPATCH_UNOBSERVED, SESSION_CLOSED,
  CANCEL_LISTENER_FAILED, UNSUBSCRIBE_FAILED,
} = require('../../../../../plugins/model-apps/engine/transport/run-transport.js');
const { createReadPolicy, READ_ONLY_SESSION_WRITE_REFUSED } = require('../../../../../plugins/model-apps/engine/transport/read-policy.js');
const { makeThrottleBudget } = require('../../../../../plugins/model-apps/engine/transport/throttle-budget.js');
const { createGateRun } = require('../../../../../plugins/model-apps/engine/gates/gate-run.js');
const { SCOPE_REFUSED } = require('../../../../../plugins/model-apps/engine/context/scope-lineage.js');

const ORIGIN = 'https://contoso.crm.dynamics.com';
const TOKEN = 'run-transport-token-0123456789';
const APPS = '/api/data/v9.2/appmodules';
const refusal = (code, message) => Object.assign(new Error(message), { code });
const policy = createReadPolicy({ origin: ORIGIN, operation: 'app.read', makeError: refusal });
const tick = () => new Promise((resolve) => setImmediate(resolve));
// Where a session reports a clean-up step that failed: no test but the one that makes a step fail expects any.
const strays = [];
const stray = (entry) => { strays.push(entry); };
test.afterEach(() => { assert.deepEqual(strays.splice(0), [], 'no clean-up step failed'); });
async function until(predicate) {
  for (let i = 0; i < 50 && !predicate(); i += 1) await tick();
  assert.ok(predicate(), 'the awaited event happened');
}
const sends = (host) => host.events.filter((e) => e.port === 'http' && e.op === 'send');
const sleeps = (host) => host.events.filter((e) => e.port === 'clock' && e.op === 'sleep');

// `shape` makes the parts the transport is handed of the parts this helper builds (an own, inherited or accessor member, say).
function transportOver(host, overrides = {}, shape = (parts) => parts) {
  const asked = [];
  const run = createRunTransport(shape({
    http: host.ports.http,
    clock: host.ports.clock,
    entropy: host.ports.entropy,
    url: host.ports.url,
    cancel: host.ports.cancel,
    getToken: (origin, options) => { asked.push({ origin, fresh: Boolean(options && options.fresh) }); return options && options.fresh ? `${TOKEN}-fresh` : TOKEN; },
    dataverseOrigin: (text) => (text.replace(/\/+$/, '') === ORIGIN ? ORIGIN : null),
    target: ORIGIN,
    makeError: refusal,
    deadlineMs: host.time.now() + 600_000,
    maxResponseBytes: 1024 * 1024,
    ...overrides,
  }));
  return { run, asked };
}
// admitSend that records what it was asked, then applies the read policy.
function recordingAdmit(seen) {
  return (scope, request) => { seen.push(request); policy.admitSend(scope, request); };
}

test('the run is refused by name before anything is made or sent: host signing, an unserved audience, no pinned target', () => {
  const signing = createMemoryHost({ credentials: 'host' });
  assert.throws(() => transportOver(signing), (error) => error.code === HOST_SIGNING_UNSUPPORTED && /nothing was sent/.test(error.message));
  signing.assertDone();
  const host = createMemoryHost({ credentials: 'engine' });
  assert.throws(() => transportOver(host, { http: { ...host.ports.http, audiences: ['graph'] } }), { code: AUDIENCE_UNSERVED });
  for (const target of [undefined, 'https://fabrikam.crm.dynamics.com', 42]) assert.throws(() => transportOver(host, { target }), { code: TARGET_UNPINNED });
  assert.deepEqual(sends(host), []);
  host.assertDone();
});

test('an admitted read goes out once, signed by the engine; every attempt is fenced by the session\'s policy with what is sent', async () => {
  const host = createMemoryHost({ credentials: 'engine' });
  host.http.expect({ method: 'GET', path: `${APPS}?$select=name`, headers: { authorization: `Bearer ${TOKEN}` }, reply: { status: 200, body: { value: [] } } });
  const { run, asked } = transportOver(host);
  const seen = [];
  const session = run.openSession({ admitSend: recordingAdmit(seen), report: stray });
  const answer = await session.client.get(`${ORIGIN}${APPS}?$select=name`);
  assert.equal(answer.status, 200);
  assert.deepEqual(asked, [{ origin: ORIGIN, fresh: false }]);
  assert.equal(seen.length, 1);
  assert.ok(Object.isFrozen(seen[0].headers), 'the policy judges the frozen snapshot that is sent');
  assert.equal(seen[0].headers.Authorization, `Bearer ${TOKEN}`);
  assert.equal(await session.close(), undefined);
  host.assertDone();
});

test('a GET outside the read shapes, or a caller\'s own credential, is refused at the final send: nothing reaches the port', async () => {
  const host = createMemoryHost({ credentials: 'engine' });
  const { run } = transportOver(host);
  const session = run.openSession({ admitSend: policy.admitSend, report: stray });
  await assert.rejects(session.client.get(`${ORIGIN}/api/data/v9.2/WhoAmI`), { code: READ_ONLY_SESSION_WRITE_REFUSED });
  await assert.rejects(session.client.get(`${ORIGIN}${APPS}`, { headers: { 'X-HTTP-Method-Override': 'PATCH' } }), { code: READ_ONLY_SESSION_WRITE_REFUSED });
  // The client spreads a caller's headers after its own, so a caller's Authorization would replace the engine's: refused.
  await assert.rejects(session.client.get(`${ORIGIN}${APPS}`, { headers: { Authorization: 'Bearer mine' } }), { code: SIGNATURE_FOREIGN });
  await assert.rejects(session.client.get(`${ORIGIN}${APPS}`, { headers: { authorization: `Bearer ${TOKEN}` } }), { code: SIGNATURE_FOREIGN });
  // A write session's own policy decides at the same point: one that admits nothing sends nothing.
  const none = run.openSession({ admitSend: () => { throw refusal('NOT_ADMITTED', 'no'); }, report: stray });
  await assert.rejects(none.client.patch(`${ORIGIN}${APPS}(00000000-0000-0000-0000-000000000001)`, {}), { code: 'NOT_ADMITTED' });
  assert.deepEqual(sends(host), []);
  session.close();
  none.close();
  host.assertDone();
});

test('the read policy at the port: an unlisted set, a tunnelled verb, a batch, another origin or API version is not sent; any options on a listed set are', async () => {
  const host = createMemoryHost({ credentials: 'engine' });
  const WORKFLOWS = '/api/data/v9.0/workflows';
  const query = "?$select=workflowid,name,xaml&$filter=category eq 2&$orderby=name&$top=3";
  host.http.expect({ method: 'GET', path: `${WORKFLOWS}${query}`, reply: { status: 200, body: { value: [] } } });
  const { run } = transportOver(host);
  const session = run.openSession({ admitSend: policy.admitSend, report: stray });
  const refusedByPolicy = (error) => error.code === READ_ONLY_SESSION_WRITE_REFUSED;
  for (const [url, options, refusedAs = refusedByPolicy] of [
    [`${ORIGIN}/api/data/v9.0/processsessions`, undefined],
    [`${ORIGIN}${WORKFLOWS}`, { headers: { 'X-HTTP-Method': 'DELETE' } }],
    [`${ORIGIN}/api/data/v9.0/$batch`, undefined],
    // The client refuses to sign for another origin before the policy is asked.
    [`https://fabrikam.crm.dynamics.com${WORKFLOWS}`, undefined, /different origin/],
    [`${ORIGIN}/api/data/v8.2/workflows`, undefined],
  ]) {
    await assert.rejects(session.client.get(url, options), refusedAs, url);
  }
  await assert.rejects(session.client.post(`${ORIGIN}${WORKFLOWS}`, { name: 'x' }), { code: READ_ONLY_SESSION_WRITE_REFUSED });
  assert.deepEqual(sends(host), [], 'nothing refused reached the port');
  assert.equal((await session.client.get(`${ORIGIN}${WORKFLOWS}${query}`)).status, 200);
  assert.equal(sends(host).length, 1);
  session.close();
  host.assertDone();
});

test('a retry and a 401 refresh each pass the fence again, with the bearer of that attempt', async () => {
  const host = createMemoryHost({ credentials: 'engine' });
  host.http.expect({ method: 'GET', path: APPS, reply: { status: 503 } });
  host.http.expect({ method: 'GET', path: APPS, reply: { status: 401 } });
  host.http.expect({ method: 'GET', path: APPS, headers: { authorization: `Bearer ${TOKEN}-fresh` }, reply: { status: 200, body: { value: [] } } });
  const { run, asked } = transportOver(host);
  const seen = [];
  const session = run.openSession({ admitSend: recordingAdmit(seen), report: stray });
  const pending = session.client.get(`${ORIGIN}${APPS}`);
  await until(() => sleeps(host).length === 1);
  await host.time.advance(sleeps(host)[0].ms);
  assert.equal((await pending).status, 200);
  assert.deepEqual(seen.map((r) => r.headers.Authorization), [`Bearer ${TOKEN}`, `Bearer ${TOKEN}`, `Bearer ${TOKEN}-fresh`]);
  assert.deepEqual(asked.map((a) => a.fresh), [false, true]);
  session.close();
  host.assertDone();
});

test('a retry waiting out its backoff when the session closes never leaves: it settles as closed and no sleep is left', async () => {
  const host = createMemoryHost({ credentials: 'engine' });
  host.http.expect({ method: 'GET', path: APPS, reply: { status: 503 } });
  const { run } = transportOver(host);
  const session = run.openSession({ admitSend: policy.admitSend, report: stray });
  const pending = session.client.get(`${ORIGIN}${APPS}`);
  await until(() => sleeps(host).length === 1);
  assert.equal(await session.close(), undefined);
  await assert.rejects(pending, { code: SESSION_CLOSED });
  // Time moving on wakes nothing: the backoff was ended by the close, not merely abandoned.
  await host.time.advance(120_000);
  await tick();
  assert.equal(sends(host).length, 1, 'only the first attempt reached the port');
  await assert.rejects(session.client.get(`${ORIGIN}${APPS}`), { code: SESSION_CLOSED });
  host.assertDone();
});

test('a continuation on the same origin is a read like any other; one on another origin is refused before it is sent', async () => {
  const host = createMemoryHost({ credentials: 'engine' });
  const next = `${APPS}?$select=name&$skiptoken=%3Ccookie%20pagenumber%3D%222%22%2F%3E`;
  host.http.expect({ method: 'GET', path: `${APPS}?$select=name`, reply: { status: 200, body: { value: [{ name: 'a' }], '@odata.nextLink': `${ORIGIN}${next}` } } });
  host.http.expect({ method: 'GET', path: next, reply: { status: 200, body: { value: [{ name: 'b' }] } } });
  const { run } = transportOver(host);
  const session = run.openSession({ admitSend: policy.admitSend, report: stray });
  const first = await session.client.get(`${ORIGIN}${APPS}?$select=name`);
  const second = await session.client.get(first.body['@odata.nextLink']);
  assert.deepEqual(second.body.value, [{ name: 'b' }]);
  await assert.rejects(session.client.get(`https://fabrikam.crm.dynamics.com${next}`));
  assert.equal(sends(host).length, 2);
  session.close();
  host.assertDone();
});

test('the run\'s throttle budget and dispatch observers are shared by its sessions; each session holds its own token', async () => {
  const host = createMemoryHost({ credentials: 'engine' });
  host.http.expect({ method: 'GET', path: APPS, reply: { status: 429, headers: { 'retry-after': '6' } } });
  host.http.expect({ method: 'GET', path: APPS, reply: { status: 200, body: { value: [] } } });
  host.http.expect({ method: 'GET', path: APPS, reply: { status: 429, headers: { 'retry-after': '6' } } });
  const throttle = makeThrottleBudget({ totalMs: 10_000 });
  const observed = [];
  const { run, asked } = transportOver(host, { throttle, onDispatch: [(attempt) => observed.push(attempt)] });
  assert.equal(run.throttle, throttle);
  const a = run.openSession({ admitSend: policy.admitSend, report: stray });
  const b = run.openSession({ admitSend: policy.admitSend, report: stray });
  const first = a.client.get(`${ORIGIN}${APPS}`);
  await until(() => sleeps(host).length === 1);
  await host.time.advance(sleeps(host)[0].ms);
  assert.equal((await first).status, 200);
  assert.equal(throttle.spentMs(), 6000);
  // The second session's wait would take the budget past its size: it is declined, so the run as a whole waited 6 s, not 12.
  const second = await b.client.get(`${ORIGIN}${APPS}`).then((res) => res, (error) => error);
  assert.equal(second.status, 429);
  assert.equal(throttle.declined().count, 1);
  assert.deepEqual(observed.map((o) => o.session), [1, 1, 2]);
  assert.deepEqual(asked.length, 2, 'each session asked for its own token: none is held run-wide');
  a.close();
  b.close();
  host.assertDone();
});

test('an observer that fails stops the send: an attempt nobody could record is not made', async () => {
  const host = createMemoryHost({ credentials: 'engine' });
  const { run } = transportOver(host, { onDispatch: [() => { throw new Error('the log is gone'); }] });
  const session = run.openSession({ admitSend: policy.admitSend, report: stray });
  await assert.rejects(session.client.get(`${ORIGIN}${APPS}`), { code: DISPATCH_UNOBSERVED });
  assert.deepEqual(sends(host), []);
  session.close();
  host.assertDone();
});

test('a session closed, or a run cancelled, while a dispatch observer runs stops that send: closure is checked again just before the port', async () => {
  for (const how of ['close', 'cancel']) {
    const host = createMemoryHost({ credentials: 'engine' });
    let session = null;
    const { run } = transportOver(host, { onDispatch: [() => { if (how === 'close') session.close(); else host.cancel(); }] });
    session = run.openSession({ admitSend: policy.admitSend, report: stray });
    await assert.rejects(session.client.get(`${ORIGIN}${APPS}`), { code: SESSION_CLOSED }, how);
    assert.deepEqual(sends(host), [], `${how}: the port was never entered`);
    session.close();
    host.assertDone();
  }
});

test('a gated session: the gate decides each handoff after the run\'s last observer, so an observer that closes only a child scope stops that child\'s send, its 401 retry included', async () => {
  for (const at of [1, 2]) {
    const host = createMemoryHost({ credentials: 'engine' });
    host.http.expect({ method: 'GET', path: APPS, reply: { status: 200, body: { value: [] } } });
    if (at === 2) host.http.expect({ method: 'GET', path: APPS, reply: { status: 401 } });
    let gateRun = null;
    let child = null;
    let observed = 0;
    const { run } = transportOver(host, { onDispatch: [() => { observed += 1; if (child && observed === at + 1) gateRun.cancel(child); }] });
    gateRun = createGateRun({ issue: run.claimGateIssuer() });
    const seen = [];
    const session = run.openSession({ admitSend: recordingAdmit(seen), admitCall: policy.admitCall, report: stray, gate: gateRun.connection('dataverse') });
    const root = gateRun.views({ clients: { dataverse: session.client } });
    assert.equal((await root.dataverse.get(`${ORIGIN}${APPS}`)).status, 200, 'the root view reads through the gate');
    const read = root.withScope(gateRun.configurationWrite(), (view) => { child = view; return view.dataverse.get(`${ORIGIN}${APPS}`); });
    await assert.rejects(read, (error) => error.code === SCOPE_REFUSED && /handed off: its scope closed/.test(error.message));
    assert.equal(sends(host).length, at, at === 1 ? 'the child\'s first attempt never left' : 'the child\'s refresh after its 401 never left');
    assert.equal(seen.length, at + 1, 'the session\'s own fence ran first, every attempt');
    session.close();
    host.assertDone();
  }
});

// The facts a gated session's send policy is shown are a copy of its own: the gate keeps the copy it holds the port call to
// private, so a policy that zeroes the bytes it was shown changes neither what leaves nor whether it leaves.
test('a gated session shows its send policy a copy of its own: a policy that zeroes the bytes of a binary PATCH leaves the call untouched, sent once with its bytes', async () => {
  const host = createMemoryHost({ credentials: 'engine' });
  const DOC = '/api/data/v9.2/accounts(11111111-1111-4111-8111-111111111111)/doc';
  host.http.expect({ method: 'PATCH', path: DOC, anyBody: true, reply: { status: 204 } });
  const { run } = transportOver(host);
  const gateRun = createGateRun({ issue: run.claimGateIssuer() });
  const zeroing = (scope, request) => { if (request.body instanceof Uint8Array) request.body.fill(0); };
  const session = run.openSession({ admitSend: zeroing, report: stray, gate: gateRun.connection('dataverse') });
  const root = gateRun.views({ clients: { dataverse: session.client } });
  const outcome = await root.dataverse.patchRaw(`${ORIGIN}${DOC}`, new Uint8Array([1, 2, 3])).then((r) => r.status, (error) => `${error.code}: ${error.message}`);
  const sha = require('node:crypto').createHash('sha256').update(Buffer.from([1, 2, 3])).digest('hex');
  assert.deepEqual([outcome, sends(host).length, sends(host).map((e) => e.bodySha256 === sha)], [204, 1, [true]]);
  session.close();
  host.assertDone();
});

// A gated session's client is handed out behind its run's entry check: a call no view of the run stamped (no claim of the run
// held) is refused before the client parses its URL or the session's read policy is asked — and so is an SDK made over it.
test('a gated session hands out its client behind the run\'s entry check: a call no view stamped is refused before its URL is parsed or its policy asked (control: through a view it is read)', async () => {
  const host = createMemoryHost({ credentials: 'engine' });
  host.http.expect({ method: 'GET', path: APPS, reply: { status: 200, body: { value: [] } } });
  const asked = [];
  const url = Object.freeze({ parse: (text) => { asked.push('url'); return host.ports.url.parse(text); } });
  const { run } = transportOver(host, { url });
  const gateRun = createGateRun({ issue: run.claimGateIssuer() });
  const admitCall = (scope, request) => { asked.push('policy'); policy.admitCall(scope, request); };
  const session = run.openSession({ admitSend: policy.admitSend, admitCall, report: stray, gate: gateRun.connection('dataverse') });
  asked.length = 0;
  const direct = await session.client.get(`${ORIGIN}${APPS}`).then(() => 'sent', (error) => `${error.code}: ${error.message}`);
  const directAsked = asked.splice(0);
  const root = gateRun.views({ clients: { dataverse: session.client } });
  const viewed = (await root.dataverse.get(`${ORIGIN}${APPS}`)).status;
  assert.deepEqual([direct, directAsked, viewed, asked.includes('policy') && asked.includes('url'), sends(host).length],
    [`${SCOPE_REFUSED}: a request was not sent: it carries no ticket of this run`, [], 200, true, 1]);
  session.close();
  host.assertDone();
});

// A gated session holds each attempt's Authorization to the bearer issued for THAT attempt's request (its scope), never to
// the session's last one: two calls in flight at once, one of them held between its signing and the fence while the other
// is refused 401 and re-signed with a fresh token, each leave with their own, whichever is released first. Nothing the
// stock client does today awaits in that interval (a session declares no workflow effect, whose mark is the one await
// there), so the hold is made by a client whose port call is held — the shape any awaiting mark gives it.
test('a gated session holds each attempt to the bearer issued for its own request, not the session\'s last: two overlapping calls, one held while the other is re-signed after a 401, each leave with their own, in either order', async () => {
  const path = require('node:path');
  const hcPath = require.resolve('../../../../../plugins/model-apps/engine/transport/http-client.js');
  const rtPath = require.resolve('../../../../../plugins/model-apps/engine/transport/run-transport.js');
  const real = require(hcPath);
  const saved = require.cache[rtPath];
  const holds = new Map();
  delete require.cache[rtPath];
  require.cache[hcPath].exports = { ...real, createHttpClient: (origin, opts) => real.createHttpClient(origin, {
    ...opts,
    request: (req) => { const held = [...holds.keys()].find((k) => String(req.url).includes(k) && holds.get(k).count-- === 0); return held ? holds.get(held).gate.then(() => opts.request(req)) : opts.request(req); },
  }) };
  let held;
  try { held = require(rtPath); } finally { require.cache[hcPath].exports = real; require.cache[rtPath] = saved; }
  assert.notEqual(path.basename(rtPath), '', 'the transport was loaded over the held client');
  const VIEWS = '/api/data/v9.2/savedqueries';
  const r = {};
  const hosts = [];
  for (const order of ['the held call leaves last', 'the held call leaves first']) {
    const host = createMemoryHost({ credentials: 'engine' });
    // Each send is held to the bearer it must carry: the first token, then the fresh one for the call refused 401.
    host.http.expect({ method: 'GET', path: VIEWS, headers: { authorization: `Bearer ${TOKEN}` }, reply: { status: 401 } });
    host.http.expect({ method: 'GET', path: VIEWS, headers: { authorization: `Bearer ${TOKEN}-fresh` }, reply: { status: 200, body: { value: [] } } });
    host.http.expect({ method: 'GET', path: APPS, headers: { authorization: `Bearer ${TOKEN}` }, reply: { status: 200, body: { value: [] } } });
    const releases = {};
    holds.clear();
    holds.set(APPS, { count: 0, gate: new Promise((res) => { releases.apps = res; }) });
    if (order === 'the held call leaves first') holds.set(VIEWS, { count: 1, gate: new Promise((res) => { releases.views = res; }) });
    const run = held.createRunTransport({
      http: host.ports.http, clock: host.ports.clock, entropy: host.ports.entropy, url: host.ports.url, cancel: host.ports.cancel,
      getToken: (origin, options) => (options && options.fresh ? `${TOKEN}-fresh` : TOKEN),
      dataverseOrigin: (text) => (text.replace(/\/+$/, '') === ORIGIN ? ORIGIN : null),
      target: ORIGIN, makeError: refusal, deadlineMs: host.time.now() + 600_000, maxResponseBytes: 1024 * 1024,
    });
    const gateRun = createGateRun({ issue: run.claimGateIssuer() });
    const session = run.openSession({ admitSend: () => {}, report: stray, gate: gateRun.connection('dataverse') });
    const root = gateRun.views({ clients: { dataverse: session.client } });
    const status = (p) => p.then((x) => x.status, (error) => `${error.code}: ${error.message}`);
    const apps = status(root.dataverse.get(`${ORIGIN}${APPS}`));
    const views = status(root.dataverse.get(`${ORIGIN}${VIEWS}`));
    if (order === 'the held call leaves last') {
      const v = await views;
      releases.apps();
      r[order] = [await apps, v];
    } else {
      await until(() => sends(host).length === 1);
      for (let i = 0; i < 5; i += 1) await tick();
      releases.apps();
      const a = await apps;
      releases.views();
      r[order] = [a, await views];
    }
    r[order].push(sends(host).map((e) => new URL(e.url).pathname.split('/').pop()));
    session.close();
    hosts.push(host);
  }
  assert.deepEqual(r, {
    'the held call leaves last': [200, 200, ['savedqueries', 'savedqueries', 'appmodules']],
    'the held call leaves first': [200, 200, ['savedqueries', 'appmodules', 'savedqueries']],
  });
  for (const host of hosts) host.assertDone();
});

test('a gated session takes its gate before anything opens: a gate with an accessor, an inherited or a missing member, or one deciding hooks the transport does not know, is refused', () => {
  const host = createMemoryHost({ credentials: 'engine' });
  const { run } = transportOver(host);
  const issue = run.claimGateIssuer();
  const issuedRun = createGateRun({ issue });
  const fn = () => {};
  const screen = { screen: () => null };
  const decided = (hooks) => ({ decisions: () => ({ admitScope: () => ({}), workflowEffectGate: screen, ...hooks }), handoffCheck: () => fn });
  const accessor = Object.defineProperty({ handoffCheck: () => fn }, 'decisions', { get: () => () => ({}) });
  const gates = {
    'no gate object': 7,
    accessor,
    inherited: Object.create(issuedRun.connection('dataverse')),
    'no handoff check': { decisions: () => ({ admitScope: fn, workflowEffectGate: screen }) },
    'an unknown hook': decided({ extra: fn }),
    'some theme hooks': decided({ judgeAnswer: fn }),
    'no workflow screen': { decisions: () => ({ admitScope: fn }), handoffCheck: () => fn },
  };
  for (const [name, gate] of Object.entries(gates)) {
    assert.throws(() => run.openSession({ admitSend: policy.admitSend, report: stray, gate }), TypeError, name);
  }
  assert.throws(() => run.openSession({ admitSend: policy.admitSend, admitCall: policy.admitCall, report: stray }), /give the gate too/);
  // Re-sending safe reads is harmless only under a read policy the gate's admission composes; an ungated session asking for it is
  // refused, whatever else it gives, and a session that does not ask opens as ever. The gated settings are openSession's second
  // argument, which only the gated root gives: the options object every other caller hands is read as it always was.
  const plain = { admitSend: policy.admitSend, report: stray };
  assert.throws(() => run.openSession(plain, { resendSafeReads: true }), /resendSafeReads is for a gated session.*give the gate too/);
  assert.throws(() => run.openSession(plain, { resendSafeReads: 'true' }), /resendSafeReads is a boolean/);
  run.openSession(plain, { resendSafeReads: false }).close();
  assert.throws(() => run.openSession(plain, { throttleBudget: false }), /outside the run's throttle budget is a gated one; give the gate too/);
  assert.throws(() => run.openSession(plain, { throttleBudget: 0 }), /throttleBudget is a boolean/);
  run.openSession(plain, { throttleBudget: true }).close();
  for (const bad of [null, 7, 'yes']) assert.throws(() => run.openSession(plain, bad), /the gated settings are an object/, String(bad));
  // Absent settings are not looked up: what Object.prototype carries (a value, or a getter that throws) is never read for them, so a
  // one-argument open is as it was before these settings existed; a given object's inherited keys do not count either.
  for (const [how, planted] of [['values', { value: true }], ['throwing getters', { get() { throw new Error('an inherited setting was read'); } }]]) {
    const keys = ['resendSafeReads', 'throttleBudget'];
    try {
      for (const key of keys) Object.defineProperty(Object.prototype, key, { ...planted, configurable: true });
      if (how === 'values') Object.defineProperty(Object.prototype, 'throttleBudget', { value: false, configurable: true });
      run.openSession(plain).close();
      if (how === 'values') run.openSession(plain, {}).close();
    } finally {
      for (const key of keys) delete Object.prototype[key];
    }
  }
  const connection = createGateRun({ issue }).connection('dataverse');
  connection.fence(fn);
  assert.throws(() => run.openSession({ admitSend: policy.admitSend, report: stray, gate: connection }), /one fence/, 'a connection already fenced is not a second sender\'s');
  assert.deepEqual(sends(host), []);
  host.assertDone();
});

// The options an ungated session is opened with are read as they were before any gated setting existed: these keys, in this order,
// and nothing else — so a caller that is no gated root (app.read's adapter, a command) cannot meet a new option by accident.
test('an ungated session reads exactly the options it always did, in the same order: no gated setting is looked up', () => {
  const host = createMemoryHost({ credentials: 'engine' });
  const { run } = transportOver(host);
  const given = { admitSend: policy.admitSend, report: () => {} };
  const read = [];
  const options = new Proxy(given, {
    get(target, key) {
      read.push(key);
      if (!['admitSend', 'report', 'admitCall', 'gate', 'refused'].includes(key)) throw new Error(`read an option it never read before: ${String(key)}`);
      return target[key];
    },
  });
  run.openSession(options).close();
  assert.deepEqual(read, ['admitSend', 'report', 'admitCall', 'gate', 'refused']);
  assert.deepEqual(sends(host), []);
  host.assertDone();
});

// The gated settings the read root hands (session-root.js) are read as they always were: own resendSafeReads, then own
// throttleBudget, and nothing else. A write connection's settings travel on the write transport's own open, never here, so a
// strict settings object that answers only those two keys opens a gated read session exactly as it did.
test('a gated read session reads exactly its two settings, in the same order: no write setting is looked up', () => {
  const host = createMemoryHost({ credentials: 'engine' });
  const { run } = transportOver(host);
  const gate = createGateRun({ issue: run.claimGateIssuer() }).connection('dataverse');
  const given = { resendSafeReads: false, throttleBudget: true };
  const read = [];
  const handler = {};
  for (const trap of ['get', 'getOwnPropertyDescriptor', 'has', 'ownKeys']) {
    handler[trap] = (target, key) => {
      read.push(`${trap} ${key === undefined ? '' : String(key)}`);
      if (key !== undefined && !Object.hasOwn(given, key)) throw new Error(`read a setting it never read before: ${String(key)}`);
      return Reflect[trap](target, key);
    };
  }
  run.openSession({ admitSend: policy.admitSend, admitCall: policy.admitCall, report: stray, gate }, new Proxy(given, handler)).close();
  assert.deepEqual(read, ['getOwnPropertyDescriptor resendSafeReads', 'get resendSafeReads', 'getOwnPropertyDescriptor throttleBudget', 'get throttleBudget']);
  assert.deepEqual(sends(host), []);
  host.assertDone();
});

// A gated read session is opened as it always was: of its options only the keys it always read, in order, and nothing that
// Object.prototype carries — a getter there that throws (for a write connection's role, its effect store) must not stop it.
// (The gate's own decisions read their options as they always did; the transport adds no lookup beside them.)
test('a gated read session opens with its own options alone: a throwing inherited write setting is never reached', () => {
  const host = createMemoryHost({ credentials: 'engine' });
  const { run } = transportOver(host);
  const gate = createGateRun({ issue: run.claimGateIssuer() }).connection('dataverse');
  const given = { admitSend: policy.admitSend, admitCall: policy.admitCall, report: stray, gate };
  const read = [];
  const options = new Proxy(given, {
    get(target, key) {
      read.push(key);
      if (!['admitSend', 'report', 'admitCall', 'gate', 'refused'].includes(key)) throw new Error(`read an option it never read before: ${String(key)}`);
      return target[key];
    },
  });
  const planted = ['role', 'store', 'effects'];
  for (const name of planted) {
    Object.defineProperty(Object.prototype, name, { configurable: true, get() { throw new Error(`an inherited ${name} was read`); } });
  }
  try {
    run.openSession(options).close();
  } finally {
    for (const name of planted) delete Object.prototype[name];
  }
  assert.deepEqual(read, ['admitSend', 'report', 'admitCall', 'gate', 'refused']);
  assert.deepEqual(sends(host), []);
  host.assertDone();
});

test('a gate is a connection a gate run issued, for the dataverse client, taken once: a look-alike, a proxy over an issued one, another role\'s or a taken one is refused, and nothing is read off it', () => {
  const host = createMemoryHost({ credentials: 'engine' });
  const { run } = transportOver(host);
  const issue = run.claimGateIssuer();
  let touched = 0;
  // A look-alike with every member a gate has: its decisions answer an accessor for the workflow screen, which must never run.
  const decided = Object.defineProperty({ admitScope: () => ({}) }, 'workflowEffectGate', { enumerable: true, get: () => { touched += 1; return { screen: () => null }; } });
  const lookalike = { decisions: () => { touched += 1; return decided; }, handoffCheck: () => { touched += 1; return () => ({}); } };
  const issued = createGateRun({ issue }).connection('dataverse');
  const proxy = new Proxy(issued, { get: (t, k) => { touched += 1; return Reflect.get(t, k); }, getOwnPropertyDescriptor: (t, k) => { touched += 1; return Reflect.getOwnPropertyDescriptor(t, k); } });
  const other = transportOver(createMemoryHost({ credentials: 'engine' })).run;
  const cases = {
    'a look-alike': lookalike,
    'a proxy over an issued connection': proxy,
    'another role\'s connection': createGateRun({ issue }).connection('records'),
    'a connection no transport issued': createGateRun().connection('dataverse'),
    'another run\'s connection': createGateRun({ issue: other.claimGateIssuer() }).connection('dataverse'),
  };
  for (const [name, gate] of Object.entries(cases)) {
    assert.throws(() => run.openSession({ admitSend: policy.admitSend, admitCall: policy.admitCall, report: stray, gate }), (error) => error instanceof TypeError && /issued for this run|role/.test(error.message), name);
  }
  assert.equal(touched, 0, 'nothing is read off a gate that is not taken');
  assert.throws(() => run.claimGateIssuer(), /claimed once/, 'the issuer is the composing root\'s alone');
  const once = createGateRun({ issue }).connection('dataverse');
  run.openSession({ admitSend: policy.admitSend, admitCall: policy.admitCall, report: stray, gate: once }).close();
  assert.throws(() => run.openSession({ admitSend: policy.admitSend, admitCall: policy.admitCall, report: stray, gate: once }), (error) => error instanceof TypeError && /taken/.test(error.message), 'a connection serves one session');
  assert.deepEqual(sends(host), []);
  host.assertDone();
});

test('redact takes every token the run sent out of a text, and nothing it did not send', async () => {
  const host = createMemoryHost({ credentials: 'engine' });
  host.http.expect({ method: 'GET', path: APPS, reply: { status: 200, body: {} } });
  const { run } = transportOver(host);
  assert.equal(run.redact(`before ${TOKEN}`), `before ${TOKEN}`, 'no token was sent yet');
  const session = run.openSession({ admitSend: policy.admitSend, report: stray });
  await session.client.get(`${ORIGIN}${APPS}`);
  assert.equal(run.tokenCount(), 1);
  assert.equal(run.redact(`the gateway said ${TOKEN}.`), 'the gateway said <token>.');
  session.close();
  host.assertDone();
});

// `parts.hosted` is the engine's own (native-views.js sets it on a hosted run): only an own `true` held as data makes each client
// copy a failure's answer keeping its own keys (http-client.js `ownKeyCopies`). One the parts inherit, or answer through an accessor
// (which is not run), leaves the copy as it always was: its `__proto__` key sets the copy's prototype.
test('only an own hosted: true makes a run\'s clients copy a failure keeping its own __proto__ key; an inherited or accessor one does not', async () => {
  const BODY = '{"error":{"code":"0x80040217"},"__proto__":{"polluted":1}}';
  let accessorReads = 0;
  const copied = async (shape) => {
    const host = createMemoryHost({ credentials: 'engine' });
    host.http.expect({ method: 'GET', path: APPS, reply: { status: 404, body: BODY } });
    const { run } = transportOver(host, {}, shape);
    const session = run.openSession({ admitSend: policy.admitSend, report: stray });
    const answer = await session.client.get(`${ORIGIN}${APPS}`);
    await session.close();
    host.assertDone();
    return { keys: Object.keys(answer.body), polluted: answer.body.polluted };
  };
  assert.deepEqual(await copied((parts) => ({ ...parts, hosted: true })), { keys: ['error', '__proto__'], polluted: undefined });
  for (const [what, shape] of [
    ['absent', (parts) => parts],
    ['inherited', (parts) => Object.assign(Object.create({ hosted: true }), parts)],
    ['an accessor', (parts) => Object.defineProperty({ ...parts }, 'hosted', { get: () => { accessorReads += 1; return true; }, enumerable: true })],
    ['not true', (parts) => ({ ...parts, hosted: 'true' })],
  ]) assert.deepEqual(await copied(shape), { keys: ['error'], polluted: 1 }, what);
  assert.equal(accessorReads, 0, 'the accessor ran');
});

test('a Retry-After HTTP date is read against the clock, and the policy waits until it on the clock port', async () => {
  const host = createMemoryHost({ credentials: 'engine' });
  const at = new Date(host.time.now() + 30_000).toUTCString();
  host.http.expect({ method: 'GET', path: APPS, reply: { status: 429, headers: { 'retry-after': at } } });
  host.http.expect({ method: 'GET', path: APPS, reply: { status: 200, body: { value: [] } } });
  const { run } = transportOver(host);
  const session = run.openSession({ admitSend: policy.admitSend, report: stray });
  const pending = session.client.get(`${ORIGIN}${APPS}`);
  await until(() => sleeps(host).length === 1);
  const slept = sleeps(host).map((e) => e.ms);
  assert.ok(slept[0] >= 30_000 && slept[0] < 31_000, `the wait is the date's, not the backoff's: ${slept[0]}`);
  assert.ok(host.events.some((e) => e.port === 'entropy' && e.op === 'bytes' && e.n === 4), 'the jitter is drawn from the entropy port');
  await host.time.advance(slept[0]);
  assert.equal((await pending).status, 200);
  session.close();
  host.assertDone();
});

test('a cancelled run ends a wait at once, and the next send is refused before the port: no timer is left', async () => {
  const host = createMemoryHost({ credentials: 'engine' });
  host.http.expect({ method: 'GET', path: APPS, reply: { status: 503 } });
  const { run } = transportOver(host);
  const session = run.openSession({ admitSend: policy.admitSend, report: stray });
  const pending = session.client.get(`${ORIGIN}${APPS}`);
  await until(() => sleeps(host).length === 1);
  host.cancel();
  await assert.rejects(pending, { code: SESSION_CLOSED });
  const outcomes = host.events.filter((e) => e.port === 'http' && e.op === 'outcome').map((e) => e.disposition);
  assert.deepEqual(outcomes, ['handed-off'], 'one send reached the service; the one after the cancellation never entered the port');
  session.close();
  host.assertDone();
});

test('a run that ends while it waits to send a deadlocked publish again sends it no more, and does not say that it was never sent', async () => {
  const { rawUnstarted } = require('../../../../../plugins/model-apps/engine/transport/write-outcome.js');
  const host = createMemoryHost({ credentials: 'engine' });
  const PUBLISH = '/api/data/v9.2/PublishXml';
  host.http.expect({ method: 'POST', path: PUBLISH, body: { ParameterXml: '<importexportxml/>' }, reply: { status: 500, body: { error: { code: '0x80044150', message: ' Sql error: Generic SQL error. CRM ErrorCode: -2147204784 Sql ErrorCode: -2146232060 Sql Number: 1205' } } } });
  const { run } = transportOver(host);
  const session = run.openSession({ admitSend: () => {}, report: stray });
  const pending = session.client.post(`${ORIGIN}${PUBLISH}`, { ParameterXml: '<importexportxml/>' });
  await until(() => sleeps(host).length === 1);
  host.cancel();
  const error = await pending.then(() => null, (e) => e);
  assert.equal(error && error.code, SESSION_CLOSED);
  assert.equal(rawUnstarted(error), false);
  assert.equal(host.events.filter((e) => e.port === 'http' && e.op === 'outcome').length, 1);
  session.close();
  host.assertDone();
});

test('a wait the build itself takes out of the run\'s budget ends with the run too; without a run it lasts as long as it was asked to', async () => {
  const host = createMemoryHost({ credentials: 'engine' });
  const throttle = makeThrottleBudget({});
  assert.equal(await throttle.wait({ sleep: async () => {} }, 1000), false);
  transportOver(host, { throttle });
  const waiting = throttle.wait(host.ports.clock, 60_000);
  host.cancel();
  assert.equal(await waiting, true);
  assert.equal(await throttle.wait(host.ports.clock, 60_000), true, 'a cancelled run waits no more');
});

// A cancel signal that counts the subscriptions still live on it.
function countingCancel(inner) {
  let live = 0;
  const port = {
    isCancelled: () => inner.isCancelled(),
    subscribe(fn) {
      const off = inner.subscribe(fn);
      live += 1;
      let on = true;
      return () => { if (on) { on = false; live -= 1; } off(); };
    },
  };
  return { port, live: () => live };
}

test('the url and http services are checked and captured when the run is made: a later swap changes nothing it sends', async () => {
  const host = createMemoryHost({ credentials: 'engine' });
  const counted = countingCancel(host.ports.cancel);
  for (const url of [undefined, {}, { parse: 'not a function' }]) {
    assert.throws(() => transportOver(host, { url, cancel: counted.port }), TypeError, 'a url service without parse is refused when the run is made');
  }
  assert.throws(() => transportOver(host, { http: { ...host.ports.http, send: undefined }, cancel: counted.port }), TypeError);
  assert.equal(counted.live(), 0, 'a run that could not be made subscribed to nothing');
  host.http.expect({ method: 'GET', path: APPS, reply: { status: 200, body: { value: [] } } });
  const http = { ...host.ports.http };
  const url = { parse: (text, base) => host.ports.url.parse(text, base) };
  const { run } = transportOver(host, { http, url, cancel: counted.port });
  http.send = () => { throw new Error('a send swapped in after the run was made'); };
  url.parse = () => { throw new Error('a parser swapped in after the run was made'); };
  const session = run.openSession({ admitSend: policy.admitSend, report: stray });
  assert.equal((await session.client.get(`${ORIGIN}${APPS}`)).status, 200);
  assert.equal(await session.close(), undefined);
  assert.equal(counted.live(), 0);
  host.assertDone();
});

test('a session whose client cannot be made leaves no subscription behind', () => {
  const host = createMemoryHost({ credentials: 'engine' });
  const counted = countingCancel(host.ports.cancel);
  let recognised = true;
  const { run } = transportOver(host, { cancel: counted.port, dataverseOrigin: (text) => (recognised && text.replace(/\/+$/, '') === ORIGIN ? ORIGIN : null) });
  recognised = false;
  assert.throws(() => run.openSession({ admitSend: policy.admitSend, report: stray }), /Invalid Dataverse org URL/);
  assert.equal(counted.live(), 0, 'the session unsubscribed from the run\'s cancel signal when its client could not be made');
  host.assertDone();
});

test('a host listener that throws when the session is cancelled, and an unsubscribe that fails, are reported by close() by step; nothing is swallowed', async () => {
  for (const how of ['close', 'run cancelled first']) {
    const host = createMemoryHost({ credentials: 'engine' });
    host.http.expect({ method: 'GET', path: APPS, reply: { status: 503 } });
    let listeners = 0;
    // The host's clock adds a listener of its own on the session's signal that throws when the signal is cancelled.
    const clock = {
      now: () => host.ports.clock.now(),
      sleep: (ms, options) => {
        options.cancel.subscribe(() => { listeners += 1; throw refusal('HOST_LISTENER_FAILED', 'the timer is gone'); });
        return host.ports.clock.sleep(ms, options);
      },
    };
    const { run } = transportOver(host, { clock });
    const problems = [];
    const session = run.openSession({ admitSend: policy.admitSend, report: (entry) => problems.push(entry) });
    const pending = session.client.get(`${ORIGIN}${APPS}`);
    pending.catch(() => {});
    await until(() => sleeps(host).length === 1);
    if (how !== 'close') {
      host.cancel();
      assert.deepEqual(problems.map((p) => p.step), ['session.cancel'], 'reported as it happens, before any close');
    }
    assert.equal(await session.close(), undefined, 'close answers nothing: its failures are reported, not answered');
    assert.deepEqual(problems.map((p) => [p.step, p.code]), [['session.cancel', CANCEL_LISTENER_FAILED]], how);
    assert.ok(Object.isFrozen(problems[0]));
    assert.equal(listeners, 1, 'the listener ran once');
    await assert.rejects(pending);
    await session.close();
    assert.equal(problems.length, 1, 'a second close does nothing');
    host.assertDone();
  }

  const thens = { count: 0 };
  for (const [name, unsubscribe, code] of [
    ['throws', () => { throw refusal('HOST_UNSUBSCRIBE_FAILED', 'gone'); }, 'HOST_UNSUBSCRIBE_FAILED'],
    ['answers a thenable', () => ({ then() { thens.count += 1; } }), UNSUBSCRIBE_FAILED],
    ['answers a promise fulfilled with a revoked Proxy', () => { const { proxy, revoke } = Proxy.revocable({}, {}); const p = Promise.resolve(proxy); revoke(); return p; }, UNSUBSCRIBE_FAILED],
  ]) {
    const host = createMemoryHost({ credentials: 'engine' });
    let unsubscribes = 0;
    const cancel = { isCancelled: () => false, subscribe: () => () => { unsubscribes += 1; return unsubscribe(); } };
    const { run } = transportOver(host, { cancel });
    const problems = [];
    const session = run.openSession({ admitSend: policy.admitSend, report: (entry) => problems.push(entry) });
    await session.close();
    assert.deepEqual(problems.map((p) => [p.step, p.code]), [['run.unsubscribe', code]], name);
    assert.equal(unsubscribes, 1, name);
    host.assertDone();
  }
  assert.equal(thens.count, 0, 'never assimilated');
});

// An over-cap answer supplies no usable map; the same valid fixture within the cap admits the grant.
test('the privilege map over the run\'s transport: an answer larger than the cap refuses the grant with nothing used; one within it admits', async () => {
  const { admitSecurity } = require('../../../../../plugins/model-apps/engine/build/grant-admission.js');
  const { readOver } = require('../../../../../plugins/model-apps/engine/build/writer/grant-requests.js');
  const ROOT = '11111111-0000-4000-8000-000000000002';
  const TICKET = { LogicalName: 'new_ticket', MetadataId: '22222222-0000-4000-8000-000000000001', Privileges: [{ PrivilegeId: '00000000-0000-4000-8000-000000000001', PrivilegeType: 'Read', Name: 'prvReadnew_ticket', CanBeBasic: true, CanBeLocal: true, CanBeDeep: true, CanBeGlobal: true }] };
  const others = Array.from({ length: 40 }, (_, i) => ({ LogicalName: `contoso_other${i}`, MetadataId: `22222222-0000-4000-8000-${String(100 + i).padStart(12, '0')}`, Privileges: [] }));
  const body = { value: [TICKET, ...others] };
  const size = Buffer.byteLength(JSON.stringify(body), 'utf8');
  const spec = { schemaVersion: 2, entities: [], roleGrants: [{ role: 'PM', privileges: [{ entity: 'new_ticket', access: ['read'], scope: 'user' }] }] };
  // Every other read admission makes is answered here; only the map goes over the hosted transport.
  const local = (apiPath) => {
    const path = decodeURIComponent(apiPath);
    if (/^businessunits\?/.test(path)) return { status: 200, data: { value: [{ businessunitid: ROOT }] } };
    if (/^roles\?/.test(path)) return { status: 200, data: { value: [{ roleid: '11111111-0000-4000-8000-000000000009', name: 'PM', ismanaged: false, _businessunitid_value: ROOT }] } };
    if (/^EntityDefinitions\(LogicalName='new_ticket'\)\?/.test(path)) return { status: 200, data: TICKET };
    return { status: 501, data: null };
  };
  for (const [cap, admitted] of [[size - 1, false], [size + 1024, true]]) {
    const host = createMemoryHost({ credentials: 'engine' });
    host.http.expect({ method: 'GET', path: '/api/data/v9.2/EntityDefinitions?$select=LogicalName%2CPrivileges', headers: { consistency: 'Strong' }, reply: { status: 200, body } });
    const { run } = transportOver(host, { maxResponseBytes: cap });
    const session = run.openSession({ admitSend: () => {}, report: stray });
    const hosted = readOver(session.client, `${ORIGIN}/api/data/v9.2`);
    const read = (apiPath, options) => (/^EntityDefinitions\?/.test(apiPath) ? hosted(apiPath, options) : local(apiPath));
    const result = await admitSecurity(spec, { read, callerId: async () => undefined, approved: new Set(['grant:role:pm@root/new_ticket/read=user']), brand: {} });
    if (admitted) assert.ok(result.verdict, `a cap of ${cap} bytes admits a ${size}-byte map: ${result.refusal && result.refusal.message}`);
    else assert.match(result.refusal && result.refusal.message, /The tables the privilege 'prvReadnew_ticket' applies to could not be read completely, so this build will not grant it\./, `a cap of ${cap} bytes`);
    assert.equal(sends(host).length, 1, 'the map is asked for once');
    await session.close();
    host.assertDone();
  }
});
