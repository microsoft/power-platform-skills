'use strict';
// Paired runs of the dispatch facets — the dashboard create receipt, the publish permit and the attempt windows — the
// same scenario driven once through the ambient route every caller uses today and once through the explicit gate run
// (engine/gates/dispatch-facets.js, bundled and run in the strict realm of helpers/gate-pairs.js), each recorded as ONE
// ordered trace (the lines of gate-pairs.js, plus the store's notes and the permit's callbacks below).
//
//   ambient:  createAzHttpClient(org, { request: barrier.gateRequest(observer.wrap(socket)) })   — as the CLI composes it:
//             the publication barrier's gate above the attempt send observer, the permit and the receipt read from their
//             AsyncLocalStorage instances (lib/publication-barrier.js withSendPermit, lib/managed-feature-contract.js
//             withDashboardCreateReceipt);
//   explicit: one gate run of the engine made with the dispatch kit (D_KIT) and bound to its own barrier; each client is a
//             connection of that run (its role), under its fence, whose last step is the dispatch facets.
// Each side has its own barrier and its own store, so nothing one side does is seen by the other.
//
// Trace lines added here, in the order they happened:
//   note <what> <token> …     the store was asked to record: `dispatch` (noteAttemptDispatch), `not-started`
//                             (noteAttemptNotStarted), `receipt-dispatch` (noteDashboardCreateDispatch), `receipt-answer`
//                             (noteDashboardCreateAnswer, with the dispatch token it was given)
//   noted <what> <token>      a note answered a promise, and it settled (only a store in `hold` mode answers one)
//   permit <what>             a permit's onDispatch / onWithheld / onRefused ran

const G = require('./gate-pairs.js');
const S = require('./request-scope-scenarios.js');
const MFC = require('../../lib/managed-feature-contract.js');
const { createPublicationBarrier } = require('../../lib/publication-barrier.js');
const { createAzHttpClient } = require('../../lib/sdk-http-client.js');

// The dispatch kit (engine/gates/dispatch-facets.js checkDispatchKit): the ambient observer's own rules for a reply, so both
// sides judge an answer alike (which request is a receipt's create the gate reads itself, by the ambient rule). They stay
// host code and cross into the realm through the bridge, where bytes become a plain Uint8Array: a body is handed to them
// as the Buffer it stands for, as a Node caller would hand it.
const asHost = (b) => (ArrayBuffer.isView(b) && !Buffer.isBuffer(b) ? Buffer.from(b.buffer, b.byteOffset, b.byteLength) : b);
const D_KIT = Object.freeze({
  createAnswered: (res, rootId) => MFC.createAnswered(res, rootId),
  notStartedAnswer: (req, res, receipt) => MFC.notStartedAnswer({ method: req.method, url: req.url, headers: req.headers, body: asHost(req.body) }, res, receipt),
});

const ROOT = '0b7c5e3a-1d2f-4a6b-9c8d-7e6f5a4b3c2d';
const FORM = Object.freeze({ formid: ROOT, name: 'Declared Dashboard', type: 0, objecttypecode: 'none', formxml: '<form/>' });
const FORMS = `${S.API}/systemforms`;
const PUBLISH = `${S.API}/PublishXml`;
const DASHBOARD = '55555555-5555-4555-8555-555555555555';
// A PublishXml body naming `tables` (and `dashboards`), as the SDK sends one.
const publishOf = (tables, dashboards = []) => ({
  ParameterXml: `<importexportxml>${tables.length ? `<entities>${tables.map((t) => `<entity>${t}</entity>`).join('')}</entities>` : ''}${dashboards.length ? `<dashboards>${dashboards.map((d) => `<dashboard>${d}</dashboard>`).join('')}</dashboards>` : ''}</importexportxml>`,
});
// `role`: the connection the receipt is issued for, which the explicit side binds it to (the ambient side reads none).
const receiptOf = (store, over = {}) => ({ store, token: 'attempt-1', sendEpoch: 1, rootId: ROOT, bodySha256: G.sha256Of(FORM), role: 'dataverse', ...over });

