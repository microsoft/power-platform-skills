'use strict';
// The teardown command line's PLAN MODE, old and new, on the SPAWNED command line, where the page-ownership records are what differs:
// each pair runs the older plan (helpers/teardown-plan-older-cli.js) and the command line as it is over its own fresh fake environment,
// as teardown-plan-command-pairs.test.js does, with a workspace (or a listing of it) the older plan read one way and the records store
// reads another. Each is a DECLARED DIFFERENCE, pinned here with what each route does:
//   - a receipt that is not UTF-8 text: the older plan read it with each bad byte as U+FFFD and planned with the name it made of it;
//     the new route refuses the receipt, saying it is not valid UTF-8 text;
//   - a receipt rewritten between the listing and the plan's use of it: the older plan planned with the bytes it read last; the new
//     route sees the records were not one observation and says to re-run the teardown;
//   - the receipts enumerated in another order: the older plan's candidates, and the ids in the one read that looks them up, follow
//     the order the volume lists them in; the new route's follow the receipts' names, whatever the volume's order;
//   - two creation receipts of this app naming one page under different keys, with different names to corroborate it by: the older
//     plan followed the volume's order, saying in one order it would delete the page and in the other that it was kept; the new route
//     refuses in either order, naming the page and both receipts (receipts whose keys give the same names, and every released record
//     set, answer as the older plan did in either order: AGREEING below);
//   - two pending creations of one page under different keys with different names, with no teardown record: the older plan decided
//     the page by the listing's order, kept in one and deleted in the other; the new route refuses in either order, naming the page
//     and both pending creations;
//   - the same, with the second pending creation and a teardown record of the page written between the plan's two listings (its
//     ownership records, then its pending creations): the older plan again followed the second listing's order; the new route exempts
//     a page only by the teardown records of its first listing, so it refuses in either order, as above;
//   - a gone page named differently by two creation receipts and marked for deletion by a teardown record: both plan, and say the
//     page is not found; the older plan labelled it with the receipt the volume listed first, the new route with the receipt whose
//     name sorts first, in either order (the order changes the label, never what is deleted);
//   - a receipt larger than 32 MiB, and receipts larger than 64 MiB together: the older plan read them whole and planned; the new
//     route refuses, saying how large one record, or the records together, may be and to compare them with a backup;
//   - more page-ownership names than 65,536, or more names than 1,048,576, in the workspace folder (the command line's own record
//     limits): the older plan read them all and planned; the new route refuses, naming the folder and the limit — and at each limit
//     both routes plan the same;
//   - a receipt this account may not read: both fail the page discovery; the older plan said the file's full path and an internal
//     code, the new route the file's name and that access was denied;
//   - a receipt that is not valid JSON, or that begins with a byte order mark: both fail the page discovery; the older plan said the
//     file's full path and the parser's own words (for a byte order mark, an excerpt with the mark in it), the new route the file's
//     name and `not valid JSON:` with the reason (for a byte order mark, that it begins with one);
//   - a workspace folder this account may not list: both fail the page discovery; the older plan said the operating system's error
//     with the folder's full path, the new route the folder's name and that access was denied, with what to check;
//   - a receipt, under the name its identity hashes to, whose environment fingerprint is a list holding the fingerprint: the older
//     plan passed over it as another environment's and planned; the new route refuses it as malformed (the field must be a string);
//   - a continuation link into another table of the same environment: the older plan followed it, read that table's rows as forms
//     and planned; the new route refuses it before it is sent, and the preview fails.
// The pairs run one after the other: runCase restarts the fakes' GUID stream, which both routes of a pair must see from the start.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const oracle = require('./helpers/teardown-plan-oracle.js');
const pages = require('../lib/page-ownership-records.js');
const { makeTempDir } = require('./helpers/temp-dirs.js');
const { WHOLE_PLAN } = require('../host/app-teardown-plan.js');
const { LOCAL_RECORD_LIMITS } = require('../host/node-command-run.js');

