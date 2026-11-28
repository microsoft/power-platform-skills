'use strict';
// The workspace's record families through the journal port's files adapter (lib/journal-node-files.js with
// lib/journal-node-families.js), held to today's writers and readers: for each family, the journal writes the bytes
// the legacy writer writes, reads what the legacy writer wrote (the oldest shape it still reads included), and the
// legacy reader reads what the journal wrote. Then the lifecycles a workspace really sees: legacy and journal builds
// taking turns on one folder, a second process on the same folder, and a legacy build after the journal has written.
// Every place the journal behaves otherwise than the legacy path is a test titled "difference:".
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { makeTempDir } = require('./helpers/temp-dirs.js');
const { createNodeFilesJournal } = require('../lib/journal-node-files.js');
const families = require('../lib/journal-node-families.js');
const { writeFileAtomic } = require('../lib/apply-snapshot-store.js');
const { withRecordLease } = require('../lib/record-lease.js');
const { environmentFingerprint } = require('../lib/page-ownership-records.js');
const dashboards = require('../lib/dashboard-creation-records.js');
const ownership = require('../lib/page-ownership-records.js');
const published = require('../lib/page-publish-records.js');
const { CODES: MB, openManagedBindings } = require('../lib/managed-bindings.js');
const baseline = require('../lib/deployed-baseline.js');
const { makeTurnBindingStore } = require('../lib/page-turn-store.js');
const { makeTurnRecord } = require('../lib/page-turn-intent.js');
const { open: openStore, settleForm, apiPlan, codeOf } = require('./helpers/managed-rows.js');
const { JOURNAL_VERSION_UNKNOWN, JOURNAL_CAPACITY, JOURNAL_WRITE_FAILED } = require('../../engine/ports/journal.js');

const ENV = 'https://contoso.crm.dynamics.com';
const APP = 'contoso_app';
const SOL = 'contoso_solution';
const FP = environmentFingerprint(ENV);
const ID_A = '11111111-aaaa-4aaa-8aaa-111111111111';
const ID_B = '22222222-bbbb-4bbb-8bbb-222222222222';
const ID_C = '33333333-cccc-4ccc-8ccc-333333333333';
const H = (c) => c.repeat(64);
const LIB = path.join(__dirname, '..', 'lib');
const NO_WAIT = Object.freeze({ attempts: 1, sleep: () => {} });

const journalOf = (workspaceDir, family, extra = {}) => createNodeFilesJournal({ workspaceDir, family, ...extra });
const bytes = (file) => fs.readFileSync(file);
const dir = (prefix) => makeTempDir(`jnf-${prefix}-`);
async function outcome(promise) {
  try { return { value: await promise }; } catch (e) { return { error: e }; }
}
const outcomeSync = (fn) => { try { return { value: fn() }; } catch (e) { return { error: e }; } };
// Run a legacy writer in another Node process, synchronously: what a second build on the same folder does.
function inChild(script, ...args) {
  const r = spawnSync(process.execPath, ['-e', script, LIB, ...args], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`the child process failed: ${r.stderr}`);
  return r.stdout.trim();
}
// Another process takes a record's writer lease and keeps it for `ms`; resolves once it holds it.
function holdLeaseInChild(root, file, ms) {
  const script = "const fs=require('node:fs');const {withRecordLease}=require(require('node:path').join(process.argv[1],'record-lease.js'));"
    + "const r=withRecordLease(process.argv[2],process.argv[3],()=>{fs.writeSync(1,'held\\n');Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,Number(process.argv[4]));});"
    + "if(!r.ok){fs.writeSync(2,r.reason);process.exit(3);}";
  const child = spawn(process.execPath, ['-e', script, LIB, root, file, String(ms)], { stdio: ['ignore', 'pipe', 'pipe'] });
  const exited = new Promise((resolve) => child.on('exit', resolve));
  const held = new Promise((resolve, reject) => {
    child.stdout.on('data', (d) => { if (String(d).includes('held')) resolve(); });
    child.on('exit', (code) => reject(new Error(`the lease holder exited (${code}) before it held the lease`)));
  });
  return { held, exited };
}

// --- dashboard-creation ---------------------------------------------------------------------------------------------
const DSCOPE = families.dashboardCreationScope(ENV, APP, SOL);
const dashFile = (ws) => dashboards.dashboardCreationRecordPath(ws, ENV, APP, SOL);
const dashLegacy = (ws) => [...dashboards.readDashboardCreations(ws, ENV, APP, SOL).values()];
const dashRun = (ws, extra = {}) => dashboards.openDashboardCreations({ workspaceDir: ws, environment: ENV, appUniqueName: APP, solutionUniqueName: SOL, ...extra });
const dashMap = (entries) => {
  const { dashboardNameKey } = require('../lib/app-spec.js');
  return new Map(entries.map((e) => [dashboardNameKey(e.name), e]));
};

