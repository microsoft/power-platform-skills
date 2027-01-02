'use strict'; // @test area=features layer=root kind=behaviour
// What the configuration writes refuse today, pinned before they are routed through a build's own ports.
//
// A protected environment variable whose definition landed but whose value the service refused is completed later by one
// value POST (configuration-protected.js completeValueOnce): the completing build claims the unsent value row under a new
// epoch, then sends the one planned POST inside a managed set whose gate admits only that row. These tests drive the real
// build over the fake org and pin that a claim replaced before its send, and a POST naming another row or carrying
// another plan's body, leave nothing on the wire. They also pin how a refused push is classed: a refusal before the
// socket is "nothing sent" only when the refusing run proves, by its own count, that no earlier send of the same push left.
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { createConfigOrg } = require('../helpers/fake-config-org.js');
const { createAzHttpClient } = require('../../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');
const { createMakerSdk, createNodeWorkspaceStorage } = require('../../../../../../plugins/model-apps/scripts/host/maker-sdk.js');
const { configurationSendOnce } = require('../../../../../../plugins/model-apps/scripts/host/configuration-transport.js');
const { createDeferredManagedCreateGate } = require('../../../../../../plugins/model-apps/scripts/host/managed-create-transport.js');
const { createManagedCreateContext } = require('../../../../../../plugins/model-apps/scripts/host/managed-create-context.js');
const { openManagedBindings } = require('../../../../../../plugins/model-apps/scripts/host/managed-bindings.js');
const { createConfigurationRuntime } = require('../../../../../../plugins/model-apps/scripts/host/configuration-build.js');
const { readDeploymentBindings, classifyFailure } = require('../../../../../../plugins/model-apps/scripts/host/configuration-artifacts.js');
const { attachConfigurationCreateBridge } = require('../../../../../../plugins/model-apps/scripts/host/configuration-create-writer.js');
const B = require('../../../../../../plugins/model-apps/scripts/host/configuration-create-bindings.js');
const P = require('../../../../../../plugins/model-apps/scripts/host/configuration-protected.js');

const SOL = 'ContosoSol';
const KV = '/subscriptions/00000000-0000-4000-8000-000000000001/resourceGroups/rg/providers/Microsoft.KeyVault/vaults/vault-sample/secrets/key-sample';
const OTHER_KV = '/subscriptions/00000000-0000-4000-8000-000000000001/resourceGroups/rg/providers/Microsoft.KeyVault/vaults/vault-sample/secrets/key-other';
const OTHER_ID = '00000000-0000-4000-8000-0000000000ff';
const VALUE_KIND = 'environmentVariableValue';

const secretSpec = () => ({
  minimumPluginVersion: '2.21.0', configurationIdentity: 'stable-v1',
  solution: { uniqueName: SOL, displayName: 'Contoso', publisherPrefix: 'contoso' },
  app: { name: 'Configured', uniqueName: 'contoso_configured' }, schemaVersion: 2, entities: [],
  appShell: { areas: [{ label: 'Main', groups: [{ label: 'Links', subAreas: [{ url: 'https://contoso.example/help', title: 'Help' }] }] }] },
  environmentVariables: [{ schemaName: 'contoso_Key', type: 'secret' }],
  customApis: [], duplicateDetectionRules: [],
});
const secretValue = () => ({ configurationBindings: readDeploymentBindings({ EnvironmentVariables: [{ SchemaName: 'contoso_Key', Value: KV }] }, secretSpec()) });
// The completing build carries the maker's overwrite approval for the copy the failed push left, as a build reads
// `--authorize overwrite:environmentVariable:contoso_key`.
const overwriteCopy = { authorizedOverwrite: new Set(['environmentVariable:contoso_key']) };
const jsonOf = (body) => (typeof body === 'string' ? JSON.parse(body) : body);
const isValuePost = (r) => r.method === 'POST' && r.path.split('?')[0] === '/environmentvariablevalues';
const VALUE_REFUSAL = { statusCode: 400, body: { error: { code: '0x80072040', message: 'the Key Vault reference was refused' } } };

