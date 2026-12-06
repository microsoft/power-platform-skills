'use strict';
// The protected configuration hookup (configuration-protected.js createProtectedConfiguration) over the fake config org:
// the real SDK behind the real send-once gate, a real binding store and the build's managed create context, as the build
// makes them. `managed(ctx, h)`, when given, makes the port a build root would hand the context
// (ctx.managedPort).

const { makeTempDir } = require('./temp-dirs.js');
const { createConfigOrg } = require('./fake-config-org.js');
const { createAzHttpClient } = require('../../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');
const { createMakerSdk, createNodeWorkspaceStorage } = require('../../../../../../plugins/model-apps/scripts/host/maker-sdk.js');
const { configurationSendOnce } = require('../../../../../../plugins/model-apps/scripts/host/configuration-transport.js');
const { createDeferredManagedCreateGate } = require('../../../../../../plugins/model-apps/scripts/host/managed-create-transport.js');
const { createManagedCreateContext } = require('../../../../../../plugins/model-apps/scripts/host/managed-create-context.js');
const { openManagedBindings } = require('../../../../../../plugins/model-apps/scripts/host/managed-bindings.js');
const { createConfigurationRuntime } = require('../../../../../../plugins/model-apps/scripts/host/configuration-build.js');
const { attachConfigurationCreateBridge } = require('../../../../../../plugins/model-apps/scripts/host/configuration-create-writer.js');
const B = require('../../../../../../plugins/model-apps/scripts/host/configuration-create-bindings.js');
const P = require('../../../../../../plugins/model-apps/scripts/host/configuration-protected.js');

const SOL = 'ContosoSol';
const API = { uniqueName: 'contoso_Calc', isFunction: true, requestParameters: [{ uniqueName: 'A', type: 'integer' }], responseProperties: [{ uniqueName: 'R', type: 'string' }] };
const RULE = { key: 'email', name: 'Same email', entity: 'contact', conditions: [{ key: 'e', column: 'emailaddress1', match: 'exact' }] };
const configSpec = (over = {}) => ({
  minimumPluginVersion: '2.21.0', configurationIdentity: 'stable-v1',
  solution: { uniqueName: SOL, displayName: 'Contoso', publisherPrefix: 'contoso' },
  app: { name: 'Configured', uniqueName: 'contoso_configured' }, schemaVersion: 2, entities: [],
  appShell: { areas: [{ label: 'Main', groups: [{ label: 'Links', subAreas: [{ url: 'https://contoso.example/help', title: 'Help' }] }] }] },
  customApis: [API],
  ...over,
});

// `intercept(req)`, when given, answers a request in the org's place (see fake-config-org.js).
async function configHarness({ managed, intercept } = {}) {
  const org = createConfigOrg({ tables: [{ logicalName: 'contact', attributes: ['emailaddress1', 'lastname'] }], solution: { uniqueName: SOL, version: '1.0.0.0', prefix: 'contoso' }, intercept });
  const gate = createDeferredManagedCreateGate();
  const httpClient = createAzHttpClient(org.origin, { getToken: () => 'test-token-0123456789abcdef', request: org.request, sleep: async () => {}, sendOnce: configurationSendOnce, workflowEffectGate: gate });
  const sdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(makeTempDir('protected-cfg-sdk-')), instanceUrl: org.origin, httpClient, solutionUniqueName: SOL });
  await sdk.initWorkspace();
  const storeDir = makeTempDir('protected-cfg-store-');
  attachConfigurationCreateBridge(sdk, { httpClient, apiUrl: (p) => sdk.dataverse.apiUrl(p), workspaceDir: storeDir });
  const store = openManagedBindings({ workspaceDir: storeDir, environment: org.origin, appUniqueName: 'contoso_configured', solutionUniqueName: SOL });
  gate.bind(store);
  return withContext({ org, sdk, store, gate, httpClient }, managed);
}
// A fresh managed create context over the same store (a later process), with the port `managed(ctx, h)` makes, if any.
function withContext(h, managed) {
  const ctx = createManagedCreateContext({ store: h.store, notFoundCode: B.NOT_FOUND_CODE });
  if (managed) ctx.managedPort = managed(ctx, h);
  return { ...h, ctx, protectedConfiguration: P.createProtectedConfiguration({ store: h.store, gate: h.gate, ctx, apiBase: `${h.org.origin}/api/data/v9.0` }) };
}
// One configuration pass as the build runs it (preflight, then the data-model step), with the build's `opts` (its deployment
// bindings, its approvals); answers the requests it made.
async function configPass(h, spec, opts) {
  const mark = h.org.requests.length;
  const runtime = createConfigurationRuntime({ spec, sdk: h.sdk, opts: { protectedConfiguration: h.protectedConfiguration, ...opts }, appUniqueName: 'contoso_configured' });
  await runtime.preflight();
  runtime.throwIfIncomplete(await runtime.apply('data-model'));
  return h.org.requests.slice(mark);
}

// A rule create saved and acknowledged whose initial publication never left (the process that saved it stopped first):
// the next pass owes exactly that publication. Made the way the build's own create set makes it.
async function savedUnpublishedRule(h) {
  const ruleOnly = configSpec({ customApis: [], duplicateDetectionRules: [RULE] });
  const types = await B.readComponentTypes(h.sdk.dataverse);
  const planned = B.planOf(ruleOnly, { kind: 'duplicateRule', key: 'email', solution: SOL, componentTypes: types.types });
  const [attempt] = h.ctx.begin([planned.plan]);
  const classify = B.createSetClassifier([{ token: attempt.token, planned }]);
  const artifact = B.artifactFor(planned);
  artifact.status = 'unpublished';
  await h.ctx.run({ attempts: [attempt], classify, deleteCode: B.DELETE_CODE, acceptResult: B.acceptResultFor(planned) }, async (view) => {
    await h.sdk.createArtifact('duplicateRule', artifact);
    return view(h.sdk).pushArtifact('duplicateRule', planned.rows[0].id);
  });
  const absent = (await B.observe(h.sdk.dataverse, planned)).members.filter((m) => m.state === 'absent');
  await h.ctx.run({ attempts: [attempt], classify, deleteCode: B.DELETE_CODE }, async (view) => {
    for (const m of absent) {
      const want = planned.plan.members.find((x) => x.id === m.id);
      // eslint-disable-next-line no-await-in-loop
      await view(h.sdk.dataverse).post('/AddSolutionComponent', { ComponentId: m.id, ComponentType: want.componentType, SolutionUniqueName: SOL, AddRequiredComponents: false });
    }
  });
  h.ctx.settle([{ token: attempt.token, observation: await B.observe(h.sdk.dataverse, planned) }]);
  return { spec: ruleOnly, ruleId: planned.rows[0].id };
}

// Every request as `METHOD /path` (a change set as its operations), each GUID named by its first appearance, so a sequence
// reads the same in every run while still telling one row from another.
function shapeOf(requests) {
  const names = new Map();
  const name = (s) => s.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, (g) => {
    if (!names.has(g.toLowerCase())) names.set(g.toLowerCase(), `<id${names.size + 1}>`);
    return names.get(g.toLowerCase());
  });
  return requests.flatMap((r) => (r.operations ? [`${r.method} ${r.path}`, ...r.operations.map((o) => `  ${o.method} ${name(o.path)}`)] : [`${r.method} ${name(r.path)}`]));
}

module.exports = { SOL, API, RULE, configSpec, configHarness, withContext, configPass, savedUnpublishedRule, shapeOf };