test('dashboard creation: the family names the legacy file, and app and solution names in any case are the same file', () => {
  const ws = dir('dash');
  assert.equal(path.join(ws, families.dashboardCreationFamily.fileName(DSCOPE)), dashFile(ws));
  assert.equal(families.dashboardCreationFamily.fileName(families.dashboardCreationScope(ENV, 'Contoso_App', 'CONTOSO_SOLUTION')), path.basename(dashFile(ws)));
});

for (const [label, entries] of [
  ['one entry', [{ name: 'Ops Overview', id: ID_A }]],
  ['a reported id, and names sorted as Dataverse compares them', [{ name: 'sales', id: ID_B, reportedId: ID_C }, { name: 'Ops', id: ID_A }]],
  ['a dashboard named __proto__', [{ name: '__proto__', id: ID_A }, { name: 'caf\u00e9', id: ID_B }]],
]) {
  test(`dashboard creation: the journal writes the legacy writer's bytes (${label})`, async () => {
    const legacy = dir('dash-legacy');
    const port = dir('dash-port');
    dashboards.writeDashboardCreations(legacy, ENV, APP, SOL, dashMap(entries));
    assert.equal((await journalOf(port, families.dashboardCreationFamily).begin(DSCOPE, entries)).acquired, true);
    assert.deepEqual(bytes(dashFile(port)), bytes(dashFile(legacy)));
    assert.deepEqual(dashLegacy(port), dashLegacy(legacy));
  });
}

test('dashboard creation: through note, note, observe and clear of a legacy run, the journal reads every state and writes it again byte for byte', async () => {
  const ws = dir('dash');
  const run = dashRun(ws);
  const steps = [() => run.note('Ops', ID_A), () => run.note('Sales', ID_B), () => run.observe('Sales', ID_C), () => run.clear('Ops')];
  for (const step of steps) {
    assert.equal(step(), true);
    const read = await journalOf(ws, families.dashboardCreationFamily).read(DSCOPE);
    assert.deepEqual(read.value, dashLegacy(ws));
    const again = dir('dash-port');
    await journalOf(again, families.dashboardCreationFamily).begin(DSCOPE, read.value);
    assert.deepEqual(bytes(dashFile(again)), bytes(dashFile(ws)));
  }
  assert.equal(run.clear('Sales'), true);
  assert.equal(await journalOf(ws, families.dashboardCreationFamily).read(DSCOPE), null);
});

test('dashboard creation: legacy and journal take turns on one record, and a legacy build after the journal reads and changes what it wrote', async () => {
  const ws = dir('dash');
  const journal = journalOf(ws, families.dashboardCreationFamily);
  const { record } = await journal.begin(DSCOPE, [{ name: 'Ops', id: ID_A }]);
  const legacy = dashRun(ws);
  assert.deepEqual(legacy.idsOf('ops'), [ID_A]);
  assert.equal(legacy.note('Sales', ID_B), true);
  const stale = await journal.replace(DSCOPE, record.revision, []);
  assert.equal(stale.ok, false, 'the legacy change moved the revision');
  assert.deepEqual(stale.current.value.map((e) => e.name), ['Ops', 'Sales']);
  const next = stale.current.value.map((e) => (e.name === 'Sales' ? { ...e, reportedId: ID_C } : e));
  assert.equal((await journal.replace(DSCOPE, stale.current.revision, next)).ok, true);
  const downgraded = dashRun(ws);
  assert.deepEqual(downgraded.idsOf('SALES'), [ID_B, ID_C]);
  assert.equal(downgraded.clear('Ops'), true);
  assert.equal(downgraded.clear('Sales'), true);
  assert.equal(fs.existsSync(dashFile(ws)), false);
  assert.equal(await journal.read(DSCOPE), null);
});

test('dashboard creation: the journal refuses exactly the files the legacy reader refuses, and reads the others as it does', async () => {
  const record = (dash, over = {}) => JSON.stringify({ schemaVersion: 1, environmentFingerprint: FP, appUniqueName: APP, solutionUniqueName: SOL, dashboards: dash, ...over }) + '\n';
  const cases = [
    ['an entry with a braced, upper-case id', record({ Ops: { id: `{${ID_A.toUpperCase()}}` } }), true],
    ['an entry with a reported id', record({ Ops: { id: ID_A, reportedId: ID_B } }), true],
    ['another app', record({ Ops: { id: ID_A } }, { appUniqueName: 'contoso_other' }), false],
    ['an id that is no id', record({ Ops: { id: 'not-an-id' } }), false],
    ['a reported id equal to the id', record({ Ops: { id: ID_A, reportedId: ID_A } }), false],
    ['a key the writer does not write', record({ Ops: { id: ID_A, note: 'x' } }), false],
    ['two names Dataverse compares as one', record({ Ops: { id: ID_A }, OPS: { id: ID_B } }), false],
    ['dashboards as a list', record([]), false],
    ['a torn file', '{"schemaVersion":1,"dashboards":{', false],
  ];
  for (const [label, text, readable] of cases) {
    const ws = dir('dash');
    fs.writeFileSync(dashFile(ws), text);
    const legacy = outcomeSync(() => dashLegacy(ws));
    const port = await outcome(journalOf(ws, families.dashboardCreationFamily).read(DSCOPE));
    assert.equal(!legacy.error, readable, `${label}: the legacy reader`);
    assert.equal(!port.error, readable, `${label}: the journal`);
    if (readable) assert.deepEqual(port.value.value, legacy.value, label);
    assert.equal(fs.readFileSync(dashFile(ws), 'utf8'), text, `${label}: left as it is`);
  }
});

