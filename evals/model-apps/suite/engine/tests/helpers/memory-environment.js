'use strict';
const { rawRequestRules } = require('../../../../../../plugins/model-apps/engine/transport/answer-evidence.js');

// The in-memory reference implementation of the engine's `environment` port for the operations that send one Web API request at a
// time (solution.addPage, dataverse.request) — the same port scripts/host/node/environment.js adapts on Node, held to the same
// behaviour by port-conformance/environment.js, which runs on both.
//
//   createMemoryEnvironment({ origin, answers, token, refreshedToken, clock })
//     origin          the environment the port is bound to (origin())
//     answers         the scripted environment, the rules helpers/page-pin-org-preload.js reads on Node:
//                       { method?, pathIncludes?, status, body?, headers?, once? } — an answer; or
//                       { method?, pathIncludes?, error, incompleteResponse?, statusCode?, evidence?, once? } — no complete answer
//                       (`evidence`: what the failure proves, as engine/transport/answer-evidence.js stamps it on Node's - { kind, cause, phase?, status?, diagnosed })
//                     the first rule a request matches answers it (`once`: then it is used up); no rule is a 404 with a Dataverse error body
//     token           the bearer the port sends when the caller hands it no token source (null: it has none)
//     refreshedToken  what a 401 makes it read instead (the token again when not given)
//     clock           { now() }, to read a date-form Retry-After (the host's clock, composed in, when not given; null: a date asks for no wait);
//                     read only when a raw POST's Retry-After is a date some century makes possible, never to build the port
//   port.wire()   every request the port sent, in order: { method, url, headers, body }, as a socket would have been handed it
//   port.waits()  every backoff it waited, in milliseconds (it waits no real time)
//   port.handovers()  how many attempts left the port: every one but a raw POST's attempt its rule proved never sent
//   port.socket(method, url)  the scripted environment's answer alone, in host/dataverse-auth.js makeRequest's shape: a raw POST's
//                             failure keeps its status and evidence (socketAnswerOf); any other request's is built as answerOf builds it
//
// The policy is host/dataverse-auth.js dataverseRequest's, which is what the Node port runs: the URL is the `url` the caller built,
// sent exactly as given and only under the origin's Web API root, or else the origin, the Web API root and the `path`, joined as text;
// three attempts. A raw POST - but the root AddSolutionComponent action, told by the path as a socket sends it (wirePath) - is judged by
// the raw request's send rule (engine/transport/answer-evidence.js rawRequestRules, the very function the Node port runs), its rule's
// fields read through factsOf, which caches each requested fact path, in the rule's order: it is sent again only on a stamped not-sent, a 401, the service protection limits' 429
// that asked for a wait, or a proved deadlock's 500, and a lost, cut or other 5xx answer to it stops with a line naming a read that settles
// it, or saying no single read can. Every other request runs the older loop, its rules read as that loop read them: a POST whose answer was cut off after its
// status is never sent again (it may have been applied); any other failure is sent again, then thrown; a 401 reads the token afresh
// and sends again; a 429, 500, 502 or 503 waits 2 s, then 4 s, and sends again. The body is JSON when it parses and the text when not; each token sent is taken out of an answer that
// is not a success, and out of a failure's text. When the caller hands a token source (`{ tokens }`, the engine's
// tokens.js tokensForCall), the bearer is read from it for the origin, so the engine notes it and scrubs it out of what the run answers.
// `{ once: true }` (dataverse.read's) sends one attempt, with no re-send: a raw POST's is judged as above, any other's handed back as the older loop builds it.
//
// One function whose only outer reference is the rule it is handed, so its source, with the rule's, can be evaluated in a bare V8
// realm (engine/tests/page-write-ops-bare-v8.test.js, MEMORY_ENVIRONMENT_SOURCE): nothing in either may be a Node global, and nothing
// is required. The realm has no clock of its own to read: the host's is handed in (`withHostClock`) when the port is composed.
function withRawRequestRules(RULES) {
  // A raw POST's `data` as the older loop hands it back - JSON text and back (JSON.parse(JSON.stringify(data))) - built from the
  // attempt's own reads (factsOf: each requested fact path cached, read in the order JSON.stringify reads it), so a value with a `toJSON` (a Date)
  // becomes the text it gives, a value JSON leaves out is left out (null in an array), a number that is not finite is null, -0 is 0,
  // a bigint or a cycle throws as JSON.stringify does, and a value with nothing JSON can write throws as JSON.parse does. What a
  // `toJSON` gives is read as it is, not through the attempt's reads. https://tc39.es/ecma262/#sec-json.stringify
  function jsonData(fact) {
    const LEFT_OUT = {};
    const seen = [];
    const got = (path) => { const value = fact.at(...path); return value === RULES.UNREADABLE ? fact.copy(...path) : value; };
    const node = (path, direct) => ({
      value: path ? got(path) : direct,
      child: (key) => (path ? node([...path, key]) : node(null, direct[key])),
      keys: () => (path ? (fact.keysOf(...path) === RULES.UNREADABLE ? fact.copy(...path) : fact.keysOf(...path)) : Object.keys(direct)),
    });
    const write = (at, key) => {
      let { value } = at;
      if ((value !== null && typeof value === 'object') || typeof value === 'bigint') {
        const toJSON = at.child('toJSON').value;
        if (typeof toJSON === 'function') at = node(null, value = toJSON.call(value, key));
      }
      if (value === null || typeof value === 'boolean' || typeof value === 'string') return value;
      if (typeof value === 'number') return Number.isFinite(value) ? value + 0 : null;
      if (typeof value === 'bigint') throw new TypeError('Do not know how to serialize a BigInt');
      if (typeof value !== 'object') return LEFT_OUT;
      if (seen.includes(value)) throw new TypeError('Converting circular structure to JSON');
      seen.push(value);
      const out = Array.isArray(value)
        ? Array.from({ length: at.child('length').value }, (_, i) => { const item = write(at.child(String(i)), String(i)); return item === LEFT_OUT ? null : item; })
        : Object.fromEntries(at.keys().map((name) => [name, write(at.child(name), name)]).filter(([, item]) => item !== LEFT_OUT));
      seen.pop();
      return out;
    };
    const out = write(node(['data']), '');
    return out === LEFT_OUT ? JSON.parse(undefined) : out;
  }
  return function withHostClock(hostClock) {
    return function createMemoryEnvironment(options = {}) {
      const { origin, answers = [], token = 'memory-environment-token', refreshedToken } = options;
      const ROOT = '/api/data/v9.2/';
      const MIN_SCRUBBED = 16;
      const MIN_PART = 24;
      const rules = answers.slice();
      const sent = [];
      const waited = [];
      let handed = 0;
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
      const NOT_FOUND = { error: { code: '0x80060888', message: 'Resource not found for the segment.' } };
      // The older loop's answer, its rule read as that loop read it.
      function answerOf(method, url) {
        const target = decoded(url.slice(origin.length));
        const at = rules.findIndex((r) => (!r.method || r.method === method) && (!r.pathIncludes || target.includes(r.pathIncludes)));
        const rule = at < 0 ? null : rules[at];
        if (rule && rule.once) rules.splice(at, 1);
        if (rule && rule.error !== undefined) return { error: rule.error, ...(rule.incompleteResponse ? { incompleteResponse: true, statusCode: rule.statusCode } : {}) };
        const body = rule ? rule.body : NOT_FOUND;
        return {
          statusCode: rule ? rule.status : 404,
          headers: { 'content-type': 'application/json', ...((rule && rule.headers) || {}) },
          body: body === undefined || body === null ? '' : JSON.stringify(body),
        };
      }
      // The scripted answer as a socket hands it to the Node port: a failure keeps its status and its evidence.
      function socketAnswerOf(method, url) {
        const target = decoded(url.slice(origin.length));
        const at = rules.findIndex((r) => (!r.method || r.method === method) && (!r.pathIncludes || target.includes(r.pathIncludes)));
        const rule = at < 0 ? null : rules[at];
        if (rule && rule.once) rules.splice(at, 1);
        if (rule && rule.error !== undefined) {
          // A supplied status is kept whether or not the answer was cut: a failure can carry one either way (a status, then a reset).
          const status = rule.incompleteResponse ? { incompleteResponse: true, statusCode: rule.statusCode } : rule.statusCode !== undefined ? { statusCode: rule.statusCode } : {};
          return { error: rule.error, ...status, ...(rule.evidence ? { evidence: { ...rule.evidence } } : {}) };
        }
        const body = rule ? rule.body : NOT_FOUND;
        return {
          statusCode: rule ? rule.status : 404,
          headers: { 'content-type': 'application/json', ...((rule && rule.headers) || {}) },
          body: body === undefined || body === null ? '' : JSON.stringify(body),
        };
      }
      // The rule a raw POST's attempt matches, each field it is matched by read once per match (`once` only on the rule that matched).
      function matchOnce(method, url) {
        const target = decoded(url.slice(origin.length));
        for (let at = 0; at < rules.length; at++) {
          const rule = rules[at];
          const ruleMethod = rule.method;
          if (ruleMethod && ruleMethod !== method) continue;
          const includes = rule.pathIncludes;
          if (includes && !target.includes(includes)) continue;
          if (rule.once) rules.splice(at, 1);
          return rule;
        }
        return null;
      }
      // One raw POST attempt's facts (rawRequestRules factsOf): the rule's fields, each requested fact path cached, read only when the rule asks for it. Its
      // `body` is the answer's data as the port reads it, and its `headers` the scripted ones; values inside either are cached by fact path too.
      function attemptFacts(method, url) {
        const rule = matchOnce(method, url);
        const fact = RULES.factsOf((name) => {
          if (name === 'retryAfter') return undefined;
          if (name === 'now') return (options.clock === undefined ? hostClock : options.clock).now();
          if (name.startsWith('evidence.')) return fact.kept('evidence')[name.slice('evidence.'.length)];
          if (rule === null) return { statusCode: 404, data: NOT_FOUND }[name];
          if (name === 'evidence') return rule.evidence;
          if (name === 'error') return rule.error;
          // A complete answer is no failure: it has no cut marker, and its status is the rule's `status`.
          if (name === 'incompleteResponse') return fact('error') === undefined ? undefined : rule.incompleteResponse;
          if (name === 'statusCode') return fact('error') === undefined ? rule.status : rule.statusCode;
          if (name === 'data') return rule.body;
          if (name === 'headers') return rule.headers;
          return undefined;
        });
        return fact;
      }
      // The path after the Web API root as a socket sends `url` (the WHATWG URL parser's path, https://url.spec.whatwg.org/#concept-basic-url-parser):
      // trailing control characters and spaces cut, every tab, CR and LF removed, the path ended at `?` or `#`, `/` and `\` separating
      // segments, and a dot segment (`.` or `%2e`; `..` in any spelling of those) resolved; a dot segment that ends the path leaves an
      // empty one. Nothing else is decoded. Null when the path is not under the root. The realm has no URL parser, so this is the port's own.
      function wirePath(url) {
        const path = url.slice(origin.length).replace(/[\u0000-\u0020]+$/, '').replace(/[\t\n\r]/g, '').split(/[?#]/)[0];
        const segments = path.split(/[\\/]/).slice(1);
        const out = [];
        segments.forEach((segment, i) => {
          const dots = /^(?:\.|%2e)(?:\.|%2e)$/i.test(segment) ? 2 : /^(?:\.|%2e)$/i.test(segment) ? 1 : 0;
          if (dots === 2) out.pop();
          if (dots === 0) out.push(segment);
          else if (i === segments.length - 1) out.push('');
        });
        const sentPath = `/${out.join('/')}`;
        return sentPath.startsWith(ROOT) ? sentPath.slice(ROOT.length) : null;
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
        const sendAttempt = () => {
          if (bearer.length >= MIN_SCRUBBED && !tokensSent.includes(bearer)) tokensSent.push(bearer);
          const headers = { Authorization: `Bearer ${bearer}`, Accept: 'application/json', 'OData-MaxVersion': '4.0', 'OData-Version': '4.0' };
          if (bodyText) headers['Content-Type'] = 'application/json; charset=utf-8';
          sent.push({ method: verb, url, headers, body: bodyText });
        };
        const rest = wirePath(url);
        if (typeof method === 'string' && /^post$/i.test(method) && !RULES.isExempt(rest)) {
          const attempts = maxRetries + 1;
          for (let attempt = 0; attempt < attempts; attempt++) {
            sendAttempt();
            const fact = attemptFacts(verb, url);
            const decided = RULES.judgeAttempt({ attempt, attempts, refreshOn401: true, rest, fact });
            if (decided.sent !== false) handed += 1;
            if (decided.act === 'unknown') throw new Error(decided.words);
            if (decided.act === 'fail') throw new Error(`Request failed: ${scrubText(fact.kept('error'), tokensSent)}`);
            if (decided.act === 'retry') {
              if (decided.refresh) {
                bearer = read(true);
                if (!bearer) throw new Error(`Token refresh failed for ${origin}.`);
              }
              if (decided.waitMs > 0) {
                waited.push(decided.waitMs);
                await Promise.resolve();
              }
              continue;
            }
            // What is handed back is built from the very reads the decision made: the body as JSON text and back, as the older loop's
            // answer is (jsonData); the headers the scripted ones after the content type (factsOf copy).
            const status = fact.kept('statusCode');
            const data = fact.kept('data') == null ? null : jsonData(fact);
            const success = status >= 200 && status < 300;
            const out = { status, data: success ? data : scrubValue(data, tokensSent) };
            if (includeHeaders) {
              const headers = { 'content-type': 'application/json', ...(fact.kept('headers') ? fact.copy('headers') : {}) };
              out.headers = success ? headers : scrubValue(headers, tokensSent);
            }
            return out;
          }
          throw new Error('Unreachable retry loop');
        }
        for (let attempt = 0; attempt <= maxRetries; attempt++) {
          sendAttempt();
          handed += 1;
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
        handovers: () => handed,
        // The scripted environment alone, as a socket answers: for a Node port under test, whose own policy then runs over it. A raw
        // POST (the path as sent, wirePath, not the exempt action) keeps a failure's status and evidence; any other request is answered
        // as answerOf answers it.
        socket: (method, url) => (/^post$/i.test(String(method)) && !RULES.isExempt(wirePath(String(url))) ? socketAnswerOf : answerOf)(String(method).toUpperCase(), String(url)),
      });
    };
  };
}

// On Node the host's clock is Node's, read only when a Retry-After date asks for it.
const createMemoryEnvironment = withRawRequestRules(rawRequestRules())({ now: () => Date.now() });

// Evaluates to `withHostClock`: hand it the host's clock to compose the port.
module.exports = { createMemoryEnvironment, MEMORY_ENVIRONMENT_SOURCE: `(${withRawRequestRules})((${rawRequestRules})())` };
