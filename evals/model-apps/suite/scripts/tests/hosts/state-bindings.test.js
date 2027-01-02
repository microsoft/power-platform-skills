'use strict'; // @test area=hosts layer=unit kind=behaviour
// The Node bindings of the workspace-state modules (scripts/lib/<name>.js, each binding its logic under engine/ to the Node ports
// of scripts/host/node/ports.js) behave as the modules did before they were split: the same named exports to an ESM import, a
// caller's own `fs` taken as given and used for the whole operation, the lock helpers taken when the module loads, and the same
// argument error for an environment whose conversion throws. And the logic scrubs what it writes before ANY files port sees it, so
// every implementation persists the same bytes.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { createMemoryStatePorts } = require('../helpers/memory-state-ports.js');

const LIB = path.join(PLUGIN_ROOT, 'scripts', 'lib');
// The bindings whose composing moved to the Node host modules (scripts/host/<name>.js) keep the same exports there.
const HOST_NAMES = new Set(['build-journal', 'deployed-baseline', 'genpage-base', 'workspace-binding']);
// And so do the bindings that later moved, unchanged, to scripts/host/.
const bindingFile = (name) => path.join(HOST_NAMES.has(name) || !fs.existsSync(path.join(LIB, `${name}.js`)) ? path.join(PLUGIN_ROOT, 'scripts', 'host') : LIB, `${name}.js`);
const TURN = '6f1c2a4e-9b3d-47a1-b85c-0e2f7d914a63';
const BINDINGS = [
  'apply-snapshot', 'build-journal', 'dashboard-creation-records', 'default-view-holds', 'deployed-baseline', 'genpage-base',
  'page-ownership-records', 'page-publish-records', 'page-turn-intent', 'page-turn-store', 'record-lease', 'web-resource-records',
  'workspace-binding',
];

// Node finds a CommonJS module's named exports for `import { name }` by reading its source (cjs-module-lexer), not by running it:
// only an object literal of names assigned to module.exports is seen, so a binding that spread or computed its exports would load
// and still break every ESM caller's named import.
test('every binding gives an ESM import each name its require gives', async () => {
  const missing = [];
  for (const name of BINDINGS) {
    const file = bindingFile(name);
    const namespace = await import(pathToFileURL(file).href);
    for (const key of Object.keys(require(file))) if (!(key in namespace)) missing.push(`${name}.${key}`);
  }
  assert.deepEqual(missing, []);
});

test('a caller\'s fs given as null fails as it did before the split, and makes no folder on the real disk', () => {
  const { makeTurnBindingStore } = require('../../../../../../plugins/model-apps/scripts/host/page-turn-store.js');
  const folder = path.join(makeTempDir('state-null-fs-'), 'turns');
  const store = makeTurnBindingStore(folder, { fs: null });
  assert.throws(() => store.get(TURN), TypeError);
  const { makeTurnRecord } = require('../../../../../../plugins/model-apps/scripts/host/page-turn-intent.js');
  const record = makeTurnRecord({ turnId: TURN, operation: 'update', environmentFingerprint: 'e'.repeat(64), pageId: '77777777-7777-4777-8777-777777777777', requestSha256: 'a'.repeat(64), effectiveInputsSha256: 'f'.repeat(64) });
  assert.throws(() => store.bind(TURN, record), TypeError);
  assert.equal(fs.existsSync(folder), false);
});

test('a caller\'s fs is used for the whole journal — its folder check, its appends and its status — never the real disk for one step', () => {
  const { openJournal } = require('../../../../../../plugins/model-apps/scripts/host/build-journal.js');
  const dir = path.join(makeTempDir('state-one-fs-'), 'journal');
  const calls = new Set();
  const counting = new Proxy(fs, {
    get(target, key) {
      const value = target[key];
      if (typeof value !== 'function') return value;
      return (...args) => { calls.add(String(key)); return value.apply(target, args); };
    },
  });
  const journal = openJournal(dir, { label: 'one-backend' }, { fs: counting });
  journal.record({ phase: 'p', label: 'l', status: 'ok' });
  journal.close({ status: 'ok' });
  assert.ok(journal.path, 'the journal was opened');
  const writes = [...calls].filter((name) => /^(append|write|open|rename|link|mkdir)/.test(name));
  assert.ok(writes.length > 0, `the journal's writes reached the caller's fs (it saw only ${[...calls].join(', ')})`);
  assert.match(fs.readFileSync(path.join(dir, 'build-log.jsonl'), 'utf8'), /"run-end"/);
});

