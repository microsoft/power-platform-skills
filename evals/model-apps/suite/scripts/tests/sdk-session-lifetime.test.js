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

// The hold of a new app's record (transport/sensitive-configuration.js holdAppRecords) stands between the SDK and the storage. Off (a wrapper for each session): a second live
// session is never refused, whether a caller gives the storage or the wrapper.
test('one storage is held by one wrapper, and no session shares or loses the hold of another', () => withDir(async (dir) => {
  const { holdAppRecords, HOLD_APP_RECORD } = require('../../../../../plugins/model-apps/engine/transport/sensitive-configuration.js');
  const storage = createNodeWorkspaceStorage(dir);
  const { storage: wrapper } = holdAppRecords(storage);
  const open = (workspaceStorage) => bundle.createMakerSdk({ workspaceStorage, instanceUrl: ENV, httpClient });
  const inUse = (given) => assert.throws(() => open(given), (err) => err.code === 'SESSION_STORAGE_IN_USE');
  const header = ['.metadata', 'apps', 'a.meta.json'];
  const onDisk = () => fs.existsSync(path.join(dir, '.metadata', 'apps', 'a.meta.json'));

  const first = open(storage);
  const held = first[HOLD_APP_RECORD]();
  await wrapper.writeTextAtomic(header, 'of the first');
  for (const given of [storage, wrapper]) inUse(given);
  assert.deepEqual([await wrapper.readText(header), onDisk()], ['of the first', false], 'a session that was refused took nothing from the hold of the live one');

  // Disposed in the middle of its push: the next session reads what the workspace holds, and holds for itself; what the first held is still its own to write or to drop.
  first.dispose();
  const second = open(wrapper);
  assert.equal(await wrapper.readText(header), null, 'the second session does not see it');
  const its = second[HOLD_APP_RECORD]();
  await wrapper.writeTextAtomic(header, 'of the second');
  await held.confirm();
  assert.deepEqual([fs.readFileSync(path.join(dir, '.metadata', 'apps', 'a.meta.json'), 'utf8'), await wrapper.readText(header)], ['of the first', 'of the second'], 'each has its own');
  its.drop();
  await its.confirm();
  assert.equal(await wrapper.readText(header), 'of the first', 'and what was dropped is not written');
  second.dispose();

  // Two storages, the plugin's factory's way: two holds.
  const [a, b] = [createNodeWorkspaceStorage(dir), createNodeWorkspaceStorage(dir)].map((own) => holdAppRecords(own));
  a.hold();
  await a.storage.writeTextAtomic(header, 'of a');
  b.release();
  assert.deepEqual([await a.storage.readText(header), await b.storage.readText(header)], ['of a', 'of the first']);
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
