'use strict'; // @test area=hosts layer=unit kind=behaviour
// The Node `storage` adapter (scripts/host/node/storage.js) held to the engine's storage contract: the shared conformance cases
// (engine/tests/port-conformance/storage.js) run against it over real folders, and the behaviour those cases cannot reach from
// outside — role × purpose under each profile, the bounds of a temporary open, a failed open that cleans up after itself, the
// drain before a release, a real restart in another process, the owner / child order of a session over the storage, the SDK's
// own drain of a call the run did not wait for (with the real SDK), and the byte budget under calls that overlap or fail.
//
// Every folder is made in this test's own folder of the OS temp directory and removed at the end. Nothing here wires the adapter
// into a production path: these tests are its only caller.

const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { registerStorageConformance } = require('../../../engine/tests/port-conformance/storage.js');
const { checkStorage, checkStorageOpened } = require('../../../../../../plugins/model-apps/engine/ports/storage.js');
const { createCancelController } = require('../../../../../../plugins/model-apps/engine/ports/cancel.js');
const { createNodeStorage, withStorageSession, budgeted, TEMPORARY_PREFIX } = require('../../../../../../plugins/model-apps/scripts/host/node/storage.js');
const { createNodeWorkspaceStorage, createMakerSdk } = require('../../../../../../plugins/model-apps/scripts/host/maker-sdk.js');

const ADAPTER = path.join(PLUGIN_ROOT, 'scripts', 'host', 'node', 'storage.js');
const KEY = Object.freeze(['apply', 'kept.json']);
const roots = [];
// A folder of this test's own, for the persistent workspace of one case.
function rootFolder() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'node-storage-test-'));
  roots.push(dir);
  return dir;
}
test.after(() => { for (const dir of roots) fs.rmSync(dir, { recursive: true, force: true }); });

// The temporary folders an adapter made and has not removed, seen on the disk rather than through the adapter's own count.
const madeFolders = (made) => made.filter((dir) => fs.existsSync(dir));
// An adapter whose temporary folders are recorded as they are made, and whose next workspace construction can be failed.
// They are made under a folder of this test's own, so one left by a failed case goes with the rest at the end.
function recordingStorage(options = {}) {
  const made = [];
  const plan = { fail: false };
  const temp = rootFolder();
  const storage = createNodeStorage({
    profile: 'local', workspaceDir: rootFolder(), ...options,
    deps: {
      makeTempWorkspace: (prefix) => { const dir = fs.mkdtempSync(path.join(temp, prefix)); made.push(dir); return dir; },
      createWorkspaceStorage: (dir) => {
        if (plan.fail) { plan.fail = false; throw new Error('workspace construction failed (test)'); }
        return (options.wrap || ((s) => s))(createNodeWorkspaceStorage(dir));
      },
      ...(options.deps || {}),
    },
  });
  return { storage, made, plan };
}

registerStorageConformance('node storage', async () => {
  const { storage, made, plan } = recordingStorage();
  return {
    port: storage.port,
    allocated: () => storage.state().allocated,
    inject: (target, how) => { assert.equal(target, 'storage.open'); assert.deepEqual(how, { fail: true }); plan.fail = true; },
    finish: async ({ misuse }) => {
      const state = storage.state();
      assert.equal(state.refused, misuse, 'the calls the adapter refused are exactly the ones the case made on purpose');
      assert.equal(state.live, 0, 'every open was released');
      assert.equal(state.allocated, 0);
      assert.deepEqual(madeFolders(made), [], 'no temporary folder is left on the disk');
    },
  };
});

test('role × purpose: only the local profile with a workspace folder serves apply, and only under the provision role', async () => {
  const local = createNodeStorage({ profile: 'local', workspaceDir: rootFolder() });
  assert.deepEqual(checkStorage(local.port), []);
  assert.deepEqual([...local.port.purposes], ['apply', 'preview', 'isolated-read', 'scratch']);
  const hosting = createNodeStorage({ profile: 'hosting', workspaceDir: rootFolder() });
  assert.deepEqual([...hosting.port.purposes], ['preview', 'isolated-read', 'scratch']);
  const noFolder = createNodeStorage({ profile: 'local' });
  assert.deepEqual([...noFolder.port.purposes], ['preview', 'isolated-read', 'scratch']);
  await assert.rejects(hosting.port.open({ role: 'provision', purpose: 'apply' }), /not one this host serves/);
  await assert.rejects(local.port.open({ role: 'scratch', purpose: 'apply' }), TypeError);
  await assert.rejects(local.port.open({ role: 'provision', purpose: 'apply', extra: true }), TypeError);
  assert.equal(hosting.state().refused, 1);
  assert.equal(local.state().refused, 2);
  // Every temporary purpose opens under either role.
  for (const purpose of ['preview', 'isolated-read', 'scratch']) {
    for (const role of ['provision', 'scratch']) {
      const opened = await hosting.port.open({ role, purpose });
      assert.deepEqual(checkStorageOpened(opened), []);
      await opened.release();
    }
  }
  assert.throws(() => createNodeStorage({ profile: 'elsewhere' }), TypeError);
  assert.throws(() => createNodeStorage({ profile: 'local', workspaceDir: 'relative/folder' }), TypeError);
  assert.throws(() => createNodeStorage({ profile: 'local', maxTemporary: 0 }), TypeError);
});

test('apply is the caller\'s workspace folder itself, kept after release, and open once at a time', async () => {
  const workspaceDir = rootFolder();
  const { port, state } = createNodeStorage({ profile: 'local', workspaceDir });
  const first = await port.open({ role: 'provision', purpose: 'apply' });
  await assert.rejects(port.open({ role: 'provision', purpose: 'apply' }), /already open/);
  await first.storage.writeTextAtomic(KEY, '{"kept":1}');
  await first.release();
  assert.equal(fs.readFileSync(path.join(workspaceDir, ...KEY), 'utf8'), '{"kept":1}', 'the same file format, in the caller\'s folder');
  const again = await port.open({ role: 'provision', purpose: 'apply' });
  assert.equal(await again.storage.readText(KEY), '{"kept":1}');
  await again.release();
  assert.equal(state().allocated, 0, 'the persistent workspace is not a temporary allocation');
});

test('a restart: what one process wrote to apply, a new process reads; what it wrote to a temporary workspace is gone', () => {
  const workspaceDir = rootFolder();
  const script = (body) => `
    const { createNodeStorage } = require(${JSON.stringify(ADAPTER)});
    (async () => {
      const { port, state } = createNodeStorage({ profile: 'local', workspaceDir: ${JSON.stringify(workspaceDir)} });
      ${body}
    })().catch((e) => { console.error(e); process.exit(1); });`;
  const run = (body) => {
    const out = spawnSync(process.execPath, ['-e', script(body)], { encoding: 'utf8', env: process.env, timeout: 60000 });
    assert.equal(out.status, 0, out.stderr);
    return out.stdout.trim();
  };
  const tempDir = run(`
    const apply = await port.open({ role: 'provision', purpose: 'apply' });
    await apply.storage.writeTextAtomic(['apply', 'kept.json'], 'survives');
    await apply.release();
    const scratch = await port.open({ role: 'scratch', purpose: 'scratch' });
    await scratch.storage.writeTextAtomic(['apply', 'kept.json'], 'temporary');
    process.stdout.write(state().folders[0]);
    // The process ends without releasing the scratch workspace: the end of the process removes it (host/temp-workspace.js).`);
  assert.ok(tempDir && path.isAbsolute(tempDir));
  assert.ok(!tempDir.startsWith(workspaceDir), 'a temporary workspace is never inside the persistent one');
  assert.equal(fs.existsSync(tempDir), false, 'the temporary workspace went with the process that made it');
  assert.equal(run(`
    const apply = await port.open({ role: 'provision', purpose: 'apply' });
    process.stdout.write(String(await apply.storage.readText(['apply', 'kept.json'])));
    await apply.release();`), 'survives');
});

