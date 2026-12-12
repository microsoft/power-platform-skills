'use strict';
// The spellings of an access token a text may hold besides the token itself - base64 of it at each alignment, percent-encoded, HTML
// escaped - for the redaction rule of host/output-redaction.js (contract/output-redaction.js reads a text for each of them). Split from
// that rule as its own responsibility; like it, nothing of Node: UTF-8 and base64 come from engine/support, which give Buffer's exact bytes.
const { MIN_TOKEN_PART_LENGTH, needlesOf } = require('../support/token-scrub.js');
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

module.exports = { MIN_TOKEN_LENGTH, spellingsOf };