async function harness(intercept) {
  const org = createConfigOrg({ tables: [], solution: { uniqueName: SOL, version: '1.0.0.0', prefix: 'contoso' }, intercept });
  const gate = createDeferredManagedCreateGate();
  const httpClient = createAzHttpClient(org.origin, { getToken: () => 'test-token-0123456789abcdef', request: org.request, sleep: async () => {}, sendOnce: configurationSendOnce, workflowEffectGate: gate });
  const sdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(makeTempDir('cfg-port-lock-sdk-')), instanceUrl: org.origin, httpClient, solutionUniqueName: SOL });
  await sdk.initWorkspace();
  const storeDir = makeTempDir('cfg-port-lock-store-');
  attachConfigurationCreateBridge(sdk, { httpClient, apiUrl: (p) => sdk.dataverse.apiUrl(p), workspaceDir: storeDir });
  const store = openManagedBindings({ workspaceDir: storeDir, environment: org.origin, appUniqueName: 'contoso_configured', solutionUniqueName: SOL });
  gate.bind(store);
  return { org, sdk, store, gate, ...contextOver(store, gate, org) };
}
function contextOver(store, gate, org) {
  const ctx = createManagedCreateContext({ store, notFoundCode: B.NOT_FOUND_CODE });
  return { ctx, protectedConfiguration: P.createProtectedConfiguration({ store, gate, ctx, apiBase: `${org.origin}/api/data/v9.0` }) };
}
async function pass(h, spec, opts) {
  const mark = h.org.requests.length;
  const runtime = createConfigurationRuntime({ spec, sdk: h.sdk, opts: { protectedConfiguration: h.protectedConfiguration, ...opts }, appUniqueName: 'contoso_configured' });
  let halt = null;
  try {
    await runtime.preflight();
    runtime.throwIfIncomplete(await runtime.apply('data-model'));
  } catch (error) {
    halt = error;
  }
  return { halt, sent: h.org.requests.slice(mark).filter((r) => r.method !== 'GET') };
}

// A first build whose value POST the service refuses: the definition lands and the attempt stays pending, owing its value.
// Answers that build and a fresh context over the same store for the completing build.
async function refusedValue() {
  let refuse = true;
  const h = await harness((req) => (refuse && isValuePost(req) ? VALUE_REFUSAL : undefined));
  const first = await pass(h, secretSpec(), secretValue());
  assert.equal(first.halt && first.halt.code, 'configuration-incomplete', first.halt && first.halt.message);
  refuse = false;
  return { h, next: { ...h, ...contextOver(h.store, h.gate, h.org) } };
}
const pendingOf = (h) => h.store.readGroup('environmentVariable', 'contoso_key').pending;
const valueRowOf = (pending) => pending.rowProtocol.rows.find((r) => r.kind === VALUE_KIND);
const complete = (next) => pass(next, secretSpec(), { ...secretValue(), ...overwriteCopy });

test('a value-only completion sends its one value POST, and its attempt settles', async () => {
  const { h, next } = await refusedValue();
  const row = valueRowOf(pendingOf(h));
  const done = await complete(next);
  assert.equal(done.halt, null, done.halt && `${done.halt.code}: ${done.halt.message}`);
  assert.deepEqual(done.sent.filter(isValuePost).map((r) => jsonOf(r.body).environmentvariablevalueid), [row.id]);
  // The value row is never part of the solution, so its POST carries no solution header.
  assert.deepEqual(Object.keys(done.sent.find(isValuePost).headers || {}).filter((n) => /^mscrm\.solutionuniquename$/i.test(n)), []);
  assert.equal(pendingOf(h), null, 'the attempt is settled');
});

