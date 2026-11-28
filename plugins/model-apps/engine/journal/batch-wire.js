'use strict';
// The OData `$batch` wire format, both ways, as plain text: the fenced transport builds a change set around a write and
// reads the answer back; it also reads a `$batch` the SDK built itself, to put the guard and the receipt inside it.
// See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/execute-batch-operations-using-web-api
//
// A request (CRLF line ends; the boundary is the caller's):
//   --batch_<b>
//   Content-Type: multipart/mixed;boundary=changeset_<c>
//
//   --changeset_<c>
//   Content-Type: application/http
//   Content-Transfer-Encoding: binary
//   Content-ID: 1
//
//   PATCH https://contoso.crm.dynamics.com/api/data/v9.2/contoso_runs(<id>) HTTP/1.1
//   Content-Type: application/json;type=entry
//   If-Match: W/"1234"
//
//   {"contoso_state":"running"}
//   --changeset_<c>--
//   --batch_<b>--
//
// An answer has the same shape with `batchresponse_` / `changesetresponse_` boundaries and `HTTP/1.1 <status> <reason>`
// status lines in place of request lines. Measured live: a change set that FAILED answers with the failing request's
// status as the OUTER status (412, 400, 500) and a multipart body that holds ONE part — the failing request's, with its
// Content-ID — and nothing of the other requests. A success answers 200 with one part per request. So the body is read
// whatever the outer status is. Some gateways fold `\r\n` to `\n`; the reader accepts both.

const CRLF = '\r\n';

/** Header lookup that ignores case, over a plain object. */
function header(headers, name) {
  if (!headers) return undefined;
  const lower = name.toLowerCase();
  for (const k of Object.keys(headers)) if (k.toLowerCase() === lower) return headers[k];
  return undefined;
}

/**
 * One change set inside one batch. `requests`: `{ method, url, headers?, body? }` with an absolute `url`; a body that is
 * not a string is sent as JSON. `batchId` / `changeSetId` are chosen by the caller (the engine has no random source);
 * they must not occur in any body, and this refuses rather than send a body that would cut the envelope.
 * @returns {{ contentType: string, body: string }}
 */
function buildChangeSetBatch({ batchId, changeSetId, requests }) {
  const b = `batch_${batchId}`;
  const c = `changeset_${changeSetId}`;
  const parts = requests.map((r, i) => renderRequestPart(r, c, r.contentId || i + 1, [b]));
  const body = `--${b}${CRLF}Content-Type: multipart/mixed;boundary=${c}${CRLF}${CRLF}${parts.join('')}--${c}--${CRLF}--${b}--${CRLF}`;
  return { contentType: `multipart/mixed;boundary=${b}`, body };
}

/**
 * One request part of a change set whose boundary is `c`, from its delimiter line through the CRLF that ends its body
 * (that CRLF belongs to the NEXT delimiter, RFC 2046 §5.1.1, so the body goes out exactly as given). `alsoForbidden`:
 * other boundaries the body must not hold. A body that holds one would cut the envelope, so this refuses it.
 */
function renderRequestPart(r, c, contentId, alsoForbidden = []) {
  const body = r.body === undefined || r.body === null ? '' : typeof r.body === 'string' ? r.body : JSON.stringify(r.body);
  if ([c, ...alsoForbidden].some((x) => body.includes(`--${x}`))) throw new TypeError('a request body holds the batch boundary; choose another batch id');
  const headers = { ...(r.headers || {}) };
  if (body && header(headers, 'Content-Type') === undefined) headers['Content-Type'] = 'application/json;type=entry';
  const lines = [`--${c}`, 'Content-Type: application/http', 'Content-Transfer-Encoding: binary', `Content-ID: ${contentId}`, '', `${r.method} ${r.url} HTTP/1.1`];
  for (const [k, v] of Object.entries(headers)) lines.push(`${k}: ${v}`);
  lines.push('', body);
  return lines.join(CRLF) + CRLF;
}

