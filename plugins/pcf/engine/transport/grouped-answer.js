'use strict';
// What a grouped (`$batch`) answer says about the REQUEST it answers, for the two decisions the HTTP client takes on one (http-client.js): whether a
// change set the answer says was throttled may be sent again, and whether a refusal whose body came in chunks can be read - and for the one the sockets take:
// whether its text can stand for the bytes that came (groupedBody). All rest on the one grammar
// of a complete, exactly framed answer (change-set-answer.js); an answer that is anything else is left as it came, which every reader takes as unknown.
// Loaded only for an answer that asks one of them, so a healthy request loads nothing more. No Node API; copied into the pcf plugin.
const { RAW_ANSWER } = require('./answer-evidence.js');
const { UTF8_MODES, decodeUtf8, encodeUtf8 } = require('../support/utf8.js');
const { bytesView } = require('../support/bytes.js');
// The grammar is asked for the parts' ids and statuses only.
const { framingOf, changeSetOf } = require('./change-set-answer.js').changeSetAnswerOf(() => null, () => null);

// The Content-IDs of the operations of a `$batch` request that is ONE change set, else none: with a second one, or an operation beside it, an answer about one
// says nothing of the other, which may be committed. The request, its first delimiter the batch's (abridged):
//   --batch_1\r\nContent-Type: multipart/mixed;boundary=changeset_1\r\n\r\n--changeset_1\r\nContent-Type: application/http\r\nContent-ID: 1\r\n\r\nPOST ... HTTP/1.1
function requestIds(sent) {
  const ids = new Set();
  const open = typeof sent === 'string' ? /^(--[^\r\n]+)\r?\n((?:[^\r\n]+\r?\n)+)/.exec(sent) : null;
  const set = open && /^Content-Type:[ \t]*multipart\/mixed[ \t]*;[ \t]*boundary="?([^"\s;]+)"?[ \t]*\r?$/im.exec(open[2]);
  if (!set || sent.split(/\r?\n/).filter((line) => line.trimEnd() === open[1]).length !== 1) return ids;
  for (const block of sent.matchAll(/^--([^\r\n]+)\r?\n((?:[^\r\n]+\r?\n)+)/gm)) {
    const id = block[1].trimEnd() === set[1] ? /^Content-ID:[ \t]*(\d{1,6})[ \t]*\r?$/im.exec(block[2]) : null;
    if (id) ids.add(Number(id[1]));
  }
  return ids;
}

// Whether each operation's body - its error message - is UTF-8 in the bytes an answer came as. `bodies` are the [from, to) lines of `text` (split after each \n) that
// hold them (change-set-answer.js): a line feed is never inside a UTF-8 sequence nor taken into a replacement, so the bytes split at each 0x0A line for line as the
// text does. Only the bodies are held to it: a header value may carry any octet (obs-text, RFC 9110 section 5.5).
function bodiesUtf8(bytes, text, bodies) {
  const { view, length } = bytesView(bytes);
  const starts = [0];
  for (let i = 0; i < length; i += 1) if (view[i] === 0x0a) starts.push(i + 1);
  const lines = text.split(/(?<=\n)/);
  const at = ([from, to]) => new Uint8Array(view.buffer, view.byteOffset + starts[from], starts[to] - starts[from]);
  return bodies.every((span) => span[1] < starts.length && decodeUtf8(at(span), UTF8_MODES.FATAL_KEEP_BOM) === lines.slice(span[0], span[1]).join(''));
}

/**
 * The body a socket hands on for a `$batch` answer it received as `bytes` and decoded, with replacement, as `text`: the text, or the BYTES when an operation's body
 * holds octets that are not UTF-8 (or no part can be told apart). An `FF` decodes to the U+FFFD a server may have sent, so from the text alone a damaged answer reads
 * as a refusal although its rows were saved; the SDK, and every reader here, takes a body of bytes for an unknown outcome. Asked only of a text that holds a U+FFFD.
 */
function groupedBody(bytes, text, headers) {
  if (decodeUtf8(bytes, UTF8_MODES.FATAL_KEEP_BOM) !== null) return text;
  const read = changeSetOf(text, framingOf(headers, text, bytes.byteLength));
  return read !== null && bodiesUtf8(bytes, text, read.bodies) ? text : bytes;
}

// The answer as the port received it: every header line and the bytes where the port kept them (answer-evidence.js RAW_ANSWER), else what the client was given.
function received(res) {
  const raw = res[RAW_ANSWER];
  return { headers: raw ? raw.headers : res.headers, bytes: raw && raw.bytes instanceof Uint8Array ? raw.bytes : null };
}

