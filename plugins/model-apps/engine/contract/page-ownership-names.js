'use strict';
// The names of the page-ownership records a build keeps in its workspace (scripts/host/page-ownership-records.js writes them; the
// engine's reader is features/pages/ownership-records.js): the one prefix they share, the grammar of a record's name, and the most
// names one listing of the prefix may answer. The engine's read-only records view (native-views.js) admits exactly these names.
//   page-ownership.<created|teardown|pending>.<64 lower-case hex>.json

const PREFIX = 'page-ownership.';
const RECORD_FILE = /^page-ownership\.(created|teardown|pending)\.[0-9a-f]{64}\.json$/;
// The most names one listing of the prefix may answer (the store's own bound is the authority; this is the view's).
const MAX_LISTED = 256;
// The bounds of a records listing on a HOSTED runtime, which shares memory and time with other runs: names under the prefix, names in
// the folder enumerated, bytes one record may be, bytes of records one listing reads. A host composition may supply its own for its
// profile (native-views.js `recordLimits`, local only: the command line, whose older reader had no bound at all, supplies far higher
// counts), and the reader words a refusal with the number that was in force.
const RECORD_LIMITS = Object.freeze({ matches: MAX_LISTED, scanned: 4096, recordBytes: 32 * 1024 * 1024, listBytes: 64 * 1024 * 1024 });
// The bounds a listing of the prefix may say it went past (`{ overflow: true, bound }`): too many names under the prefix, too many
// names in the folder to enumerate, or too many bytes of records to read in one listing. The view takes exactly these, and the reader
// says each in its own words; a store that names none overflows as a plain `{ overflow: true }`.
const OVERFLOW_BOUNDS = Object.freeze(['matches', 'scanned', 'bytes']);

// THE ONE NAME CLASSIFIER, used by the Node host's listing (scripts/host/node/records-names.js receiptEntry) and by the engine's
// reader (features/pages/ownership-records.js) alike, so the two layers can never disagree on what may be a record.
//
// No portable rule says which names one volume treats as the same file: NTFS compares upper-cased, APFS and HFS+ compare normalized
// forms and HFS+ also skips ignorable code points such as U+200C when it compares, and Windows strips dots and spaces from the end of a
// name. So the rule here is deliberately COARSER than any of them, never finer: a name is reduced to its `skeleton` -
//   1. Unicode NFKD, the compatibility decomposition (https://unicode.org/reports/tr15/): a full-width letter, the long s '\u017f', the
//      Kelvin sign become their ASCII letter, and an accented letter becomes its base letter followed by its combining mark;
//   2. every NON-ASCII code point is dropped: which ignorable, invisible or compatibility characters a volume folds away differs
//      from one file system to the next, so dropping them all is the conservative answer. Every ASCII character is KEPT, its
//      punctuation too: no supported file system equates two names that differ in ASCII punctuation, so an editor's 'x.json~' or a
//      copy's 'x (1).json' is another file everywhere, and must stay ignored as the command line ignores it;
//   3. ASCII lower-case;
//   4. dots and spaces at the end stripped.
// A name's CANDIDATES are the skeletons of the name, of its upper case and of its lower case: a volume comparing upper-cased names
// folds a dotless '\u0131' onto 'I', though the '\u0131' itself has no ASCII form. Every canonical record name is its own skeleton. A name that
// is NOT exactly canonical but one of whose candidates has the record grammar may be a record's file on some volume: it is an ALIAS,
// and the observation that met it is refused, never read past. Any other name (a user's 'page-ownership.backup.json', a staging
// '.json.tmp' file, a backup) cannot be any record's file on any volume this coarse rule covers: it is OTHER, and ignored. Erring
// coarse costs only a refused preview for a strange file name.
const NON_ASCII = /[^\x00-\x7f]/gu;
function skeleton(name) {
  if (typeof name !== 'string') throw new TypeError('a page-ownership name is text');
  return name.normalize('NFKD').replace(NON_ASCII, '').replace(/[A-Z]+/g, (s) => s.toLowerCase()).replace(/[. ]+$/, '');
}
const candidates = (name) => [skeleton(name), skeleton(name.toUpperCase()), skeleton(name.toLowerCase())];
/** 'record' (exactly a record's name), 'alias' (another spelling a volume may fold onto one) or 'other' (no record's name anywhere). */
function receiptNameKind(name) {
  if (typeof name === 'string' && RECORD_FILE.test(name)) return 'record';
  return candidates(name).some((c) => RECORD_FILE.test(c)) ? 'alias' : 'other';
}
/** Whether a name that is not exactly a record's may still be under `prefix` on some volume: one of its candidates starts with the prefix's skeleton. */
const underPrefix = (name, prefix) => candidates(name).some((c) => c.startsWith(skeleton(prefix)));
module.exports = { PREFIX, RECORD_FILE, MAX_LISTED, RECORD_LIMITS, OVERFLOW_BOUNDS, skeleton, receiptNameKind, underPrefix };
