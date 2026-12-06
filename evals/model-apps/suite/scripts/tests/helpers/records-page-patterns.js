'use strict';
// The page records (host/page-ownership-records.js, host/page-publish-records.js, host/deployed-baseline.js), written two ways on a
// workspace folder: by today's functions under today's leases (`legacy`: acquireAppPagesLease, withAppBuildLease, or none) and
// through the Node records adapter (`adapter`, scripts/host/node/records.js) under the port's lease, with the decisions today's
// functions make taken here, around the port's reads and writes, from today's file names and bodies. helpers/records-patterns.js
// merges these in, so the process killed in the middle of one (helpers/records-child.js) runs them like the others. Each answers
// one word: 'done', 'busy' (the lease was not taken), 'conflict' (a record of that identity is there with other contents),
// 'uncertain' (a write's outcome is not known), 'invalid' (a page-ownership record there cannot be read), or `failed: <what>`.
//
//   page-own        { records }  each record saved under the pages lease, as recordPageCreation / recordPagePending /
//                                recordPageTeardown save it (a record of its identity already there is kept)
//   page-settle     { ids }      completePendingCreations under the pages lease: the pending records of those page ids retired
//   page-teardown   { ids }      completePageDeletions under the app's build lease: the created and teardown records retired
//   pages-published { pages }    writePublishedPages under the pages lease (`pages` as today's writer orders them: by id)
//   baseline        { spec, leased }  writeBaseline as a download makes it (no lease) or as a build does (under its lease)
//   lease           { family, app? }  the lease alone, taken and let go: acquireAppPagesLease ('pages') or withAppBuildLease ('app')
//   page-own-noted  { token?, records }  the adapter alone: with `token` noted as one this process obtained, a record naming it is
//                                saved first (refused as misuse: masking would change it), then each of `records`; the words
//                                joined by ',' ('misuse', then each write's own kind, 'kept' included)
// A record here is { kind, key, pageId, name, sourceSha256? } of the app APP in the environment ENV.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { sha256 } = require('../../../../../../plugins/model-apps/engine/support/hash.js');
const { acquireAppPagesLease, withAppBuildLease } = require('../../../../../../plugins/model-apps/scripts/host/app-operation-lease.js');
const ownership = require('../../../../../../plugins/model-apps/scripts/host/page-ownership-records.js');
const { writePublishedPages, publishedRecordPath } = require('../../../../../../plugins/model-apps/scripts/host/page-publish-records.js');
const { writeBaseline } = require('../../../../../../plugins/model-apps/scripts/host/deployed-baseline.js');
const { because } = require('./records-reasons.js');

const APP = 'Contoso_App';
const ENV = 'https://contoso.crm.dynamics.com';
const FINGERPRINT = ownership.environmentFingerprint(ENV);
const utf8 = (value) => new Uint8Array(Buffer.from(value, 'utf8'));

// Today's record and its name, exactly (saveRecord, recordName: the name is not exported), e.g.
//   page-ownership.created.<sha256 of ["<fingerprint>","contoso_app","overview","1111…"]>.json
//   {"schemaVersion":2,"kind":"created","appUniqueName":"contoso_app","key":"overview","pageId":"1111…","name":"Overview","environmentFingerprint":"<sha256>"}\n
// A pending record adds `sourceSha256`, and its name hashes the name and source too.
function ownershipFile({ kind, key, pageId, name, sourceSha256 }) {
  const r = { schemaVersion: 2, kind, appUniqueName: APP.toLowerCase(), key: key || null, pageId: pageId.toLowerCase(), name, environmentFingerprint: FINGERPRINT, ...(kind === 'pending' ? { sourceSha256 } : {}) };
  const identity = [r.environmentFingerprint, r.appUniqueName, r.key, r.pageId, ...(kind === 'pending' ? [r.name, r.sourceSha256] : [])];
  return { name: `${ownership.PREFIX}${kind}.${sha256(JSON.stringify(identity))}.json`, text: `${JSON.stringify(r)}\n`, record: r };
}
const RECORD_FILE = /^page-ownership\.(created|teardown|pending)\.[0-9a-f]{64}\.json$/;
const publishedName = () => path.basename(publishedRecordPath('.', APP, ENV));
const publishedText = (pages) => `${JSON.stringify({ schemaVersion: 3, environmentFingerprint: FINGERPRINT, appUniqueName: APP.toLowerCase(), pages })}\n`;
// The baseline's bytes are the caller's (a migrated, annotated spec): made by today's writer in a folder of its own, so the
// write is what is compared, not a second serializer. (Not helpers/temp-dirs.js: a killed child loads this too, outside the test
// runner, and the folder is removed here.)
function baselineBytes(spec) {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'page-baseline-'));
  try {
    writeBaseline(scratch, spec, { environment: ENV, appUniqueName: APP, fromSpec: true });
    return new Uint8Array(fs.readFileSync(path.join(scratch, 'last-applied.json')));
  } finally { fs.rmSync(scratch, { recursive: true, force: true }); }
}