test('a value claim replaced by a later claim before its send leaves nothing on the wire', async (t) => {
  const { h, next } = await refusedValue();
  const pending = pendingOf(h);
  const row = valueRowOf(pending);
  assert.equal(row.dispatched, false);
  // Between this build's claim and its send, another process claims the same unsent value row on a fresh capture: the
  // store moves the row to the newer epoch, so the first claim's run is at an epoch that is no longer the row's.
  const rival = contextOver(h.store, h.gate, h.org);
  const claim = next.ctx.claimValue;
  let replaced = null;
  t.mock.method(next.ctx, 'claimValue', function (token, asked) {
    const mine = Reflect.apply(claim, this, [token, asked]);
    replaced = rival.ctx.claimValue(token, { ...asked, capture: rival.ctx.captureReadOnly([token])[0] });
    return mine;
  });
  const done = await complete(next);
  assert.ok(replaced && replaced.epoch > 0, 'the rival claim was taken');
  assert.match(done.halt && done.halt.message, /contoso_Key \(create-identity-unverified\)/, 'the replaced claim does not complete the value');
  assert.deepEqual(done.sent.filter(isValuePost), [], 'no value POST left under the replaced epoch');
  assert.equal(valueRowOf(pendingOf(h)).dispatched, false, 'nothing was sealed as sent');
});

// The completing build's value POST is altered on its way to the client, after the gate's classifier was made for the
// claimed row: a body naming another row, or carrying a value the plan does not hold.
for (const [name, change] of [
  ['names another value row', (body) => ({ ...body, environmentvariablevalueid: OTHER_ID })],
  ['carries a value its plan does not hold', (body) => ({ ...body, value: OTHER_KV })],
]) {
  test(`a value POST that ${name} is refused before it leaves`, async (t) => {
    const { h, next } = await refusedValue();
    const post = B.postPlannedVariableValue;
    t.mock.method(B, 'postPlannedVariableValue', function (dataverse, planned) {
      const altered = Object.create(dataverse, { withoutSolution: { value: () => {
        const client = dataverse.withoutSolution();
        return Object.create(client, { post: { value: (path, body, opts) => client.post(path, change(body), opts) } });
      } } });
      return Reflect.apply(post, this, [altered, planned]);
    });
    const done = await complete(next);
    assert.match(done.halt && done.halt.message, /contoso_Key \(create-identity-unverified\)/, 'the value is not completed');
    assert.deepEqual(done.sent.filter(isValuePost), [], 'nothing left');
    assert.equal(valueRowOf(pendingOf(h)).dispatched, false, 'nothing was sealed as sent');
  });
}

test('a refused push is "nothing sent" only on its refusing run\'s own count of zero; a composite push otherwise stays unknown', () => {
  const MARK = Symbol.for('power-platform-skills.gate-refusal');
  const refused = (mark) => Object.assign(new Error('a POST was not sent: its scope is closed'), { code: 'GATE_SCOPE_REFUSED' }, mark === undefined ? {} : { [MARK]: mark });
  // [case, marker, single write, composite]
  const table = [
    ['a count of zero', { sentBefore: 0 }, 'nothing', 'nothing'],
    ['a count of one', { sentBefore: 1 }, 'unknown', 'unknown'],
    ['no marker', undefined, 'unknown', 'unknown'],
    ['a marker without a count', {}, 'unknown', 'unknown'],
    ['a null count', { sentBefore: null }, 'unknown', 'unknown'],
    ['a count spelled as text', { sentBefore: '0' }, 'unknown', 'unknown'],
    ['a count that is not a number', { sentBefore: Number.NaN }, 'unknown', 'unknown'],
    ['a null marker', null, 'unknown', 'unknown'],
  ];
  for (const [name, mark, single, composite] of table) {
    assert.deepEqual(classifyFailure(refused(mark), { singleWrite: true }), { code: 'GATE_SCOPE_REFUSED', outcome: single }, name);
    assert.deepEqual(classifyFailure(refused(mark), { singleWrite: false }), { code: 'GATE_SCOPE_REFUSED', outcome: composite }, name);
  }
});