test('temporary opens are bounded: a count of live opens and a byte budget per workspace, refused before anything is made', async () => {
  const { storage, made } = recordingStorage({ maxTemporary: 1, maxTemporaryBytes: 10 });
  const one = await storage.port.open({ role: 'scratch', purpose: 'scratch' });
  await assert.rejects(storage.port.open({ role: 'scratch', purpose: 'preview' }), /at most 1 temporary/);
  assert.equal(made.length, 1, 'the refused open made no folder');
  await assert.rejects(one.storage.writeTextAtomic(['a.json'], '12345678901'), /byte budget/);
  assert.equal(await one.storage.readText(['a.json']), null, 'a write over the budget wrote nothing');
  await one.storage.writeTextAtomic(['a.json'], '1234567890');
  await assert.rejects(one.storage.writeTextAtomic(['b.json'], 'x'), /byte budget/);
  // A rewrite replaces the bytes it counted; a deletion frees them — by key, and by prefix.
  await one.storage.writeTextAtomic(['a.json'], '12345');
  await one.storage.writeTextAtomic(['d', 'b.json'], '12345');
  await one.storage.deleteByPrefix(['d']);
  await one.storage.writeTextAtomic(['c.json'], '12345');
  await one.storage.deleteFile(['a.json']);
  await one.storage.writeTextAtomic(['e.json'], '12345');
  // Bytes, not UTF-16 code units: five two-byte characters are ten bytes.
  await one.storage.deleteFile(['c.json']);
  await one.storage.deleteFile(['e.json']);
  await one.storage.writeTextAtomic(['f.json'], 'ééééé');
  await assert.rejects(one.storage.writeTextAtomic(['g.json'], 'é'), /byte budget/);
  await one.release();
  const two = await storage.port.open({ role: 'scratch', purpose: 'preview' });
  await two.release();
  assert.deepEqual(madeFolders(made), []);
});

test('an open whose workspace cannot be made removes the folder it made, and counts nothing', async () => {
  const { storage, made, plan } = recordingStorage();
  plan.fail = true;
  await assert.rejects(storage.port.open({ role: 'scratch', purpose: 'isolated-read' }), /workspace construction failed/);
  assert.equal(made.length, 1);
  assert.deepEqual(madeFolders(made), [], 'the folder of the failed open is gone');
  assert.deepEqual({ ...storage.state(), folders: undefined }, { allocated: 0, live: 0, refused: 0, leftover: 0, undrained: 0, folders: undefined });
});

test('a folder a failed open could not remove still counts against the bound, until a later open removes it', async () => {
  const removal = { fails: true };
  const { storage, made, plan } = recordingStorage({
    maxTemporary: 1,
    deps: { rmSync: (dir, options) => { if (removal.fails) throw Object.assign(new Error('busy (test)'), { code: 'EBUSY' }); fs.rmSync(dir, options); } },
  });
  plan.fail = true;
  await assert.rejects(storage.port.open({ role: 'scratch', purpose: 'scratch' }), /workspace construction failed/);
  assert.equal(storage.state().leftover, 1);
  plan.fail = true;
  await assert.rejects(storage.port.open({ role: 'scratch', purpose: 'scratch' }), /at most 1 temporary/);
  plan.fail = false;
  assert.equal(made.length, 1, 'no second folder was made while the first is still on the disk');
  assert.equal(madeFolders(made).length, 1, 'the count matches the disk');
  removal.fails = false;
  const opened = await storage.port.open({ role: 'scratch', purpose: 'scratch' });
  assert.equal(storage.state().leftover, 0, 'the left folder was removed before the new one was made');
  assert.equal(madeFolders(made).length, 1);
  await opened.release();
  assert.deepEqual(madeFolders(made), []);
});

test('the byte budget is kept by the key as it was when the call was made: a key changed while a delete is under way changes nothing', async () => {
  const { storage } = recordingStorage({ maxTemporaryBytes: 4 });
  const one = await storage.port.open({ role: 'scratch', purpose: 'scratch' });
  await one.storage.writeTextAtomic(['a.json'], '1234');
  const key = ['missing.json'];
  const deleting = one.storage.deleteFile(key);
  key[0] = 'a.json';
  await deleting;
  await assert.rejects(one.storage.writeTextAtomic(['c.json'], '1234'), /byte budget/, 'a.json still holds the budget');
  assert.equal(await one.storage.readText(['a.json']), '1234');
  const prefix = ['nothing'];
  const clearing = one.storage.deleteByPrefix(prefix);
  prefix[0] = 'a.json';
  await clearing;
  await assert.rejects(one.storage.writeTextAtomic(['c.json'], '1234'), /byte budget/);
  await one.release();
});

test('a persistent folder that holds the temporary root is refused before any folder is made', () => {
  for (const workspaceDir of [os.tmpdir(), path.dirname(os.tmpdir())]) {
    assert.throws(() => createNodeStorage({ profile: 'local', workspaceDir }), /temporary/, workspaceDir);
  }
  // Under the hosting profile there is no persistent folder to keep apart.
  assert.doesNotThrow(() => createNodeStorage({ profile: 'hosting', workspaceDir: os.tmpdir() }));
});

test('release drains: a write already under way finishes first, the folder goes after it, and every later call is refused', async () => {
  const gate = {};
  const held = new Promise((resolve) => { gate.open = resolve; });
  const { storage, made } = recordingStorage({
    wrap: (inner) => ({
      readText: (key) => inner.readText(key),
      writeTextAtomic: async (key, text) => { await held; return inner.writeTextAtomic(key, text); },
      deleteFile: (key) => inner.deleteFile(key),
      deleteByPrefix: (key) => inner.deleteByPrefix(key),
    }),
  });
  const opened = await storage.port.open({ role: 'scratch', purpose: 'scratch' });
  const writing = opened.storage.writeTextAtomic(['slow.json'], 'slow');
  let released = false;
  const releasing = Promise.resolve(opened.release()).then(() => { released = true; });
  await assert.rejects(opened.storage.readText(['slow.json']), /released/, 'a call after release began is refused at once');
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(released, false, 'release waits for the write under way');
  assert.deepEqual(madeFolders(made).length, 1);
  gate.open();
  await writing;
  await releasing;
  assert.deepEqual(madeFolders(made), [], 'the folder went once the write had finished');
  await assert.rejects(opened.storage.writeTextAtomic(['late.json'], 'late'), /released/);
  assert.deepEqual(madeFolders(made), [], 'a late write did not put the folder back');
  assert.equal(storage.state().refused, 2);
});

test('isolation: two temporary workspaces are two folders, neither inside the persistent one, and a release removes only its own', async () => {
  const workspaceDir = rootFolder();
  const { storage } = recordingStorage({ workspaceDir });
  const one = await storage.port.open({ role: 'scratch', purpose: 'isolated-read' });
  const two = await storage.port.open({ role: 'provision', purpose: 'preview' });
  const [dirOne, dirTwo] = storage.state().folders;
  assert.notEqual(dirOne, dirTwo);
  for (const dir of [dirOne, dirTwo]) {
    assert.ok(path.basename(dir).startsWith(TEMPORARY_PREFIX));
    assert.ok(!path.resolve(dir).startsWith(path.resolve(workspaceDir) + path.sep));
  }
  await one.storage.writeTextAtomic(['x.json'], 'one');
  assert.equal(await two.storage.readText(['x.json']), null);
  await one.release();
  assert.equal(fs.existsSync(dirOne), false);
  assert.equal(fs.existsSync(dirTwo), true, 'the other workspace is untouched');
  await two.release();
  assert.deepEqual(fs.readdirSync(workspaceDir), [], 'nothing was written to the persistent folder');
});

// A session over the storage: what an SDK instance is to its workspace. `log` shows the order of the lifecycle steps.
function sessionKit(storage) {
  const log = [];
  const make = (workspaceStorage) => {
    log.push('make');
    return { storage: workspaceStorage, dispose: () => { log.push('dispose'); } };
  };
  const childOf = (name) => (session, workspaceStorage) => {
    assert.equal(workspaceStorage, session.storage, 'a child shares the owner\'s storage');
    log.push(`make ${name}`);
    return { name, storage: workspaceStorage, dispose: () => { log.push(`dispose ${name}`); } };
  };
  const release = () => storage.state().live === 0;
  return { log, make, childOf, release };
}

test('a session: children end first, newest first; then the owner is disposed; then the storage is released — on success', async () => {
  const { storage } = recordingStorage();
  const kit = sessionKit(storage);
  const value = await withStorageSession(storage.port, { role: 'scratch', purpose: 'scratch' }, { make: kit.make }, async (session, { child }) => {
    const a = child(kit.childOf('a'));
    child(kit.childOf('b'));
    assert.equal('release' in a, false, 'a child has nothing to release with');
    await a.storage.writeTextAtomic(['s.json'], 'session');
    kit.log.push('run');
    return 42;
  });
  assert.equal(value, 42);
  assert.deepEqual(kit.log, ['make', 'make a', 'make b', 'run', 'dispose b', 'dispose a', 'dispose']);
  assert.equal(kit.release(), true);
});

