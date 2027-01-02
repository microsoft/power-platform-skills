'use strict'; // @test area=engine-core layer=unit kind=behaviour
// The engine's page-ownership reader (engine/features/pages/ownership-records.js) against the command line's
// (scripts/host/page-ownership-records.js): the same identity for every record kind, and fail-closed on evidence it cannot fully see.
// The view here is an in-memory one, answering exactly what the records view hands on; the Node adapter over a real folder is
// exercised through the registered operation (scripts/tests/teardown-plan-native.test.js).

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const legacy = require('../../../../../../plugins/model-apps/scripts/host/page-ownership-records.js');
const records = require('../../../../../../plugins/model-apps/engine/features/pages/ownership-records.js');

const ORIGIN = 'https://contoso.crm.dynamics.com';
const APP = 'contoso_app';
const PAGE = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const SRC = 'a'.repeat(64);
const binding = { origin: ORIGIN, appUniqueName: APP };

const fp = records.environmentFingerprint(ORIGIN);
const record = (kind, extra = {}) => ({ schemaVersion: 2, kind, appUniqueName: APP, key: 'overview', pageId: PAGE, name: 'Overview', environmentFingerprint: fp, ...(kind === 'pending' ? { sourceSha256: SRC } : {}), ...extra });
const bytesOf = (r) => new TextEncoder().encode(JSON.stringify(r) + '\n');

// A view over named files: { name: bytes | { unreadable } | null }, listed with version 'v1' unless `versions` says otherwise.
function viewOf(files, { listed, versions = {} } = {}) {
  const calls = [];
  return {
    calls,
    list: async (prefix) => {
      calls.push(['list', prefix]);
      if (listed) return listed;
      return { entries: Object.keys(files).map((name) => ({ name, version: 'v1' })), complete: true };
    },
    read: async (name) => {
      calls.push(['read', name]);
      const f = files[name];
      if (f === null || f === undefined) return null;
      if (f.unreadable) return f;
      return { bytes: f, version: versions[name] || 'v1' };
    },
  };
}
const filesOf = (...rs) => Object.fromEntries(rs.map((r) => [records.recordName(r), bytesOf(r)]));

