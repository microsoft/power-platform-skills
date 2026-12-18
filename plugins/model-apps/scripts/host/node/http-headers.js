'use strict';
// How the Node http adapter (node/http.js) reads an answer's header lines: grouped into the port's shape under the answer limits
// it was made with, and — for a reply made as Node's request client (`asNodeRequestClient`) — the view that client had of them by
// default, kept beside the outcome, and merged as that client merged them. A module of its own so the adapter holds only the
// attempt.

// How many header lines of an answer Node's parser is let read by a hosting adapter (the request's maxHeadersCount). Node's
// default limit on the size of a header block (16 KiB) allows about 4,000 of the shortest lines, so this bound is reached only
// by a host started with a larger --max-http-header-size.
const MAX_ANSWER_HEADER_LINES = 8192;

// Node's request client, by default, reads the first 1000 header lines of an answer and drops the rest without a word (its
// maxHeadersCount). See https://nodejs.org/api/http.html#requestmaxheaderscount
const NODE_DEFAULT_HEADER_LINES = 1000;

// The header lines of a reply made as Node's request client, as Node read them: reply outcome -> the flat list [name, value, ...].
// Outside the outcome (which carries no more than the port's shape), read through answerHeaderView; a WeakMap, so a reply nobody
// holds any more takes its lines with it.
const replyLines = new WeakMap();

// rawHeaders is the flat list Node read off the wire, [name, value, name, value, ...], names in their sent case, e.g.
//   ['Content-Type', 'application/json', 'X-Repeat', 'a', 'x-repeat', 'b']
// gives { 'content-type': ['application/json'], 'x-repeat': ['a', 'b'] }: the first `count` entries, names lower-cased, in the
// order they arrived. Names are defined as own data properties, so a header named like an Object.prototype member ('__proto__',
// 'constructor') is just a header. Past `bounds` (maxHeaders names, maxHeaderValues values of one name), when given, null.
// See https://nodejs.org/api/http.html#messagerawheaders
function grouped(rawHeaders, count, bounds) {
  const out = {};
  let names = 0;
  for (let i = 0; i + 1 < count; i += 2) {
    const name = rawHeaders[i].toLowerCase();
    if (Object.prototype.hasOwnProperty.call(out, name)) {
      if (bounds && out[name].length >= bounds.maxHeaderValues) return null;
      out[name].push(rawHeaders[i + 1]);
    } else {
      names += 1;
      if (bounds && names > bounds.maxHeaders) return null;
      Object.defineProperty(out, name, { value: [rawHeaders[i + 1]], enumerable: true, writable: true, configurable: true });
    }
  }
  return out;
}

/**
 * An answer's headers in the port's shape, or null past the limits. The port's limits are enforced here, inside the attempt, so
 * the adapter never answers an outcome its own checker refuses. Every header Node read is counted, those Node's server adds by
 * itself (Date, Connection, Keep-Alive, Content-Length) included, and an answer that filled the parser's line bound (`lineBound`
 * lines; Infinity when the parser had none) may have lost lines, so it is refused as well.
 * @param {string[]} rawHeaders
 * @param {{ maxHeaders: number, maxHeaderValues: number }} bounds
 * @param {number} lineBound
 * @returns {Record<string, string[]> | null}
 */
function answerHeaders(rawHeaders, bounds, lineBound) {
  if (rawHeaders.length >= 2 * lineBound) return null;
  return grouped(rawHeaders, rawHeaders.length, bounds);
}

// Keep a reply's header lines beside the reply outcome (see replyLines).
function keepReplyLines(outcome, rawHeaders) {
  replyLines.set(outcome, Object.freeze([...rawHeaders]));
}

/**
 * The headers of a reply the adapter answered as Node's request client, as that client read them by default: its first 1000
 * header lines, in the order they arrived, grouped by lower-cased name (the port's shape; a repeated name keeps its values apart).
 * Null for any other outcome. The outcome itself carries every line; this is the older view of them.
 * @param {object} outcome the reply object the adapter's `send` answered
 * @returns {Record<string, string[]> | null}
 */
function answerHeaderView(outcome) {
  const lines = outcome !== null && typeof outcome === 'object' ? replyLines.get(outcome) : undefined;
  if (!lines) return null;
  return grouped(lines, Math.min(lines.length, 2 * NODE_DEFAULT_HEADER_LINES), null);
}

/**
 * Headers in the port's shape merged into the object Node's request client makes of a reply's lines (IncomingMessage `headers`),
 * by Node's own code: the lines are handed to `message`, a detached IncomingMessage (node/http.js makes it), as its parser hands
 * them (`_addHeaderLines`, internal to Node and stable since v15), and its `headers` read. So every name Node handles its own
 * way is handled so — a `__proto__` line is assigned to a plain object and dropped, set-cookie is a list, cookie joins with
 * '; ', a known single-valued name keeps its first value, the rest join with ', '. Null when this Node offers no such method
 * (the caller then merges by its own rules).
 * scripts/tests/transport-wire-parity.test.js holds the result against a real response's `headers` on loopback.
 * See https://nodejs.org/api/http.html#messageheaders and lib/_http_incoming.js (_addHeaderLine) in Node's sources.
 * @param {object} message a new IncomingMessage with no socket
 * @param {Record<string, string[]>} headers lower-cased names, in the order they arrived, each with its values in order
 * @returns {Record<string, string | string[]> | null}
 */
function mergedAsNodeMessage(message, headers) {
  if (typeof message._addHeaderLines !== 'function') return null;
  const lines = [];
  for (const name of Object.keys(headers)) for (const value of headers[name]) lines.push(name, value);
  message._addHeaderLines(lines, lines.length);
  return message.headers;
}

// Content-Length as Node read it: one string of digits (Node's parser refuses a malformed or conflicting one before 'response').
// Anything else — absent, or a value this cannot read — is no declared length, and the reply is assembled as it comes.
function declaredLength(value) {
  if (typeof value !== 'string' || !/^\d{1,15}$/.test(value)) return null;
  return Number(value);
}

module.exports = { answerHeaders, answerHeaderView, keepReplyLines, mergedAsNodeMessage, declaredLength, MAX_ANSWER_HEADER_LINES };
