'use strict'; // @test area=hosts layer=unit kind=behaviour
// The Node records adapter (scripts/host/node/records.js): the records conformance cases on a real folder, then what they cannot
// reach — the name map's no-alias properties over generated names, the lock files and the snapshot holder rule against today's
// modules, the volume's case rule, long paths, read-only files, lock files that cannot be created, a Windows delete-pending lock,
// a replaced folder. Today's module beside the adapter, other processes and kills: host-node-records-parity.test.js. Every folder
// is under one mkdtemp folder of its own.
const { PLUGIN_ROOT } = require('./helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const { registerRecordsConformance } = require('../../engine/tests/port-conformance/records.js');
const { lockNames } = require('../../../../../plugins/model-apps/engine/ports/records.js');
const { createNodeRecords, RECORD_WAIT_MS } = require('../../../../../plugins/model-apps/scripts/host/node/records.js');
const { physicalOf, logicalOf, isStaged, mayAlias, MAX_PHYSICAL } = require('../../../../../plugins/model-apps/scripts/host/node/records-names.js');
const { ownerStamp } = require('../../../../../plugins/model-apps/scripts/host/process-owner.js');
const { buildLockName, canonicalPagesLockName, legacyPagesLockName } = require('../../../../../plugins/model-apps/scripts/host/app-operation-lease.js');
const { acquireLease, releaseLease, writeFileAtomic } = require('../../../../../plugins/model-apps/scripts/host/apply-snapshot-store.js');
const { withRecordLease } = require('../../../../../plugins/model-apps/scripts/host/record-lease.js');
const { noteToken } = require('../../../../../plugins/model-apps/scripts/host/output-redaction.js');
const { deletedWhileOpen, deletedNamesLinger } = require('./helpers/delete-pending.js');

const BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'node-records-'));
test.after(() => { fs.rmSync(BASE, { recursive: true, force: true }); });
const tick = () => new Promise((resolve) => { setImmediate(resolve); });
const bytes = (text) => new Uint8Array(Buffer.from(text, 'utf8'));
const text = (value) => Buffer.from(value).toString('utf8');
const isWin = process.platform === 'win32';
const isLinux = process.platform === 'linux';
// A case that cannot run here is skipped visibly, with its reason.
function cannot(t, reason) {
  t.skip(reason);
}

// A pid that was a process's and is no longer: a child that has exited (a later process may get it again — rare, and the case
// that would then fail names it).
const deadPid = () => spawnSync(process.execPath, ['-e', ''], { windowsHide: true }).pid;
// Another machine's stamp, and its pid names no process here: a holder whose fate this machine cannot prove.
const foreign = () => ownerStamp({ hostname: () => 'another-host', pid: deadPid() });

// A clock whose time the case moves: now() is the wall clock plus what was elapsed, and a sleep ends at its deadline on that time
// — by a real timer too, so a wait that a release in this process should end early is not left hanging when it is not.
function hybridClock() {
  let offset = 0;
  const sleepers = new Set();
  const now = () => Date.now() + offset;
  function sleep(ms, { cancel }) {
    if (cancel.isCancelled()) return Promise.resolve({ kind: 'cancelled' });
    const until = now() + ms;
    return new Promise((resolve) => {
      const s = { done: false, timer: null, unsubscribe: null };
      const finish = (kind) => {
        if (s.done) return;
        s.done = true;
        clearTimeout(s.timer);
        sleepers.delete(s);
        if (s.unsubscribe) s.unsubscribe();
        resolve({ kind });
      };
      s.check = () => { if (now() >= until) finish('elapsed'); };
      const arm = () => { if (now() >= until) finish('elapsed'); else s.timer = setTimeout(arm, until - now()); };
      sleepers.add(s);
      s.timer = setTimeout(arm, ms);
      s.unsubscribe = cancel.subscribe(() => finish('cancelled'));
      if (s.done) s.unsubscribe();
    });
  }
  async function elapse(ms) {
    for (let left = ms; left > 0; left -= 25) {
      offset += Math.min(25, left);
      for (const s of [...sleepers]) s.check();
      for (let i = 0; i < 4; i += 1) await tick();
    }
    for (let i = 0; i < 4; i += 1) await tick();
  }
  return { clock: Object.freeze({ now, sleep }), elapse };
}

// The volume's case rule, measured in the folder itself.
function foldsCaseIn(dir) {
  const probe = path.join(dir, 'probe-case');
  fs.writeFileSync(probe, 'a');
  const folds = fs.existsSync(path.join(dir, 'PROBE-CASE'));
  fs.rmSync(probe);
  return folds;
}

