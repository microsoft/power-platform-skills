'use strict';
// The request-scope fixtures of the engine's own tests: the org, two workflow rows, a stand-in for the maker SDK, an outcome
// reader and the in-memory managed binding stores the workflow effect gate reads. They are plain JavaScript over no port and
// no library module, so an engine test builds on them without reaching scripts/lib; the scenarios that run them through the
// command line's client (scripts/tests/helpers/request-scope-scenarios.js) re-export them from here.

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
  // The transitions of engine/managed/managed-bindings.js: a dispatch only from definitely-unsent, recording its dispatch token; an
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

module.exports = { ORG, API, TOKEN, ROW_A, ROW_B, tick, deferred, fakeSdk, outcomeOf, settle, fakeEffectStore, emptyEffectStore };
