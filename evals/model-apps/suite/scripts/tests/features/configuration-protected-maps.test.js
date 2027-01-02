'use strict'; // @test area=features layer=root kind=behaviour
// The deployment bindings a build root's hookup cell hands a lease's protected port reach the port's guards as real Maps.
//
// host/configuration-protected.js reads a binding only through `instanceof Map` (clearsValue, childVerdict, valueOwed): anything
// else reads as "no binding". The command reads deployment settings into Maps (configuration-artifacts.js readDeploymentBindings)
// and hands those to the preflight itself; the engine route carries them to the root as frozen entry lists (engine/build/host-select.js
// engineInput), and the root's hookup cell rebuilds each list into a Map (build-protected-hookup.js lookupsOf) for the port a lease
// selects. build-root-protected-hookup.test.js pins that the cell hands Maps; these tests hand what the cell made to a real port
// over the fake config org, so bindings the port could not read would be seen as a value the build silently stopped sending.
require('../helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert/strict');
// The bindings the cell hands the create drivers are heard where they are handed: the cell takes `selectLeasePort` when it is
// loaded, so the listener is installed before anything loads it. The port it would make is over the cell's own store, not the
// harness's, so it is answered with a stand-in; what is kept is the bindings exactly as lookupsOf made them.
const drivers = require('../../../../../../plugins/model-apps/scripts/host/build-create-drivers.js');
const heard = [];
drivers.selectLeasePort = (_hookup, args) => { heard.push(args.bindings); return Object.freeze({}); };
const { createProtectedHookup } = require('../../../../../../plugins/model-apps/scripts/host/build-protected-hookup.js');
const { engineInput } = require('../../../../../../plugins/model-apps/engine/build/host-select.js');
const { engineBuildParts } = require('../../../../../../plugins/model-apps/scripts/host/engine-build-parts.js');
const { readDeploymentBindings } = require('../../../../../../plugins/model-apps/scripts/host/configuration-artifacts.js');
const { openManagedContext } = require('../../../../../../plugins/model-apps/scripts/host/managed-bindings.js');
const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
const { evidencedBuildRoot } = require('../helpers/write-root-probe.js');
const { MC_KIT } = require('../helpers/gate-pairs.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { SOL, configSpec, configHarness, withContext, configPass } = require('../helpers/protected-config-harness.js');

const ENV = 'https://contoso.crm.dynamics.com';
const ROOT_SOURCES = Object.freeze({ dataverse: Object.freeze({ audience: 'dataverse', getToken: () => 'token' }) });
const notComposed = (message, options) => Object.assign(new Error(message, options), { code: 'not-composed' });

// The command's deployment settings as the engine route carries them to the root (engineInput's `configuration`).
const carrierOf = (configurationBindings) => engineInput({
  env: ENV, spec: {}, workspaceDir: makeTempDir('protected-maps-input-'), authoringLanguageCode: 1033, throttle: null, seal: () => {}, bootstrap: {},
  opts: { apply: true, configurationBindings }, gates: { workflow: () => false, managed: () => true },
}).configuration;

// What the root's hookup cell hands a lease's port for the command's `bindings`: the carrier made from them, rebuilt by the real
// cell over a real run made with the managed create kit and a real store, bound as the latch binds it (cellWorld in
// build-root-protected-hookup.test.js makes it the same way).
function cellBindings(bindings) {
  const store = openManagedContext({ workspaceDir: makeTempDir('protected-maps-'), environment: ENV, appUniqueName: 'contoso_app', solutionUniqueName: 'contoso', barrier: createPublicationBarrier() }).store;
  const { root } = evidencedBuildRoot(ENV, ROOT_SOURCES, { extra: { barrier: createPublicationBarrier(), managedCreate: MC_KIT } }).make();
  const cell = createProtectedHookup({ run: root.run, managed: true, kit: true, input: Object.freeze({ env: ENV, configuration: carrierOf(bindings) }), notComposed, make: engineBuildParts(ENV).terminal.protectedConfigurationFor });
  cell.bind(store);
  const before = heard.length;
  cell.select({ spec: {}, dataverse: null, solution: 'contoso', sdk: null }, undefined);
  assert.equal(heard.length, before + 1, 'the cell handed the drivers one set of bindings');
  return heard.at(-1);
}

const KV = '/subscriptions/00000000-0000-4000-8000-000000000001/resourceGroups/rg/providers/Microsoft.KeyVault/vaults/vault-sample/secrets/key-sample';
const SPEC = configSpec({ customApis: [], environmentVariables: [{ schemaName: 'contoso_Key', type: 'secret' }] });
const commandBindings = () => readDeploymentBindings({ EnvironmentVariables: [{ SchemaName: 'contoso_Key', Value: KV }] }, SPEC);
const isValuePost = (r) => r.method === 'POST' && r.path.split('?')[0] === '/environmentvariablevalues';
const owed = (h) => h.store.readGroup('environmentVariable', 'contoso_key').pending;

// A first build whose value POST the service refuses: the definition landed, and the attempt stays pending owing its value.
async function owedValue() {
  let refuse = true;
  const h = await configHarness({ intercept: (req) => (refuse && isValuePost(req) ? { statusCode: 400, body: { error: { code: '0x80072040', message: 'the Key Vault reference was refused' } } } : undefined) });
  await assert.rejects(configPass(h, SPEC, { configurationBindings: commandBindings() }), (e) => e.code === 'configuration-incomplete');
  assert.ok(owed(h), 'the value is owed');
  refuse = false;
  return h;
}

// The completing pass: the preflight reads the command's own Maps, as the build body hands them; the port is made with
// `portBindings`, as a lease's port is made with what the cell handed it. The refused push left the workspace copy as the SDK
// wrote it, so replacing it is the maker's approval, as on every route.
function completing(h, portBindings) {
  const next = withContext(h);
  const pc = next.protectedConfiguration;
  const port = pc.port({ spec: SPEC, dataverse: h.sdk.dataverse, solution: SOL, bindings: portBindings, sdk: h.sdk });
  return configPass({ ...next, protectedConfiguration: { ...pc, port: () => port } }, SPEC, { configurationBindings: commandBindings(), authorizedOverwrite: new Set(['environmentVariable:contoso_key']) });
}

test('the value a deployment setting names reaches a lease\'s port through the cell\'s bindings: an owed value is sent once and its attempt commits', async () => {
  const h = await owedValue();
  const bindings = cellBindings(commandBindings());
  assert.ok(bindings.environmentVariables instanceof Map, 'the cell handed a Map');
  const requests = await completing(h, bindings);
  assert.equal(requests.filter(isValuePost).length, 1, 'the owed value, once');
  assert.equal(owed(h), null, 'the attempt committed');
});

// The `instanceof Map` checks are the guards' internal reading, not an accepted shape, and a lookup handed as a plain object is not
// read as "no binding" all the way through: the port's plan reads the lookups as Maps before any guard (configuration-create-
// bindings.js planOf), so it stops on a defect (configuration-artifacts.js resolveDefect) before anything is sent, never dropping the
// value silently. No public carrier hands one on: the command's carrier refuses it before the engine is reached, and the cell's
// refusals of a lookup that is not its entry list are pinned in build-root-protected-hookup.test.js.
test('a plain-object lookup handed to the port stops on a defect with the owed value unsent, and no carrier hands one on', async () => {
  const h = await owedValue();
  const maps = cellBindings(commandBindings());
  const plain = { environmentVariables: Object.fromEntries(maps.environmentVariables), connectionReferences: Object.fromEntries(maps.connectionReferences) };
  const mark = h.org.requests.length;
  await assert.rejects(completing(h, plain), (e) => e.code === 'CONFIGURATION_RESOLVE_DEFECT', 'handed straight to the port, a plain object is a defect');
  assert.deepEqual(h.org.requests.slice(mark).filter((r) => r.method !== 'GET'), [], 'nothing was sent');
  assert.ok(owed(h), 'the value is still owed');
  assert.throws(() => carrierOf(plain), /deployment bindings were not read into their two lookups/, 'the command\'s carrier refuses a plain object');
});