test('a session: the same order on an error, which it rethrows; and a session that cannot be made releases the storage', async () => {
  const { storage, made } = recordingStorage();
  const kit = sessionKit(storage);
  const failure = new Error('the run failed');
  await assert.rejects(withStorageSession(storage.port, { role: 'scratch', purpose: 'preview' }, { make: kit.make }, async (session, { child }) => {
    child(kit.childOf('a'));
    kit.log.push('run');
    throw failure;
  }), (e) => e === failure);
  assert.deepEqual(kit.log, ['make', 'make a', 'run', 'dispose a', 'dispose']);
  assert.equal(kit.release(), true);
  await assert.rejects(withStorageSession(storage.port, { role: 'scratch', purpose: 'preview' }, { make: () => { throw new Error('no session'); } }, async () => 1), /no session/);
  assert.equal(storage.state().live, 0);
  assert.deepEqual(madeFolders(made), []);
});

test('a session: on cancellation the storage refuses at once, the run is drained, then children, owner and storage end', async () => {
  const { storage, made } = recordingStorage();
  const kit = sessionKit(storage);
  const cancel = createCancelController();
  const gate = {};
  const resume = new Promise((resolve) => { gate.open = resolve; });
  let refusedAfterCancel = null;
  const running = withStorageSession(storage.port, { role: 'scratch', purpose: 'scratch' }, { make: kit.make, cancel: cancel.signal }, async (session, { child }) => {
    const a = child(kit.childOf('a'));
    kit.log.push('run');
    await resume;
    refusedAfterCancel = await a.storage.writeTextAtomic(['late.json'], 'late').then(() => false, () => true);
    kit.log.push('run ends');
    return 'finished anyway';
  });
  await new Promise((resolve) => setImmediate(resolve));
  cancel.cancel();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(kit.log, ['make', 'make a', 'run'], 'nothing is disposed while the run still holds the session');
  gate.open();
  await assert.rejects(running, (e) => e && e.code === 'CANCELLED');
  assert.equal(refusedAfterCancel, true, 'the storage refused the run\'s write once cancelled');
  assert.deepEqual(kit.log, ['make', 'make a', 'run', 'run ends', 'dispose a', 'dispose']);
  assert.equal(storage.state().live, 0);
  assert.deepEqual(madeFolders(made), []);
  // Cancelled before it began: nothing is opened.
  await assert.rejects(withStorageSession(storage.port, { role: 'scratch', purpose: 'scratch' }, { make: kit.make, cancel: cancel.signal }, async () => 1), (e) => e && e.code === 'CANCELLED');
  assert.equal(made.length, 1);
});

test('a session cancelled while its storage is being opened starts no work: the storage is released, nothing is made', async () => {
  const { storage, made } = recordingStorage();
  const kit = sessionKit(storage);
  const cancel = createCancelController();
  const gate = {};
  const opening = new Promise((resolve) => { gate.open = resolve; });
  // A port whose open is held until the test lets it go, the cancellation landing meanwhile.
  const slowPort = { purposes: storage.port.purposes, open: async (request) => { await opening; return storage.port.open(request); } };
  const running = withStorageSession(slowPort, { role: 'scratch', purpose: 'scratch' }, { make: kit.make, cancel: cancel.signal }, async () => { kit.log.push('run'); return 1; });
  cancel.cancel();
  gate.open();
  await assert.rejects(running, (e) => e && e.code === 'CANCELLED');
  assert.deepEqual(kit.log, [], 'no session was made and nothing ran');
  assert.equal(storage.state().live, 0);
  assert.deepEqual(madeFolders(made), []);
});

test('a session: a child asked for after cancellation is refused', async () => {
  const { storage } = recordingStorage();
  const kit = sessionKit(storage);
  const cancel = createCancelController();
  let refused = null;
  await assert.rejects(withStorageSession(storage.port, { role: 'scratch', purpose: 'scratch' }, { make: kit.make, cancel: cancel.signal }, async (session, { child }) => {
    cancel.cancel();
    try { child(kit.childOf('late')); refused = false; } catch { refused = true; }
  }), (e) => e && e.code === 'CANCELLED');
  assert.equal(refused, true);
  assert.deepEqual(kit.log, ['make', 'dispose']);
  assert.equal(storage.state().live, 0);
});

test('a session: a failing unsubscribe or a refused disposal never skips the other clean-ups, and is never reported as success', async () => {
  const { storage, made } = recordingStorage();
  const kit = sessionKit(storage);
  const throwingCancel = { isCancelled: () => false, subscribe: () => () => { throw new Error('unsubscribe failed (test)'); } };
  await assert.rejects(
    withStorageSession(storage.port, { role: 'scratch', purpose: 'scratch' }, { make: kit.make, cancel: throwingCancel }, async (session, { child }) => { child(kit.childOf('a')); return 1; }),
    /could not be ended cleanly/,
  );
  assert.deepEqual(kit.log, ['make', 'make a', 'dispose a', 'dispose'], 'every disposal still ran');
  assert.equal(storage.state().live, 0, 'and the storage was still released');
  // A session that refuses to be disposed (the SDK does while a call is under way): the run's value is not handed back.
  const busy = (workspaceStorage) => ({ storage: workspaceStorage, dispose: () => { throw new Error('busy (test)'); } });
  await assert.rejects(withStorageSession(storage.port, { role: 'scratch', purpose: 'preview' }, { make: busy }, async () => 1), (e) => /could not be ended cleanly/.test(e.message) && e.errors.some((c) => /busy/.test(c.message)));
  assert.equal(storage.state().live, 0);
  // The run's own failure is kept over a clean-up failure.
  const failure = new Error('the run failed');
  await assert.rejects(withStorageSession(storage.port, { role: 'scratch', purpose: 'preview' }, { make: busy }, async () => { throw failure; }), (e) => e === failure);
  // Neither refused session is shown disposed, so neither folder is removed: each is kept undrained (see the undrained cases).
  assert.deepEqual(madeFolders(made), made.slice(1));
  assert.deepEqual([storage.state().undrained, storage.state().leftover], [2, 0]);
});

// ---- the temporary folders as the adapter makes and removes them by default --------------------------------------------------
// In a child process whose temp folder is one of this test's own, so the plugin's folder these opens use is the test's alone.
// A failure in the child exits 3, so it is never mistaken for a kill (which Windows reports as exit code 1).
function inOwnTemp(body) {
  const temp = rootFolder();
  const lib = path.join(PLUGIN_ROOT, 'scripts', 'host', 'temp-workspace.js');
  const script = `
    const fs = require('node:fs'); const path = require('node:path');
    const { createNodeStorage } = require(${JSON.stringify(ADAPTER)});
    const tw = require(${JSON.stringify(lib)});
    (async () => { ${body} })().catch((e) => { console.error(e); process.exit(3); });`;
  const env = { ...process.env, TEMP: temp, TMP: temp, TMPDIR: temp };
  const out = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8', env, timeout: 120000, windowsHide: true });
  return { temp, out, deps: { os: { tmpdir: () => temp } } };
}

test('by default a temporary folder is made strictly — in the plugin\'s own temp folder, recorded — and forgotten only once it is gone: two hundred opens leave nothing', () => {
  const { temp, out } = inOwnTemp(`
    const { port } = createNodeStorage({ profile: 'local' });
    const parent = tw.workspaceParent();
    const seen = [];
    for (let i = 0; i < 200; i += 1) {
      const opened = await port.open({ role: 'scratch', purpose: 'scratch' });
      await opened.storage.writeTextAtomic(['f.json'], String(i));
      const dir = fs.readdirSync(parent).map((name) => path.join(parent, name)).find((p) => !seen.includes(p));
      seen.push(dir);
      if (!tw.isRegisteredWorkspace(dir) || !fs.existsSync(path.join(dir, tw.OWNER_FILE))) throw new Error('not recorded and registered: ' + dir);
      await opened.release();
    }
    process.stdout.write(JSON.stringify({ registered: seen.filter(tw.isRegisteredWorkspace).length, distinct: new Set(seen).size, left: fs.readdirSync(parent) }));`);
  assert.equal(out.status, 0, out.stderr);
  assert.deepEqual(JSON.parse(out.stdout), { registered: 0, distinct: 200, left: [] });
  assert.deepEqual(fs.readdirSync(temp), [], 'and the plugin\'s folder went with the process');
});