// The raw answer of each side's last published-pages or baseline write, beside its word: today's writer's return value or the
// error it threw (code and syscall), the port's outcome as it came — so a test can hold the answer itself, not only its word.
const lastRaw = { legacy: undefined, adapter: undefined };
const rawLegacy = (run) => () => {
  try { const value = run(); lastRaw.legacy = { returned: value === undefined ? null : value }; } catch (error) {
    lastRaw.legacy = { threw: { code: error && error.code, syscall: error && error.syscall } };
    throw error;
  }
};
const rawAdapter = (written) => { lastRaw.adapter = written; return written; };

// Today's answer as a word.
function legacyWord(run) {
  try { run(); return 'done'; } catch (error) {
    if (/has a different page name/.test(String(error && error.message))) return because('conflict', error.code, error.message);
    if (/is not a readable page-ownership record/.test(String(error && error.message))) return because('invalid', error.code, error.message);
    return `failed: ${(error && (error.code || error.message)) || error}`;
  }
}
function pagesLeased(root, run, app = APP) {
  let lease;
  try { lease = acquireAppPagesLease(root, app); } catch (error) { return error && error.code === 'pages-locked' ? because('busy', error.code, error.message) : `failed: ${error && (error.code || error.message)}`; }
  try { return run(); } finally { lease.release(); }
}
async function buildLeased(root, run, app = APP) {
  try { return await withAppBuildLease({ workspaceDir: root, appUniqueName: app }, async () => run()); } catch (error) {
    return error && error.code === 'build-locked' ? because('busy', error.code, error.message) : `failed: ${error && (error.code || error.message)}`;
  }
}
function save(root, { kind, key, pageId, name, sourceSha256 }) {
  if (kind === 'created') ownership.recordPageCreation(root, APP, key, pageId, name, ENV);
  else if (kind === 'pending') ownership.recordPagePending(root, APP, key, pageId, name, ENV, sourceSha256);
  else ownership.recordPageTeardown(root, APP, [{ key, id: pageId, name }], ENV);
}

const legacy = {
  'page-own': (root, { records }) => pagesLeased(root, () => legacyWord(() => { for (const r of records) save(root, r); })),
  'page-settle': (root, { ids }) => pagesLeased(root, () => legacyWord(() => ownership.completePendingCreations(root, APP, ids, ENV))),
  'page-teardown': (root, { ids }) => buildLeased(root, () => legacyWord(() => ownership.completePageDeletions(root, APP, ids, ENV))),
  'pages-published': (root, { pages }) => pagesLeased(root, () => legacyWord(rawLegacy(() => writePublishedPages(root, APP, ENV, new Map(Object.entries(pages)))))),
  baseline: (root, { spec, leased }) => {
    const write = () => legacyWord(rawLegacy(() => writeBaseline(root, spec, { environment: ENV, appUniqueName: APP, fromSpec: true })));
    return leased ? buildLeased(root, write) : write();
  },
  lease: (root, { family, app = APP }) => (family === 'app' ? buildLeased(root, () => 'done', app) : pagesLeased(root, () => 'done', app)),
};

const leasedWord = (r) => (r.kind === 'held' ? r.value : r.kind);
// A write's word, or null when it is done (a create-if-absent that found the same bytes is done too: today returns the record).
const notDone = (written) => (written.kind === 'done' || written.kind === 'kept' ? null : written.kind === 'uncertain' || written.kind === 'conflict' ? written.kind : `failed: ${written.kind}`);

