'use strict';
// How the Node records adapter (./records.js) spells a LOGICAL record name as a file name in its one workspace folder, and back.
// ./records.js is its only caller, so it runs where that adapter does: the teardown's reads of a workspace (./records-reader.js).
//
// Logical names keep their separators ('receipt/a/1'); the folder is flat, so '/' is spelled '~'. The mapping is a function of
// the name alone, the same on every platform, and maps every name today's scripts write (apply-snapshot.json, the
// configuration state, its quarantine files, the distrust markers, '<kind>.<sha256>.json') to ITSELF, so the adapter and
// today's modules name one file for one record. Per UTF-8 byte of the name:
//   [a-z0-9._-]   kept;
//   '/'           '~' — except before an ASCII digit, where it is '%2F' (below);
//   anything else '%XX', upper-case hex: upper-case letters, '~', '%', spaces, every non-ASCII byte.
// Then, on the result: a trailing '.' is '%2E' (Windows strips it); the '.' of a final '.lock', '.reclaim' or '.tmp' is '%2E'
// (those suffixes are the lock, claim and staging files beside a record: a record never ends with one); and a name the Windows
// volume answers as a device ('con', 'nul.json', 'com1', …) has its first character spelled '%XX'.
//
// WHY THERE ARE NO ALIASES — no two logical names are one file on any volume the adapter supports:
//   - case: a physical name holds no upper-case letter except a hex digit right after '%', and a hex digit is always upper-case,
//     so two physical names that differ only in case would need '%' at the same place in both, followed by 'A' in one and 'a'
//     in the other — and 'a' is never a hex digit here. A case-folding volume (NTFS, APFS by default) therefore sees distinct
//     names as distinct;
//   - Unicode normalization (APFS, HFS+): a physical name is ASCII;
//   - Windows: no trailing dot or space, no reserved character, no device name, no stream (':' is encoded), and no 8.3 short
//     name: a generated short name always holds '~' followed by a digit, and a physical name never does (a literal '~' is
//     '%7E', and a '/' before a digit is '%2F');
//   - the staging files: no physical record name ends with a lock, claim or staging suffix, so `<record>.lock` is never another
//     record and a listing can leave every such name out.
// The test (scripts/tests/host-node-records.test.js) checks the round trip and these properties over generated names.
//
// A physical name is at most MAX_PHYSICAL characters, so the longest staging name beside it (today's writeFileAtomic adds
// '.<pid>.<ms>.<random>.tmp', about 37 characters, and a lock's claim '.lock.reclaim') stays under the 255 a component may have
// on NTFS, ext4 and APFS. A name that is longer, holds an unpaired surrogate or a NUL is refused (physicalOf answers null).

const { WIN_DEVICE } = require('./source-names.js');
const { PREFIX: RECEIPT_PREFIX, receiptNameKind, underPrefix } = require('../../../engine/contract/page-ownership-names.js');

const MAX_PHYSICAL = 200;
const STAGED = /\.(lock|reclaim|tmp)$/;
const isKept = (byte) => (byte >= 0x61 && byte <= 0x7a) || (byte >= 0x30 && byte <= 0x39) || byte === 0x2e || byte === 0x5f || byte === 0x2d;
const isDigit = (byte) => byte >= 0x30 && byte <= 0x39;
const hex = (byte) => `%${byte.toString(16).toUpperCase().padStart(2, '0')}`;
// `ignoreBOM`: a name may begin with U+FEFF, which is part of it.
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

/**
 * The file name of the logical record `name`, or null when the name cannot be one (empty, an unpaired surrogate, a NUL, or too
 * long once spelled).
 * @param {unknown} name
 * @returns {string | null}
 */
function physicalOf(name) {
  if (typeof name !== 'string' || name.length === 0 || !name.isWellFormed() || name.includes('\0')) return null;
  const bytes = Buffer.from(name, 'utf8');
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    const byte = bytes[i];
    if (byte === 0x2f) out += i + 1 < bytes.length && isDigit(bytes[i + 1]) ? '%2F' : '~';
    else out += isKept(byte) ? String.fromCharCode(byte) : hex(byte);
  }
  if (out.endsWith('.')) out = `${out.slice(0, -1)}%2E`;
  const staged = STAGED.exec(out);
  if (staged) out = `${out.slice(0, staged.index)}%2E${out.slice(staged.index + 1)}`;
  if (WIN_DEVICE.test(out)) out = `${hex(out.charCodeAt(0))}${out.slice(1)}`;
  return out.length <= MAX_PHYSICAL ? out : null;
}

