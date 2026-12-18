'use strict'; // @test area=hosts layer=unit kind=behaviour
// The SDK's authoring session claims its workspace storage OBJECT until it is disposed: a second session on the same object
// is refused with SESSION_STORAGE_IN_USE (the SDK's migration guide, "Dispose the session"). The retired SDK had no lifecycle, and the plugin's
// callers make an SDK per operation and never dispose it. This holds why that stays safe on the SDK: the plugin's factory
// (host/maker-sdk.js) hands every SDK its own guarded wrapper of the storage it is given, so no two sessions ever share a storage
// object — even when a caller passes the same one twice, or several operations in one process open the same workspace folder.
// The session an undisposed SDK keeps is subscribed only to its own connection (the compatibility entry makes one per SDK), so
// it is released with the SDK.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const bundle = require('../../../../../plugins/model-apps/scripts/host/sdk-bundle.js');
const { createMakerSdk, createNodeWorkspaceStorage } = require('../../../../../plugins/model-apps/scripts/host/maker-sdk.js');

const ENV = 'https://contoso.crm.dynamics.com';
const httpClient = {
  get: async () => ({ status: 200, headers: {}, body: { value: [] } }),
  post: async () => ({ status: 204, headers: {}, body: {} }),
  patch: async () => ({ status: 204, headers: {}, body: {} }),
  put: async () => ({ status: 204, headers: {}, body: {} }),
  delete: async () => ({ status: 204, headers: {}, body: {} }),
};

function withDir(run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-session-lifetime-'));
  return Promise.resolve().then(() => run(dir)).finally(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
}

test('the bare compatibility factory refuses a second live session on one storage object, and dispose releases it', () => withDir(async (dir) => {
  const storage = createNodeWorkspaceStorage(dir);
  const first = bundle.createMakerSdk({ workspaceStorage: storage, instanceUrl: ENV, httpClient });
  assert.throws(() => bundle.createMakerSdk({ workspaceStorage: storage, instanceUrl: ENV, httpClient }), (err) => err.code === 'SESSION_STORAGE_IN_USE');
  first.dispose();
  const again = bundle.createMakerSdk({ workspaceStorage: storage, instanceUrl: ENV, httpClient });
  again.dispose();
}));

test('the plugin\'s factory gives every SDK its own storage wrapper, so undisposed SDKs over one storage object or one folder all work', () => withDir(async (dir) => {
  const storage = createNodeWorkspaceStorage(dir);
  // Never disposed, as the plugin's callers make them: one storage object twice, then a fresh storage over the same folder.
  const made = [
    createMakerSdk({ workspaceStorage: storage, instanceUrl: ENV, httpClient }),
    createMakerSdk({ workspaceStorage: storage, instanceUrl: ENV, httpClient }),
    createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(dir), instanceUrl: ENV, httpClient }),
  ];
  for (const sdk of made) await sdk.initWorkspace();
  assert.ok(fs.existsSync(path.join(dir, 'manifest.json')), 'the workspace was prepared');
  for (const sdk of made) assert.deepEqual(await sdk.listArtifacts('view'), [], 'each one reads the shared folder');
}));