/** The boundary named in a Content-Type value (`multipart/mixed; boundary=xyz` or `boundary="xyz"`), or null. */
function boundaryOf(contentType) {
  const m = /boundary=(?:"([^"]+)"|([^";\s]+))/i.exec(String(contentType || ''));
  return m ? m[1] || m[2] : null;
}

/**
 * Where each part of the multipart text between `from` and `to` lies, as offsets into `text`, without copying or
 * changing a byte (RFC 2046 §5.1.1). A delimiter is `--<boundary>` at the start of a line, then optional transport
 * padding (spaces, tabs) and a line end; the line end BEFORE a delimiter belongs to the delimiter, not to the body.
 * For example, between `--b` delimiters:
 *   `…\r\n--b\r\nContent-ID: 1\r\n\r\nHTTP/1.1 204 OK\r\n\r\n\r\n--b--`  → one part `Content-ID: 1…204 OK\r\n\r\n`
 * CRLF is the standard; a gateway that folds it to LF is tolerated. A `--<boundary>` followed by anything but
 * padding is not a delimiter (the boundary is only a prefix of a longer token). Each span is
 * `{ delimAt, at, start, end }`: the delimiter (its line end before it included), its first dash, the part's first byte,
 * and the byte after its last. The array's `closeAt` is the closing delimiter's first dash; a text with none was cut,
 * so this throws.
 */
function partSpans(text, boundary, from = 0, to = text.length) {
  const marker = `--${boundary}`;
  const spans = [];
  let open = null;
  for (let i = text.indexOf(marker, from); i !== -1 && i < to; i = text.indexOf(marker, i + 1)) {
    if (i > from && text[i - 1] !== '\n') continue;
    const lead = i === from ? 0 : i - 1 > from && text[i - 2] === '\r' ? 2 : 1;
    const after = i + marker.length;
    if (text.startsWith('--', after)) {
      if (open) spans.push({ ...open, end: i - lead });
      spans.closeAt = i;
      return spans;
    }
    const eol = text.indexOf('\n', after);
    if (eol === -1 || eol >= to || /[^ \t]/.test(text.slice(after, eol).replace(/\r$/, ''))) continue;
    if (open) spans.push({ ...open, end: i - lead });
    open = { delimAt: i - lead, at: i, start: eol + 1 };
  }
  throw new TypeError(`a multipart body has no closing --${boundary}-- delimiter; it was cut`);
}

/** A head (header lines) and the rest after the first blank line; `restAt`: where the rest starts in `text`. */
function headAndRest(text) {
  const m = /\r?\n\r?\n/.exec(text);
  const head = m ? text.slice(0, m.index) : text;
  const restAt = m ? m.index + m[0].length : text.length;
  return { lines: head.split(/\r?\n/), rest: text.slice(restAt), restAt };
}

