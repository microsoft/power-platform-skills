'use strict'; // @test area=hosts layer=unit kind=behaviour
// The ports the transport modules' pure halves take (engine/transport/*.js), held to one contract
// (helpers/transport-ports-contract.js) on the Node implementation the shared factory hands out (scripts/host/node/ports.js) and on
// the in-memory one (helpers/memory-transport-ports.js); then each pure half run over the memory ports and its Node binding run over
// the disk, for the same answer.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { makeTempDir } = require('../helpers/temp-dirs.js');
const { FILES_CASES, SCRATCH_CASES } = require('../helpers/transport-ports-contract.js');
const { createMemoryFiles, createMemoryScratch } = require('../helpers/memory-transport-ports.js');
const { nodePorts } = require('../../../../../../plugins/model-apps/scripts/host/node/ports.js');
// The scratch port the bindings make (host/throwaway-sdk.js, host/sdk-first.js): its own key module, which the composed factory does
// not hold (it would reach child_process through the folder's access rule).
const { scratchPort } = require('../../../../../../plugins/model-apps/scripts/host/node/ports/scratch.js');

function layOut(root, tree) {
  for (const [name, node] of Object.entries(tree)) {
    const at = path.join(root, name);
    if (typeof node === 'string') fs.writeFileSync(at, node);
    else {
      fs.mkdirSync(at, { recursive: true });
      layOut(at, node);
    }
  }
}

