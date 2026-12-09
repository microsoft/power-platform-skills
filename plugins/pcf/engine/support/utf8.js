'use strict';
// UTF-8 encoding and decoding with no host API, for a host that has neither Node's Buffer nor the web's TextEncoder/TextDecoder: a bare V8 isolate has only
// the language's own built-ins.
//
// A decode names its mode, because today's callers need three different ones and the difference decides what a check sees:
//   FATAL_KEEP_BOM   a sequence that is not UTF-8 is refused (null); a leading byte order mark is kept as U+FEFF.
//                    = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }) (scripts/host/genpage-sdk.js, configuration-create-state.js).
//   FATAL_STRIP_BOM  refused the same way; ONE leading mark is dropped.
//                    = new TextDecoder('utf-8', { fatal: true }) - the page write's decode (engine/features/pages/content.js, sourceText), also exported as
//                    decodeUtf8Fatal: a page sent with a byte replaced is not the page that was checked.
//   REPLACE          each maximal ill-formed subpart becomes one U+FFFD; a leading mark is kept.
//                    = Buffer#toString('utf8') and new TextDecoder('utf-8', { ignoreBOM: true }) (zip and storage reads).
// decodeUtf8 has no default mode: a caller that does not say which it means gets an error, not a guess.
//
// What "not UTF-8" is, and where a replacement goes, follow the WHATWG Encoding Standard's UTF-8 decoder
// (https://encoding.spec.whatwg.org/#utf-8-decoder), which TextDecoder and Node implement: an overlong form, a surrogate code point
// (U+D800-U+DFFF), a code point above U+10FFFF, a continuation byte with no lead, and a sequence the input ends inside are all errors - the
// byte sequences RFC 3629 section 3-4 excludes from UTF-8 (https://www.rfc-editor.org/rfc/rfc3629). On an
// error the byte that broke a sequence is read again as the start of the next one, so <E2 82 41> is U+FFFD then 'A'. `lower`/`upper` below are
// that algorithm's "UTF-8 lower boundary" and "UTF-8 upper boundary" for the second byte.
//
// Bytes are read through bytes.js bytesView, by the length it read: a Uint8Array of any realm, any view and a Buffer decode as the bytes
// they hold, never as many as an own `length` property or a replaced prototype getter claims; anything else is SUPPORT_NOT_BYTES, a detached view SUPPORT_DETACHED_BYTES.
//
// Encoding writes a lone surrogate as U+FFFD, as TextEncoder and Buffer.from(text, 'utf8') both do; every caller today encodes that way. A
// fatal mode handed to encodeUtf8 refuses such a text instead (null), as page-content.js refuses a page whose text is not well formed.

const { SUPPORT_CODES, supportError } = require('./errors.js');
const { bytesView } = require('./bytes.js');

const UTF8_MODES = Object.freeze({ FATAL_KEEP_BOM: 'fatal-keep-bom', FATAL_STRIP_BOM: 'fatal-strip-bom', REPLACE: 'replace' });
const MODE_VALUES = Object.freeze(Object.values(UTF8_MODES));

function requireMode(mode) {
  if (!MODE_VALUES.includes(mode)) {
    throw supportError(SUPPORT_CODES.BAD_OPTION, `the UTF-8 mode must be one of ${MODE_VALUES.join(', ')}`, { mode: typeof mode === 'string' ? mode : typeof mode });
  }
  return mode;
}

function requireText(text) {
  if (typeof text !== 'string') throw supportError(SUPPORT_CODES.NOT_TEXT, 'the value is not a string');
  return text;
}

function pushCodePoint(units, codePoint) {
  if (codePoint > 0xffff) {
    const offset = codePoint - 0x10000;
    units.push(0xd800 + (offset >> 10), 0xdc00 + (offset & 0x3ff));
  } else {
    units.push(codePoint);
  }
}

