'use strict';
// Shared scenarios for the request-scope proof: the same interleavings run once with the ambient AsyncLocalStorage
// scopes (scripts/tests/request-scope-characterization.test.js) and once with explicit scoped clients
// (engine/tests/request-scope-explicit.test.js), and both must give the same trail.
//
// A trail is the list of requests the fake transport received, in order, as `<METHOD> <path> #<n>` where n counts sends
// of that method and path, followed by each operation's outcome. The fake answers 503 to the FIRST send of each method
// and path and 204 after, so a request the client may retry shows `#2` and a send-once request shows only `#1`.

const { createAzHttpClient } = require('../../lib/sdk-http-client.js');

const ORG = 'https://contoso.crm.dynamics.com';
const API = `${ORG}/api/data/v9.2`;
const TOKEN = 'test-token-0123456789abcdefghijklmnopqrstuvwxyz';
const ROW_A = '11111111-1111-1111-1111-111111111111';
const ROW_B = '22222222-2222-2222-2222-222222222222';

const tick = () => new Promise((r) => setImmediate(r));

function deferred() {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
}

/** A client over a fake transport that records every send. */
// `createClient` makes the client the scenario drives (default: the command line's); the explicit proof passes one whose policy is
// loaded with the scope module it scopes requests with, since only that module can read the scope back.
function harness({ sendOnce, workflowEffectGate, createClient = createAzHttpClient } = {}) {
  const trail = [];
  const seen = new Map();
  const request = async (req) => {
    const path = new URL(req.url).pathname.replace(/^\/api\/data\/v9\.2\//, '');
    const key = `${req.method} ${path}`;
    const n = (seen.get(key) || 0) + 1;
    seen.set(key, n);
    trail.push(`${key} #${n}`);
    await tick();
    return n === 1 ? { statusCode: 503, headers: {}, body: '' } : { statusCode: 204, headers: {}, body: '' };
  };
  const client = createClient(ORG, { getToken: () => TOKEN, request, sleep: async () => {}, random: () => 0, now: () => 0, sendOnce, workflowEffectGate });
  return { client, trail };
}

/**
 * A stand-in for the maker SDK: it holds the client it was made with and sends on its own schedule (after awaits, in
 * parallel branches, from a timer). `client` is the only way authority could reach it explicitly.
 */
function fakeSdk(client) {
  return {
    async write(path, body = { x: 1 }, options) {
      await tick();
      return client.patch(`${API}/${path}`, body, options);
    },
    async create(path, body = { x: 1 }) {
      await tick();
      return client.post(`${API}/${path}`, body);
    },
    async read(path) {
      await tick();
      return client.get(`${API}/${path}`);
    },
    async deep(path, depth = 3) {
      if (depth === 0) return client.post(`${API}/${path}`, { x: 1 });
      await tick();
      return this.deep(path, depth - 1);
    },
    // A write the SDK schedules on a timer and runs after the call that scheduled it has returned.
    later(path, done) {
      setTimeout(() => {
        settle(client.post(`${API}/${path}`, { x: 1 })).then(done);
      }, 5);
    },
  };
}

function outcomeOf(e) {
  if (e && e.code === 'managed-workflow-effect-mismatch') return 'refused';
  if (e && e.statusCode) return `status ${e.statusCode}`;
  const m = /\b(\d{3})\b/.exec(String(e && e.message));
  return m ? `status ${m[1]}` : `error ${e && e.message}`;
}

/** Run `p` and answer its outcome: 'ok' or 'status <n>' or 'refused'. */
async function settle(p) {
  try {
    const res = await p;
    const status = res && Number.isInteger(res.statusCode) ? res.statusCode : res && Number.isInteger(res.status) ? res.status : null;
    if (status !== null && status >= 400) return `status ${status}`;
    return 'ok';
  } catch (e) {
    return outcomeOf(e);
  }
}

/**
 * The configuration send-once scenarios. `mode` supplies:
 *   sendOnce            — the predicate the client is made with;
 *   inScope(client, fn) — run fn(sdk) with configuration authority; `sdk` is the SDK the operation must use;
 *   sharedSdk(client)   — the SDK of code that holds no scope.
 */
const CONFIGURATION_SCENARIOS = {
  // Two operations interleaved on one shared client; only A is in scope. B sends while A is between awaits.
  async interleaved(mode) {
    const h = harness({ sendOnce: mode.sendOnce, createClient: mode.createClient });
    const gateA = deferred();
    const shared = mode.sharedSdk(h.client);
    const a = mode.inScope(h.client, async (sdk) => {
      await gateA.promise;
      return settle(sdk.create('environmentvariabledefinitions'));
    });
    const b = (async () => {
      const r = await settle(shared.create('accounts'));
      gateA.resolve();
      return r;
    })();
    const outcomes = await Promise.all([a, b]);
    return { trail: h.trail, outcomes };
  },
  async nested(mode) {
    const h = harness({ sendOnce: mode.sendOnce, createClient: mode.createClient });
    const outcomes = [await mode.inScope(h.client, (sdk) => settle(sdk.deep('connectionreferences', 4)))];
    return { trail: h.trail, outcomes };
  },
  // A write scheduled inside the scope that runs after the scoped call has settled.
  async afterScope(mode) {
    const h = harness({ sendOnce: mode.sendOnce, createClient: mode.createClient });
    const done = deferred();
    const r = await mode.inScope(h.client, async (sdk) => { sdk.later('customapis', done.resolve); return 'scheduled'; });
    const late = await done.promise;
    return { trail: h.trail, outcomes: [r, late] };
  },
  async parallel(mode) {
    const h = harness({ sendOnce: mode.sendOnce, createClient: mode.createClient });
    const outcomes = await mode.inScope(h.client, (sdk) => Promise.all([
      settle(sdk.create('duplicaterules')),
      settle(sdk.write('solutions(1)')),
      settle(sdk.read('solutions')),
    ]));
    return { trail: h.trail, outcomes };
  },
  async outside(mode) {
    const h = harness({ sendOnce: mode.sendOnce, createClient: mode.createClient });
    const outcomes = [await settle(mode.sharedSdk(h.client).create('environmentvariablevalues'))];
    return { trail: h.trail, outcomes };
  },
};

const CONFIGURATION_EXPECTED = {
  interleaved: {
    // B (no scope) is retried; A (in scope) is sent once and handed its first answer.
    trail: ['POST accounts #1', 'POST accounts #2', 'POST environmentvariabledefinitions #1'],
    outcomes: ['status 503', 'ok'],
  },
  nested: { trail: ['POST connectionreferences #1'], outcomes: ['status 503'] },
  // The scope follows the timer the scoped call scheduled, though the call itself has settled.
  afterScope: { trail: ['POST customapis #1'], outcomes: ['scheduled', 'status 503'] },
  parallel: {
    trail: ['POST duplicaterules #1', 'PATCH solutions(1) #1', 'GET solutions #1', 'GET solutions #2'],
    outcomes: ['status 503', 'status 503', 'ok'],
  },
  outside: { trail: ['POST environmentvariablevalues #1', 'POST environmentvariablevalues #2'], outcomes: ['ok'] },
};

/**
 * An in-memory managed binding store with one persisted workflow effect, enough for the workflow effect gate. `others`
 * — effects of the same attempt on any row — are held beside it, for a row with more than one change. `rows` adds, per
 * row, an effect of its own attempt on that row (`second`, `third`… in `extra`: `{ effect, attempt, body }`), for two
 * workflow scopes of one run.
 */
function fakeEffectStore(sha256Of, { others = [], rows = [] } = {}) {
  const effectOn = (n, rowId) => {
    const body = { name: n === 1 ? 'rule' : `rule ${n}`, clientdata: '{}' };
    const effect = {
      token: `effect-${n}`, attemptToken: `attempt-${n}`, baseGeneration: 1, family: 'businessRules', key: `r${n}`, rowId,
      effect: 'body', request: { shape: 'workflow-patch' }, desiredSha256: sha256Of(body), desiredState: null, expectedVersion: null,
      state: 'definitely-unsent', dispatchToken: null,
    };
    const attempt = { token: `attempt-${n}`, family: 'businessRules', key: `r${n}`, baseGeneration: 1, root: { id: rowId } };
    return { effect, attempt, body };
  };
  const { effect, attempt, body } = effectOn(1, ROW_A);
  const extra = rows.map((rowId, i) => effectOn(i + 2, rowId));
  const effects = () => [effect, ...others, ...extra.map((x) => x.effect)];
  const attempts = () => [attempt, ...extra.map((x) => x.attempt)];
  const marks = [];
  // The transitions of lib/managed-bindings.js: a dispatch only from definitely-unsent, recording its dispatch token; an
  // outcome only of a dispatched effect (dispatching or unconfirmed), and a definite no-start makes it sendable again. An
  // outcome noted for one dispatch (`expect`) is noted only while the effect is still that dispatch of a pending attempt —
  // decided first, so a record that moved on (confirmed, say) answers the stale code, not the precondition's.
  const notSettled = (message) => Object.assign(new Error(message), { code: 'managed-not-settled' });
  const find = (token) => effects().find((x) => x.token === token) || { state: null };
  const store = {
    snapshot: () => ({ envelope: { workflowEffects: effects(), attempts: attempts() } }),
    markEffectDispatching(token, dispatchToken) {
      marks.push(`dispatching ${token}`);
      const e = find(token);
      if (e.state !== 'definitely-unsent') throw notSettled('the workflow effect is not waiting to be sent');
      e.state = 'dispatching';
      e.dispatchToken = dispatchToken;
    },
    noteEffectOutcome(token, outcome, expect) {
      marks.push(`${outcome} ${token}`);
      const e = find(token);
      if (e.state !== null && expect !== undefined) {
        const a = attempts().find((x) => x.token === e.attemptToken);
        const pending = !!a && a.family === e.family && a.key === e.key && a.baseGeneration === e.baseGeneration;
        if (e.state !== 'dispatching' || e.dispatchToken !== expect.dispatchToken || !pending) {
          throw Object.assign(new Error('the workflow effect is no longer the dispatch this answer is for'), { code: 'managed-effect-outcome-stale' });
        }
      }
      if (e.state !== 'dispatching' && e.state !== 'unconfirmed') throw notSettled('the workflow effect was not dispatched');
      if (outcome === 'definite-no-start') { e.state = 'definitely-unsent'; e.dispatchToken = null; } else e.state = 'unconfirmed';
    },
  };
  return { store, effect, attempt, body, marks, others, extra };
}
/** A managed binding store that holds no workflow effect: the gate of a client that is given no effect to send. */
const emptyEffectStore = () => ({ snapshot: () => ({ envelope: { workflowEffects: [], attempts: [] } }) });

/**
 * The workflow effect scenarios. `mode` supplies:
 *   gate(store)                  — the gate the client is made with;
 *   inEffect(client, effect, fn) — run fn(sdk) inside the effect's context;
 *   sharedSdk(client).
 */
const WORKFLOW_SCENARIOS = {
  // A holds the effect and sends its one write; B, outside, writes another row (passes, retried), then the effect's
  // row once A's write is uncertain (refused).
  async interleaved(mode, sha256Of) {
    const f = fakeEffectStore(sha256Of);
    const h = harness({ workflowEffectGate: mode.gate(f.store), createClient: mode.createClient });
    const shared = mode.sharedSdk(h.client);
    const aSent = deferred();
    const bFirst = deferred();
    const a = mode.inEffect(h.client, f.effect, async (sdk) => {
      await bFirst.promise;
      const r = await settle(sdk.write(`workflows(${ROW_A})`, f.body));
      aSent.resolve();
      return r;
    });
    const b = (async () => {
      const r1 = await settle(shared.write(`workflows(${ROW_B})`, { other: true }));
      bFirst.resolve();
      await aSent.promise;
      const r2 = await settle(shared.write(`workflows(${ROW_A})`, f.body));
      return [r1, r2];
    })();
    const [ra, rb] = await Promise.all([a, b]);
    return { trail: h.trail, outcomes: [ra, ...rb], marks: f.marks };
  },
  async nestedSecondWrite(mode, sha256Of) {
    const f = fakeEffectStore(sha256Of);
    const h = harness({ workflowEffectGate: mode.gate(f.store), createClient: mode.createClient });
    const outcomes = await mode.inEffect(h.client, f.effect, async (sdk) => {
      const first = await settle(sdk.write(`workflows(${ROW_A})`, f.body));
      const second = await settle(sdk.write(`workflows(${ROW_A})`, f.body));
      return [first, second];
    });
    return { trail: h.trail, outcomes, marks: f.marks };
  },
  async mismatch(mode, sha256Of) {
    const f = fakeEffectStore(sha256Of);
    const h = harness({ workflowEffectGate: mode.gate(f.store), createClient: mode.createClient });
    const outcomes = [await mode.inEffect(h.client, f.effect, (sdk) => settle(sdk.write(`workflows(${ROW_A})`, { other: true })))];
    return { trail: h.trail, outcomes, marks: f.marks };
  },
  async parallel(mode, sha256Of) {
    const f = fakeEffectStore(sha256Of);
    const h = harness({ workflowEffectGate: mode.gate(f.store), createClient: mode.createClient });
    const outcomes = await mode.inEffect(h.client, f.effect, (sdk) => Promise.all([
      settle(sdk.write(`workflows(${ROW_A})`, f.body)),
      settle(sdk.write(`workflows(${ROW_A})`, f.body)),
      settle(sdk.read(`workflows(${ROW_A})`)),
    ]));
    return { trail: h.trail, outcomes, marks: f.marks };
  },
  // A write scheduled inside the context runs after the context's call has settled; nothing closes the context, so
  // the write is judged by it and, as the effect's one matching send, is allowed.
  async afterScope(mode, sha256Of) {
    const f = fakeEffectStore(sha256Of);
    const h = harness({ workflowEffectGate: mode.gate(f.store), createClient: mode.createClient });
    const done = deferred();
    const r = await mode.inEffect(h.client, f.effect, async (sdk) => {
      setTimeout(() => settle(sdk.write(`workflows(${ROW_A})`, f.body)).then(done.resolve), 5);
      return 'scheduled';
    });
    return { trail: h.trail, outcomes: [r, await done.promise], marks: f.marks };
  },
  async outside(mode, sha256Of) {
    const f = fakeEffectStore(sha256Of);
    const h = harness({ workflowEffectGate: mode.gate(f.store), createClient: mode.createClient });
    const outcomes = [await settle(mode.sharedSdk(h.client).write(`workflows(${ROW_A})`, f.body))];
    return { trail: h.trail, outcomes, marks: f.marks };
  },
};

const WORKFLOW_EXPECTED = {
  interleaved: {
    trail: [`PATCH workflows(${ROW_B}) #1`, `PATCH workflows(${ROW_B}) #2`, `PATCH workflows(${ROW_A}) #1`],
    outcomes: ['status 503', 'ok', 'refused'],
    marks: ['dispatching effect-1', 'unconfirmed effect-1'],
  },
  nestedSecondWrite: {
    trail: [`PATCH workflows(${ROW_A}) #1`],
    outcomes: ['status 503', 'refused'],
    marks: ['dispatching effect-1', 'unconfirmed effect-1'],
  },
  mismatch: { trail: [], outcomes: ['refused'], marks: [] },
  parallel: {
    trail: [`PATCH workflows(${ROW_A}) #1`, `GET workflows(${ROW_A}) #1`, `GET workflows(${ROW_A}) #2`],
    outcomes: ['status 503', 'refused', 'ok'],
    marks: ['dispatching effect-1', 'unconfirmed effect-1'],
  },
  afterScope: {
    trail: [`PATCH workflows(${ROW_A}) #1`],
    outcomes: ['scheduled', 'status 503'],
    marks: ['dispatching effect-1', 'unconfirmed effect-1'],
  },
  // Outside a context the effect's own row is still writable while its record is definitely unsent: the legacy path.
  outside: { trail: [`PATCH workflows(${ROW_A}) #1`, `PATCH workflows(${ROW_A}) #2`], outcomes: ['ok'], marks: [] },
};

module.exports = {
  ORG, API, ROW_A, ROW_B, tick, deferred, harness, fakeSdk, settle, fakeEffectStore, emptyEffectStore,
  CONFIGURATION_SCENARIOS, CONFIGURATION_EXPECTED, WORKFLOW_SCENARIOS, WORKFLOW_EXPECTED,
};