// The parts of `text` when it is one exactly framed change-set answer, under the boundary `headers` declare, whose every part names an operation of `sent`; else null.
function partsFor(headers, text, length, sent) {
  const read = changeSetOf(text, framingOf(headers, text, length));
  const ids = read && read.framed ? requestIds(sent) : null;
  return ids && read.parts.every((part) => ids.has(part.id)) ? read.parts : null;
}

// Whether an answer says it is, or starts like, a multipart one: its Content-Type, whatever its body, or a body that opens like a delimiter, one cut to `-` too.
const saysMultipart = (headers, body) => /^\s*-/.test(body) || Object.entries(headers || {}).some(([name, value]) => name.toLowerCase() === 'content-type' && [].concat(value).some((v) => /^\s*multipart\//i.test(v)));

/**
 * True when the answer `res`, whose status or parts say the request `sent` did not run, is the answer to it and says one thing. A multipart one is, by its
 * declared boundary and the operations its parts name (partsFor), under an outer status that is 200 or its parts' own: `HTTP 503` over parts that say 429 says
 * two. Any other, `HTTP 429 {"error":{...}}`, answers the request as a whole - unless it says it is multipart and has no such parts, which is one cut off.
 */
function answersRequest(res, sent) {
  const { headers, bytes } = received(res);
  if (!saysMultipart(headers, res.body)) return true;
  const parts = typeof res.body === 'string' ? partsFor(headers, res.body, bytes ? bytes.byteLength : undefined, sent) : null;
  return parts !== null && parts.every((part) => part.status === parts[0].status) && [200, parts[0].status].includes(res.statusCode);
}

// The statuses that say the service refused the operation. Not 408, 425 or 429, which ask for another send, nor a 5xx, which may follow a write.
const isRefusal = (status) => status >= 400 && status <= 499 && status !== 408 && status !== 425 && status !== 429;

// The answer up to the end of its first operation's headers: the batch's delimiter and headers, the change set's delimiter ([1]) and the part's headers, the
// status line, and the operation's own headers ([2]). `[^\r\n]+` is a line that is not blank, so each block ends at its blank line.
const HEAD = /^--[^\r\n]+\r\n(?:[^\r\n]+\r\n)+\r\n(--[^\r\n]+)\r\n(?:[^\r\n]+\r\n)+\r\nHTTP\/1\.1 \d{3}[^\r\n]*\r\n((?:[^\r\n]+\r\n)+)\r\n/;

// Whether `text` is the service's error, whole: `{ "error": { "code": "0x80040220", "message": "..." } }`, or the envelope some surfaces spell `Error`. A stream can be
// whole and what it carries be cut off (`{"error":`), and a body that is no error says no more than its status line.
function isErrorBody(text) {
  let body;
  try { body = JSON.parse(text); } catch { return false; }
  const said = body !== null && typeof body === 'object' ? [body.error, body.Error].filter((e) => e !== undefined) : [];
  return said.length === 1 && said[0] !== null && typeof said[0] === 'object' && typeof said[0].message === 'string' && said[0].message.trim() !== '';
}

// Validate but discard chunk extensions and trailers; neither may supply or replace a response header.
// RFC 9112 section 7.1: `50;trace="one;two"\r\n<data>\r\n0\r\nX-Trace: one\r\n\r\n`.
// https://www.rfc-editor.org/rfc/rfc9112.html#section-7.1
const TOKEN = "[!#$%&'*+.^_`|~0-9A-Za-z-]+";
const QUOTED = '"(?:[^\\x00-\\x08\\x0a-\\x1f\\x22\\x5c\\x7f]|\\\\[^\\x00-\\x08\\x0a-\\x1f\\x7f])*"';
const CHUNK_LINE = new RegExp(`^([0-9A-Fa-f]{1,8})(?:[ \\t]*;[ \\t]*${TOKEN}(?:[ \\t]*=[ \\t]*(?:${TOKEN}|${QUOTED}))?)*$`);
const TRAILER = new RegExp(`^${TOKEN}:[^\\x00-\\x08\\x0a-\\x1f\\x7f]*$`);

function unchunk(view, at) {
  const breakAt = (i) => view[i] === 13 && view[i + 1] === 10;
  const readLine = (from) => {
    let end = from;
    while (end < view.length && !breakAt(end)) end += 1;
    if (end >= view.length) return null;
    return { text: decodeUtf8(view.subarray(from, end), UTF8_MODES.FATAL_KEEP_BOM), next: end + 2 };
  };
  const data = [];
  for (;;) {
    const line = readLine(at);
    const size = line?.text?.match(CHUNK_LINE);
    if (!size) return null;
    const [from, to] = [line.next, line.next + parseInt(size[1], 16)];
    if (to === from) {
      for (let trailerAt = from; ;) {
        const trailer = readLine(trailerAt);
        if (trailer?.text === '') return { data: Uint8Array.from(data), end: trailer.next };
        if (!trailer?.text || !TRAILER.test(trailer.text)) return null;
        trailerAt = trailer.next;
      }
    }
    if (!breakAt(to)) return null;
    for (let i = from; i < to; i += 1) data.push(view[i]);
    at = to + 2;
  }
}

// `headers` with the length they state, if any, made the length of the new body.
const relengthed = (headers, length) => Object.fromEntries(Object.entries(headers).map(([name, value]) => [name,
  name.toLowerCase() !== 'content-length' ? value : Array.isArray(value) ? [String(length)] : String(length)]));

/**
 * `res` with the chunk framing taken off the ONE operation it answers, when that operation is a refusal of one the request `sent`:
 *   HTTP/1.1 403 Forbidden\r\nContent-Type: application/json\r\nTransfer-Encoding: chunked\r\n\r\n50\r\n{"error":{...}}\r\n0\r\n\r\n
 * A change set is atomic and answers its refusal with the single part that failed, so such an answer is a plain "no" - but its reader takes any part with a
 * transfer coding for one that may be cut off, and says the outcome is unknown. What was cut off is told apart here, by the chunks themselves: only an answer
 * that is UTF-8, framed exactly before and after, with a stream that is whole and carries the service's error, is rewritten - and only for a request that is one
 * change set. Any other - a success, two parts, a 429 or 5xx, a stream that is
 * cut, a part that also counts its body - is returned as it came, and stays unknown. The outer status of such an answer is 200, or the refusal's own.
 */
function readableRefusal(res, sent) {
  const { headers, bytes } = received(res);
  if (typeof res.body !== 'string') return res;
  const { view } = bytesView(bytes || encodeUtf8(res.body));
  const outer = framingOf(headers, res.body, view.length);
  if (!outer || decodeUtf8(view, UTF8_MODES.FATAL_KEEP_BOM) !== res.body) return res;
  const head = HEAD.exec(res.body);
  if (!head) return res;
  const own = head[2].split('\r\n').slice(0, -1);
  const kept = own.filter((line) => !/^transfer-encoding:[ \t]*chunked[ \t]*$/i.test(line));
  if (kept.length !== own.length - 1 || own.some((line) => /^(?:[ \t]|content-length[ \t]*:)/i.test(line))) return res;
  const stream = unchunk(view, encodeUtf8(head[0]).length);
  if (!stream) return res;
  // The delimiter's own line break may be the stream's last one or follow it: the stream is whole either way.
  const rest = decodeUtf8(view.subarray(stream.end), UTF8_MODES.REPLACE).replace(/^\r\n/, '');
  const data = decodeUtf8(stream.data, UTF8_MODES.FATAL_KEEP_BOM);
  // Up to the delimiter only: the grammar reads what follows it, its padding included (partsFor below).
  if (data === null || !isErrorBody(data) || !rest.startsWith(`${head[1].replace(/[ \t]+$/, '')}--`)) return res;
  const lead = head[0].slice(0, head[0].length - head[2].length - 2);
  const body = `${lead}${kept.map((line) => `${line}\r\n`).join('')}\r\n${data}\r\n${rest}`;
  const rewritten = encodeUtf8(body);
  const parts = partsFor(relengthed(headers, rewritten.length), body, rewritten.length, sent);
  if (!parts || parts.length !== 1 || !isRefusal(parts[0].status) || ![200, parts[0].status].includes(res.statusCode)) return res;
  const out = { ...res, body, ...(res.headers ? { headers: relengthed(res.headers, rewritten.length) } : {}) };
  if (res[RAW_ANSWER]) Object.defineProperty(out, RAW_ANSWER, { value: Object.freeze({ headers: Object.freeze(relengthed(headers, rewritten.length)), bytes: bytes ? rewritten : null }) });
  return out;
}

module.exports = { answersRequest, readableRefusal, groupedBody };