// The decoder every mode shares: from `start`, each error refused (null) or replaced with one U+FFFD.
function decodeFrom(bytes, length, start, replace) {
  let i = start;
  // Code units are collected in chunks of 8192, so a large page does not build one string a character at a time, and String.fromCharCode is never handed
  // more arguments than an engine's call can take. Each chunk is appended to the text as it is made, not kept in a list joined at the end: a list holds
  // every chunk as a string of its own besides the text joined from them. The text is still built in JavaScript, so a large input needs about twice its
  // size while it is made; a host with a native decoder hands that in instead (scripts/host/node/ports/utf8.js).
  let text = '';
  let units = [];
  const flush = () => {
    if (units.length) text += String.fromCharCode.apply(null, units);
    units = [];
  };
  while (i < length) {
    const lead = bytes[i];
    let needed = 0;
    let codePoint = lead;
    let lower = 0x80;
    let upper = 0xbf;
    if (lead >= 0xc2 && lead <= 0xdf) {
      needed = 1;
      codePoint = lead & 0x1f;
    } else if (lead >= 0xe0 && lead <= 0xef) {
      if (lead === 0xe0) lower = 0xa0;
      if (lead === 0xed) upper = 0x9f;
      needed = 2;
      codePoint = lead & 0x0f;
    } else if (lead >= 0xf0 && lead <= 0xf4) {
      if (lead === 0xf0) lower = 0x90;
      if (lead === 0xf4) upper = 0x8f;
      needed = 3;
      codePoint = lead & 0x07;
    } else if (lead >= 0x80) {
      // A continuation byte with no lead, 0xC0 and 0xC1 (always overlong) or 0xF5 to 0xFF (always above U+10FFFF): one error, one byte.
      if (!replace) return null;
      units.push(0xfffd);
      i += 1;
      if (units.length >= 8192) flush();
      continue;
    }
    // `broken` is how many bytes the error covers; the byte after them is read again as a lead.
    let broken = 0;
    for (let k = 1; k <= needed; k += 1) {
      if (i + k >= length) {
        // The input ends inside the sequence: one error, however many of its bytes there were.
        broken = length - i;
        break;
      }
      const next = bytes[i + k];
      if (k === 1 ? next < lower || next > upper : next < 0x80 || next > 0xbf) {
        broken = k;
        break;
      }
      codePoint = (codePoint << 6) | (next & 0x3f);
    }
    if (broken) {
      if (!replace) return null;
      units.push(0xfffd);
      i += broken;
    } else {
      pushCodePoint(units, codePoint);
      i += needed + 1;
    }
    if (units.length >= 8192) flush();
  }
  flush();
  return text;
}

function hasBom(bytes, length) {
  return length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
}

/**
 * The text of `bytes` as UTF-8, with one leading BOM dropped; null where the bytes are not UTF-8 (UTF8_MODES.FATAL_STRIP_BOM).
 * @param {Uint8Array} bytes
 * @returns {string|null}
 */
function decodeUtf8Fatal(bytes) {
  const { view, length } = bytesView(bytes, 'the bytes to decode');
  return decodeFrom(view, length, hasBom(view, length) ? 3 : 0, false);
}

/**
 * The text of `bytes` as UTF-8 in the named mode (UTF8_MODES above); null where a fatal mode refuses the bytes.
 * @param {Uint8Array} bytes
 * @param {string} mode one of UTF8_MODES
 * @returns {string|null}
 */
function decodeUtf8(bytes, mode) {
  requireMode(mode);
  const { view, length } = bytesView(bytes, 'the bytes to decode');
  if (mode === UTF8_MODES.FATAL_STRIP_BOM) return decodeFrom(view, length, hasBom(view, length) ? 3 : 0, false);
  return decodeFrom(view, length, 0, mode === UTF8_MODES.REPLACE);
}

// String#isWellFormed and #toWellFormed are ES2024; they are written out so an older host gives the same answer.
function isWellFormed(s) {
  for (let i = 0; i < s.length; i += 1) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const d = i + 1 < s.length ? s.charCodeAt(i + 1) : 0;
      if (d < 0xdc00 || d > 0xdfff) return false;
      i += 1;
    } else if (c >= 0xdc00 && c <= 0xdfff) {
      return false;
    }
  }
  return true;
}

