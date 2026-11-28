'use strict';
// The journal port over the workspace's web-resource record (lib/journal-node-files.js webResourceFamily) keeps the
// legacy record's bytes: what the legacy writer (lib/web-resource-records.js) writes and what the journal writes for the
// same entries are the same file, byte for byte; each reads the other's; and both take the same writer lease.
// Where the journal is stricter than the legacy reader, the difference is held here too.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { makeTempDir } = require('./helpers/temp-dirs.js');
const records = require('../lib/web-resource-records.js');
const { withRecordLease } = require('../lib/record-lease.js');
const { createNodeFilesJournal, webResourceFamily } = require('../lib/journal-node-files.js');
const { JOURNAL_VERSION_UNKNOWN, JOURNAL_CAPACITY, JOURNAL_WRITE_FAILED } = require('../../engine/ports/journal.js');

const ENV = 'https://contoso.crm.dynamics.com';
const ID_A = '11111111-aaaa-4aaa-8aaa-111111111111';
const ID_B = '22222222-bbbb-4bbb-8bbb-222222222222';
const REV = '0123456789abcdef';

const journalOf = (workspaceDir, lease) => createNodeFilesJournal({ workspaceDir, family: webResourceFamily, lease });
const bytes = (file) => fs.readFileSync(file);
const legacyMap = (entries) => new Map(entries.map((e) => [records.keyOf(e.name), e]));
const asEntries = (map) => [...map.values()].map((e) => ({ ...e }));

test('the family names the legacy record file', () => {
  const dir = makeTempDir('journal-wr-');
  assert.equal(path.join(dir, webResourceFamily.fileName(ENV)), records.unconfirmedRecordPath(dir, ENV));
});

for (const [label, entries] of [
  ['without revisions', [{ name: 'contoso_/b.js', id: ID_B }, { name: 'Contoso_/A.js', id: ID_A }]],
  ['with a revision on one entry', [{ name: 'contoso_/a.js', id: ID_A, rev: REV }, { name: 'contoso_/b.js', id: ID_B }]],
  ['with non-ASCII names', [{ name: 'contoso_/caf\u00e9.js', id: ID_A }]],
]) {
  test(`the journal writes the legacy writer's bytes (${label})`, async () => {
    const legacyDir = makeTempDir('journal-wr-legacy-');
    const journalDir = makeTempDir('journal-wr-port-');
    records.writeUnconfirmedWebResources(legacyDir, ENV, legacyMap(entries));
    const begun = await journalOf(journalDir).begin(ENV, entries);
    assert.equal(begun.acquired, true);
    assert.deepEqual(bytes(records.unconfirmedRecordPath(journalDir, ENV)), bytes(records.unconfirmedRecordPath(legacyDir, ENV)));
  });
}

test('the legacy scenario note a, note b, clear a: the journal reads every state the legacy writer leaves, and writes it again byte for byte', async () => {
  const legacyDir = makeTempDir('journal-wr-legacy-');
  const run = records.openUnconfirmedWebResources({ workspaceDir: legacyDir, environment: ENV });
  const file = records.unconfirmedRecordPath(legacyDir, ENV);
  const steps = [() => run.note('contoso_/a.js', ID_A), () => run.note('contoso_/b.js', ID_B), () => run.clear('contoso_/a.js')];
  for (const step of steps) {
    step();
    const read = await journalOf(legacyDir).read(ENV);
    assert.deepEqual(read.value, asEntries(records.readUnconfirmedWebResources(legacyDir, ENV)));
    const again = makeTempDir('journal-wr-port-');
    await journalOf(again).begin(ENV, read.value);
    assert.deepEqual(bytes(records.unconfirmedRecordPath(again, ENV)), bytes(file));
  }
  run.clear('contoso_/b.js');
  assert.equal(await journalOf(legacyDir).read(ENV), null, 'the legacy writer removes an empty record; the journal reads no record');
});

