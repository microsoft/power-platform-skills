'use strict'; // @test area=gates layer=unit kind=behaviour
// The explicit theme read facet (`themeRead`, engine/gates/gate-run.js over engine/gates/theme-read.js) driving the
// engine's own HTTP client, loaded normally and inside a bare V8 context (no AsyncLocalStorage, no URL): its scope is the
// ticket a request was admitted with, never the SDK object it went through. The pairs against the ambient guard
// (scripts/host/app-theme-reads.js) are scripts/tests/gates/gate-pairs-theme.test.js; this file holds what the explicit side alone
// must do, the sequences that broke an earlier design built on marks and object identity among them.

const { PLUGIN_ROOT } = require('../../scripts/tests/helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { loadBare } = require('./helpers/bare-vm.js');
const { nodeUrlFacts } = require('./helpers/node-url-facts.js');
const { dataverseOrigin } = require('../../../../../plugins/model-apps/scripts/host/dataverse-origin.js');
const S = require('../../scripts/tests/helpers/request-scope-scenarios.js');

const ENTRIES = {
  run: 'gates/gate-run.js',
  theme: 'gates/theme-read.js',
  lineage: 'context/scope-lineage.js',
  scope: 'context/request-scope.js',
  workflow: 'context/workflow-effect-gate.js',
  transport: 'transport/http-client.js',
  policy: 'transport/read-policy.js',
  hooks: 'transport/send-hooks.js',
};
const loaded = Object.fromEntries(Object.entries(ENTRIES).map(([k, rel]) => [k, require(`../../../../../plugins/model-apps/engine/${rel}`)]));
const bare = loadBare(ENTRIES);

const nodeHost = {
  sha256Hex: (text) => crypto.createHash('sha256').update(text, 'utf8').digest('hex'),
  newToken: () => crypto.randomUUID(),
  decodeText: (raw) => (typeof raw === 'string' ? raw : raw ? Buffer.from(raw).toString('utf8') : ''),
  pathnameOf: (url) => { try { return new URL(url, S.ORG).pathname; } catch { return null; } },
};
const APP = '11111111-1111-4111-8111-111111111111';
const PUB = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const READ = `${S.API}/publishers?$select=publisherid&$filter=${encodeURIComponent("customizationprefix eq 'x'")}`;
const pageLink = (n) => `${S.API}/publishers?$select=publisherid&$skiptoken=${n}`;
const pathOf = (url) => { const u = new URL(url); return `${u.pathname.replace(/^\/api\/data\/v9\.2\//, '')}${u.search.includes('skiptoken') ? `#${u.searchParams.get('$skiptoken')}` : ''}`; };
const turn = () => new Promise((r) => setImmediate(r));

// A socket that answers each publisher page from `pages(n)` (n = 1 for the first read, else its skiptoken): a body object,
// sent as JSON with status 200, or `{ status }`. Every other request answers 204. `wait(req)` may hold an answer.
function themeSocket(pages = () => ({ value: [] }), { wait = null } = {}) {
  const handoffs = [];
  const request = async (req) => {
    handoffs.push(`${req.method} ${pathOf(req.url)}`);
    if (wait) await wait(req); else await turn();
    if (req.method !== 'GET' || !/\/publishers\?/.test(req.url)) return { statusCode: 204, headers: {}, body: '' };
    const token = new URL(req.url).searchParams.get('$skiptoken');
    const page = pages(token === null ? 1 : Number(token));
    if (page && page.status) return { statusCode: page.status, headers: {}, body: '' };
    return { statusCode: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify(page) };
  };
  return { request, handoffs };
}
const rows = (from, n) => Array.from({ length: n }, (_, i) => ({ publisherid: PUB(from + i) }));

// One run with a Dataverse client that judges theme reads (or does not: `themeReads: false`), fenced under `socket`;
// `compose(admit)` makes the client's `admitScope` from the gate run's own admission (the admission alone when absent);
// `gate(g)` may wrap the workflow effect gate the connection is made with, `host` override the client's host, `wrap(client)`
// stand between the views and the client, `derive` derive the other views (the run's `views({ derive })`), and
// `declare(client, run, clientOf)` answer the clients the root view declares (`clientOf(role)` makes another fenced client).
function world(E, { socket = themeSocket(), themeReads = true, compose = null, gate = (g) => g, host = {}, wrap = (c) => c, derive = null, declare = (c) => ({ dataverse: c }) } = {}) {
  const run = E.run.createGateRun();
  const kit = E.workflow.createWorkflowEffectKit(nodeHost);
  const connection = run.connection('dataverse');
  const request = connection.fence(socket.request);
  const deps = connection.decisions({ workflowEffectGate: gate(kit.createWorkflowEffectGate({ store: S.emptyEffectStore() }), run), themeReads });
  const base = {
    getToken: () => 'test-token-0123456789abcdefghijklmnopqrstuvwxyz', sleep: async () => {}, random: () => 0, now: () => 0,
    url: { parse: nodeUrlFacts }, parseDate: Date.parse, dataverseOrigin,
  };
  const client = E.transport.createHttpClient(S.ORG, { ...base, request, ...deps, ...(compose ? { admitScope: compose(deps.admitScope) } : {}), ...host });
  const clientOf = (role) => {
    const c = run.connection(role);
    return E.transport.createHttpClient(S.ORG, { ...base, request: c.fence(socket.request), ...c.decisions({ workflowEffectGate: kit.createWorkflowEffectGate({ store: S.emptyEffectStore() }) }) });
  };
  const root = run.views({ clients: declare(wrap(client), run, clientOf), derive });
  return { run, root, client, socket };
}
// `p` may be a promise or a function that makes one (a refusal thrown before any promise exists reads the same).
const outcome = async (p) => { try { const v = await (typeof p === 'function' ? p() : p); return v && v.body && Array.isArray(v.body.value) ? `rows ${v.body.value.length}${v.body['@odata.nextLink'] ? ' +link' : ''}` : 'ok'; } catch (e) { return `${e.code}: ${e.message}`; } };
// The latched failure copied into this realm (the bare engine's objects have that context's prototypes).
const counters = (t) => ({ writes: t.writes, reads: t.reads, incomplete: t.incomplete && { ...t.incomplete } });
const WRITES = [['post', `${S.API}/accounts`, {}], ['patch', `${S.API}/accounts(1)`, {}], ['put', `${S.API}/accounts(1)/name`, { value: 'a' }],
  ['delete', `${S.API}/accounts(1)`], ['postRaw', `${S.API}/$batch`, '--b--'], ['patchRaw', `${S.API}/files(1)/filecontent`, Uint8Array.from([1])]];
const writeAll = (view) => Promise.all(WRITES.map(([m, url, body]) => (body === undefined ? view.dataverse[m](url) : view.dataverse[m](url, body))));

test('theme read rules: formParam reads a query exactly as URLSearchParams.get does, without the host\'s URL', () => {
  const { formParam } = bare.exports.theme;
  const corpus = ['', '?', '?$select=a,b', '?$select=a%2Cb&$filter=x%20eq%201', '?a=1&&$select=+x+', '?$select', '?$select=', '?$select=1&$select=2',
    '?%24select=enc', '?$select=%zz%4', '?$select=%E2%82%AC', '?$select=%C3', '?$select=%EF%BB%BFbom', '?$select=a=b=c', '?x=%24select&$select=y',
    "?$filter=name%20eq%20'a''b'", '?$select=%F0%9F%98%80', '?$select=%ED%A0%80', '?$SELECT=case'];
  for (const search of corpus) {
    for (const name of ['$select', '$filter']) assert.equal(formParam(search, name), new URLSearchParams(search).get(name), `${search} ${name}`);
  }
});

for (const [where, E] of [['node', loaded], ['bare vm', bare.exports]]) {
  const REFUSED = E.lineage.SCOPE_REFUSED;

  test(`theme read facet (${where}): a judged collection is read to its end through the scope, every page a request the fence handed off, and the caller given one page`, async () => {
    const socket = themeSocket((n) => (n < 3 ? { value: rows(n * 10, 2), '@odata.nextLink': pageLink(n + 1) } : { value: rows(30, 1) }));
    const w = world(E, { socket });
    let seen;
    const answer = await w.root.withScope(w.run.themeRead({ appId: APP.toUpperCase() }), async (child) => {
      const res = await child.dataverse.get(READ);
      seen = { appId: child.themeRead.appId, ...counters(child.themeRead), pending: w.run.pending('themeRead') };
      return res;
    });
    assert.equal(await outcome(Promise.resolve(answer)), 'rows 5');
    assert.deepEqual(seen, { appId: APP, writes: 0, reads: 1, incomplete: null, pending: 0 });
    assert.deepEqual(w.socket.handoffs, ['GET publishers', 'GET publishers#2', 'GET publishers#3']);
    // Outside every theme scope (the root), the same read is the client's own: its first page, its link, nothing counted.
    assert.equal(await outcome(w.root.dataverse.get(READ)), 'rows 2 +link');
  });

  test(`theme read facet (${where}): a page that cannot be placed fails the read, is latched first-only on the scope, and is the scope's to report — not a failure of the run`, async () => {
    const cases = {
      cap: (n) => ({ value: rows(n, 1), '@odata.nextLink': pageLink(n + 1) }),
      cycle: (n) => ({ value: rows(n, 1), '@odata.nextLink': pageLink(n === 1 ? 2 : 2) }),
      offOrigin: () => ({ value: [], '@odata.nextLink': 'https://other.crm.dynamics.com/api/data/v9.2/publishers?$skiptoken=2' }),
      offRoot: () => ({ value: [], '@odata.nextLink': `${S.ORG}/api/data/v9.1/publishers?$skiptoken=2` }),
      moreNoLink: () => ({ value: [], '@Microsoft.Dynamics.CRM.morerecords': true }),
      malformed: () => ({ value: [], '@odata.nextLink': 7 }),
      noRows: (n) => (n === 1 ? { value: [], '@odata.nextLink': pageLink(2) } : { rows: [] }),
      laterFails: (n) => (n === 1 ? { value: [], '@odata.nextLink': pageLink(2) } : { status: 404 }),
      badRow: () => ({ value: [{ publisherid: 'nope' }] }),
    };
    const got = {};
    for (const [name, pages] of Object.entries(cases)) {
      const w = world(E, { socket: themeSocket(pages) });
      got[name] = await w.root.withScope(w.run.themeRead({ appId: APP }), async (child) => {
        const first = await outcome(child.dataverse.get(READ));
        // A second failing read does not replace the first one latched.
        await outcome(child.dataverse.get(`${S.API}/RetrieveSetting(SettingName='CustomThemeDefinition')`));
        return { first, ...counters(child.themeRead), handoffs: w.socket.handoffs.length, runFailure: w.run.failure() };
      });
    }
    const incomplete = (reason) => `APP_THEME_READ_INCOMPLETE: app.theme: the publisher lookup read ${reason}; nothing is concluded from it, so the app theme's state is unknown.`;
    // The second read is judged (and counted) too, but the latch keeps the first failure.
    const expect = (reason, handoffs) => ({ first: incomplete(reason), writes: 0, reads: 2, incomplete: { operation: 'publisher lookup' }, handoffs, runFailure: null });
    assert.deepEqual(got, {
      cap: expect('needed more than 40 pages', 41),
      cycle: expect('answered a continuation link it had already given (a cycle)', 3),
      offOrigin: expect('answered a continuation link off this environment\'s API', 2),
      offRoot: expect('answered a continuation link off this environment\'s API', 2),
      moreNoLink: expect('said more rows exist but gave no link to them', 2),
      malformed: expect('answered a malformed continuation link', 2),
      noRows: expect('answered a page with no list of rows', 3),
      laterFails: expect('failed on a later page', 3),
      badRow: expect('answered a publisher with no id', 2),
    });
  });

  test(`theme read facet (${where}): the first required read that failed is latched for the scope, whatever is read after it; a web resource lookup is not; a scope closed before its seal is`, async () => {
    let mode = 'ok';
    const handoffs = [];
    const socket = {
      handoffs,
      request: async (req) => {
        handoffs.push(`${req.method} ${pathOf(req.url)}`);
        await turn();
        if (mode === 'reset') return { error: 'read ECONNRESET', code: 'ECONNRESET' };
        if (mode === 'status') return { statusCode: 404, headers: {}, body: '' };
        if (mode === 'rejected') throw Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' });
        if (mode === 'cancelled') throw Object.assign(new Error('The operation was aborted'), { name: 'AbortError', code: 'ABORT_ERR' });
        return { statusCode: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify(/RetrieveSetting/.test(req.url) ? { SettingDetail: { Value: '', DataType: 1 } } : { value: [] }) };
      },
    };
    const LOGO = `${S.API}/webresourceset?$select=webresourceid,name,webresourcetype&$filter=${encodeURIComponent("name eq 'a'")}`;
    const SETTING = `${S.API}/RetrieveSetting(SettingName='CustomThemeDefinition')`;
    const w = world(E, { socket });
    const seen = [];
    await w.root.withScope(w.run.themeRead({ appId: APP }), async (child) => {
      const step = async (label, how, url) => {
        mode = how;
        await outcome(child.dataverse.get(url));
        const u = child.themeRead.failedRead;
        seen.push([label, u && { operation: u.operation, failure: u.failure, count: u.count }]);
      };
      await step('logo reset', 'reset', LOGO);
      await step('logo cancelled', 'cancelled', LOGO);
      await step('publisher reset', 'reset', READ);
      await step('publisher 404 (still the first failure)', 'status', READ);
      await step('publisher answered (not a recovery)', 'ok', READ);
      await step('publisher 404', 'status', READ);
      await step('setting rejected', 'rejected', SETTING);
      await step('publisher answered again', 'ok', READ);
      await step('setting cancelled', 'cancelled', SETTING);
      await step('setting answered', 'ok', SETTING);
    });
    const failed = (operation, failure, count) => ({ operation, failure, count });
    const first = (count) => failed('publisher lookup', 'got no complete answer', count);
    assert.deepEqual(seen, [
      ['logo reset', null],
      ['logo cancelled', null],
      ['publisher reset', first(1)],
      ['publisher 404 (still the first failure)', first(2)],
      ['publisher answered (not a recovery)', first(2)],
      ['publisher 404', first(3)],
      ['setting rejected', first(4)],
      ['publisher answered again', first(4)],
      ['setting cancelled', first(5)],
      ['setting answered', first(5)],
    ]);
    assert.equal(handoffs.filter((h) => h === 'GET publishers').length, 6 + 1 + 1 + 1 + 1, 'a reset is sent again by the client; the rest once');

    // Closed before its seal — the run cancelled, or a new attempt begun — after every read it made was answered: no required
    // read settled failed, so it holds nothing, as when sealed while open. (Control: the last row.)
    const closedBefore = async (close) => {
      const v = world(E);
      let sealed;
      await v.root.withScope(v.run.themeRead({ appId: APP }), async (child) => {
        await outcome(child.dataverse.get(READ));
        close(v.run);
        sealed = await v.run.seal(child, () => { const u = child.themeRead.failedRead; return u && { operation: u.operation, failure: u.failure, count: u.count }; });
      }).catch(() => {});
      return sealed;
    };
    assert.equal(await closedBefore((run) => run.cancel()), null);
    assert.equal(await closedBefore((run) => run.newAttempt()), null);
    assert.equal(await closedBefore(() => {}), null);

    // A read refused while it was admitted (two Accept headers, read after its ticket was spent) was called, so it failed and
    // is latched, though nothing was sent; so is a read made after the run was cancelled under the scope, its rejection caught.
    const latchedBy = async (before, options) => {
      const v = world(E, { socket });
      handoffs.length = 0;
      mode = 'ok';
      let sealed;
      await v.root.withScope(v.run.themeRead({ appId: APP }), async (child) => {
        before(v.run);
        await outcome(child.dataverse.get(READ, options));
        sealed = await v.run.seal(child, () => { const u = child.themeRead.failedRead; return u && { operation: u.operation, failure: u.failure, count: u.count }; });
      }).catch(() => {});
      return [sealed, handoffs.length];
    };
    assert.deepEqual(await latchedBy(() => {}, { headers: { Accept: 'application/json', accept: 'application/xml' } }), [first(1), 0]);
    assert.deepEqual(await latchedBy((run) => run.cancel()), [first(1), 0], 'a read attempted after the cancel failed at the view, unsent');
  });

  // A required read the view refuses before the facet's failure hook — options stamped by a root GET, reused inside the
  // capture; a read made after the scope closed — was still a logical read that failed, with nothing sent: it latches its own
  // scope (refusedAtView), counted once. A read refused that way outside a theme scope latches nothing.
  test(`theme read facet (${where}): a required read the view refuses before it is sent latches its own scope, counted once`, async () => {
    const lifted = [];
    const wrap = (client) => new Proxy(client, { get: (t, k) => (typeof t[k] === 'function' ? (...args) => { lifted.push(args[E.lineage.OPTIONS_AT[k]]); return t[k](...args); } : t[k]) });
    const seal = (run, child) => run.seal(child, () => { const u = child.themeRead.failedRead; return u && { operation: u.operation, failure: u.failure, count: u.count }; });
    const a = world(E, { wrap });
    await a.root.dataverse.get(READ);
    const fromRoot = lifted.at(-1);
    let sealedA;
    let refusedA;
    await a.root.withScope(a.run.themeRead({ appId: APP }), async (child) => {
      refusedA = await outcome(child.dataverse.get(READ, fromRoot));
      sealedA = await seal(a.run, child);
    });
    assert.equal(refusedA, `${REFUSED}: a GET was not sent: it already carries another scope's ticket`);
    assert.deepEqual([sealedA, a.socket.handoffs], [{ operation: 'publisher lookup', failure: 'got no complete answer', count: 1 }, ['GET publishers']], 'latched, and nothing sent in the scope');
    const LOGO = `${S.API}/webresourceset?$select=webresourceid,name,webresourcetype&$filter=${encodeURIComponent("name eq 'a'")}`;
    const c = world(E, { wrap });
    await c.root.dataverse.get(LOGO);
    const logoFromRoot = lifted.at(-1);
    let sealedC;
    await c.root.withScope(c.run.themeRead({ appId: APP }), async (child) => {
      await outcome(child.dataverse.get(LOGO, logoFromRoot));
      sealedC = await seal(c.run, child);
    });
    assert.equal(sealedC, null, 'an optional read refused at the view latches nothing');
    // Outside a theme scope the view's refusal is the caller's, as it always was.
    const d = world(E, { wrap });
    await d.root.dataverse.get(READ);
    const stamped = lifted.at(-1);
    let sibling;
    await d.root.withScope(d.run.themeRead({ appId: APP }), async (child) => {
      await d.root.withScope(d.run.configurationWrite(), async (cw) => { await outcome(cw.dataverse.get(READ, stamped)); });
      sibling = await seal(d.run, child);
    });
    assert.equal(sibling, null, 'a sibling scope\'s refusal is not the theme scope\'s');
  });

  // A scope closed before its seal (the run cancelled, or a new attempt begun) latches only what a required read of it settled:
  // being closed is not a failed read. A cancel with no required read (a web resource lookup only, or nothing) holds nothing; a
  // required read in flight at the cancel latches when it settles failed and not when it settles answered, once per logical call.
  test(`theme read facet (${where}): a scope closed before its seal latches only a required read that settled failed`, async () => {
    const seal = (run, child) => run.seal(child, () => { const u = child.themeRead.failedRead; return u && { operation: u.operation, failure: u.failure, count: u.count }; });
    const LOGO = `${S.API}/webresourceset?$select=webresourceid,name,webresourcetype&$filter=${encodeURIComponent("name eq 'a'")}`;
    for (const close of ['cancel', 'newAttempt']) {
      for (const read of [LOGO, null]) {
        const b = world(E);
        let sealedB;
        await b.root.withScope(b.run.themeRead({ appId: APP }), async (child) => {
          b.run[close]();
          if (read) await outcome(child.dataverse.get(read));
          sealedB = await seal(b.run, child);
        }).catch(() => {});
        assert.deepEqual([sealedB, b.socket.handoffs.length], [null, 0], `${close}, ${read ? 'a logo lookup only' : 'no read'}: nothing latched`);
      }
    }
    const held = async (close, answer) => {
      let release;
      const gate = new Promise((r) => { release = r; });
      const socket = themeSocket(() => answer, { wait: () => gate });
      const h = world(E, { socket });
      let sealedH;
      let got;
      await h.root.withScope(h.run.themeRead({ appId: APP }), async (child) => {
        const pending = outcome(child.dataverse.get(READ));
        await turn();
        h.run[close]();
        release();
        got = await pending;
        sealedH = await seal(h.run, child);
      }).catch(() => {});
      return [got.split(':')[0], sealedH, socket.handoffs.length];
    };
    for (const close of ['cancel', 'newAttempt']) {
      assert.deepEqual(await held(close, { value: [] }), ['rows 0', null, 1], `${close} while a required read was held, then answered: nothing latched`);
      assert.deepEqual(await held(close, { status: 404 }), ['ok', { operation: 'publisher lookup', failure: 'answered HTTP 404', count: 1 }, 1], `${close} while a required read was held, then failed: latched once`);
    }
  });

  test(`theme read facet (${where}): writes are counted once per admitted call in the theme scope of their ticket; nested theme scopes are the outer one; siblings and the root count nowhere else`, async () => {
    const w = world(E);
    const seen = {};
    await w.root.withScope(w.run.themeRead({ appId: APP }), async (outer) => {
      await writeAll(outer);
      await outer.dataverse.get(`${S.API}/accounts`);
      // Nested: the inner descriptor names another app, but the scope is the outer one, as the ambient guard reuses its open scope.
      await outer.withScope(w.run.themeRead({ appId: PUB(9) }), async (inner) => {
        await inner.dataverse.post(`${S.API}/accounts`, {});
        seen.inner = { appId: inner.themeRead.appId, writes: inner.themeRead.writes };
      });
      // Nested under another facet: the theme scope is still the outer one.
      await outer.withScope(w.run.configurationWrite(), (cw) => cw.dataverse.patch(`${S.API}/accounts(1)`, {}));
      // A write refused before admission (another origin) never left, so it is not counted.
      seen.refused = await outcome(outer.dataverse.post('https://other.crm.dynamics.com/api/data/v9.2/accounts', {}));
      seen.outer = outer.themeRead.writes;
    });
    const siblings = [];
    await Promise.all([1, 2].map((n) => w.root.withScope(w.run.themeRead({ appId: APP }), async (s) => {
      for (let i = 0; i < n; i++) await s.dataverse.post(`${S.API}/accounts`, {});
      await turn();
      siblings.push([n, s.themeRead.writes]);
    })));
    await w.root.dataverse.post(`${S.API}/accounts`, {});
    assert.deepEqual(seen, { inner: { appId: APP, writes: 7 }, refused: seen.refused, outer: 8 });
    assert.match(seen.refused, /to a different origin/);
    assert.deepEqual(siblings.sort(), [[1, 1], [2, 2]]);
  });

  // A theme scope has one owner, the run's Dataverse client (as the ambient guard wraps only that one), and it must judge
  // theme reads: a scope opened on a run whose Dataverse client does not — or that has none yet — would read and write
  // unjudged and uncounted while its function believes otherwise, so it is refused unopened; so is one on a view that does
  // not declare that client.
  test(`theme read facet (${where}): a theme scope is opened only on a run whose Dataverse client judges theme reads, and on a view that declares it`, async () => {
    const plain = world(E, { themeReads: false });
    let ran = false;
    assert.equal(await outcome(() => plain.root.withScope(plain.run.themeRead({ appId: APP }), () => { ran = true; })),
      `${REFUSED}: a themeRead scope was not opened: the run's dataverse client does not judge theme reads`);
    assert.equal(ran, false);
    assert.deepEqual(plain.socket.handoffs, []);
    const run = E.run.createGateRun();
    const kit = E.workflow.createWorkflowEffectKit(nodeHost);
    assert.throws(() => run.connection('maker').decisions({ workflowEffectGate: kit.createWorkflowEffectGate({ store: S.emptyEffectStore() }), themeReads: true }),
      /decisions: only the run's dataverse client judges theme reads/);
    const early = run.views({ clients: { dataverse: { get: async () => ({}) } } });
    assert.match(await outcome(() => early.withScope(run.themeRead({ appId: APP }), () => {})), /the run's dataverse client does not judge theme reads/);

    // The run's Dataverse client made, fenced and judging theme reads — but the view declares only a command-state client:
    // the scope is refused unopened, rather than handing its function a reader that answers zero counters.
    const csOnly = world(E, { declare: (dv, r, clientOf) => ({ commandState: clientOf('commandState') }) });
    let entered = false;
    assert.equal(await outcome(() => csOnly.root.withScope(csOnly.run.themeRead({ appId: APP }), async (v) => { entered = true; await v.commandState.post(`${S.API}/accounts`, {}); })),
      `${REFUSED}: a themeRead scope was not opened: its view declares no dataverse client, the one the guard covers`);
    assert.equal(entered, false);
    await csOnly.root.commandState.post(`${S.API}/accounts`, {});
    assert.deepEqual(csOnly.socket.handoffs, ['POST accounts'], 'only the root write after the refusal left');
    // Control: the same clients with the Dataverse one declared too — the scope opens and counts its own write.
    const both = world(E, { declare: (dv, r, clientOf) => ({ dataverse: dv, commandState: clientOf('commandState') }) });
    const counted = await both.root.withScope(both.run.themeRead({ appId: APP }), async (v) => { await v.dataverse.post(`${S.API}/accounts`, {}); return counters(v.themeRead); });
    assert.deepEqual(counted, { writes: 1, reads: 0, incomplete: null });
  });

  // A request that already carries a ticket of this run keeps it through a view of an ancestor of its scope (an SDK made
  // over a scope's transport view, whose base is an outer view): the child's scope is never lost to the outer one. Any
  // other ticket — a sibling's, an outer scope's carried into an inner view, a lifted one — is refused by name before the
  // send; it is never re-stamped as the view's own.
  test(`theme read facet (${where}): a view keeps a descendant's ticket, and refuses any other ticket it is given`, async () => {
    const views = [];
    const lifted = [];
    const wrap = (client) => new Proxy(client, { get: (t, k) => (typeof t[k] === 'function' ? (...args) => { lifted.push(args[E.lineage.OPTIONS_AT[k]]); return t[k](...args); } : t[k]) });
    const derive = (c, bind) => { views.push(c); return { viaRoot: bind(views[0].dataverse, 'dataverse'), viaFirst: views.length > 2 ? bind(views[1].dataverse, 'dataverse') : null }; };
    const w = world(E, { wrap, derive });
    const got = {};
    await w.root.withScope(w.run.themeRead({ appId: APP }), async (a) => {
      await a.viaRoot.post(`${S.API}/accounts`, {});
      got.viaRoot = a.themeRead.writes;
      const fromA = lifted.at(-1);
      await w.root.withScope(w.run.configurationWrite(), async (b) => {
        got.sibling = await outcome(b.viaFirst.post(`${S.API}/accounts`, {}));
        got.liftedSibling = await outcome(b.dataverse.post(`${S.API}/accounts`, {}, fromA));
      });
      const fromRoot = (await w.root.dataverse.get(`${S.API}/accounts`), lifted.at(-1));
      got.outerIntoInner = await outcome(a.dataverse.get(`${S.API}/accounts`, fromRoot));
      got.writes = a.themeRead.writes;
    });
    const carried = (m) => `${REFUSED}: a ${m} was not sent: it already carries another scope's ticket`;
    assert.deepEqual(got, { viaRoot: 1, sibling: carried('POST'), liftedSibling: carried('POST'), outerIntoInner: carried('GET'), writes: 1 });
    assert.deepEqual(w.socket.handoffs, ['POST accounts', 'GET accounts']);
  });

  // A write is counted where it may have left: at its first handoff to the socket, after every screen that could still
  // refuse it. A refusal by the token, the workflow screen or the fence's last screen leaves it unsent and counted nowhere;
  // its re-sends are the same write, counted once.
  test(`theme read facet (${where}): a theme scope counts a write once, at its first handoff, and never one refused before it left`, async () => {
    const no = (what) => () => { throw Object.assign(new Error(`${what} refused`), { code: 'TEST_REFUSED' }); };
    const once = async (opts, send = (v) => v.dataverse.post(`${S.API}/accounts`, {})) => {
      const w = world(E, opts);
      return w.root.withScope(w.run.themeRead({ appId: APP }), async (v) => {
        const got = await outcome(() => send(v));
        return [/refused|token/i.test(got) ? 'refused' : got, v.themeRead.writes, w.socket.handoffs.length];
      });
    };
    let busy = true;
    const flaky = themeSocket();
    const retrying = { handoffs: flaky.handoffs, request: async (req) => { const res = await flaky.request(req); if (busy) { busy = false; return { statusCode: 503, headers: {}, body: '' }; } return res; } };
    assert.deepEqual({
      token: await once({ host: { getToken: () => null } }),
      screen: await once({ gate: (g) => ({ ...g, screen: no('screen') }) }),
      fence: await once({ gate: (g) => ({ ...g, recheck: no('recheck') }) }),
      sent: await once({}),
      resent: await once({ socket: retrying }, (v) => v.dataverse.put(`${S.API}/accounts(1)/name`, { value: 'a' })),
    }, { token: ['refused', 0, 0], screen: ['refused', 0, 0], fence: ['refused', 0, 0], sent: ['ok', 1, 1], resent: ['ok', 1, 2] });
  });

  // The fence checks the scope's lifetime and the attempt AFTER the last callback it makes (the request's headers read
  // once, the workflow screen's recheck), with nothing awaited between those checks and the socket: a callback that closes
  // the scope or starts a new attempt leaves the request unsent and uncounted.
  test(`theme read facet (${where}): a scope closed or an attempt ended by the fence's last callback is refused at the handoff`, async () => {
    const got = {};
    for (const end of ['cancel', 'newAttempt']) {
      const w = world(E, { gate: (g, run) => ({ ...g, recheck: (...args) => { run[end](); return g.recheck(...args); } }) });
      got[end] = await w.root.withScope(w.run.themeRead({ appId: APP }), async (v) => [await outcome(() => v.dataverse.post(`${S.API}/accounts`, {})), v.themeRead.writes, w.socket.handoffs.length]).catch((e) => [`${e.code}: ${e.message}`]);
    }
    assert.deepEqual(got, {
      cancel: [`${REFUSED}: a request was not handed off: its scope closed before it left`, 0, 0],
      newAttempt: [`${REFUSED}: a request was not handed off: the attempt it was admitted in is over`, 0, 0],
    });
  });

  test(`theme read facet (${where}): a page is never fetched for a scope that closed or an attempt that is over, and the refusal reaches the caller as it is`, async () => {
    for (const end of ['close', 'newAttempt', 'cancel']) {
      let release;
      const held = new Promise((r) => { release = r; });
      const socket = themeSocket((n) => ({ value: rows(n, 1), ...(n < 3 ? { '@odata.nextLink': pageLink(n + 1) } : {}) }), { wait: (req) => (req.url.includes('skiptoken') ? turn() : held) });
      const w = world(E, { socket });
      let read;
      let reader;
      await w.root.withScope(w.run.themeRead({ appId: APP }), async (child) => {
        reader = child.themeRead;
        read = outcome(child.dataverse.get(READ));
        await turn();
        if (end === 'newAttempt') { w.run.newAttempt(); release(); await read; }
        if (end === 'cancel') { w.run.cancel(); release(); await read; }
      });
      release();
      const got = await read;
      assert.match(got, new RegExp(`^${REFUSED}: a GET was not sent: its scope ${end === 'newAttempt' ? 'was opened in an attempt of the run that is over' : 'is closed'}`), end);
      assert.deepEqual(w.socket.handoffs, ['GET publishers'], end);
      assert.deepEqual(counters(reader), { writes: 0, reads: 1, incomplete: null }, end);
    }
  });

  test(`theme read facet (${where}): a later page whose request fails while its scope is live is not latched (as the ambient guard), and the caller gets the failure as it is`, async () => {
    const broken = new Error('connection reset');
    broken.code = 'ECONNRESET';
    const socket = themeSocket((n) => ({ value: rows(n, 1), '@odata.nextLink': pageLink(n + 1) }));
    const failing = { ...socket, request: (req) => (req.url.includes('skiptoken=2') ? Promise.reject(broken) : socket.request(req)) };
    const w = world(E, { socket: failing });
    const out = await w.root.withScope(w.run.themeRead({ appId: APP }), async (child) => {
      let caught = null;
      try { await child.dataverse.get(READ); } catch (e) { caught = e; }
      return [caught, counters(child.themeRead)];
    });
    assert.equal(out[0] && out[0].code, 'ECONNRESET');
    assert.equal(out[0] && out[0].message, 'connection reset');
    assert.deepEqual(out[1], { writes: 0, reads: 1, incomplete: null });
  });

  // The sequences that broke an earlier explicit design, which marked SDK objects and followed their ancestry. Here the
  // scope is the ticket the run's view stamped, admitted inside the client at the send: each sequence ends in a refusal
  // before anything is sent and counts nowhere, or counts in exactly the scope whose view sent it.
  test(`theme read facet (${where}): the five historical sequences end in a refusal before sending, or count only where their ticket says`, async () => {
    const w = world(E, { socket: themeSocket(() => ({ value: [], '@odata.nextLink': pageLink(2) })) });
    const got = {};
    const sentBefore = () => w.socket.handoffs.length;
    await w.root.withScope(w.run.themeRead({ appId: APP }), async (a) => {
      // 1. A forged marker: there is no marker to forge. A scope object carrying a `themeRead` facet, stamped by hand on
      //    the options, is not a ticket of this run: the client refuses it unsent; through a view it is dropped.
      const n = sentBefore();
      const forged = E.scope.withRequestScope({}, Object.freeze({ themeRead: Object.freeze({ appId: APP }) }));
      got.forgedOnClient = await outcome(w.client.post(`${S.API}/accounts`, {}, forged));
      got.forgedSent = sentBefore() - n;
      await w.root.dataverse.post(`${S.API}/accounts`, {}, forged);
      // 2. A wrapper hiding ancestry: a forwarder over the scope's view is still the view; one over the ROOT's view, used
      //    inside the scope, is the root's — the scope is the ticket, not where the call was made.
      const hidden = { post: (...args) => a.dataverse.post(...args) };
      await hidden.post(`${S.API}/accounts`, {});
      const rootWrapper = new Proxy(w.root.dataverse, {});
      await rootWrapper.post(`${S.API}/accounts`, {});
      got.afterWrappers = a.themeRead.writes;
      // 3. Another scope's transport handed to another view: B's requests through A's view count in A, not B; after A
      //    closes, A's view sends nothing.
      await w.root.withScope(w.run.themeRead({ appId: APP }), async (b) => {
        await a.dataverse.post(`${S.API}/accounts`, {});
        got.handed = { a: a.themeRead.writes, b: b.themeRead.writes };
      });
      // 4. A forwarder that drops request options, between a view and the client: the ticket is in the options, so the
      //    request reaches the client with none and is refused there, unsent and uncounted.
      const dropping = E.lineage.bindView({ get: (url) => w.client.get(url), post: (url, body) => w.client.post(url, body) }, E.lineage.rootLineage({}), 'dataverse');
      const m = sentBefore();
      got.dropped = [await outcome(dropping.post(`${S.API}/accounts`, {})), await outcome(dropping.get(READ))];
      got.droppedSent = sentBefore() - m;
      got.afterDropped = counters(a.themeRead);
    });
    // 5. A scope created by a computed-key call: a handle is minted only by the run's own closure; a handle minted with any
    //    other owner, or a value that is not a handle, opens nothing, and nothing is sent.
    const k = sentBefore();
    const mint = E.lineage['mint' + 'Handle'];
    got.computed = [
      await outcome(() => w.root['with' + 'Scope'](mint({}, 'themeRead', Object.freeze({ appId: APP })), (c) => c.dataverse.post(`${S.API}/accounts`, {}))),
      await outcome(() => w.root['with' + 'Scope']({ facet: 'themeRead', value: { appId: APP } }, (c) => c.dataverse.post(`${S.API}/accounts`, {}))),
    ];
    got.computedSent = sentBefore() - k;
    assert.match(got.forgedOnClient, new RegExp(`^${REFUSED}: a request was not sent: its scope is not bound to this run`));
    assert.equal(got.forgedSent, 0);
    assert.equal(got.afterWrappers, 1, 'only the forwarder over the scope\'s own view counted');
    assert.deepEqual(got.handed, { a: 2, b: 0 });
    assert.deepEqual(got.dropped, [`${REFUSED}: a request was not sent: it carries no scope of this run`, `${REFUSED}: a request was not sent: it carries no scope of this run`]);
    assert.equal(got.droppedSent, 0);
    assert.deepEqual(got.afterDropped, { writes: 2, reads: 0, incomplete: null });
    assert.deepEqual(got.computed, [`${REFUSED}: a themeRead scope was not opened: its handle belongs to another run`, `${REFUSED}: a scope was not opened: it was given no scope handle`]);
    assert.equal(got.computedSent, 0);
  });

  // A read session's policy (engine/transport/read-policy.js) and the gate run's admission composed by the engine
  // (send-hooks' composeAdmission) into the client's one injected check, neither changed: the policy's `admitCall` only
  // judges (it answers nothing or throws), and the composer always asks it FIRST, so a write the policy refuses never
  // reaches the admission — nothing sent, no ticket spent, counted in no scope. The caller's headers are read once, as
  // plain data, for every check; headers that are not (a getter) are refused before the policy is asked. The negative
  // control composes the same two checks by hand in the other order: the admission is reached for a request the policy
  // then refuses, which is what the composer makes impossible.
  test(`theme read facet (${where}): a read session's policy composes before the gate's admission in the client's injected check`, async () => {
    const makeError = (code, message) => Object.assign(new Error(message), { code });
    const policy = E.policy.createReadPolicy({ origin: S.ORG, operation: 'app.read', makeError });
    const DEF = '22222222-2222-4222-8222-222222222222';
    const DEFS = `${S.API}/settingdefinitions?$select=settingdefinitionid,uniquename&$filter=${encodeURIComponent("uniquename eq 'CustomThemeDefinition'")}`;
    const sent = [];
    const socket = {
      handoffs: sent,
      request: async (req) => {
        sent.push(`${req.method} ${pathOf(req.url)} ${req.headers['OData-MaxVersion']}`);
        await turn();
        if (req.method !== 'GET') return { statusCode: 204, headers: {}, body: '' };
        return { statusCode: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ value: [{ settingdefinitionid: DEF, uniquename: 'CustomThemeDefinition' }] }) };
      },
    };
    const asked = [];
    const judged = (scope, request) => { asked.push(`policy ${request.method}`); return policy.admitCall(scope, request); };
    // The admission is handed the options the call carried too (its ticket must ride on them), so a spy passes them on.
    const spied = (admit) => (scope, request, ...carried) => { asked.push(`admission ${request.method}`); return admit(scope, request, ...carried); };
    const policyFirst = world(E, { socket, compose: (admit) => E.hooks.composeAdmission({ policies: [judged], admission: spied(admit) }) });
    const getter = Object.defineProperty({}, 'OData-MaxVersion', { enumerable: true, get: () => '4.0' });
    const first = await policyFirst.root.withScope(policyFirst.run.themeRead({ appId: APP }), async (v) => [
      await outcome(v.dataverse.get(DEFS, { headers: { 'OData-MaxVersion': '4.0' } })),
      await outcome(v.dataverse.post(`${S.API}/accounts`, {})),
      await outcome(v.dataverse.get(`${S.API}/accounts?$select=name`)),
      await outcome(v.dataverse.get(DEFS, { headers: getter })),
      counters(v.themeRead), v.themeRead.definitions.get('CustomThemeDefinition'),
    ]);
    assert.deepEqual(first.slice(0, 4), ['rows 1',
      'READ_ONLY_SESSION_WRITE_REFUSED: This operation only reads: a request was refused before it was sent (POST is not a read).',
      "READ_ONLY_SESSION_WRITE_REFUSED: This operation only reads: a request was refused before it was sent ('accounts' is not a resource this operation reads).",
      'undefined: composeAdmission: a request was not sent: its headers has an accessor (OData-MaxVersion)']);
    assert.deepEqual(first.slice(4), [{ writes: 0, reads: 1, incomplete: null }, DEF]);
    assert.deepEqual(asked, ['policy GET', 'admission GET', 'policy POST', 'policy GET'], 'a refused request never reaches the admission; malformed headers reach no check');
    assert.deepEqual(sent, ['GET settingdefinitions 4.0']);

    // The other order, composed by hand (the negative control): the admission is asked — and spends the ticket — for a
    // write the policy then refuses. Unsent, and (a write is counted at its handoff) counted nowhere either.
    asked.length = 0;
    const wrongOrder = (admit) => (scope, request, ...carried) => { const headers = spied(admit)(scope, request, ...carried); judged(scope, request); return headers; };
    const gateFirst = world(E, { socket: themeSocket(), compose: wrongOrder });
    const control = await gateFirst.root.withScope(gateFirst.run.themeRead({ appId: APP }), async (v) => [await outcome(v.dataverse.post(`${S.API}/accounts`, {})), counters(v.themeRead)]);
    assert.deepEqual(control, ['READ_ONLY_SESSION_WRITE_REFUSED: This operation only reads: a request was refused before it was sent (POST is not a read).', { writes: 0, reads: 0, incomplete: null }]);
    assert.deepEqual(asked, ['admission POST', 'policy POST']);
    assert.deepEqual(gateFirst.socket.handoffs, []);
  });

  test(`theme read facet (${where}): what a scope's function reads is a reader, not the state; a handle opens once`, async () => {
    const socket = themeSocket();
    const w = world(E, { socket });
    const handle = w.run.themeRead({ appId: 'not a guid' });
    await w.root.withScope(handle, async (child) => {
      assert.equal(child.themeRead.appId, null);
      assert.ok(Object.isFrozen(child.themeRead) && Object.isFrozen(child.themeRead.definitions));
      assert.throws(() => { 'use strict'; child.themeRead.writes = 5; }, TypeError);
      const latched = child.themeRead.incomplete;
      assert.equal(latched, null);
      assert.equal(child.themeRead.definitions.get('CustomThemeDefinition'), undefined);
    });
    assert.equal(w.root.themeRead, undefined);
    assert.match(await outcome(() => w.root.withScope(handle, async () => {})), /its handle was already used/);
  });
}

test('theme read facet: the explicit route judges with the same rules as the ambient guard — one module, required by both', () => {
  const ambient = require('../../../../../plugins/model-apps/scripts/host/app-theme-reads.js');
  assert.equal(ambient.MAX_PAGES, loaded.theme.MAX_PAGES);
  assert.equal(ambient.READ_INCOMPLETE, loaded.theme.READ_INCOMPLETE);
});

// The error a read that cannot be placed throws is the host's to make (the app theme's own error type, when the read
// moves into the engine); whatever it makes is marked as an incomplete read, which the ambient isReadIncomplete knows.
test('theme read facet: a host may make the incomplete read\'s error; anything but a function is refused when the client is made', async () => {
  const E = loaded;
  const run = E.run.createGateRun();
  const connection = run.connection('dataverse');
  const kit = E.workflow.createWorkflowEffectKit(nodeHost);
  const gate = () => kit.createWorkflowEffectGate({ store: S.emptyEffectStore() });
  assert.throws(() => connection.decisions({ workflowEffectGate: gate(), themeReads: { makeError: 'no' } }), /themeReads\.makeError must be a function/);
  class ThemeError extends Error {}
  const socket = themeSocket(() => ({ value: [], '@Microsoft.Dynamics.CRM.morerecords': true }));
  const client = E.transport.createHttpClient(S.ORG, {
    getToken: () => 'test-token-0123456789abcdefghijklmnopqrstuvwxyz', request: connection.fence(socket.request), sleep: async () => {}, random: () => 0, now: () => 0,
    url: { parse: nodeUrlFacts }, parseDate: Date.parse, dataverseOrigin,
    ...connection.decisions({ workflowEffectGate: gate(), themeReads: { makeError: (code, message) => Object.assign(new ThemeError(message), { code }) } }),
  });
  const root = run.views({ clients: { dataverse: client } });
  const error = await root.withScope(run.themeRead({ appId: APP }), (child) => child.dataverse.get(READ).then(() => null, (e) => e));
  assert.ok(error instanceof ThemeError);
  assert.equal(error.code, 'APP_THEME_READ_INCOMPLETE');
  assert.equal(require('../../../../../plugins/model-apps/scripts/host/app-theme-reads.js').isReadIncomplete(error), true);
});

// ---- every hand-off point the theme facet's source has is classified (helpers/hand-off-points.js) ----

// The theme facet's points are synchronous but two: the page view's awaited `nextPage`, whose request the fence admits and
// checks from the top as any request of the scope, and the judgement awaiting it. So a row here names the test above that
// pins what follows its point (by its title), rather than firing an act at the point as the create and dispatch tables do;
// what the table guards is that a point added to the source (an outside call, an await) is classified before it lands.
// Exemption kinds: `engine` (engine code over engine values, no host code runs), `checked` (may run host code, but what
// follows is a request the fence admits from the top, or a judgement that sends nothing).
const HOF = require('./helpers/hand-off-points.js');
const THEME_EXEMPT_KINDS = ['engine', 'checked'];
const THEME_EXEMPT = [
  ['L.*', 'engine', 'engine/context/scope-lineage.js: reads and binds of the run\'s own lineages'],
  ['handoffRefused', 'engine', 'gate-run.js\'s own: makes its refusal'],
  ['createThemeReadState', 'checked', 'reads the descriptor\'s appId once (a getter is host code): key() runs before gate-run.js mints the handle with the attempt read after it; open() reads the frozen key key() made'],
  ['themeReadOf', 'engine', 'theme-read.js: classifies a URL through the url port, a point of its own'],
  ['noteFailedRead', 'engine', 'theme-read.js: latches the first failed read on the scope\'s state'],
  ['failedReadOf', 'engine', 'theme-read.js: reads the latch'],
  ['partsOfFacts', 'engine', 'theme-read.js: splits the facts the url port answered'],
  ['port.factsOf', 'checked', 'the client\'s url port (host code, its answer shape-checked by the client): what follows is a page request the fence admits from the top, or a judgement that sends nothing'],
  ['partsOf', 'checked', 'the url port again, handed in as partsOf: as port.factsOf'],
  ['factsOf', 'checked', 'the url reader the client told the facet (judgeUrls), read by refusedAtView for a GET a view refused: as port.factsOf — it only places the refused read on the latch (a throw places none) and sends nothing'],
  ['sameCollection', 'engine', 'engine/support/continuation-link.js: compares two strings (a continuation link and the collection it pages)'],
  ['decodeUtf8', 'engine', 'engine/support/utf8.js'],
  ['encodeUtf8', 'engine', 'engine/support/utf8.js'],
  ['decodeURIComponent', 'engine', 'an ECMAScript built-in over a string'],
  ['parseInt', 'engine', 'an ECMAScript built-in over a string'],
  ['Uint8Array.from', 'engine', 'an ECMAScript built-in over an array of numbers'],
  ['API_PATH.exec', 'engine', 'a regular expression of the module over a string'],
  ['test', 'engine', 'a regular expression literal of the module over a string'],
  ['(…).matchAll', 'engine', 'a string\'s matchAll with a regular expression of the module'],
];
const THEME_USED = new Set();
const themeExempt = ({ callee }) => {
  if (callee.startsWith('await ')) return false;
  const hit = THEME_EXEMPT.find(([pt]) => (pt.endsWith('.*') ? callee.startsWith(pt.slice(0, -1)) : callee === pt));
  if (hit) THEME_USED.add(hit[0]);
  return Boolean(hit);
};
const themePoints = (read) => HOF.handOffPoints({ exempt: themeExempt, modules: HOF.THEME_MODULES, ...(read ? { read } : {}) }).map((pt) => pt.key);
const PAGES = 'a page is never fetched for a scope that closed or an attempt that is over, and the refusal reaches the caller as it is';
const TO_END = 'a judged collection is read to its end through the scope, every page a request the fence handed off, and the caller given one page';
const UNPLACED = 'a page that cannot be placed fails the read, is latched first-only on the scope, and is the scope\'s to report — not a failure of the run';
const LATCHED = 'the first required read that failed is latched for the scope, whatever is read after it; a web resource lookup is not; a scope closed before its seal is';
const MAKE_ERROR = 'a host may make the incomplete read\'s error; anything but a function is refused when the client is made';
// `key`: a point as the scanner derives it; `pinnedBy`: the title of the test above that pins what follows it.
const THEME_ROWS = [
  { key: 'theme-read.js: judgeThemeAnswer > nextPage', pinnedBy: PAGES },
  { key: 'theme-read.js: judgeThemeAnswer > await nextPage', pinnedBy: TO_END },
  { key: 'theme-read.js: incompleteRead > makeError', pinnedBy: MAKE_ERROR },
  { key: 'theme-read.js: fail > incompleteRead', pinnedBy: UNPLACED },
  { key: 'theme-read.js: judgeThemeAnswer > fail', pinnedBy: UNPLACED },
  { key: 'theme-read.js: judgeNotedThemeAnswer > judgeThemeAnswer', pinnedBy: LATCHED },
  { key: 'theme-read.js: judgeNotedThemeAnswer > await judgeThemeAnswer', pinnedBy: LATCHED },
  { key: 'theme-facets.js: judgeAnswer > judgeNotedThemeAnswer', pinnedBy: TO_END },
  { key: 'theme-facets.js: judgeAnswer > judgeAnswer', pinnedBy: TO_END },
];

test('theme hand-off points: every point the theme facet\'s source has is a row naming the test that pins it, or a reasoned exemption, and nothing in the table is stale', () => {
  const keys = themePoints();
  const rows = new Set(THEME_ROWS.map((r) => r.key));
  assert.deepEqual(keys.filter((k) => !rows.has(k)), [], 'points with no row and no exemption');
  assert.deepEqual([...rows].filter((k) => !keys.includes(k)), [], 'rows naming a point the source no longer has');
  assert.deepEqual(THEME_EXEMPT.map(([pt]) => pt).filter((pt) => !THEME_USED.has(pt)), [], 'exemptions that match no call');
  assert.deepEqual(THEME_EXEMPT.filter(([, kind]) => !THEME_EXEMPT_KINDS.includes(kind)).map(([pt]) => pt), [], 'every exemption has a kind');
  // A title as this file's source spells it inside a test(...) call (its quotes escaped), not only as a constant above.
  const own = require('node:fs').readFileSync(__filename, 'utf8');
  const esc = (title) => title.replace(/'/g, "\\'");
  const titled = (title) => [`): ${title}\``, `): ${esc(title)}\``, `theme read facet: ${esc(title)}'`].some((spelt) => own.split(spelt).length > 1);
  assert.deepEqual(THEME_ROWS.filter((r) => !titled(r.pinnedBy)).map((r) => r.key), [], 'rows pinned by a test this file no longer has');
});

test('theme hand-off points: negative control — an outside call or an await added to the theme facet is a point no row covers yet', () => {
  const gates = require('node:path').join(PLUGIN_ROOT, 'engine', 'gates');
  const anchor = '    const state = lineage ? stateOf(lineage) : undefined;\n';
  const read = (file) => {
    const text = require('node:fs').readFileSync(require('node:path').join(gates, file), 'utf8').replace(/\r\n/g, '\n');
    if (file !== 'theme-facets.js') return text;
    assert.equal(text.split(anchor).length, 2, 'the edit\'s anchor is found once');
    return text.split(anchor).join(`${anchor}    port.flush();\n    await 0;\n`).split('  function judgeFailure(').join('  async function judgeFailure(');
  };
  const rows = new Set(THEME_ROWS.map((r) => r.key));
  const missing = themePoints(read).filter((k) => !rows.has(k));
  assert.ok(missing.includes('theme-facets.js: judgeFailure > port.flush'), JSON.stringify(missing));
  assert.ok(missing.includes('theme-facets.js: judgeFailure > await 0'), JSON.stringify(missing));
});