test('a plugin\'s temp folder that cannot be used refuses the open — a temporary folder is never made in the plain temp folder', () => {
  const { temp, out } = inOwnTemp(`
    fs.writeFileSync(tw.workspaceParent(), 'a file where the plugin\\'s folder would be');
    const { port, state } = createNodeStorage({ profile: 'local' });
    await port.open({ role: 'scratch', purpose: 'scratch' }).then(() => { throw new Error('opened'); }, () => {});
    process.stdout.write(JSON.stringify(state()));`);
  assert.equal(out.status, 0, out.stderr);
  assert.equal(JSON.parse(out.stdout).allocated, 0);
  assert.equal(fs.readdirSync(temp).length, 1, 'nothing but the file the test put there');
});

test('REAL KILL: a process killed while it holds a temporary workspace leaves a folder the next run\'s sweep removes', () => {
  const { sweepDeadWorkspaces } = require('../../../../../../plugins/model-apps/scripts/host/temp-workspace.js');
  const { out, deps } = inOwnTemp(`
    const { port, state } = createNodeStorage({ profile: 'local' });
    const opened = await port.open({ role: 'scratch', purpose: 'scratch' });
    await opened.storage.writeTextAtomic(['page.json'], 'the page source');
    process.stdout.write(state().folders[0] + '\\n');
    process.kill(process.pid, 'SIGKILL');
    process.stdout.write('ALIVE AFTER THE KILL');`);
  // It was started, and it ended by the kill: POSIX reports the signal; Windows ends it with exit code 1 (TerminateProcess).
  assert.equal(out.error, undefined, 'the child process was started');
  if (process.platform === 'win32') assert.deepEqual([out.status, out.signal], [1, null], out.stderr);
  else assert.deepEqual([out.status, out.signal], [null, 'SIGKILL'], out.stderr);
  assert.equal(out.stderr, '');
  // The boundary: it reached the kill holding a recorded workspace with its write in it, and ran nothing after it.
  assert.ok(!out.stdout.includes('ALIVE AFTER THE KILL'));
  const dir = out.stdout.trim();
  assert.ok(dir && fs.existsSync(path.join(dir, 'page.json')), `the killed process left its workspace (${out.stderr})`);
  assert.ok(fs.existsSync(path.join(dir, require('../../../../../../plugins/model-apps/scripts/host/temp-workspace.js').OWNER_FILE)), 'recorded as its own');
  const swept = sweepDeadWorkspaces(deps);
  assert.deepEqual(swept.removed.map((r) => r.name), [path.basename(dir)]);
  assert.equal(fs.existsSync(dir), false);
});

test('a release whose folder will not go keeps it recorded and registered — a leftover the next open removes — and does not forget it', async (t) => {
  if (process.platform !== 'win32' && process.getuid() === 0) { t.skip('the superuser may remove from any folder, so a removal cannot be refused'); return; }
  const temp = rootFolder();
  const { makeTempWorkspace, isRegisteredWorkspace, OWNER_FILE } = require('../../../../../../plugins/model-apps/scripts/host/temp-workspace.js');
  const made = [];
  const storage = createNodeStorage({ profile: 'local', deps: { makeTempWorkspace: (prefix) => { const dir = makeTempWorkspace(prefix, { strict: true, os: { tmpdir: () => temp } }); made.push(dir); return dir; } } });
  const opened = await storage.port.open({ role: 'scratch', purpose: 'scratch' });
  await opened.storage.writeTextAtomic(['held.json'], 'held');
  const dir = made[0];
  // A folder this user may not delete from: a real refusal of the removal (Windows: DELETE denied on the file and DELETE_CHILD on
  // the folder; POSIX: a folder it may not write).
  let undo = null;
  if (process.platform === 'win32') {
    const who = spawnSync('whoami.exe', [], { encoding: 'utf8', windowsHide: true }).stdout.trim();
    const file = path.join(dir, 'held.json');
    // The undo is in place before the first denial, so a denial that half-succeeds is still taken back.
    undo = () => { for (const target of [dir, file]) spawnSync('icacls.exe', [target, '/remove:d', who], { windowsHide: true }); };
    try {
      assert.equal(spawnSync('icacls.exe', [file, '/deny', `${who}:(D)`], { windowsHide: true }).status, 0);
      assert.equal(spawnSync('icacls.exe', [dir, '/deny', `${who}:(DC)`], { windowsHide: true }).status, 0);
    } catch (error) { undo(); throw error; }
    // A denying ACE does not stop every account: Node removes with backup semantics (libuv's fs__unlink), which a token holding the
    // restore privilege deletes past, and a hosted Windows runner's administrator removed the denied folder. The denied file is
    // removed first: if it goes, there is nothing this account cannot remove, and the test has no premise.
    let removable = false;
    try { fs.unlinkSync(file); removable = true; } catch (error) { if (error.code !== 'EPERM' && error.code !== 'EACCES') { undo(); throw error; } }
    if (removable) {
      undo();
      await opened.release();
      t.skip('this account removes past a denying ACE (it holds the restore privilege)');
      return;
    }
  } else {
    fs.chmodSync(dir, 0o500);
    undo = () => fs.chmodSync(dir, 0o700);
  }
  try {
    await opened.release();
    assert.equal(storage.state().leftover, 1);
    assert.ok(isRegisteredWorkspace(dir), 'the end of the process still knows it');
    assert.ok(fs.existsSync(path.join(dir, OWNER_FILE)), 'and a later sweep still can');
  } finally {
    undo();
  }
  const next = await storage.port.open({ role: 'scratch', purpose: 'scratch' });
  assert.equal(storage.state().leftover, 0, 'the next open removed it first');
  assert.ok(!fs.existsSync(dir) && !isRegisteredWorkspace(dir));
  await next.release();
  assert.deepEqual(madeFolders(made), []);
});

// ---- the drain, with the real SDK ---------------------------------------------------------------------------------------------
// An http client whose every request is held until the test settles it: a call the SDK starts stays under way as long as it wants.
function heldHttp() {
  const pending = [];
  const hold = () => new Promise((resolve, reject) => { pending.push({ resolve, reject }); });
  const netDown = () => Object.assign(new Error('the network is down (test)'), { code: 'ECONNRESET' });
  const client = { get: hold, post: hold, patch: hold, delete: hold, put: hold, postRaw: hold };
  return { client, pending, failAll: () => { for (const call of pending.splice(0)) call.reject(netDown()); } };
}
const until = async (condition) => {
  for (let i = 0; i < 500 && !condition(); i += 1) await new Promise((resolve) => setTimeout(resolve, 2));
  assert.ok(condition(), 'the SDK started its request');
};
const makeSdk = (http) => (workspaceStorage) => createMakerSdk({ workspaceStorage, instanceUrl: 'https://contoso.crm.dynamics.com', httpClient: http.client });

test('the drain is the SDK\'s own: a call the run did not wait for is waited for, the session disposed after it, the folder removed last', async () => {
  const { storage, made } = recordingStorage();
  const http = heldHttp();
  const log = [];
  let sdk;
  let detached;
  const value = await withStorageSession(storage.port, { role: 'scratch', purpose: 'preview' }, {
    make: (workspaceStorage) => { sdk = makeSdk(http)(workspaceStorage); return sdk; },
    dispose: (session) => {
      try { session.dispose(); } catch (error) { log.push(`refused ${error.code}`); throw error; }
      log.push(`disposed, folder there: ${fs.existsSync(made[0])}`);
    },
    // The pause between two asks is where the SDK's call ends: its request fails, as a network would.
    drain: { attempts: 5, waitMs: 0, sleep: async () => { log.push('pause'); http.failAll(); await detached; } },
  }, async (session) => {
    detached = session.fetchEntityMetadata('account').then(() => 'answered', (error) => error.code || error.message);
    await until(() => http.pending.length > 0);
    return 'the run returned';
  });
  assert.equal(value, 'the run returned');
  assert.deepEqual(log, ['refused SESSION_IN_USE', 'pause', 'disposed, folder there: true']);
  assert.deepEqual(madeFolders(made), [], 'and the folder went only after the disposal');
  await assert.rejects(sdk.fetchEntityMetadata('contact'), (e) => e && e.code === 'SESSION_DISPOSED');
  assert.equal(storage.state().live, 0);
});