test('dashboard creation: a record of an unknown version is refused by both, the journal with its version code', async () => {
  const ws = dir('dash');
  const text = JSON.stringify({ schemaVersion: 2, environmentFingerprint: FP, appUniqueName: APP, solutionUniqueName: SOL, dashboards: {} }) + '\n';
  fs.writeFileSync(dashFile(ws), text);
  assert.throws(() => dashLegacy(ws));
  await assert.rejects(journalOf(ws, families.dashboardCreationFamily).read(DSCOPE), { code: JOURNAL_VERSION_UNKNOWN });
  await assert.rejects(journalOf(ws, families.dashboardCreationFamily).begin(DSCOPE, [{ name: 'Ops', id: ID_A }]), { code: JOURNAL_VERSION_UNKNOWN });
  const warned = [];
  assert.equal(dashRun(ws, { warn: (m) => warned.push(m) }).note('Ops', ID_A), false, 'the legacy run does not write over it either');
  assert.equal(fs.readFileSync(dashFile(ws), 'utf8'), text);
});

test('dashboard creation: a legacy build in another process waits on the journal\'s writer lease, and the journal on its', async () => {
  const ws = dir('dash');
  const child = "const r=require(require('node:path').join(process.argv[1],'dashboard-creation-records.js'));"
    + "const run=r.openDashboardCreations({workspaceDir:process.argv[2],environment:process.argv[3],appUniqueName:process.argv[4],solutionUniqueName:process.argv[5],warn:(m)=>process.stderr.write(m),lease:{attempts:1,sleep(){}}});"
    + 'console.log(run.note(process.argv[6],process.argv[7]));';
  let childAnswer;
  // The legacy build runs while the journal holds the lease, between its read and its write.
  const writeFile = (file, text) => { childAnswer = inChild(child, ws, ENV, APP, SOL, 'Sales', ID_B); writeFileAtomic(file, text); };
  await journalOf(ws, families.dashboardCreationFamily, { writeFile }).begin(DSCOPE, [{ name: 'Ops', id: ID_A }]);
  assert.equal(childAnswer, 'false', 'the legacy note could not take the lease');
  assert.deepEqual(dashLegacy(ws).map((e) => e.name), ['Ops']);
  // And the other way: another process holds the lease; the journal's write is refused, certainly not written.
  const holder = holdLeaseInChild(ws, path.basename(dashFile(ws)), 1500);
  await holder.held;
  const journal = journalOf(ws, families.dashboardCreationFamily, { lease: NO_WAIT });
  const current = await journal.read(DSCOPE);
  await assert.rejects(journal.replace(DSCOPE, current.revision, []), (e) => e.code === JOURNAL_WRITE_FAILED && e.uncertain === false);
  assert.equal(await holder.exited, 0);
  assert.deepEqual(await journal.replace(DSCOPE, current.revision, []), { ok: true, revision: null });
});

// --- page-ownership -------------------------------------------------------------------------------------------------
const OWN = {
  created: { kind: 'created', environment: ENV, appUniqueName: APP, key: 'overview', pageId: ID_A, name: 'Overview' },
  teardown: { kind: 'teardown', environment: ENV, appUniqueName: APP, key: null, pageId: ID_B, name: 'Navigation' },
  pending: { kind: 'pending', environment: ENV, appUniqueName: APP, key: 'sales', pageId: ID_C, name: 'Sales', sourceSha256: H('a') },
};
const ownScope = (k) => families.pageOwnershipScope(OWN[k]);
const ownFile = (ws, k) => path.join(ws, families.pageOwnershipFamily.fileName(ownScope(k)));
function ownLegacyWrite(ws, k) {
  const o = OWN[k];
  if (k === 'created') return ownership.recordPageCreation(ws, o.appUniqueName, o.key, o.pageId, o.name, ENV);
  if (k === 'pending') return ownership.recordPagePending(ws, o.appUniqueName, o.key, o.pageId, o.name, ENV, o.sourceSha256);
  return ownership.recordPageTeardown(ws, o.appUniqueName, [{ key: o.key, id: o.pageId, name: o.name }], ENV);
}

