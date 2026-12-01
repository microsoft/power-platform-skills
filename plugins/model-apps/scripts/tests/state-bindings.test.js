'use strict'; // @test area=hosts layer=unit kind=behaviour
// The Node bindings of the workspace-state modules (scripts/lib/<name>.js, each binding scripts/lib/state/<name>.js to the Node ports
// of scripts/host/node/ports.js) behave as the modules did before they were split: the same named exports to an ESM import, a
// caller's own `fs` taken as given and used for the whole operation, the lock helpers taken when the module loads, and the same
// argument error for an environment whose conversion throws. And the logic scrubs what it writes before ANY files port sees it, so
// every implementation persists the same bytes.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { spawnSync } = require('node:child_process');
const { makeTempDir } = require('./helpers/temp-dirs.js');
const { createMemoryStatePorts } = require('./helpers/memory-state-ports.js');

const LIB = path.join(__dirname, '..', 'lib');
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
    const file = path.join(LIB, `${name}.js`);
    const namespace = await import(pathToFileURL(file).href);
    for (const key of Object.keys(require(file))) if (!(key in namespace)) missing.push(`${name}.${key}`);
  }
  assert.deepEqual(missing, []);
});

test('a caller\'s fs given as null fails as it did before the split, and makes no folder on the real disk', () => {
  const { makeTurnBindingStore } = require('../lib/page-turn-store.js');
  const folder = path.join(makeTempDir('state-null-fs-'), 'turns');
  const store = makeTurnBindingStore(folder, { fs: null });
  assert.throws(() => store.get(TURN), TypeError);
  const { makeTurnRecord } = require('../lib/page-turn-intent.js');
  const record = makeTurnRecord({ turnId: TURN, operation: 'update', environmentFingerprint: 'e'.repeat(64), pageId: '77777777-7777-4777-8777-777777777777', requestSha256: 'a'.repeat(64), effectiveInputsSha256: 'f'.repeat(64) });
  assert.throws(() => store.bind(TURN, record), TypeError);
  assert.equal(fs.existsSync(folder), false);
});