test('a session the SDK still will not dispose after the last ask fails, and its folder is kept — recorded, undrained until a later open confirms the disposal', async () => {
  const temp = rootFolder();
  const { makeTempWorkspace, isRegisteredWorkspace, OWNER_FILE } = require('../../../../../../plugins/model-apps/scripts/host/temp-workspace.js');
  const made = [];
  const storage = createNodeStorage({ profile: 'local', deps: { makeTempWorkspace: (prefix) => { const dir = makeTempWorkspace(prefix, { strict: true, os: { tmpdir: () => temp } }); made.push(dir); return dir; } } });
  const http = heldHttp();
  let asks = 0;
  let sdk;
  let detached;
  await assert.rejects(withStorageSession(storage.port, { role: 'scratch', purpose: 'scratch' }, {
    make: (workspaceStorage) => { sdk = makeSdk(http)(workspaceStorage); return sdk; },
    dispose: (session) => { asks += 1; session.dispose(); },
    drain: { attempts: 3, waitMs: 0, sleep: async () => {} },
  }, async (session) => {
    detached = session.fetchEntityMetadata('account').then(() => 'answered', (error) => error.code || error.message);
    await until(() => http.pending.length > 0);
    return 1;
  }), (e) => e instanceof AggregateError && e.errors.some((c) => c.code === 'SESSION_IN_USE'));
  assert.equal(asks, 4, 'asked once, then again each of the three attempts');
  const dir = made[0];
  assert.ok(fs.existsSync(dir), 'the folder the SDK may still be using was not removed');
  assert.ok(isRegisteredWorkspace(dir) && fs.existsSync(path.join(dir, OWNER_FILE)), 'it is still this run\'s, for the end of the process and a later sweep');
  assert.deepEqual({ live: storage.state().live, undrained: storage.state().undrained, leftover: storage.state().leftover }, { live: 0, undrained: 1, leftover: 0 });
  http.failAll();
  assert.match(await detached, /./);
  const next = await storage.port.open({ role: 'scratch', purpose: 'scratch' });
  assert.equal(asks, 5, 'the next open asked again, and the disposal landed');
  assert.ok(!fs.existsSync(dir) && !isRegisteredWorkspace(dir), 'and only then removed the folder');
  await next.release();
  await assert.rejects(sdk.fetchEntityMetadata('contact'), (e) => e && e.code === 'SESSION_DISPOSED');
  assert.deepEqual(madeFolders(made), []);
});

test('a refusal that is not SESSION_IN_USE ends the drain at once, but is not a disposal: the folder is kept undrained and the next open asks again', async () => {
  const { storage, made } = recordingStorage();
  let asks = 0;
  let refuses = true;
  const refusing = (workspaceStorage) => ({ storage: workspaceStorage, dispose: () => { asks += 1; if (refuses) throw Object.assign(new Error('refused (test)'), { code: 'OTHER' }); } });
  await assert.rejects(withStorageSession(storage.port, { role: 'scratch', purpose: 'scratch' }, { make: refusing, drain: { attempts: 5, waitMs: 0, sleep: async () => {} } }, async () => 1), AggregateError);
  assert.equal(asks, 1, 'asked once: only SESSION_IN_USE is asked again');
  assert.deepEqual(madeFolders(made), [made[0]], 'a session not shown disposed keeps its folder');
  assert.deepEqual([storage.state().undrained, storage.state().leftover], [1, 0]);
  const still = await storage.port.open({ role: 'scratch', purpose: 'scratch' });
  assert.equal(asks, 2, 'the next open asked the session again');
  assert.ok(fs.existsSync(made[0]), 'and, refused again, did not remove its folder');
  await still.release();
  refuses = false;
  const next = await storage.port.open({ role: 'scratch', purpose: 'scratch' });
  assert.equal(asks, 3);
  assert.ok(!fs.existsSync(made[0]), 'disposed at last: the folder is an ordinary leftover, and removed');
  assert.equal(storage.state().undrained, 0);
  await next.release();
  assert.deepEqual(madeFolders(made), []);
});

// A session still at work over its folder (a call under way the SDK will not dispose under) holds that folder and its slot until a
// disposal is CONFIRMED: an expired drain proves nothing about the call. Shown after a run that returned, one that failed, and one
// that was cancelled; and for apply, whose one open is not given to a second writer while the first session may still write.
for (const ending of ['returned', 'failed', 'cancelled']) {
  test(`undrained (${ending}): the next open neither removes nor reuses the folder of a session that may still be at work, until it is disposed`, async () => {
    const temp = rootFolder();
    const { makeTempWorkspace, isRegisteredWorkspace, OWNER_FILE } = require('../../../../../../plugins/model-apps/scripts/host/temp-workspace.js');
    const made = [];
    const storage = createNodeStorage({ profile: 'local', maxTemporary: 1, deps: { makeTempWorkspace: (prefix) => { const dir = makeTempWorkspace(prefix, { strict: true, os: { tmpdir: () => temp } }); made.push(dir); return dir; } } });
    const http = heldHttp();
    const cancel = createCancelController();
    const log = [];
    let detached;
    const failure = new Error('the run failed (test)');
    await assert.rejects(withStorageSession(storage.port, { role: 'scratch', purpose: 'scratch' }, {
      make: makeSdk(http),
      cancel: cancel.signal,
      dispose: (session) => { try { session.dispose(); log.push('disposed'); } catch (error) { log.push(error.code); throw error; } },
      drain: { attempts: 1, waitMs: 0, sleep: async () => {} },
    }, async (session) => {
      detached = session.fetchEntityMetadata('account').then(() => 'answered', (error) => error.code || error.message);
      await until(() => http.pending.length > 0);
      if (ending === 'failed') throw failure;
      if (ending === 'cancelled') cancel.cancel();
      return 1;
    }), (e) => (ending === 'failed' ? e === failure : ending === 'cancelled' ? e.code === 'CANCELLED' : e instanceof AggregateError));
    assert.deepEqual(log, ['SESSION_IN_USE', 'SESSION_IN_USE'], 'asked, then once more; never confirmed');
    const dir = made[0];
    assert.deepEqual({ live: storage.state().live, undrained: storage.state().undrained, leftover: storage.state().leftover }, { live: 0, undrained: 1, leftover: 0 });
    await assert.rejects(storage.port.open({ role: 'scratch', purpose: 'scratch' }), /at most 1 temporary/, 'its slot is still taken');
    assert.ok(fs.existsSync(dir) && isRegisteredWorkspace(dir) && fs.existsSync(path.join(dir, OWNER_FILE)), 'its folder was not removed while the call is under way');
    assert.equal(made.length, 1, 'and no other folder was made in its place');
    assert.deepEqual(log.slice(2), ['SESSION_IN_USE'], 'the refused open asked the session again');
    http.failAll();
    assert.match(await detached, /./);
    const next = await storage.port.open({ role: 'scratch', purpose: 'scratch' });
    assert.deepEqual(log.slice(3), ['disposed'], 'the call over, the next open confirmed the disposal');
    assert.ok(!fs.existsSync(dir) && !isRegisteredWorkspace(dir), 'and only then removed the folder');
    assert.equal(storage.state().undrained, 0);
    await next.release();
    assert.deepEqual(madeFolders(made), []);
  });
}

test('undrained apply: the persistent workspace is not opened again while a session over it may still write', async () => {
  const workspaceDir = rootFolder();
  const storage = createNodeStorage({ profile: 'local', workspaceDir });
  const http = heldHttp();
  let detached;
  await assert.rejects(withStorageSession(storage.port, { role: 'provision', purpose: 'apply' }, { make: makeSdk(http), drain: { attempts: 0, waitMs: 0, sleep: async () => {} } }, async (session) => {
    detached = session.fetchEntityMetadata('account').then(() => 'answered', (error) => error.code || error.message);
    await until(() => http.pending.length > 0);
    return 1;
  }), AggregateError);
  assert.equal(storage.state().undrained, 1);
  await assert.rejects(storage.port.open({ role: 'provision', purpose: 'apply' }), /not yet disposed/);
  http.failAll();
  await detached;
  const again = await storage.port.open({ role: 'provision', purpose: 'apply' });
  assert.equal(storage.state().undrained, 0);
  await again.release();
  assert.ok(fs.existsSync(workspaceDir), 'the persistent folder is the caller\'s, kept');
});

