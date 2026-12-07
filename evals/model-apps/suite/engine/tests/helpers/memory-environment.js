'use strict';
// The in-memory reference implementation of the engine's `environment` port for the operations that send one Web API request at a
// time (solution.addPage, dataverse.request) — the same port scripts/host/node/environment.js adapts on Node, held to the same
// behaviour by port-conformance/environment.js, which runs on both.
//
//   createMemoryEnvironment({ origin, answers, token, refreshedToken })
//     origin          the environment the port is bound to (origin())
//     answers         the scripted environment, the rules helpers/page-pin-org-preload.js reads on Node:
//                       { method?, pathIncludes?, status, body?, headers?, once? } — an answer; or
//                       { method?, pathIncludes?, error, incompleteResponse?, statusCode?, once? } — no complete answer
//                     the first rule a request matches answers it (`once`: then it is used up); no rule is a 404 with a Dataverse error body
//     token           the bearer the port sends when the caller hands it no token source (null: it has none)
//     refreshedToken  what a 401 makes it read instead (the token again when not given)
//   port.wire()   every request the port sent, in order: { method, url, headers, body }, as a socket would have been handed it
//   port.waits()  every backoff it waited, in milliseconds (it waits no real time)
//   port.socket(method, url)  the scripted environment's answer alone, in host/dataverse-auth.js makeRequest's shape
//
// The policy is host/dataverse-auth.js dataverseRequest's, which is what the Node port runs: the URL is the `url` the caller built,
// sent exactly as given and only under the origin's Web API root, or else the origin, the Web API root and the `path`, joined as text;
// three attempts; a POST whose answer was cut off after its status is never sent again (it may have been applied); any other
// failure is sent again, then thrown; a 401 reads the token afresh and sends again; a 429, 500, 502 or 503 waits 2 s,
// then 4 s, and sends again; the body is JSON when it parses and the text when not; each token sent is taken out of an answer that
// is not a success, and out of a failure's text. When the caller hands a token source (`{ tokens }`, the engine's
// tokens.js tokensForCall), the bearer is read from it for the origin, so the engine notes it and scrubs it out of what the run answers.
// `{ once: true }` (dataverse.read's) sends one attempt: the first answer or failure is handed back as it came, with no re-send.
//
// One function with no outer reference, so its source can be evaluated in a bare V8 realm (engine/tests/page-write-ops-bare-v8.test.js):
// nothing in it may be a Node global, and nothing is required.
function createMemoryEnvironment({ origin, answers = [], token = 'memory-environment-token', refreshedToken } = {}) {
  const ROOT = '/api/data/v9.2/';
  const MIN_SCRUBBED = 16;
  const MIN_PART = 24;
  const rules = answers.slice();
  const sent = [];
  const waited = [];
  const isOrigin = (text) => typeof text === 'string' && /^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(text);
  const needlesOf = (t) => [t, ...t.split('.').filter((part) => part.length >= MIN_PART)].sort((a, b) => b.length - a.length);
  const scrubText = (text, tokens) => tokens.reduce((out, t) => needlesOf(t).reduce((o, n) => o.split(n).join('<token>'), out), String(text));
  const scrubValue = (value, tokens) => {
    if (typeof value === 'string') return scrubText(value, tokens);
    if (value === null || typeof value !== 'object') return value;
    if (Array.isArray(value)) return value.map((item) => scrubValue(item, tokens));
    const out = {};
    for (const key of Object.keys(value)) out[scrubText(key, tokens)] = scrubValue(value[key], tokens);
    return out;
  };
  const decoded = (text) => {
    try { return decodeURIComponent(text); } catch { return text; }
  };
  function answerOf(method, url) {
    const target = decoded(url.slice(origin.length));
    const at = rules.findIndex((r) => (!r.method || r.method === method) && (!r.pathIncludes || target.includes(r.pathIncludes)));
    const rule = at < 0 ? null : rules[at];
    if (rule && rule.once) rules.splice(at, 1);
    if (rule && rule.error !== undefined) return { error: rule.error, ...(rule.incompleteResponse ? { incompleteResponse: true, statusCode: rule.statusCode } : {}) };
    const body = rule ? rule.body : { error: { code: '0x80060888', message: 'Resource not found for the segment.' } };
    return {
      statusCode: rule ? rule.status : 404,
      headers: { 'content-type': 'application/json', ...((rule && rule.headers) || {}) },
      body: body === undefined || body === null ? '' : JSON.stringify(body),
    };
  }

  async function request({ method, path, url: given, body = null, includeHeaders = false } = {}, { tokens, once } = {}) {
    if (!isOrigin(origin)) throw new Error(`'${origin}' is not a Dataverse environment URL.`);
    const verb = String(method).toUpperCase();
    // A `url` is sent exactly as given, and only under this environment's Web API root; a `path` is joined to that root as text.
    if (given !== undefined && (typeof given !== 'string' || !given.startsWith(`${origin}${ROOT}`))) throw new Error(`'${given}' is not a URL under ${origin}${ROOT}.`);
    const url = given !== undefined ? given : `${origin}${ROOT}${path}`;
    const bodyText = body == null ? null : typeof body === 'string' ? body : JSON.stringify(body);
    const read = (fresh) => (tokens ? tokens.get(origin, fresh ? { fresh: true } : {}) : fresh && refreshedToken !== undefined ? refreshedToken : token);
    let bearer = read(false);
    if (!bearer) throw new Error(`Failed to get a token for ${origin}.`);
    const tokensSent = [];
    const maxRetries = once === true ? 0 : 2;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      if (bearer.length >= MIN_SCRUBBED && !tokensSent.includes(bearer)) tokensSent.push(bearer);
      const headers = { Authorization: `Bearer ${bearer}`, Accept: 'application/json', 'OData-MaxVersion': '4.0', 'OData-Version': '4.0' };
      if (bodyText) headers['Content-Type'] = 'application/json; charset=utf-8';
      sent.push({ method: verb, url, headers, body: bodyText });
      const res = answerOf(verb, url);
      if (res.error !== undefined) {
        if (res.incompleteResponse && verb === 'POST') {
          throw new Error(`Request failed: ${scrubText(res.error, tokensSent)} — the server had already answered ${res.statusCode}, so this POST may have been applied; it was not re-sent. Check the result before running it again.`);
        }
        if (attempt < maxRetries) continue;
        throw new Error(`Request failed: ${scrubText(res.error, tokensSent)}`);
      }
      if (res.statusCode === 401 && attempt < maxRetries) {
        bearer = read(true);
        if (!bearer) throw new Error(`Token refresh failed for ${origin}.`);
        continue;
      }
      if ([429, 500, 502, 503].includes(res.statusCode) && attempt < maxRetries) {
        waited.push(2000 * (attempt + 1));
        await Promise.resolve();
        continue;
      }
      let data = null;
      if (res.body) {
        try { data = JSON.parse(res.body); } catch { data = res.body; }
      }
      const success = res.statusCode >= 200 && res.statusCode < 300;
      const out = { status: res.statusCode, data: success ? data : scrubValue(data, tokensSent) };
      if (includeHeaders) out.headers = success ? res.headers : scrubValue(res.headers, tokensSent);
      return out;
    }
    throw new Error('Unreachable retry loop');
  }

  function ensureOk(res, context) {
    if (res.status >= 200 && res.status < 300) return res;
    const data = res.data;
    const raw = (data && data.error && data.error.message) || (typeof data === 'string' ? data : data == null ? null : JSON.stringify(data));
    throw new Error(`${context} failed: HTTP ${res.status} — ${raw || '(no response body)'}`);
  }

  const copy = (value) => JSON.parse(JSON.stringify(value));
  return Object.freeze({
    origin: () => origin,
    request,
    ensureOk,
    wire: () => copy(sent),
    waits: () => waited.slice(),
    // The scripted environment alone, as a socket answers: for a Node port under test, whose own policy then runs over it.
    socket: (method, url) => answerOf(String(method).toUpperCase(), String(url)),
  });
}

module.exports = { createMemoryEnvironment, MEMORY_ENVIRONMENT_SOURCE: createMemoryEnvironment.toString() };
