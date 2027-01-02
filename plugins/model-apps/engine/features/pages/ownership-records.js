'use strict';
// The page-ownership records a build leaves in its workspace, read through a READ-ONLY records view (engine/ports/records-reader.js),
// for the engine's teardown preview (engine/teardown/page-preview.js `readers`). The grammar and the identity of a record are the
// command line's (scripts/host/page-ownership-records.js, which writes them): this module never writes one.
//
// A record, one file each, named by what it identifies:
//   page-ownership.<kind>.<sha256 of JSON [fingerprint, app, key, pageId(, name, sourceSha256 when pending)]>.json
//   { "schemaVersion": 2, "kind": "created", "appUniqueName": "contoso_app", "key": "overview",
//     "pageId": "11111111-1111-4111-8111-111111111111", "name": "Overview", "environmentFingerprint": "<sha256 of the origin>" }
// `kind` is created | teardown (key may be null) | pending (adds `sourceSha256`). The fingerprint is the SHA-256 of the environment's
// canonical https origin, lower-cased (`https://contoso.crm.dynamics.com`): the command line takes it from WHATWG `URL.origin`, which
// for a Dataverse origin (contract/dataverse-origin.js: https, a host of letters, digits, dots and hyphens, no port, path or
// credentials) is exactly that text, so the engine hashes the run's canonical origin and needs no URL parser.
//
// Reading is FAIL-CLOSED: evidence this run cannot fully see is never read as "no records", because an empty answer is what lets the
// preview say a page is not this app's, or that there is nothing to remove. Each scan lists the prefix once and reads each canonical
// record once; a listing or a record it cannot use REFUSES the scan (a thrown error with a `code`), and the preview turns that into a
// failed page step, as the command line does for a record it cannot read:
//   PAGE_OWNERSHIP_UNREADABLE   the listing or a record could not be read (denied, not a plain file, linked, damaged, too large), or
//                               a record's contents are not a valid record named by its own identity - as today;
//   PAGE_OWNERSHIP_OVERFLOW     a listing past one of its bounds - names under the prefix, names in the folder, or bytes of records -
//                               each said in its own words, with the number in force and one next step that removes nothing (today:
//                               every name was read);
//   PAGE_OWNERSHIP_AMBIGUOUS    a name that is a record's name under another spelling a file system may fold onto it - its case, its
//                               Unicode form, an invisible character, dots or spaces at its end (today: ignored). Which names those
//                               are is the ONE classifier both layers use (contract/page-ownership-names.js receiptNameKind);
//   PAGE_OWNERSHIP_UNSTABLE     a record changed between the listing and its read (another version), so the evidence is not one
//                               observation (today: whatever was read was used).
// A record the listing named and the read then answers ABSENT (null) was retired by a teardown in between under the same bound
// folder: it grants and blocks nothing, and is skipped, as today. Any other name under the prefix - an editor backup (in any case),
// a staging `.json.tmp` file the store hides, a name the host could not classify that folds to no record's name - is not a record
// and is ignored, as today.
//
// The two scans (ownership, then pending creations) are separate observations, as the command line's two folder reads are: their
// results shape later reads and labels, so neither is memoized for the other.

const { sha256Hex } = require('../../support/sha256.js');
const { decodeUtf8Fatal } = require('../../support/utf8.js');

const { PREFIX, RECORD_FILE, MAX_LISTED, RECORD_LIMITS, receiptNameKind } = require('../../contract/page-ownership-names.js');
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHA256 = /^[0-9a-f]{64}$/;
// The origins a fingerprint is taken of: contract/dataverse-origin.js's answer, which the run transport is pinned to.
const ORIGIN = /^https:\/\/[a-z0-9.-]+$/;

const nonempty = (s) => typeof s === 'string' && s.trim().length > 0;

function refusal(code, message) {
  return Object.assign(new Error(message), { code });
}

/** The SHA-256 a record binds its environment by, of a canonical Dataverse origin (lower-case `https://host`). */
function environmentFingerprint(origin) {
  if (typeof origin !== 'string' || !ORIGIN.test(origin.toLowerCase())) throw new TypeError('page ownership requires the canonical https origin of the environment');
  return sha256Hex(origin.toLowerCase());
}