test('a files port over a caller\'s fs refuses the members whose Node helper would write through node:fs, touching nothing', () => {
  const { createNodeStateFiles } = require('../../../../../../plugins/model-apps/scripts/host/node/state-files.js');
  const dir = makeTempDir('state-refuse-');
  const files = createNodeStateFiles({ fs });
  for (const call of [
    () => files.writeAtomic(path.join(dir, 'a.json'), '{}'),
    () => files.appSource(dir, 'a.json'),
  ]) assert.throws(call, { code: 'PORT_UNSUPPORTED' });
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('what a state module writes is scrubbed of an obtained token before the files port sees it, whatever the implementation', () => {
  const { noteToken } = require('../../../../../../plugins/model-apps/scripts/host/output-redaction.js');
  const { nodePorts } = require('../../../../../../plugins/model-apps/scripts/host/node/ports.js');
  const { createBuildJournal } = require('../../../../../../plugins/model-apps/engine/state/build-journal.js');
  const { createWebResourceRecords } = require('../../../../../../plugins/model-apps/engine/state/web-resource-records.js');
  const token = `contract-sentinel-${'7'.repeat(24)}`;
  noteToken(token);
  const memory = createMemoryStatePorts();
  const ports = { ...memory.ports, redact: nodePorts().redact };
  const journal = createBuildJournal({ ...ports, warn: () => {} }).openJournal('/memory/journal', { note: token });
  journal.close({ status: 'ok', detail: token });
  const log = memory.files.readText('/memory/journal/build-log.jsonl');
  assert.ok(log.includes('run-end') && !log.includes(token), log);
  assert.ok(!memory.files.readText('/memory/journal/build-status.json').includes(token));
  const records = createWebResourceRecords(ports);
  const env = 'https://contoso.crm.dynamics.com';
  const name = `new_/${token}.js`;
  records.writeUnconfirmedWebResources('/memory', env, new Map([[name.toLowerCase(), { name, id: '00000000-0000-0000-0000-000000000001' }]]));
  const text = memory.files.readText(records.unconfirmedRecordPath('/memory', env));
  assert.ok(text.includes('new_/') && !text.includes(token), text);
});

// The lease's release runs in a `finally`, after the change ran: it must be the helper the module took when it loaded, as before the
// split, so nothing the change did (a test's stub, a module reloaded under it) decides whether the lock is freed.
test('a record lease is released by the helper taken at load, even if the module\'s export is replaced during the change', () => {
  const store = require('../../../../../../plugins/model-apps/scripts/host/apply-snapshot-store.js');
  const { withRecordLease } = require('../../../../../../plugins/model-apps/scripts/host/record-lease.js');
  const root = makeTempDir('state-lock-capture-');
  const original = store.releaseLease;
  let result;
  try {
    result = withRecordLease(root, 'record.json', () => {
      store.releaseLease = () => {};
      return 'changed';
    });
  } finally {
    store.releaseLease = original;
  }
  assert.deepEqual(result, { ok: true, value: 'changed' });
  assert.deepEqual(fs.readdirSync(root), [], 'the lock was removed');
});

test('an environment whose conversion throws is the turn\'s argument error, as one that is no URL', () => {
  const { environmentFingerprint } = require('../../../../../../plugins/model-apps/scripts/host/page-turn-intent.js');
  let conversions = 0;
  const environment = {
    [Symbol.toPrimitive]() {
      conversions += 1;
      if (conversions === 1) throw new Error('URL unavailable');
      return 'no longer available';
    },
  };
  assert.throws(() => environmentFingerprint(environment), { code: 'GENPAGE_ARGUMENT_INVALID', message: /no longer available/ });
});

// Locks and files come from one backend: over a caller's own fs there is no lock that lives in that store, so the locks port refuses
// before it takes anything — a record lease never makes the real workspace folder or a real `.lock` for a store it does not write.
test('over a caller\'s fs the locks port refuses before it takes anything, and a web-resource note reaches nothing outside that fs', (t) => {
  const { nodePorts } = require('../../../../../../plugins/model-apps/scripts/host/node/ports.js');
  const { createWebResourceRecords } = require('../../../../../../plugins/model-apps/engine/state/web-resource-records.js');
  const dir = makeTempDir('state-one-backend-locks-');
  const ports = nodePorts({ fs });
  assert.throws(() => ports.locks.takeRecordLock(dir, 'record.json.lock', {}), { code: 'PORT_UNSUPPORTED' });
  assert.deepEqual(fs.readdirSync(dir), []);
  // A web-resource note over the caller's fs: every native call made outside that fs is seen. Before the fix the record lease made
  // the workspace folder and wrote its lock through node:fs, beside a store that was the caller's.
  let insideCallerFs = 0;
  const callerFs = new Proxy(fs, {
    get(target, key) {
      const value = target[key];
      if (typeof value !== 'function') return value;
      return (...args) => { insideCallerFs += 1; try { return value.apply(target, args); } finally { insideCallerFs -= 1; } };
    },
  });
  const native = [];
  for (const name of ['mkdirSync', 'writeFileSync', 'openSync', 'linkSync', 'renameSync']) {
    const original = fs[name];
    t.mock.method(fs, name, function (...args) {
      if (!insideCallerFs) native.push(`${name} ${args[0]}`);
      return original.apply(this, args);
    });
  }
  const workspace = path.join(dir, 'workspace');
  const records = createWebResourceRecords({ ...nodePorts({ fs: callerFs }), warn: () => {} });
  const note = records.openUnconfirmedWebResources({ workspaceDir: workspace, environment: 'https://contoso.crm.dynamics.com', warn: () => {} })
    .note('new_/scripts/a.js', '00000000-0000-0000-0000-000000000001');
  t.mock.restoreAll();
  assert.equal(note, false, 'refused: nothing was recorded');
  assert.deepEqual(native.filter((call) => call.includes(dir)), [], 'no native call touched the workspace');
  assert.deepEqual(fs.existsSync(workspace) ? fs.readdirSync(workspace).filter((n) => n.endsWith('.lock')) : [], []);
});

// On the Node route a default-view hold is recorded exactly as the released module recorded it: the files port claims no compare-and-set,
// so the logic takes the released read and single atomic replace — no lock, no claim, no retry. The sequence below is the released
// module's (proven against it, file call by file call and byte by byte, when the lock was taken out): pinned here so it cannot drift.
// Module loads (a lazily required helper's source being read) are not part of the write and are left out; the temp name's pid, time
// and random part are the write's own and are normalised.
test('on the Node route a hold is written with the released sequence of file calls, bytes and random draws, and no lock', (t) => {
  const { nodePorts } = require('../../../../../../plugins/model-apps/scripts/host/node/ports.js');
  const { defaultViewHolds } = require('../../../../../../plugins/model-apps/scripts/host/default-view-holds.js');
  const files = nodePorts().files;
  assert.equal(typeof files.readVersioned, 'undefined', 'the Node files port claims no compare-and-set');
  assert.equal(typeof files.writeIfVersion, 'undefined', 'the Node files port claims no compare-and-set');
  const workspace = makeTempDir('state-hold-released-');
  const record = path.join(workspace, 'default-view-holds.json');
  const env = 'https://contoso.crm.dynamics.com';
  fs.writeFileSync(record, `${JSON.stringify({ version: 1, holds: { other: { contact: ['3'] } } }, null, 2)}\n`);
  const roots = [...new Set([workspace, fs.realpathSync(workspace)])];
  const norm = (value) => {
    if (typeof value === 'number') return '<fd>';
    if (typeof value !== 'string') return value;
    let text = value;
    for (const root of roots) text = text.split(root).join('<ws>');
    return text.replace(/\.\d+\.\d+\.[a-z0-9]*\.tmp$/, '.<tmp>');
  };
  const calls = [];
  const traced = (name, original) => function (...args) {
    const call = [name, ...args.map(norm)];
    try { return original.apply(this, args); } catch (e) { call.push(`throws ${e.code}`); throw e; } finally {
      if (!(typeof args[0] === 'string' && !norm(args[0]).startsWith('<ws>') && /\.js(on)?$/.test(args[0]))) calls.push(call);
    }
  };
  // host/safe-fs.js resolves a folder with `realpathSync.native` (the long name, in its stored case, on Windows), a member of its own,
  // which a mock of realpathSync hands through to: it is traced on the function itself, first, so restoring undoes it.
  const native = fs.realpathSync.native;
  t.mock.method(fs.realpathSync, 'native', traced('realpathSync.native', native));
  for (const name of Object.keys(fs)) {
    if (!/Sync$/.test(name) || typeof fs[name] !== 'function') continue;
    t.mock.method(fs, name, traced(name, fs[name]));
  }
  const random = Math.random;
  const now = Date.now;
  t.mock.method(Math, 'random', () => { calls.push(['Math.random']); return random(); });
  t.mock.method(Date, 'now', () => { calls.push(['Date.now']); return now(); });
  try {
    defaultViewHolds({ workspaceDir: workspace, environment: env, apply: true }).record('account', new Set(['2', '1']).values());
  } finally {
    t.mock.restoreAll();
  }
  const written = fs.readFileSync(record, 'utf8');
  const target = path.join('<ws>', 'default-view-holds.json');
  const temp = `${target}.<tmp>`;
  assert.equal(fs.realpathSync.native, native, 'the tracing is undone');
  assert.deepEqual(calls, [
    ['lstatSync', '<ws>'],
    ['readlinkSync', '<ws>', 'throws EINVAL'],
    ['realpathSync.native', '<ws>'],
    ['readFileSync', target, 'utf8'],
    ['Date.now'],
    ['Math.random'],
    ['openSync', temp, 'w'],
    ['writeFileSync', '<fd>', written],
    ['fsyncSync', '<fd>'],
    ['closeSync', '<fd>'],
    ['renameSync', temp, target],
  ]);
  assert.equal(written, `${JSON.stringify({ version: 1, holds: {
    other: { contact: ['3'] },
    e18dcb8d70cd77ed3905a49454684aaf8edc4648e1861d5a311caa9937e07c15: { account: ['1', '2'] },
  } }, null, 2)}\n`);
  assert.deepEqual(fs.readdirSync(workspace), ['default-view-holds.json'], 'no lock, no claim, no temp left behind');
});
