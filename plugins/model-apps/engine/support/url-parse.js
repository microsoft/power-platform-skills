'use strict';
// The engine's own URL parser: the `url` port (engine/ports/url.js) for a host that has no parser of its own, such as a bare V8
// isolate, which has no URL global. It is the WHATWG URL Standard's basic URL parser (https://url.spec.whatwg.org/#concept-basic-url-parser)
// cut down to the URLs the engine judges - `http` and `https` - and it answers the eleven facts engine/support/url-facts.js defines,
// or null where the Standard says parsing fails, exactly as Node's `new URL(text, base)` does
// (url-parse.test.js holds it to engine/support/url-facts.corpus.json and to Node's URL over a generated set).
//
// Its grammar, and what lies outside it:
//   scheme    http and https. Any other scheme, of the input or of the base, is outside (file, ws, ftp, mailto, javascript, ...):
//             each has rules of its own (an opaque path, a drive letter, another default port) this parser does not carry.
//   host      an ASCII domain or an IPv4 address in any of the forms the Standard reads (dotted, fewer parts, hex `0x`, octal `0`).
//             Outside: a bracketed IPv6 address (any `[` or `]` in the host), any non-ASCII code point in the host, any byte at
//             or above 0x80 once the host is percent-decoded, and any label that starts with `xn--`. Those are the hosts
//             whose answer depends on IDNA (UTS #46) and its Unicode tables, on which conformant parsers differ
//             (url-facts.corpus.json `unsettled`), or on an address grammar this parser does not carry.
//   the rest  userinfo, port, path (dot segments, `\` as a separator), query and fragment, each percent-encoded with its own set,
//             and relative references resolved against an http or https base. Two classes here are outside too, because Node's
//             own versions answer them differently (the URL Standard changed, and Node 20 and 22 predate the change), as tested on
//             Node 20.20.2, 22.23.5 and 26.14.0: a `^` in a path (kept by 20 and 22, encoded as `%5E` by 26), and a relative
//             reference that keeps its base's EMPTY query (`''` against `https://h/?` is `https://h/` on 20 and 22, which drop
//             it, and `https://h/?` on 26, which keeps it).
// Outside the grammar is a REFUSAL, a thrown SUPPORT_URL_OUTSIDE_GRAMMAR, never null: null says the URL Standard rejects the text,
// and for these inputs this parser does not know that. A caller that catches any throw as "no URL" (ports/url.js contractParse)
// refuses the text, so the engine fails closed; a caller that does not catch stops with a typed error rather than act on a guess.
//
// Pure: no global beyond the language's own (no URL, TextEncoder, Buffer), no module state, no I/O. The input is walked as code
// points, as the Standard's state machine is; each state below is named after the Standard's, and notes where it is narrowed.

const { SUPPORT_CODES, supportError } = require('./errors.js');
const { encodeUtf8 } = require('./utf8.js');

const SCHEMES = Object.freeze({ http: '80', https: '443' });
const EOF = '';

// A code point is in a percent-encode set when the set's predicate holds for it (URL Standard section 1.3). Code points above U+007E
// are in every set; each set adds ASCII ones. Lists: https://url.spec.whatwg.org/#percent-encoded-bytes
const inC0Control = (cp) => cp < 0x20 || cp > 0x7e;
const inFragment = (cp) => inC0Control(cp) || cp === 0x20 || cp === 0x22 || cp === 0x3c || cp === 0x3e || cp === 0x60;
const inQuery = (cp) => inC0Control(cp) || cp === 0x20 || cp === 0x22 || cp === 0x23 || cp === 0x3c || cp === 0x3e;
const inSpecialQuery = (cp) => inQuery(cp) || cp === 0x27;
const inPath = (cp) => inQuery(cp) || cp === 0x3f || cp === 0x5e || cp === 0x60 || cp === 0x7b || cp === 0x7d;
const inUserinfo = (cp) => inPath(cp) || cp === 0x2f || cp === 0x3a || cp === 0x3b || cp === 0x3d || cp === 0x40
  || (cp >= 0x5b && cp <= 0x5e) || cp === 0x7c;

