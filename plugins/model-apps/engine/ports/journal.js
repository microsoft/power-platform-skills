'use strict';
// The journal port: where the engine keeps a record it must find again after a crash or a lost answer — the intent of
// a create before it is sent, the state of a publish. One record per scope (a string the caller chooses, e.g.
// `view:<id>`). Adapters: engine/journal/memory.js (not durable), engine/journal/row.js (a row with an ETag, the hosted
// shape), scripts/lib/journal-node-files.js (today's workspace files, byte for byte).
//
// A record's bytes are made by a codec the caller gives the adapter, so every adapter stores exactly the same text and
// enforces the same version and size rules. A revision is opaque: the adapter's ETag. Equal revisions mean equal
// records; the caller never computes one.
//
// Guarantees every adapter keeps (engine/tests/helpers/journal-contract.js checks them):
//   - begin is atomic: of two begins of one scope, one creates the record and the other is answered the record;
//   - replace and release are compare-and-set on the revision: a stale revision changes nothing and is answered the
//     current record;
//   - a write is durable before its promise resolves (an adapter that cannot promise that says `durable: false`), and
//     a read after it answers what it wrote;
//   - a record whose version the codec does not know is refused (JOURNAL_VERSION_UNKNOWN) — never read as empty and
//     never overwritten;
//   - a record larger than the codec allows is refused BEFORE anything is written (JOURNAL_CAPACITY), and the stored
//     record is unchanged;
//   - a record never expires by time: nothing but release or a replace removes or changes it, so `renew` only proves
//     the caller's revision is still current;
//   - a write that fails before it reached storage rejects with JOURNAL_WRITE_FAILED; one whose outcome is unknown
//     rejects with JOURNAL_WRITE_FAILED and `uncertain: true` — the caller must read before it acts on either;
//   - a journal that understands its records (the run record) refuses, with JOURNAL_RELEASE_REFUSED and nothing written,
//     a release or replace that would drop or rewrite evidence it keeps: a request that may still arrive, a person's
//     attestation, or a record it does not understand. One that does not read its records (files, memory) cannot judge
//     them, and its caller keeps that rule.

/**
 * @typedef {{ revision: string, value: unknown }} JournalRecord
 * @typedef {{
 *   maxBytes: number,
 *   encode(scope: string, value: unknown): string | null,   // null: the value is empty, and the record is removed
 *   decode(scope: string, text: string): unknown,           // throws JOURNAL_VERSION_UNKNOWN for a version it does not know
 * }} JournalCodec
 * @typedef {{
 *   durable: boolean,
 *   begin(scope: string, initial: unknown): Promise<{ acquired: boolean, record: JournalRecord }>,
 *   read(scope: string): Promise<JournalRecord | null>,
 *   replace(scope: string, expectedRevision: string, next: unknown): Promise<{ ok: true, revision: string | null } | { ok: false, current: JournalRecord | null }>,
 *   renew(scope: string, revision: string): Promise<{ ok: boolean, current: JournalRecord | null }>,
 *   release(scope: string, expectedRevision: string): Promise<{ ok: boolean, current: JournalRecord | null }>,
 *   mayDispatch(scope: string): Promise<void>,
 * }} Journal
 *
 * `mayDispatch(scope)` is asked immediately before EVERY request that changes the environment, after the intent of that
 * request is durable. It resolves when the holder of this journal may still send for `scope`, and rejects (with the
 * adapter's typed error) when it may not — for the run record, when a newer process of the run took it over, or when
 * the run must first settle what it inherited, or when the send conflicts with a request the record says may still
 * arrive (engine/journal/dispatch-gate.js). It narrows the window in which a holder that lost its authority can
 * still send to the time between this check and the send. It cannot recall a request already on the wire: losing
 * authority stops NEW sends only, and a request sent before it may still arrive. A journal with no notion of a holder
 * (one workspace's files, memory) always resolves.
 */

const JOURNAL_VERSION_UNKNOWN = 'JOURNAL_VERSION_UNKNOWN';
const JOURNAL_CAPACITY = 'JOURNAL_CAPACITY';
const JOURNAL_NOT_DURABLE = 'JOURNAL_NOT_DURABLE';
const JOURNAL_WRITE_FAILED = 'JOURNAL_WRITE_FAILED';
const JOURNAL_RELEASE_REFUSED = 'JOURNAL_RELEASE_REFUSED';

function journalError(code, message, extra = {}) {
  return Object.assign(new Error(message), { code }, extra);
}

/** The UTF-8 byte length of `text`, without Buffer or TextEncoder (a bare V8 host has neither). */
function utf8Length(text) {
  let n = 0;
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < text.length) { n += 4; i += 1; } else n += 3;
  }
  return n;
}

/** Encode `value` and refuse it before any write when it does not fit. Answers the text, or null for an empty value. */
function encodeWithin(codec, scope, value) {
  const text = codec.encode(scope, value);
  if (text !== null && utf8Length(text) > codec.maxBytes) {
    throw journalError(JOURNAL_CAPACITY, `the record of ${scope} would be ${utf8Length(text)} bytes, more than the ${codec.maxBytes} its kind allows; nothing was written`);
  }
  return text;
}

function assertCodec(codec) {
  if (!codec || typeof codec.encode !== 'function' || typeof codec.decode !== 'function' || !(codec.maxBytes > 0)) {
    throw new TypeError('a journal needs a codec with encode, decode and maxBytes');
  }
  return codec;
}

module.exports = { JOURNAL_VERSION_UNKNOWN, JOURNAL_CAPACITY, JOURNAL_NOT_DURABLE, JOURNAL_WRITE_FAILED, JOURNAL_RELEASE_REFUSED, journalError, utf8Length, encodeWithin, assertCodec };