for (const kind of ['created', 'teardown', 'pending']) {
  test(`page ownership (${kind}): the journal names and writes the legacy record, byte for byte, and each reads the other's`, async () => {
    const legacy = dir('own-legacy');
    const port = dir('own-port');
    ownLegacyWrite(legacy, kind);
    assert.ok(fs.existsSync(ownFile(legacy, kind)), 'the family names the file the legacy writer wrote');
    const begun = await journalOf(port, families.pageOwnershipFamily).begin(ownScope(kind), { name: OWN[kind].name });
    assert.equal(begun.acquired, true);
    assert.deepEqual(bytes(ownFile(port, kind)), bytes(ownFile(legacy, kind)));
    const read = await journalOf(legacy, families.pageOwnershipFamily).read(ownScope(kind));
    assert.deepEqual(read.value, JSON.parse(fs.readFileSync(ownFile(legacy, kind), 'utf8')));
    if (kind === 'pending') assert.deepEqual([...ownership.readPendingCreations(port, APP, ENV).keys()], ['sales']);
    else assert.equal(ownership.readPageOwnership(port, APP, ENV)[kind].length, 1);
  });
}

test('page ownership: a begin of a receipt the legacy writer saved answers that receipt; a legacy save after the journal answers the journal\'s', async () => {
  const ws = dir('own');
  const legacy = ownLegacyWrite(ws, 'created');
  const begun = await journalOf(ws, families.pageOwnershipFamily).begin(ownScope('created'), { name: 'Overview' });
  assert.equal(begun.acquired, false);
  assert.deepEqual(begun.record.value, legacy);
  const other = dir('own');
  const { record } = await journalOf(other, families.pageOwnershipFamily).begin(ownScope('pending'), { name: 'Sales' });
  assert.deepEqual(ownLegacyWrite(other, 'pending'), record.value);
  assert.throws(() => ownership.recordPageCreation(ws, APP, 'overview', ID_A, 'Renamed', ENV), /different page name/, 'the legacy writer refuses another name for a journal-written receipt as for its own');
});

test('page ownership: the journal releases what the legacy writer saved, and the legacy consume removes what the journal wrote', async () => {
  const ws = dir('own');
  ownLegacyWrite(ws, 'created');
  const journal = journalOf(ws, families.pageOwnershipFamily);
  const held = await journal.read(ownScope('created'));
  assert.deepEqual(await journal.release(ownScope('created'), held.revision), { ok: true, current: null });
  assert.deepEqual(ownership.readPageOwnership(ws, APP, ENV).created, []);
  await journal.begin(ownScope('pending'), { name: 'Sales' });
  ownership.completePendingCreations(ws, APP, [ID_C], ENV);
  assert.equal(await journal.read(ownScope('pending')), null);
  assert.equal(ownership.checkPageOwnershipClearable(ws).ok, true);
});

test('page ownership: the oldest receipt (version 1) halts both, and the journal says it is an unknown version', async () => {
  const ws = dir('own');
  const text = JSON.stringify({ schemaVersion: 1, kind: 'created', appUniqueName: APP, key: 'overview', pageId: ID_A, name: 'Overview', environmentFingerprint: FP }) + '\n';
  fs.writeFileSync(ownFile(ws, 'created'), text);
  assert.throws(() => ownership.readPageOwnership(ws, APP, ENV), /inspect it/);
  await assert.rejects(journalOf(ws, families.pageOwnershipFamily).read(ownScope('created')), { code: JOURNAL_VERSION_UNKNOWN });
  await assert.rejects(journalOf(ws, families.pageOwnershipFamily).begin(ownScope('created'), { name: 'Overview' }), { code: JOURNAL_VERSION_UNKNOWN });
  assert.equal(fs.readFileSync(ownFile(ws, 'created'), 'utf8'), text);
});

test('difference: page ownership is read by listing the folder, which the port cannot do; one damaged receipt halts every legacy read, and no journal read of another scope', async () => {
  const ws = dir('own');
  ownLegacyWrite(ws, 'created');
  fs.writeFileSync(ownFile(ws, 'teardown'), '{');
  assert.throws(() => ownership.readPageOwnership(ws, APP, ENV), /inspect it/);
  assert.equal(ownership.checkPageOwnershipClearable(ws).ok, false);
  assert.equal((await journalOf(ws, families.pageOwnershipFamily).read(ownScope('created'))).value.name, 'Overview');
});

test('difference: the legacy page-ownership writer takes no lease, so the journal\'s lease does not keep it out: a receipt it saves between the journal\'s check and its write is replaced', async () => {
  const ws = dir('own');
  let legacy;
  const writeFile = (file, text) => { legacy = ownership.recordPageCreation(ws, APP, 'overview', ID_A, 'Legacy name', ENV); writeFileAtomic(file, text); };
  const begun = await journalOf(ws, families.pageOwnershipFamily, { writeFile }).begin(ownScope('created'), { name: 'Overview' });
  assert.equal(begun.acquired, true);
  assert.equal(legacy.name, 'Legacy name', 'the legacy writer was told its receipt is saved');
  assert.equal(ownership.readPageOwnership(ws, APP, ENV).created[0].name, 'Overview', 'and the journal\'s write replaced it');
});

