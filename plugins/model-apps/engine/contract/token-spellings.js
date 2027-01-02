'use strict';
// The spellings of an access token a text may hold besides the token itself - base64 of it at each alignment, percent-encoded, HTML
// escaped - for the redaction rule of host/output-redaction.js (contract/output-redaction.js reads a text for each of them). Split from
// that rule as its own responsibility; like it, nothing of Node: UTF-8 and base64 come from engine/support, which give Buffer's exact bytes.
// Also how an Authorization header is spelled (AUTH_HEADER and what follows it).
// And how a text spells ONE escape, whole (readEscape) or cut between two writes (unfinishedEscape, readOver).
const { MIN_TOKEN_PART_LENGTH, needlesOf, drawn } = require('../support/token-scrub.js');
// The UTF-8 encoder loads at the first spelling, not with this module: the shape rule (contract/token-shapes.js) requires this module, an
// operation's descriptor quotes a diagnostic through that rule, and creating the engine must load no module of an operation's
// implementation, which engine/support/utf8.js is (scripts/tests/engine-lazy-operations.test.js). The require stays a literal.
const encodeUtf8 = (text) => require('../support/utf8.js').encodeUtf8(text);
const { encodeBase64 } = require('../support/base64.js');

// What is kept as a token: the floor of the Dataverse client's own scrubbing. A shorter value is a test's, and would be taken out of ordinary words.
const MIN_TOKEN_LENGTH = 16;

// The characters a percent-encoded text leaves as they are: the unreserved ones of https://www.rfc-editor.org/rfc/rfc3986#section-2.3 (`A-Z a-z 0-9 - . _ ~`). `encodeURIComponent` also leaves `! ' ( ) *` - none of
// which a base64 or base64url token holds, so the two agree on every token a service issues.
const unreserved = (byte) => (byte >= 0x41 && byte <= 0x5a) || (byte >= 0x61 && byte <= 0x7a) || (byte >= 0x30 && byte <= 0x39) || byte === 0x2d || byte === 0x2e || byte === 0x5f || byte === 0x7e;

// `bytes` with `offset` zero bytes before them - Buffer.concat([Buffer.alloc(offset), bytes]), which this rule read before it was split
// from its Node binding: base64 of the result puts the needle's bits at each of the three alignments a longer value can give them.
function behind(offset, bytes) {
  const out = new Uint8Array(offset + bytes.length);
  out.set(bytes, offset);
  return out;
}

// `text` percent-encoded (https://www.rfc-editor.org/rfc/rfc3986#section-2.1): every UTF-8 byte that is not unreserved as `%` and two hex digits - upper case, which the RFC asks for, or lower case, which some encoders
// write (`%2b`). A standard-base64 token in a query string: `abc+def/ghi=` -> `abc%2Bdef%2Fghi%3D`.
function percentSpelling(text, upper) {
  let out = '';
  for (const byte of encodeUtf8(text)) {
    if (unreserved(byte)) out += String.fromCharCode(byte);
    else out += `%${(upper ? byte.toString(16).toUpperCase() : byte.toString(16)).padStart(2, '0')}`;
  }
  return out;
}

// The characters HTML text and attribute values spell as entities (https://html.spec.whatwg.org/multipage/parsing.html#escapingString, and `'` for an attribute in single quotes), as an HTML error page quotes a value.
const HTML_ENTITIES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