test('the legacy reader reads what the journal writes; a legacy change moves the revision, so a stale journal replace is refused', async () => {
  const dir = makeTempDir('journal-wr-');
  const journal = journalOf(dir);
  const { record } = await journal.begin(ENV, [{ name: 'contoso_/a.js', id: ID_A, rev: REV }]);
  assert.deepEqual(asEntries(records.readUnconfirmedWebResources(dir, ENV)), [{ name: 'contoso_/a.js', id: ID_A, rev: REV }]);
  const legacy = records.openUnconfirmedWebResources({ workspaceDir: dir, environment: ENV });
  assert.equal(legacy.idOf('CONTOSO_/A.JS'), ID_A);
  assert.equal(legacy.note('contoso_/b.js', ID_B), true);
  const stale = await journal.replace(ENV, record.revision, [{ name: 'contoso_/c.js', id: ID_A }]);
  assert.equal(stale.ok, false);
  assert.deepEqual(stale.current.value.map((e) => e.name), ['contoso_/a.js', 'contoso_/b.js']);
});

test('an empty value releases the record as the legacy writer does: the file is removed', async () => {
  const dir = makeTempDir('journal-wr-');
  const journal = journalOf(dir);
  const { record } = await journal.begin(ENV, [{ name: 'contoso_/a.js', id: ID_A }]);
  const r = await journal.replace(ENV, record.revision, []);
  assert.deepEqual(r, { ok: true, revision: null });
  assert.equal(fs.existsSync(records.unconfirmedRecordPath(dir, ENV)), false);
});

test('the journal and the legacy writer take the same writer lease', async () => {
  const dir = makeTempDir('journal-wr-');
  const journal = journalOf(dir, { attempts: 1, sleep: () => {} });
  const { record } = await journal.begin(ENV, [{ name: 'contoso_/a.js', id: ID_A }]);
  const file = path.basename(records.unconfirmedRecordPath(dir, ENV));
  let inner;
  // While the legacy writer holds the record's lease, the journal's write is refused — certainly not written.
  withRecordLease(dir, file, () => { inner = journal.replace(ENV, record.revision, []); });
  await assert.rejects(inner, (e) => e.code === JOURNAL_WRITE_FAILED && e.uncertain === false);
  assert.deepEqual(await journal.read(ENV), record);
});

// The differences from the legacy path. Each is the journal refusing where the legacy path went on as if nothing were recorded.
test('difference: a record of an unknown version is refused, where the legacy run reads it as "nothing recorded" and its next note overwrites it', async () => {
  const dir = makeTempDir('journal-wr-');
  const file = records.unconfirmedRecordPath(dir, ENV);
  const future = `${JSON.stringify({ schemaVersion: 2, environmentFingerprint: 'x', webResources: {} })}\n`;
  fs.writeFileSync(file, future);
  await assert.rejects(journalOf(dir).read(ENV), { code: JOURNAL_VERSION_UNKNOWN });
  await assert.rejects(journalOf(dir).begin(ENV, [{ name: 'contoso_/a.js', id: ID_A }]), { code: JOURNAL_VERSION_UNKNOWN });
  assert.equal(fs.readFileSync(file, 'utf8'), future, 'the journal left it as it is');
  const legacy = records.openUnconfirmedWebResources({ workspaceDir: dir, environment: ENV, warn: () => {} });
  assert.equal(legacy.idOf('contoso_/a.js'), undefined);
  assert.equal(legacy.note('contoso_/a.js', ID_A), true);
  assert.notEqual(fs.readFileSync(file, 'utf8'), future, 'the legacy note replaced it');
});

test('difference: a record larger than its kind allows is refused before it is written; the legacy writer writes it and its reader then refuses it', async () => {
  const many = Array.from({ length: 20000 }, (_, i) => ({ name: `contoso_/${String(i).padStart(6, '0')}-${'x'.repeat(40)}.js`, id: ID_A }));
  const dir = makeTempDir('journal-wr-');
  await assert.rejects(journalOf(dir).begin(ENV, many), { code: JOURNAL_CAPACITY });
  assert.equal(fs.existsSync(records.unconfirmedRecordPath(dir, ENV)), false);
  const legacyDir = makeTempDir('journal-wr-legacy-');
  records.writeUnconfirmedWebResources(legacyDir, ENV, legacyMap(many));
  assert.ok(fs.statSync(records.unconfirmedRecordPath(legacyDir, ENV)).size > records.MAX_BYTES);
  assert.throws(() => records.readUnconfirmedWebResources(legacyDir, ENV));
});