test('difference: a page-ownership receipt larger than the journal allows is refused before it is written, and refused when read; the legacy path has no limit', async () => {
  const long = { ...OWN.created, name: 'n'.repeat(70 * 1024) };
  await assert.rejects(journalOf(dir('own'), families.pageOwnershipFamily).begin(families.pageOwnershipScope(long), { name: long.name }), { code: JOURNAL_CAPACITY });
  const ws = dir('own');
  ownership.recordPageCreation(ws, APP, 'overview', ID_A, long.name, ENV);
  assert.equal(ownership.readPageOwnership(ws, APP, ENV).created.length, 1);
  await assert.rejects(journalOf(ws, families.pageOwnershipFamily).read(families.pageOwnershipScope(long)), /not a plain file of a record/);
});

// --- page-published -------------------------------------------------------------------------------------------------
const PSCOPE = families.pagePublishedScope(ENV, APP);
const pubFile = (ws) => published.publishedRecordPath(ws, APP, ENV);
const pubMap = () => new Map([
  [ID_B, { fingerprint: H('b'), files: new Map([[ID_C, '1002'], [ID_B, '1001']]) }],
  [ID_A, { fingerprint: H('a') }],
]);

test('page published: the family names the legacy file, and the journal writes the legacy writer\'s bytes, an empty record included', async () => {
  for (const map of [pubMap(), new Map()]) {
    const legacy = dir('pub-legacy');
    const port = dir('pub-port');
    published.writePublishedPages(legacy, APP, ENV, map);
    await journalOf(port, families.pagePublishedFamily).begin(PSCOPE, map);
    assert.equal(path.join(port, families.pagePublishedFamily.fileName(PSCOPE)), pubFile(port));
    assert.deepEqual(bytes(pubFile(port)), bytes(pubFile(legacy)));
    assert.deepEqual(published.readPublishedPages(port, APP, ENV), published.readPublishedPages(legacy, APP, ENV));
  }
});

for (const [version, pages] of [
  [1, { [ID_A]: H('a'), [ID_B]: 'not a hash', 'not-a-guid': H('c') }],
  [2, { [ID_A]: { fingerprint: H('a'), files: { [ID_C]: '7' } }, [ID_B]: { fingerprint: 'x' } }],
  [3, { [ID_A]: { fingerprint: H('a'), files: { [ID_C]: '7' } }, [ID_B]: { fingerprint: H('b'), files: { 'not-a-guid': '7' } } }],
]) {
  test(`page published: a version ${version} record is read by the journal as the legacy reader reads it, and written back as version 3`, async () => {
    const ws = dir('pub');
    fs.mkdirSync(ws, { recursive: true });
    fs.writeFileSync(pubFile(ws), JSON.stringify({ schemaVersion: version, environmentFingerprint: FP, appUniqueName: APP, pages }));
    const journal = journalOf(ws, families.pagePublishedFamily);
    const read = await journal.read(PSCOPE);
    assert.deepEqual(read.value, published.readPublishedPages(ws, APP, ENV));
    assert.equal((await journal.replace(PSCOPE, read.revision, read.value)).ok, true);
    assert.equal(JSON.parse(fs.readFileSync(pubFile(ws), 'utf8')).schemaVersion, 3);
    assert.deepEqual(published.readPublishedPages(ws, APP, ENV), read.value);
  });
}

test('page published: legacy and journal take turns; the legacy write takes no lease and checks no revision, and the journal\'s next replace sees it', async () => {
  const ws = dir('pub');
  const journal = journalOf(ws, families.pagePublishedFamily);
  const { record } = await journal.begin(PSCOPE, pubMap());
  const legacyRead = published.readPublishedPages(ws, APP, ENV);
  legacyRead.delete(ID_A);
  published.writePublishedPages(ws, APP, ENV, legacyRead);
  const stale = await journal.replace(PSCOPE, record.revision, new Map());
  assert.equal(stale.ok, false);
  assert.deepEqual([...stale.current.value.keys()], [ID_B]);
});

test('difference: page published is a cache the legacy reader never fails on; the journal refuses a damaged, foreign, unknown-version or oversized record and never writes over it', async () => {
  const good = (over) => JSON.stringify({ schemaVersion: 3, environmentFingerprint: FP, appUniqueName: APP, pages: {}, ...over });
  for (const [label, text, code] of [
    ['torn', '{"schemaVersion":3,"pages":{'],
    ['another app', good({ appUniqueName: 'contoso_other' })],
    ['version 4', good({ schemaVersion: 4 }), JOURNAL_VERSION_UNKNOWN],
    ['larger than the kind allows', good({ pad: 'x'.repeat(1 << 20) })],
  ]) {
    const ws = dir('pub');
    fs.writeFileSync(pubFile(ws), text);
    assert.equal(published.readPublishedPages(ws, APP, ENV).size, 0, `${label}: the legacy reader reads nothing known`);
    const port = await outcome(journalOf(ws, families.pagePublishedFamily).read(PSCOPE));
    assert.ok(port.error, `${label}: the journal refuses it`);
    if (code) assert.equal(port.error.code, code, label);
    await assert.rejects(journalOf(ws, families.pagePublishedFamily).begin(PSCOPE, pubMap()), undefined, `${label}: and does not write over it`);
    assert.equal(fs.readFileSync(pubFile(ws), 'utf8'), text);
    published.writePublishedPages(ws, APP, ENV, pubMap());
    assert.equal(published.readPublishedPages(ws, APP, ENV).size, 2, `${label}: the legacy writer replaces it`);
  }
});

