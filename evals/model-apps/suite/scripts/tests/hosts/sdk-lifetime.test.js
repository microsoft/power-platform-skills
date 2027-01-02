'use strict'; // @test area=hosts layer=unit kind=behaviour
// Every SDK instance this plugin makes is ended (disposed) where its folder is removed (engine/transport/sdk-lifetime.js). The bundled SDK's authoring
// session claims the workspace storage it is given, and its subscription to the connection's writes, until it is disposed; an instance that is
// dropped without that keeps both for the life of the process. Driven with stand-in SDKs that record their disposal, and with the real bundle
// for the claim itself. Works in a temp folder of its own (helpers/own-temp-folder.js), as tests/throwaway-sdk.test.js does.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
require('../helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { disposeSdk } = require('../../../../../../plugins/model-apps/engine/transport/sdk-lifetime.js');
const { withThrowawaySdk } = require('../../../../../../plugins/model-apps/scripts/host/throwaway-sdk.js');
const { sdkFirst } = require('../../../../../../plugins/model-apps/scripts/host/sdk-first.js');

const ENV = 'https://contoso.crm.dynamics.com';

// A stand-in for host/maker-sdk.js whose instances record whether they were disposed, and whether their folder was still there then.
function recordingModule() {
  const made = [];
  return {
    made,
    module: {
      createNodeWorkspaceStorage: (dir) => ({ dir }),
      createMakerSdk: (cfg) => {
        const sdk = { disposed: 0, folderAtDispose: null, dispose() { this.disposed += 1; this.folderAtDispose = fs.existsSync(cfg.workspaceStorage.dir); } };
        made.push(sdk);
        return sdk;
      },
    },
  };
}

test('disposeSdk ends an instance once, leaves a double without dispose alone, and never throws (a session still at work refuses)', () => {
  let calls = 0;
  assert.strictEqual(disposeSdk({ dispose: () => { calls += 1; } }), true);
  assert.strictEqual(calls, 1);
  assert.strictEqual(disposeSdk({}), false);
  assert.strictEqual(disposeSdk(undefined), false);
  assert.strictEqual(disposeSdk({ dispose: () => { throw Object.assign(new Error('in use'), { code: 'SESSION_IN_USE' }); } }), false);
});

// The entries' own folders (host/temp-workspace.js sdkWorkspace): what an entry holds is ended before the folder goes, and the removal either
// fails as the remove call it replaced did, or — a quiet cleanup, for one that must not hide the run's own failure — never throws.
test('sdkWorkspace ends every held instance once, before its folders go, and removes the folders strictly or quietly', () => {
  const { sdkWorkspace } = require('../../../../../../plugins/model-apps/scripts/host/temp-workspace.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lifetime-ws-'));
  try {
    const dirs = ['a', 'b'].map((name) => fs.mkdirSync(path.join(root, name), { recursive: true }) || path.join(root, name));
    const seen = [];
    const instance = () => ({ disposed: 0, dispose() { this.disposed += 1; seen.push(dirs.every((dir) => fs.existsSync(dir))); } });
    const ws = sdkWorkspace(dirs);
    const first = instance();
    const second = instance();
    assert.strictEqual(ws.holdSdk(first), first, 'hold hands the instance back');
    ws.holdSdk(second);
    ws.cleanup();
    assert.deepStrictEqual([first.disposed, second.disposed], [1, 1]);
    assert.deepStrictEqual(seen, [true, true], 'each instance is ended while its folders are still there');
    assert.ok(dirs.every((dir) => !fs.existsSync(dir)), 'both folders are removed');
    ws.cleanup();
    assert.deepStrictEqual([first.disposed, second.disposed], [1, 1], 'a second cleanup ends nothing again');

    const removals = [];
    const failing = sdkWorkspace(path.join(root, 'c'), { rmSync: (dir) => { removals.push(dir); throw Object.assign(new Error('busy'), { code: 'EBUSY' }); } });
    const held = failing.holdSdk(instance());
    assert.throws(() => failing.cleanup(), /busy/, 'cleanup fails as the rmSync it replaced did');
    assert.strictEqual(held.disposed, 1, 'the instance is ended even though the folder could not go');
    assert.doesNotThrow(() => failing.cleanup({ quietly: true }));
    assert.deepStrictEqual(removals, [path.join(root, 'c'), path.join(root, 'c')]);
    assert.doesNotThrow(() => sdkWorkspace(path.join(root, 'd')).cleanup({ quietly: true }), 'nothing held, nothing there: quiet');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('withThrowawaySdk ends every instance make() returned, before the folder goes — when the run succeeds and when it throws', async () => {
  for (const fails of [false, true]) {
    const { module, made } = recordingModule();
    const run = withThrowawaySdk({ env: ENV, prefix: 'lifetime-', httpClient: {}, deps: { makerSdk: module } }, async (make) => {
      make();
      make({ languageCode: 1036 });
      if (fails) throw new Error('the run failed');
      return 'answer';
    });
    if (fails) await assert.rejects(run, /the run failed/);
    else assert.strictEqual(await run, 'answer');
    assert.strictEqual(made.length, 2);
    for (const sdk of made) {
      assert.strictEqual(sdk.disposed, 1, 'each instance is ended exactly once');
      assert.strictEqual(sdk.folderAtDispose, true, 'and before its folder is removed');
    }
  }
});

test('sdkFirst ends its instance before its folder goes — after an answer and after a refusal that falls back to pac', async () => {
  for (const refuse of [false, true]) {
    const { module, made } = recordingModule();
    const plan = {
      fromSdk: async () => { if (refuse) throw Object.assign(new Error('not served'), { code: 'NOT_SERVED' }); return 'sdk'; },
      refusal: (error) => (error.code === 'NOT_SERVED' ? { code: error.code, message: error.message } : null),
      fromPac: async () => 'pac',
    };
    const result = await sdkFirst(ENV, plan, { sdkModule: module, httpClient: {} });
    assert.strictEqual(result.source, refuse ? 'pac' : 'sdk');
    assert.strictEqual(made.length, 1);
    assert.strictEqual(made[0].disposed, 1);
    assert.strictEqual(made[0].folderAtDispose, true);
  }
});

// The claim itself, in the real bundle (host/sdk-bundle.js, the compatibility entry host/maker-sdk.js wraps): a second instance over the SAME
// storage object is refused until the first is disposed. host/maker-sdk.js hands each instance a storage wrapper of its own, so the plugin
// never meets that refusal — what disposal releases there is the claim and the write subscription an instance would otherwise hold for the
// life of the process, and a disposed instance then refuses every call.
test('the bundled SDK holds its storage until disposed, and a disposed instance refuses work', async () => {
  const bundle = require('../../../../../../plugins/model-apps/scripts/host/sdk-bundle.js');
  const { createMakerSdk, createNodeWorkspaceStorage } = require('../../../../../../plugins/model-apps/scripts/host/maker-sdk.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lifetime-real-'));
  const httpClient = { get: async () => { throw new Error('no request expected'); } };
  try {
    const storage = bundle.createNodeWorkspaceStorage(dir);
    const make = () => bundle.createMakerSdk({ workspaceStorage: storage, instanceUrl: ENV, httpClient });
    const first = make();
    assert.throws(make, (error) => error && error.code === 'SESSION_STORAGE_IN_USE');
    assert.strictEqual(disposeSdk(first), true);
    assert.strictEqual(disposeSdk(make()), true, 'accepted once the first is ended');
    const plugin = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(dir), instanceUrl: ENV, httpClient });
    assert.strictEqual(disposeSdk(plugin), true);
    await assert.rejects(async () => { await plugin.initWorkspace(); }, (error) => error && error.code === 'SESSION_DISPOSED');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// The census: a production file that makes an instance ends it. A new creation site that forgets is named here, not found as a leak.
test('every production file that makes an SDK instance also ends it', () => {
  const root = path.join(PLUGIN_ROOT, 'scripts');
  const files = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (['tests', 'vendor', 'node_modules', '_vendor-build'].includes(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.js')) files.push(full);
    }
  };
  walk(root);
  // Creation sites move into engine/ as modules are folded there (push-preview did); walking only scripts/ would
  // drop them from the census exactly when they move.
  walk(path.join(PLUGIN_ROOT, 'engine'));
  // Comments name the call too (`createMakerSdk({ typescript })`); only code counts.
  const code = (file) => fs.readFileSync(file, 'utf8').split(/\r?\n/).filter((line) => !/^\s*(\/\/|\*)/.test(line)).join('\n');
  // host/maker-sdk.js is the factory itself (its `createMakerSdk(` calls are the bundle's): it makes no instance it keeps.
  const makers = files.filter((file) => path.basename(file) !== 'maker-sdk.js' && /\bcreateMakerSdk\(\s*\{/.test(code(file)));
  assert.ok(makers.length >= 10, `expected the known creation sites, found ${makers.length}`);
  // Ended by disposeSdk, by the instance's own dispose(), or held by the sdkWorkspace that ends it where its folder goes (holdSdk).
  const unended = makers.filter((file) => !/\bdisposeSdk\(|\.dispose\(\)|\bholdSdk\b/.test(code(file))).map((file) => path.relative(root, file));
  assert.deepStrictEqual(unended, []);
});