// The command line's record check, field for field (scripts/host/page-ownership-records.js validRecord): schema 2, the exact members,
// a lower-case app, a lower-case page GUID, a name, a key (null only for a teardown record) and, pending, the source hash.
function validRecord(r) {
  const extra = r && r.unvouched === true ? 1 : 0; // the host's word, never a build's (teardown/page-readers.js)
  return !!r && typeof r === 'object' && !Array.isArray(r) && r.schemaVersion === 2 && typeof r.environmentFingerprint === 'string' && SHA256.test(r.environmentFingerprint)
    && ['created', 'teardown', 'pending'].includes(r.kind)
    && Object.keys(r).length === (r.kind === 'pending' ? 8 : 7) + extra
    && (r.kind !== 'pending' || (typeof r.sourceSha256 === 'string' && SHA256.test(r.sourceSha256)))
    && nonempty(r.appUniqueName) && r.appUniqueName === r.appUniqueName.toLowerCase()
    && nonempty(r.pageId) && GUID.test(r.pageId) && nonempty(r.name)
    && (nonempty(r.key) || (r.kind === 'teardown' && r.key === null));
}

/** The name a record is stored under: its kind and the hash of what it identifies. */
function recordName(r) {
  const identity = [r.environmentFingerprint, r.appUniqueName, r.key, r.pageId, ...(r.kind === 'pending' ? [r.name, r.sourceSha256] : [])];
  return `${PREFIX}${r.kind}.${sha256Hex(JSON.stringify(identity))}.json`;
}

// The command line's words for a record it cannot read (`<name> is not a readable page-ownership record (<why>)`), by the store's
// kind, each saying what to check: the older reader said only the system's code (EACCES), which named neither.
const UNREADABLE_WORDS = Object.freeze({
  'not-a-file': 'not a plain file',
  unsafe: 'not a plain file',
  denied: 'access was denied: check that this account may read the file',
  damaged: 'damaged',
});
const unreadableWhy = (problem, limits, otherwise = problem) => (problem === 'too-large'
  ? `larger than the ${bytesWords(limits.recordBytes)} a record may be; a record is a few hundred bytes`
  : UNREADABLE_WORDS[problem] || otherwise);
const notReadable = (name, why) => refusal('PAGE_OWNERSHIP_UNREADABLE', `${name} is not a readable page-ownership record (${why}) - inspect it; delete it only if no page it names still exists`);
// One record past its own bound has words of its own, under the same code: its size alone does not show it is no record, and a
// record may be the only evidence its page is this app's, so the one step is to compare it with a backup, never to delete it by size.
const unreadableRecord = (name, problem, limits, otherwise) => (problem === 'too-large'
  ? refusal('PAGE_OWNERSHIP_UNREADABLE', `${name} is larger than the ${bytesWords(limits.recordBytes)} allowed for one page record; compare it with a backup of this workspace before changing it.`)
  : notReadable(name, unreadableWhy(problem, limits, otherwise)));

// Numbers as a reader writes them: 65,536 and 1.5 MiB. Written out by hand, as the engine's realm may carry no locale data.
const grouped = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
// A limit is said in MiB only when that figure IS the limit: 1.5 MiB is 1,572,864 bytes, so a limit of 1,572,865 said as "1.5 MiB"
// would name a bound below the size the sentence says went past it. Any other limit is said in its bytes; the shipped limits (32 MiB
// for one record, 64 MiB together) are whole MiB and keep their words.
const MIB = 1024 * 1024;
const bytesWords = (n) => {
  const mib = Number((n / MIB).toFixed(2));
  return n >= MIB && mib * MIB === n ? `${mib} MiB` : `${grouped(n)} bytes`;
};
// A parser's reason, as the older reader showed it, kept to one short line: V8 quotes part of the text, which is the file's.
const MAX_REASON = 120;
const parserReason = (message) => {
  const line = String(message).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, '?');
  return line.length > MAX_REASON ? `${line.slice(0, MAX_REASON - 3)}...` : line;
};