/**
 * The UTF-8 bytes of `text`. A lone surrogate is written as U+FFFD, as TextEncoder and Buffer.from(text, 'utf8') both write it, unless a
 * fatal mode is named: then such a text answers null. With no mode this is the encode it always was (a non-string is String()-ed;
 * one String() cannot convert is SUPPORT_NOT_TEXT).
 * @param {string} text
 * @param {string} [mode] one of UTF8_MODES; REPLACE when omitted
 * @returns {Uint8Array|null}
 */
// String(text), the coercion encodeUtf8 always did, except that a value it cannot convert (Object.create(null), a throwing
// toPrimitive) is a coded refusal. The thrown value is not looked at: it is the caller's, and reading it can throw again.
function textOf(text) {
  try {
    return String(text);
  } catch {
    throw supportError(SUPPORT_CODES.NOT_TEXT, 'the value has no text form (String() refused it)');
  }
}

function encodeUtf8(text, mode) {
  const s = textOf(text);
  if (mode !== undefined && requireMode(mode) !== UTF8_MODES.REPLACE && !isWellFormed(s)) return null;
  // Sized exactly first, so the answer is the array written and never a subarray of a larger one (bytes.js: no typed-array method).
  const out = new Uint8Array(countUtf8(s));
  let n = 0;
  for (let i = 0; i < s.length; i += 1) {
    let c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
      const d = s.charCodeAt(i + 1);
      if (d >= 0xdc00 && d <= 0xdfff) {
        c = 0x10000 + ((c - 0xd800) << 10) + (d - 0xdc00);
        i += 1;
      } else {
        c = 0xfffd;
      }
    } else if (c >= 0xd800 && c <= 0xdfff) {
      c = 0xfffd;
    }
    if (c < 0x80) {
      out[n++] = c;
    } else if (c < 0x800) {
      out[n++] = 0xc0 | (c >> 6);
      out[n++] = 0x80 | (c & 0x3f);
    } else if (c < 0x10000) {
      out[n++] = 0xe0 | (c >> 12);
      out[n++] = 0x80 | ((c >> 6) & 0x3f);
      out[n++] = 0x80 | (c & 0x3f);
    } else {
      out[n++] = 0xf0 | (c >> 18);
      out[n++] = 0x80 | ((c >> 12) & 0x3f);
      out[n++] = 0x80 | ((c >> 6) & 0x3f);
      out[n++] = 0x80 | (c & 0x3f);
    }
  }
  return out;
}

/**
 * `text` with each lone surrogate replaced by U+FFFD: the text a UTF-8 round trip gives back (String#toWellFormed).
 * @param {string} text
 * @returns {string}
 */
function wellFormedText(text) {
  requireText(text);
  if (isWellFormed(text)) return text;
  const parts = [];
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i);
    const d = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
    if (c >= 0xd800 && c <= 0xdbff && d >= 0xdc00 && d <= 0xdfff) {
      parts.push(text.slice(i, i + 2));
      i += 1;
    } else {
      parts.push(c >= 0xd800 && c <= 0xdfff ? '\ufffd' : text[i]);
    }
  }
  return parts.join('');
}

/**
 * How many bytes `text` takes as UTF-8, a lone surrogate counted as the three of U+FFFD (Buffer.byteLength(text, 'utf8')).
 * @param {string} text
 * @returns {number}
 */
function utf8ByteLength(text) {
  return countUtf8(requireText(text));
}

function countUtf8(text) {
  let n = 0;
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i);
    const d = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff && d >= 0xdc00 && d <= 0xdfff) {
      n += 4;
      i += 1;
    } else n += 3;
  }
  return n;
}

module.exports = { UTF8_MODES, decodeUtf8, decodeUtf8Fatal, encodeUtf8, utf8ByteLength, wellFormedText };