function readHeaders(lines) {
  const headers = {};
  for (const line of lines) {
    const i = line.indexOf(':');
    if (i > 0) headers[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
  }
  return headers;
}

/** An answer part's body: JSON parsed; any other text exactly as it came (its line ends and trailing bytes kept). */
function parseBody(text, headers) {
  if (text.trim() === '') return '';
  if (/json/i.test(headers['content-type'] || '') || /^\s*[{[]/.test(text)) {
    try { return JSON.parse(text); } catch { return text; }
  }
  return text;
}

/**
 * Every part of a batch answer (or request), change sets flattened in order:
 *   answer:  `{ contentId, changeSet, status, headers, body, text }` (`text`: the body's bytes as they came)
 *   request: `{ contentId, changeSet, method, url, headers, body }` (body as text, exactly as it came)
 * `changeSet` is the change set's ordinal (1, 2, …) or 0 for a part outside any change set.
 */
function parseBatch(text, boundary) {
  const out = [];
  let sets = 0;
  const all = String(text);
  const walk = (from, to, b, inSet) => {
    for (const span of partSpans(all, b, from, to)) {
      const part = all.slice(span.start, span.end);
      const { lines, rest, restAt } = headAndRest(part);
      const mime = readHeaders(lines);
      const inner = boundaryOf(mime['content-type']);
      if (inner && /multipart\/mixed/i.test(mime['content-type'])) {
        sets += 1;
        walk(span.start + restAt, span.end, inner, sets);
        continue;
      }
      const http = headAndRest(rest);
      const first = http.lines[0] || '';
      const headers = readHeaders(http.lines.slice(1));
      const contentId = mime['content-id'] !== undefined ? mime['content-id'] : headers['content-id'];
      const status = /^HTTP\/1\.1\s+(\d{3})/.exec(first);
      if (status) {
        out.push({ contentId: contentId === undefined ? undefined : String(contentId), changeSet: inSet, status: Number(status[1]), headers, body: parseBody(http.rest, headers), text: http.rest });
      } else {
        const req = /^(\w+)\s+(\S+)\s+HTTP\/1\.1/.exec(first);
        if (!req) throw new TypeError(`a batch part is neither a request nor an answer: ${first.slice(0, 80)}`);
        out.push({ contentId: contentId === undefined ? undefined : String(contentId), changeSet: inSet, method: req[1].toUpperCase(), url: req[2], headers, body: http.rest });
      }
    }
  };
  walk(0, all.length, boundary, 0);
  return out;
}

/**
 * The layout of a batch that is ONE change set and nothing else, by offsets into `text`: the change set's boundary,
 * its parts' spans (see partSpans) and where its closing delimiter starts. Null for any other shape. The fenced
 * transport uses it to put its own parts around the caller's without rebuilding (or touching a byte of) the caller's.
 */
function changeSetLayout(text, boundary) {
  const outer = partSpans(text, boundary);
  if (outer.length !== 1) return null;
  const { lines, restAt } = headAndRest(text.slice(outer[0].start, outer[0].end));
  const mime = readHeaders(lines);
  const inner = boundaryOf(mime['content-type']);
  if (!inner || !/multipart\/mixed/i.test(mime['content-type'])) return null;
  const spans = partSpans(text, inner, outer[0].start + restAt, outer[0].end);
  return { boundary: inner, spans, closeAt: spans.closeAt };
}

/** The boundary of a batch text from its first delimiter line, for an answer whose Content-Type was not kept. */
function sniffBoundary(text) {
  const m = /^\s*--([^\r\n]+)/.exec(String(text));
  return m ? m[1].trim() : null;
}

/**
 * Render an answer (the fake server's side): `parts` as from parseBatch, all inside one change set. `quote`: name the
 * boundaries quoted (`boundary="…"`), which RFC 2046 allows and a reader must accept.
 */
function renderChangeSetAnswer({ batchId, changeSetId, parts, quote = false }) {
  const b = `batchresponse_${batchId}`;
  const c = `changesetresponse_${changeSetId}`;
  const q = (x) => (quote ? `"${x}"` : x);
  const lines = [`--${b}`, `Content-Type: multipart/mixed; boundary=${q(c)}`, ''];
  for (const p of parts) {
    lines.push(`--${c}`, 'Content-Type: application/http', 'Content-Transfer-Encoding: binary', `Content-ID: ${p.contentId}`, '');
    lines.push(`HTTP/1.1 ${p.status} ${p.status < 300 ? 'OK' : 'Error'}`);
    for (const [k, v] of Object.entries(p.headers || {})) lines.push(`${k}: ${v}`);
    const body = p.body === undefined || p.body === '' ? '' : typeof p.body === 'string' ? p.body : JSON.stringify(p.body);
    if (body && header(p.headers, 'content-type') === undefined) lines.push('Content-Type: application/json; odata.metadata=minimal');
    lines.push('', body);
  }
  lines.push(`--${c}--`, `--${b}--`, '');
  return { contentType: `multipart/mixed; boundary=${q(b)}`, body: lines.join(CRLF) };
}

/** The MIME headers of one part (lower-case names), e.g. its `content-id`. */
const partHeaders = (text, span) => readHeaders(headAndRest(text.slice(span.start, span.end)).lines);

module.exports = { buildChangeSetBatch, renderRequestPart, parseBatch, partSpans, partHeaders, changeSetLayout, boundaryOf, sniffBoundary, renderChangeSetAnswer, header };