// One sentence per bound a listing can go past (contract/page-ownership-names.js OVERFLOW_BOUNDS), with the folder and the number in
// force (the listing's `limits`, a hosted runtime's when it names none) - never a count it did not meet - and one next step; a store
// that names no bound gets the sentence that names none. The same words are printed by the preview and by the apply, which can refuse
// before any delete or at the completion scan after them, so none says what was deleted or sends the maker back to the preview. And
// none says to thin the folder: the bounds are counted before this app's records are told from others, `matches` counts every
// spelling of a record's name, and `bytes` is the records' total, so no one file is shown to be the stray, and a record set aside
// may be the only evidence a page is this app's. The `bytes` sentence speaks of files in the plural ("together", "the largest
// ones"), as the listing does not say how many files it summed. That holds while the total limit is not below the one-record limit,
// as in every shipped configuration (contract/page-ownership-names.js RECORD_LIMITS and the command line's LOCAL_RECORD_LIMITS: 32 MiB
// and 64 MiB): one file past the total is then past its own limit too, and is refused as that one file. Only a host handing a total
// below the one-record limit could have one file cross the total alone and still read the plural. A switch rather than a table of
// functions: the read inventory's walk (scripts/tests/teardown-plan-read-inventory.test.js) cannot place a call of a member whose
// name is computed.
const opening = (text) => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
function overflowWords(bound, l, where) {
  switch (bound) {
    case 'matches': return `${opening(where)} has more than ${grouped(l.matches)} names that look like page records; check that \`--workspace\` points to the workspace this app was built with.`;
    case 'scanned': return `${opening(where)} has more than ${grouped(l.scanned)} files and folders to check; when the workspace is idle, move only files or folders you know are unrelated to the build workspace out of it.`;
    case 'bytes': return `The page record files in ${where} together exceed ${bytesWords(l.listBytes)}; compare the largest ones with a backup of this workspace before changing any file.`;
    default: return null;
  }
}
const overflowed = (bound, limits, where) => refusal('PAGE_OWNERSHIP_OVERFLOW', overflowWords(bound, limits, where)
  || 'the page-ownership listing went past a bound of the records store, so which pages this app made is not known');

// Every valid record under the prefix, in name order, or a refusal. `view` is { list(prefix), read(name) }, each already checked by
// the records view (native-views.js): a list is { entries, complete: true } | { overflow: true, bound? } | { unreadable }, with the
// `limits` it was bounded by and, when the host named it, the records `folder`'s own name; a read is { bytes, version } | null |
// { unreadable }.
async function scanRecords(view) {
  const listed = await view.list(PREFIX);
  const limits = listed.limits || RECORD_LIMITS;
  const where = typeof listed.folder === 'string' ? `the workspace folder '${listed.folder}'` : 'the workspace folder';
  if (listed.overflow) throw overflowed(listed.bound, limits, where);
  if (listed.unreadable) {
    throw refusal('PAGE_OWNERSHIP_UNREADABLE', `the page-ownership records could not be listed (${listed.unreadable === 'denied'
      ? `access to ${where} was denied: check that this account may list and read it` : unreadableWhy(listed.unreadable, limits)})`);
  }
  const names = [];
  for (const entry of listed.entries) {
    const kind = receiptNameKind(entry.name);
    if (kind === 'record') {
      if (entry.problem !== undefined) throw unreadableRecord(entry.name, entry.problem, limits, 'not recognised');
      names.push(entry);
    } else if (kind === 'alias' && RECORD_FILE.test(entry.name.toLowerCase())) {
      // A name a file system may fold onto a record's need not be a second copy: it may BE the record, its spelling changed by a copy
      // or a volume. So it is never to be removed on sight, and renamed only to the name a backup shows it had.
      throw refusal('PAGE_OWNERSHIP_AMBIGUOUS', `The capitalisation of ${entry.name} differs from the name a build writes; check its original filename in a backup of this workspace before renaming it.`);
    } else if (kind === 'alias') {
      throw refusal('PAGE_OWNERSHIP_AMBIGUOUS', `The spelling of ${entry.name} can be read as a page record's name on another file system; check its original filename in a backup of this workspace before renaming it.`);
    }
    // Every other name - a host's 'unknown' among them - is no record's name under any spelling, and is ignored as the command line does.
  }
  names.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const records = [];
  for (const { name, version } of names) {
    const read = await view.read(name);
    if (read === null) continue;
    if (read.unreadable) throw unreadableRecord(name, read.unreadable, limits);
    if (read.version !== version) throw refusal('PAGE_OWNERSHIP_UNSTABLE', `${name} changed while it was read, so the page-ownership records are not one observation - re-run the teardown`);
    // The command line decodes with Node's 'utf8', which keeps a byte-order mark, and JSON.parse refuses one: so does this, saying so.
    // Bytes that are not UTF-8 are refused here, where Node put U+FFFD in their place (a decoding strengthening). Either, and text the
    // parser refuses, is said apart from a record whose JSON is fine but whose contents are not a record's.
    if (read.bytes.length >= 3 && read.bytes[0] === 0xef && read.bytes[1] === 0xbb && read.bytes[2] === 0xbf) throw notReadable(name, 'not valid JSON: it begins with a byte order mark');
    const text = decodeUtf8Fatal(read.bytes);
    if (text === null) throw notReadable(name, 'not valid UTF-8 text');
    let r;
    try {
      r = JSON.parse(text);
    } catch (error) {
      throw notReadable(name, `not valid JSON: ${parserReason(error && error.message)}`);
    }
    if (!validRecord(r) || recordName(r) !== name) throw notReadable(name, 'unsupported version or malformed contents/identity');
    records.push(r);
  }
  return records;
}

