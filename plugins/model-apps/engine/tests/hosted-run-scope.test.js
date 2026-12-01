'use strict'; // @test area=engine-core layer=root kind=behaviour
// The run-scope contract a hosted write leans on in place of AsyncLocalStorage (which a bare V8 host does not have): a run's
// per-run values ride ITS REQUESTS, not an ambient store. No new port carries them; the existing pieces do:
//   enter     a run makes its view of the SDK once, `maker.withTransport((t) => scopedClient(t, facets))`
//             (engine/compat/sdk-v1-over-v2.js withTransport, engine/context/request-scope.js scopedClient): every request
//             sent through the view — the ones the SDK sends ITSELF, such as the entity-set lookup before a getRecord,
//             included — goes through the scoped client, which stamps the run's facets on that request's options;
//   read      the code under the transport reads `scopeOf(options)` of the request it is handed — never a store;
//   isolate   two runs hold two views over ONE maker; nothing is ambient, so however their awaits interleave, each request
//             carries the facets of the view that sent it;
//   fail      a request that reaches a reader with no scope (sent through the plain maker, or a copy of a stamped options
//             object) has `scopeOf` null, and a reader that needs a facet throws — it never reads a default or a neighbour.
// Each case runs the engine in a bare realm over the real SDK core (helpers/strict-sdk-realms.js), and the reader runs IN the
// engine realm: request-scope's mark is a private field of its one module copy, so a reader of another copy sees nothing.

const test = require('node:test');
const assert = require('node:assert/strict');
const { engineRealm, sdkRealm, ORG, memoryStorage, disposeSdkRealm } = require('./helpers/strict-sdk-realms.js');
const { createStrictWebApi } = require('./helpers/strict-web-api.js');

test.after(disposeSdkRealm);

const IDS = Object.freeze({ A: '11111111-1111-4111-8111-111111111111', B: '22222222-2222-4222-8222-222222222222' });