// ---- injected faults: one at a time, for the folder of the case that set it --------------------------------------------------
// Patched on the node:fs module object, which today's helpers call through (property lookups at call time), and restored at the
// end. An injection is consumed by the first call it matches.
const real = {
  lstatSync: fs.lstatSync, writeFileSync: fs.writeFileSync, readFileSync: fs.readFileSync, renameSync: fs.renameSync,
  linkSync: fs.linkSync, unlinkSync: fs.unlinkSync,
};
const injections = [];
// A root by either name: as the test made it, or its real path, which the adapter works under (a hosted Windows runner's temporary
// folder is an 8.3 name, `C:\Users\RUNNER~1\…`; macOS's is under /var, a link to /private/var).
const realRoots = new Map();
const realRoot = (root) => {
  if (!realRoots.has(root)) { try { realRoots.set(root, fs.realpathSync.native(root)); } catch { return root; } }
  return realRoots.get(root);
};
const inRoot = (p, root) => typeof p === 'string' && [root, realRoot(root)].includes(path.dirname(path.resolve(p)));
const fault = (code, syscall, p) => Object.assign(new Error(`${code}: injected, ${syscall} '${p}'`), { code, syscall, path: p });
function take(match) {
  const at = injections.findIndex(match);
  return at < 0 ? null : injections.splice(at, 1)[0];
}
fs.lstatSync = function lstatSync(p, ...rest) {
  const hit = take((i) => (i.op === 'lstat' && inRoot(p, i.root) && !isStaged(path.basename(p))) || (i.op === 'lock-lstat' && inRoot(p, i.root) && p.endsWith('.lock')));
  if (hit) throw fault(hit.code, 'lstat', p);
  return real.lstatSync.call(fs, p, ...rest);
};
fs.writeFileSync = function writeFileSync(p, data, options, ...rest) {
  const exclusive = options && typeof options === 'object' && options.flag === 'wx';
  const hit = exclusive && take((i) => (i.op === 'lock-create' || i.op === 'lock-lstat') && inRoot(p, i.root) && String(p).endsWith('.lock'));
  if (hit) {
    // A create that finds a lock a live holder has just taken goes on to read that holder's token.
    if (hit.code === 'EEXIST') injections.push({ op: 'lock-read', root: hit.root, path: p, content: JSON.stringify(ownerStamp()) });
    throw fault(hit.code, 'open', p);
  }
  return real.writeFileSync.call(fs, p, data, options, ...rest);
};
fs.readFileSync = function readFileSync(p, ...rest) {
  const hit = take((i) => i.op === 'lock-read' && i.path === p);
  if (hit) return hit.content;
  return real.readFileSync.call(fs, p, ...rest);
};
// A lost acknowledgement ('commit'): the step that commits a write to a record — the rename of a replace or a publication, the
// link of an exclusive create, the unlink of a removal or a retirement — is done or not (`committed`), and then fails.
const commits = (p, root) => inRoot(p, root) && !isStaged(path.basename(p));
fs.renameSync = function renameSync(from, to) {
  const hit = take((i) => i.op === 'commit' && commits(to, i.root));
  if (hit && hit.committed) real.renameSync.call(fs, from, to);
  if (hit) throw fault('EIO', 'rename', to);
  return real.renameSync.call(fs, from, to);
};
fs.linkSync = function linkSync(from, to) {
  const hit = take((i) => i.op === 'commit' && commits(to, i.root));
  if (hit && hit.committed) real.linkSync.call(fs, from, to);
  if (hit) throw fault('EIO', 'link', to);
  return real.linkSync.call(fs, from, to);
};
// 'unlink-staged' fails the removal of a staging name; 'unlink-recreated' removes the record and another writer makes a new file
// under its name before the failure is seen.
fs.unlinkSync = function unlinkSync(p) {
  const hit = take((i) => (i.op === 'commit' && commits(p, i.root)) || (i.op === 'unlink-recreated' && commits(p, i.root))
    || (i.op === 'unlink-staged' && inRoot(p, i.root) && isStaged(path.basename(p)) && !String(p).endsWith('.lock')));
  if (hit && (hit.committed || hit.op === 'unlink-recreated')) real.unlinkSync.call(fs, p);
  if (hit && hit.op === 'unlink-recreated') real.writeFileSync.call(fs, p, 'another writer');
  if (hit) throw fault(hit.op === 'unlink-recreated' ? 'EPERM' : 'EIO', 'unlink', p);
  return real.unlinkSync.call(fs, p);
};
test.after(() => { Object.assign(fs, real); });

function plantedContent(family, holder, now) {
  if (holder === 'unreadable') return 'not a token';
  if (holder === 'no-pid') return JSON.stringify({ at: now });
  if (family === 'snapshot') {
    if (holder === 'live') return JSON.stringify({ pid: process.pid, at: now });
    if (holder === 'dead') return JSON.stringify({ pid: deadPid(), at: now });
    return JSON.stringify(foreign());
  }
  if (holder === 'live') return JSON.stringify(ownerStamp({ now: () => now }));
  if (holder === 'dead') return JSON.stringify(ownerStamp({ pid: deadPid(), now: () => now }));
  return JSON.stringify(foreign());
}
const locksOf = (family, name) => (family === 'record' ? [`${physicalOf(name)}.lock`] : [...lockNames(family, name)]);