function diskRoot(t) {
  const root = makeTempDir('transport-ports-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

const IMPLEMENTATIONS = {
  node: (t) => ({
    files: ({ tree }) => {
      const root = diskRoot(t);
      layOut(root, tree);
      return { port: nodePorts().files, dir: (...segments) => path.join(root, ...segments) };
    },
    scratch: () => ({
      port: scratchPort(),
      exists: (at) => fs.existsSync(at),
      put: (dir, relative) => {
        const at = path.join(dir, ...relative.split('/'));
        fs.mkdirSync(path.dirname(at), { recursive: true });
        fs.writeFileSync(at, '{}');
      },
    }),
  }),
  memory: () => ({
    files: ({ tree }) => ({ port: createMemoryFiles(tree), dir: (...segments) => `/${segments.join('/')}` }),
    scratch: () => createMemoryScratch(),
  }),
};

for (const [implementation, make] of Object.entries(IMPLEMENTATIONS)) {
  for (const c of [...FILES_CASES, ...SCRATCH_CASES]) {
    test(`${implementation}: ${c.name}`, (t) => c.run(make(t)));
  }
}

// A storage holding both kinds of legacy copy, orphans and a non-JSON file among them.
const LEGACY_TREE = Object.freeze({
  'environment-variables': { 'a.json': '{}', 'notes.txt': '' },
  '.metadata': { 'environment-variables': { 'a.meta.json': '{}', 'b.meta.json': '{}' }, 'connection-references': {} },
});

test('workspace-configuration-memory: the pure listings over memory answer what the Node binding answers over the disk', (t) => {
  const pure = require('../../../../../../plugins/model-apps/engine/transport/workspace-configuration-memory.js');
  const bound = require('../../../../../../plugins/model-apps/scripts/host/workspace-configuration-memory.js');
  const root = diskRoot(t);
  layOut(root, LEGACY_TREE);
  const onDisk = { pathFor: (key) => path.join(root, ...key) };
  const inMemory = { pathFor: (key) => `/${key.join('/')}` };
  const files = createMemoryFiles(LEGACY_TREE);
  assert.deepEqual(pure.legacyCopyFolders(inMemory, files), bound.legacyCopyFolders(onDisk));
  assert.deepEqual(pure.legacyConfigurationArtifacts(inMemory, files), bound.legacyConfigurationArtifacts(onDisk));
  assert.deepEqual(pure.legacyCopyFolders(inMemory, files), ['environment-variables', '.metadata/environment-variables']);
  assert.deepEqual(pure.legacyConfigurationArtifacts(inMemory, files).map((a) => a.id), ['a', 'b']);
});

test('throwaway-sdk: the pure lifecycle makes its folder through scratch and removes it whichever way the run ends', async () => {
  const { withThrowawaySdk } = require('../../../../../../plugins/model-apps/engine/transport/throwaway-sdk.js');
  const makerSdk = { createNodeWorkspaceStorage: (dir) => ({ dir }), createMakerSdk: (options) => ({ options }) };
  const ports = (scratch) => ({ scratch, loadMakerSdk: () => makerSdk, createAzHttpClient: () => ({ client: true }) });

  const ok = createMemoryScratch();
  let seen;
  const answer = await withThrowawaySdk({ env: 'https://contoso.crm.dynamics.com', prefix: 'probe-' }, async (make) => {
    seen = make().options.workspaceStorage.dir;
    assert.ok(ok.exists(seen));
    return 'read';
  }, ports(ok.port));
  assert.equal(answer, 'read');
  assert.match(seen, /\/probe-/);
  assert.equal(ok.exists(seen), false);

  // A loader that throws is inside the guard: the folder still goes.
  const broken = createMemoryScratch();
  let made;
  const port = { make: (prefix) => (made = broken.port.make(prefix)), remove: broken.port.remove };
  await assert.rejects(withThrowawaySdk({ env: 'https://contoso.crm.dynamics.com', prefix: 'probe-' }, async (m) => m(),
    { ...ports(port), loadMakerSdk: () => { throw new Error('the SDK module is broken'); } }), /the SDK module is broken/);
  assert.equal(broken.exists(made), false);
});

test('sdk-first: the pure rule reads the org host through the url port and makes its folder through scratch', async () => {
  const { createSdkFirst } = require('../../../../../../plugins/model-apps/engine/transport/sdk-first.js');
  const scratch = createMemoryScratch();
  // The whole port set is handed (a missing port is refused when the API is made); the token reads are not this read's to make.
  const unused = (name) => () => { throw new Error(`${name} is not called by a read handed its SDK and client`); };
  const api = createSdkFirst({
    url: nodePorts().url,
    auth: { getAuthTokenAsync: unused('auth.getAuthTokenAsync'), getPowerAppsTokenAsync: unused('auth.getPowerAppsTokenAsync'), powerAppsTokenFailureMessage: unused('auth.powerAppsTokenFailureMessage') },
    createAzHttpClient: () => ({}),
    scratch: scratch.port,
    loadMakerSdk: () => { throw new Error('not loaded by a read that succeeds'); },
  });
  assert.equal(api.connectivityCloudOf('https://contoso.crm.dynamics.com'), 'Public');
  assert.equal(api.connectivityCloudOf('https://contoso.crmtest.dynamics.com'), 'Test');
  assert.equal(api.connectivityCloudOf('https://contoso.crm9.dynamics.com'), 'Unsupported');
  assert.equal(api.connectivityCloudOf('not a url'), 'Unsupported');
  let dir;
  const sdkModule = { createNodeWorkspaceStorage: (d) => (dir = d), createMakerSdk: () => ({}) };
  const result = await api.sdkFirst('https://contoso.crm.dynamics.com', { fromSdk: async () => 'from the SDK', fromPac: async () => 'never', refusal: () => null }, { sdkModule, httpClient: {} });
  assert.deepEqual(result, { source: 'sdk', value: 'from the SDK' });
  assert.match(dir, /\/sdk-first-/);
  assert.equal(scratch.exists(dir), false);
});

test('power-apps-service-client: the pure client refuses what the url port cannot parse before it reads a token', async () => {
  const { createPowerAppsServiceClient, URL_REFUSED } = require('../../../../../../plugins/model-apps/engine/transport/power-apps-service-client.js');
  let tokenReads = 0;
  const client = createPowerAppsServiceClient({ getToken: () => { tokenReads += 1; return 'token'; }, tokenFailureMessage: () => 'none', request: async () => ({ statusCode: 200, body: '{}' }) },
    { url: { parse: () => null } });
  await assert.rejects(client.get('https://api.bap.microsoft.com/x'), (err) => err.code === URL_REFUSED);
  assert.equal(tokenReads, 0);
  const read = createPowerAppsServiceClient({ getToken: () => 'token', tokenFailureMessage: () => 'none', request: async () => ({ statusCode: 200, body: '{"ok":true}' }) },
    { url: nodePorts().url });
  assert.deepEqual((await read.get('https://api.bap.microsoft.com/x')).body, { ok: true });
});