test('a caller\'s fs is used for the whole journal — its folder check, its appends and its status — never the real disk for one step', () => {
  const { openJournal } = require('../lib/build-journal.js');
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
  const { createNodeStateFiles } = require('../host/node/state-files.js');
  const dir = makeTempDir('state-refuse-');
  const files = createNodeStateFiles({ fs });
  for (const call of [
    () => files.writeAtomic(path.join(dir, 'a.json'), '{}'),
    () => files.writeIfVersion(path.join(dir, 'a.json'), '{}', { ifVersion: null }),
    () => files.appSource(dir, 'a.json'),
  ]) assert.throws(call, { code: 'PORT_UNSUPPORTED' });
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('what a state module writes is scrubbed of an obtained token before the files port sees it, whatever the implementation', () => {
  const { noteToken } = require('../lib/output-redaction.js');
  const { nodePorts } = require('../host/node/ports.js');
  const { createBuildJournal } = require('../lib/state/build-journal.js');
  const { createWebResourceRecords } = require('../lib/state/web-resource-records.js');
  const token = `contract-sentinel-${'7'.repeat(24)}`;
  noteToken(token);
  const memory = createMemoryStatePorts();
  const ports = { ...memory.ports, scrub: nodePorts().scrub };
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
  const store = require('../lib/apply-snapshot-store.js');
  const { withRecordLease } = require('../lib/record-lease.js');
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
  const { environmentFingerprint } = require('../lib/page-turn-intent.js');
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
  const { nodePorts } = require('../host/node/ports.js');
  const { createWebResourceRecords } = require('../lib/state/web-resource-records.js');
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

// The default-view hold's lock is published whole: its name appears only with its owner stamp in it. A build that dies while taking
// it therefore leaves no lock, or a lock whose owner is proven gone once it is — never an empty one nobody may take over. One that is
// empty or unreadable anyway (a crash inside a takeover's rewrite) is taken over once it is older than a short bound.
const HOLD_ENV = 'https://contoso.crm.dynamics.com';
const HOLD_A = '11111111-1111-1111-1111-111111111111';
const HOLD_B = '22222222-2222-2222-2222-222222222222';
const recordHold = (workspaceDir, logical, id) => require('../lib/default-view-holds.js')
  .defaultViewHolds({ workspaceDir, environment: HOLD_ENV, apply: true }).record(logical, [id]);
const readHolds = (workspaceDir) => require('../lib/default-view-holds.js').readDefaultViewHolds(workspaceDir, HOLD_ENV);

// A child process records a hold and is killed at `crashAt`: 'before-stamp', the last moment before the lock's name exists with its
// stamp (the protocol that made the name first and wrote it second was killed right after the name appeared, empty); or 'after-stamp',
// with the lock taken and its stamp in it, before the record is written.
function recordAndDie(workspaceDir, crashAt) {
  const script = `
    const fs = require('node:fs');
    const isLock = (p) => String(p).endsWith('default-view-holds.json.lock');
    const die = () => process.exit(9);
    if (${JSON.stringify(crashAt)} === 'before-stamp') {
      const write = fs.writeFileSync;
      fs.writeFileSync = function (file, data, options) {
        if (isLock(file) && options && options.flag === 'wx') { fs.closeSync(fs.openSync(file, 'wx')); die(); }
        return write.apply(this, arguments);
      };
      const link = fs.linkSync;
      fs.linkSync = function (from, to) { if (isLock(to)) die(); return link.apply(this, arguments); };
    } else {
      const rename = fs.renameSync;
      fs.renameSync = function (from, to) { if (String(to).endsWith('default-view-holds.json')) die(); return rename.apply(this, arguments); };
    }
    require(${JSON.stringify(path.join(LIB, 'default-view-holds.js'))})
      .defaultViewHolds({ workspaceDir: process.argv[1], environment: ${JSON.stringify(HOLD_ENV)}, apply: true }).record('account', ['33333333-3333-3333-3333-333333333333']);
    process.exit(0);
  `;
  const run = spawnSync(process.execPath, ['-e', script, workspaceDir], { encoding: 'utf8' });
  assert.equal(run.status, 9, `the child died where it was meant to (${run.stderr})`);
}

test('a build killed before its hold lock holds a stamp leaves nothing that stops the next build\'s hold', () => {
  const workspace = makeTempDir('state-hold-crash-before-');
  recordHold(workspace, 'a_entity', HOLD_A);
  recordAndDie(workspace, 'before-stamp');
  recordHold(workspace, 'b_entity', HOLD_B);
  assert.deepEqual(readHolds(workspace), { a_entity: [HOLD_A], b_entity: [HOLD_B] });
});

test('a build killed after its hold lock holds its stamp is taken over once its owner is gone, as before', () => {
  const workspace = makeTempDir('state-hold-crash-after-');
  recordHold(workspace, 'a_entity', HOLD_A);
  recordAndDie(workspace, 'after-stamp');
  recordHold(workspace, 'b_entity', HOLD_B);
  assert.deepEqual(readHolds(workspace), { a_entity: [HOLD_A], b_entity: [HOLD_B] });
});

test('an empty hold lock is taken over once it is older than the short bound, and refused while it is fresh', () => {
  const workspace = makeTempDir('state-hold-empty-lock-');
  recordHold(workspace, 'a_entity', HOLD_A);
  const lock = path.join(workspace, 'default-view-holds.json.lock');
  fs.writeFileSync(lock, '');
  assert.throws(() => recordHold(workspace, 'b_entity', HOLD_B), /held its lock/);
  const old = new Date(Date.UTC(2020, 0, 1));
  fs.utimesSync(lock, old, old);
  recordHold(workspace, 'b_entity', HOLD_B);
  assert.deepEqual(readHolds(workspace), { a_entity: [HOLD_A], b_entity: [HOLD_B] });
  assert.equal(fs.existsSync(lock), false, 'the lock is released');
});
