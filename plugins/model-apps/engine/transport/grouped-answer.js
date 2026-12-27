'use strict';
// What a grouped (`$batch`) answer says about the REQUEST it answers, for the decision the HTTP client takes on one (http-client.js): whether a
// change set the answer says was throttled may be sent again. It rests on the one grammar of a complete, exactly framed answer (change-set-answer.js);
// an answer that is anything else is left as it came, which every reader takes as unknown.
// Loaded only for an answer that asks it, so a healthy request loads nothing more. No Node API; copied into the pcf plugin.
const { RAW_ANSWER } = require('./answer-evidence.js');
// The errors in the parts are not read here, only their ids and statuses.
const { framingOf, changeSetOf } = require('./change-set-answer.js').changeSetAnswerOf(() => null, () => null);

// The Content-IDs of a `$batch` request: of each header block that follows a delimiter, e.g. `--changeset_1\r\nContent-Type: application/http\r\nContent-ID: 1\r\n`.
function requestIds(sent) {
  const ids = new Set();
  if (typeof sent !== 'string') return ids;
  for (const block of sent.matchAll(/^--[^\r\n]+\r?\n((?:[^\r\n]+\r?\n)+)/gm)) {
    const id = /^Content-ID:[ \t]*(\d{1,6})[ \t]*\r?$/im.exec(block[1]);
    if (id) ids.add(Number(id[1]));
  }
  return ids;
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

/**
 * True when the answer `res` is, by its declared boundary and by the operations its parts name, the answer to the request body `sent`. An answer with no parts,
 * `HTTP 429 {"error":{...}}`, answers the request as a whole.
 */
function answersRequest(res, sent) {
  if (!/^\s*--/.test(res.body)) return true;
  const { headers, bytes } = received(res);
  return typeof res.body === 'string' && partsFor(headers, res.body, bytes ? bytes.byteLength : undefined, sent) !== null;
}

module.exports = { answersRequest };