// The pause between two asks is part of the drain, not a disposal: when it fails, the session was not seen disposed, so its folder
// and its slot — or the one apply open — stay reserved, as when the attempts run out.
for (const purpose of ['scratch', 'apply']) {
  test(`undrained (${purpose}): a drain whose wait itself fails keeps the folder and its slot reserved until a disposal is confirmed`, async () => {
    const { storage, made } = recordingStorage({ maxTemporary: 1 });
    const request = purpose === 'apply' ? { role: 'provision', purpose } : { role: 'scratch', purpose };
    let refuses = true;
    let asks = 0;
    const busy = () => ({ dispose: () => { asks += 1; if (refuses) throw Object.assign(new Error('in use (test)'), { code: 'SESSION_IN_USE' }); } });
    const waitFailed = new Error('the pause failed (test)');
    await assert.rejects(withStorageSession(storage.port, request, { make: busy, drain: { attempts: 5, waitMs: 0, sleep: async () => { throw waitFailed; } } }, async () => 1),
      (e) => e instanceof AggregateError && e.errors.includes(waitFailed));
    assert.equal(asks, 1, 'asked once; the wait before the next ask failed');
    assert.deepEqual([storage.state().undrained, storage.state().leftover], [1, 0]);
    if (purpose === 'apply') {
      await assert.rejects(storage.port.open(request), /not yet disposed/, 'no second writer of the persistent folder');
    } else {
      assert.deepEqual(madeFolders(made), [made[0]], 'the folder was not removed');
      await assert.rejects(storage.port.open(request), /at most 1 temporary/, 'and its slot is still taken');
      assert.equal(made.length, 1, 'no other folder was made in its place');
    }
    refuses = false;
    const next = await storage.port.open(request);
    assert.equal(storage.state().undrained, 0, 'confirmed disposed by the next open');
    await next.release();
    if (purpose !== 'apply') assert.deepEqual(madeFolders(made), []);
  });
}

// A strict make whose owner record could not be installed and whose rollback could not remove the folder leaves the folder and
// the file beside it (host/temp-workspace.js, STRICT ALLOCATION): this adapter made them, so they count against maxTemporary until
// a later open removes them — two such failures never leave two folders charged to nothing.
test('a failed open whose rollback left its folder counts it against maxTemporary, and a later open removes it — folder first, the file beside it last', async () => {
  const temp = rootFolder();
  const tw = require('../../../../../../plugins/model-apps/scripts/host/temp-workspace.js');
  const refuse = (code) => { throw Object.assign(new Error('refused (test)'), { code }); };
  const plan = { rmdir: true, record: true };
  const wrapped = {
    ...fs,
    renameSync(a, b) { if (plan.record && path.basename(b) === tw.OWNER_FILE) refuse('ENOSPC'); return fs.renameSync(a, b); },
    rmdirSync(p, ...rest) { if (plan.rmdir && path.basename(String(p)).startsWith(TEMPORARY_PREFIX)) refuse('EBUSY'); return fs.rmdirSync(p, ...rest); },
  };
  const own = { os: { tmpdir: () => temp }, fs: wrapped };
  let makes = 0;
  const storage = createNodeStorage({ profile: 'local', maxTemporary: 1, deps: {
    makeTempWorkspace: (prefix) => { makes += 1; return tw.makeTempWorkspace(prefix, { strict: true, ...own }); },
    removePartialWorkspace: (partial) => tw.removePartialWorkspace(partial, own),
  } });
  const parent = tw.workspaceParent(own);
  const ours = () => fs.readdirSync(parent).filter((name) => name.startsWith(TEMPORARY_PREFIX)).sort();
  await assert.rejects(storage.port.open({ role: 'scratch', purpose: 'scratch' }), (e) => e.code === 'ENORECORD');
  const left = ours();
  assert.equal(left.length, 2, `the folder and the file beside it: ${left.join(', ')}`);
  assert.equal(storage.state().leftover, 2, 'each counted');
  await assert.rejects(storage.port.open({ role: 'scratch', purpose: 'scratch' }), /at most 1 temporary/, 'its slot is taken: the next open is refused');
  assert.equal(makes, 1, 'before a second folder was made');
  assert.deepEqual(ours(), left, 'and the refused removal kept both');
  plan.rmdir = false;
  plan.record = false;
  const next = await storage.port.open({ role: 'scratch', purpose: 'scratch' });
  assert.equal(storage.state().leftover, 0, 'removed by the next open');
  assert.ok(!left.some((name) => ours().includes(name)), 'the folder and the file beside it are gone');
  await next.release();
  assert.deepEqual(ours(), []);
});

// Everything a strict make has made and not removed, read from the disk: the entries of the plugin's folder that are this adapter's
// (folders, the files beside them, their staged copies), and what is inside each such folder — sorted paths.
const onDiskOf = (parent) => {
  const found = [];
  for (const name of fs.readdirSync(parent).filter((entry) => entry.startsWith(TEMPORARY_PREFIX))) {
    const at = path.join(parent, name);
    found.push(at);
    if (fs.lstatSync(at).isDirectory()) for (const inner of fs.readdirSync(at)) found.push(path.join(at, inner));
  }
  return found.sort();
};
const partialPaths = (error) => (Array.isArray(error && error.partial) ? error.partial.map((item) => item.path).sort() : []);

test('a failed open whose staged copy of the file beside the folder could not be renamed nor removed names that copy and counts it, so two such opens never leave two copies charged to nothing', async () => {
  const temp = rootFolder();
  const tw = require('../../../../../../plugins/model-apps/scripts/host/temp-workspace.js');
  const plan = { stuck: true };
  const staging = (p) => /\.removing\.\d+\.[a-z0-9]+\.tmp$/.test(String(p)) && path.basename(String(p)).startsWith(TEMPORARY_PREFIX);
  const refuse = () => { throw Object.assign(new Error('refused (test)'), { code: 'EIO' }); };
  const wrapped = {
    ...fs,
    renameSync(a, b) { if (plan.stuck && staging(a)) refuse(); return fs.renameSync(a, b); },
    rmSync(p, ...rest) { if (plan.stuck && staging(p)) refuse(); return fs.rmSync(p, ...rest); },
    unlinkSync(p) { if (plan.stuck && staging(p)) refuse(); return fs.unlinkSync(p); },
  };
  const own = { os: { tmpdir: () => temp }, fs: wrapped };
  let makes = 0;
  const storage = createNodeStorage({ profile: 'local', maxTemporary: 1, deps: {
    makeTempWorkspace: (prefix) => { makes += 1; return tw.makeTempWorkspace(prefix, { strict: true, ...own }); },
    removePartialWorkspace: (partial) => tw.removePartialWorkspace(partial, own),
  } });
  const parent = tw.workspaceParent(own);
  const first = await storage.port.open({ role: 'scratch', purpose: 'scratch' }).then(() => assert.fail('the open was to fail'), (e) => e);
  assert.equal(first.code, 'ENORECORD');
  const left = onDiskOf(parent);
  assert.equal(left.length, 1, `the staged copy alone: ${left.join(', ')}`);
  assert.deepEqual(partialPaths(first), left, 'named exactly');
  assert.equal(storage.state().leftover, 1, 'and counted');
  await assert.rejects(storage.port.open({ role: 'scratch', purpose: 'scratch' }), /at most 1 temporary/, 'its slot is taken');
  assert.deepEqual([makes, onDiskOf(parent)], [1, left], 'nothing else was made');
  plan.stuck = false;
  const next = await storage.port.open({ role: 'scratch', purpose: 'scratch' });
  assert.equal(storage.state().leftover, 0, 'removed by the next open');
  assert.ok(!onDiskOf(parent).includes(left[0]));
  await next.release();
  assert.deepEqual(onDiskOf(parent), []);
});