test('difference: a legacy page-published write from another process is not kept out by the journal\'s lease, and the journal\'s write replaces it', async () => {
  const ws = dir('pub');
  const child = "const r=require(require('node:path').join(process.argv[1],'page-publish-records.js'));"
    + "r.writePublishedPages(process.argv[2],process.argv[3],process.argv[4],new Map([[process.argv[5],{fingerprint:'c'.repeat(64)}]]));console.log('written');";
  let childAnswer;
  const writeFile = (file, text) => { childAnswer = inChild(child, ws, APP, ENV, ID_C); writeFileAtomic(file, text); };
  await journalOf(ws, families.pagePublishedFamily, { writeFile }).begin(PSCOPE, pubMap());
  assert.equal(childAnswer, 'written');
  assert.deepEqual([...published.readPublishedPages(ws, APP, ENV).keys()].sort(), [ID_A, ID_B], 'the other process\'s page is gone');
});

// --- managed-bindings -----------------------------------------------------------------------------------------------
const MSCOPE = families.managedBindingsScope(ENV, APP, SOL);

for (const [label, prepare, version] of [
  ['an old-family store (version 1)', (store) => settleForm(store), 1],
  ['a store with configuration rows (version 2)', (store) => { settleForm(store); store.prepareAttemptSet([apiPlan()]); }, 2],
]) {
  test(`managed bindings: ${label} is read by the journal as the store reads it, and written back byte for byte`, async () => {
    const ws = dir('mb');
    const store = openStore(ws);
    prepare(store);
    assert.equal(path.join(ws, families.managedBindingsFamily.fileName(MSCOPE)), store.file);
    const text = fs.readFileSync(store.file, 'utf8');
    assert.equal(JSON.parse(text).schemaVersion, version);
    const read = await journalOf(ws, families.managedBindingsFamily).read(MSCOPE);
    assert.deepEqual(read.value.envelope, JSON.parse(text));
    assert.equal(read.value.invalidGroups.size, 0);
    const port = dir('mb-port');
    await journalOf(port, families.managedBindingsFamily).begin(MSCOPE, read.value.envelope);
    assert.equal(fs.readFileSync(path.join(port, path.basename(store.file)), 'utf8'), text);
    assert.equal(codeOf(() => openStore(port).readGroup('form', 'account/main')), null, 'the store reads the journal\'s copy');
  });
}

test('managed bindings: the store and the journal take turns on one file, and the store goes on after the journal has written', async () => {
  const ws = dir('mb');
  settleForm(openStore(ws));
  const journal = journalOf(ws, families.managedBindingsFamily);
  const read = await journal.read(MSCOPE);
  const next = { ...read.value.envelope, revision: read.value.envelope.revision + 1 };
  const written = await journal.replace(MSCOPE, read.revision, next);
  assert.equal(written.ok, true);
  const store = openStore(ws);
  store.prepareAttemptSet([apiPlan()]);
  const after = JSON.parse(fs.readFileSync(store.file, 'utf8'));
  assert.deepEqual([after.schemaVersion, after.revision], [2, next.revision + 1]);
  const stale = await journal.replace(MSCOPE, written.revision, next);
  assert.equal(stale.ok, false, 'the store\'s write moved the revision');
  assert.equal(stale.current.value.envelope.revision, after.revision);
});

test('managed bindings: the store and the journal take the same writer lease', async () => {
  const ws = dir('mb');
  const store = openStore(ws);
  settleForm(store);
  const journal = journalOf(ws, families.managedBindingsFamily, { lease: NO_WAIT });
  const read = await journal.read(MSCOPE);
  let inner;
  withRecordLease(ws, path.basename(store.file), () => { inner = journal.replace(MSCOPE, read.revision, read.value.envelope); });
  await assert.rejects(inner, (e) => e.code === JOURNAL_WRITE_FAILED && e.uncertain === false);
  let busy;
  const legacyStore = () => openManagedBindings({ workspaceDir: ws, environment: ENV, appUniqueName: APP, solutionUniqueName: SOL, deps: { lease: NO_WAIT } });
  const writeFile = (file, text) => { busy = codeOf(() => legacyStore().prepareAttemptSet([apiPlan()])); writeFileAtomic(file, text); };
  await journalOf(ws, families.managedBindingsFamily, { writeFile }).replace(MSCOPE, read.revision, { ...read.value.envelope, revision: 9 });
  assert.equal(busy, MB.busy, 'the store, run while the journal holds the lease, is told the store is busy');
});