test('the fingerprint and every record name are the command line\'s', () => {
  assert.equal(fp, legacy.environmentFingerprint(ORIGIN));
  assert.equal(fp, legacy.environmentFingerprint(`${ORIGIN}/`));
  const scratch = fs.mkdtempSync(path.join(process.env.TEMP || process.env.TMP, 'ownership-'));
  try {
    const written = [
      legacy.recordPageCreation(scratch, APP, 'overview', PAGE, 'Overview', ORIGIN),
      legacy.recordPagePending(scratch, APP, 'overview', OTHER, 'Other', ORIGIN, SRC),
    ];
    const names = fs.readdirSync(scratch).sort();
    assert.deepEqual(written.map(records.recordName).sort(), names);
    for (const r of written) assert.equal(records.validRecord(r), true);
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
  const teardown = record('teardown', { key: null });
  assert.equal(records.validRecord(teardown), true);
  assert.match(records.recordName(teardown), records.RECORD_FILE);
});

test('ownership and pending creations are read, filtered and ordered as the command line does', async () => {
  const foreign = record('created', { environmentFingerprint: 'b'.repeat(64), pageId: OTHER });
  const otherApp = record('created', { appUniqueName: 'contoso_other' });
  const view = viewOf({
    ...filesOf(record('created'), record('teardown', { key: null, pageId: OTHER }), foreign, otherApp,
      record('pending', { pageId: OTHER, name: 'B' }), record('pending', { pageId: OTHER, name: 'A' }), record('pending')),
    'page-ownership.created.backup.json': new Uint8Array([1]),
  });
  const owned = await records.readPageOwnership(view, binding);
  assert.deepEqual(owned.created.map((r) => r.pageId), [PAGE]);
  assert.deepEqual(owned.teardown.map((r) => [r.pageId, r.key]), [[OTHER, null]]);
  const pending = await records.readPendingCreations(view, binding);
  assert.deepEqual([...pending.keys()], ['overview']);
  assert.deepEqual(pending.get('overview').map((e) => [e.pageId, e.sent.map((s) => s.name)]), [[PAGE, ['Overview']], [OTHER, ['A', 'B']]]);
  // Two scans, two listings: nothing is memoized across them.
  assert.equal(view.calls.filter(([kind]) => kind === 'list').length, 2);
  assert.ok(view.calls.every(([kind, arg]) => kind !== 'list' || arg === 'page-ownership.'));
});

test('an absent workspace and a record retired between the listing and its read are no records', async () => {
  assert.deepEqual(await records.readPageOwnership(viewOf({}), binding), { created: [], teardown: [] });
  const r = record('created');
  const retired = viewOf({ [records.recordName(r)]: null });
  assert.deepEqual(await records.readPageOwnership(retired, binding), { created: [], teardown: [] });
});

test('a name under the prefix that folds to no record\'s name is ignored, as the command line ignores it, however the host listed it', async () => {
  const r = record('created');
  const name = records.recordName(r);
  for (const other of ['page-ownership.x', 'page-ownership.CREATED.backup.json', name.replace(/\.json$/, '.backup.json'), `${name}.bak`, `PAGE-OWNERSHIP.adopted.${'b'.repeat(64)}.json`]) {
    for (const entry of [{ name: other, version: 'v1' }, { name: other, problem: 'unknown' }]) {
      const view = viewOf({ [name]: bytesOf(r) }, { listed: { entries: [{ name, version: 'v1' }, entry], complete: true } });
      assert.deepEqual((await records.readPageOwnership(view, binding)).created.map((x) => x.pageId), [PAGE], JSON.stringify(entry));
      assert.deepEqual(view.calls.filter(([kind]) => kind === 'read').map(([, arg]) => arg), [name], 'only the record is read');
    }
  }
});

test('evidence the reader cannot fully see refuses the scan', async () => {
  const r = record('created');
  const name = records.recordName(r);
  const refusedWith = async (view, code, words) => {
    await assert.rejects(records.readPageOwnership(view, binding), (e) => e.code === code && (!words || words.test(e.message)));
  };
  await refusedWith(viewOf({}, { listed: { overflow: true } }), 'PAGE_OWNERSHIP_OVERFLOW', /^the page-ownership listing went past a bound of the records store, so/);
  // Each bound a host names is said in its own words, whole, with the number in force (a hosted runtime's, when the listing names
  // none) and the folder, and one next step that holds whatever the run's stage: nothing removed by size, nothing said deleted.
  const exactly = (text) => new RegExp(`^${text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`);
  const MATCHES = (folder, limit) => `${folder} has more than ${limit} names that look like page records; check that \`--workspace\` points to the workspace this app was built with.`;
  const SCANNED = (folder, limit) => `${folder} has more than ${limit} files and folders to check; when the workspace is idle, move only files or folders you know are unrelated to the build workspace out of it.`;
  const BYTES = (folder, limit) => `The page record files in ${folder} together exceed ${limit}; compare the largest ones with a backup of this workspace before changing any file.`;
  await refusedWith(viewOf({}, { listed: { overflow: true, bound: 'matches' } }), 'PAGE_OWNERSHIP_OVERFLOW', exactly(MATCHES('The workspace folder', '256')));
  await refusedWith(viewOf({}, { listed: { overflow: true, bound: 'scanned' } }), 'PAGE_OWNERSHIP_OVERFLOW', exactly(SCANNED('The workspace folder', '4,096')));
  await refusedWith(viewOf({}, { listed: { overflow: true, bound: 'bytes' } }), 'PAGE_OWNERSHIP_OVERFLOW', exactly(BYTES('the workspace folder', '64 MiB')));
  const local = { matches: 65536, scanned: 1048576, recordBytes: 32 * 1024 * 1024, listBytes: 64 * 1024 * 1024 };
  await refusedWith(viewOf({}, { listed: { overflow: true, bound: 'matches', limits: local } }), 'PAGE_OWNERSHIP_OVERFLOW', exactly(MATCHES('The workspace folder', '65,536')));
  await refusedWith(viewOf({}, { listed: { overflow: true, bound: 'scanned', limits: local } }), 'PAGE_OWNERSHIP_OVERFLOW', exactly(SCANNED('The workspace folder', '1,048,576')));
  await refusedWith(viewOf({}, { listed: { overflow: true, bound: 'bytes', limits: { ...local, listBytes: 3 * 1024 * 1024 / 2 } } }), 'PAGE_OWNERSHIP_OVERFLOW', exactly(BYTES('the workspace folder', '1.5 MiB')));
  await refusedWith(viewOf({}, { listed: { overflow: true, bound: 'bytes', limits: local, folder: '.maker-workspace' } }), 'PAGE_OWNERSHIP_OVERFLOW', exactly(BYTES('the workspace folder \'.maker-workspace\'', '64 MiB')));
  await refusedWith(viewOf({}, { listed: { overflow: true, bound: 'matches', limits: local, folder: 'builds' } }), 'PAGE_OWNERSHIP_OVERFLOW', exactly(MATCHES('The workspace folder \'builds\'', '65,536')));
  // One record past its own bound is not the listing's bound: it names the file and the limit for one record, and keeps its code.
  const TOO_LARGE = (file, limit) => `${file} is larger than the ${limit} allowed for one page record; compare it with a backup of this workspace before changing it.`;
  await refusedWith(viewOf({}, { listed: { entries: [{ name, problem: 'too-large' }], complete: true, limits: { ...local, recordBytes: 1024 * 1024 } } }), 'PAGE_OWNERSHIP_UNREADABLE', exactly(TOO_LARGE(name, '1 MiB')));
  await refusedWith(viewOf({ [name]: { unreadable: 'too-large' } }), 'PAGE_OWNERSHIP_UNREADABLE', exactly(TOO_LARGE(name, '32 MiB')));
  // A limit is said in MiB only when that figure IS the limit: 1.5 MiB is 1,572,864 bytes, so a limit one byte over it said as
  // "1.5 MiB" would name a bound below the size the sentence says went past it. Such a limit is said in bytes; the defaults above
  // (32 MiB for one record, 64 MiB together) are exact and keep their words.
  for (const [limit, said] of [[1572865, '1,572,865 bytes'], [1398101, '1,398,101 bytes']]) {
    await refusedWith(viewOf({}, { listed: { entries: [{ name, problem: 'too-large' }], complete: true, limits: { ...local, recordBytes: limit } } }), 'PAGE_OWNERSHIP_UNREADABLE', exactly(TOO_LARGE(name, said)));
    await refusedWith(viewOf({}, { listed: { overflow: true, bound: 'bytes', limits: { ...local, listBytes: limit } } }), 'PAGE_OWNERSHIP_OVERFLOW', exactly(BYTES('the workspace folder', said)));
  }
  await refusedWith(viewOf({}, { listed: { overflow: true, bound: 'bytes', limits: { ...local, listBytes: 5 * 1024 * 1024 / 4 } } }), 'PAGE_OWNERSHIP_OVERFLOW', exactly(BYTES('the workspace folder', '1.25 MiB')));
  // A denial says what was denied and what to check; a host that names its records folder has it named.
  await refusedWith(viewOf({}, { listed: { unreadable: 'denied' } }), 'PAGE_OWNERSHIP_UNREADABLE', /^the page-ownership records could not be listed \(access to the workspace folder was denied: check that this account may list and read it\)$/);
  await refusedWith(viewOf({}, { listed: { unreadable: 'denied', folder: '.maker-workspace' } }), 'PAGE_OWNERSHIP_UNREADABLE', /^the page-ownership records could not be listed \(access to the workspace folder '\.maker-workspace' was denied: check/);
  await refusedWith(viewOf({}, { listed: { overflow: true, bound: 'scanned', limits: local, folder: 'builds' } }), 'PAGE_OWNERSHIP_OVERFLOW', exactly(SCANNED('The workspace folder \'builds\'', '1,048,576')));
  await refusedWith(viewOf({}, { listed: { entries: [{ name, problem: 'unsafe' }], complete: true } }), 'PAGE_OWNERSHIP_UNREADABLE', /not a plain file/);
  const caseOnly = name.toUpperCase().replace('PAGE-OWNERSHIP', 'page-ownership');
  await refusedWith(viewOf({}, { listed: { entries: [{ name: caseOnly, version: 'v1' }], complete: true } }), 'PAGE_OWNERSHIP_AMBIGUOUS',
    exactly(`The capitalisation of ${caseOnly} differs from the name a build writes; check its original filename in a backup of this workspace before renaming it.`));
  // Another spelling of a record's name, whether the host listed it as a name or could not classify it, is refused: dots or spaces
  // at its end (which Windows strips), and a character whose upper case is the record's (which a folding volume may match).
  const another = (alias) => exactly(`The spelling of ${alias} can be read as a page record's name on another file system; check its original filename in a backup of this workspace before renaming it.`);
  for (const alias of [`${name}.`, `${name} `, `${name}. .`, name.replace('ownership', 'owner\u017fhip')]) {
    for (const entry of [{ name: alias, version: 'v1' }, { name: alias, problem: 'unknown' }]) {
      await refusedWith(viewOf({}, { listed: { entries: [entry], complete: true } }), 'PAGE_OWNERSHIP_AMBIGUOUS', another(alias));
    }
  }
  await refusedWith(viewOf({ [name]: { unreadable: 'denied' } }), 'PAGE_OWNERSHIP_UNREADABLE', /\(access was denied: check that this account may read the file\) - inspect it/);
  await refusedWith(viewOf({ [name]: bytesOf(r) }, { versions: { [name]: 'v2' } }), 'PAGE_OWNERSHIP_UNSTABLE');
  const malformed = /unsupported version or malformed contents\/identity/;
  // Bytes that are no JSON keep the parser's reason, bounded; bytes that are not UTF-8 say so, apart from malformed contents.
  await refusedWith(viewOf({ [name]: new Uint8Array([0xef, 0xbb, 0xbf, ...bytesOf(r)]) }), 'PAGE_OWNERSHIP_UNREADABLE', /\(not valid JSON: it begins with a byte order mark\)/);
  await refusedWith(viewOf({ [name]: new Uint8Array([0x7b, 0xff, 0x7d]) }), 'PAGE_OWNERSHIP_UNREADABLE', /\(not valid UTF-8 text\) - inspect it/);
  let parserReason = null;
  try { JSON.parse('{"schemaVersion": 2,'); } catch (error) { parserReason = error.message; }
  await refusedWith(viewOf({ [name]: new TextEncoder().encode('{"schemaVersion": 2,') }), 'PAGE_OWNERSHIP_UNREADABLE', new RegExp(`\\(not valid JSON: ${parserReason.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\) - inspect it`));
  await assert.rejects(records.readPageOwnership(viewOf({ [name]: new TextEncoder().encode(`{"${'x'.repeat(4000)}`) }), binding), (e) => {
    const reason = /\(not valid JSON: (.*)\) - inspect it/.exec(e.message);
    return reason !== null && reason[1].length <= 160;
  });
  await refusedWith(viewOf({ [name]: bytesOf({ ...r, schemaVersion: 1 }) }), 'PAGE_OWNERSHIP_UNREADABLE', malformed);
  await refusedWith(viewOf({ [name]: bytesOf({ ...r, extra: 1 }) }), 'PAGE_OWNERSHIP_UNREADABLE', malformed);
  // A valid record under another record's name is misfiled, and a valid FOREIGN record is still validated before it is filtered out.
  await refusedWith(viewOf({ [records.recordName(record('created', { pageId: OTHER }))]: bytesOf(r) }), 'PAGE_OWNERSHIP_UNREADABLE', malformed);
  const foreign = record('created', { environmentFingerprint: 'b'.repeat(64) });
  await refusedWith(viewOf({ [records.recordName(foreign)]: bytesOf({ ...foreign, schemaVersion: 3 }) }), 'PAGE_OWNERSHIP_UNREADABLE', malformed);
});

test('records that would corroborate different names for one page under different keys refuse both scans; agreeing keys do not', async () => {
  // The page and every record of that kind naming it, in the order read; the retry, then the repair for records that still disagree.
  const disagree = (files) => `This app's records (${files.join(', ')}) disagree about which names identify page 11111111-1111-4111-8111-111111111111; run the same teardown command again when no build or other teardown is using this workspace. If it refuses again, move aside all but one of the listed files (keep them, unedited; touch no other file) and preview without --apply. Apply only after a successful preview lists the page as "would delete"; if it fails or omits the page, stop; if not proven, try another listed file. If none says "would delete", the apply leaves the page: remove it only if yours. Re-preview after any change; unsure where a record came from? Check the page in Power Apps first.`;
  const names = (entries) => ({ ...binding, pageNames: new Map(entries) });
  const refused = [
    // Without the spec's names, every key may give a name of its own.
    [binding, [record('created'), record('created', { key: 'other' })]],
    // A second receipt whose name the page does not hold: which key comes first decides whether the page is corroborated.
    [names([['overview', 'Overview']]), [record('created'), record('created', { key: 'other', name: 'Not the page' })]],
    // The same receipt names, but the spec names the other key otherwise.
    [names([['overview', 'Overview'], ['other', 'Other']]), [record('created'), record('created', { key: 'other' })]],
    // Pending creations sending other names under another key.
    [names([]), [record('pending'), record('pending', { key: 'other', name: 'Other' })]],
  ];
  for (const [bound, pair] of refused) {
    const view = viewOf(filesOf(...pair));
    for (const read of [records.readPageOwnership, records.readPendingCreations]) {
      await assert.rejects(read(view, bound), (e) => e.code === 'PAGE_OWNERSHIP_AMBIGUOUS' && e.message === disagree(pair.map(records.recordName).sort()));
    }
  }
  const agreeing = [
    // A receipt left from before a key was renamed: the same names under either key.
    [names([['overview', 'Overview']]), [record('created'), record('created', { key: 'other' })], ['other', 'overview']],
    [names([['overview', 'Overview'], ['other', 'Overview']]), [record('created'), record('created', { key: 'other' })], ['other', 'overview']],
    // A creation and a pending creation never decide one page's key together; pending ones sending the same names agree.
    [names([]), [record('created'), record('pending', { key: 'other', name: 'Other' })], ['overview']],
    [names([]), [record('pending'), record('pending', { key: 'other' })], []],
    // A teardown record marks the page for deletion whatever the order.
    [binding, [record('created'), record('created', { key: 'other', name: 'Not the page' }), record('teardown', { key: null })], ['other', 'overview']],
    // Another app's or environment's record is not this app's evidence.
    [binding, [record('created'), record('created', { key: 'other', appUniqueName: 'contoso_other' }), record('created', { key: 'other', environmentFingerprint: 'b'.repeat(64) })], ['overview']],
  ];
  for (const [bound, set, keys] of agreeing) {
    const view = viewOf(filesOf(...set));
    const owned = await records.readPageOwnership(view, bound);
    assert.deepEqual(owned.created.map((r) => r.key).sort(), keys);
    await records.readPendingCreations(view, { ...bound, tornProof: new Set(owned.teardown.map((r) => r.pageId)) });
  }
});

// The preview marks a page for deletion by the teardown records of its OWNERSHIP scan; the pending creations are read in a second
// listing. A teardown record only the second listing holds (written between them) exempts nothing there: the preview never used it.
test('the pending scan exempts only the pages the ownership scan\'s teardown records name', async () => {
  const pendings = [record('pending'), record('pending', { key: 'other', name: 'Other' })];
  const torn = record('teardown', { key: null });
  const bound = { ...binding, pageNames: new Map() };
  const ambiguous = (e) => e.code === 'PAGE_OWNERSHIP_AMBIGUOUS' && pendings.every((r) => e.message.includes(records.recordName(r)));
  // The ownership scan saw one pending creation and no teardown record; the pending scan sees another key's, and a teardown record.
  const first = viewOf(filesOf(pendings[0]));
  const second = viewOf(filesOf(...pendings, torn));
  const owned = await records.readPageOwnership(first, bound);
  assert.deepEqual(owned.teardown, []);
  await assert.rejects(records.readPendingCreations(second, { ...bound, tornProof: new Set(owned.teardown.map((r) => r.pageId)) }), ambiguous);
  // Without the ownership scan's proof the pending scan exempts nothing, whatever it reads.
  await assert.rejects(records.readPendingCreations(second, bound), ambiguous);
  // With it, the page the preview marks for deletion is exempt.
  const proof = new Set((await records.readPageOwnership(second, bound)).teardown.map((r) => r.pageId));
  assert.deepEqual([...proof], [PAGE]);
  assert.deepEqual([...(await records.readPendingCreations(second, { ...bound, tornProof: proof })).keys()].sort(), ['other', 'overview']);
});
test('the fingerprint is taken only of a canonical https origin', () => {
  for (const bad of ['http://contoso.crm.dynamics.com', 'https://user@contoso.crm.dynamics.com', 'https://contoso.crm.dynamics.com/path', 'https://contoso.crm.dynamics.com:443', '', null]) {
    assert.throws(() => records.environmentFingerprint(bad), TypeError);
  }
});

// THE ONE NAME CLASSIFIER (contract/page-ownership-names.js), the same function the Node host's listing uses. These controls are
// portable: they judge names as text and never depend on how this machine's volume compares names.
test('one classifier: a name that may be a record under another spelling is an alias and refuses the scan; any other name is ignored', async () => {
  const { skeleton, receiptNameKind, underPrefix } = require('../../../../../../plugins/model-apps/engine/contract/page-ownership-names.js');
  const r = record('created');
  const name = records.recordName(r);
  const hash = name.slice('page-ownership.created.'.length, -'.json'.length);
  const fullWidth = (text) => [...text].map((c) => (/[a-z]/.test(c) ? String.fromCodePoint(c.codePointAt(0) - 0x61 + 0xff41) : c)).join('');
  assert.equal(receiptNameKind(name), 'record');
  assert.equal(skeleton(name), name, 'a canonical name is its own skeleton');
  const aliases = {
    'a zero-width non-joiner inside the hash': name.replace(hash, `${hash.slice(0, 10)}\u200c${hash.slice(10)}`),
    'a zero-width non-joiner inside the prefix': name.replace('page-ownership', 'page-\u200cownership'),
    'a long s for an s': name.replace('ownership', 'owner\u017fhip'),
    'full-width letters in the prefix': name.replace('page-ownership', `${fullWidth('page')}-ownership`),
    'a full-width letter in the hash': name.replace(hash, fullWidth(hash)),
    'a combining mark after a letter': name.replace('page', 'pa\u0301ge'),
    'a precomposed accented letter': name.replace('page', 'pag\u00e9'),
    'another case': name.toUpperCase(),
    'a dot at its end': `${name}.`,
    'a space at its end': `${name} `,
    'dots and spaces at its end': `${name}. .`,
    // Its upper case is ASCII 'I': a volume comparing upper-cased names folds it onto the record's, though it has no ASCII form.
    'a dotless i for the i of the prefix': name.replace('ownership', 'ownersh\u0131p'),
    'a dotted capital I for the i of the prefix': name.replace('ownership', 'ownersh\u0130p'),
  };
  for (const [label, alias] of Object.entries(aliases)) {
    assert.notEqual(alias, name, label);
    assert.equal(receiptNameKind(alias), 'alias', label);
    assert.equal(underPrefix(alias, 'page-ownership.'), true, `${label}: the prefix test folds as the classifier does`);
    for (const entry of [{ name: alias, version: 'v1' }, { name: alias, problem: 'unknown' }]) {
      await assert.rejects(records.readPageOwnership(viewOf({}, { listed: { entries: [entry], complete: true } }), binding), (e) => e.code === 'PAGE_OWNERSHIP_AMBIGUOUS', `${label}: ${JSON.stringify(entry)}`);
    }
  }
  const others = ['page-ownership.backup.json', 'page-ownership.CREATED.backup.json', `${name}.bak`, `${name}.tmp`, `${name}.4242.1700000000000.abcdef.tmp`,
    `${name}.lock`, name.replace(/\.json$/, '.backup.json'), `page-ownership.adopted.${hash}.json`, `apply-snapshot.json`,
    // ASCII punctuation is kept: an editor's backup and a copy's ' (1)' are other names on every supported volume.
    `${name}~`, name.replace(/\.json$/, ' (1).json'), name.replace(/\.json$/, '.json~'), name.replace('.created.', '.created~.')];
  for (const other of others) {
    assert.equal(receiptNameKind(other), 'other', other);
    for (const entry of [{ name: other, version: 'v1' }, { name: other, problem: 'unknown' }]) {
      const view = viewOf({ [name]: bytesOf(r) }, { listed: { entries: [{ name, version: 'v1' }, entry], complete: true } });
      assert.deepEqual((await records.readPageOwnership(view, binding)).created.map((x) => x.pageId), [PAGE], other);
      assert.deepEqual(view.calls.filter(([kind]) => kind === 'read').map(([, arg]) => arg), [name], `${other}: only the record is read`);
    }
  }
});
