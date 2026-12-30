'use strict';

// A change set's answer, read ONCE by a grammar of a COMPLETE, consistently framed answer - the one reading of it (WriteEvidence's issuer
// calls it, and nothing else does). The outer headers `{ 'content-type': 'multipart/mixed; boundary=batchresponse_1' }` and the body (\r\n shown):
//   --batchresponse_1\r\nContent-Type: multipart/mixed; boundary=changesetresponse_1\r\n\r\n--changesetresponse_1\r\nContent-Type: application/http\r\n
//   Content-Transfer-Encoding: binary\r\nContent-ID: 1\r\n\r\nHTTP/1.1 400 Bad Request\r\nContent-Type: application/json\r\n\r\n{"error":{...}}\r\n
//   --changesetresponse_1--\r\n--batchresponse_1--\r\n
// The body: that boundary's opening delimiter, ONE part whose headers, unfolded (RFC 5322 section 2.2.3), state ONE Content-Type, `multipart/mixed`
// with ONE boundary (RFC 9110 section 8.3.1; token or quoted); one part or more, each stating ONE Content-Type, `application/http`, and ONE
// Content-ID, a whole number from 1 (no id twice), then a blank line, one `HTTP/1.1 <3 digits>` status line, its headers, a blank line and a body;
// the change set's closing delimiter, then the batch's. Every MIME part (RFC 2046 section 5.1) states no Content-Length, no transfer or content
// coding and at most one Content-Transfer-Encoding, `binary`, `7bit` or `8bit` (RFC 2045 section 6.1); every operation no transfer or content
// coding and at most one Content-Length, the UTF-8 bytes of its body (line breaks only after them). Any other line that opens like a delimiter, a
// second status line, or a header line that is no header (RFC 5322: printable ASCII but `:`), is not accepted. Answers `{ framed, parts, bodies }`
// (`parts` a list of `{ id, status, error }`, errorRecord of each body; `bodies` the [from, to) lines of `text`, split after each \n, that hold
// each operation's body), else null. `framed` only when the outer framing holds (framingOf), names the boundary of the body's first delimiter, the
// body opens with it and ends with the batch's closing delimiter and at most one line break, no delimiter is followed by anything but the spaces
// and tabs RFC 2046 section 5.1.1 lets a sender pad it with (transport-padding), and every operation is
// framed exactly: each of its own header names an HTTP token (RFC 9110 section 5.1, section 5.6.2; `Bad@Name: 1` is none) and a Content-Length
// it states counts its body to the delimiter's own line break. Only a framed reading proves anything (WriteEvidence's `parts`); an unframed one
// may only keep a success's quiet wording (`succeeded`), after its read - so an operation framed loosely keeps the wording it always had.
const HEADER_LINE = /^[!-9;-~]+:/;
function headersOf(lines) {
  const heads = [];
  for (const line of lines) {
    if (/^[ \t]/.test(line) && heads.length) heads[heads.length - 1] += ` ${line.trim()}`;
    else if (HEADER_LINE.test(line)) heads.push(line);
    else return null;
  }
  return heads;
}
const headerValues = (heads, name) => heads.filter((h) => h.slice(0, h.indexOf(':')).toLowerCase() === name).map((h) => h.slice(h.indexOf(':') + 1).trim());
const TOKEN = "[!#$%&'*+.^_`|~0-9A-Za-z-]+";
const FIELD_LINE = new RegExp(`^${TOKEN}:`);
const MEDIA = new RegExp(`^(${TOKEN}/${TOKEN})((?:[ \\t]*;[ \\t]*${TOKEN}=(?:${TOKEN}|"(?:[^"\\\\\\r\\n]|\\\\.)*"))*)[ \\t]*$`);
const PARAM = new RegExp(`;[ \\t]*(${TOKEN})=(${TOKEN}|"(?:[^"\\\\\\r\\n]|\\\\.)*")`, 'g');
// The boundary of ONE media type value of `type` that names exactly one (bcharsnospace, RFC 2046 section 5.1.1), else null.
function boundaryIn(values, type) {
  const media = values.length === 1 ? MEDIA.exec(values[0]) : null;
  if (!media || media[1].toLowerCase() !== type) return null;
  const said = [...media[2].matchAll(PARAM)].filter((p) => p[1].toLowerCase() === 'boundary').map((p) => p[2].replace(/^"(.*)"$/, '$1').replace(/\\(.)/g, '$1'));
  return said.length === 1 && /^[0-9A-Za-z'()+_,./:=?-]{1,70}$/.test(said[0]) ? said[0] : null;
}
const identityOnly = (values) => values.every((v) => v.split(',').every((t) => t.trim().toLowerCase() === 'identity'));
const plainPart = (heads) => !headerValues(heads, 'content-length').length && !headerValues(heads, 'transfer-encoding').length && identityOnly(headerValues(heads, 'content-encoding'))
  && headerValues(heads, 'content-transfer-encoding').length <= 1 && headerValues(heads, 'content-transfer-encoding').every((v) => /^(binary|7bit|8bit)$/i.test(v));
// The values of the four outer framing fields read, by lower-cased name, each an own data string or a list of them (no getter run); null for any
// other, and for headers that name a field that is no token (RFC 9110 section 5.1).
function outerFields(headers) {
  const out = Object.fromEntries(['content-type', 'content-encoding', 'transfer-encoding', 'content-length'].map((name) => [name, []]));
  try {
    for (const key of Reflect.ownKeys(headers)) {
      if (typeof key === 'string' && !new RegExp(`^${TOKEN}$`).test(key)) return null;
      const name = typeof key === 'string' ? key.toLowerCase() : null;
      if (name === null || !Object.hasOwn(out, name)) continue;
      const d = Reflect.getOwnPropertyDescriptor(headers, key);
      const size = d && 'value' in d && Array.isArray(d.value) ? Reflect.getOwnPropertyDescriptor(d.value, 'length').value : null;
      const list = size === null ? [d] : Array.from({ length: size }, (_, i) => Reflect.getOwnPropertyDescriptor(d.value, i));
      if (!list.every((x) => x && 'value' in x && typeof x.value === 'string')) return null;
      out[name].push(...list.map((x) => x.value));
    }
  } catch { return null; }
  return out;
}
const utf8Bytes = (text) => { let n = 0; for (const ch of text) { const c = ch.codePointAt(0); n += c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4; } return n; };
// What an operation's body leaves past the length it states ('' when it states none), else null: not counted as stated, or more than line breaks.
function counted(heads, body) {
  const lengths = headerValues(heads, 'content-length');
  if (headerValues(heads, 'transfer-encoding').length || !identityOnly(headerValues(heads, 'content-encoding')) || lengths.length > 1) return null;
  if (!lengths.length) return '';
  if (!/^\d{1,9}$/.test(lengths[0])) return null;
  let [n, i] = [0, 0];
  for (const ch of body) { if (n >= Number(lengths[0])) break; n += utf8Bytes(ch); i += ch.length; }
  return n === Number(lengths[0]) && /^[\r\n]*$/.test(body.slice(i)) ? body.slice(i) : null;
}
// The outer framing of an answer, held to its own bytes: null unless its headers are readable (outerFields), name at most one Content-Type, one
// Content-Encoding at most, `identity`, at most one Transfer-Encoding, `chunked` once (undone by the HTTP layer), and at most one Content-Length,
// digits only, with no Transfer-Encoding beside it, equal to the bytes of the body (`length` when the transport counted them, else the UTF-8 bytes
// of `text`); else `{ type, values }` - the media type, lower-cased (null when none is declared), and the Content-Type values.
function framingOf(headers, text, length) {
  const f = headers !== null && typeof headers === 'object' ? outerFields(headers) : null;
  const once = (values, token) => values.length === 0 || (values.length === 1 && values[0].trim().toLowerCase() === token);
  if (!f || f['content-type'].length > 1 || !once(f['transfer-encoding'], 'chunked') || !once(f['content-encoding'], 'identity')) return null;
  const size = Number.isInteger(length) ? length : typeof text === 'string' ? utf8Bytes(text) : -1;
  const cl = f['content-length'];
  if (cl.length > 1 || (cl.length === 1 && (f['transfer-encoding'].length || !/^\d{1,15}$/.test(cl[0]) || Number(cl[0]) !== size))) return null;
  const media = f['content-type'].length ? MEDIA.exec(f['content-type'][0]) : [null, null];
  return media ? { type: media[1] && media[1].toLowerCase(), values: f['content-type'] } : null;
}

// The `MetadataId` a part's body (parsed here, so its own data) states: its text, null when it is there and is no text (`{ "MetadataId": 42 }` states an id
// that is not one), undefined when the body names none.
const statedId = (body) => (body !== null && typeof body === 'object' && Object.hasOwn(body, 'MetadataId') ? (typeof body.MetadataId === 'string' ? body.MetadataId : null) : undefined);
// Take the request module's body readers so the change-set grammar needs no dependency on the module that binds it.
function changeSetAnswerOf(errorRecord, jsonOf) {
  function changeSetOf(text, frame) {
    const named = frame && frame.type === 'multipart/mixed' ? boundaryIn(frame.values, 'multipart/mixed') : null;
    if (typeof text !== 'string') return null;
    const raw = text.split(/(?<=\n)/);
    const lines = raw.map((line) => line.replace(/\r?\n$/, '').replace(/\r$/, ''));
    let at = 0;
    const blank = () => { while (at < lines.length && lines[at].trim() === '') at += 1; };
    const until = (stop) => { const from = at; while (at < lines.length && !stop(lines[at])) at += 1; return at < lines.length ? lines.slice(from, at) : null; };
    blank();
    const outer = /^--([0-9A-Za-z'()+_,./:=?-]{1,70})$/.exec((lines[at] || '').trimEnd());
    if (!outer || outer[1].endsWith('--')) return null;
    // A delimiter's line without its padding: any other white space after it, a vertical tab say, stays and is no delimiter's.
    const bare = (line) => line.replace(/[ \t]+$/, '');
    const [opening, closing] = [raw[0], raw[raw.length - 1]];
    const framed = outer[1] === named && opening.endsWith('\r\n') && bare(opening.slice(0, -2)) === `--${named}`
      && raw.length > 1 && raw[raw.length - 2].endsWith('\r\n') && bare(closing.replace(/\r\n$/, '')) === `--${named}--`;
    at += 1;
    const top = headersOf(until((line) => line.trim() === '') || [null]);
    const inner = top && plainPart(top) ? boundaryIn(headerValues(top, 'content-type'), 'multipart/mixed') : null;
    if (!inner || inner === outer[1]) return null;
    const [B, C] = [`--${outer[1]}`, `--${inner}`];
    const delimiter = (line) => line.startsWith(B) || line.startsWith(C);
    blank();
    if ((lines[at] || '').trimEnd() !== C) return null;
    const [parts, bodies, made] = [[], [], []];
    const ids = new Set();
    let exact = true;
    for (;;) {
      const from = (at += 1);
      const body = until(delimiter);
      if (!body) return null;
      const close = lines[at].trimEnd();
      if (close !== C && close !== `${C}--`) return null;
      const end = body.findIndex((line) => line.trim() === '');
      const heads = end < 0 ? null : headersOf(body.slice(0, end));
      const [type, id] = heads ? [headerValues(heads, 'content-type'), headerValues(heads, 'content-id')] : [[], []];
      const media = type.length === 1 ? MEDIA.exec(type[0]) : null;
      if (!media || media[1].toLowerCase() !== 'application/http' || !plainPart(heads) || id.length !== 1 || !/^[1-9]\d{0,5}$/.test(id[0]) || ids.has(Number(id[0]))) return null;
      ids.add(Number(id[0]));
      const status = /^HTTP\/1\.1 (\d{3})(?: [^\r\n]*)?$/.exec(body[end + 1] || '');
      const rest = body.slice(end + 2);
      const gap = rest.findIndex((line) => line.trim() === '');
      const own = headersOf(gap < 0 ? rest : rest.slice(0, gap));
      const bytes = gap < 0 ? '' : raw.slice(from + end + 3 + gap, at).join('').replace(/\r?\n$/, '');
      const left = own ? counted(own, bytes) : null;
      if (!status || left === null || (gap < 0 ? [] : rest.slice(gap + 1)).some((line) => /^HTTP\/\d/.test(line))) return null;
      exact = exact && left === '' && own.every((h) => FIELD_LINE.test(h));
      if (gap >= 0) bodies.push([from + end + 3 + gap, at]);
      parts.push({ id: Number(id[0]), status: Number(status[1]), error: gap < 0 ? null : errorRecord(jsonOf(rest.slice(gap + 1).join('\n').trim())) });
      // Where the operation's own answer names what it made (insert-outcome.js createdIdentity): the text of its two id headers and of its body's id.
      made.push({ id: Number(id[0]), places: [...headerValues(own, 'odata-entityid'), ...headerValues(own, 'location')], stated: statedId(gap < 0 ? null : jsonOf(rest.slice(gap + 1).join('\n').trim())) });
      if (close !== C) break;
    }
    at += 1;
    blank();
    if ((lines[at] || '').trimEnd() !== `${B}--`) return null;
    at += 1;
    blank();
    return at === lines.length && parts.length ? { framed: framed && exact && lines.every((line) => !delimiter(line) || bare(line) === line.trimEnd()), parts, bodies, made } : null;
  }
  return { framingOf, changeSetOf };
}

module.exports = { changeSetAnswerOf };
