'use strict'; // @test area=gates layer=unit kind=behaviour
// Who holds a call's claim, and what the gate owns of a request, on the composed path: a gate run (engine/gates/gate-run.js)
// with its views, its fenced HTTP client (engine/transport/http-client.js) and a composed read policy
// (engine/transport/send-hooks.js composeAdmission), loaded normally and inside a bare V8 context.
//
// - A call's claim is held from its first controlled ingress, the SDK's own entries (engine/transport/sdk-facade.js) and
//   the entry-checked clients (a checked GET, a theme session's client) included, and let go exactly once on every exit
//   that does not leave — in the same turn as the failure, and when the completion its adapter hands back cannot be read.
// - A ticket is the authority of the one call that handed it on, on the very options object it handed on, while that call
//   holds its claim: a copy, a ticket a policy re-stamps, a ticket kept past its call's refusal or settlement is borrowed.
// - What the gate checked is its own: the URL as a string, header lists copied and frozen, a policy's bytes a copy; the
//   headers the client derives after admission are a closed list, each verified against what the gate computes.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { loadBare } = require('../../../engine/tests/helpers/bare-vm.js');
const { nodeUrlFacts } = require('../../../engine/tests/helpers/node-url-facts.js');
const { dataverseOrigin } = require('../../../../../../plugins/model-apps/engine/contract/dataverse-origin.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const S = require('../../../engine/tests/helpers/scope-fixtures.js');
const D = require('../../../engine/tests/helpers/dispatch-fixtures.js');
const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
// What a gate run's composition hands the compat SDK to tell it the clients are the run's (engine/gates/session-root.js).
const { callEntryOf } = require('../../../../../../plugins/model-apps/engine/context/scope-lineage.js');

const ENTRIES = {
  run: 'gates/gate-run.js',
  theme: 'gates/theme-read-session.js',
  scope: 'context/request-scope.js',
  transport: 'transport/http-client.js',
  hooks: 'transport/send-hooks.js',
  ros: 'transport/read-only-session.js',
  workflow: 'context/workflow-effect-gate.js',
};
const loaded = Object.fromEntries(Object.entries(ENTRIES).map(([k, rel]) => [k, require(`../../../../../../plugins/model-apps/engine/${rel}`)]));
const bare = loadBare(ENTRIES);

const nodeHost = {
  sha256Hex: (text) => crypto.createHash('sha256').update(text, 'utf8').digest('hex'),
  newToken: () => crypto.randomUUID(),
  decodeText: (raw) => (typeof raw === 'string' ? raw : raw ? Buffer.from(raw).toString('utf8') : ''),
  pathnameOf: (url) => { try { return new URL(url, S.ORG).pathname; } catch { return null; } },
};
const TOKEN = 'test-token-0123456789abcdefghijklmnopqrstuvwxyz';
const ROW = '11111111-1111-4111-8111-111111111111';
const ROWS = `${S.API}/accounts`;
const refusal = async (p) => {
  try {
    const v = await p;
    return v && Number.isInteger(v.status) && v.status >= 300 ? `${v.status}: ${v.body && v.body.error ? v.body.error.message : ''}` : 'ok';
  } catch (e) { return `${e.code || e.statusCode || e.name}: ${e.message}`; }
};
const ticks = async (n = 5) => { for (let i = 0; i < n; i += 1) await new Promise((r) => setImmediate(r)); };
const last = (url) => new URL(String(url)).pathname.split('/').pop();
const makeError = (code, message) => Object.assign(new Error(message), { code });
const permitOf = (log) => ({ token: 'p1', scope: { type: 'table', table: 'account' }, role: 'dataverse', onDispatch: () => { log.push('permit dispatch'); }, onWithheld: () => log.push('permit withheld'), onRefused: () => log.push('permit refused') });
const publish = (v, body = D.publishOf(['account'])) => v.dataverse.post(`${S.API}/PublishXml`, body);
const handoffs = (log) => log.filter((l) => l.startsWith('handoff '));

// The socket every world sends to: it logs `handoff <method> <segment>`, keeps the request it was handed, and answers 204
// to a write, an empty collection to a read.
function socketOf(log, seen) {
  return async function socket(req) {
    'use strict';
    log.push(`handoff ${req.method} ${last(req.url)}`);
    seen.push({ req, self: this });
    await new Promise((r) => setImmediate(r));
    return req.method === 'GET' ? { statusCode: 200, headers: { 'content-type': 'application/json' }, body: '{"value":[]}' } : { statusCode: 204, headers: {}, body: '' };
  };
}
// One gate run with the dispatch kit and its fenced client (role dataverse). `compose(admit)` makes the client's admitScope
// from the run's (a composed policy before it); `below(client, run)` is what the views are given for the client (an adapter, a front); `above(req)`
// rewrites what the client hands the fence (a wrapper between them); `parse` the client's URL port.
// `around(fenced)` replaces the client's request with one over the fence (a wrapper that awaits); `getToken` the client's;
// `store` the workflow effect store the run's recheck reads (an empty one by default).
function world(E, { compose = null, below = null, above = null, around = null, getToken = () => TOKEN, parse = null, derive = null, store = null } = {}) {
  const run = E.run.createGateRun({ dispatch: D.D_KIT });
  const log = [];
  const seen = [];
  const connection = run.connection('dataverse');
  const fenced = connection.fence(socketOf(log, seen));
  const decisions = connection.decisions({ workflowEffectGate: E.workflow.createWorkflowEffectKit(nodeHost).createWorkflowEffectGate({ store: store || S.emptyEffectStore() }) });
  const client = E.transport.createHttpClient(S.ORG, {
    getToken, request: around ? around(fenced) : above ? (req) => fenced(above(req)) : fenced,
    sleep: async () => {}, random: () => 0, now: () => 0, url: { parse: parse || nodeUrlFacts }, parseDate: Date.parse, dataverseOrigin, ...decisions,
    ...(compose ? { admitScope: compose(decisions.admitScope) } : {}),
  });
  const root = run.views({ clients: { dataverse: below ? below(client, run) : client }, ...(derive ? { derive: derive(client, run) } : {}) });
  run.bindPublicationBarrier(createPublicationBarrier());
  return { run, root, client, log, seen };
}

for (const [where, E] of [['node', loaded], ['bare vm', bare.exports]]) {
  // A call refused before its handoff lets its claim go in the turn it was refused, so a publish started in that same turn
  // is admitted and leaves; and an adapter whose completion cannot be read (its `then` throws) settles its call at once.
  test(`claim ownership (${where}): a call refused in the same turn — by its serializer or a composed policy — or whose completion cannot be read lets its claim go at once: the next publish leaves, one send; nothing stays pending`, async () => {
    for (const how of ['serializer', 'policy', 'completion']) {
      let first = true;
      const once = () => { const was = first; first = false; return was; };
      const w = world(E, {
        compose: how === 'policy' ? (admit) => E.hooks.composeAdmission({ policies: [() => { if (once()) throw new Error('a policy refused it'); }], admission: admit }) : null,
        below: how === 'completion' ? (c) => ({ ...c, post: (...a) => (once() ? { get then() { throw new Error('no completion'); } } : c.post(...a)) }) : null,
      });
      const bad = how === 'serializer' ? { toJSON: () => { throw new Error('no body'); } } : D.publishOf(['account']);
      const out = await w.run.runPublishPermit(w.root, permitOf(w.log), (v) => {
        const a = refusal(publish(v, bad));
        const b = refusal(publish(v));
        return Promise.all([a, b]).then(([x, y]) => [x === 'ok' ? 'ok' : 'refused', y]);
      });
      assert.deepEqual([out, w.log, w.run.pending(w.root)], [['refused', 'ok'], ['permit dispatch', 'handoff POST PublishXml'], 0], how);
      let drained = false;
      w.run.drain(w.root).then(() => { drained = true; });
      await ticks(2);
      assert.equal(drained, true, `${how}: nothing is left for drain to wait on`);
    }
  });

  // A ticket handed on by its call, copied, re-stamped by a policy, or kept past its call's refusal or settlement, is
  // borrowed: refused unsent, before and after the call it was issued for is admitted. Never a policy's denial spends it.
  test(`claim ownership (${where}): a borrowed ticket is refused unsent — a copy of its call's options, a ticket a policy re-stamps, a ticket kept past its call's refusal or settlement; the call itself leaves once`, async () => {
    const r = {};
    // Before admission: the adapter below the view sends a copy of the options its call handed on, then the call itself.
    {
      const w = world(E, { below: (c) => ({ ...c, post: (url, body, options) => { r.copy = refusal(c.post(url, body, E.scope.withRequestScope({ ...options }, E.scope.scopeOf(options)))); return c.post(url, body, options); } }) });
      r.call = await refusal(w.run.runPublishPermit(w.root, permitOf(w.log), (v) => publish(v)));
      r.copy = await r.copy;
      r.copyLog = w.log;
    }
    // A policy handed the request's scope stamps fresh options with it and posts them on the client.
    {
      let client = null;
      let stamped = null;
      let asked = 0;
      // Marked before it posts: the re-stamped post may reach this policy again in the same stack.
      const policy = (scope) => { asked += 1; if (asked === 1) stamped = refusal(client.post(`${S.API}/PublishXml`, D.publishOf(['account']), E.scope.withRequestScope({}, scope))); };
      const w = world(E, { compose: (admit) => E.hooks.composeAdmission({ policies: [policy], admission: admit }) });
      client = w.client;
      r.policyCall = await refusal(w.run.runPublishPermit(w.root, permitOf(w.log), (v) => publish(v)));
      r.restamped = await stamped;
      r.restampedLog = w.log;
    }
    // Kept past its call's refusal (a policy refused the call; the adapter kept its options, unspent), then past its
    // settlement (the call left; the options handed on again).
    {
      let refuse = true;
      const kept = [];
      const w = world(E, {
        compose: (admit) => E.hooks.composeAdmission({ policies: [() => { if (refuse) { refuse = false; throw new Error('a policy refused it'); } }], admission: admit }),
        below: (c) => ({ ...c, post: (url, body, options) => { kept.push(options); return c.post(url, body, options); } }),
      });
      r.kept = await w.run.runPublishPermit(w.root, permitOf(w.log), async (v) => {
        const refused = await refusal(publish(v));
        const afterRefusal = await refusal(w.client.post(`${S.API}/PublishXml`, D.publishOf(['account']), kept[0]));
        const valid = await refusal(publish(v));
        const afterSettled = await refusal(w.client.post(`${S.API}/PublishXml`, D.publishOf(['account']), kept[1]));
        return [refused.startsWith('Error: ') ? 'refused' : refused, afterRefusal, valid, afterSettled];
      });
      r.keptLog = w.log;
    }
    const BORROWED = 'gate-scope-refused: a request was not sent: its ticket is not on the options its own call handed on';
    // Kept past its call's refusal, unspent: its own call no longer hands it on, so it is refused before anything spends it.
    const NOT_FORWARDED = 'gate-scope-refused: a request was not sent: its ticket is not being handed on by its own call';
    // The policy posts while the call it judges is still being admitted, so the client's own entry refuses the re-stamped
    // post first: the scope is held by the call it was handed to until that call's admission has answered.
    const ENTERED = 'gate-scope-refused: a request was not sent: its scope is being sent by another call of this client';
    assert.deepEqual(r, {
      call: 'ok', copy: BORROWED, copyLog: ['permit dispatch', 'handoff POST PublishXml'],
      policyCall: 'ok', restamped: ENTERED, restampedLog: ['permit dispatch', 'handoff POST PublishXml'],
      kept: ['refused', NOT_FORWARDED, 'ok', 'gate-scope-refused: a request was not sent: its scope was already used by another request'],
      keptLog: ['permit dispatch', 'handoff POST PublishXml'],
    });
  });

  // A call's carrier is handed on only by the invocation that minted it, while it forwards: a call started inside that
  // forwarding (its own view, its own ticket) that hands the outer call's carrier to the client is refused, and the outer call
  // leaves once. A door its holder never closes is ended by the run — a turn later, or at once when its scope closes — so
  // nothing stays pending, and the door's later use is a new call.
  test(`claim ownership (${where}): a carrier is handed on only by its own call's invocation — a call started inside it that hands the outer carrier on is refused; an abandoned door is ended by the run`, async () => {
    const ENTRY = Symbol.for('power-platform-skills.model-apps.call-entry');
    const r = {};
    let outer = null;
    const w = world(E, { below: (c) => ({ ...c,
      get: (url, options) => c.get(url, outer || options),
      post: (url, body, options) => {
        if (!('inner' in r)) { outer = options; r.inner = refusal(w.root.dataverse.get(ROWS)); outer = null; }
        return c.post(url, body, options);
      },
    }) });
    r.outer = await refusal(w.root.dataverse.post(ROWS, { name: 'a' }));
    r.inner = await r.inner;
    r.log = w.log.splice(0);
    const door = w.root.dataverse[ENTRY].open('post');
    r.opened = w.run.pending(w.root);
    await ticks(1);
    r.aTurnLater = w.run.pending(w.root);
    r.reused = await refusal(door.send(() => w.root.dataverse.post(ROWS, { name: 'b' })));
    await w.root.withScope(w.run.configurationWrite(), (v) => {
      v.dataverse[ENTRY].open('post');
      const before = w.run.pending(v);
      w.run.cancel(v);
      r.atClose = [before, w.run.pending(v)];
    });
    let drained = false;
    w.run.drain(w.root).then(() => { drained = true; });
    await ticks(2);
    assert.deepEqual([r, w.log, drained], [{
      outer: 'ok', inner: 'gate-scope-refused: a request was not sent: its ticket is not being handed on by its own call', log: ['handoff POST accounts'],
      opened: 1, aTurnLater: 0, reused: 'ok', atClose: [1, 0],
    }, ['handoff POST accounts'], true]);
  });

  // A carrier is handed DOWN, one edge at a time: each layer that passes it on (a view, a front) hands it to the layer below
  // it, and a layer it already passed through cannot take it again. A layer below that hands the carrier back into the view
  // (or the front) it came through is refused there, and the call itself leaves once (controls: the same call with no
  // re-entry).
  test(`claim ownership (${where}): a carrier handed back into a layer it already passed through — the view, or a front below it — is refused there, and the call leaves once (controls: no re-entry)`, async () => {
    const r = {};
    for (const reenter of [true, false]) {
      let again = reenter;
      const w = world(E, { below: (c) => ({ ...c, post: (url, body, options) => {
        if (again) { again = false; r[`view ${reenter}`] = refusal(w.root.dataverse.post(url, body, options)); }
        return c.post(url, body, options);
      } }) });
      const outer = await refusal(w.root.dataverse.post(ROWS, { name: 'a' }));
      r[`view ${reenter}`] = [outer, reenter ? await r[`view ${reenter}`] : 'none', w.log.slice()];
    }
    for (const reenter of [true, false]) {
      let again = reenter;
      let fronted = null;
      const w = world(E, { below: (c, run) => (fronted = run.front({ ...c, post: (url, body, options) => {
        if (again) { again = false; r[`front ${reenter}`] = refusal(fronted.post(url, body, options)); }
        return c.post(url, body, options);
      } })) });
      const outer = await refusal(w.root.dataverse.post(ROWS, { name: 'a' }));
      r[`front ${reenter}`] = [outer, reenter ? await r[`front ${reenter}`] : 'none', w.log.slice()];
    }
    const BACK = (what) => `gate-scope-refused: ${what} was not sent: it carries a ticket its own call did not hand on`;
    assert.deepEqual(r, {
      'view true': ['ok', BACK('a POST'), ['handoff POST accounts']],
      'view false': ['ok', 'none', ['handoff POST accounts']],
      'front true': ['ok', BACK('a request'), ['handoff POST accounts']],
      'front false': ['ok', 'none', ['handoff POST accounts']],
    });
  });

  // The edge a layer arms names the layer that is to take it: the run's client of the role (a front, the checked GET) when its
  // views are given one — reached through an adapter between them, as the SDK's transport is — and its client below a front.
  // Another front of the same run, not visited yet, cannot take it, nor the client past the front; the checked GET takes it
  // before it reads anything of the call's, so nothing it runs (a Proxy's trap on the headers it snapshots) can hand the carrier
  // on — past it to the client, or back into it. The call itself leaves once, through its own layers (controls: no detour).
  test(`claim ownership (${where}): the edge names its receiver — another front of the run, or the client past the front, cannot take the carrier an adapter holds; the checked GET takes it before its options are read (controls: the adapter hands it to its front alone)`, async () => {
    const r = {};
    for (const detour of ['another front', 'past the front', 'none']) {
      let front = null;
      let other = null;
      const passed = [];
      const w = world(E, {
        below: (c, run) => {
          other = run.front({ ...c, post: (u, b, o) => { passed.push('other'); return c.post(u, b, o); } });
          front = run.front({ ...c, post: (u, b, o) => { passed.push('front'); return c.post(u, b, o); } });
          return front;
        },
        derive: (client) => (_c, bind) => ({ via: bind({ get: (u, o) => front.get(u, o), post: (u, b, o) => {
          if (detour === 'another front') r[`${detour}: detour`] = refusal(other.post(u, b, o));
          if (detour === 'past the front') r[`${detour}: detour`] = refusal(client.post(u, b, o));
          return front.post(u, b, o);
        } }, 'dataverse') }),
      });
      r[detour] = [await refusal(w.root.via.post(ROWS, { name: 'a' })), passed, w.log.slice()];
      if (r[`${detour}: detour`]) r[`${detour}: detour`] = await r[`${detour}: detour`];
    }
    for (const detour of ['past the checked GET', 'back into the checked GET', 'none']) {
      let checked = null;
      let carrier = null;
      let once = detour !== 'none';
      const asked = [];
      const policy = { origin: S.ORG, entitySets: ['accounts'], admitCall: () => { asked.push('policy'); } };
      // Its headers' keys are listed when the checked GET snapshots its options: the trap hands the carrier on from there.
      const headers = new Proxy({}, { ownKeys: (t) => {
        if (once) {
          once = false;
          r[`${detour}: detour`] = refusal(detour === 'past the checked GET' ? w.client.get(ROWS, carrier) : checked.get(ROWS, carrier));
        }
        return Reflect.ownKeys(t);
      } });
      const w = world(E, {
        below: (c, run) => (checked = E.ros.createCheckedTransport(c, { makeError, policy, entry: run.entryRefusal }).client),
        derive: () => (_c, bind) => ({ reads: bind({ get: (u, o) => { carrier = o; return checked.get(u, o); } }, 'dataverse') }),
      });
      r[detour === 'none' ? 'checked none' : detour] = [await refusal(w.root.reads.get(ROWS, { headers })), asked, w.log.slice()];
      if (r[`${detour}: detour`]) r[`${detour}: detour`] = await r[`${detour}: detour`];
    }
    const NOT_HANDED = 'gate-scope-refused: a request was not sent: it carries a ticket its own call did not hand on';
    const NOT_FORWARDED = 'gate-scope-refused: a request was not sent: its ticket is not being handed on by its own call';
    const SENT = ['handoff POST accounts'];
    const READ = ['handoff GET accounts'];
    assert.deepEqual(r, {
      'another front': ['ok', ['front'], SENT], 'another front: detour': NOT_HANDED,
      'past the front': ['ok', ['front'], SENT], 'past the front: detour': NOT_FORWARDED,
      none: ['ok', ['front'], SENT],
      'past the checked GET': ['ok', ['policy'], READ], 'past the checked GET: detour': NOT_FORWARDED,
      'back into the checked GET': ['ok', ['policy'], READ], 'back into the checked GET: detour': NOT_HANDED,
      'checked none': ['ok', ['policy'], READ],
    });
  });

  // A front hands the carrier on together with the request it was asked for — the method and the very target its checks read
  // (the checked GET's policy and continuation chain judged that URL) — and the admission below it holds the request it is
  // shown to those facts: an adapter between them that sends another target, or another method, under the call's ticket is
  // refused unsent, so what a front checked is what leaves (controls: an adapter that hands the call on as it was asked).
  test(`claim ownership (${where}): the admission is held to the request its front checked — an adapter below the checked GET that reads another target, or below a front that sends another method, is refused unsent (controls: handed on as asked)`, async () => {
    const OTHER = `${S.API}/contacts`;
    const r = {};
    for (const swap of [true, false]) {
      const asked = [];
      const policy = { origin: S.ORG, entitySets: ['accounts'], admitCall: (_s, req) => { asked.push(`policy ${last(req.url)}`); } };
      const w = world(E, {
        below: (c, run) => E.ros.createCheckedTransport({ ...c, get: (u, o) => c.get(swap ? OTHER : u, o) }, { makeError, policy, entry: run.entryRefusal }).client,
      });
      r[`target ${swap ? 'swapped' : 'kept'}`] = [await refusal(w.root.dataverse.get(ROWS)), asked, w.log.slice()];
      const v = world(E, { below: (c, run) => run.front({ ...c, post: (u, b, o) => (swap ? c.patch(u, b, o) : c.post(u, b, o)) }) });
      r[`method ${swap ? 'swapped' : 'kept'}`] = [await refusal(v.root.dataverse.post(ROWS, { name: 'a' })), v.log.slice()];
    }
    const NOT_CHECKED = 'gate-scope-refused: a request was not sent: it is not the request its front checked';
    assert.deepEqual(r, {
      'target swapped': [`${NOT_CHECKED} (its target)`, ['policy accounts'], []],
      'method swapped': [`${NOT_CHECKED} (its method)`, []],
      'target kept': ['ok', ['policy accounts'], ['handoff GET accounts']],
      'method kept': ['ok', ['handoff POST accounts']],
    });
  });

  // A front takes the target's text once, when it is asked, and forwards that text — never the caller's object — so the
  // target the admission below holds the request to is text no one can change: a URL object changed after the front read
  // it (by an adapter below the front that kept it) leaves as the front read it, and the changed object itself handed on in
  // its place is refused unsent (control: unchanged, it leaves as asked).
  test(`claim ownership (${where}): a front forwards the target's text it read once — a URL object changed below the front leaves as the front read it, and handed on in its place is refused unsent (control: unchanged)`, async () => {
    const r = {};
    for (const how of ['changed', 'changed, handed on itself', 'control: unchanged']) {
      const target = new URL(`${S.API}/accounts`);
      const v = world(E, { below: (c, run) => run.front({ ...c, post: (u, b, o) => {
        if (how !== 'control: unchanged') target.pathname = target.pathname.replace('accounts', 'contacts');
        return c.post(how === 'changed, handed on itself' ? target : u, b, o);
      } }) });
      r[how] = [await refusal(v.root.dataverse.post(target, { name: 'a' })), v.log.slice()];
    }
    assert.deepEqual(r, {
      changed: ['ok', ['handoff POST accounts']],
      'changed, handed on itself': ['gate-scope-refused: a request was not sent: it is not the request its front checked (its target)', []],
      'control: unchanged': ['ok', ['handoff POST accounts']],
    });
  });

  // An entry-checked client — a checked GET bound to the run's entry check, a theme session's client the SDK is made over —
  // refuses a call that holds no claim of the run before it reads anything of it: no policy, no URL port, no socket.
  test(`claim ownership (${where}): a call that reaches an entry-checked client past every view is refused before its policy, its URL port or the socket (control: through a view it is read)`, async () => {
    const asked = [];
    const parse = (u) => { asked.push(`url ${last(u)}`); return nodeUrlFacts(u); };
    // A read policy lists the entity sets its session's continuation chains compare (read-policy.js); this one reads accounts.
    const policy = { origin: S.ORG, entitySets: ['accounts'], admitCall: () => { asked.push('policy'); } };
    const made = {};
    const w = world(E, { parse, derive: (client, run) => {
      made.checked = E.ros.createCheckedTransport(client, { makeError, policy, entry: run.entryRefusal }).client;
      return (c, bind) => ({ reads: bind(made.checked, 'dataverse') });
    } });
    const { root } = w;
    const direct = await refusal(made.checked.get(ROWS));
    const directAsked = asked.splice(0);
    const viewed = await refusal(root.reads.get(ROWS));
    assert.deepEqual([direct, directAsked, viewed, asked, w.log], [
      'gate-scope-refused: a request was not sent: it carries no ticket of this run', [], 'ok', ['policy', 'url accounts'], ['handoff GET accounts']]);

    const log = [];
    const themeAsked = [];
    const session = E.theme.createThemeReadSession({
      socket: socketOf(log, []), makeError, workflowEffectGate: E.workflow.createWorkflowEffectKit(nodeHost).createWorkflowEffectGate({ store: S.emptyEffectStore() }),
      makeClient: (deps) => E.transport.createHttpClient(S.ORG, {
        getToken: () => TOKEN, sleep: async () => {}, random: () => 0, now: () => 0, parseDate: Date.parse, dataverseOrigin,
        url: { parse: (u) => { themeAsked.push(`url ${last(u)}`); return nodeUrlFacts(u); } }, ...deps,
      }),
    });
    const base = await refusal(session.base.get(ROWS));
    assert.deepEqual([base, themeAsked, log], ['gate-scope-refused: a request was not sent: it carries no ticket of this run', [], []]);
  });

  // What the gate checked is what leaves: the URL as the string it admitted, header lists copied and frozen at admission
  // (a caller who changes its list after the call starts changes nothing sent), and a policy's bytes a copy of the body.
  test(`claim ownership (${where}): the gate owns what it checked — a URL object leaves as its string, a caller's header list changed after admission leaves as admitted, a policy's bytes are its own copy`, async () => {
    const w = world(E, { compose: (admit) => E.hooks.composeAdmission({ policies: [(scope, request) => { if (request.body instanceof Uint8Array) request.body.fill(0); }], admission: admit }) });
    const list = ['return=representation', 'odata.include-annotations="*"'];
    const target = new URL(`${S.API}/accounts(${ROW})`);
    const p = w.root.dataverse.patch(target, { name: 'a' }, { headers: { Prefer: list } });
    list[0] = 'changed';
    const bytes = new Uint8Array([1, 2, 3]);
    const out = [await refusal(p), await refusal(w.root.dataverse.patchRaw(`${S.API}/accounts(${ROW})/doc`, bytes))];
    const [patched, raw] = w.seen.map((s) => s.req);
    const prefer = patched.headers.Prefer;
    assert.deepEqual([out, typeof patched.url, patched.url, [...prefer], prefer === list, Object.isFrozen(prefer), [...raw.body], [...bytes]], [
      ['ok', 'ok'], 'string', target.href, ['return=representation', 'odata.include-annotations="*"'], false, true, [1, 2, 3], [1, 2, 3]]);
  });

  // The headers the client derives after admission are a closed list — its signature and its framing — and each is checked
  // against what the gate computes; anything else a wrapper between the client and the fence adds or changes is refused.
  // A caller's own header whose name only changed case is the same header (the theme download's custom headers), and the
  // socket is called as a plain function (its `this` undefined).
  test(`claim ownership (${where}): a derived header is verified, not trusted by name — an Accept list, a Content-Length on a GET, a foreign or malformed Authorization, a changed batch boundary are refused unsent; a recased caller header passes; the socket's this is undefined`, async () => {
    const BATCH = 'multipart/mixed;boundary=batch_1';
    const cases = {
      'accept list': ['get', (h) => ({ ...h, Accept: ['application/json'] })],
      'content-length on a GET': ['get', (h) => ({ ...h, 'Content-Length': '99' })],
      'basic authorization': ['get', (h) => ({ ...h, Authorization: 'Basic dXNlcjpwYXNz' })],
      'malformed bearer': ['get', (h) => ({ ...h, Authorization: 'Bearer a b' })],
      'changed boundary': ['batch', (h) => ({ ...h, 'Content-Type': 'multipart/mixed;boundary=batch_2' })],
      'recased caller header': ['custom', (h) => { const o = {}; for (const [k, v] of Object.entries(h)) o[k === 'X-Custom' ? 'x-CUSTOM' : k] = v; return o; }],
      'control: unchanged': ['batch', (h) => h],
    };
    const r = {};
    for (const [name, [kind, rewrite]] of Object.entries(cases)) {
      // The wrapper's rewrite carries the request's scope (request-scope.js transferRequestScope), as a wrapper must.
      const w = world(E, { above: (req) => E.scope.transferRequestScope(req, { ...req, headers: rewrite(req.headers) }) });
      const sent = kind === 'get' ? w.root.dataverse.get(ROWS)
        : kind === 'custom' ? w.root.dataverse.get(ROWS, { headers: { 'X-Custom': 'kept' } })
          : w.root.dataverse.postRaw(`${S.API}/$batch`, '--batch_1--', { headers: { 'Content-Type': BATCH } });
      const outcome = await refusal(sent);
      r[name] = [outcome.startsWith('gate-scope-refused: ') ? 'refused' : outcome, w.log.length, w.seen.length ? w.seen[0].self : 'none'];
    }
    assert.deepEqual(r, {
      'accept list': ['refused', 0, 'none'],
      'content-length on a GET': ['refused', 0, 'none'],
      'basic authorization': ['refused', 0, 'none'],
      'malformed bearer': ['refused', 0, 'none'],
      'changed boundary': ['refused', 0, 'none'],
      'recased caller header': ['ok', 1, undefined],
      'control: unchanged': ['ok', 1, undefined],
    });
  });

  // What the gate owns of a header is a line of text (or a list of them), checked so at admission; the closed list the
  // client derives is held to what the gate itself knows on every path, whether or not the caller named it: the signature
  // EQUAL to the credential the client was issued for the attempt, the framing equal to the owned body's length, and the
  // client's defaults present. A wrapper's value of another type is refused at the fence however its text reads.
  test(`claim ownership (${where}): every header is owned text, and the derived ones are the gate's own on every path — a non-text value or list item is refused at admission, a foreign well-formed bearer, a caller's own Authorization or Content-Length, a missing default or signature, a value turned into a number are refused unsent (controls: the issued bearer, a byte body's length)`, async () => {
    const strip = (name) => (h) => { const o = { ...h }; delete o[name]; return o; };
    const cases = {
      'number value': [(v) => v.dataverse.get(ROWS, { headers: { 'X-Count': 3 } })],
      'number list item': [(v) => v.dataverse.get(ROWS, { headers: { Prefer: ['odata.maxpagesize=5', 5] } })],
      'object value': [(v) => v.dataverse.get(ROWS, { headers: { 'X-Thing': { toString: () => 'x' } } })],
      'foreign bearer': [(v) => v.dataverse.get(ROWS), (h) => ({ ...h, Authorization: 'Bearer someone-elses-token-0123456789' })],
      'caller authorization': [(v) => v.dataverse.get(ROWS, { headers: { Authorization: 'Bearer someone-elses-token-0123456789' } })],
      'caller content-length': [(v) => v.dataverse.get(ROWS, { headers: { 'Content-Length': '5' } })],
      'caller content-length, wrong for its bytes': [(v) => v.dataverse.patchRaw(`${ROWS}(${ROW})/doc`, new Uint8Array([1, 2, 3]), { headers: { 'Content-Length': '4' } })],
      'no odata-version': [(v) => v.dataverse.get(ROWS), strip('OData-Version')],
      'no accept': [(v) => v.dataverse.get(ROWS), strip('Accept')],
      'no signature': [(v) => v.dataverse.get(ROWS), strip('Authorization')],
      'no framing of bytes': [(v) => v.dataverse.patchRaw(`${ROWS}(${ROW})/doc`, new Uint8Array([1, 2, 3])), strip('Content-Length')],
      'text turned number': [(v) => v.dataverse.get(ROWS, { headers: { 'X-Count': '3' } }), (h) => ({ ...h, 'X-Count': 3 })],
      'control: the issued bearer, named by the caller': [(v) => v.dataverse.get(ROWS, { headers: { Authorization: `Bearer ${TOKEN}` } })],
      'control: a byte body framed by its length': [(v) => v.dataverse.patchRaw(`${ROWS}(${ROW})/doc`, new Uint8Array([1, 2, 3]), { headers: { 'Content-Length': '3' } })],
    };
    const r = {};
    for (const [name, [call, rewrite]] of Object.entries(cases)) {
      const w = world(E, rewrite ? { above: (req) => E.scope.transferRequestScope(req, { ...req, headers: rewrite(req.headers) }) } : {});
      const outcome = await refusal(call(w.root));
      r[name] = [outcome.startsWith('gate-scope-refused: ') ? 'refused' : outcome, w.log.length];
    }
    assert.deepEqual(r, {
      'number value': ['refused', 0],
      'number list item': ['refused', 0],
      'object value': ['refused', 0],
      'foreign bearer': ['refused', 0],
      'caller authorization': ['refused', 0],
      'caller content-length': ['refused', 0],
      'caller content-length, wrong for its bytes': ['refused', 0],
      'no odata-version': ['refused', 0],
      'no accept': ['refused', 0],
      'no signature': ['refused', 0],
      'no framing of bytes': ['refused', 0],
      'text turned number': ['refused', 0],
      'control: the issued bearer, named by the caller': ['ok', 1],
      'control: a byte body framed by its length': ['ok', 1],
    });
  });

  // The mode a request is sent in (the client's bytes mode: a file's content, its answer read as bytes) is the one it was
  // admitted in, owned by the gate: a wrapper above the fence that drops it from a download, or puts it on a read, and
  // writes the Accept that mode would have is refused unsent (controls: a download and a read as the client made them).
  test(`claim ownership (${where}): the mode is the admission's own — bytes mode dropped from a download or added to a read, with the Accept to match, is refused unsent (controls: each as made)`, async () => {
    const DOWNLOAD = `${ROWS}(${ROW})/doc/$value`;
    const moded = (binary, accept) => (req) => {
      const rest = { ...req };
      delete rest.binary;
      return E.scope.transferRequestScope(req, { ...rest, ...(binary ? { binary: true } : {}), headers: { ...req.headers, Accept: accept } });
    };
    const cases = {
      'bytes mode dropped from a download': [DOWNLOAD, moded(false, 'application/json')],
      'bytes mode added to a read': [ROWS, moded(true, '*/*')],
      'control: a download as made': [DOWNLOAD, null],
      'control: a read as made': [ROWS, null],
    };
    const r = {};
    for (const [name, [url, above]] of Object.entries(cases)) {
      const w = world(E, above ? { above } : {});
      const outcome = await refusal(w.root.dataverse.get(url));
      r[name] = [outcome.startsWith('gate-scope-refused: ') ? 'refused' : outcome, w.seen.map((s) => s.req.binary === true)];
    }
    assert.deepEqual(r, {
      'bytes mode dropped from a download': ['refused', []],
      'bytes mode added to a read': ['refused', []],
      'control: a download as made': ['ok', [true]],
      'control: a read as made': ['ok', [false]],
    });
  });

  // The credential a request is held to is the one its client was issued for ITS attempt, and it is spent by that attempt's
  // hand-off: a call held by a wrapper while another call of the connection is issued a fresh token (a 401 refresh) still
  // leaves with its own; it is refused with the other call's, and a second hand-off of one attempt finds no credential left.
  test(`claim ownership (${where}): the credential is the attempt's own — a call held while another is issued a fresh token leaves with its own and is refused with the other's; one attempt hands off once (control: its own, alone)`, async () => {
    const ONE = 'token-one-0123456789abcdefghijklmnopqrstuvwxyz';
    const TWO = 'token-two-0123456789abcdefghijklmnopqrstuvwxyz';
    const signed = (req, token) => E.scope.transferRequestScope(req, { ...req, headers: { ...req.headers, Authorization: `Bearer ${token}` } });
    const overlapped = (swap) => (fenced) => {
      let k = 0;
      let release;
      const held = new Promise((r) => { release = r; });
      return async (req) => {
        const i = k++;
        if (i === 0) { await held; return fenced(swap ? signed(req, TWO) : req); }
        const answer = await fenced(req);
        if (i === 1) return { statusCode: 401, headers: {}, body: '' };
        release();
        return answer;
      };
    };
    const twice = (fenced) => async (req) => { await fenced(req); return fenced(E.scope.transferRequestScope(req, { ...req })); };
    const cases = { 'its own, held': overlapped(false), 'the other call\'s': overlapped(true), 'one attempt, twice': twice, 'control: its own, alone': null };
    const r = {};
    for (const [name, around] of Object.entries(cases)) {
      const w = world(E, { around, getToken: (origin, options) => (options && options.fresh ? TWO : ONE) });
      const calls = name === 'one attempt, twice' || !around ? [w.root.dataverse.get(ROWS)] : [w.root.dataverse.get(ROWS), w.root.dataverse.get(`${ROWS}(${ROW})`)];
      const out = await Promise.all(calls.map(refusal));
      r[name] = [out.map((o) => (o.startsWith('gate-scope-refused: ') ? 'refused' : o)), w.seen.map((s) => s.req.headers.Authorization.slice(7, 16))];
    }
    assert.deepEqual(r, {
      'its own, held': [['ok', 'ok'], ['token-one', 'token-two', 'token-one']],
      'the other call\'s': [['refused', 'ok'], ['token-one', 'token-two']],
      'one attempt, twice': [['refused'], ['token-one']],
      'control: its own, alone': [['ok'], ['token-one']],
    });
  });

  // An attempt keeps the issuance it started with through every pass of its hand-off: a write whose window note awaits is
  // handed to the fence again when the note returns, and if its client re-signed the same call meanwhile (a retry, issued
  // the same token text), that continuation is refused before any further mark or its books — it cannot spend the retry's
  // issuance and leave in its place. The retry leaves, once. Control: the first attempt's note does not wait, so it leaves
  // with its own issuance before the retry, and the retry leaves with the next (equal text) — two sends.
  test(`claim ownership (${where}): a continuation keeps its attempt's own issuance — re-signed with an equal token while its mark awaited, it is refused and the retry leaves once (control: no overlap, each leaves with its own)`, async () => {
    const r = {};
    for (const overlap of [true, false]) {
      let release;
      const noted = new Promise((ok) => { release = ok; });
      let first = null;
      const around = (fenced) => {
        let k = 0;
        return async (req) => {
          if (k++ === 0) {
            first = refusal(fenced(req));
            if (!overlap) await first;
            return { statusCode: 401, headers: {}, body: '' };
          }
          release();
          await first;
          return fenced(req);
        };
      };
      const w = world(E, { around });
      let notes = 0;
      w.run.openAttemptWindow({ noteAttemptDispatch: () => { notes += 1; return overlap && notes === 1 ? noted : undefined; }, noteAttemptNotStarted: () => {}, holdEpoch: (t, e, handOff) => handOff() }, 'w1', 1);
      if (!overlap) release();
      const out = await refusal(w.root.dataverse.patch(`${ROWS}(${ROW})`, { name: 'A' }));
      const word = (o) => (o.startsWith('gate-scope-refused: ') ? 'refused' : o);
      r[overlap ? 'overlapping' : 'control: one after the other'] = [word(await first), word(out), handoffs(w.log).length];
    }
    assert.deepEqual(r, {
      overlapping: ['refused', 'ok', 1],
      'control: one after the other': ['ok', 'ok', 2],
    });
  });

  // The direct fence checks a request before its callbacks (the run's workflow recheck, which reads the effect store, here)
  // and books it after them: the credential, the not-handed and the sent-once facts are checked AGAIN in the step that books,
  // so a hand-off re-entered from a callback in that interval — of the same request, or of a copy of it — cannot leave beside
  // the outer one: one leaves, and the attempt's credential is spent once (control: no re-entry, one write leaves). Nor is
  // the outer one marked after the inner one left: its credential is compared before every mark it starts, so a window
  // counting its marks is marked once, for the one hand-off.
  test(`claim ownership (${where}): a hand-off re-entered from a callback between the fence's check and its books — the same request or a copy — leaves once and is marked once; the other is refused (control: no re-entry)`, async () => {
    const r = {};
    for (const how of ['the same request', 'a copy of it', 'control: none']) {
      let fenced = null;
      let held = null;
      let inner = null;
      let entered = false;
      const around = (f) => { fenced = f; return (req) => { held = req; return f(req); }; };
      const empty = S.emptyEffectStore();
      const store = { snapshot: () => {
        if (how !== 'control: none' && held && !entered) {
          entered = true;
          const again = how === 'the same request' ? held : E.scope.transferRequestScope(held, { ...held });
          // Re-entered synchronously, inside the outer hand-off's recheck: the interval between its check and its books.
          try { inner = refusal(fenced(again)); } catch (e) { inner = Promise.resolve(`${e.code}: ${e.message}`); }
        }
        return empty.snapshot();
      } };
      const w = world(E, { around, store });
      let marks = 0;
      w.run.openAttemptWindow({ noteAttemptDispatch: () => { marks += 1; }, noteAttemptNotStarted: () => {}, holdEpoch: (t, e, handOff) => handOff() }, 'w1', 1);
      const outer = await refusal(w.root.dataverse.patch(`${ROWS}(${ROW})`, { name: 'A' }));
      const innerOut = inner ? await inner : null;
      const word = (o) => (o === null ? null : o.startsWith('gate-scope-refused: ') ? 'refused' : o);
      r[how] = [handoffs(w.log), [word(outer), word(innerOut)].sort(), marks];
    }
    assert.deepEqual(r, {
      'the same request': [['handoff PATCH accounts(' + ROW + ')'], ['ok', 'refused'], 1],
      'a copy of it': [['handoff PATCH accounts(' + ROW + ')'], ['ok', 'refused'], 1],
      'control: none': [['handoff PATCH accounts(' + ROW + ')'], [null, 'ok'], 1],
    });
  });

  // Every mark a hand-off starts is preceded by the comparison of its credential, not only the first: with two windows open,
  // a copy of the write re-entered from the first window's note leaves (marked on both windows, its books spending the
  // credential) before the outer one reaches the second window — which then marks nothing for the outer hand-off, and it
  // is refused. Control: no re-entry, each window is marked once.
  test(`claim ownership (${where}): the credential is compared before every mark — a copy re-entered from the first window's note leaves, and the outer hand-off marks no later window (control: no re-entry, one mark each)`, async () => {
    const r = {};
    for (const how of ['re-entered', 'control: none']) {
      let fenced = null;
      let held = null;
      let inner = null;
      let entered = false;
      const around = (f) => { fenced = f; return (req) => { held = req; return f(req); }; };
      const w = world(E, { around });
      const marks = { w1: 0, w2: 0 };
      const windowStore = (name) => ({
        noteAttemptDispatch: () => {
          marks[name] += 1;
          if (how === 're-entered' && name === 'w1' && !entered) {
            entered = true;
            inner = refusal(fenced(E.scope.transferRequestScope(held, { ...held })));
          }
        },
        noteAttemptNotStarted: () => {},
        holdEpoch: (t, e, handOff) => handOff(),
      });
      w.run.openAttemptWindow(windowStore('w1'), 'w1', 1);
      w.run.openAttemptWindow(windowStore('w2'), 'w2', 1);
      const outer = await refusal(w.root.dataverse.patch(`${ROWS}(${ROW})`, { name: 'A' }));
      const innerOut = inner ? await inner : null;
      const word = (o) => (o === null ? null : o.startsWith('gate-scope-refused: ') ? 'refused' : o);
      r[how] = [handoffs(w.log).length, word(outer), word(innerOut), marks];
    }
    assert.deepEqual(r, {
      're-entered': [1, 'refused', 'ok', { w1: 2, w2: 1 }],
      'control: none': [1, 'ok', null, { w1: 1, w2: 1 }],
    });
  });

  // The call's admission is bound to the invocation of the client its layer handed the carrier to — the first to enter it —
  // never to whichever invocation reaches the admission first. A second invocation of the same client with identical facts,
  // re-entered from inside the first (its URL port) before the first is admitted, is refused, and the call's own invocation
  // is the one admitted: its caller is answered by the request that left, and the call is pending until it settles.
  // Control: no re-entry, the one invocation is admitted.
  test(`claim ownership (${where}): a same-client re-entry with identical facts does not take the call's admission — the invocation the carrier was handed to is admitted, the re-entered one refused (control: no re-entry)`, async () => {
    const r = {};
    // 're-entered from its headers': the caller's headers are an accessor (read once, by the admission) that re-enters the
    // client with the carrier while the call is being admitted; 're-entered from a policy': a composed policy does so while
    // it judges the call, before the admission spends the ticket.
    for (const how of ['re-entered', 're-entered GET', 're-entered from its headers', 're-entered from a policy', 'control: none']) {
      const verb = how.endsWith('GET') ? 'get' : 'post';
      const late = how === 're-entered from its headers' || how === 're-entered from a policy';
      const send = (c, options) => (verb === 'get' ? c.get(ROWS, options) : c.post(ROWS, { name: 'a' }, options));
      let client = null;
      let carrier = null;
      let entered = false;
      let inner = null;
      // The reply is held, so what is pending is read while the request that left is in flight.
      const reply = S.deferred();
      const reenter = () => {
        if (entered || !carrier) return;
        entered = true;
        inner = refusal(send(client, carrier));
      };
      const withHeaders = (options) => {
        if (how !== 're-entered from its headers') return options;
        const headers = options.headers || {};
        Object.defineProperty(options, 'headers', { configurable: true, enumerable: true, get() { reenter(); return headers; } });
        return options;
      };
      const w = world(E, {
        below: (c) => { client = c; return { ...c, get: (url, options) => { carrier = options; return c.get(url, withHeaders(options)); }, post: (url, body, options) => { carrier = options; return c.post(url, body, withHeaders(options)); } }; },
        compose: how === 're-entered from a policy' ? (admit) => E.hooks.composeAdmission({ policies: [() => { reenter(); }], admission: admit }) : null,
        parse: (url) => {
          if (how !== 'control: none' && !late && carrier && !entered) {
            entered = true;
            inner = refusal(send(client, carrier));
          }
          return nodeUrlFacts(url);
        },
        around: (fenced) => (req) => { const res = fenced(req); return reply.promise.then(() => res); },
      });
      const outer = refusal(send(w.root.dataverse));
      await ticks(3);
      const inFlight = [handoffs(w.log).length, w.run.pending(w.root)];
      reply.resolve();
      const out = await outer;
      const innerOut = inner ? await inner : null;
      const word = (o) => (o === null ? null : o.startsWith('gate-scope-refused: ') ? 'refused' : o);
      r[how] = [inFlight, word(out), word(innerOut), w.run.pending(w.root)];
    }
    assert.deepEqual(r, {
      're-entered': [[1, 1], 'ok', 'refused', 0],
      're-entered GET': [[1, 1], 'ok', 'refused', 0],
      're-entered from its headers': [[1, 1], 'ok', 'refused', 0],
      're-entered from a policy': [[1, 1], 'ok', 'refused', 0],
      'control: none': [[1, 1], 'ok', null, 0],
    });
  });

  // A body of bytes is sent in the client's bytes mode and no other (http-client.js `call`: a body of bytes only with
  // `ctl.bytes`), so an admission that shows the gate bytes in a mode that is false or absent is contradictory, and refused AT
  // ADMISSION — not admitted and then held, at the hand-off, to a framing no client of the gate sends (controls: the bytes in
  // their mode, and a text body with no mode).
  test(`claim ownership (${where}): a byte body admitted with a false or absent bytes mode is refused at admission, nothing reserved or sent (controls: bytes in bytes mode; text with no mode)`, async () => {
    const DOC = `${ROWS}(${ROW})/doc`;
    const moded = (mode) => (admit) => (scope, facts, options) => {
      const rest = { ...facts };
      delete rest.binary;
      return admit(scope, mode === 'absent' ? rest : mode === 'kept' ? facts : { ...rest, binary: false }, options);
    };
    const cases = {
      'bytes, mode false': [(v) => v.dataverse.patchRaw(DOC, new Uint8Array([1, 2, 3])), moded('false')],
      'bytes, mode absent': [(v) => v.dataverse.patchRaw(DOC, new Uint8Array([1, 2, 3])), moded('absent')],
      'control: bytes in bytes mode': [(v) => v.dataverse.patchRaw(DOC, new Uint8Array([1, 2, 3])), moded('kept')],
      'control: text, no mode': [(v) => v.dataverse.patch(`${ROWS}(${ROW})`, { name: 'A' }), moded('absent')],
    };
    const r = {};
    for (const [name, [call, compose]] of Object.entries(cases)) {
      const w = world(E, { compose });
      const outcome = await refusal(call(w.root));
      r[name] = [outcome.replace(/^gate-scope-refused: /, ''), w.log.length, w.run.pending(w.root)];
    }
    const AT_ADMISSION = 'a request was not sent: its body is bytes, and it was not admitted in the bytes mode a body of bytes is sent in';
    assert.deepEqual(r, {
      'bytes, mode false': [AT_ADMISSION, 0, 0],
      'bytes, mode absent': [AT_ADMISSION, 0, 0],
      'control: bytes in bytes mode': ['ok', 1, 0],
      'control: text, no mode': ['ok', 1, 0],
    });
  });
}

// A header's list is owned the moment it is read: ONE dense copy, each index read once into a fresh plain list, and that copy
// is what is checked as text and what is kept (request-snapshot.js canonicalHeaders). Checking the caller's list and copying
// it separately let the two disagree — a hole skipped by the check and stored as undefined, an item that reads as text for
// the check and as a number for the copy, a list (a Proxy, a subclass) that answers its own `every`.
test('claim ownership (node): a header list is checked as the copy that is kept — a hole, an item that changes between reads, a Proxy list, a subclass with its own every', () => {
  const { canonicalHeaders } = require('../../../../../../plugins/model-apps/engine/gates/request-snapshot.js');
  const fail = (why) => Object.assign(new Error(why), { code: 'gate-scope-refused' });
  const own = (value) => {
    try {
      const out = canonicalHeaders({ Prefer: value }, fail).Prefer;
      return [out, Object.isFrozen(out), Object.getPrototypeOf(out) === Array.prototype];
    } catch (e) { return e.message; }
  };
  let reads = 0;
  const flipping = ['odata.maxpagesize=5'];
  Object.defineProperty(flipping, 0, { get() { reads += 1; return reads === 1 ? 'odata.maxpagesize=5' : 5; } });
  const traps = [];
  const proxied = new Proxy(['odata.maxpagesize=5', 'return=minimal'], {
    get(target, key, receiver) { traps.push(typeof key === 'symbol' ? key.toString() : key); return Reflect.get(target, key, receiver); },
  });
  class Lenient extends Array { every() { return true; } }
  const lenient = Lenient.from(['odata.maxpagesize=5', 5]);
  // eslint-disable-next-line no-sparse-arrays
  const r = { hole: own(['odata.maxpagesize=5', , 'return=minimal']), flipping: own(flipping), proxied: own(proxied), lenient: own(lenient) };
  assert.deepEqual([r, reads, traps], [{
    hole: 'its prefer has an item that is not text',
    flipping: [['odata.maxpagesize=5'], true, true],
    proxied: [['odata.maxpagesize=5', 'return=minimal'], true, true],
    lenient: 'its prefer has an item that is not text',
  }, 1, ['length', '0', '1']]);
});

// The compat SDK's own entries (engine/transport/sdk-facade.js createDataverseShim) assemble a request — its solution
// header from the caller's options (its getter read twice), its same-origin check through the URL port (the link, then the
// instance) — before they reach the view: each opens
// its call at the view's entry first, so the call is claimed (pending) while that code runs. The vendored SDK, real.
test('claim ownership (node): the SDK\'s own entries hold the call\'s claim while they assemble it — the solution header\'s getter and the URL port of a followed link run with the call pending; each request leaves once', async () => {
  const SDK_NODE = require('../../../../../../plugins/model-apps/scripts/vendor/cds-maker-sdk.node.cjs');
  const SDK_CORE = require('../../../../../../plugins/model-apps/scripts/vendor/cds-maker-sdk.core.cjs');
  const { createMakerSdkFactory } = require('../../../../../../plugins/model-apps/engine/transport/sdk-facade.js');
  const dir = makeTempDir('claim-ownership-');
  try {
    const pending = [];
    let w = null;
    let one = null;
    const note = (what) => pending.push(`${what} ${w && w.root ? w.run.pending(w.root) : 'unbound'}`);
    w = world(loaded, { derive: (client) => {
      one = createMakerSdkFactory(SDK_CORE, { sleep: async () => {}, parseUrl: (text) => { note('parse'); return new URL(text); } })({
        workspaceStorage: SDK_NODE.createNodeWorkspaceStorage(path.join(dir, 'ws')), instanceUrl: S.ORG, httpClient: client, solutionUniqueName: 'contoso', callEntryOf,
      });
      return (c, bind) => ({ sdk: one.withTransport((t) => bind(t, 'dataverse')) });
    } });
    const { root } = w;
    const out = [
      await refusal(root.sdk.dataverse.post('/accounts', { name: 'a' }, { get headers() { note('header'); return { Prefer: 'return=minimal' }; } })),
      await refusal(root.sdk.dataverse.getAbsolute(`${S.API}/accounts?$skiptoken=2`)),
    ];
    const solution = w.seen[0].req.headers['MSCRM.SolutionUniqueName'];
    assert.deepEqual([out, pending, w.log, solution, w.run.pending(root)], [
      ['ok', 'ok'], ['header 1', 'header 1', 'parse 1', 'parse 1'], ['handoff POST accounts', 'handoff GET accounts'], 'contoso', 0]);
    one.dispose();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// An SDK whose client holds no call of its own to give — made unbound over an entry-checked client (the session root's checked
// GET, a front), or over a view whose scope has closed — is refused at its own entry, before it reads anything of the call's:
// no URL port for a followed link, no solution header, no socket; nothing is left pending.
test('claim ownership (node): an SDK over an entry-checked client, or over a closed view, refuses each call at its entry — no URL port, no header getter, nothing sent (control: an open view sends)', async () => {
  const SDK_NODE = require('../../../../../../plugins/model-apps/scripts/vendor/cds-maker-sdk.node.cjs');
  const SDK_CORE = require('../../../../../../plugins/model-apps/scripts/vendor/cds-maker-sdk.core.cjs');
  const { createMakerSdkFactory } = require('../../../../../../plugins/model-apps/engine/transport/sdk-facade.js');
  const dir = makeTempDir('claim-entry-');
  try {
    const asked = [];
    const made = [];
    const sdkOver = (httpClient) => {
      const sdk = createMakerSdkFactory(SDK_CORE, { sleep: async () => {}, parseUrl: (text) => { asked.push('parse'); return new URL(text); } })({
        workspaceStorage: SDK_NODE.createNodeWorkspaceStorage(path.join(dir, `ws${made.length}`)), instanceUrl: S.ORG, httpClient, solutionUniqueName: 'contoso', callEntryOf,
      });
      made.push(sdk);
      return sdk;
    };
    // A read policy lists the entity sets its session's continuation chains compare (read-policy.js); this one reads accounts.
    const policy = { origin: S.ORG, entitySets: ['accounts'], admitCall: () => { asked.push('policy'); } };
    const sdks = {};
    const w = world(loaded, { derive: (client, run) => {
      sdks.checked = sdkOver(loaded.ros.createCheckedTransport(client, { makeError, policy, entry: run.entryRefusal }).client);
      sdks.front = sdkOver(run.front(client));
      const viewed = sdkOver(client);
      return (c, bind) => ({ sdk: viewed.withTransport((t) => bind(t, 'dataverse')) });
    } });
    let closed = null;
    await w.root.withScope(w.run.configurationWrite(), (view) => { closed = view; });
    sdks.closed = closed.sdk;
    const options = () => ({ get headers() { asked.push('header'); return {}; } });
    const r = {};
    for (const [name, sdk] of Object.entries(sdks)) {
      for (const [verb, call] of [
        ['getAbsolute', () => sdk.dataverse.getAbsolute(`${S.API}/accounts?$skiptoken=2`, options())],
        ['post', () => sdk.dataverse.post('/accounts', { name: 'a' }, options())],
      ]) {
        const out = await refusal(call());
        r[`${name} ${verb}`] = [out.replace(/^CONNECTION_ERROR: Transport failure reaching \S+: /, ''), asked.splice(0), w.run.pending(w.root)];
      }
    }
    const control = await refusal(w.root.sdk.dataverse.getAbsolute(`${S.API}/accounts?$skiptoken=2`));
    const NO_TICKET = 'a request was not sent: it carries no ticket of this run';
    assert.deepEqual([r, control, asked, w.log], [{
      'checked getAbsolute': [NO_TICKET, [], 0], 'checked post': ['This operation only reads: a POST request was refused before it was sent.', [], 0],
      'front getAbsolute': [NO_TICKET, [], 0], 'front post': [NO_TICKET, [], 0],
      'closed getAbsolute': ['a GET was not sent: its scope is closed', [], 0], 'closed post': ['a POST was not sent: its scope is closed', [], 0],
    }, 'ok', ['parse', 'parse'], ['handoff GET accounts']]);
    for (const sdk of made) sdk.dispose();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