/**
 * A store of the attempt records, writing every note to `trace`. `fail`: { method: message } throws on that note;
 * `hold`: { method: (label) => promise } answers that promise instead (a store over a remote records port: the note is
 * recorded when it settles); `odd`: { method: value } answers that value; `tokens` 'fresh' answers a new dispatch token
 * on every receipt dispatch note (the store minting one per send, not one per epoch).
 */
function fakeStore(trace, { fail = {}, hold = {}, odd = {}, tokens = 'same' } = {}) {
  let n = 0;
  const note = (name, label, value) => {
    trace.push(`note ${label}`);
    if (fail[name]) throw new Error(fail[name]);
    if (Object.prototype.hasOwnProperty.call(odd, name)) return odd[name];
    if (hold[name]) return hold[name](label).then(() => { trace.push(`noted ${label}`); return value; });
    return value;
  };
  return {
    noteAttemptDispatch: (token) => note('noteAttemptDispatch', `dispatch ${token}`, undefined),
    noteAttemptNotStarted: (token) => note('noteAttemptNotStarted', `not-started ${token}`, undefined),
    holdEpoch: (token, epoch, handOff) => handOff(),
    noteDashboardCreateDispatch: (token, { sendEpoch }) => note('noteDashboardCreateDispatch', `receipt-dispatch ${token}`,
      { dispatchToken: tokens === 'fresh' ? `dt-${++n}` : `dt-${sendEpoch}` }),
    noteDashboardCreateAnswer: (token, { dispatchToken }) => note('noteDashboardCreateAnswer', `receipt-answer ${token} ${dispatchToken}`, undefined),
  };
}

// A permit's arguments, its callbacks written to `trace`; `onDispatch` throws `throwOnDispatch` when given. `role` as in
// receiptOf.
const permitOf = (trace, token, scope, { throwOnDispatch = null, onRefused = null, role = 'dataverse' } = {}) => ({
  token,
  scope,
  role,
  onDispatch: () => { trace.push('permit dispatch'); if (throwOnDispatch) throw new Error(throwOnDispatch); },
  onWithheld: () => trace.push('permit withheld'),
  onRefused: onRefused || (() => trace.push('permit refused')),
});

/**
 * The fake service of one client: `answer(key, n, req)` scripts an answer (a reply, or a promise of one: a held reply);
 * otherwise a write is answered 204 with no body (the create made) and a read with an empty collection.
 */
const dataverse = (answer) => {
  const seen = new Map();
  return async (req) => {
    const key = `${req.method} ${G.short(new URL(req.url).pathname.replace(/^\/api\/data\/v9\.\d\//, ''))}`;
    const n = (seen.get(key) || 0) + 1;
    seen.set(key, n);
    await S.tick();
    const scripted = answer && answer(key, n, req);
    if (scripted) return scripted;
    if (req.method !== 'GET') return { statusCode: 204, headers: {}, body: '' };
    return { statusCode: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ value: [] }) };
  };
};
const clientDeps = (trace) => ({
  getToken: () => { trace.push('token'); return G.TOKEN; }, sleep: async () => {}, random: () => 0, now: () => 0,
});

// A side's backoff: every sleep of its clients is recorded as 'backoff', and `hold()` arms the next one to wait for
// `release()` — so a scenario cancels or closes DURING the client's real backoff, between the answer that asked for a
// re-send and the re-send itself. `started` resolves when that sleep is entered.
function backoffs(trace) {
  let armed = null;
  return {
    sleep: () => {
      trace.push('backoff');
      const h = armed;
      armed = null;
      if (!h) return Promise.resolve();
      h.entered.resolve();
      return h.gate.promise;
    },
    hold: () => {
      const h = { entered: deferred(), gate: deferred() };
      armed = h;
      return { started: h.entered.promise, release: () => h.gate.resolve() };
    },
  };
}