test('difference: a managed binding store of an unknown version is refused by both, the store as unreadable and the journal as an unknown version', async () => {
  const ws = dir('mb');
  const store = openStore(ws);
  settleForm(store);
  const text = fs.readFileSync(store.file, 'utf8').replace('"schemaVersion": 1', '"schemaVersion": 3');
  fs.writeFileSync(store.file, text);
  assert.equal(codeOf(() => openStore(ws)), MB.unreadable);
  await assert.rejects(journalOf(ws, families.managedBindingsFamily).read(MSCOPE), { code: JOURNAL_VERSION_UNKNOWN });
});

test('difference: the store\'s own rules sit above the cell; the journal writes an envelope the store would never write (a group it can no longer use, its revision unchanged)', async () => {
  const ws = dir('mb');
  settleForm(openStore(ws));
  const journal = journalOf(ws, families.managedBindingsFamily);
  const read = await journal.read(MSCOPE);
  const broken = JSON.parse(JSON.stringify(read.value.envelope));
  broken.groups[0].proofSchema = '';
  assert.equal((await journal.replace(MSCOPE, read.revision, broken)).ok, true);
  const again = await journal.read(MSCOPE);
  assert.equal(again.value.envelope.revision, read.value.envelope.revision);
  assert.equal(again.value.invalidGroups.size, 1);
  assert.equal(codeOf(() => openStore(ws).readGroup('form', 'account/main')), MB.groupInvalid);
});

// --- last-applied ---------------------------------------------------------------------------------------------------
const LSCOPE = families.lastAppliedScope(ENV, APP);
const spec = (name = 'A', uniqueName = APP) => ({ solution: { uniqueName: SOL, publisherPrefix: 'contoso' }, app: { name, uniqueName }, pages: [{ key: 'home', name: 'Home', source: { kind: 'tsx', codeFile: 'pages/home.tsx' } }] });
function appFolder() {
  const appDir = dir('base');
  fs.mkdirSync(path.join(appDir, 'pages'));
  fs.writeFileSync(path.join(appDir, 'pages', 'home.tsx'), 'export default () => null;');
  return { appDir, ws: path.join(appDir, '.maker-workspace') };
}

test('last applied: the journal reads the legacy snapshot as the legacy reader does, writes the same bytes (no newline), and the legacy reader reads them', async () => {
  const { appDir, ws } = appFolder();
  baseline.writeBaseline(ws, spec(), { appDir, environment: ENV, appUniqueName: APP });
  const read = await journalOf(ws, families.lastAppliedFamily).read(LSCOPE);
  assert.deepEqual(read.value, baseline.readBaseline(ws, { environment: ENV, appUniqueName: APP }));
  const port = dir('base-port');
  const text = fs.readFileSync(baseline.baselinePath(ws), 'utf8');
  await journalOf(port, families.lastAppliedFamily).begin(LSCOPE, JSON.parse(text));
  assert.equal(fs.readFileSync(baseline.baselinePath(port), 'utf8'), text);
  assert.ok(!text.endsWith('\n'));
  assert.deepEqual(baseline.readBaseline(port, { environment: ENV, appUniqueName: 'CONTOSO_APP' }), read.value);
});

test('last applied: the oldest shapes — a snapshot without stamps, a stamped spec of schema version 1 — are read by the journal as by the legacy reader', async () => {
  const ws = dir('base');
  fs.writeFileSync(baseline.baselinePath(ws), JSON.stringify(spec()));
  assert.equal(baseline.readBaseline(ws, { environment: ENV, appUniqueName: APP }), null);
  assert.equal((await journalOf(ws, families.lastAppliedFamily).read(LSCOPE)).value, null);
  fs.writeFileSync(baseline.baselinePath(ws), JSON.stringify({ ...spec(), __environment: ENV, __appUniqueName: APP, __deployedIds: { dashboards: {}, pages: {} } }));
  const legacy = baseline.readBaseline(ws, { environment: ENV, appUniqueName: APP });
  assert.equal(legacy.schemaVersion, 2);
  assert.deepEqual((await journalOf(ws, families.lastAppliedFamily).read(LSCOPE)).value, legacy);
});

test('difference: last applied is one file for every app and environment; a journal begin finds another app\'s snapshot and cannot acquire, where the legacy writer replaces it', async () => {
  const { appDir, ws } = appFolder();
  baseline.writeBaseline(ws, spec('B', 'contoso_other'), { appDir, environment: ENV, appUniqueName: 'contoso_other' });
  const begun = await journalOf(ws, families.lastAppliedFamily).begin(LSCOPE, { ...spec(), __environment: ENV, __appUniqueName: APP, __deployedIds: { dashboards: {}, pages: {} } });
  assert.equal(begun.acquired, false);
  assert.equal(begun.record.value, null, 'the cell is there, and holds nothing of this app');
  baseline.writeBaseline(ws, spec(), { appDir, environment: ENV, appUniqueName: APP });
  assert.equal(baseline.readBaseline(ws, { environment: ENV, appUniqueName: APP }).app.name, 'A');
});