// Every point at which a strict make can fail × every removal of its rollback failing or not. Whatever is left must be named in
// `error.partial` — exactly what the disk shows, in the order made — and each thing counts against maxTemporary until a later open
// confirms it gone. The rollback goes in the reverse order of making and stops at the first removal refused, so what is left is
// everything made up to the last thing that would not go (the file beside a folder never goes before the folder).
{
  const tw = require('../../../../../../plugins/model-apps/scripts/host/temp-workspace.js');
  const classify = (p) => {
    const base = path.basename(String(p));
    if (base === tw.OWNER_FILE) return 'record';
    if (base.startsWith(`${tw.OWNER_FILE}.`)) return 'recordTmp';
    if (!base.startsWith(TEMPORARY_PREFIX)) return null;
    if (base.endsWith(tw.REMOVING_SUFFIX)) return 'aside';
    return base.includes(`${tw.REMOVING_SUFFIX}.`) ? 'asideTmp' : 'folder';
  };
  // What each failure leaves before its rollback, in the order made. A failed write has made its staged copy (part of it: the worst case).
  const STEPS = {
    'the staged copy of the file beside is cut short': { present: ['asideTmp'], fail: { write: 'asideTmp' } },
    'the file beside will not take its name': { present: ['asideTmp'], fail: { rename: 'asideTmp' } },
    'the folder cannot be made': { present: ['aside'], fail: { mkdir: 'EIO' } },
    'the folder\'s name was taken meanwhile': { present: ['aside'], fail: { mkdir: 'EEXIST' }, retries: true },
    'the staged record is cut short': { present: ['aside', 'folder', 'recordTmp'], fail: { write: 'recordTmp' } },
    'the record will not take its name': { present: ['aside', 'folder', 'recordTmp'], fail: { rename: 'recordTmp' } },
  };
  const left = (present, stuck) => {
    for (let k = present.length - 1; k >= 0; k -= 1) if (stuck.includes(present[k])) return present.slice(0, k + 1);
    return [];
  };
  for (const [stepName, { present, fail, retries }] of Object.entries(STEPS)) {
    for (const stuck of [[], ...present.map((item) => [item]), present.length > 1 ? present : null].filter(Boolean)) {
      const expected = left(present, stuck);
      test(`strict make: ${stepName}; the removal of ${stuck.length ? stuck.join(' and ') : 'nothing'} refused → ${expected.length ? expected.join(', ') : 'nothing'} named, on the disk and counted`, async () => {
        const temp = rootFolder();
        const plan = { fail: { ...fail }, stuck: new Set(stuck) };
        const refuse = (code) => { throw Object.assign(new Error('refused (test)'), { code }); };
        const removal = (p) => { if (plan.stuck.has(classify(p))) refuse('EIO'); };
        const wrapped = {
          ...fs,
          writeFileSync(p, ...rest) {
            if (plan.fail.write && classify(p) === plan.fail.write) { delete plan.fail.write; fs.writeFileSync(p, 'pa', { flag: 'wx' }); refuse('ENOSPC'); }
            return fs.writeFileSync(p, ...rest);
          },
          renameSync(a, b) { if (plan.fail.rename && classify(a) === plan.fail.rename) { delete plan.fail.rename; refuse('EIO'); } return fs.renameSync(a, b); },
          mkdirSync(p, ...rest) { if (plan.fail.mkdir && classify(p) === 'folder') { const code = plan.fail.mkdir; delete plan.fail.mkdir; refuse(code); } return fs.mkdirSync(p, ...rest); },
          unlinkSync(p) { removal(p); return fs.unlinkSync(p); },
          rmSync(p, ...rest) { removal(p); return fs.rmSync(p, ...rest); },
          rmdirSync(p, ...rest) { removal(p); return fs.rmdirSync(p, ...rest); },
        };
        const own = { os: { tmpdir: () => temp }, fs: wrapped };
        const limit = expected.length + 1;
        const storage = createNodeStorage({ profile: 'local', maxTemporary: limit, deps: {
          makeTempWorkspace: (prefix) => tw.makeTempWorkspace(prefix, { strict: true, ...own }),
          removePartialWorkspace: (partial) => tw.removePartialWorkspace(partial, own),
        } });
        const parent = tw.workspaceParent(own);
        const request = { role: 'scratch', purpose: 'scratch' };
        const outcome = await storage.port.open(request).then((opened) => ({ opened }), (error) => ({ error }));
        if (retries && expected.length === 0) {
          // Rolled back whole: another name is drawn, and the open succeeds with nothing else on the disk.
          assert.ok(outcome.opened, 'the open succeeded under another name');
          assert.deepEqual(onDiskOf(parent).map(classify), ['folder', 'record']);
          await outcome.opened.release();
          assert.deepEqual([onDiskOf(parent), storage.state().leftover], [[], 0]);
          return;
        }
        assert.ok(outcome.error, 'the open failed');
        // (a) named exactly, in the order made, and exactly what the disk shows
        const partial = Array.isArray(outcome.error.partial) ? outcome.error.partial : [];
        assert.deepEqual(partial.map((item) => classify(item.path)), expected, 'named in the order made');
        assert.deepEqual(partial.map((item) => item.kind), expected.map((item) => (item === 'folder' ? 'folder' : 'file')));
        assert.deepEqual(partialPaths(outcome.error), onDiskOf(parent), 'what the disk shows');
        assert.equal(outcome.error.code, expected.length || !(fail.mkdir === 'EIO') ? 'ENORECORD' : 'EIO');
        // (b) each thing left counts
        assert.equal(storage.state().leftover, expected.length);
        // (c) a later open under the limit opens (the removal still refused, what is left still counted); one past it is refused
        const second = await storage.port.open(request);
        assert.deepEqual([storage.state().leftover, onDiskOf(parent).filter((p) => partialPaths(outcome.error).includes(p)).length], [expected.length, expected.length]);
        await assert.rejects(storage.port.open(request), new RegExp(`at most ${limit} temporary`), 'the leftovers and the live open fill the limit');
        plan.stuck.clear();
        await second.release();
        const third = await storage.port.open(request);
        assert.equal(storage.state().leftover, 0, 'removed by the open once they would go');
        assert.deepEqual(onDiskOf(parent).map(classify), ['folder', 'record'], 'only the live folder is left');
        await third.release();
        assert.deepEqual(onDiskOf(parent), []);
      });
    }
  }
}

// ---- the byte budget under calls that overlap -----------------------------------------------------------------------------
// A store whose every call is two moments the test chooses: when its effect lands on the "disk", and when its promise settles —
// a call may land long before it answers. `fold` makes two keys one file, as a case-folding volume does.
function steppedStore({ fold = false } = {}) {
  const files = new Map();
  const calls = [];
  const idOf = (key) => (fold ? JSON.stringify(key).toLowerCase() : JSON.stringify(key));
  const under = (id, prefix) => { const key = JSON.parse(id); return prefix.length <= key.length && prefix.every((s, i) => key[i] === (fold ? s.toLowerCase() : s)); };
  const call = (effect) => new Promise((resolve, reject) => { calls.push({ land: effect, resolve, reject }); });
  const store = {
    readText: async (key) => (files.has(idOf(key)) ? files.get(idOf(key)) : null),
    writeTextAtomic: (key, text) => call(() => { files.set(idOf(key), text); }),
    deleteFile: (key) => call(() => { files.delete(idOf(key)); }),
    deleteByPrefix: (prefix) => call(() => { for (const id of [...files.keys()]) if (under(id, prefix)) files.delete(id); }),
  };
  const onDisk = () => [...files.values()].reduce((sum, text) => sum + Buffer.byteLength(text, 'utf8'), 0);
  // What the budget asks to confirm a deletion: whether the key's file is gone from the "disk" — not whether the call answered.
  const confirm = { absent: async (key) => !files.has(idOf(key)) };
  return { store, calls, files, onDisk, confirm };
}
const flush = () => new Promise((resolve) => setImmediate(resolve));
// Every order of the events start → land → settle of each call, with each event after the one before it in the same call.
function interleavings(n) {
  const out = [];
  const walk = (next, order) => {
    if (order.length === 3 * n) { out.push(order); return; }
    for (let i = 0; i < n; i += 1) if (next[i] < 3) { const after = [...next]; after[i] += 1; walk(after, [...order, [i, next[i]]]); }
  };
  walk(new Array(n).fill(0), []);
  return out;
}