// Forbidden domain code points (URL Standard section 3.2): a control U+0000-U+001F, space, # % / : < > ? @ [ \ ] ^ | and U+007F.
const FORBIDDEN_DOMAIN = /[\u0000-\u0020#%/:<>?@[\\\]^|\u007f]/;
const HEX = '0123456789ABCDEF';

function outside(message, reason) {
  return supportError(SUPPORT_CODES.URL_OUTSIDE_GRAMMAR, message, { reason });
}

// One code point, percent-encoded with `inSet`: unchanged when it is not in the set, else each of its UTF-8 bytes as `%XX` in
// upper case. The text holds no lone surrogate by now (toScalarValues).
function encodeCodePoint(c, inSet) {
  const cp = c.codePointAt(0);
  if (!inSet(cp)) return c;
  let out = '';
  for (const byte of encodeUtf8(c)) out += `%${HEX[byte >> 4]}${HEX[byte & 15]}`;
  return out;
}

// Each code point read is a visit; the join, a built-in pass over the encoded text, is charged at the text's length (the tally, below).
const encodeText = (text, inSet, tally) => {
  tally.charged += text.length;
  return Array.from(text, (c) => {
    tally.visits += 1;
    return encodeCodePoint(c, inSet);
  }).join('');
};

const isAsciiDigit = (c) => c >= '0' && c <= '9';
const isAsciiAlpha = (c) => (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z');
const isHexDigit = (c) => isAsciiDigit(c) || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F');

// The IPv4 number parser (URL Standard section 3.5): decimal, `0x` hex, or `0` octal; '' after the `0x` prefix is 0. The value is
// capped once it passes 2^32 - every part that large is refused by the IPv4 parser - so the arithmetic stays exact.
function ipv4Number(text, tally) {
  if (text === '') return null;
  let radix = 10;
  let digits = text;
  if (text.length >= 2 && (text.startsWith('0x') || text.startsWith('0X'))) {
    radix = 16;
    digits = text.slice(2);
  } else if (text.length >= 2 && text[0] === '0') {
    radix = 8;
    digits = text.slice(1);
  }
  if (digits === '') return 0;
  let value = 0;
  for (const c of digits) {
    tally.visits += 1;
    const d = isAsciiDigit(c) ? c.charCodeAt(0) - 48 : isHexDigit(c) ? (c.toLowerCase().charCodeAt(0) - 87) : 99;
    if (d >= radix) return null;
    value = Math.min(value * radix + d, 2 ** 33);
  }
  return value;
}

// "Ends in a number" (URL Standard section 3.5): the last label, a trailing empty one dropped, is all digits or an IPv4 number.
function endsInNumber(domain, tally) {
  // The split and the all-digits test of the last label: two built-in passes, at most the domain each.
  tally.charged += 2 * domain.length;
  const parts = domain.split('.');
  if (parts[parts.length - 1] === '') {
    if (parts.length === 1) return false;
    parts.pop();
  }
  const last = parts[parts.length - 1];
  if (last !== '' && /^[0-9]+$/.test(last)) return true;
  return ipv4Number(last, tally) !== null;
}

// The IPv4 parser (URL Standard section 3.5), serialized as four decimal octets; null where it fails.
function ipv4(domain, tally) {
  tally.charged += domain.length;
  const parts = domain.split('.');
  if (parts[parts.length - 1] === '' && parts.length > 1) parts.pop();
  if (parts.length > 4) return null;
  const numbers = [];
  for (const part of parts) {
    const n = ipv4Number(part, tally);
    if (n === null) return null;
    numbers.push(n);
  }
  for (let i = 0; i < numbers.length - 1; i += 1) if (numbers[i] > 255) return null;
  if (numbers[numbers.length - 1] >= 256 ** (5 - numbers.length)) return null;
  let address = numbers[numbers.length - 1];
  for (let i = 0; i < numbers.length - 1; i += 1) address += numbers[i] * 256 ** (3 - i);
  const octets = [];
  for (let i = 0; i < 4; i += 1) {
    octets.unshift(String(address % 256));
    address = Math.floor(address / 256);
  }
  return octets.join('.');
}

// The host parser for a special URL (URL Standard section 3.5), narrowed to ASCII: the text is percent-decoded, and with no non-ASCII
// code point and no `xn--` label, domain to ASCII is ASCII lower-casing (the Standard says so of such a domain, section 3.5 step 1 of
// "domain to ASCII"). Then a forbidden code point fails, and a domain that ends in a number must be an IPv4 address.
function parseHost(text, tally) {
  // Five built-in passes, each over at most the host once: the two unanchored one-character tests below, the split into labels
  // with its `xn--` test (anchored at each label's start), the lower-casing, and the forbidden code point test.
  tally.charged += 5 * text.length;
  if (/[[\]]/.test(text)) throw outside('an IPv6 address, or any "[" or "]" in a host, is outside the engine URL grammar', 'ipv6');
  if (/[^\u0000-\u007f]/.test(text)) throw outside('a host with a non-ASCII code point is outside the engine URL grammar', 'non-ascii-host');
  let domain = '';
  for (let i = 0; i < text.length; i += 1) {
    tally.visits += 1;
    if (text[i] === '%' && i + 2 < text.length && isHexDigit(text[i + 1]) && isHexDigit(text[i + 2])) {
      const byte = parseInt(text.slice(i + 1, i + 3), 16);
      if (byte >= 0x80) throw outside('a host that percent-decodes to a byte above 0x7F is outside the engine URL grammar', 'non-ascii-host');
      domain += String.fromCharCode(byte);
      i += 2;
    } else {
      domain += text[i];
    }
  }
  if (domain.split('.').some((label) => /^xn--/i.test(label))) {
    throw outside('a host with an "xn--" label is outside the engine URL grammar', 'idn-host');
  }
  domain = domain.toLowerCase();
  if (domain === '' || FORBIDDEN_DOMAIN.test(domain)) return null;
  return endsInNumber(domain, tally) ? ipv4(domain, tally) : domain;
}

// The text as a sequence of Unicode scalar values: each lone surrogate replaced with U+FFFD. `new URL` takes a USVString, so WebIDL
// has made this replacement before the parser sees the text (https://webidl.spec.whatwg.org/#es-USVString) - and so BEFORE the
// parser removes tabs and newlines. A pair split by a TAB, LF or CR (`\uD83C\t\uDF3F`) is therefore two U+FFFD; removing the TAB
// first would join the halves into one code point that Node never sees. One pass, each code unit read once; the copying of the
// text between replacements, a built-in pass, is charged at the text's length.
function toScalarValues(text, tally) {
  tally.charged += text.length;
  let out = '';
  let from = 0;
  for (let i = 0; i < text.length; i += 1) {
    tally.visits += 1;
    const unit = text.charCodeAt(i);
    if (unit < 0xd800 || unit > 0xdfff) continue;
    if (unit <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        i += 1;
        continue;
      }
    }
    out += `${text.slice(from, i)}\uFFFD`;
    from = i + 1;
  }
  return from === 0 ? text : out + text.slice(from);
}

// The text the state machine walks (URL Standard section 4.4 steps 1-3): lone surrogates replaced first (toScalarValues), then leading
// and trailing controls and spaces (U+0000-U+0020) removed, then every TAB, LF and CR. The trim is two index scans, one from each end, so a run
// of spaces INSIDE the text is read once: an end-anchored pattern (`/[\u0000-\u0020]+$/g`) is tried again at each position of such
// a run and reads to its end each time, which is quadratic in the run.
function prepared(raw, tally) {
  const text = toScalarValues(raw, tally);
  let start = 0;
  let end = text.length;
  while (start < end && text.charCodeAt(start) <= 0x20) {
    tally.visits += 1;
    start += 1;
  }
  while (end > start && text.charCodeAt(end - 1) <= 0x20) {
    tally.visits += 1;
    end -= 1;
  }
  let out = '';
  for (let i = start; i < end; i += 1) {
    tally.visits += 1;
    const unit = text.charCodeAt(i);
    if (unit !== 0x09 && unit !== 0x0a && unit !== 0x0d) out += text[i];
  }
  return out;
}

const isSingleDot = (s) => s === '.' || s.toLowerCase() === '%2e';
const isDoubleDot = (s) => {
  const t = s.toLowerCase();
  return t === '..' || t === '.%2e' || t === '%2e.' || t === '%2e%2e';
};

// The basic URL parser (URL Standard section 4.4) for http and https, without state override. `base` is a record this function
// answered, or null. The answer is a record { scheme, username, password, host, port, path, query, fragment }, or null.
function basicParse(raw, base, tally) {
  const prep = prepared(raw, tally);
  // Splitting the text into code points: a built-in pass.
  tally.charged += prep.length;
  const input = Array.from(prep);
  const url = { scheme: '', username: '', password: '', host: null, port: null, path: [], query: null, fragment: null };
  let state = 'scheme start';
  let buffer = '';
  let atSignSeen = false;
  let passwordTokenSeen = false;
  const at = (i) => (i < input.length ? input[i] : EOF);
  const remainingStartsWith = (i, s) => at(i + 1) === s;
  const isSlash = (c) => c === '/' || c === '\\';
  const copyAuthority = () => {
    url.username = base.username;
    url.password = base.password;
    url.host = base.host;
    url.port = base.port;
  };

  for (let pointer = 0; pointer <= input.length; pointer += 1) {
    tally.visits += 1;
    const c = at(pointer);
    switch (state) {
      case 'scheme start':
        if (isAsciiAlpha(c)) {
          buffer += c.toLowerCase();
          state = 'scheme';
        } else {
          state = 'no scheme';
          pointer -= 1;
        }
        break;
      case 'scheme':
        if (isAsciiAlpha(c) || isAsciiDigit(c) || c === '+' || c === '-' || c === '.') {
          buffer += c.toLowerCase();
        } else if (c === ':') {
          if (!Object.hasOwn(SCHEMES, buffer)) throw outside('only http and https URLs are in the engine URL grammar', 'scheme');
          url.scheme = buffer;
          buffer = '';
          if (base !== null && base.scheme === url.scheme) state = 'special relative or authority';
          else state = 'special authority slashes';
        } else {
          buffer = '';
          state = 'no scheme';
          pointer = -1;
        }
        break;
      case 'no scheme':
        if (base === null) return null;
        state = 'relative';
        pointer -= 1;
        break;
      case 'special relative or authority':
        if (c === '/' && remainingStartsWith(pointer, '/')) {
          state = 'special authority ignore slashes';
          pointer += 1;
        } else {
          state = 'relative';
          pointer -= 1;
        }
        break;
      case 'special authority slashes':
        state = 'special authority ignore slashes';
        if (c === '/' && remainingStartsWith(pointer, '/')) pointer += 1;
        else pointer -= 1;
        break;
      case 'special authority ignore slashes':
        if (!isSlash(c)) {
          state = 'authority';
          pointer -= 1;
        }
        break;
      case 'authority':
        if (c === '@') {
          if (atSignSeen) buffer = `%40${buffer}`;
          atSignSeen = true;
          tally.charged += buffer.length;
          for (const cp of Array.from(buffer)) {
            tally.visits += 1;
            if (cp === ':' && !passwordTokenSeen) {
              passwordTokenSeen = true;
              continue;
            }
            const encoded = encodeCodePoint(cp, inUserinfo);
            if (passwordTokenSeen) url.password += encoded;
            else url.username += encoded;
          }
          buffer = '';
        } else if (c === EOF || isSlash(c) || c === '?' || c === '#') {
          if (atSignSeen && buffer === '') return null;
          // Counting the buffer's code points is a built-in pass; the code points the pointer then walks again are visits.
          tally.charged += buffer.length;
          pointer -= Array.from(buffer).length + 1;
          buffer = '';
          state = 'host';
        } else {
          buffer += c;
        }
        break;
      case 'host':
        // The Standard tracks `[` ... `]` here so that an IPv6 address's colons do not end the host. A bracket in a host is outside
        // the grammar, so it is refused where it is read: every host that holds one reached parseHost's refusal of it before, and
        // nothing ends this state with no URL once a bracket is in its buffer, so the answer is the same - reached without
        // searching the growing buffer again at each colon.
        if (c === '[' || c === ']') throw outside('an IPv6 address, or any "[" or "]" in a host, is outside the engine URL grammar', 'ipv6');
        if (c === ':') {
          if (buffer === '') return null;
          url.host = parseHost(buffer, tally);
          if (url.host === null) return null;
          buffer = '';
          state = 'port';
        } else if (c === EOF || isSlash(c) || c === '?' || c === '#') {
          pointer -= 1;
          if (buffer === '') return null;
          url.host = parseHost(buffer, tally);
          if (url.host === null) return null;
          buffer = '';
          state = 'path start';
        } else {
          buffer += c;
        }
        break;
      case 'port':
        if (isAsciiDigit(c)) {
          buffer += c;
        } else if (c === EOF || isSlash(c) || c === '?' || c === '#') {
          if (buffer !== '') {
            let port = 0;
            for (const d of buffer) {
              tally.visits += 1;
              port = Math.min(port * 10 + (d.charCodeAt(0) - 48), 65536);
            }
            if (port > 65535) return null;
            url.port = String(port) === SCHEMES[url.scheme] ? null : String(port);
            buffer = '';
          }
          state = 'path start';
          pointer -= 1;
        } else {
          return null;
        }
        break;
      case 'relative':
        url.scheme = base.scheme;
        if (isSlash(c)) {
          state = 'relative slash';
        } else {
          copyAuthority();
          tally.charged += base.path.length;
          url.path = base.path.slice();
          url.query = base.query;
          // Node 20.20.2 and 22.23.5 drop an empty query a relative reference takes from its base (`''` against `https://h/?` is
          // `https://h/`); Node 26.14.0 keeps it (`https://h/?`), as the URL Standard does. Parsers differ, so the parser does not choose.
          if (base.query === '' && (c === EOF || c === '#')) {
            throw outside('a relative reference that keeps its base\'s empty query is outside the engine URL grammar (parsers differ on it)', 'empty-base-query');
          }
          if (c === '?') {
            url.query = '';
            state = 'query';
          } else if (c === '#') {
            url.fragment = '';
            state = 'fragment';
          } else if (c !== EOF) {
            url.query = null;
            url.path.pop();
            state = 'path';
            pointer -= 1;
          }
        }
        break;
      case 'relative slash':
        if (isSlash(c)) {
          state = 'special authority ignore slashes';
        } else {
          copyAuthority();
          state = 'path';
          pointer -= 1;
        }
        break;
      case 'path start':
        state = 'path';
        if (!isSlash(c)) pointer -= 1;
        break;
      case 'path':
        if (c === EOF || isSlash(c) || c === '?' || c === '#') {
          // The dot-segment tests lower-case the segment: two built-in passes over it.
          tally.charged += 2 * buffer.length;
          if (isDoubleDot(buffer)) {
            url.path.pop();
            if (!isSlash(c)) url.path.push('');
          } else if (isSingleDot(buffer)) {
            if (!isSlash(c)) url.path.push('');
          } else {
            url.path.push(buffer);
          }
          buffer = '';
          if (c === '?') {
            url.query = '';
            state = 'query';
          } else if (c === '#') {
            url.fragment = '';
            state = 'fragment';
          }
        } else {
          // Node 20.20.2 and 22.23.5 leave `^` in a path as it is; Node 26.14.0 encodes it as `%5E`, after the URL Standard added
          // it to the path percent-encode set. Conformant parsers answer differently, so the parser does not choose.
          if (c === '^') throw outside('a "^" in a path is outside the engine URL grammar (parsers differ on encoding it)', 'path-caret');
          buffer += encodeCodePoint(c, inPath);
        }
        break;
      case 'query':
        if (c === '#' || c === EOF) {
          url.query += encodeText(buffer, inSpecialQuery, tally);
          buffer = '';
          if (c === '#') {
            url.fragment = '';
            state = 'fragment';
          }
        } else {
          buffer += c;
        }
        break;
      case 'fragment':
        if (c !== EOF) url.fragment += encodeCodePoint(c, inFragment);
        break;
      default:
        throw new TypeError(`url-parse: no state ${state}`);
    }
  }
  return url;
}

// The facts of a record (URL Standard section 4.5 and section 6.1): every record here is special and has a host, so its origin is a tuple.
function factsOf(url) {
  const protocol = `${url.scheme}:`;
  const port = url.port === null ? '' : url.port;
  const host = port === '' ? url.host : `${url.host}:${port}`;
  const pathname = url.path.map((segment) => `/${segment}`).join('');
  const credentials = url.username !== '' || url.password !== '' ? `${url.username}${url.password !== '' ? `:${url.password}` : ''}@` : '';
  const query = url.query === null ? '' : `?${url.query}`;
  const fragment = url.fragment === null ? '' : `#${url.fragment}`;
  return {
    href: `${protocol}//${credentials}${host}${pathname}${query}${fragment}`,
    origin: `${protocol}//${host}`,
    protocol,
    username: url.username,
    password: url.password,
    host,
    hostname: url.host,
    port,
    pathname,
    search: query.length > 1 ? query : '',
    hash: fragment.length > 1 ? fragment : '',
  };
}

/**
 * The facts of the URL `text` names, resolved against `base` when one is given; null where the URL Standard says parsing fails
 * (where `new URL(text, base)` throws). Throws SUPPORT_URL_OUTSIDE_GRAMMAR for a text or base this parser does not carry (above),
 * and SUPPORT_NOT_TEXT for a text or base that is not a string.
 * @param {string} text
 * @param {string} [base]
 * @returns {import('./url-facts.js').UrlFacts | null}
 */
function parseUrl(text, base) {
  return parseTallied(text, base, { visits: 0, charged: 0 });
}

// parseUrl, keeping in `tally` a count of its input-sized scanner loops and selected built-in passes, which url-parse.test.js holds
// to the input's length. It is a regression signal for a scan made quadratic again, not a complete count of the parser's work:
//   visits   one for each turn of the input-sized scanner loops - the state machine's pointer steps, the surrogate, trim and
//            removal scans, the host's percent-decoding, the digits of a port or an IPv4 part, the code points of userinfo and of a
//            query. These are counted as they happen, so such a loop that walks a buffer again (a rescan) is counted at what it does.
//            Loops bounded by a constant are not counted: a code point's UTF-8 bytes (encodeCodePoint), the at most four IPv4 parts
//            and octets (ipv4).
//   charged  selected calls of a built-in that walks a string (a regular expression test, split, toLowerCase, Array.from, join, a
//            copy), charged at the length they are handed; others are not, such as the joins that build the answer's facts
//            (factsOf, the pathname among them). A built-in's own work cannot be counted from here: this half is a model, which
//            holds because every pattern here either matches a single character (tried once at each position) or is anchored at its
//            start (tried once), so each call reads its string once.
// On the production path this is one property increment per visit and no call: parseUrl's answers and order of growth are unchanged.
function parseTallied(text, base, tally) {
  if (typeof text !== 'string') throw supportError(SUPPORT_CODES.NOT_TEXT, 'the URL is a string');
  if (base !== undefined && typeof base !== 'string') throw supportError(SUPPORT_CODES.NOT_TEXT, 'the base URL is a string when given');
  let baseRecord = null;
  if (base !== undefined) {
    // As `new URL(text, base)`: a base that does not parse fails the whole parse, whatever the text.
    baseRecord = basicParse(base, null, tally);
    if (baseRecord === null) return null;
  }
  const url = basicParse(text, baseRecord, tally);
  return url === null ? null : factsOf(url);
}

/**
 * A `url` port (engine/ports/url.js) over this parser, for a host that has none of its own.
 * @returns {Readonly<{ parse: typeof parseUrl }>}
 */
const createEngineUrl = () => Object.freeze({ parse: (text, base) => parseUrl(text, base) });

/**
 * The tally of parsing `text` against `base` (parseTallied): `visits`, counted in its input-sized scanner loops as they turn;
 * `charged`, the lengths handed to selected built-in passes; and `steps`, their sum. Counts, not times, so a test can hold them to a
 * bound in the input's length on any machine - a regression signal, not a complete count of the parse's work.
 * @param {string} text
 * @param {string} [base]
 * @returns {{ steps: number, visits: number, charged: number } & ({ answer: object | null } | { refused: string })}
 */
function measureParse(text, base) {
  const tally = { visits: 0, charged: 0 };
  const work = () => ({ steps: tally.visits + tally.charged, visits: tally.visits, charged: tally.charged });
  try {
    const answer = parseTallied(text, base, tally);
    return { answer, ...work() };
  } catch (error) {
    if (!error || error.code !== SUPPORT_CODES.URL_OUTSIDE_GRAMMAR) throw error;
    return { refused: error.details.reason, ...work() };
  }
}
module.exports = { parseUrl, createEngineUrl, measureParse };