test('difference: a damaged last-applied snapshot is no baseline to the legacy reader, and refused by the journal', async () => {
  const ws = dir('base');
  fs.writeFileSync(baseline.baselinePath(ws), '{"app":');
  assert.equal(baseline.readBaseline(ws, { environment: ENV, appUniqueName: APP }), null);
  await assert.rejects(journalOf(ws, families.lastAppliedFamily).read(LSCOPE));
});

// --- turns/<turn id>.json -------------------------------------------------------------------------------------------
const TURN = '6f1c2a4e-9b3d-47a1-b85c-0e2f7d914a63';
const turnRecord = (pageId = ID_A) => makeTurnRecord({ turnId: TURN, operation: 'create', environmentFingerprint: FP, pageId, requestSha256: H('1'), effectiveInputsSha256: H('2') });
const turnsOf = () => path.join(dir('turn'), '.maker-workspace', 'turns');

test('page turns: the journal over the turns folder writes the store\'s bytes, and each reads the other\'s', async () => {
  const legacyDir = turnsOf();
  const portDir = turnsOf();
  makeTurnBindingStore(legacyDir).bind(TURN, turnRecord());
  await journalOf(portDir, families.pageTurnFamily).begin(TURN, turnRecord());
  const file = families.pageTurnFamily.fileName(TURN);
  assert.deepEqual(bytes(path.join(portDir, file)), bytes(path.join(legacyDir, file)));
  assert.deepEqual(makeTurnBindingStore(portDir).get(TURN), turnRecord());
  assert.deepEqual((await journalOf(legacyDir, families.pageTurnFamily).read(TURN.toUpperCase())).value, turnRecord());
});

test('page turns: the first record wins both ways', async () => {
  const turns = turnsOf();
  makeTurnBindingStore(turns).bind(TURN, turnRecord(ID_A));
  const begun = await journalOf(turns, families.pageTurnFamily).begin(TURN, turnRecord(ID_B));
  assert.deepEqual([begun.acquired, begun.record.value.pageId], [false, ID_A]);
  const other = turnsOf();
  await journalOf(other, families.pageTurnFamily).begin(TURN, turnRecord(ID_B));
  assert.equal(makeTurnBindingStore(other).bind(TURN, turnRecord(ID_A)).pageId, ID_B);
});

test('page turns: a record of format 1 is refused by both, the journal as an unknown version', async () => {
  const turns = turnsOf();
  fs.mkdirSync(turns, { recursive: true });
  const file = path.join(turns, families.pageTurnFamily.fileName(TURN));
  fs.writeFileSync(file, JSON.stringify({ formatVersion: 1, turnId: TURN, pageId: ID_A }));
  assert.throws(() => makeTurnBindingStore(turns).get(TURN), /format 1/);
  await assert.rejects(journalOf(turns, families.pageTurnFamily).read(TURN), { code: JOURNAL_VERSION_UNKNOWN });
  await assert.rejects(journalOf(turns, families.pageTurnFamily).begin(TURN, turnRecord()), { code: JOURNAL_VERSION_UNKNOWN });
});

test('difference: the store\'s first-wins rests on an exclusive create; the journal inserts by rename, so a record the store binds between the journal\'s check and its write is replaced', async () => {
  const turns = turnsOf();
  let legacy;
  const writeFile = (file, text) => { legacy = makeTurnBindingStore(turns).bind(TURN, turnRecord(ID_A)); writeFileAtomic(file, text); };
  const begun = await journalOf(turns, families.pageTurnFamily, { writeFile }).begin(TURN, turnRecord(ID_B));
  assert.equal(legacy.pageId, ID_A, 'the store was told its record won');
  assert.equal(begun.acquired, true, 'and the journal was told its record won');
  assert.equal(makeTurnBindingStore(turns).get(TURN).pageId, ID_B);
});

// --- read-back ------------------------------------------------------------------------------------------------------
// Last: noting a token installs this process's output guard.
test('difference: the adapter does not compare what it read back with what it meant to write; a write the atomic writer redacted is answered as written', async () => {
  const { noteToken, TOKEN_MARKER } = require('../lib/output-redaction.js');
  const token = 'tok_0123456789abcdefghij';
  noteToken(token);
  const ws = dir('redact');
  const begun = await journalOf(ws, families.dashboardCreationFamily).begin(DSCOPE, [{ name: `Ops ${token}`, id: ID_A }]);
  assert.equal(begun.acquired, true);
  assert.equal(begun.record.value[0].name, `Ops ${token}`, 'the answer is the value it meant to write');
  const read = await journalOf(ws, families.dashboardCreationFamily).read(DSCOPE);
  assert.equal(read.revision, begun.record.revision, 'with the revision of what is on disk');
  assert.notEqual(read.value[0].name, begun.record.value[0].name);
  assert.ok(read.value[0].name.includes(TOKEN_MARKER) || !read.value[0].name.includes(token));
});