/**
 * The logical name a file name in the folder spells, or null when it spells none — a file of another program, or a spelling
 * physicalOf would not give (an alias the adapter never writes is never read as a record).
 * @param {string} physical
 * @returns {string | null}
 */
function logicalOf(physical) {
  if (typeof physical !== 'string' || physical.length === 0 || physical.length > MAX_PHYSICAL) return null;
  const bytes = [];
  for (let i = 0; i < physical.length; i += 1) {
    const ch = physical.charCodeAt(i);
    if (ch === 0x7e) bytes.push(0x2f);
    else if (ch === 0x25) {
      const pair = physical.slice(i + 1, i + 3);
      if (!/^[0-9A-F]{2}$/.test(pair)) return null;
      bytes.push(parseInt(pair, 16));
      i += 2;
    } else if (ch < 0x80 && isKept(ch)) bytes.push(ch);
    else return null;
  }
  let name;
  try { name = decoder.decode(Uint8Array.from(bytes)); } catch { return null; }
  return physicalOf(name) === physical ? name : null;
}

/** Whether a file name in the folder is a lock, a reclaim claim or a staging file — never a record, and never listed. */
const isStaged = (physical) => STAGED.test(physical);

// What one folder entry `raw` (its name as text) is to a listing of `prefix`: { physical, name } a record under the prefix,
// { physical, name: raw, unknown: true } a name that may be one on a folding volume, or null (not listed, and charged to no bound but
// the folder's scan).
//   recordEntry   any namespace: the adapter's own spelling, and mayAlias below for what may fold onto it;
//   receiptEntry  the page-ownership receipts only (every listing of ./records-reader.js, a full store's of the receipt prefix): the ONE
//                 classifier the engine's reader also uses (engine/contract/page-ownership-names.js). A receipt's canonical name is its
//                 own physical spelling; a name that may be one under another spelling is listed as unknown (the engine refuses it);
//                 every other name — a backup, a staging file, another program's file — is not listed, so it consumes neither the
//                 match bound nor the bytes bound.
function recordEntry(raw, prefix) {
  if (isStaged(raw)) return null;
  const name = logicalOf(raw);
  if (name !== null) return name.startsWith(prefix) ? { physical: raw, name } : null;
  return mayAlias(raw, prefix) ? { physical: raw, name: raw, unknown: true } : null;
}
function receiptEntry(raw, prefix) {
  const kind = receiptNameKind(raw);
  // A canonical receipt name is always its own spelling; were it ever not, it is listed as unknown (refused), never hidden.
  if (kind === 'record') return raw.startsWith(prefix) ? { physical: raw, name: raw, ...(logicalOf(raw) === raw ? {} : { unknown: true }) } : null;
  return kind === 'alias' && underPrefix(raw, prefix) ? { physical: raw, name: raw, unknown: true } : null;
}
// The classifier a listing of `prefix` takes: receiptEntry for the receipt family (every listing, with `receiptsOnly`, the read-only
// port's; a full store's listings of the receipt prefix), so the two Node ports the teardown preview admits refuse and ignore the
// same names; recordEntry, unchanged, for every other family a full store lists.
const entryClassifier = (receiptsOnly) => (raw, prefix) => (receiptsOnly || prefix.startsWith(RECEIPT_PREFIX) ? receiptEntry : recordEntry)(raw, prefix);

/**
 * Whether a file name that is NOT a physical name (logicalOf answers null) may still be the file of a record under the logical
 * `prefix` on a volume that folds names — another program's 'Receipt~A' is the file 'receipt~a' on NTFS. Compared upper-cased,
 * as NTFS compares (JavaScript's upper case folds a little more, 'ſ' to 'S', which errs toward reporting); a final '/' of the
 * prefix may be spelled '~' or '%2F', since what follows it decides.
 * @param {string} raw the entry's name as text
 * @param {string} prefix
 */
function mayAlias(raw, prefix) {
  const bytes = Buffer.from(prefix, 'utf8');
  let stem = '';
  for (let i = 0; i < bytes.length - (prefix.endsWith('/') ? 1 : 0); i += 1) {
    const byte = bytes[i];
    if (byte === 0x2f) stem += isDigit(bytes[i + 1]) ? '%2F' : '~';
    else stem += isKept(byte) ? String.fromCharCode(byte) : hex(byte);
  }
  const stems = prefix.endsWith('/') ? [`${stem}~`, `${stem}%2F`] : [stem];
  const folded = raw.toUpperCase();
  return stems.some((s) => folded.startsWith(s.toUpperCase()));
}

module.exports = { MAX_PHYSICAL, physicalOf, logicalOf, isStaged, mayAlias, recordEntry, receiptEntry, entryClassifier };