const STUB_LISTING = path.join(__dirname, 'helpers', 'stub-listing-preload.js');
const REWRITE = path.join(__dirname, 'helpers', 'rewrite-receipt-preload.js');
const BASE = oracle.CASES.pages;
const PLANNED = /^\{"ok":true,"dryRun":true,/;
const API = `${oracle.ORG}/api/data/v9.0`;
const GONE = [['55555555-0000-4000-8000-000000000001', 'Gone A'], ['55555555-0000-4000-8000-000000000002', 'Gone B']];
const MiB = 1024 * 1024;

// The built workspace, and a teardown receipt for each of two pages an earlier teardown recorded and that are gone now: candidates the
// plan prints in the order it took the receipts in, and looks up by id in one read.
function withGone(built, ws) {
  BASE.workspace(built, ws);
  pages.recordPageTeardown(ws, built.appUnique, GONE.map(([id, name]) => ({ key: null, id, name })), oracle.ORG);
}
const receiptOf = (ws, test) => path.join(ws, fs.readdirSync(ws).find((name) => test(name, () => JSON.parse(fs.readFileSync(path.join(ws, name), 'utf8')))));
const goneReceipt = (ws, label) => receiptOf(ws, (name, read) => name.startsWith('page-ownership.teardown.') && read().name === label);
const createdReceipt = (ws) => receiptOf(ws, (name) => name.startsWith('page-ownership.created.'));
// The page discovery's failure, as each route's plan line says it.
const discoveryFailed = (record) => {
  const answer = JSON.parse(record.stdout);
  const line = answer.plan.find((label) => label.startsWith(`${oracle.PAGES_STEP} (page discovery failed: `));
  assert.ok(line, record.stdout.slice(0, 2000));
  return line;
};
const planned = (record) => {
  assert.equal(record.exit, 0, record.stderr);
  assert.match(record.stdout, PLANNED);
};
const goneOrder = (record) => JSON.parse(record.stdout).plan.map((label) => GONE.findIndex(([id]) => label.includes(id))).filter((i) => i >= 0);
const lookupOrder = (record) => {
  const lookups = record.requests.filter((line) => line.includes('/uxagentprojects/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()') && line.includes(GONE[0][0]));
  assert.equal(lookups.length, 1, record.requests.join('\n'));
  return [...lookups[0].matchAll(/55555555-0000-4000-8000-00000000000(\d)/g)].map((m) => Number(m[1]) - 1);
};

// A receipt this account may not read, made so by the volume's own access control, and its undoing.
function denyRead(file) {
  if (process.platform === 'win32') {
    const who = `${process.env.USERDOMAIN ? `${process.env.USERDOMAIN}\\` : ''}${process.env.USERNAME}`;
    execFileSync('icacls.exe', [file, '/deny', `${who}:(RD)`], { stdio: 'pipe' });
    return () => execFileSync('icacls.exe', [file, '/remove:d', who], { stdio: 'pipe' });
  }
  fs.chmodSync(file, 0o000);
  return () => fs.chmodSync(file, 0o644);
}

// The workspace folder this account may not list, made so by the volume's own access control, and its undoing.
function denyList(folder) {
  if (process.platform === 'win32') {
    const who = `${process.env.USERDOMAIN ? `${process.env.USERDOMAIN}\\` : ''}${process.env.USERNAME}`;
    execFileSync('icacls.exe', [folder, '/deny', `${who}:(RD)`], { stdio: 'pipe' });
    return () => execFileSync('icacls.exe', [folder, '/remove:d', who], { stdio: 'pipe' });
  }
  fs.chmodSync(folder, 0o000);
  return () => fs.chmodSync(folder, 0o755);
}
// Whether this account is kept out by those denials at all, asked once on a folder and a file of its own: root reads past a mode of
// 000, and so does a Windows administrator holding the backup privilege past a denying entry (a hosted Windows runner's account),
// since Node opens every file with backup semantics. Such an account cannot be shown a record it may not read.
let denialsHold = null;
function accountIsDenied() {
  if (denialsHold !== null) return denialsHold;
  const probe = makeTempDir('teardown-plan-denial-');
  const file = path.join(probe, 'record.json');
  fs.writeFileSync(file, '{}');
  const refused = (deny, read) => {
    const undo = deny();
    try { read(); return false; } catch { return true; } finally { undo(); }
  };
  denialsHold = refused(() => denyRead(file), () => fs.readFileSync(file)) && refused(() => denyList(probe), () => fs.readdirSync(probe));
  return denialsHold;
}
// The gone page 'Gone A''s receipt with its bytes changed by change (its name, and so the identity it is listed under, unchanged).
const goneAChanged = (change) => (built, ws) => {
  withGone(built, ws);
  const file = goneReceipt(ws, 'Gone A');
  fs.writeFileSync(file, change(fs.readFileSync(file)));
};
// A third teardown receipt whose environment fingerprint is an ARRAY holding the run's fingerprint string, under the name its own
// identity hashes to (lib/page-ownership-records.js recordName), so that only the field's type is wrong.
const ODD_PAGE = '55555555-0000-4000-8000-000000000003';
function withArrayFingerprint(built, ws) {
  withGone(built, ws);
  const like = JSON.parse(fs.readFileSync(goneReceipt(ws, 'Gone A'), 'utf8'));
  const r = { ...like, pageId: ODD_PAGE, name: 'Gone C', environmentFingerprint: [like.environmentFingerprint] };
  const hash = crypto.createHash('sha256').update(JSON.stringify([r.environmentFingerprint, r.appUniqueName, r.key, r.pageId])).digest('hex');
  fs.writeFileSync(path.join(ws, `page-ownership.teardown.${hash}.json`), JSON.stringify(r, null, 2));
}

// The listing each scenario hands the run, by STUB_LISTING (helpers/stub-listing-preload.js).
const listing = (env) => ({ preloads: [STUB_LISTING], listing: env });
const L = LOCAL_RECORD_LIMITS;

// The built creation receipt, and a second, valid one naming the same page under another key with a name the page does not hold:
// two records that disagree about which entry of the app the page is. The older plan took the key of whichever the volume listed
// first, and with it decided whether the page's name corroborates the receipt — so the listing's order decided whether it was deleted.
const OTHER_KEY = 'another-entry';
function withDisagreeing(built, ws) {
  BASE.workspace(built, ws);
  const [built0] = fs.readdirSync(ws).filter((name) => name.startsWith('page-ownership.created.'));
  const receipt = JSON.parse(fs.readFileSync(path.join(ws, built0), 'utf8'));
  pages.recordPageCreation(ws, receipt.appUniqueName, OTHER_KEY, receipt.pageId, 'Not the page\'s name', oracle.ORG);
}
// The same, but the second receipt holds the page's own name (as one left from before the key was renamed would): either key gives
// the same names, so the order cannot decide the page, and both routes plan alike in either order.
function withAgreeing(built, ws) {
  BASE.workspace(built, ws);
  const [built0] = fs.readdirSync(ws).filter((name) => name.startsWith('page-ownership.created.'));
  const receipt = JSON.parse(fs.readFileSync(path.join(ws, built0), 'utf8'));
  pages.recordPageCreation(ws, receipt.appUniqueName, OTHER_KEY, receipt.pageId, receipt.name, oracle.ORG);
}
// Evidence written while the plan reads: the page (off the navigation and the manifest) has no creation receipt, only a pending
// creation under its own key and name; between the plan's first listing (its ownership records) and its second (its pending
// creations) a pending creation of the page under another key and name, and a teardown record of the page, appear. The plan marks a
// page for deletion by the teardown records of its FIRST listing, which has none, so the page is decided by the pending creations'
// names, and which key's names those are depends on the order the second listing gives them in. BETWEEN says which page, and which
// files appear between the listings. With `between` false, the second pending creation is there from the start and there is no
// teardown record: the same two pending creations, read alike by both listings.
const BETWEEN = { pageId: null, later: [] };
function withPendingUnderTwoKeys(built, ws, between) {
  BASE.workspace(built, ws);
  const [built0] = fs.readdirSync(ws).filter((name) => name.startsWith('page-ownership.created.'));
  const receipt = JSON.parse(fs.readFileSync(path.join(ws, built0), 'utf8'));
  for (const name of fs.readdirSync(ws)) if (name.startsWith('page-ownership.')) fs.rmSync(path.join(ws, name));
  pages.recordPagePending(ws, receipt.appUniqueName, receipt.key, receipt.pageId, receipt.name, oracle.ORG, 'a'.repeat(64));
  const first = new Set(fs.readdirSync(ws));
  pages.recordPagePending(ws, receipt.appUniqueName, OTHER_KEY, receipt.pageId, 'Not the page\'s name', oracle.ORG, 'b'.repeat(64));
  if (between) pages.recordPageTeardown(ws, receipt.appUniqueName, [{ key: null, id: receipt.pageId, name: receipt.name }], oracle.ORG);
  BETWEEN.pageId = receipt.pageId;
  BETWEEN.later = between ? fs.readdirSync(ws).filter((name) => !first.has(name)) : [];
  assert.equal(BETWEEN.later.length, between ? 2 : 0);
}
// A page that is gone, named by two creation receipts of this app under different keys with different names, and by a teardown record
// that marks it for deletion (so the two names do not make the evidence ambiguous: the page is deleted whichever entry it is). The
// plan lists it as not found, labelled with the name of the first creation receipt it read. ABSENT_NAMES: the names, by the receipts'
// file names.
const ABSENT = '55555555-0000-4000-8000-000000000004';
const ABSENT_NAMES = new Map();
function withAbsentNamedTwice(built, ws) {
  BASE.workspace(built, ws);
  const [built0] = fs.readdirSync(ws).filter((name) => name.startsWith('page-ownership.created.'));
  const app = JSON.parse(fs.readFileSync(path.join(ws, built0), 'utf8')).appUniqueName;
  ABSENT_NAMES.clear();
  for (const [key, label] of [['gone-entry', 'Gone label one'], ['renamed-entry', 'Gone label two']]) {
    const before = new Set(fs.readdirSync(ws));
    pages.recordPageCreation(ws, app, key, ABSENT, label, oracle.ORG);
    for (const name of fs.readdirSync(ws)) if (!before.has(name)) ABSENT_NAMES.set(name, label);
  }
  pages.recordPageTeardown(ws, app, [{ key: 'gone-entry', id: ABSENT, name: 'Gone label one' }], oracle.ORG);
  assert.equal(ABSENT_NAMES.size, 2);
}
// What the older plan said of that page, from the order it listed the two receipts in: deleted when the receipt whose name the page
// holds came first, kept as not proven otherwise. Answers whether it was the corroborated receipt that came first.
function disagreeingOutcome({ record }, volume, reversed) {
  planned(record);
  const listed = volume.filter(({ name }) => name.startsWith('page-ownership.created.'));
  assert.equal(listed.length, 2, JSON.stringify(volume));
  const corroborated = (reversed ? [...listed].reverse() : listed)[0].label !== 'Not the page\'s name';
  const line = JSON.parse(record.stdout).plan.find((label) => label.startsWith(oracle.PAGES_STEP));
  if (corroborated) assert.doesNotMatch(line, /not proven/, line);
  else assert.match(line, /not proven to belong to this app/, line);
  return corroborated;
}
function disagreeingRefused({ record }, volume) {
  assert.equal(record.exit, 1, record.stderr);
  const names = volume.filter(({ name }) => name.startsWith('page-ownership.created.')).map(({ name }) => name).sort();
  const line = discoveryFailed(record);
  assert.match(line, /: This app's records \(page-ownership\.created\.[0-9a-f]{64}\.json, page-ownership\.created\.[0-9a-f]{64}\.json\) disagree about which names identify page [0-9a-f-]{36}; run the same teardown command again when no build or other teardown is using this workspace\. If it refuses again, move aside all but one of the listed files \(keep them, unedited; touch no other file\) and preview without --apply\. Apply only after a successful preview lists the page as "would delete"; if it fails or omits the page, stop; if not proven, try another listed file\. If none says "would delete", the apply leaves the page: remove it only if yours\. Re-preview after any change; unsure where a record came from\? Check the page in Power Apps first\.\)$/);
  assert.ok(line.includes(`(${names.join(', ')})`), line);
  assert.equal(record.requests.length, 0, 'nothing is sent once the evidence disagrees');
}

// What both routes do at each of the command line's limits: plan, the same.
const AT_LIMITS = {
  [`${L.matches.toLocaleString('en-US')} page-ownership names in the workspace folder`]: listing({ STUB_LISTING_MATCHES: L.matches }),
  [`${L.scanned.toLocaleString('en-US')} names in the workspace folder`]: listing({ STUB_LISTING_SCANNED: L.scanned }),
};

const DECLARED = {
  'a receipt that is not UTF-8 text': {
    workspace: (built, ws) => {
      withGone(built, ws);
      const file = goneReceipt(ws, 'Gone A');
      const bytes = fs.readFileSync(file);
      bytes[bytes.indexOf('Gone A') + 4] = 0xff;
      fs.writeFileSync(file, bytes);
    },
    older({ record }) {
      planned(record);
      assert.match(record.stdout, /55555555-0000-4000-8000-000000000001 \\"Gone\uFFFDA\\"/);
    },
    newer({ record }) {
      assert.equal(record.exit, 1);
      assert.match(discoveryFailed(record), /: page-ownership\.teardown\.[0-9a-f]{64}\.json is not a readable page-ownership record \(not valid UTF-8 text\) - /);
    },
  },
  'a receipt rewritten between its listing and the plan\'s use of it': {
    workspace: withGone,
    preloads: [REWRITE],
    rewrites: true,
    environ: (ws, route) => ({ REWRITE_RECEIPT: goneReceipt(ws, 'Gone A'), REWRITE_FROM: 'Gone A', REWRITE_TO: 'Gone Z', REWRITE_AT: route === 'older' ? '1' : '2' }),
    older({ record }) {
      planned(record);
      assert.match(record.stdout, /55555555-0000-4000-8000-000000000001 \\"Gone Z\\"/, 'the older plan planned with the rewritten bytes');
    },
    newer({ record }) {
      assert.equal(record.exit, 1);
      assert.match(discoveryFailed(record), /page-ownership\.teardown\.[0-9a-f]{64}\.json changed while it was read, so the page-ownership records are not one observation - re-run the teardown\)$/);
    },
  },
  'the receipts listed in the reverse of the volume\'s order': {
    workspace: withGone,
    ...listing({ STUB_LISTING_REVERSE: '1' }),
    older({ record }, older, { volume }) {
      planned(record);
      // The volume's order of the two receipts, reversed: the order the older plan printed them in and looked them up in.
      const expected = volume.filter(({ name }) => name.startsWith('page-ownership.teardown.')).reverse().map(({ label }) => GONE.findIndex(([, gone]) => gone === label));
      assert.deepEqual(goneOrder(record), expected);
      assert.deepEqual(lookupOrder(record), expected);
    },
    newer({ record }, older, { volume }) {
      planned(record);
      const byName = volume.filter(({ name }) => name.startsWith('page-ownership.teardown.')).sort((a, b) => (a.name < b.name ? -1 : 1)).map(({ label }) => GONE.findIndex(([, gone]) => gone === label));
      assert.deepEqual(goneOrder(record), byName, 'the receipts\' name order, whatever the volume\'s');
      assert.deepEqual(lookupOrder(record), byName);
    },
  },
  'a receipt larger than 32 MiB': {
    workspace: (built, ws) => { BASE.workspace(built, ws); fs.appendFileSync(createdReceipt(ws), ' '.repeat(33 * MiB)); },
    older({ record }) { planned(record); },
    newer({ record }) {
      assert.equal(record.exit, 1);
      assert.match(discoveryFailed(record), /\(page discovery failed: page-ownership\.created\.[0-9a-f]{64}\.json is larger than the 32 MiB allowed for one page record; compare it with a backup of this workspace before changing it\.\)$/);
    },
  },
  'page-ownership receipts larger than 64 MiB together': {
    workspace: (built, ws) => {
      withGone(built, ws);
      for (const name of fs.readdirSync(ws)) if (name.startsWith('page-ownership.')) fs.appendFileSync(path.join(ws, name), ' '.repeat(22 * MiB));
    },
    older({ record }) { planned(record); },
    newer({ record }) {
      assert.equal(record.exit, 1);
      assert.match(discoveryFailed(record), /\(page discovery failed: The page record files in the workspace folder '\.maker-workspace' together exceed 64 MiB; compare the largest ones with a backup of this workspace before changing any file\.\)$/);
    },
  },
  [`more than ${L.matches.toLocaleString('en-US')} page-ownership names in the workspace folder`]: {
    ...listing({ STUB_LISTING_MATCHES: L.matches + 1 }),
    older({ record }) { planned(record); },
    newer({ record }) {
      assert.equal(record.exit, 1);
      assert.match(discoveryFailed(record), /\(page discovery failed: The workspace folder '\.maker-workspace' has more than 65,536 names that look like page records; check that `--workspace` points to the workspace this app was built with\.\)$/);
    },
  },
  [`more than ${L.scanned.toLocaleString('en-US')} names in the workspace folder`]: {
    ...listing({ STUB_LISTING_SCANNED: L.scanned + 1 }),
    older({ record }) { planned(record); },
    newer({ record }) {
      assert.equal(record.exit, 1);
      assert.match(discoveryFailed(record), /\(page discovery failed: The workspace folder '\.maker-workspace' has more than 1,048,576 files and folders to check; when the workspace is idle, move only files or folders you know are unrelated to the build workspace out of it\.\)$/);
    },
  },
  'a receipt this account may not read': {
    lock: (ws) => denyRead(createdReceipt(ws)),
    older({ record }) {
      assert.equal(record.exit, 1);
      assert.match(discoveryFailed(record), /: <work>\/app\/\.maker-workspace\/page-ownership\.created\.[0-9a-f]{64}\.json is not a readable page-ownership record \([A-Z_]+\) - /);
    },
    newer({ record }) {
      assert.equal(record.exit, 1);
      assert.match(discoveryFailed(record), /: page-ownership\.created\.[0-9a-f]{64}\.json is not a readable page-ownership record \(access was denied: check that this account may read the file\) - /);
    },
  },
  'a receipt that is not valid JSON': {
    workspace: goneAChanged(() => Buffer.from('{"bad":')),
    older({ record }) {
      assert.equal(record.exit, 1);
      assert.match(discoveryFailed(record), /: <work>\/app\/\.maker-workspace\/page-ownership\.teardown\.[0-9a-f]{64}\.json is not a readable page-ownership record \(Unexpected end of JSON input\) - /);
    },
    newer({ record }) {
      assert.equal(record.exit, 1);
      assert.match(discoveryFailed(record), /: page-ownership\.teardown\.[0-9a-f]{64}\.json is not a readable page-ownership record \(not valid JSON: Unexpected end of JSON input\) - /);
    },
  },
  'a receipt that begins with a byte order mark': {
    workspace: goneAChanged((bytes) => Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), bytes])),
    older({ record }) {
      assert.equal(record.exit, 1);
      assert.match(discoveryFailed(record), /: <work>\/app\/\.maker-workspace\/page-ownership\.teardown\.[0-9a-f]{64}\.json is not a readable page-ownership record \(Unexpected token '\uFEFF', "\uFEFF\{"schemaV"\.\.\. is not valid JSON\) - /);
    },
    newer({ record }) {
      assert.equal(record.exit, 1);
      assert.match(discoveryFailed(record), /: page-ownership\.teardown\.[0-9a-f]{64}\.json is not a readable page-ownership record \(not valid JSON: it begins with a byte order mark\) - /);
    },
  },
  'a workspace folder this account may not list': {
    lock: denyList,
    older({ record }) {
      assert.equal(record.exit, 1);
      assert.match(discoveryFailed(record), /\(page discovery failed: E(?:PERM|ACCES): [^,]+, scandir '<work>\/app\/\.maker-workspace'\)$/);
    },
    newer({ record }) {
      assert.equal(record.exit, 1);
      assert.match(discoveryFailed(record), /\(page discovery failed: the page-ownership records could not be listed \(access to the workspace folder '\.maker-workspace' was denied: check that this account may list and read it\)\)$/);
    },
  },
  'a receipt whose environment fingerprint is a list holding the fingerprint': {
    workspace: withArrayFingerprint,
    older({ record }) {
      planned(record);
      assert.ok(!record.stdout.includes(ODD_PAGE) && !record.requests.some((line) => line.includes(ODD_PAGE)), 'the older plan passed over the receipt as another environment\'s');
    },
    newer({ record }) {
      assert.equal(record.exit, 1);
      assert.match(discoveryFailed(record), /: page-ownership\.teardown\.[0-9a-f]{64}\.json is not a readable page-ownership record \(unsupported version or malformed contents\/identity\) - /);
    },
  },
  'a continuation link into another table of the same environment': {
    answers: () => async (sent, ask) => {
      if (sent.url === `${API}/systemforms?$select=formid,objecttypecode,name,type,formxml`) {
        const answer = await ask();
        const body = JSON.parse(Buffer.isBuffer(answer.body) ? answer.body.toString('utf8') : typeof answer.body === 'string' ? answer.body : JSON.stringify(answer.body));
        return { ...answer, body: { ...body, '@odata.nextLink': `${API}/sitemaps?$select=sitemapxml&$skiptoken=%3Ccookie%20page%3D%222%22%2F%3E` } };
      }
      if (/[?&]\$skiptoken=/.test(sent.url)) return { statusCode: 200, headers: { 'content-type': 'application/json' }, body: { value: [] } };
      return ask();
    },
    older({ record }) {
      planned(record);
      assert.ok(record.requests.some((line) => line.startsWith(`GET ${API}/sitemaps?$select=sitemapxml&$skiptoken=`)), 'the older plan followed the link into another table');
    },
    newer({ record }) {
      assert.equal(record.exit, 1);
      assert.ok(!record.requests.some((line) => /\$skiptoken=/.test(line)), 'the link is never sent');
      const answer = JSON.parse(record.stdout);
      assert.equal(answer.ok, false);
      assert.equal(answer.errors[0].step, WHOLE_PLAN);
      assert.match(answer.errors[0].message, /a continuation link was refused before it was sent/);
    },
  },
};

