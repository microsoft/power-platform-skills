'use strict';
// A raw POST of dataverseRequest (host/dataverse-auth.js): its own send loop, and the capture of a 429's Retry-After lines for
// makeRequest. dataverseRequest requires it only for a POST the raw request's send rule governs - after it has found the path sent
// is not the exempt AddSolutionComponent action (dataverse-origin.js webApiRest, RAW_REQUEST.isExempt) - so a usage answer, a path
// refused before any send, a GET and the exempt action load none of it (scripts/tests/command-module-count.test.js holds the counts
// exactly). Every request it does not govern runs dataverseRequest's own loop, unchanged.
const { answerEvidence, answerRetryAfter, stampRetryAfter, markRawPostCapture, RAW_REQUEST } = require('../../engine/transport/answer-evidence.js');

// The header view Node's request client hands back by default, for a reply read with no line limit: its first 1000 lines, merged as
// Node merges them (lib/_http_incoming.js _addHeaderLines; the parser keeps `maxHeadersCount << 1` raw entries, 2000 by default).
// Every line still fits in Node's header-size limit (--max-http-header-size), so reading them all holds nothing unbounded.
function keptHeaderLines(http, rawHeaders) {
  const view = new http.IncomingMessage(null);
  view._addHeaderLines(rawHeaders, Math.min(rawHeaders.length, 2000));
  return view.headers;
}
// Every Retry-After value of a reply's raw header lines ([name, value, name, value, ...] as Node reads them; names in any case).
function retryAfterLines(rawHeaders) {
  const values = [];
  for (let i = 0; i + 1 < rawHeaders.length; i += 2) if (/^retry-after$/i.test(rawHeaders[i])) values.push(rawHeaders[i + 1]);
  return values;
}
// What makeRequest is handed for a raw POST's attempt: a 429's Retry-After lines are kept, privately (stampRetryAfter), past the
// 1000 lines Node's request client keeps by default, while the header view handed back stays exactly that default view. The reply is
// read with no line limit only where Node still has the internal merge the default view is rebuilt with; elsewhere it keeps its limit.
// makeRequest passes its own `http`, so this module requires no I/O of its own. It is marked privately on the attempt's own headers
// object (markRawPostCapture), so it reaches the socket through a `request` seam that hands the options on or copies them, and nothing
// that lists, prints or compares the options sees it. Any request made with those marked headers (a caller that reuses them, a GET
// included) gets the capture too; one with unmarked headers does not. The Node socket's adapter reads the same mark (engine/transport/legacy-request.js).
const unlimited = (http) => typeof http.IncomingMessage.prototype._addHeaderLines === 'function';
const RETRY_AFTER_CAPTURE = Object.freeze({
  open(req, http) {
    if (unlimited(http)) req.maxHeadersCount = 0;
  },
  finish(result, res, includeHeaders, http) {
    if (includeHeaders) result.headers = unlimited(http) ? keptHeaderLines(http, res.rawHeaders) : res.headers;
    if (res.statusCode === 429) stampRetryAfter(result, retryAfterLines(res.rawHeaders));
  },
});

// One raw POST. Each attempt's answer is read through RAW_REQUEST.factsOf - which caches each fact path it requests - in the rule's order, and only while it
// can still change the outcome - and judged on what was read: a POST that may have been applied (lost, cut, or a 5xx other than a
// proved deadlock) is not sent again and REJECTS with a line naming a read that settles it, or saying no single read can, built from templates only (nothing of the
// answer, the query or the token). What is handed back is built from the same reads.
// `rest` is the path sent after the Web API root (dataverse-origin.js webApiRest), already found not to be the exempt action.
async function sendRawPost({ rest, send, nextOptions, attempts, refreshOn401, includeHeaders, scrubText, scrubValue, freshToken, refreshFailed }) {
  for (let attempt = 0; attempt < attempts; attempt++) {
    const options = nextOptions();
    markRawPostCapture(options.headers, RETRY_AFTER_CAPTURE);
    const res = await send(options);
    const fact = RAW_REQUEST.factsOf((name) => {
      if (name === 'evidence') return answerEvidence(res);
      if (name.startsWith('evidence.')) return fact.kept('evidence')[name.slice('evidence.'.length)];
      if (name === 'retryAfter') return answerRetryAfter(res) || undefined;
      if (name === 'now') return Date.now();
      if (name === 'data') {
        // The body text as makeRequest's own loop parses it: JSON when it is, else the text; none (empty) is null.
        const text = fact.kept('body');
        if (!text) return null;
        try { return JSON.parse(text); } catch { return text; }
      }
      return res[name];
    });
    const decided = RAW_REQUEST.judgeAttempt({ attempt, attempts, refreshOn401, rest, fact });
    if (decided.act === 'unknown') throw new Error(decided.words);
    if (decided.act === 'fail') throw new Error(`Request failed: ${scrubText(fact.kept('error'))}`);
    if (decided.act === 'retry') {
      if (decided.refresh && !freshToken()) throw new Error(refreshFailed());
      if (decided.waitMs > 0) await new Promise((r) => setTimeout(r, decided.waitMs));
      continue;
    }
    const status = fact.kept('statusCode');
    const data = fact.kept('data');
    const success = status >= 200 && status < 300;
    const out = { status, data: success ? data : scrubValue(data) };
    // A failure's headers are cleaned from a copy built through the same cached reads the decision made (fact.copy).
    if (includeHeaders) out.headers = success ? fact.kept('headers') : scrubValue(fact.copy('headers'));
    return out;
  }
  throw new Error('Unreachable retry loop');
}

module.exports = { sendRawPost };