test('the budget is never below the text on the disk, whatever order overlapping writes, deletions and prefix deletions land and answer in', async () => {
  const KEY_IN = ['d', 'k.json'];
  const sets = [
    [['write', 100], ['write', 70], ['delete']],
    [['write', 100], ['delete'], ['prefix']],
    [['write', 100], ['write', 70], ['prefix']],
  ];
  const orders = interleavings(3);
  // Each call answers as it should, or one fails after its effect landed, or before it did: a failed write may have left either.
  const fates = [[0, 0, 0]];
  for (let i = 0; i < 3; i += 1) for (const fate of [1, 2]) { const f = [0, 0, 0]; f[i] = fate; fates.push(f); }
  let scenarios = 0;
  let exact = 0;
  for (const ops of sets) for (const order of orders) for (const fate of fates) {
    const disk = steppedStore();
    const { storage, counted } = budgeted(disk.store, 10_000, disk.confirm);
    const first = storage.writeTextAtomic(KEY_IN, 'x'.repeat(40));
    const before = disk.calls.shift();
    before.land(); before.resolve();
    await first;
    const started = [];
    const handles = [];
    for (const [i, step] of order) {
      if (step === 0) {
        const [kind, size] = ops[i];
        const made = kind === 'write' ? storage.writeTextAtomic(KEY_IN, 'y'.repeat(size)) : kind === 'delete' ? storage.deleteFile(KEY_IN) : storage.deleteByPrefix(['d']);
        started[i] = made.catch(() => {});
        handles[i] = disk.calls[disk.calls.length - 1];
      } else if (step === 1) {
        if (fate[i] !== 2) handles[i].land();
      } else {
        if (fate[i] === 0) handles[i].resolve(); else handles[i].reject(new Error('failed (test)'));
        await flush();
      }
      // The invariant holds at every step of the schedule, not only once everything has settled.
      assert.ok(counted() >= disk.onDisk(), `mid-schedule: counted ${counted()} < on disk ${disk.onDisk()}: ${JSON.stringify({ ops, order, fate, at: [i, step] })}`);
    }
    await Promise.all(started);
    scenarios += 1;
    assert.ok(counted() >= disk.onDisk(), `counted ${counted()} < on disk ${disk.onDisk()}: ${JSON.stringify({ ops, order, fate })}`);
    if (counted() === disk.onDisk()) exact += 1;
    // Once quiet, a deletion that answers frees what it counted: no doubt outlives the calls that caused it.
    const clearing = storage.deleteByPrefix(['d']);
    const last = disk.calls[disk.calls.length - 1];
    last.land(); last.resolve();
    await clearing;
    assert.equal(counted(), 0);
  }
  assert.equal(scenarios, 3 * orders.length * fates.length);
  assert.ok(exact > 0);
});

test('the budget: one call at a time it is exact; a failed write counts the larger text; two keys one file are counted twice; the count refuses', async () => {
  const disk = steppedStore({ fold: true });
  const { storage, counted } = budgeted(disk.store, 100, disk.confirm);
  const answer = async (made, ok = true, land = true) => {
    const call = disk.calls[disk.calls.length - 1];
    if (land) call.land();
    if (ok) call.resolve(); else call.reject(new Error('failed (test)'));
    return made.catch(() => {});
  };
  await answer(storage.writeTextAtomic(['a.json'], 'x'.repeat(30)));
  await answer(storage.writeTextAtomic(['a.json'], 'x'.repeat(20)));
  assert.equal(counted(), 20);
  await answer(storage.writeTextAtomic(['a.json'], 'x'.repeat(50)), false, false);
  assert.equal(counted(), 50, 'a failed write may have left the new text');
  await answer(storage.writeTextAtomic(['a.json'], 'x'.repeat(10)), false, true);
  assert.equal(counted(), 50, 'or the old');
  await answer(storage.deleteFile(['a.json']), false, false);
  assert.equal(counted(), 50, 'a deletion that failed frees nothing');
  await answer(storage.deleteFile(['a.json']), true, false);
  assert.equal(counted(), 50, 'nor does one that answered but did not delete: only a confirmed absence frees bytes');
  await answer(storage.deleteByPrefix(['a.json']), true, false);
  assert.equal(counted(), 50);
  await answer(storage.deleteFile(['a.json']));
  assert.equal(counted(), 0);
  await answer(storage.writeTextAtomic(['A.json'], 'x'.repeat(40)));
  await answer(storage.writeTextAtomic(['a.json'], 'x'.repeat(40)));
  assert.equal(disk.onDisk(), 40);
  assert.equal(counted(), 80, 'one file under two keys is counted twice: higher than the disk, never lower');
  await assert.rejects(storage.writeTextAtomic(['b.json'], 'x'.repeat(21)), /byte budget/);
  assert.equal(disk.calls.length, 10, 'the refused write never reached the store');
  // A write under way holds its bytes and the ones it replaces until it ends.
  const holding = storage.writeTextAtomic(['b.json'], 'x'.repeat(20));
  await assert.rejects(storage.writeTextAtomic(['c.json'], 'x'), /byte budget/);
  await answer(holding);
  assert.equal(counted(), 100);
});

test('the budget through the adapter frees bytes only for a deletion it sees on the disk: a store that answers a deletion it did not make keeps the charge', async () => {
  // The SDK's own store answers a prefix deletion whose lstat failed (and a file deletion whose existsSync answered false)
  // without deleting anything: a real folder, the real store, its lstat refused for this folder.
  const { storage, made } = recordingStorage({ maxTemporaryBytes: 100 });
  const one = await storage.port.open({ role: 'scratch', purpose: 'scratch' });
  await one.storage.writeTextAtomic(['d', 'k.json'], 'x'.repeat(60));
  const realLstat = fs.promises.lstat;
  fs.promises.lstat = async (p, ...rest) => { if (String(p).startsWith(made[0])) throw Object.assign(new Error('denied (test)'), { code: 'EPERM' }); return realLstat.call(fs.promises, p, ...rest); };
  try {
    await one.storage.deleteByPrefix(['d']);
  } finally {
    fs.promises.lstat = realLstat;
  }
  assert.ok(fs.existsSync(path.join(made[0], 'd', 'k.json')), 'the store answered, and deleted nothing');
  assert.equal(storage.counted(), 60, 'so the charge is kept');
  await assert.rejects(one.storage.writeTextAtomic(['e.json'], 'x'.repeat(41)), /byte budget/);
  await one.storage.deleteByPrefix(['d']);
  assert.equal(storage.counted(), 0, 'a deletion the disk confirms frees it');
  // Keys are canonical segments at this boundary: none that the store would join into another key's file, or out of the folder.
  for (const key of [['a/b'], ['a\\b'], [''], ['.'], ['..'], ['d', '..', 'x'], ['a\u0000b']]) {
    await assert.rejects(one.storage.writeTextAtomic(key, 'x'), TypeError, JSON.stringify(key));
    await assert.rejects(one.storage.deleteFile(key), TypeError, JSON.stringify(key));
    await assert.rejects(one.storage.deleteByPrefix(key), TypeError, JSON.stringify(key));
  }
  await one.release();
  assert.deepEqual(madeFolders(made), []);
});

test('the budget through the adapter: a burst of overlapping calls on real folders leaves a count no lower than the text on the disk', async () => {
  const { storage, made } = recordingStorage({ maxTemporaryBytes: 1_000_000 });
  const one = await storage.port.open({ role: 'scratch', purpose: 'scratch' });
  const keys = [['d', 'a.json'], ['d', 'b.json'], ['c.json']];
  const calls = [];
  for (let i = 0; i < 120; i += 1) {
    const key = keys[i % 3];
    const pick = (i * 7) % 5;
    const call = pick < 3 ? one.storage.writeTextAtomic(key, 'z'.repeat(1 + ((i * 13) % 97))) : pick === 3 ? one.storage.deleteFile(key) : one.storage.deleteByPrefix(['d']);
    calls.push(call.catch(() => {}));
  }
  await Promise.all(calls);
  const textOnDisk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).reduce((sum, entry) => {
    const full = path.join(dir, entry.name);
    return sum + (entry.isDirectory() ? textOnDisk(full) : fs.statSync(full).size);
  }, 0);
  assert.ok(storage.counted() >= textOnDisk(made[0]), `counted ${storage.counted()} < ${textOnDisk(made[0])} on the disk`);
  await one.release();
  assert.equal(storage.counted(), 0, 'a released workspace counts nothing');
  assert.deepEqual(madeFolders(made), []);
});