const root = makeTempDir('teardown-plan-command-records-');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

// A receipt's page name, or null for one a scenario left unparsable on purpose.
const labelOf = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')).name; } catch { return null; } };
// One route of a pair: its record, and the workspace's entries in the order the volume listed them after the scenario made them
// (each receipt's name with the label of the page it records, for a scenario that compares orders).
async function runRoute(name, scenario, route) {
  const seen = {};
  const workspace = (built, ws) => {
    (scenario.workspace || BASE.workspace)(built, ws);
    seen.ws = ws;
    seen.volume = fs.readdirSync(ws).map((entry) => ({
      name: entry, label: entry.startsWith('page-ownership.') ? labelOf(path.join(ws, entry)) : null,
    }));
  };
  const environ = (env) => ({
    ...env,
    ...(scenario.listing ? { STUB_LISTING_DIR: seen.ws, ...Object.fromEntries(Object.entries(scenario.listing).map(([k, v]) => [k, String(v)])) } : {}),
    ...(scenario.environ ? scenario.environ(seen.ws, route) : {}),
  });
  // The new route, where its plan succeeds, is held to the apply's own page resolver: never fewer pages to delete (runCase membership).
  const ran = await oracle.runCase({ ...BASE, ...scenario, workspace, name: name.replace(/[^a-z0-9]+/gi, '-').slice(0, 40) }, {
    root, environ, preloads: scenario.preloads || [], ...(route === 'older' ? { entry: oracle.OLDER_PLAN } : { membership: true }),
  });
  return { ...ran, volume: seen.volume || [] };
}
function assertNoFileEffects(newer) {
  assert.deepEqual(oracle.fileEffectProblems(newer.record, newer.before, { scratch: false }), []);
}

