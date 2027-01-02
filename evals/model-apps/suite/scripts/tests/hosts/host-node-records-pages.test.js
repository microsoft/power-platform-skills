'use strict'; // @test area=hosts layer=unit kind=behaviour
// The page records — page ownership (host/page-ownership-records.js), the published pages (host/page-publish-records.js) and the
// deployed baseline (host/deployed-baseline.js) — through today's functions under today's leases and through the Node records
// adapter (scripts/host/node/records.js) under the port's lease, the adapter's side made of the port's lease, reads and
// unguarded writes (helpers/records-page-patterns.js). The adapter is not wired; these tests hold it to today's files first.
//   PARITY      twin folders, one change each way: the same steps in the same order, the same locks (the app's pages locks, the
//               build lock) during each write, the same folder after, the same answer.
//   DIFFERENCE  what the port answers where today's function decides for its caller, pinned so a caller switched to it decides.
//   KILLED      a change killed after each step, by either side, then run again by either side: the same state at each step for
//               both killers, and every finisher leaves the folder an uninterrupted change leaves.
//   LEASE       the app and pages leases alone: the adapter takes and lets go today's build lock (after the workspace lease, let go
//               before the callback, as a build's start does) and both pages locks, in
//               today's order and with today's contents; an earlier release's build (the legacy pages lock alone) and another
//               spelling of the app's name are excluded as today excludes them.
//   MIXED       today's leases and the adapter's exclude each other, in one process and across processes; and what one side
//               wrote is read back, after a restart, by the other.
const test = require('node:test');
const { afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { treeOf } = require('../helpers/records-trace.js');
const { pinDeadLeases } = require('../helpers/pid-gone.js');
const harness = require('../helpers/records-harness.js');
const { APP, ENV, ownershipFile, publishedName, publishedText, baselineBytes, lastRaw } = require('../helpers/records-page-patterns.js');
const { acquireAppPagesLease, withAppBuildLease, buildLockName, canonicalPagesLockName, legacyPagesLockName, WORKSPACE_TAKE_ATTEMPTS } = require('../../../../../../plugins/model-apps/scripts/host/app-operation-lease.js');
const store = require('../../../../../../plugins/model-apps/scripts/host/apply-snapshot-store.js');
const { LEASE_FILE } = store;
const { ownerStamp } = require('../../../../../../plugins/model-apps/scripts/host/process-owner.js');
const { readPageOwnership, readPendingCreations } = require('../../../../../../plugins/model-apps/scripts/host/page-ownership-records.js');
const { readPublishedPages } = require('../../../../../../plugins/model-apps/scripts/host/page-publish-records.js');
const { readBaseline } = require('../../../../../../plugins/model-apps/scripts/host/deployed-baseline.js');
const { createNodeRecords } = require('../../../../../../plugins/model-apps/scripts/host/node/records.js');
const { createNodeClock } = require('../../../../../../plugins/model-apps/scripts/host/node/clock.js');

const BASE = makeTempDir('node-records-pages-');
const folder = harness.folders(BASE);
afterEach(harness.endAll);

const CREATED = { kind: 'created', key: 'overview', pageId: '11111111-1111-4111-8111-111111111111', name: 'Overview' };
const TEARDOWN = { kind: 'teardown', key: 'overview', pageId: CREATED.pageId, name: 'Overview' };
const PENDING = { kind: 'pending', key: 'details', pageId: '22222222-2222-4222-8222-222222222222', name: 'Details', sourceSha256: 'd'.repeat(64) };
const OTHER = { kind: 'pending', key: 'other', pageId: '33333333-3333-4333-8333-333333333333', name: 'Other', sourceSha256: 'f'.repeat(64) };
const PAGES = { [CREATED.pageId]: { fingerprint: 'e'.repeat(64), files: { [PENDING.pageId]: '42', [OTHER.pageId]: '7' } } };
const SPEC = { schemaVersion: 2, pages: [], dashboards: [] };

const put = (...records) => (root) => { for (const r of records) { const f = ownershipFile(r); fs.writeFileSync(path.join(root, f.name), f.text); } };
const putFile = (name, text) => (root) => fs.writeFileSync(path.join(root, name), text);
const all = (...steps) => (root) => { for (const step of steps) step(root); };
const plain = (root) => treeOf(root).filter(([name]) => !name.endsWith('.<tmp>'));

const CASES = [
  ['page ownership: a created and a pending record saved into an empty folder', () => {}, 'page-own', { records: [CREATED, PENDING] }, 'done'],
  ['page ownership: the same records already there are kept, nothing written', put(CREATED, PENDING), 'page-own', { records: [CREATED, PENDING] }, 'done'],
  ['page ownership: a created record of that page under another name refuses', put({ ...CREATED, name: 'Renamed' }), 'page-own', { records: [CREATED] }, 'conflict',
    { legacy: [['conflict', null, `creation receipt for ${CREATED.pageId} has a different page name`]] }],
  ['page ownership: a pending creation settled retires its record alone', put(CREATED, PENDING, OTHER), 'page-settle', { ids: [PENDING.pageId.toUpperCase()] }, 'done'],
  ['page ownership: a teardown completed retires the created and teardown records of the page, under the build lease', put(CREATED, TEARDOWN, PENDING), 'page-teardown', { ids: [CREATED.pageId] }, 'done'],
  ['page ownership: a record there that cannot be read stops a settlement, nothing retired', all(put(PENDING), putFile(`page-ownership.created.${'0'.repeat(64)}.json`, '{"schemaVersion":2}\n')), 'page-settle', { ids: [PENDING.pageId] }, 'invalid',
    { legacy: [['invalid', null, new RegExp(`[\\\\/]page-ownership\\.created\\.${'0'.repeat(64)}\\.json is not a readable page-ownership record \\(unsupported version or malformed contents/identity\\)`)]], adapter: [['invalid', 'not-its-record', `page-ownership.created.${'0'.repeat(64)}.json`]] }],
  ['published pages: written fresh', () => {}, 'pages-published', { pages: PAGES }, 'done'],
  ['published pages: an earlier record replaced', putFile(publishedName(), '{"schemaVersion":3}\n'), 'pages-published', { pages: PAGES }, 'done'],
  ['baseline: as a download writes it, no lease', () => {}, 'baseline', { spec: SPEC }, 'done'],
  ['baseline: as a build writes it, under the build lease, over an earlier one', putFile('last-applied.json', '{}'), 'baseline', { spec: SPEC, leased: true }, 'done'],
];
for (const [title, setup, pattern, arg, outcome, reasons] of CASES) {
  test(`PARITY ${title}`, async () => {
    const seen = await harness.runBoth(folder, { setup, pattern, arg, outcome, reasons });
    assert.ok(seen.legacy.steps.length > 0 || pattern === 'baseline', 'the change was traced');
  });
}

test('PARITY the comparison sees a difference: a record saved with other bytes is not today\'s', async () => {
  const seen = {};
  for (const side of ['legacy', 'adapter']) {
    const root = folder(`seen-${side}`);
    seen[side] = (await harness.runOne(side, root, 'page-own', { records: [side === 'legacy' ? CREATED : { ...CREATED, name: 'Elsewhere' }] }), treeOf(root));
  }
  assert.notDeepEqual(seen.adapter, seen.legacy);
});

// Today's recordPageTeardown keeps a teardown record of the page whatever name it holds, and saveRecord throws on a created one
// with another name; the port answers `conflict` for both, so a caller switched to it reads the record and decides.
test('DIFFERENCE a teardown record of that page under another name: today keeps it and answers done, the port answers conflict; nothing changes either way', async () => {
  const words = {};
  for (const side of ['legacy', 'adapter']) {
    const root = folder(`teardown-${side}`);
    put({ ...TEARDOWN, name: 'Renamed' })(root);
    const before = plain(root);
    words[side] = (await harness.runOne(side, root, 'page-own', { records: [TEARDOWN] })).outcome;
    assert.deepEqual(plain(root), before, `${side}: nothing changed`);
  }
  assert.deepEqual(words, { legacy: 'done', adapter: 'conflict' });
});

// A rename a sharing lock refuses once (a scanner holding the target, as Windows answers EPERM): today's page-publish writer
// waits and renames again (writeFileAtomic through host/rename-retry.js, on Windows only), today's baseline writer renames once
// ({ retryLock: false }). The adapter's rows say the same (`rename: 'retry'` / `'once'`); each side's renames of the target are
// counted, so a row that stopped retrying, or started to, differs from today. Each side's RAW answer is held (today's return or
// thrown code, the port's outcome with its version) and the target's bytes: the bytes the writer was given, or none.
const RENAMES = [
  ['the published pages', 'pages-published', { pages: PAGES }, publishedName(), process.platform === 'win32' ? 2 : 1, () => Buffer.from(publishedText(PAGES))],
  ['the baseline (best-effort, one attempt)', 'baseline', { spec: SPEC }, 'last-applied.json', 1, () => Buffer.from(baselineBytes(SPEC))],
];
for (const [title, pattern, arg, target, attempts, expected] of RENAMES) {
  test(`PARITY ${title}: a rename refused once by a sharing lock is tried as today — the attempts, the answer and the folder`, async () => {
    const { setProcessWaitedMs } = require('../../../../../../plugins/model-apps/scripts/host/rename-retry.js');
    const seen = {};
    for (const side of ['legacy', 'adapter']) {
      const root = folder(`rename-${side}`);
      const real = fs.renameSync;
      const tries = [];
      fs.renameSync = function renameSync(from, to) {
        if (path.resolve(String(to)) === path.resolve(root, target)) {
          tries.push(path.basename(String(from)).replace(/\.[0-9a-f]{8,}|\d+/g, '#'));
          // As fs throws it: { errno, code, syscall, path, dest }.
          if (tries.length === 1) throw Object.assign(new Error(`EPERM: operation not permitted, rename '${from}' -> '${to}'`), { errno: -4048, code: 'EPERM', syscall: 'rename', path: String(from), dest: String(to) });
        }
        return real.apply(this, arguments);
      };
      const waited = setProcessWaitedMs(0);
      lastRaw[side] = undefined;
      try { seen[side] = { outcome: (await harness.runOne(side, root, pattern, arg)).outcome, tries }; } finally { fs.renameSync = real; setProcessWaitedMs(waited); }
      seen[side].tree = treeOf(root);
      seen[side].raw = lastRaw[side];
      seen[side].bytes = fs.existsSync(path.join(root, target)) ? fs.readFileSync(path.join(root, target)) : null;
    }
    assert.equal(seen.legacy.tries.length, attempts, 'today\'s renames of the target');
    assert.equal(seen.adapter.tries.length, attempts, 'the adapter\'s renames of the target');
    assert.deepEqual(seen.adapter.tree, seen.legacy.tree, 'the folder after, a staging file left or not');
    const bytes = expected();
    if (attempts === 2) {
      assert.deepEqual([seen.legacy.outcome, seen.adapter.outcome], ['done', 'done']);
      assert.deepEqual(seen.legacy.raw, { returned: null }, 'today\'s writer returned (nothing), not threw');
      assert.deepEqual(seen.adapter.raw, { kind: 'done', version: crypto.createHash('sha256').update(bytes).digest('hex') }, 'the port: done, at the version of the bytes written');
      for (const side of ['legacy', 'adapter']) assert.deepEqual(seen[side].bytes, bytes, `${side}: the target holds the bytes written`);
    } else {
      assert.deepEqual([seen.legacy.outcome, seen.adapter.outcome], ['failed: EPERM', 'uncertain'], 'today throws; the port cannot say whether the rename landed');
      assert.deepEqual([seen.legacy.raw, seen.adapter.raw], [{ threw: { code: 'EPERM', syscall: 'rename' } }, { kind: 'uncertain' }]);
      for (const side of ['legacy', 'adapter']) assert.equal(seen[side].bytes, null, `${side}: no target written`);
    }
  });
}

const KILLS = [
  ['a page-ownership record saved', () => {}, 'page-own', { records: [CREATED] }],
  ['a pending creation settled', put(PENDING, OTHER), 'page-settle', { ids: [PENDING.pageId] }],
  ['a teardown completed', put(CREATED, TEARDOWN), 'page-teardown', { ids: [CREATED.pageId] }],
  ['the published pages replaced', putFile(publishedName(), '{"schemaVersion":3}\n'), 'pages-published', { pages: PAGES }],
  ['the baseline written under the build lease', putFile('last-applied.json', '{}'), 'baseline', { spec: SPEC, leased: true }],
];
for (const [title, setup, pattern, arg] of KILLS) {
  test(`KILLED ${title}, after each step, by either side, then run again by either side`, async () => {
    const expected = {};
    const probe = {};
    for (const side of ['legacy', 'adapter']) {
      const root = folder(`probe-${side}`);
      setup(root);
      probe[side] = (await harness.runOne(side, root, pattern, arg)).trace.steps;
      expected[side] = plain(root);
    }
    assert.deepEqual(probe.adapter, probe.legacy, 'the same steps');
    assert.deepEqual(expected.adapter, expected.legacy, 'the same folder');
    const atStep = { legacy: [], adapter: [] };
    for (const killer of ['legacy', 'adapter']) {
      for (let n = 1; n <= probe[killer].length; n += 1) {
        for (const finisher of ['legacy', 'adapter']) {
          const root = folder(`killed-${killer}-${n}-${finisher}`);
          setup(root);
          const c = harness.child(['write', killer, pattern, root, String(n), JSON.stringify(arg)]);
          await c.waitFor(new RegExp(`^stopped ${n}$`, 'm'));
          await c.kill();
          if (finisher === 'legacy') atStep[killer].push(treeOf(root));
          pinDeadLeases(root, c.proc.pid);
          const at = `${killer} killed after step ${n} (${probe[killer][n - 1]}), ${finisher} running it again`;
          assert.equal((await harness.runOne(finisher, root, pattern, arg)).outcome, 'done', at);
          assert.deepEqual(plain(root), expected.legacy, at);
        }
      }
    }
    assert.deepEqual(atStep.adapter, atStep.legacy, 'the state each kill leaves, step by step');
  });
}

for (const family of ['pages', 'app']) {
  test(`LEASE the ${family} lease alone: today's lock files, taken and let go in today's order, with today's contents`, async () => {
    const seen = await harness.runBoth(folder, { pattern: 'lease', arg: { family }, outcome: 'done' });
    const LOCKS = family === 'app' ? [LEASE_FILE, buildLockName(APP)] : [canonicalPagesLockName(APP), legacyPagesLockName(APP)];
    const made = seen.legacy.steps.filter((step) => /^(write|open-)/.test(step)).map((step) => step.replace(/^\S+ /, ''));
    assert.deepEqual(made, LOCKS, 'the lock files, in order');
    assert.deepEqual(seen.legacy.tree, [], 'let go');
  });
}

// A build's start takes the workspace lease, then its build lock, and lets the workspace lease go before it runs
// (host/app-operation-lease.js withAppBuildLease): a --clear-workspace holds that lease while it checks and moves the folder, so no
// build starts in a folder about to move. The adapter's app lease is that start, in that order, with that bound.
test('LEASE the app lease takes the workspace lease first, then the build lock, and lets the workspace lease go before the callback — on both sides', async () => {
  const seen = await harness.runBoth(folder, { pattern: 'lease', arg: { family: 'app' }, outcome: 'done' });
  const order = [`write ${LEASE_FILE}`, `write ${buildLockName(APP)}`, `remove ${LEASE_FILE}`, `remove ${buildLockName(APP)}`];
  for (const side of ['legacy', 'adapter']) assert.deepEqual(seen[side].steps.filter((step) => /^(write|remove) /.test(step)), order, side);
});

test('LEASE a --clear-workspace in progress refuses the app lease at once on both sides, and a holder that never lets go refuses it after the same number of tries', async () => {
  // The port answers a kind, not words: the adapter's refusal is busy, today's is the clear's sentence. Both at once, no wait.
  const counted = () => {
    const sleeps = [];
    return { sleeps, clock: { now: Date.now, sleep: async (ms) => { sleeps.push(ms); return { kind: 'elapsed' }; } } };
  };
  const root = folder('clearing');
  const clearing = store.acquireLease(root);
  fs.writeFileSync(`${clearing.path}.reclaim`, clearing.token);
  const before = fs.readdirSync(root).sort();
  const adapter = counted();
  let ran = 0;
  assert.deepEqual(await createNodeRecords({ root, clock: adapter.clock }).port.withLease(APP, { family: 'app' }, async () => { ran += 1; }), { kind: 'busy' });
  const legacy = counted();
  const lockPath = path.join(root, LEASE_FILE);
  const words = `a --clear-workspace of this workspace is in progress — refusing to start an apply of '${APP}' in a folder that is being removed. Re-run the same command once that teardown has finished; if no teardown of this workspace is running, inspect ${lockPath} and ${lockPath}.reclaim and remove them only if they are abandoned.`;
  await assert.rejects(withAppBuildLease({ workspaceDir: root, appUniqueName: APP, sleep: legacy.clock.sleep }, async () => { ran += 1; }), (e) => e.code === 'workspace-busy' && e.message === words);
  assert.deepEqual([adapter.sleeps.length, legacy.sleeps.length, ran], [0, 0, 0], 'refused at once, nothing run');
  assert.deepEqual(fs.readdirSync(root).sort(), before, 'nothing written');
  assert.equal(fs.readFileSync(clearing.path, 'utf8'), clearing.token);

  const held = folder('held');
  const writer = store.acquireLease(held);
  const adapterHeld = counted();
  assert.deepEqual(await createNodeRecords({ root: held, clock: adapterHeld.clock }).port.withLease(APP, { family: 'app' }, async () => { ran += 1; }), { kind: 'busy' });
  const legacyHeld = counted();
  await assert.rejects(withAppBuildLease({ workspaceDir: held, appUniqueName: APP, sleep: legacyHeld.clock.sleep }, async () => { ran += 1; }), (e) => e.code === 'workspace-busy');
  assert.deepEqual(adapterHeld.sleeps, legacyHeld.sleeps, 'the same waits');
  assert.equal(WORKSPACE_TAKE_ATTEMPTS, 10);
  assert.deepEqual(adapterHeld.sleeps, Array(9).fill(200), 'one wait of 200 ms between each two tries');
  assert.deepEqual([ran, fs.existsSync(path.join(held, buildLockName(APP)))], [0, false]);
  store.releaseLease(writer);
});

test('LEASE an app lease whose build-lock take throws lets the workspace lease go, and the next app lease is held', async () => {
  // A folder at the build lock's name is refused by the plain-file check (host/safe-fs.js), which throws: the take of the lock fails after
  // the workspace lease is held, and must not leave it held by this process, which is alive — no later build could take it over.
  const root = folder('lock-throws');
  fs.mkdirSync(path.join(root, buildLockName(APP)));
  const { port } = createNodeRecords({ root, clock: createNodeClock() });
  let ran = 0;
  await assert.rejects(port.withLease(APP, { family: 'app' }, async () => { ran += 1; }), (e) => e && e.code === 'UNSAFE_OUTPUT');
  assert.equal(ran, 0);
  assert.equal(fs.existsSync(path.join(root, LEASE_FILE)), false, 'the workspace lease is let go');
  fs.rmdirSync(path.join(root, buildLockName(APP)));
  assert.deepEqual(await port.withLease(APP, { family: 'app' }, async () => 'next'), { kind: 'held', value: 'next' });
  assert.deepEqual(fs.readdirSync(root), []);
});

test('LEASE an earlier release\'s build (the legacy pages lock alone, a live holder) and another spelling of the app exclude both sides', async () => {
  for (const side of ['legacy', 'adapter']) {
    const root = folder(`earlier-${side}`);
    fs.writeFileSync(path.join(root, legacyPagesLockName(APP)), JSON.stringify(ownerStamp()));
    assert.equal((await harness.runOne(side, root, 'page-own', { records: [CREATED] })).outcome, 'busy', `${side}: the legacy lock alone`);
    assert.deepEqual(plain(root).map(([name]) => name), [legacyPagesLockName(APP)], `${side}: nothing written, the earlier lock left`);
    for (const [family, held] of [['pages', 'page-own'], ['app', 'page-teardown']]) {
      const other = folder(`spelling-${family}-${side}`);
      const lower = APP.toLowerCase();
      const run = async () => (await harness.runOne(side, other, 'lease', { family, app: lower })).outcome;
      run.root = other;
      assert.equal(await inProcess(side === 'legacy' ? 'adapter' : 'legacy', family, run), 'busy', `${side}: ${lower} while ${APP} holds its ${family} lease (${held})`);
    }
  }
});

// Each side holds the lease the other's change needs, in this process (a live holder: this pid) and in another (killed after).
const HELD = [
  ['pages', 'page-own', { records: [CREATED] }],
  ['app', 'page-teardown', { ids: [CREATED.pageId] }],
];
async function inProcess(side, family, run) {
  if (side === 'adapter') {
    const { port } = createNodeRecords({ root: run.root, clock: createNodeClock() });
    const held = await port.withLease(APP, { family }, () => run());
    assert.equal(held.kind, 'held');
    return held.value;
  }
  if (family === 'app') return withAppBuildLease({ workspaceDir: run.root, appUniqueName: APP }, async () => run());
  const lease = acquireAppPagesLease(run.root, APP);
  try { return await run(); } finally { lease.release(); }
}
for (const [family, pattern, arg] of HELD) {
  test(`MIXED the ${family} lease: today's and the adapter's exclude each other, in one process and across processes`, async () => {
    for (const [holder, taker] of [['legacy', 'adapter'], ['adapter', 'legacy']]) {
      const root = folder(`in-${family}-${holder}`);
      put(CREATED, TEARDOWN)(root);
      const before = plain(root);
      const run = async () => (await harness.runOne(taker, root, pattern, arg)).outcome;
      run.root = root;
      assert.equal(await inProcess(holder, family, run), 'busy', `${holder} holds in this process, ${taker} takes`);
      assert.deepEqual(plain(root), before, 'nothing changed');
      const other = folder(`cross-${family}-${holder}`);
      put(CREATED, TEARDOWN)(other);
      const c = harness.child(['hold', holder, family, other, APP, '-1']);
      await c.waitFor(/^held /m);
      assert.equal((await harness.runOne(taker, other, pattern, arg)).outcome, 'busy', `${holder} holds in another process, ${taker} takes`);
      await c.kill();
      assert.ok(pinDeadLeases(other, c.proc.pid).files.length > 0, 'the killed holder owned the lease');
      assert.equal((await harness.runOne(taker, other, pattern, arg)).outcome, 'done', 'once the holder is gone');
    }
  });
}

// A token one process obtained is never in what it saves for good: the record naming it is refused, not masked, so a fresh
// process that never saw the token, saving the same record again, finds today's bytes and answers kept.
test('MIXED a create-if-absent retried by a fresh process that did not note the token answers kept, never conflict', async () => {
  const root = folder('canonical');
  const token = `nodesecret${'5a'.repeat(12)}`;
  const first = harness.child(['write', 'adapter', 'page-own-noted', root, '0', JSON.stringify({ token, records: [PENDING] })]);
  assert.equal((await first.finish(/^done (\S+)$/m))[1], 'misuse,done', 'the record naming the token is refused, the other saved');
  const kept = fs.readdirSync(root).filter((n) => n.startsWith('page-ownership.'));
  assert.deepEqual(kept, [ownershipFile(PENDING).name], 'only the record that does not name the token is there');
  assert.equal(fs.readFileSync(path.join(root, kept[0]), 'utf8'), ownershipFile(PENDING).text, 'today\'s bytes');
  const again = harness.child(['write', 'adapter', 'page-own-noted', root, '0', JSON.stringify({ records: [PENDING] })]);
  assert.equal((await again.finish(/^done (\S+)$/m))[1], 'kept', 'the retry finds its own bytes');
  assert.equal(fs.readFileSync(path.join(root, kept[0]), 'utf8'), ownershipFile(PENDING).text, 'and leaves them');
});

// Each side reads back everything the writer left, whole: today's functions their full records, the adapter every record's
// bytes. The two writers' folders must read back the same by either reader.
async function readBack(root) {
  const { port } = createNodeRecords({ root, clock: createNodeClock() });
  const bytes = {};
  for (const name of [...[CREATED, PENDING].map((r) => ownershipFile(r).name), publishedName(), 'last-applied.json']) {
    const r = await port.read(name);
    bytes[name] = r && Buffer.from(r.bytes).toString('utf8');
  }
  return {
    legacy: {
      ownership: readPageOwnership(root, APP, ENV),
      pending: [...readPendingCreations(root, APP, ENV)],
      published: [...readPublishedPages(root, APP, ENV)],
      baseline: readBaseline(root, { environment: ENV, appUniqueName: APP }),
    },
    adapter: bytes,
  };
}

test('MIXED what one side wrote in another process is read back, after a restart, by the other', async () => {
  const writes = [['page-own', { records: [CREATED, PENDING] }], ['pages-published', { pages: PAGES }], ['baseline', { spec: SPEC }]];
  const read = {};
  for (const [writer, reader] of [['legacy', 'adapter'], ['adapter', 'legacy']]) {
    const root = folder(`restart-${writer}`);
    for (const [pattern, arg] of writes) {
      const c = harness.child(['write', writer, pattern, root, '0', JSON.stringify(arg)]);
      await c.finish(/^done done$/m);
    }
    read[writer] = await readBack(root);
    const { legacy, adapter } = read[writer];
    for (const r of [CREATED, PENDING]) assert.equal(adapter[ownershipFile(r).name], ownershipFile(r).text, `${writer}: ${r.kind} bytes`);
    assert.deepEqual(legacy.pending, [[PENDING.key, [{ pageId: PENDING.pageId, sent: [{ name: PENDING.name, sourceSha256: PENDING.sourceSha256 }] }]]], `${writer}: the pending creation, whole`);
    assert.deepEqual(legacy.ownership.created, [ownershipFile(CREATED).record], `${writer}: the created page, whole`);
    assert.deepEqual(legacy.published, Object.entries(PAGES).map(([id, page]) => [id, { fingerprint: page.fingerprint, files: new Map(Object.entries(page.files)) }]), `${writer}: the published pages, whole`);
    assert.ok(legacy.baseline, `${writer}: the baseline reads back`);
    // And the reader's own change over it is the one it makes on its own files.
    assert.equal((await harness.runOne(reader, root, 'page-settle', { ids: [PENDING.pageId] })).outcome, 'done');
    assert.equal(readPendingCreations(root, APP, ENV).size, 0);
  }
  assert.deepEqual(read.adapter.adapter, read.legacy.adapter, 'every record\'s bytes, whichever side wrote them');
  assert.deepEqual(read.adapter.legacy, read.legacy.legacy, 'every record today\'s functions read, whole, whichever side wrote them');
});