// Evaluated in the engine realm: a strict reader under the SDK's transport that records which run each request carried and
// throws RUN_SCOPE_MISSING for a request that carried none, then two views of one maker, one per run.
function compose(parts) {
  const { compat, sdk, scope, parseUrl, client, storage, org } = parts;
  const seen = [];
  const where = (url) => String(url).replace(/^.*\/api\/data\/v9\.\d\//, '');
  const strict = {};
  // Every verb the client has, the raw ones a change set or a binary patch uses included: a write must carry its run too.
  for (const method of ['get', 'post', 'patch', 'put', 'delete', 'postRaw', 'patchRaw'].filter((m) => typeof client[m] === 'function')) {
    strict[method] = (url, ...rest) => {
      const options = method === 'get' || method === 'delete' ? rest[0] : rest[1];
      const facets = scope.scopeOf(options);
      if (facets === null || typeof facets.run !== 'string') {
        seen.push(`${method} ${where(url)} -`);
        throw Object.assign(new Error(`run scope missing: ${method} ${where(url)} carried no run`), { code: 'RUN_SCOPE_MISSING' });
      }
      seen.push(`${method} ${where(url)} ${facets.run}`);
      return client[method](url, ...rest);
    };
  }
  const maker = compat.createCompatMakerSdkFactory(sdk, { parseUrl })({ instanceUrl: org, httpClient: strict, solutionUniqueName: 'Contoso', workspaceStorage: storage });
  const viewOf = (run) => maker.withTransport((t) => scope.scopedClient(t, { run }));
  const settle = (p) => p.then(() => 'ok', (e) => String((e && e.message) || e));
  return {
    seen: () => seen.join('\n'),
    interleaved: async (a, b) => {
      const views = { A: viewOf('A'), B: viewOf('B') };
      // Both reads start before either answers: the two runs' requests alternate at the transport.
      const out = await Promise.all([settle(views.A.getRecord('account', a, ['name'])), settle(views.B.getRecord('account', b, ['name']))]);
      return out.join(',');
    },
    writes: async () => {
      const views = { A: viewOf('A'), B: viewOf('B') };
      // Both creates start before either answers, as the reads do above.
      const out = await Promise.all([settle(views.A.createRecord('account', { name: 'A' })), settle(views.B.createRecord('account', { name: 'B' }))]);
      return out.join(',');
    },
    unscoped: (id) => settle(maker.getRecord('account', id, ['name'])),
    copied: () => {
      // A spread of a stamped options object drops the mark: a reader of the copy sees no scope.
      let stamped = null;
      const peek = scope.scopedClient({ get: (url, options) => { stamped = options; return Promise.resolve({ status: 200 }); } }, { run: 'A' });
      return peek.get(`${org}/api/data/v9.0/x`, {}).then(() => [scope.scopeOf(stamped) && scope.scopeOf(stamped).run, scope.scopeOf({ ...stamped })].join('|'));
    },
    dispose: () => maker.dispose(),
  };
}

function world() {
  const engine = engineRealm({ more: { scope: 'context/request-scope.js' } });
  const { sdk } = sdkRealm();
  const api = createStrictWebApi({ origin: ORG });
  const made = engine.realm.evaluate(`(${compose.toString()})`, { filename: 'hosted-run-scope-compose.js', owner: 'driver' });
  const driver = made(engine.bridge.toInner({
    compat: engine.compat, sdk, scope: engine.scope, parseUrl: engine.parseUrl, client: api.httpClient, storage: memoryStorage([]), org: ORG,
  }));
  return { api, driver };
}

const entitySet = (api) => api.expect({ method: 'GET', path: "/api/data/v9.0/EntityDefinitions(LogicalName='account')", anyQuery: true, reply: { status: 200, body: { EntitySetName: 'accounts' } } });
const account = (api, id) => api.expect({ method: 'GET', path: `/api/data/v9.0/accounts(${id})`, anyQuery: true, reply: { status: 200, body: { accountid: id, name: 'x' } } });

test('run scope: two interleaved runs over one maker each read only their own run — the requests the SDK sends itself included', async () => {
  const { api, driver } = world();
  entitySet(api);
  entitySet(api);
  account(api, IDS.A);
  account(api, IDS.B);
  assert.equal(await driver.interleaved(IDS.A, IDS.B), 'ok,ok');
  await driver.dispose();
  // The entity-set lookups are the SDK's own, sent before either read: each still carried its own view's run.
  assert.equal(driver.seen(), [
    "get EntityDefinitions(LogicalName='account')?$select=EntitySetName A",
    "get EntityDefinitions(LogicalName='account')?$select=EntitySetName B",
    `get accounts(${IDS.A})?$select=name A`,
    `get accounts(${IDS.B})?$select=name B`,
  ].join('\n'));
  api.assertDone();
});

test('run scope: a request with no scope fails loudly at the reader and is never sent — through the plain maker, or as a copy of a stamped request', async () => {
  const { api, driver } = world();
  assert.match(await driver.unscoped(IDS.A), /run scope missing/);
  assert.equal(driver.seen(), "get EntityDefinitions(LogicalName='account')?$select=EntitySetName -");
  assert.equal(await driver.copied(), 'A|', 'the stamped options read run A; their spread reads no scope');
  await driver.dispose();
  api.assertDone();
});

test('run scope: interleaved WRITES carry their own run too — the create each view sends, and the lookup the SDK sends before it', async () => {
  const { api, driver } = world();
  entitySet(api);
  entitySet(api);
  for (const id of [IDS.A, IDS.B]) api.expect({ method: 'POST', path: '/api/data/v9.0/accounts', anyBody: true, reply: { status: 204, headers: { 'OData-Version': '4.0', 'OData-EntityId': `${ORG}/api/data/v9.0/accounts(${id})` } } });
  assert.equal(await driver.writes(), 'ok,ok');
  await driver.dispose();
  assert.deepEqual(driver.seen().split('\n').sort(), [
    "get EntityDefinitions(LogicalName='account')?$select=EntitySetName A",
    "get EntityDefinitions(LogicalName='account')?$select=EntitySetName B",
    'post accounts A',
    'post accounts B',
  ]);
  api.assertDone();
});