for (const [name, scenario] of Object.entries(AT_LIMITS)) {
  test(`${name}: the plan mode answers and sends as the older plan did`, async () => {
    const older = await runRoute(name, scenario, 'older');
    planned(older.record);
    const newer = await runRoute(name, scenario, 'newer');
    assert.deepEqual(oracle.neutralOf(newer.record), oracle.neutralOf(older.record));
    assertNoFileEffects(newer);
  });
}

for (const [name, declared] of Object.entries(DECLARED)) {
  test(`DECLARED DIFFERENCE — ${name}: each route as declared`, async (t) => {
    if (declared.lock && !accountIsDenied()) return t.skip('this account reads past the denial (root, or a Windows administrator holding the backup privilege)');
    const older = await runRoute(name, declared, 'older');
    if (older.skipped) return t.skip(older.skipped);
    declared.older(older, null, older);
    const newer = await runRoute(name, declared, 'newer');
    declared.newer(newer, older, newer);
    // The rewrite is the harness's own write (helpers/rewrite-receipt-preload.js), the one effect such a run has.
    const rewritten = /^an attempted file effect: writeFile <work>\/app\/\.maker-workspace\/page-ownership\.teardown\.[0-9a-f]{64}\.json$|is not as the case left it$/;
    if (!declared.rewrites) return assertNoFileEffects(newer);
    assert.deepEqual(oracle.fileEffectProblems(newer.record, newer.before, { scratch: false }).filter((problem) => !rewritten.test(problem)), []);
  });
}

