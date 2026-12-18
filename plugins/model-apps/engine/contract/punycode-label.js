'use strict';
// An ACE (`xn--`) host label, judged by the engine itself. WHATWG URL semantics are normative, but conformant parsers disagree on a
// label that does not decode (`https://xn--a.example/`: some refuse it, some keep it as written; see the unsettled inputs of
// url-facts.corpus.json), so a host-supplied parse alone would let one spec's verdict flip with the host. For that class the engine
// decides, conservatively and identically on every host: a URL whose host has such a label is not a safe URL.
// Engine rules: no Node API, no module state; pure functions over strings.

// RFC 3492 parameters for Punycode as IDNA uses it. See: https://www.rfc-editor.org/rfc/rfc3492#section-5
const BASE = 36;
const TMIN = 1;
const TMAX = 26;
const SKEW = 38;
const DAMP = 700;
const INITIAL_BIAS = 72;
const INITIAL_N = 0x80;
const MAX_INT = 0x7FFFFFFF;
// A DNS label is at most 63 octets (RFC 1035 section 2.3.4); a longer ACE label is not judged, it is refused, which also bounds the
// decoder's quadratic insertions.
const MAX_LABEL = 63;

// RFC 3492 section 6.1.
function adapt(delta, points, first) {
  let d = first ? Math.floor(delta / DAMP) : Math.floor(delta / 2);
  d += Math.floor(d / points);
  let k = 0;
  while (d > Math.floor(((BASE - TMIN) * TMAX) / 2)) {
    d = Math.floor(d / (BASE - TMIN));
    k += BASE;
  }
  return k + Math.floor(((BASE - TMIN + 1) * d) / (d + SKEW));
}

// A digit is a-z (0-25, either case) or 0-9 (26-35); anything else is not one.
function digitOf(code) {
  if (code >= 0x61 && code <= 0x7A) return code - 0x61;
  if (code >= 0x41 && code <= 0x5A) return code - 0x41;
  if (code >= 0x30 && code <= 0x39) return code - 0x16;
  return -1;
}

/**
 * Decode a Punycode string (the part of an ACE label after `xn--`) as RFC 3492 section 6.2 does.
 * @param {string} input
 * @returns {string|null} the decoded text, or null where the RFC's decoder fails (a non-digit, a truncated integer, an overflow)
 */
function decodePunycode(input) {
  if (typeof input !== 'string') return null;
  const output = [];
  const delimiter = input.lastIndexOf('-');
  for (let j = 0; j < delimiter; j += 1) {
    const code = input.charCodeAt(j);
    if (code >= 0x80) return null;
    output.push(code);
  }
  let n = INITIAL_N;
  let i = 0;
  let bias = INITIAL_BIAS;
  // The extended part starts after the last delimiter when basic code points were copied, else at the start (section 6.2).
  for (let at = delimiter > 0 ? delimiter + 1 : 0; at < input.length;) {
    const oldi = i;
    let w = 1;
    for (let k = BASE; ; k += BASE) {
      if (at >= input.length) return null;
      const digit = digitOf(input.charCodeAt(at));
      at += 1;
      if (digit < 0 || digit > Math.floor((MAX_INT - i) / w)) return null;
      i += digit * w;
      const t = k <= bias ? TMIN : (k >= bias + TMAX ? TMAX : k - bias);
      if (digit < t) break;
      if (w > Math.floor(MAX_INT / (BASE - t))) return null;
      w *= BASE - t;
    }
    const length = output.length + 1;
    bias = adapt(i - oldi, length, oldi === 0);
    if (Math.floor(i / length) > MAX_INT - n) return null;
    n += Math.floor(i / length);
    i %= length;
    if (n > 0x10FFFF) return null;
    output.splice(i, 0, n);
    i += 1;
  }
  return String.fromCodePoint(...output);
}

// A code point IDNA never admits in a label: a control character (U+0000-U+001F, U+007F-U+009F), a surrogate, or a noncharacter. Refusing these is what
// makes `xn--a` (U+0080) fail here as it fails in the parsers that refuse it.
// See: https://www.unicode.org/reports/tr46/#Validity_Criteria
function disallowed(code) {
  return code < 0x20 || (code >= 0x7F && code <= 0x9F) || (code >= 0xD800 && code <= 0xDFFF)
    || (code >= 0xFDD0 && code <= 0xFDEF) || (code & 0xFFFE) === 0xFFFE;
}

/**
 * Whether every ACE label of a host name is one the engine accepts: at most 63 characters, decoding under RFC 3492 to text that is
 * not empty, holds at least one non-ASCII code point (an all-ASCII label has no business being encoded), and holds none IDNA
 * disallows. A label without the `xn--` prefix is not judged here.
 * @param {string} hostname a parsed host name (lower-cased by the parser; the prefix is matched in either case anyway)
 * @returns {boolean}
 */
function aceLabelsDecode(hostname) {
  if (typeof hostname !== 'string') return false;
  for (const label of hostname.split('.')) {
    if (label.slice(0, 4).toLowerCase() !== 'xn--') continue;
    if (label.length > MAX_LABEL) return false;
    const decoded = decodePunycode(label.slice(4));
    if (!decoded) return false;
    let unicode = false;
    for (const char of decoded) {
      const code = char.codePointAt(0);
      if (disallowed(code)) return false;
      if (code >= 0x80) unicode = true;
    }
    if (!unicode) return false;
  }
  return true;
}

module.exports = { decodePunycode, aceLabelsDecode };