// With `attempts`, every request a client hands its transport is recorded as 'attempt <method> <path>' before anything
// screens it: the client's re-send is visible as an attempt whether or not it reaches the socket ('handoff').
const attempting = (trace, on, request) => (on ? (req) => { trace.push(`attempt ${req.method} ${G.short(req.url)}`); return request(req); } : request);

// Each connection of a side is its own client of its own organization: the `dataverse` role the one every helper URL
// names (S.ORG), any other role an origin of its own. `at(role, url)` is a helper URL moved to that role's origin, so a
// request made through another connection is addressed as that connection would address it.
const originOf = (role) => (role === 'dataverse' ? S.ORG : `https://contoso-${role}.crm.dynamics.com`);
const at = (role, url) => originOf(role) + url.slice(S.ORG.length);

/**
 * The ambient side. `clients({ role: answer })` makes one client per role (each its own fake service) and answers their
 * raw clients by role; `openWindow`, `inReceipt(spec, fn)` and `inPermit(permit, fn)` run fn(scope) — `scope.raw` the
 * raw clients — in the observer's or the barrier's scope; `from` changes nothing on this side (the process's scope is
 * whatever is live). `cancel()` has nothing to revoke here. `clients(spec, { attempts: true })` records every request a
 * client hands its transport (`attempting`); `holdBackoff()` holds the next backoff sleep of any client (`backoffs`).
 */
function ambientDispatch() {
  const trace = [];
  const barrier = createPublicationBarrier();
  const observer = MFC.createAttemptSendObserver();
  const backoff = backoffs(trace);
  let raw = null;
  return {
    name: 'ambient',
    trace,
    barrier,
    clients(spec, { attempts = false } = {}) {
      raw = {};
      for (const [role, answer] of Object.entries(spec)) {
        const request = attempting(trace, attempts, barrier.gateRequest(observer.wrap(G.sockets(dataverse(answer), trace))));
        raw[role] = G.offered(createAzHttpClient(originOf(role), { ...clientDeps(trace), sleep: backoff.sleep, request }), trace);
      }
      return raw;
    },
    openWindow: (store, token, epoch) => observer.open(store, token, epoch),
    inReceipt: (spec, fn) => observer.withDashboardCreateReceipt(spec, () => fn({ raw })),
    inPermit: (permit, fn) => barrier.withSendPermit(permit, () => fn({ raw })),
    root: () => ({ raw }),
    cancel: () => {},
    newAttempt: () => {},
    holdBackoff: backoff.hold,
  };
}

/**
 * The explicit side: one run of the engine's code (gate-pairs.js explicitSide, with `changes` applied: a mutation), made
 * with D_KIT and bound to its own barrier; the same interface as ambientDispatch, where `from` is the scope a facet is
 * opened beneath (the root's when omitted) and `cancel()` / `newAttempt()` are the run's.
 */
function explicitDispatch({ changes = [] } = {}) {
  const X = G.explicitSide({ changes });
  const trace = [];
  const barrier = createPublicationBarrier();
  const run = X.createGateRun({ dispatch: D_KIT });
  run.bindPublicationBarrier(barrier);
  const backoff = backoffs(trace);
  let root = null;
  const scopeOf = (view) => ({ raw: view.raw, view });
  return {
    name: 'explicit',
    trace,
    barrier,
    run,
    realm: X.realm,
    clients(spec, { attempts = false } = {}) {
      const made = {};
      for (const [role, answer] of Object.entries(spec)) {
        const connection = run.connection(role);
        const fenced = connection.fence(G.sockets(dataverse(answer), trace));
        const request = attempting(trace, attempts, (req) => {
          try { return fenced(req); } catch (e) { trace.push(`refused handoff ${req.method} ${G.short(req.url)}: ${e.message}`); throw e; }
        });
        made[role] = X.createHttpClient(originOf(role), {
          ...clientDeps(trace), sleep: backoff.sleep, request, ...G.NODE_HOST,
          ...connection.decisions({ workflowEffectGate: X.kit.createWorkflowEffectGate({ store: S.emptyEffectStore() }) }),
        });
      }
      const roles = Object.keys(spec);
      root = run.views({ clients: made, derive: (c) => ({ raw: Object.fromEntries(roles.map((r) => [r, G.offered(c[r], trace)])) }) });
      return root.raw;
    },
    openWindow: (store, token, epoch) => run.openAttemptWindow(store, token, epoch),
    inReceipt: (spec, fn, from = null) => run.runDashboardReceipt(from ? from.view : root, spec, (child) => fn(scopeOf(child))),
    inPermit: (permit, fn, from = null) => run.runPublishPermit(from ? from.view : root, permit, (child) => fn(scopeOf(child))),
    root: () => scopeOf(root),
    cancel: () => run.cancel(),
    newAttempt: () => run.newAttempt(),
    holdBackoff: backoff.hold,
  };
}