// This app's records in this environment, refused when they DISAGREE about a page: records naming one page id under more than one key
// that would corroborate different names for it. The preview (engine/teardown/page-preview.js, shared with the apply) decides a page
// by names, and where it takes them from depends on the order the records are handed over (the volume's, on the command line's apply):
//   - creation receipts: the page's key is the first receipt's, and the names that corroborate it are the spec's name for that key and
//     that receipt's name;
//   - pending creations: the names the page may hold are the sent names under the LAST key that names it.
// So when two keys give different names, the order decides whether the page is deleted, and a preview that answers in name order
// could show "kept" for a page the apply deletes; this refuses instead, naming the page and every record of that kind naming it. Keys
// that give the same names (a receipt left from before a key was renamed, say) decide the page the same way in any order and pass. A
// page the preview marks for deletion by a teardown record never disagrees, so it is exempt - but only a page the preview's OWN
// teardown records name: those of the ownership scan (engine/teardown/page-preview.js takes the teardown ids from it), not those of
// whichever scan is checking. The pending creations are read in a second listing, and a teardown record that appeared between the two
// (a build or a teardown writing while the plan reads) would otherwise exempt a page the preview does not mark, deciding it by the
// names of whichever key the order puts last. So the ownership scan exempts the pages its own teardown records name, and the pending
// scan only those in `binding.tornProof`, the ownership scan's, which the caller hands on; without it, none (fail closed: refuse
// rather than exempt by a record the preview never used). `pageNames` is the spec's name for each key (the plan's pageEntries,
// engine/teardown/plan.js); without it every key is taken to give names of its own.
function ofThisApp({ origin, appUniqueName, pageNames }, exemptOf) {
  const fingerprint = environmentFingerprint(origin);
  const app = String(appUniqueName || '').toLowerCase();
  return (records) => {
    const mine = records.filter((r) => r.environmentFingerprint === fingerprint && r.appUniqueName === app);
    return unambiguous(mine, pageNames, exemptOf(mine));
  };
}
function unambiguous(mine, pageNames, torn) {
  const strict = !(pageNames instanceof Map);
  const specNames = new Map(strict ? [] : pageNames);
  const specName = (key) => (strict ? `\u0000${key}` : specNames.get(key));
  const pagesSeen = new Map(); // kind and page id -> { pageId, files, signatures }
  const namesOf = new Map(); // kind, page id and key -> { at, names }
  for (const r of mine) {
    if (r.kind === 'teardown' || torn.has(r.pageId)) continue;
    const at = `${r.kind}\u0000${r.pageId}`;
    const slot = `${at}\u0000${r.key}`;
    if (!pagesSeen.has(at)) pagesSeen.set(at, { pageId: r.pageId, files: [], signatures: new Set() });
    pagesSeen.get(at).files.push(recordName(r));
    if (!namesOf.has(slot)) namesOf.set(slot, { at, names: new Set(r.kind === 'created' ? [specName(r.key)] : []) });
    namesOf.get(slot).names.add(r.name);
  }
  for (const { at, names } of namesOf.values()) pagesSeen.get(at).signatures.add(JSON.stringify([...names].filter((n) => typeof n === 'string').sort()));
  for (const { pageId, files, signatures } of pagesSeen.values()) {
    if (signatures.size > 1) {
      // Two steps. A build or a teardown writing while this reads can make a disagreement a retry settles: so first, the same command
      // again once nothing writes the workspace. A disagreement that stays (records from two builds, or two records one build left) ends
      // only when ONE of the files listed here remains, and the preview shows what it decides. Only the listed files: another record in the
      // folder may be the only proof of another page, and setting it aside lets that page outlive the teardown unnamed. Choosing by the
      // spec's name, a record's age or its place would decide the page by the very order this refuses; the preview runs the apply's own
      // check instead (page-preview.js resolvePageCandidates, shared with scripts/host/sdk-teardown.js): a page is deleted only when the
      // app's navigation names it, or when the record for its key corroborates its CURRENT name in the environment. That is what the preview
      // shows now, not a promise: a changed spec, workspace, environment or page name changes it, so the maker applies only after a preview
      // that succeeded and lists the page "would delete", and stops on one that failed or does not name the page. A page no listed file
      // proves is kept and said kept ("not proven to belong to this app"). The check trusts a record's contents, so a record is never
      // edited, and one whose origin is unclear is checked against the page in Power Apps first.
      throw refusal('PAGE_OWNERSHIP_AMBIGUOUS', `This app's records (${files.join(', ')}) disagree about which names identify page ${pageId}; run the same teardown command again when no build or other teardown is using this workspace. If it refuses again, move aside all but one of the listed files (keep them, unedited; touch no other file) and preview without --apply. Apply only after a successful preview lists the page as "would delete"; if it fails or omits the page, stop; if not proven, try another listed file. If none says "would delete", the apply leaves the page: remove it only if yours. Re-preview after any change; unsure where a record came from? Check the page in Power Apps first.`);
    }
  }
  return mine;
}
/**
 * This app's created and teardown records in this environment (a pending record is intent, not ownership: readPendingCreations).
 * @param {{ list: Function, read: Function }} view
 * @param {{ origin: string, appUniqueName: string }} binding
 * @returns {Promise<{ created: object[], teardown: object[] }>}
 */
