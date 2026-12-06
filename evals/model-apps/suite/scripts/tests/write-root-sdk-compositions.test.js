'use strict'; // @test area=hosts layer=root kind=behaviour
// PROBES of the write root as it is today (engine/gates/write-root.js), with the real SDK facade
// (scripts/host/sdk-bundle.js `createMakerSdk`) over the evidenced Node port and a loopback server: which ways of handing the SDK a
// root's client construct, which of them send under the root's tickets — through the gate, each attempt naming its logical send
// (`root.attempts()[i].offer`) — and what the SDK's own pager does through the root when a page is answered 503 and retried.
// These state facts, not a design: a composition this file shows to work by accident is marked so, and nothing here is a promise
// that it keeps working.

require('./helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const bundle = require('../../../../../plugins/model-apps/scripts/host/sdk-bundle.js');
const { makeTempDir } = require('./helpers/temp-dirs.js');
const { evidencedRoot, serve, settle } = require('./helpers/write-root-probe.js');

const TOKEN = 'eyJ0eXAiOiJKV1QiLCJhbGciOiJSUzI1NiJ9.write-root-sdk-probe';
const sources = () => ({ dataverse: { audience: 'dataverse', getToken: () => TOKEN } });
const PAGED = { select: ['solutionid'], paginate: true };

// The three requests of `queryRecords('solution', PAGED)`: the table's metadata, page 1, then page 2 at the `@odata.nextLink`
// page 1 names (the SDK follows it on the same origin). `page2` answers page 2 — a 503 first, to see the client's retry.
function pagedServer(page2 = () => ({ status: 200, body: { value: [{ solutionid: 'b' }] } })) {
  let origin = null;
  const started = serve((s) => {
    if (/EntityDefinitions\(LogicalName='solution'\)/.test(s.path)) return { status: 200, body: { EntitySetName: 'solutions', LogicalName: 'solution', PrimaryIdAttribute: 'solutionid' } };
    if (/skiptoken=page2/.test(s.path)) return page2(s);
    if (/\/solutions\?/.test(s.path)) return { status: 200, body: { value: [{ solutionid: 'a' }], '@odata.nextLink': `${origin}/api/data/v9.2/solutions?$select=solutionid&$skiptoken=page2` } };
    return { status: 404, body: { error: { message: 'no such resource' } } };
  });
  return started.then((server) => { origin = server.origin; return server; });
}
const sdkOver = (origin, httpClient) => bundle.createMakerSdk({ workspaceStorage: bundle.createNodeWorkspaceStorage(makeTempDir('ma-root-sdk-')), instanceUrl: origin, httpClient, languageCode: 1033 });
const ids = (rows) => rows.map((r) => r.solutionid);
const offers = (root) => root.attempts().map((a) => a.offer);

test('(a) the SDK over the root\'s session client constructs, but a send made straight through it is refused before any I/O: it holds no ticket of the run', async () => {
  const server = await pagedServer();
  try {
    const root = evidencedRoot(server.origin, sources());
    const session = root.connect('dataverse');
    assert.equal(Object.isFrozen(session), false);
    const sdk = sdkOver(server.origin, session);
    await assert.rejects(sdk.queryRecords('solution', PAGED), (e) => e.code === 'CONNECTION_ERROR' && /a request was not sent: it carries no ticket of this run/.test(e.message));
    assert.equal(server.seen.length, 0);
    assert.equal(root.attempts().length, 0);
    assert.equal((await root.end()).status, 'ok');
  } finally {
    await server.close();
  }
});

// The composition the gate run names (engine/gates/gate-run.js, its header: `derive: (c, bind) => ({ sdk: sdk.withTransport((t) =>
// bind(t, 'dataverse')) })`), as theme-read-session.js uses it: an SDK made over the session client, re-transported through the
// view's `bind` — a plain copy whose calls take a ticket of the run.
test('(a) SUPPORTED BY DESIGN: that SDK re-transported through the view\'s bind sends every request through the gate — each attempt names its own logical send — in the root view and in a command scope', async () => {
  const server = await pagedServer();
  try {
    const root = evidencedRoot(server.origin, sources());
    const base = sdkOver(server.origin, root.connect('dataverse'));
    const top = root.views((_clients, bind) => ({ sdk: base.withTransport((t) => bind(t, 'dataverse')) }));
    assert.deepEqual(ids(await top.sdk.queryRecords('solution', PAGED)), ['a', 'b']);
    assert.deepEqual(ids(await root.command(top, (v) => v.sdk.queryRecords('solution', PAGED))), ['a', 'b']);
    // Five sends: the table's metadata once (the SDK remembers the set name it was answered), then two pages per query.
    assert.equal(server.seen.length, 5);
    assert.ok(server.seen.every((s) => s.auth === `Bearer ${TOKEN}`));
    const named = offers(root);
    assert.equal(named.length, 5);
    assert.ok(named.every((o) => o !== null), 'every attempt names a logical send');
    assert.equal(new Set(named).size, 5, 'five calls, five sends: none shares another\'s');
    assert.equal((await root.end()).status, 'ok');
  } finally {
    await server.close();
  }
});

// engine/context/scope-lineage.js freezes each view member; the SDK facade wraps the client it is given in a Proxy over that very
// object (engine/transport/sdk-facade.js `guarded`) whose `get` answers a wrapped function, which a Proxy may not do for a frozen
// target's own data property (ECMAScript [[Get]] invariant).
test('(b) the SDK over a FROZEN view member does not construct: the shim\'s Proxy breaks the frozen target\'s get invariant (TypeError), and nothing is sent', async () => {
  const server = await pagedServer();
  try {
    const root = evidencedRoot(server.origin, sources());
    root.connect('dataverse');
    const member = root.views().dataverse;
    assert.equal(Object.isFrozen(member), true);
    assert.throws(() => sdkOver(server.origin, member), (e) => e instanceof TypeError && /^'get' on proxy: property '\w+' is a read-only and non-configurable data property on the proxy target but the proxy did not return its actual value/.test(e.message));
    assert.equal(server.seen.length, 0);
    assert.equal((await root.end()).status, 'ok');
  } finally {
    await server.close();
  }
});

// A spread of the view member copies its own enumerable members — the lineage-bound methods and the call entry — onto an object
// that is not frozen. Nothing names this composition: it works because of what a spread happens to copy.
test('(c) WORKS BY ACCIDENT: the SDK over a mutable spread copy of a view member constructs and sends through the gate, each attempt naming its own send', async () => {
  const server = await pagedServer();
  try {
    const root = evidencedRoot(server.origin, sources());
    root.connect('dataverse');
    const sdk = sdkOver(server.origin, { ...root.views().dataverse });
    assert.deepEqual(ids(await sdk.queryRecords('solution', PAGED)), ['a', 'b']);
    const named = offers(root);
    assert.equal(named.length, 3);
    assert.ok(named.every((o) => o !== null));
    assert.equal(new Set(named).size, 3);
    assert.equal((await root.end()).status, 'ok');
  } finally {
    await server.close();
  }
});

test('the real SDK pager through the root: page 2 answered 503 then 200 — both pages issued, the retry is page 2\'s own send, and page 1\'s send is another', async () => {
  let page2Asked = 0;
  const server = await pagedServer(() => {
    page2Asked += 1;
    return page2Asked === 1 ? { status: 503, body: { error: { message: 'busy' } } } : { status: 200, body: { value: [{ solutionid: 'b' }] } };
  });
  try {
    const root = evidencedRoot(server.origin, sources());
    const base = sdkOver(server.origin, root.connect('dataverse'));
    const top = root.views((_clients, bind) => ({ sdk: base.withTransport((t) => bind(t, 'dataverse')) }));
    assert.deepEqual(ids(await top.sdk.queryRecords('solution', PAGED)), ['a', 'b']);
    assert.deepEqual(server.seen.map((s) => s.path.replace(/\?.*/, (q) => (/skiptoken=page2/.test(q) ? '?page2' : '?page1'))), [
      "/api/data/v9.0/EntityDefinitions(LogicalName='solution')?page1",
      '/api/data/v9.0/solutions?page1',
      '/api/data/v9.2/solutions?page2',
      '/api/data/v9.2/solutions?page2',
    ]);
    const [metadata, page1, page2, page2Again] = offers(root);
    assert.equal(root.attempts().length, 4);
    assert.ok([metadata, page1, page2, page2Again].every((o) => o !== null));
    assert.equal(page2Again, page2, 'the retry of page 2 is the same logical send');
    assert.notEqual(page1, page2, 'page 1 and page 2 are two sends');
    assert.notEqual(metadata, page1);
    assert.equal((await root.end()).status, 'ok');
  } finally {
    await server.close();
  }
});

test('after the root ended, the composed SDK sends nothing', async () => {
  const server = await pagedServer();
  try {
    const root = evidencedRoot(server.origin, sources());
    const base = sdkOver(server.origin, root.connect('dataverse'));
    const top = root.views((_clients, bind) => ({ sdk: base.withTransport((t) => bind(t, 'dataverse')) }));
    assert.equal((await root.end()).status, 'ok');
    assert.equal(typeof await settle(top.sdk.queryRecords('solution', PAGED)), 'string');
    assert.equal(server.seen.length, 0);
    assert.equal(root.attempts().length, 0);
  } finally {
    await server.close();
  }
});