// Two valid creation receipts that disagree about which entry of the app one page is: the older plan's answer turned on the order the
// volume listed them in — the page deleted in one order and kept as not proven in the other, both a successful plan — while the new
// route's preview fails in both orders, naming the page and both records, rather than show "kept" for a page the apply may delete.
test('DECLARED DIFFERENCE — two creation receipts naming one page under different keys: the older plan followed the listing order, the new route refuses in either', async () => {
  const outcomes = [];
  for (const [order, reversed] of [['listed', false], ['reversed', true]]) {
    const scenario = { workspace: withDisagreeing, ...listing(reversed ? { STUB_LISTING_REVERSE: '1' } : {}) };
    const older = await runRoute(`disagreeing-${order}`, scenario, 'older');
    outcomes.push(disagreeingOutcome(older, older.volume, reversed));
    const newer = await runRoute(`disagreeing-${order}`, scenario, 'newer');
    disagreeingRefused(newer, newer.volume);
    assertNoFileEffects(newer);
  }
  assert.deepEqual(outcomes.sort(), [false, true], 'the older plan deleted the page in one order and kept it in the other');
});

// Two pending creations of one page under different keys with different names (withPendingUnderTwoKeys): the older plan — and the
// apply's own resolver, which reads as it did — kept the page in one order and deleted it in the other, both a successful plan; the
// new route refuses in both, naming the page and both pending creations. So it does too when a teardown record of the page appears only
// between the plan's two listings: the new route exempts a page only by a teardown record its preview used.
for (const [what, between] of [
  ['two pending creations naming one page under different keys, with no teardown record', false],
  ['a pending creation under another key and a teardown record written between the plan\'s two listings', true],
]) {
  test(`DECLARED DIFFERENCE — ${what}: the older plan followed the listing order, the new route refuses in either`, async () => {
    const outcomes = [];
    for (const [order, reversed] of [['listed', false], ['reversed', true]]) {
      const scenario = {
        workspace: (built, ws) => withPendingUnderTwoKeys(built, ws, between), ...listing(reversed ? { STUB_LISTING_REVERSE: '1' } : {}),
        environ: () => ({ STUB_LISTING_LATER: BETWEEN.later.join(',') }),
      };
      const label = `${between ? 'between-listings' : 'pending-two-keys'}-${order}`;
      const older = await runRoute(label, scenario, 'older');
      planned(older.record);
      const line = JSON.parse(older.record.stdout).plan.find((text) => text.startsWith(`${oracle.PAGES_STEP}: ${BETWEEN.pageId} `));
      assert.ok(line, older.record.stdout);
      const deleted = /\(would delete\)$/.test(line);
      if (!deleted) assert.match(line, /\(kept — a create this app started under this id was never acknowledged, but the page is named "Kitchen Page", not what that create sent/, line);
      outcomes.push(deleted);
      const newer = await runRoute(label, scenario, 'newer');
      assert.equal(newer.record.exit, 1, newer.record.stdout);
      const refused = discoveryFailed(newer.record);
      assert.match(refused, new RegExp(`: This app's records \\(page-ownership\\.pending\\.[0-9a-f]{64}\\.json, page-ownership\\.pending\\.[0-9a-f]{64}\\.json\\) disagree about which names identify page ${BETWEEN.pageId}; run the same teardown command again when no build or other teardown is using this workspace\\. If it refuses again, move aside all but one of the listed files \\(keep them, unedited; touch no other file\\) and preview without --apply\\. Apply only after a successful preview lists the page as "would delete"; if it fails or omits the page, stop; if not proven, try another listed file\\. If none says "would delete", the apply leaves the page: remove it only if yours\\. Re-preview after any change; unsure where a record came from\\? Check the page in Power Apps first\\.\\)$`), refused);
      assert.equal((refused.match(/page-ownership\.pending\.[0-9a-f]{64}\.json/g) || []).length, 2, refused);
      assert.equal(newer.record.requests.length, 0, 'nothing is sent once the evidence disagrees');
      assertNoFileEffects(newer);
    }
    assert.deepEqual(outcomes.sort(), [false, true], 'the older plan deleted the page in one order and kept it in the other');
  });
}

// A gone page named by two creation receipts with different names and marked for deletion by a teardown record
// (withAbsentNamedTwice): order cannot change what is deleted — the page is not there — but it changes the name the plan prints for it.
// The older plan labelled it with the receipt the volume listed first, so each order printed the other name; the new route reads the
// receipts in their names' order, so it prints the same name in both. Both plan, and say the page is not found.
test('DECLARED DIFFERENCE — a gone page named differently by two creation receipts and marked for deletion: the older plan\'s label followed the listing order, the new route\'s does not', async () => {
  const labels = { older: [], newer: [] };
  for (const [order, reversed] of [['listed', false], ['reversed', true]]) {
    const scenario = { workspace: withAbsentNamedTwice, ...listing(reversed ? { STUB_LISTING_REVERSE: '1' } : {}) };
    for (const route of ['older', 'newer']) {
      const ran = await runRoute(`absent-named-twice-${order}`, scenario, route);
      planned(ran.record);
      const line = JSON.parse(ran.record.stdout).plan.find((text) => text.includes(ABSENT));
      assert.ok(line, ran.record.stdout);
      assert.match(line, /not found/, line);
      const said = [...new Set(ABSENT_NAMES.values())].filter((name) => line.includes(`"${name}"`));
      assert.equal(said.length, 1, line);
      labels[route].push(said[0]);
      if (route === 'newer') assertNoFileEffects(ran);
    }
  }
  assert.deepEqual([...labels.older].sort(), [...new Set(ABSENT_NAMES.values())].sort(), 'the older plan printed each name in one order');
  const first = ABSENT_NAMES.get([...ABSENT_NAMES.keys()].sort()[0]);
  assert.deepEqual(labels.newer, [first, first], 'the new route prints the name of the receipt whose file name sorts first, in either order');
});

// Records that name one page under two keys but give it the same names, and every record set the released writer wrote
// (fixtures/teardown-plan-released), each in the volume's listing order and its reverse: both routes answer alike, and the new route's
// plan, where it succeeds, is held to the apply's own resolver in both orders (runCase membership) — agreeing records are not refused.
const RELEASED = path.join(__dirname, 'fixtures', 'teardown-plan-released');
const releasedSet = (set) => (built, ws) => {
  fs.mkdirSync(ws);
  for (const name of fs.readdirSync(path.join(RELEASED, set))) fs.copyFileSync(path.join(RELEASED, set, name), path.join(ws, name));
};
const AGREEING = {
  'two creation receipts naming one page under different keys with the same names': withAgreeing,
  ...Object.fromEntries(Object.keys(JSON.parse(fs.readFileSync(path.join(RELEASED, 'provenance.json'), 'utf8')).sets).map((set) => [`the released records '${set}'`, releasedSet(set)])),
};
for (const [name, workspace] of Object.entries(AGREEING)) {
  test(`${name}: the plan mode answers as the older plan did in either listing order, and deletes what the apply would`, async () => {
    for (const [order, reversed] of [['listed', false], ['reversed', true]]) {
      const scenario = { workspace, ...listing(reversed ? { STUB_LISTING_REVERSE: '1' } : {}) };
      const older = await runRoute(`agreeing-${order}`, scenario, 'older');
      const newer = await runRoute(`agreeing-${order}`, scenario, 'newer');
      // A record the older plan could not read it named by its full path, the new route by its name (the declared record-name difference).
      const named = (neutral) => JSON.parse(JSON.stringify(neutral).split('<work>/app/.maker-workspace/').join(''));
      assert.deepEqual(oracle.neutralOf(newer.record), named(oracle.neutralOf(older.record)));
      // A record set both routes refuse (one misfiled under another kind's name) is a failed preview, which under-reports nothing.
      assert.equal(!!newer.membership, newer.record.exit === 0, 'a plan that succeeds is held to the apply\'s resolver');
      assertNoFileEffects(newer);
    }
  });
}
// A command line may list the workspace by its real path: on macOS the temporary folder a test is handed is under /var, a link to
// /private/var, and process.cwd() answers the real one. The stub must change that listing too, or every scenario above runs on the
// volume's own listing there. A link to the folder (a junction on Windows) stands in for /var.
test('the stubbed listing is the folder\'s whether the folder is named by its own path or through a link to it', () => {
  const { install } = require('./helpers/stub-listing.js');
  const base = makeTempDir('stub-listing-link-');
  const real = path.join(base, 'real', '.maker-workspace');
  fs.mkdirSync(real, { recursive: true });
  for (const name of ['a.txt', 'b.txt']) fs.writeFileSync(path.join(real, name), '');
  fs.mkdirSync(path.join(base, 'link'));
  fs.symlinkSync(path.join(base, 'real'), path.join(base, 'link', 'real'), process.platform === 'win32' ? 'junction' : 'dir');
  const volume = fs.readdirSync(real);
  const undo = install({ STUB_LISTING_DIR: path.join(base, 'link', 'real', '.maker-workspace'), STUB_LISTING_REVERSE: '1' });
  try {
    assert.deepEqual(fs.readdirSync(real), [...volume].reverse());
    assert.deepEqual(fs.readdirSync(path.join(base, 'link', 'real', '.maker-workspace')), [...volume].reverse());
    assert.deepEqual(fs.readdirSync(base), ['link', 'real'], 'another folder lists as the volume lists it');
  } finally {
    undo();
  }
});