function fixture({ listMax = 9, maxRecordBytes, unguarded } = {}) {
  const root = fs.mkdtempSync(path.join(BASE, 'ws-'));
  const { clock, elapse } = hybridClock();
  const warnings = [];
  const limits = maxRecordBytes === undefined ? { listMax } : { listMax, maxRecordBytes };
  const adapter = createNodeRecords({ root, clock, limits, warn: (m) => warnings.push(m), ...(unguarded ? { unguarded } : {}) });
  const planted = new Set();
  return {
    root,
    adapter,
    port: adapter.port,
    elapse,
    recordWaitMs: adapter.description.recordWaitMs,
    listMax,
    foldsCase: foldsCaseIn(root),
    writeInjections: ['unreadable', 'conflict'],
    damageKind: 'not-a-file',
    inject(target, { kind, committed } = {}) {
      if (target === 'records.write' && kind === 'unreadable') injections.push({ op: 'lstat', root, code: 'EACCES' });
      else if (target === 'records.write' && kind === 'conflict') injections.push({ op: 'lstat', root, code: 'ENOENT' });
      else if (target === 'records.write' && kind === 'uncertain') injections.push({ op: 'commit', root, committed: !!committed });
      else if (target === 'records.lock' && kind === 'transient') injections.push({ op: isWin ? 'lock-lstat' : 'lock-create', root, code: isWin ? 'EPERM' : 'EEXIST' });
      else throw new Error(`the node records fixture takes no injection ${target} ${kind}`);
    },
    damage(name) { fs.mkdirSync(path.join(root, physicalOf(name))); },
    plantLease(name, family, holder, lock) {
      const all = locksOf(family, name);
      for (const file of lock === 'legacy' ? all.slice(1) : all) {
        const full = path.join(root, file);
        real.writeFileSync.call(fs, full, plantedContent(family, holder, clock.now()));
        if (holder === 'unreadable') fs.utimesSync(full, clock.now() / 1000, clock.now() / 1000);
        planted.add(file);
      }
    },
    releasePlanted(name, family, lock) {
      const all = locksOf(family, name);
      for (const file of lock === 'legacy' ? all.slice(1) : all) { fs.rmSync(path.join(root, file), { force: true }); planted.delete(file); }
    },
    deadStamp: () => ownerStamp({ pid: deadPid() }),
    foreignStamp: () => foreign(),
    // Another store instance over the same folder: its leases take the same lock files, but are not this instance's.
    another: () => createNodeRecords({ root, clock, limits }).port,
    // A token this process obtained, from now on masked in what any record writer writes (host/output-redaction.js): random, so
    // no other case's bytes hold it.
    noteSecret: () => { const secret = `nodesecret${crypto.randomBytes(12).toString('hex')}`; noteToken(secret); return secret; },
    async finish({ misuse }) {
      const left = injections.filter((i) => i.root === root);
      for (const i of left) injections.splice(injections.indexOf(i), 1);
      assert.deepEqual(left, [], 'an injection was never used');
      for (let i = 0; i < 4; i += 1) await tick();
      const state = adapter.state();
      assert.equal(state.refused, misuse, 'calls refused as misuse');
      assert.equal(state.leases, 0, 'a lease is still held');
      assert.equal(state.waits, 0, 'a wait is still pending');
      const stray = fs.readdirSync(root).filter((n) => isStaged(n) && !planted.has(n));
      assert.deepEqual(stray, [], 'a lock, claim or staging file was left behind');
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

registerRecordsConformance('node records', async () => fixture());
registerRecordsConformance('node records (granted only the distrust marker)', async () => fixture({ unguarded: { 'distrust-marker': ['create', 'retire'] } }));

test('OWNER: judge says dead only for a stamp of a shape this host writes; another machine\'s or an extended one naming a gone pid is unknown', async () => {
  const f = fixture();
  const { judge } = f.port.owner;
  const pid = deadPid();
  assert.equal(judge(ownerStamp({ pid })), 'dead', 'its own stamp, the pid gone');
  assert.equal(judge({ pid, at: 0 }), 'dead', 'an older { pid, at } token, the pid gone');
  assert.equal(judge({ pid, at: 0, host: 'foreign', platform: 'linux' }), 'unknown', 'another machine\'s token, whatever pid it names');
  assert.equal(judge({ ...ownerStamp({ pid }), extra: 1 }), 'unknown', 'a stamp with a field this host never writes');
  assert.equal(judge(ownerStamp({ pid, hostname: () => 'another-host' })), 'unknown', 'a stamp made on another machine');
  // A lock's token is the stamp with the lock's own `rnd` beside it (host/safe-fs.js, host/apply-snapshot-store.js): that shape is
  // this host's too, and a lock read back is judged by it.
  assert.equal(judge({ ...ownerStamp({ pid }), rnd: 'k3x9' }), 'dead', 'a lock token: its stamp and rnd, the pid gone');
  assert.equal(judge({ pid, at: 0, rnd: 'k3x9' }), 'dead', 'an older lock token: { pid, at, rnd }, the pid gone');
  assert.equal(judge({ ...ownerStamp(), rnd: 'k3x9' }), 'alive', 'this process\'s lock token');
  assert.equal(judge({ pid, at: 0, rnd: 7 }), 'unknown', 'an rnd this host never writes');
  assert.equal(judge({ pid, at: 0, rnd: 'k3x9', host: 'foreign' }), 'unknown', 'an older token with a field beside it');
  // `ns` and `start` are fields this host mints only on Linux: elsewhere a stamp that has one is not a shape it writes.
  const start = '00000000-0000-4000-8000-000000000000:12345';
  const linuxOnly = [['start', { ...ownerStamp({ pid }), start }], ['ns', { ...ownerStamp({ pid }), ns: 'pid:[4026531836]' }]];
  if (!isLinux) for (const [field, stamp] of linuxOnly) assert.equal(judge(stamp), 'unknown', `a stamp with a ${field} this platform never mints`);
  await f.finish({ misuse: 0 });
});

test('BOUND: a write over maxRecordBytes is refused as misuse before anything is written; one at the bound is written', async () => {
  const f = fixture({ maxRecordBytes: 8 });
  const { port } = f;
  await assert.rejects(port.createExclusive('receipt/a/1', bytes('nine byte')), TypeError);
  const name = `dashboard-creation.${'56'.repeat(32)}.json`;
  await assert.rejects(port.withLease(name, { family: 'record' }, async (lease) => port.replaceUnderLease(lease, name, bytes('nine byte'))), TypeError);
  const marker = port.owner.uniqueName('distrust-marker');
  await assert.rejects(port.publish(marker.name, bytes(JSON.stringify({ id: marker.id })), { action: 'create' }), TypeError);
  assert.deepEqual(fs.readdirSync(f.root), [], 'nothing was written');
  assert.equal((await port.createExclusive('receipt/a/1', bytes('eight by'))).kind, 'done');
  assert.equal(text((await port.read('receipt/a/1')).bytes), 'eight by', 'at the bound it is written, and reads back');
  await f.finish({ misuse: 3 });
});

// ---- the name map ----------------------------------------------------------------------------------------------------------
const { WIN_DEVICE } = require('../../../../../plugins/model-apps/scripts/host/node/source-names.js');

// source-names.js gained one export for the name map, WIN_DEVICE, and nothing else. Its text before (the SHA-256 of its LF text)
// is rebuilt from the text now by taking back the two changed lines; both are loaded as each platform sees them, and the old
// module's exports must be the new one's without WIN_DEVICE: the same functions, answering the same names the same way.
// The shipped sources were since written in ASCII by helpers/ascii-sources.js, which changes the text but no value, so the rebuilt
// text is one of exactly two: the module as it was, or that module as the tool writes it.
const SOURCE_NAMES_BEFORE = ['0c03228ceb196c893694482f4a2b8eeb71ee1900d41fb657cd1acb4cbca47024', '28b9e95c3063ccadb72b5b4dda2a96113d65e5f43a5981b7fc1ff7e418dc897f'];
test('NAMES: source-names.js only adds the WIN_DEVICE export — the module before it, rebuilt and loaded, answers the same on win32, linux and darwin', () => {
  const file = path.join(PLUGIN_ROOT, 'scripts', 'host', 'node', 'source-names.js');
  const now = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
  const swap = (textNow, from, to) => { assert.equal(textNow.split(from).length, 2, `one ${JSON.stringify(from)}`); return textNow.replace(from, to); };
  const before = swap(swap(now, ' (./records-names.js takes WIN_DEVICE).', '.'), '{ isWin, WIN_DEVICE, ', '{ isWin, ');
  const digest = require('node:crypto').createHash('sha256').update(before).digest('hex');
  assert.ok(SOURCE_NAMES_BEFORE.includes(digest), `the rebuilt text is the module as it was (in either spelling), not ${digest}`);
  const load = (source, platform) => {
    const module = { exports: {} };
    new Function('module', 'exports', 'require', 'process', source)(module, module.exports, require, { platform });
    return module.exports;
  };
  const names = [...generatedNames(1500), 'a.json:x', 'a. ', 'CONIN$', 'conout$.txt', 'com\u00b2', 'lpt0', '\ufeffa', '..', '.', ''];
  const stat = (size, mtimeNs, ctimeNs) => ({ dev: 1n, ino: 2n, size, mtimeNs, ctimeNs });
  for (const platform of ['win32', 'linux', 'darwin']) {
    const old = load(before, platform);
    const { WIN_DEVICE: added, ...kept } = load(now, platform);
    assert.equal(String(added), String(WIN_DEVICE), platform);
    assert.deepEqual(Object.keys(old), Object.keys(kept), `${platform}: the same exports, in order, beside WIN_DEVICE`);
    for (const [key, value] of Object.entries(kept)) {
      assert.equal(typeof old[key], typeof value, `${platform} ${key}`);
      if (typeof value === 'function') assert.equal(String(old[key]), String(value), `${platform} ${key}: the same function`);
      else assert.equal(old[key], value, `${platform} ${key}`);
    }
    for (const name of names) {
      const raw = Buffer.from(name, 'utf8');
      assert.equal(old.winUnsafeSegment(name), kept.winUnsafeSegment(name), `${platform} ${JSON.stringify(name)}`);
      assert.equal(old.segmentOf(raw), kept.segmentOf(raw), `${platform} ${JSON.stringify(name)}`);
    }
    assert.equal(old.segmentOf(Buffer.from([0x61, 0xff])), kept.segmentOf(Buffer.from([0x61, 0xff])));
    assert.deepEqual(old.foldPeers(names, 'receipt/a'), kept.foldPeers(names, 'receipt/a'));
    assert.equal(old.anyFoldCollision(names), kept.anyFoldCollision(names));
    const changedCtime = [stat(1n, 2n, 3n), stat(1n, 2n, 4n)];
    assert.equal(old.sameVersion(...changedCtime), kept.sameVersion(...changedCtime), `${platform}: a changed ctime`);
    for (const code of ['EACCES', 'EPERM', 'EBUSY', 'ENOTDIR', 'ENOENT', undefined]) {
      assert.equal(old.fileKind({ code }), kept.fileKind({ code }));
      assert.equal(old.listingKind({ code }), kept.listingKind({ code }));
    }
  }
});
// Names over an alphabet that holds every character class the map treats apart, from a seeded generator (the same names on
// every run, so a failure names the same input again).
function generatedNames(count) {
  const alphabet = ['a', 'z', '0', '9', '.', '_', '-', '/', '~', '%', ' ', 'A', 'Z', ':', '\\', 'é', 'e\u0301', '\u00df', '\ufeff', '\u017f', '😀', '*', '?'];
  let seed = 0x2545f491;
  const next = () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed >>> 16; };
  const out = new Set(['con', 'nul.json', 'COM1', 'lpt\u00b9.txt', 'a.', 'a.lock', 'a.tmp', 'a.reclaim', 'x/1', 'x/a', '~1', 'Receipt/A', 'receipt/a']);
  for (let tries = 0; out.size < count && tries < count * 20; tries += 1) {
    let name = '';
    for (let n = 1 + (next() % 12); n > 0; n -= 1) name += alphabet[next() % alphabet.length];
    out.add(name);
  }
  assert.equal(out.size, count, 'the generator gives enough distinct names');
  return [...out];
}

test('NAMES: every logical name has one spelling, back and forth; a spelling is ASCII, never a device, a short name, a staging name or another\'s case', () => {
  const byFolded = new Map();
  for (const name of generatedNames(4000)) {
    const p = physicalOf(name);
    assert.notEqual(p, null, JSON.stringify(name));
    assert.equal(logicalOf(p), name, `the round trip of ${JSON.stringify(name)}`);
    assert.match(p, /^[\x21-\x7e]+$/, 'printable ASCII');
    assert.doesNotMatch(p.replace(/%[0-9A-F]{2}/g, ''), /[A-Z]/, 'no upper case but a hex digit after %');
    assert.doesNotMatch(p, /~[0-9]/, 'never a generated 8.3 name');
    assert.doesNotMatch(p, WIN_DEVICE, 'never a device');
    assert.doesNotMatch(p, /[. ]$/, 'no trailing dot or space');
    assert.doesNotMatch(p, /[<>:"\\|?*]/, 'no reserved character');
    assert.equal(isStaged(p), false, 'never a lock, claim or staging name');
    const folded = p.toUpperCase();
    assert.ok(!byFolded.has(folded) || byFolded.get(folded) === name, `${JSON.stringify(name)} and ${JSON.stringify(byFolded.get(folded))} fold to one file`);
    byFolded.set(folded, name);
  }
});

test('NAMES: today\'s file names are their own spelling; what no name spells is refused both ways', () => {
  const sha = 'ab'.repeat(32);
  for (const legacy of ['apply-snapshot.json', 'configuration-create-state.v1.json', 'apply-snapshot.distrust.4242.1700000000000.k3j2h1.json',
    `web-resource-unconfirmed.${sha}.json`, `dashboard-creation.${sha}.json`]) {
    assert.equal(physicalOf(legacy), legacy, legacy);
    assert.equal(logicalOf(legacy), legacy, legacy);
  }
  for (const refused of ['', 'a\0b', '\ud800x', 'a'.repeat(MAX_PHYSICAL + 1), 'é'.repeat(34)]) assert.equal(physicalOf(refused), null, JSON.stringify(refused));
  assert.equal(physicalOf('a'.repeat(MAX_PHYSICAL)).length, MAX_PHYSICAL);
  // Spellings physicalOf never gives: another case, lower-case hex, a kept character escaped, '~' before a digit, a staging suffix.
  for (const alias of ['Receipt~a', 'receipt~%61', '%2fa', 'a~1', 'x.lock', 'a%2', 'a.', 'con', '%7e']) assert.equal(logicalOf(alias), null, alias);
  assert.equal(mayAlias('RECEIPT~A', 'receipt/'), true);
  assert.equal(mayAlias('Receipt%2F1', 'receipt/'), true);
  assert.equal(mayAlias('other~a', 'receipt/'), false);
});

test('NAMES: each family\'s lock files are today\'s', () => {
  for (const app of ['contoso_app', 'Contoso_App', 'new app (2)']) {
    assert.deepEqual([...lockNames('app', app)], [buildLockName(app)], app);
    assert.deepEqual([...lockNames('pages', app)], [canonicalPagesLockName(app), legacyPagesLockName(app)], app);
  }
  assert.deepEqual([...lockNames('snapshot', 'apply-snapshot.json')], ['apply-snapshot.lock']);
  const root = fs.mkdtempSync(path.join(BASE, 'locks-'));
  const name = `web-resource-unconfirmed.${'cd'.repeat(32)}.json`;
  let seen;
  assert.equal(withRecordLease(root, name, () => { seen = fs.readdirSync(root); }).ok, true);
  assert.deepEqual(seen, [`${physicalOf(name)}.lock`], 'the record lock is today\'s <file>.lock');
});

// ---- the volume --------------------------------------------------------------------------------------------------------------
const createdIn = (root) => createNodeRecords({ root, clock: hybridClock().clock }).port;

test('VOLUME: names that differ only in case are two records, on a volume that folds case too; another program\'s spelling is reported', async () => {
  const root = fs.mkdtempSync(path.join(BASE, 'case-'));
  const port = createdIn(root);
  assert.equal((await port.createExclusive('Receipt/A', bytes('upper'))).kind, 'done');
  assert.equal((await port.createExclusive('receipt/a', bytes('lower'))).kind, 'done');
  assert.equal(text((await port.read('Receipt/A')).bytes), 'upper');
  assert.equal(text((await port.read('receipt/a')).bytes), 'lower');
  assert.deepEqual(fs.readdirSync(root).sort(), ['%52eceipt~%41', 'receipt~a']);
  const other = fs.mkdtempSync(path.join(BASE, 'case-'));
  fs.writeFileSync(path.join(other, 'RECEIPT~A'), 'by hand');
  const listed = await createdIn(other).list('receipt/');
  assert.deepEqual(listed, { entries: [{ name: 'RECEIPT~A', problem: 'unknown' }], complete: true }, 'what may be receipt/a on this volume is never hidden');
});

test('VOLUME: a record at the longest name, in a folder past the 260-character path, is written and read; one longer is refused', async () => {
  let root = fs.mkdtempSync(path.join(BASE, 'long-'));
  while (root.length < 300) { root = path.join(root, 'd'.repeat(60)); fs.mkdirSync(root); }
  const port = createdIn(root);
  const longest = 'a'.repeat(MAX_PHYSICAL);
  assert.equal((await port.createExclusive(longest, bytes('long'))).kind, 'done');
  assert.ok(path.join(root, longest).length > 260);
  assert.equal(text((await port.read(longest)).bytes), 'long');
  const lease = await port.withLease(longest, { family: 'record' }, (l) => port.replaceUnderLease(l, longest, bytes('longer')));
  assert.equal(lease.value.kind, 'done', 'its lock and staging names fit too');
  assert.deepEqual(await port.read(`${longest}a`), { unreadable: 'unsafe' });
  assert.deepEqual(await port.createExclusive(`${longest}a`, bytes('x')), { kind: 'unreadable', unreadable: 'unsafe' });
  assert.deepEqual(fs.readdirSync(root), [longest]);
});

test('VOLUME: a read-only record is replaced and removed as today\'s helpers do it — refused by Windows (uncertain, unchanged), allowed elsewhere', async () => {
  const name = `web-resource-unconfirmed.${'ef'.repeat(32)}.json`;
  const twins = { legacy: fs.mkdtempSync(path.join(BASE, 'ro-')), adapter: fs.mkdtempSync(path.join(BASE, 'ro-')) };
  for (const root of Object.values(twins)) { fs.writeFileSync(path.join(root, name), 'one'); fs.chmodSync(path.join(root, name), 0o444); }
  let legacy;
  try { legacy = withRecordLease(twins.legacy, name, () => writeFileAtomic(path.join(twins.legacy, name), 'two')).ok ? 'done' : 'busy'; } catch (error) { legacy = error.code; }
  const port = createdIn(twins.adapter);
  const r = await port.withLease(name, { family: 'record' }, (l) => port.replaceUnderLease(l, name, bytes('two')));
  if (isWin) {
    assert.equal(legacy, 'EPERM', 'today\'s write is refused');
    assert.equal(r.value.kind, 'uncertain', 'a rename that failed: the adapter cannot tell it was not applied');
  } else {
    assert.equal(legacy, 'done');
    assert.equal(r.value.kind, 'done');
  }
  for (const root of Object.values(twins)) assert.equal(fs.readFileSync(path.join(root, name), 'utf8'), isWin ? 'one' : 'two');
  assert.deepEqual(fs.readdirSync(twins.adapter), fs.readdirSync(twins.legacy), 'no lock or staging file left by either');
  assert.equal(withRecordLease(twins.legacy, name, () => fs.unlinkSync(path.join(twins.legacy, name))).ok, true);
  const removed = await port.withLease(name, { family: 'record' }, (l) => port.removeUnderLease(l, name));
  assert.equal(removed.value.kind, 'done');
  assert.deepEqual([fs.readdirSync(twins.legacy), fs.readdirSync(twins.adapter)], [[], []]);
});

test('COMMIT: a done is what a read then finds — an exclusive create whose staging name stayed is uncertain, a failed removal with a file still under the name is uncertain', async () => {
  const root = fs.mkdtempSync(path.join(BASE, 'commit-'));
  const warnings = [];
  const { port } = createNodeRecords({ root, clock: hybridClock().clock, warn: (m) => warnings.push(m) });
  // The link published the record, but its staging name could not be removed: two names, so a read answers 'unsafe'.
  injections.push({ op: 'unlink-staged', root });
  assert.deepEqual(await port.createExclusive('receipt/a', bytes('whole')), { kind: 'uncertain' }, 'a done that a read contradicts');
  assert.deepEqual(await port.read('receipt/a'), { unreadable: 'unsafe' });
  assert.equal(warnings.length, 1, 'the staging name left is still said');
  for (const staged of fs.readdirSync(root).filter((f) => isStaged(f))) fs.rmSync(path.join(root, staged));
  assert.equal(text((await port.read('receipt/a')).bytes), 'whole');
  const removal = () => port.withLease('receipt/a', { family: 'record' }, (l) => port.removeUnderLease(l, 'receipt/a'));
  // Removed, then made again by another writer before the failure is seen. The new file may even have the old one's id (an
  // id is reused after an unlink), so the adapter never compares ids: a file still there after a failed unlink is uncertain.
  injections.push({ op: 'unlink-recreated', root });
  assert.deepEqual((await removal()).value, { kind: 'uncertain' }, 'a removal raced by a new file under its name');
  assert.equal(text((await port.read('receipt/a')).bytes), 'another writer');
  // An unlink that failed and, as far as an lstat can tell, left the very file it judged: a same id proves no continuity, so
  // it is uncertain too, and the caller reads before it acts.
  injections.push({ op: 'commit', root, committed: false });
  assert.deepEqual((await removal()).value, { kind: 'uncertain' }, 'a failed unlink that left a file of the same id');
  assert.equal(text((await port.read('receipt/a')).bytes), 'another writer');
  assert.deepEqual(injections.filter((i) => i.root === root), []);
});

// The adapter's lease where today's lease meets a lock file that cannot be created, every try: both give up, or both fail, alike.
async function underCreateFailure(code) {
  const twins = { legacy: fs.mkdtempSync(path.join(BASE, 'eperm-')), adapter: fs.mkdtempSync(path.join(BASE, 'eperm-')) };
  const name = `dashboard-creation.${'12'.repeat(32)}.json`;
  const patched = fs.writeFileSync;
  const counts = { legacy: 0, adapter: 0 };
  fs.writeFileSync = function failing(p, ...rest) {
    for (const [side, root] of Object.entries(twins)) {
      if (inRoot(p, root) && String(p).endsWith('.lock')) { counts[side] += 1; throw fault(code, 'open', p); }
    }
    return patched.call(fs, p, ...rest);
  };
  const { clock, elapse } = hybridClock();
  try {
    let legacy;
    try { legacy = withRecordLease(twins.legacy, name, () => 'never').ok ? 'held' : 'busy'; } catch (error) { legacy = `rejects ${error.code}`; }
    const port = createNodeRecords({ root: twins.adapter, clock }).port;
    const pending = port.withLease(name, { family: 'record' }, async () => 'never').then((r) => r.kind, (error) => `rejects ${error.code}`);
    await elapse(RECORD_WAIT_MS + 100);
    return { legacy, adapter: await pending, counts, left: [fs.readdirSync(twins.legacy), fs.readdirSync(twins.adapter)] };
  } finally {
    fs.writeFileSync = patched;
  }
}

test('VOLUME: a lock that cannot be created, every try (a delete-pending name, an AV scanner, a broken folder): as many tries as today\'s lease', async () => {
  for (const code of ['EPERM', 'EACCES', 'EIO']) {
    const r = await underCreateFailure(code);
    assert.equal(r.counts.adapter, r.counts.legacy, `${code}: the same number of tries`);
    assert.deepEqual(r.left, [[], []], code);
    // Today's lease answers every refusal alike ({ ok: false }, "could not be created"), which its callers take as "not now". The
    // adapter keeps busy for what is a lock in use — Windows' EPERM on a name being deleted — and rejects for a fault of the
    // folder, so a caller is told the two apart. A difference to decide when a caller is switched; pinned here.
    assert.equal(r.legacy, 'busy', code);
    assert.equal(r.adapter, isWin && code === 'EPERM' ? 'busy' : `rejects ${code}`, `${code}: ${JSON.stringify(r)}`);
  }
});

test('VOLUME: a lock deleted while another process still reads it (Windows delete-pending) is waited out like today\'s', async (t) => {
  const probe = fs.mkdtempSync(path.join(BASE, 'pending-'));
  if (!deletedNamesLinger(probe)) {
    cannot(t, `a name deleted while open does not linger here (${process.platform}, Node ${process.versions.node}: libuv 1.48 and later remove it at once); the always-failing create above stands for it`);
    return;
  }
  const name = `dashboard-creation.${'34'.repeat(32)}.json`;
  const twins = [fs.mkdtempSync(path.join(BASE, 'pending-')), fs.mkdtempSync(path.join(BASE, 'pending-'))];
  // Opened one by one inside the try, so a second that fails still lets go of the first.
  const opened = [];
  try {
    for (const root of twins) opened.push(deletedWhileOpen(path.join(root, `${physicalOf(name)}.lock`)));
    const legacy = withRecordLease(twins[0], name, () => 'held').ok ? 'held' : 'busy';
    const { clock, elapse } = hybridClock();
    const pending = createNodeRecords({ root: twins[1], clock }).port.withLease(name, { family: 'record' }, async () => 'held');
    await elapse(RECORD_WAIT_MS + 100);
    assert.equal((await pending).kind, legacy);
  } finally {
    for (const o of opened) o.close();
  }
});

test('VOLUME: a workspace folder replaced after the adapter was made rejects every call; none is made in the new folder', async () => {
  const parent = fs.mkdtempSync(path.join(BASE, 'moved-'));
  const root = path.join(parent, 'ws');
  fs.mkdirSync(root);
  const port = createdIn(root);
  fs.renameSync(root, path.join(parent, 'aside'));
  fs.mkdirSync(root);
  for (const call of [() => port.read('apply-snapshot.json'), () => port.list(''), () => port.createExclusive('receipt/a', bytes('x')),
    () => port.withLease('apply-snapshot.json', { family: 'snapshot' }, async () => 'never')]) {
    await assert.rejects(call(), { code: 'RECORDS_ROOT' });
  }
  assert.deepEqual(fs.readdirSync(root), []);
});

test('SNAPSHOT: the snapshot lease judges a planted lock as today\'s acquireLease does', async () => {
  const tokens = {
    'live pid': JSON.stringify({ pid: process.pid, at: Date.now() }),
    'dead pid': JSON.stringify({ pid: deadPid(), at: Date.now() }),
    // Today's rule judges another machine's token by its pid HERE: gone here, it is reclaimed; running here, it is held.
    'another machine, its pid gone here': JSON.stringify(foreign()),
    'another machine, its pid running here': JSON.stringify(ownerStamp({ hostname: () => 'another-host' })),
    'no pid': JSON.stringify({ at: Date.now() }),
    'no time': JSON.stringify({ pid: deadPid() }),
    'a time that is text': JSON.stringify({ pid: deadPid(), at: 'now' }),
    'null': 'null',
    'not JSON, fresh': 'not a token',
    'not JSON, aged': 'not a token',
    'empty, aged': '',
  };
  const outcomes = {};
  for (const [label, token] of Object.entries(tokens)) {
    const twins = [fs.mkdtempSync(path.join(BASE, 'snap-')), fs.mkdtempSync(path.join(BASE, 'snap-'))];
    for (const root of twins) {
      fs.writeFileSync(path.join(root, 'apply-snapshot.lock'), token);
      if (/aged/.test(label)) { const t = (Date.now() - 10 * 60 * 1000) / 1000; fs.utimesSync(path.join(root, 'apply-snapshot.lock'), t, t); }
    }
    const lease = acquireLease(twins[0]);
    if (lease.ok) releaseLease(lease);
    const r = await createdIn(twins[1]).withLease('apply-snapshot.json', { family: 'snapshot' }, async () => 'held');
    assert.equal(r.kind, lease.ok ? 'held' : 'busy', label);
    assert.deepEqual(fs.readdirSync(twins[1]), fs.readdirSync(twins[0]), `${label}: the same files after`);
    outcomes[label] = r.kind;
  }
  // Pinned, not only compared: the local lease is advisory, and today's rule reclaims another machine's lock whose pid is gone here.
  assert.equal(outcomes['another machine, its pid gone here'], 'held');
  assert.equal(outcomes['another machine, its pid running here'], 'busy');
});
