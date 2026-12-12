'use strict';
// The text readers of a protected create set's change set (managed-create-batch.js): the multipart walk of a $batch that
// holds exactly one change set, the flat JSON object scanner, and the member-name repeat check of an answer's body. Each
// reads only the text it is handed, and a framing fault is thrown as Malformed, which the batch rules turn into a
// refusal (a request) or into `unknown` (an answer). What the frames look like, and why each rule holds, is said in
// managed-create-batch.js.

const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

const UUID = '[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}';
// One header line: an RFC 9110 token name, a colon, optional spaces and a value that neither starts nor ends with a
// space. A folded continuation line starts with a space and does not match; tabs and other controls are refused for the
// whole text before any line is read.
const HEADER_LINE = /^([A-Za-z0-9!#$%&'*+.^_`|~-]+):[ ]*([^ ](?:.*[^ ])?)$/;
const CONTROLS = /[\u0000-\u0009\u000b\u000c\u000e-\u001f\u007f]/;
const MAX_HEADERS = 64;

// A framing fault while reading; the request side turns it into a refusal, the answer side into `unknown`.
class Malformed extends Error {}
const malformed = (why) => new Malformed(why);

// The lines of a multipart text, with one line ending used throughout: CRLF, or LF when no CR appears at all. A bare CR,
// a mix of the two or any other control character refuses the whole text. The one final line ending is dropped; any
// more is an epilogue the walk below refuses.
function linesOf(text) {
  if (typeof text !== 'string' || CONTROLS.test(text)) return null;
  const crlf = text.includes('\r');
  if (crlf && /\r(?!\n)|(?<!\r)\n/.test(text)) return null;
  const lines = text.split(crlf ? '\r\n' : '\n');
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

// `multipart/mixed;boundary=X`, with ordinary spaces around ';' and '=' (as the client's own multipart reader allows)
// and X quoted or not; any other type, a second parameter, an escape or an empty boundary answers null.
function multipartBoundary(value) {
  const m = /^multipart\/mixed[ ]*;[ ]*boundary[ ]*=[ ]*("?)([A-Za-z0-9_-]+)\1[ ]*$/i.exec(String(value));
  return m ? m[2] : null;
}

// One header block, up to and including its blank line: names are compared case-insensitively and may appear once.
function headerBlock(lines, i, collides) {
  const list = [];
  const map = new Map();
  for (; i < lines.length; i++) {
    const line = lines[i];
    if (line === '') return { list, map, next: i + 1 };
    const m = HEADER_LINE.exec(line);
    if (!m || collides(line)) throw malformed('a header line is not one well-formed header');
    const lower = m[1].toLowerCase();
    if (map.has(lower)) throw malformed('a header appears twice');
    if (list.length >= MAX_HEADERS) throw malformed('too many headers');
    map.set(lower, m[2]);
    list.push({ name: m[1], value: m[2] });
  }
  throw malformed('a header block has no end');
}

/**
 * Walk one batch holding exactly one change set: `--<outer>_<uuid>`, its one Content-Type header naming the
 * `<inner>_<uuid>` boundary, the change set's parts, `--<inner>_<uuid>--`, `--<outer>_<uuid>--` and nothing after it.
 * Each part is its three MIME headers, one start line, an HTTP header block and the body lines up to the next delimiter
 * line. A delimiter is matched only as a whole line; a boundary anywhere else in the text is a collision and refuses it.
 * Answers { boundary, parts: [{ contentId, start, headers, bodyLines }] } or throws Malformed.
 */
function walk(text, { outer, inner, limit, ordered }) {
  const lines = linesOf(text);
  if (!lines) throw malformed('its line endings are not one kind throughout, or it holds a control character');
  const open = new RegExp(`^--(${outer}_${UUID})$`).exec(lines[0] || '');
  if (!open) throw malformed('it does not open with its batch boundary');
  const B = open[1];
  const top = headerBlock(lines, 1, (line) => line.includes(`--${B}`));
  const C = top.list.length === 1 && top.map.has('content-type') ? multipartBoundary(top.map.get('content-type')) : null;
  if (!C || !new RegExp(`^${inner}_${UUID}$`).test(C)) throw malformed('its one part is not exactly one change set');
  const delim = `--${C}`;
  const close = `--${C}--`;
  const collides = (line) => line.includes(delim) || line.includes(`--${B}`);
  let i = top.next;
  if (lines[i] !== delim) throw malformed('the change set does not open with its boundary');
  i += 1;
  const parts = [];
  for (;;) {
    if (parts.length >= limit) throw malformed('it holds more parts than the set prepared');
    const mime = headerBlock(lines, i, collides);
    const id = mime.map.get('content-id');
    if (mime.list.length !== 3 || String(mime.map.get('content-type')).toLowerCase() !== 'application/http'
      || String(mime.map.get('content-transfer-encoding')).toLowerCase() !== 'binary' || !/^[1-9][0-9]{0,3}$/.test(String(id))) {
      throw malformed('a part does not have exactly the MIME headers of one HTTP operation');
    }
    const contentId = Number(id);
    if (ordered && contentId !== parts.length + 1) throw malformed('its Content-IDs are not 1..N in order');
    i = mime.next;
    const start = lines[i];
    if (start === undefined || start === '' || collides(start)) throw malformed('a part has no start line');
    const http = headerBlock(lines, i + 1, collides);
    i = http.next;
    const bodyLines = [];
    while (i < lines.length && lines[i] !== delim && lines[i] !== close) {
      if (collides(lines[i])) throw malformed('a body holds a boundary');
      bodyLines.push(lines[i]);
      i += 1;
    }
    if (i >= lines.length) throw malformed('the change set has no end');
    parts.push({ contentId, start, headers: http, bodyLines });
    i += 1;
    if (lines[i - 1] === close) break;
  }
  if (lines[i] !== `--${B}--` || i + 1 !== lines.length) throw malformed('the batch does not end right after its one change set');
  return { boundary: B, parts };
}

// A JSON scanner for one flat object: `{ "key": scalar, ... }` with unique keys and string, number, boolean or null
// values. JSON.parse alone keeps the last of two equal keys, which would let a request or an answer say two things at
// once, and would accept nested values the shapes below never carry. Answers the object (own properties only, a key
// such as "__proto__" included as data) or null.
const JSON_WS = /[ \t\n\r]*/y;
const JSON_STRING = /"(?:[^"\\\u0000-\u001f]|\\(?:["\\/bfnrt]|u[0-9A-Fa-f]{4}))*"/y;
const JSON_SCALAR = /"(?:[^"\\\u0000-\u001f]|\\(?:["\\/bfnrt]|u[0-9A-Fa-f]{4}))*"|-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?|true|false|null/y;
function flatJson(text) {
  if (typeof text !== 'string') return null;
  let at = 0;
  const take = (re) => {
    re.lastIndex = at;
    const m = re.exec(text);
    if (!m) return null;
    at = re.lastIndex;
    return m[0];
  };
  const ch = (c) => {
    take(JSON_WS);
    if (text[at] !== c) return false;
    at += 1;
    return true;
  };
  const out = {};
  if (!ch('{')) return null;
  take(JSON_WS);
  if (!ch('}')) {
    for (;;) {
      take(JSON_WS);
      const k = take(JSON_STRING);
      if (k === null || !ch(':')) return null;
      take(JSON_WS);
      const v = take(JSON_SCALAR);
      if (v === null) return null;
      const key = JSON.parse(k);
      if (own(out, key)) return null;
      Object.defineProperty(out, key, { value: JSON.parse(v), enumerable: true, writable: true, configurable: true });
      if (ch(',')) continue;
      if (ch('}')) break;
      return null;
    }
  }
  take(JSON_WS);
  return at === text.length ? out : null;
}

// Every object of a JSON text, as { path, names }: the member names it holds, DECODED and in order, and where it sits
// (the member names and array indexes that lead to it; [] for the top object). JSON.parse keeps only the LAST of two
// members of one name, and names are compared after their escapes are decoded, so all of these read as one id to
// JSON.parse while their text carries two:
//   {"customapi\u0069d":"<other>","customapiid":"<guid>"}                      a key spelled twice
//   {"CustomAPIRequestParameters":[{"customapirequestparameterid":"<other>","uniquename":"p","customapirequestparameterid":"<guid>"}]}
//   {"CustomAPIRequestParameters":[{...<other>...}],"CustomAPIRequestParameters":[{...<guid>...}]}   a navigation property twice
// Called only on text JSON.parse accepted, so the text is well-formed: a string token runs to the first quote that no
// backslash escapes, and JSON.parse decodes that token exactly as it decoded the member name.
// See: https://www.rfc-editor.org/rfc/rfc8259#section-4 (names SHOULD be unique; parsers differ when they are not)
function objectsOf(text) {
  const found = [];
  let i = 0;
  const ws = () => { while (i < text.length && ' \t\r\n'.includes(text[i])) i += 1; };
  const string = () => {
    const start = i;
    i += 1;
    while (text[i] !== '"') i += text[i] === '\\' ? 2 : 1;
    i += 1;
    return JSON.parse(text.slice(start, i));
  };
  const value = (path) => {
    ws();
    if (text[i] === '{') {
      i += 1;
      const names = [];
      ws();
      if (text[i] === '}') i += 1;
      else {
        for (;;) {
          ws();
          const name = string();
          ws();
          i += 1; // the colon
          value([...path, name]);
          names.push(name);
          ws();
          if (text[i++] !== ',') break;
        }
      }
      found.push({ path, names });
    } else if (text[i] === '[') {
      i += 1;
      ws();
      if (text[i] === ']') { i += 1; return; }
      for (let n = 0; ; n += 1) {
        value([...path, n]);
        ws();
        if (text[i++] !== ',') break;
      }
    } else if (text[i] === '"') {
      string();
    } else {
      while (i < text.length && !',}] \t\r\n'.includes(text[i])) i += 1;
    }
  };
  value([]);
  return found;
}

// Whether an object the identity of an answer is read from repeats a member name: the body itself (its primary key,
// and each child navigation property, may be one of the repeats) or an element of a child array the descriptor names
// (its key and its match fields). Any repeat there makes the answer ambiguous, whichever name it is. Objects deeper in
// the body (an expanded lookup) are never read for identity, so a repeat there changes nothing. A text too deeply
// nested to scan is ambiguous as well: the answer fails closed to unknown.
function memberNameRepeats(text, arrays) {
  let objects;
  try { objects = objectsOf(text); } catch { return true; }
  return objects.some(({ path, names }) => new Set(names).size !== names.length
    && (path.length === 0 || (path.length === 2 && arrays.includes(path[0]) && typeof path[1] === 'number')));
}

module.exports = { UUID, Malformed, multipartBoundary, walk, flatJson, memberNameRepeats };