/**
 * The other spellings of `token` that are taken out of what the process writes, each an exact needle read as any needle is (with folds and escapes in it):
 *   - the base64, standard and URL-safe (https://www.rfc-editor.org/rfc/rfc4648#section-4 and #section-5), of the token AND of each of its parts of 24 characters or more (needlesOf) - a diagnostic can encode the one
 *     part it complains about as well as the whole header - as each is spelled INSIDE a longer value: base64 spells three bytes as four characters of six bits, so a needle's first byte can stand at any of three
 *     places in a group and each place spells it differently. Of each, only the characters made of the needle's own bits - a character that also holds bits of the byte before or after it changes with that byte,
 *     so it is left out at either end: a complete encoding of a part keeps that character and its padding (`<token>Q==`), and so does one of the token;
 *   - its percent-encoded spelling (upper- and lower-case hex) and its HTML spelling, and those of each of its parts of 24 characters or more - only where they differ from it: a JWT is base64url and dots, which
 *     neither changes, so a JWT has base64 spellings only.
 * Each is kept only when it is MIN_TOKEN_PART_LENGTH characters or more - the length of the SPELLING, so that a token of 18 characters keeps the 24 characters of its first alignment; a part shorter than 24 characters
 * is no needle and so has no spelling - and a spelling that is already a needle of the token, or another needle's spelling, is not repeated. The longest first. needlesOf is not changed by any of it: the Dataverse
 * client scrubs the answers it fails with by that list alone (host/sdk-http-client.js).
 * @param {string} token
 * @returns {string[]}
 */
