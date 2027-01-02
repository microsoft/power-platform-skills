'use strict'; // @test area=features layer=root kind=behaviour
// A build may hand configuration-artifacts.js its own write scope on the context (`ctx.write`). Every configuration
// write then runs inside that scope, once per write, called bare; a context without one keeps today's
// `withConfigurationWriteView` (build-producer-calls.test.js pins that route's lookup, receiver and promise turns).
// The ambient route's one observable change is a single read of the internal context's `write` per apply, at the
// turn where the transport was required before; requests, their order and promise turns are unchanged.
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { createConfigOrg } = require('../helpers/fake-config-org.js');
const { createAzHttpClient } = require('../../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');
const { createMakerSdk, createNodeWorkspaceStorage } = require('../../../../../../plugins/model-apps/scripts/host/maker-sdk.js');
const configuration = require('../../../../../../plugins/model-apps/scripts/host/configuration-transport.js');
const { scopeOf } = require('../../../../../../plugins/model-apps/engine/context/request-scope.js');
const { writeThroughChild } = require('../helpers/configuration-write-view.js');
const membership = require('../../../../../../plugins/model-apps/engine/managed/membership.js');
const artifacts = require('../../../../../../plugins/model-apps/scripts/host/configuration-artifacts.js');

const SOLUTION = 'ContosoSetup';

test('every configuration write runs inside the context\'s own write scope, once and called bare', async (t) => {
  const org = createConfigOrg({ solution: { uniqueName: SOLUTION, version: '1.0.0.0', prefix: 'contoso' } });
  const client = createAzHttpClient(org.origin, {
    request: org.request, getToken: () => 'offline-token', sleep: async () => {}, sendOnce: configuration.configurationSendOnce,
  });
  const sdk = createMakerSdk({
    instanceUrl: org.origin, httpClient: client, solutionUniqueName: SOLUTION,
    workspaceStorage: createNodeWorkspaceStorage(makeTempDir('configuration-write-scope-')),
  });
  t.after(() => sdk.dispose());
  await sdk.initWorkspace();

  const trace = [];
  let inside = false;
  // The context's scope hands its function the configuration-write child as a lease's scope does, its `dataverse` the client viewed
  // through the send-once scope (helpers/configuration-write-view.js); each mutation through it is noted with whether the request it
  // makes is in that scope, read from the scope the view put on it (it may leave after the scope's call returned, so not the flag
  // `inside`).
  const scopeIn = (args) => args.reduce((found, a) => found || (a && typeof a === 'object' ? scopeOf(a) : undefined), undefined);
  const child = Object.freeze({ dataverse: Object.fromEntries(Object.keys(client).filter((k) => typeof client[k] === 'function').map((k) => [k, (...args) => {
    if (k !== 'get') trace.push([`child.${k}`, configuration.configurationSendOnce(k, args[0], scopeIn(args))]);
    return client[k](...args);
  }])) });
  function write(fn) {
    trace.push(['write', this]);
    inside = true;
    try { return writeThroughChild(child, fn); } finally { inside = false; }
  }
  for (const [owner, name] of [[sdk, 'pushArtifact'], [sdk, 'setSolutionVersion'], [membership, 'ensureSolutionComponent']]) {
    const real = owner[name];
    t.mock.method(owner, name, function (...args) {
      trace.push([name, inside]);
      return Reflect.apply(real, this, args);
    });
  }
  const variable = (value) => ({ environmentVariables: [{ schemaName: 'contoso_Seed', type: 'string', defaultValue: value }] });
  const scoped = { sdk, write };
  // A build that hands its own scope hands an edit terminal with it; this one's writer pushes in the same scope, as a lease's push does.
  const edits = { run: async ({ kind, id }, work) => ({ result: await work({ push: () => write(() => sdk.pushArtifact(kind, id)) }, undefined) }) };
  const rows = [
    { seam: 'create', plan: () => artifacts.planConfiguration(variable('first'), scoped), method: ['child.post'], ctx: scoped },
    { seam: 'update', plan: () => artifacts.planConfiguration(variable('second'), scoped), method: ['pushArtifact'], ctx: { ...scoped, edits } },
    { seam: 'version', plan: () => artifacts.planSolutionVersion({ solution: { uniqueName: SOLUTION, version: '1.1.0.0' } }, scoped), method: ['child.patch'], ctx: scoped },
    { seam: 'membership', plan: () => artifacts.planConfiguration(variable('second'), scoped), method: ['ensureSolutionComponent', 'child.post'], ctx: { sdk, solutionUniqueName: SOLUTION, write } },
  ];
  for (const row of rows) {
    if (row.seam === 'membership') org.sets.get('solutioncomponents').clear();
    const planned = await row.plan();
    trace.length = 0;
    const result = await artifacts.applyConfiguration(planned, row.ctx);
    assert.deepEqual([...result.unknown, ...result.refused], [], row.seam);
    assert.deepEqual(trace, [['write', undefined], ...row.method.map((m) => [m, true])], row.seam);
  }
  assert.deepEqual(org.unexpected, []);
});