// What today's readAllRecords does before it retires anything: every page-ownership record in the folder is read, and one that is
// not a plain file holding the record its name says halts the whole call ('invalid') — one that vanished meanwhile is skipped.
async function readAll(port) {
  const listed = await port.list(ownership.PREFIX);
  const records = [];
  for (const { name } of listed.entries || []) {
    if (!RECORD_FILE.test(name)) continue;
    const got = await port.read(name);
    if (got === null) continue;
    if (got.unreadable) return because('invalid', got.unreadable, name);
    let r;
    try { r = JSON.parse(Buffer.from(got.bytes).toString('utf8')); } catch { return because('invalid', 'not-json', name); }
    const again = r && typeof r === 'object' && typeof r.pageId === 'string' ? ownershipFile(r) : null;
    if (!again || again.name !== name || again.text !== Buffer.from(got.bytes).toString('utf8')) return because('invalid', 'not-its-record', name);
    records.push({ name, record: r });
  }
  return records;
}
// Retires, in the order the port lists them, the records of the app in ENV of `kinds` whose page id is one of `ids`.
async function retireAll(port, lease, kinds, ids) {
  const all = await readAll(port);
  if (typeof all === 'string') return all;
  const done = new Set(ids.map((id) => String(id).toLowerCase()));
  for (const { name, record } of all) {
    if (!kinds.includes(record.kind) || record.environmentFingerprint !== FINGERPRINT || record.appUniqueName !== APP.toLowerCase() || !done.has(record.pageId)) continue;
    const word = notDone(await port.retire(name, { under: lease }));
    if (word) return word;
  }
  return 'done';
}

const adapter = {
  'page-own': async ({ port }, { records }) => leasedWord(await port.withLease(APP, { family: 'pages' }, async (lease) => {
    for (const r of records) {
      const file = ownershipFile(r);
      const word = notDone(await port.publish(file.name, utf8(file.text), { action: 'create-if-absent', under: lease }));
      if (word) return word;
    }
    return 'done';
  })),
  'page-settle': async ({ port }, { ids }) => leasedWord(await port.withLease(APP, { family: 'pages' }, (lease) => retireAll(port, lease, ['pending'], ids))),
  'page-teardown': async ({ port }, { ids }) => leasedWord(await port.withLease(APP, { family: 'app' }, (lease) => retireAll(port, lease, ['created', 'teardown'], ids))),
  'pages-published': async ({ port }, { pages }) => leasedWord(await port.withLease(APP, { family: 'pages' }, async (lease) => (
    notDone(rawAdapter(await port.publish(publishedName(), utf8(publishedText(pages)), { action: 'replace', under: lease }))) || 'done'))),
  baseline: async ({ port }, { spec, leased }) => {
    const bytes = baselineBytes(spec);
    const write = async () => notDone(rawAdapter(await port.publish('last-applied.json', bytes, { action: 'replace' }))) || 'done';
    return leased ? leasedWord(await port.withLease(APP, { family: 'app' }, write)) : write();
  },
  lease: async ({ port }, { family, app = APP }) => leasedWord(await port.withLease(app, { family }, () => 'done')),
  'page-own-noted': async ({ port }, { token, records }) => leasedWord(await port.withLease(APP, { family: 'pages' }, async (lease) => {
    const words = [];
    if (token) {
      require('../../../../../../plugins/model-apps/scripts/host/output-redaction.js').noteToken(token);
      const file = ownershipFile({ ...records[0], name: `Page ${token}` });
      try { words.push((await port.publish(file.name, utf8(file.text), { action: 'create-if-absent', under: lease })).kind); } catch (error) { words.push(error instanceof TypeError ? 'misuse' : `failed: ${error.message}`); }
    }
    for (const r of records) { const file = ownershipFile(r); words.push((await port.publish(file.name, utf8(file.text), { action: 'create-if-absent', under: lease })).kind); }
    return words.join(',');
  })),
};

module.exports = { legacy, adapter, APP, ENV, ownershipFile, publishedName, publishedText, baselineBytes, lastRaw };