/**
 * Run `scenario(side)` on both sides. Answers { ambient, explicit, lookups }: each side's result with its trace, and the
 * count of what the explicit side must never do — a real AsyncLocalStorage call while it ran, or an event of its realm.
 */
async function pairDispatch(scenario, { changes = [] } = {}) {
  const a = ambientDispatch();
  const ambient = { ...(await scenario(a)), trace: a.trace };
  const e = explicitDispatch({ changes });
  const from = G.deniedCount();
  const events = e.realm.events.length;
  const result = await G.countingProcessStores(() => scenario(e));
  return { ambient, explicit: { ...result, trace: e.trace }, lookups: (G.deniedCount() - from) + (e.realm.events.length - events) };
}

// A call's outcome: the status the client resolved with (it resolves every final answer, a local 409 included, as
// { status, headers, body }) and the message of the error it carries, 'ok' for anything else, or 'failed <status>:
// <message>' (the client's error for a refused or failed answer).
const outcome = (p) => Promise.resolve(p).then(
  (v) => (v && Number.isInteger(v.status) ? `${v.status}${v.body && v.body.error ? `: ${v.body.error.message}` : ''}` : 'ok'),
  (e) => `failed ${e && (e.statusCode || e.status || e.code || '')}: ${e && e.message}`,
);

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

// Suspend a trimmed publication in the run's attempt journal, not in an HTTP
// retry. The sibling shares the same run and finishes while that note is held.
async function publishAcrossSibling() {
  const side = explicitDispatch();
  const wire = [];
  const { dataverse } = side.clients({ dataverse: (key, n, req) => {
    wire.push(JSON.parse(Buffer.from(req.body).toString('utf8')));
  } });
  const marking = deferred();
  const resume = deferred();
  let notes = 0;
  const store = fakeStore(side.trace, { hold: { noteAttemptDispatch: () => {
    if (++notes > 1) return Promise.resolve();
    marking.resolve();
    return resume.promise;
  } } });
  side.barrier.hold('held-table', [{ type: 'table', table: 'contoso_task' }], [], 'a held task');
  side.openWindow(store, 'attempt-1', 1);
  const first = outcome(dataverse.post(PUBLISH, publishOf(['contoso_task', 'contoso_project'])));
  await Promise.race([marking.promise, first.then((settled) => { throw new Error(`publication settled before its dispatch note: ${settled}`); })]);
  try {
    const sibling = await outcome(dataverse.post(PUBLISH, publishOf(['contoso_milestone'])));
    const suspended = [...wire];
    side.barrier.release('held-table');
    resume.resolve();
    const settled = await first;
    const after = await outcome(dataverse.post(PUBLISH, publishOf(['contoso_task'])));
    return { suspended, wire, outcomes: [sibling, settled, after] };
  } finally {
    resume.resolve();
    await first;
  }
}

module.exports = {
  D_KIT, ROOT, FORM, FORMS, PUBLISH, DASHBOARD, publishOf, receiptOf, fakeStore, permitOf, ambientDispatch, explicitDispatch,
  pairDispatch, outcome, deferred, originOf, at, publishAcrossSibling,
};