async function readPageOwnership(view, binding) {
  const mine = ofThisApp(binding, (records) => new Set(records.filter((r) => r.kind === 'teardown').map((r) => r.pageId)));
  const state = { created: [], teardown: [] };
  for (const r of mine(await scanRecords(view))) {
    if (r.kind !== 'pending') state[r.kind].push(r);
  }
  return state;
}

/**
 * The creations this app started in this environment and never acknowledged: Map<key, [{ pageId, sent: [{ name, sourceSha256 }] }]>,
 * entries by page id and each `sent` by name then source hash - as the command line orders them.
 * @param {{ list: Function, read: Function }} view
 * @param {{ origin: string, appUniqueName: string, tornProof?: Set<string> }} binding  tornProof: the page ids the ownership scan's
 *   teardown records name (readPageOwnership's `teardown`), the only pages this scan exempts from the ambiguity check (see ofThisApp)
 */
async function readPendingCreations(view, binding) {
  const proof = binding.tornProof instanceof Set ? binding.tornProof : new Set();
  const mine = ofThisApp(binding, () => proof);
  const pending = new Map();
  for (const r of mine(await scanRecords(view))) {
    if (r.kind !== 'pending') continue;
    if (!pending.has(r.key)) pending.set(r.key, []);
    const entries = pending.get(r.key);
    let entry = entries.find((e) => e.pageId === r.pageId);
    if (!entry) { entry = { pageId: r.pageId, sent: [], ...(r.unvouched === true ? { unvouched: true } : {}) }; entries.push(entry); }
    entry.sent.push({ name: r.name, sourceSha256: r.sourceSha256 });
  }
  const byText = (x, y) => (x < y ? -1 : x > y ? 1 : 0);
  for (const entries of pending.values()) {
    entries.sort((a, b) => byText(a.pageId, b.pageId));
    for (const entry of entries) entry.sent.sort((a, b) => byText(`${a.name}\n${a.sourceSha256}`, `${b.name}\n${b.sourceSha256}`));
  }
  return pending;
}

module.exports = { PREFIX, RECORD_FILE, MAX_LISTED, environmentFingerprint, validRecord, recordName, readPageOwnership, readPendingCreations };