function spellingsOf(token) {
  if (typeof token !== 'string' || token === '') return [];
  const plain = needlesOf(token);
  const spellings = new Set();
  const keep = (spelled) => {
    if (spelled.length >= MIN_TOKEN_PART_LENGTH && !plain.includes(spelled)) spellings.add(spelled);
  };
  for (const needle of plain) {
    const bytes = encodeUtf8(needle);
    for (let offset = 0; offset < 3; offset += 1) {
      // With `offset` bytes before the needle, its bits are bits [8 * offset, 8 * (offset + n)) of the value, and character i holds bits [6i, 6i + 6): the characters from ceil(8 * offset / 6) to floor(8 * (offset + n) / 6)
      // hold the needle's bits and nothing else.
      const standard = encodeBase64(behind(offset, bytes)).slice(Math.ceil((4 * offset) / 3), Math.floor((4 * (offset + bytes.length)) / 3));
      keep(standard);
      keep(standard.replace(/\+/g, '-').replace(/\//g, '_'));
    }
  }
  for (const needle of plain) {
    keep(percentSpelling(needle, true));
    keep(percentSpelling(needle, false));
    keep(needle.replace(/[&<>"']/g, (char) => HTML_ENTITIES[char]));
  }
  return [...spellings].sort((a, b) => b.length - a.length);
}

// ---- An escape in a text --------------------------------------------------------------------------------------------------------------------------------------------------------------------------

// White space as a regular expression's `\s` reads it: a fold can be made of any of it, and the plugin's own tests normalize a text with that class.
function isSpace(unit) {
  return unit === 0x20 || (unit >= 0x09 && unit <= 0x0d) || unit === 0xa0 || unit === 0x1680 || (unit >= 0x2000 && unit <= 0x200a)
    || unit === 0x2028 || unit === 0x2029 || unit === 0x202f || unit === 0x205f || unit === 0x3000 || unit === 0xfeff;
}

const hexValue = (unit) => (unit >= 0x30 && unit <= 0x39 ? unit - 0x30 : unit >= 0x41 && unit <= 0x46 ? unit - 0x37 : unit >= 0x61 && unit <= 0x66 ? unit - 0x57 : -1);

// What the reader makes of one item: -1 nothing (a fold), a character's code, or DUAL - an escape that is read two ways, because nothing in a text says whether its backslash is an escape or a literal backslash: as the
// escape (`out[PRIMARY]`: the character it stands for, or -1 for one that is white space or a control character) and as the letters after the backslashes (`out[LITERAL_FROM]` up to the item's end: `n`, `u0073`, `x41`).
// A register the caller made once and not part of a result: this runs for every character of a text that may be megabytes long, and an object for each would be most of its cost.
const DUAL = -2;
const WIDTH = 0;
const PRIMARY = 1;
const LITERAL_FROM = 2;
const register = () => new Int32Array(3);

// The item at `at` that begins with a backslash. A RUN of backslashes and what follows it is ONE item, whatever the run's length (JSON inside JSON doubles every backslash), and it is always read whole, so that a match
// never leaves half of an escape behind:
//   `\u0073` `\\u0073` (either case of hex)     -> 's', or the letters `u0073`               width of the run + 5   (a white space it spells is nothing)
//   `\x73` (how util.inspect escapes a control)  -> 's', or the letters `x73`                 width of the run + 3
//   `\/`                                         -> '/'                                       width of the run + 1
//   `\n` `\r` `\t` `\f` `\b` `\v`                -> nothing (a line break, a control), or the letter itself   width of the run + 1
//   any other backslash run, before anything else or at the end of the text - a STRAY backslash between two characters of a token: nothing, a fold, width of the run (what follows is read on its own)
// https://www.rfc-editor.org/rfc/rfc8259#section-7 lists the escapes of a JSON string; util.inspect adds `\x..` and `\v` for a JavaScript string. A run read as one item (and not one backslash at a time) is what keeps a
// long run of backslashes from being read again at each of them: the reader stays linear.
function readEscape(text, at, out) {
  let end = at + 1;
  while (text.charCodeAt(end) === 0x5c) end += 1;
  const run = end - at;
  const letter = text.charCodeAt(end);
  const digits = letter === 0x75 ? 4 : letter === 0x78 ? 2 : 0;
  if (digits > 0) {
    let decoded = 0;
    for (let i = 1; i <= digits && decoded >= 0; i += 1) {
      const value = hexValue(text.charCodeAt(end + i));
      decoded = value < 0 ? -1 : (decoded << 4) | value;
    }
    if (decoded >= 0) {
      out[WIDTH] = run + 1 + digits;
      out[PRIMARY] = isSpace(decoded) ? -1 : decoded;
      out[LITERAL_FROM] = end;
      return DUAL;
    }
  } else if (letter === 0x2f) {
    out[WIDTH] = run + 1;
    return 0x2f;
  } else if (letter === 0x6e || letter === 0x72 || letter === 0x74 || letter === 0x66 || letter === 0x62 || letter === 0x76) {
    out[WIDTH] = run + 1;
    out[PRIMARY] = -1;
    out[LITERAL_FROM] = end;
    return DUAL;
  }
  out[WIDTH] = run;
  return -1;
}

// ---- An escape cut between two writes ----------------------------------------------------------------------------------------------------------------------------------------------------------------

// Where an escape that a write ENDS inside begins - a run of backslashes at its end, or such a run and `u` with fewer than four hex digits after it, or `x` with fewer than two (readEscape's items, cut short) - or
// `length` when it ends on no such thing. `unitAt(i)` is unit i of the write (a character, or a byte: an escape is ASCII either way), read from `from` on. The edges of a write stop there, and the guard on a stream
// remembers it, so that the piece of a token before it and the one after it are each taken out and the escape is never cut in two: `{"error":"...\` and `/..."}` - a JSON `\/` written in two pieces - stay `\` and `/`.
function unfinishedEscape(unitAt, from, length) {
  const runStart = (at) => {
    let start = at;
    while (start - 1 >= from && unitAt(start - 1) === 0x5c) start -= 1;
    return start;
  };
  let digitsFrom = length;
  while (digitsFrom > from && digitsFrom > length - 3 && hexValue(unitAt(digitsFrom - 1)) >= 0) digitsFrom -= 1;
  for (let letterAt = digitsFrom - 1; letterAt < length; letterAt += 1) {
    if (letterAt - 1 < from) continue;
    const letter = unitAt(letterAt);
    const digits = length - letterAt - 1;
    if (((letter === 0x75 && digits <= 3) || (letter === 0x78 && digits <= 1)) && unitAt(letterAt - 1) === 0x5c) return runStart(letterAt - 1);
  }
  if (length - 1 >= from && unitAt(length - 1) === 0x5c) return runStart(length - 1);
  return length;
}

// The escape a write ended inside, kept as the stream's only memory of it: its run of backslashes - one for an odd run and two for an even one, the one thing about its length that says how it is read
// (finishEscape) - and what followed it, at most `\u` and three digits.
function openEscapeOf(unitAt, start, length) {
  let at = start;
  while (at < length && unitAt(at) === 0x5c) at += 1;
  let open = (at - start) % 2 === 1 ? '\\' : '\\\\';
  for (let i = at; i < length; i += 1) open += String.fromCharCode(unitAt(i));
  return open;
}

// How many units at the start of a write finish the escape the last write ended inside (`open`), and the escape still open after it when the write ends inside it too. `head` is the write's first units as a string
// (latin1 for bytes), as many as can belong to the escape: its leading backslashes and six more.
//
// Those units can also be text of their own, and nothing says which: `\\` and `nQx7...` are a JSON `\\` and a token that begins with `n`, or - in JSON inside JSON - one line break and what follows it. So the start of the
// write is read BOTH ways and what either finds is taken out (`again`: `at`, where the second reading begins - after the backslashes - and `keep`, before which it takes nothing out). After an EVEN run the backslashes
// are whole without the units, so all of what the second reading finds goes; after an ODD one the last backslash needs them (`\` and `/`, `\u0` and `073`), so they stay and what was found goes from there on.
function finishEscape(open, head, wholeLength) {
  const joined = open + head;
  if (head.length === wholeLength && unfinishedEscape((i) => joined.charCodeAt(i), 0, joined.length) === 0) return { from: wholeLength, open: openEscapeOf((i) => joined.charCodeAt(i), 0, joined.length), again: null };
  const out = register();
  readEscape(joined, 0, out);
  let run = 0;
  while (joined.charCodeAt(run) === 0x5c) run += 1;
  const from = Math.min(wholeLength, Math.max(0, out[WIDTH] - open.length));
  const at = Math.max(0, run - open.length);
  return { from, open: null, again: at < from ? { at, keep: run % 2 === 0 ? at : from } : null };
}

/**
 * How a write is read when the last one ended inside the escape `open` (or null): `from`, where the escape is finished, `again`, the second reading of its start (finishEscape) or null, and `open`, the escape this write
 * ends inside, or null. `unitAt(i)` is unit i of the write: a character, or a byte.
 * @param {string | null} open
 * @param {(i: number) => number} unitAt
 * @param {number} length
 * @returns {{ from: number, again: { at: number, keep: number } | null, open: string | null }}
 */
function readOver(open, unitAt, length) {
  let read = { from: 0, again: null, open: null };
  if (open !== null) {
    let end = 0;
    while (end < length && unitAt(end) === 0x5c) end += 1;
    let head = '';
    for (let i = 0; i < Math.min(length, end + 6); i += 1) head += String.fromCharCode(unitAt(i));
    read = finishEscape(open, head, length);
  }
  if (read.open === null) {
    const start = unfinishedEscape(unitAt, read.from, length);
    if (start < length) read.open = openEscapeOf(unitAt, start, length);
  }
  return read;
}

// ---- How an Authorization header is spelled: the parts of the pattern contract/token-shapes.js reads one by. Plain strings; nothing is read here. ----
// A case-insensitive spelling of `word` without the `i` flag, which would also make `eyJ` match `eyj` (Node 20 has no inline `(?i:...)`).
const ci = (word) => word.replace(/[A-Za-z]/g, (c) => `[${c.toUpperCase()}${c.toLowerCase()}]`);
// After one of these any value is masked. After every other scheme, and in `Proxy-Authorization`, only a drawn one.
const SCHEMES = ['Bearer', 'Basic', 'Negotiate', 'NTLM', 'PoP', 'SharedAccessSignature', 'SharedKey'].map(ci).join('|');
const AUTH_GAP = String.raw`[ \t]+["']?(?!\$\{)`;
const AUTH_VALUE = '[A-Za-z0-9._~/%-][A-Za-z0-9._~+/%&=-]*';
// Azure Storage puts `SharedKey account:<signature ending in =>` in the header. Its HMAC-SHA256 is 32 bytes, not a short word or the `/` in `account:/* note */`.
// https://learn.microsoft.com/rest/api/storageservices/authorize-with-shared-key
// Canonical Base64 uses 43 characters plus one `=` here, with the low two bits of the final character zero (https://www.rfc-editor.org/rfc/rfc4648#section-3.5).
// Do not take just the first part of a longer or otherwise differently spelled run.
const SHARED_KEY_SIGNATURE = String.raw`[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=(?![A-Za-z0-9+/=_~%-]|\.+[A-Za-z0-9])`;
// What else the header says, beside a scheme of SCHEMES and its value. Read in a service's words only (`quotes`): in what a caller parses or copies it can be a name (`Authorization: EUWest1ToUSEast2`).
//   - a mark a service put over a part of it, and the rest: `Bearer <token>q7Rt2...`, `SharedKey <token>:q7Rt2...`, `Basic ***q7Rt2...` (AUTH_MARK);
//   - a list of parameters, whatever the scheme (https://www.rfc-editor.org/rfc/rfc9110#section-11.4): `Digest username="maker", response="6629fae4..."` - two or more, whole;
//   - after any other scheme, or none, a drawn value (support/url-query.js drawn): `Contoso q7Rt2LmZ9w`. `Authorization: Pending review` and `Authorization: Read, Write on contoso_item2` are words.
// A word that goes on as a sentence does, or ends one, is no value: `Authorization: Basic is not supported`, `Authorization: Kerberos required`.
const AUTH_HEADER = `(?:${ci('Proxy-')})?${ci('Authorization')}`;
const MIXED = String.raw`(?=[A-Za-z0-9+/]{0,1024}[0-9])(?=[A-Za-z0-9+/]{0,1024}[A-Z])(?=[A-Za-z0-9+/]{0,1024}[a-z])`;
const AUTH_MARK = String.raw`(?:(?:<[a-z-]{2,16}>|\*{2,64}):?${MIXED})`;
const AUTH_PROSE = String.raw`(?!(?:is|are|was|were|auth|authentication|authorization|schemes?|headers?|tokens?|required|not|and|or|with|for|must|needs|only)[ \t]+[A-Za-z]|(?:required|missing|expected|expired|invalid|denied|refused|rejected|failed|disabled|unsupported)(?![A-Za-z0-9._~+/%&=-]))`;
const AUTH_WORD = String.raw`[A-Za-z][A-Za-z0-9-]{0,31}[ \t]+`;
// In a write to stderr, which may be serialised JSON, a quote of the text is known by what follows it: after the quote that ends a JSON string stands `,`, `:`, `}`, `]`, white space or nothing.
const AUTH_PARAM = (stream) => String.raw`[A-Za-z][A-Za-z0-9-]{0,31}[ \t]{0,4}=[ \t]{0,4}(?:"${stream ? '(?=[A-Za-z0-9+/._-])' : ''}[^"\\\x00-\x1f]{0,1024}"|[^\s"',;<>\\\x00-\x1f]{1,1024})`;
const AUTH_PARAMS = (stream) => `(?:${AUTH_PARAM(stream)}(?:[ \\t]*,[ \\t]*${AUTH_PARAM(stream)}){1,31})`;
const AUTH_DRAWN = '[A-Za-z0-9+/._~:=-]{8,1024}';
// A signature that is not written out to the length above (`SharedKey account:q7Rt2LmZ9w`).
const SHORT_SIGNATURE = String.raw`${MIXED}[A-Za-z0-9+/]{8,1024}={0,2}(?![A-Za-z0-9+/=_~%-]|\.+[A-Za-z0-9])`;

// Where the drawn value (support/token-scrub.js) that AUTH_DRAWN found in [from, to) ends, or -1 when it is none. It is judged without the mark a service put over its beginning and without the account before a
// signature, and a value longer than the pattern looks goes whole.
function drawnEnd(text, from, to) {
  while (to > from && '.:'.includes(text[to - 1])) to -= 1;
  if (!drawn(text.slice(from, to).replace(/^(?:<[a-z-]+>|\*+):?/, '').replace(/^[a-z0-9]{3,24}:/, ''))) return -1;
  while (/[A-Za-z0-9+/_~=-]/.test(text[to] || '')) to += 1;
  return to;
}

// The patterns of the header, from `start`: after a scheme of SCHEMES, and with `quotes` after any other. A quoted name takes a drawn value only between quotes: `{"Authorization":12345678901234567890123456789012}` is a number of JSON, and a marker in its
// place would be none. `quotes`: the text quotes a service; `stream`: it may be serialised JSON.
function headerPattern(start, quotes, stream) {
  const name = ci('Authorization');
  const signature = quotes ? `(?:${SHARED_KEY_SIGNATURE}|${SHORT_SIGNATURE})` : SHARED_KEY_SIGNATURE;
  const known = String.raw`${name}["']?[ \t]*[:=][ \t]*["']?(?:${ci('SharedKey')}${AUTH_GAP}(?<sharedKey>${AUTH_VALUE}:${signature})|(?:${SCHEMES})${AUTH_GAP}${quotes ? AUTH_PROSE : ''}(?<auth>${quotes ? AUTH_MARK + '?' : ''}${AUTH_VALUE}))`;
  if (!quotes) return [start + known];
  const other = String.raw`${AUTH_HEADER}(?:[ \t]*[:=][ \t]*["']?|["'][ \t]*[:=][ \t]*["'])(?:${ci('SharedKey')}(?:${ci('Lite')})?${AUTH_GAP}(?<lite>${AUTH_VALUE}:${SHARED_KEY_SIGNATURE})|${AUTH_WORD}(?<params>${AUTH_PARAMS(stream)})|(?:${AUTH_WORD})?["']?(?<drawn>${AUTH_MARK}?${AUTH_DRAWN}))`;
  return [start + known, start + other];
}

// ---- A key we print for a maker to copy ----
// The argument of each `--authorize` in a text, as contract/cli-failure.js authorizeFlag spells it: `--authorize "adopt:rule:contoso_item/Authorization: Kerberos User"`, `'...'` or bare. It is made of a name
// the maker gave, and one character changed makes it another key, so no rule that reads a header or a name reads it (token-shapes.js shapeSpans).
const AUTHORIZE = /--authorize(?:[ \t]+|=)/g;
const KEY_REACH = 2048;
// `quoteAt`, `quotedEnd`: support/url-query.js, which is loaded after this module and not by every command that loads this one.
function printedKeys(text, { quoteAt, quotedEnd }) {
  const keys = [];
  if (!text.includes('--authorize')) return keys;
  AUTHORIZE.lastIndex = 0;
  for (let match = AUTHORIZE.exec(text); match !== null; match = AUTHORIZE.exec(text)) {
    const quote = quoteAt(text, AUTHORIZE.lastIndex);
    const from = quote === null ? AUTHORIZE.lastIndex : quote[0];
    const to = quote === null ? from + text.slice(from, from + KEY_REACH).search(/[\s"'\x60\\<>]|$/) : quotedEnd(text, quote, KEY_REACH);
    if (to <= from) continue;
    keys.push([from, to]);
    AUTHORIZE.lastIndex = to;
  }
  return keys;
}

module.exports = {
  printedKeys,
  ci, AUTH_VALUE, headerPattern, drawnEnd, SCHEMES, SHARED_KEY_SIGNATURE, AUTH_HEADER, AUTH_MARK, AUTH_WORD, AUTH_DRAWN, MIN_TOKEN_LENGTH, spellingsOf, isSpace, DUAL, WIDTH, PRIMARY, LITERAL_FROM, register, readEscape, unfinishedEscape, readOver };
