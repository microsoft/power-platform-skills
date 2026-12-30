'use strict';
// A `node --require` preload for the write-script pins (write-scripts-pinned.test.js): it puts a fault in front of the fake a case
// runs over, at the transport the plugin's az-token HTTP client sends on — the `request` a fake hands `createAzHttpClient`, which is
// where every request the client sends arrives (a request made from inside another one included). It is loaded by the request
// recorder as the case's inner preload, and loads the case's own fake itself, so the chain at send time is
//   the client → the recorder (records the request) → this layer (answers a faulted request) → the fake.
// A faulted request is therefore recorded like any other, and the fake never sees it unless the fault lets it through ('lost').
//
//   WRITE_PIN_FAULTS_INNER   the fake preload to load (an absolute path)
//   WRITE_PIN_FAULTS         JSON [ { method?, path, nth?, answer } ]: a request whose method (when given) is `method` and whose path
//                            below /api/data/v9.x (query included) matches the regular expression `path` is answered `answer` —
//                            with `nth`, only the nth such request; without it, every one. `answer` is one of
//                              { status, retryAfter?, message?, code? }  that status, with a Retry-After header when given, and a
//                                                                 Dataverse error body { "error": { "code", "message" } } (code
//                                                                 0x80040216 unless given)
//                              { status, headers, body }          exactly that answer (a change set's multipart answer, say)
//                              "unsent"   the name did not resolve, so nothing left: the outcome the plugin's Node port gives such a
//                                         send (host/node/http.js), its not-sent evidence included; the fake never sees it
//                              "drop"     the connection drops before an answer: the request is not applied, the send rejects
//                              "lost"     the request IS applied by the fake, then the answer is lost: the send rejects
//                              "broken"   a 200 whose JSON body is cut off
//                              "cut"      the request IS applied by the fake and answered, and the connection is cut after the
//                                         answer's status, before its body: the send resolves as the request port reports a cut
//                                         answer, { error, incompleteResponse: true, statusCode }
//                              "kill-after"  the fake applies the request, then the process is killed (SIGKILL: no handler runs) —
//                                         a run ended while its write was in flight
//   WRITE_PIN_FAULTS_JOURNAL  a file each request the fake APPLIED that is not a GET is appended to, as one JSON line, as it is
//                             applied (synchronously: a run that is killed keeps what it applied)
//   WRITE_PIN_FAULTS_REPLAY   such a file: before this run's first request, its requests are applied to the fresh fake, unrecorded,
//                             so this run meets the environment an earlier run left — a rerun after a lost answer or a killed run
// A dropped connection rejects as Node's own https does: `Error('socket hang up')` with code ECONNRESET.
const { PLUGIN_ROOT } = require('./plugin-root.js');
const fs = require('node:fs');
const path = require('node:path');

const client = require(path.resolve(PLUGIN_ROOT, 'scripts', 'host', 'sdk-http-client.js'));
const rules = JSON.parse(process.env.WRITE_PIN_FAULTS || '[]').map((rule) => ({ ...rule, pattern: new RegExp(rule.path), seen: 0 }));

const hungUp = () => Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
const where = (url) => {
  const u = new URL(url);
  return u.pathname.replace(/^\/api\/data\/v9\.\d/, '') + decodeURIComponent(u.search);
};

function faultOf(req) {
  const method = String(req.method || 'GET').toUpperCase();
  for (const rule of rules) {
    if ((rule.method && rule.method !== method) || !rule.pattern.test(where(req.url))) continue;
    rule.seen += 1;
    if (!rule.nth || rule.nth === rule.seen) return rule.answer;
  }
  return null;
}

// What the fake applied, kept for a rerun: a request it answered with a success that is not a read.
function journal(req, res) {
  if (!process.env.WRITE_PIN_FAULTS_JOURNAL || String(req.method || 'GET').toUpperCase() === 'GET') return;
  if (!res || res.statusCode < 200 || res.statusCode > 299) return;
  const { method, url, headers, body } = req;
  fs.appendFileSync(process.env.WRITE_PIN_FAULTS_JOURNAL, JSON.stringify({ method, url, headers, body }) + '\n');
}

// The fakes keep their environment per process, so an earlier run's writes are replayed once, into whichever client sends first.
let replayed = null;
function replay(inner) {
  if (!replayed) {
    replayed = (async () => {
      const file = process.env.WRITE_PIN_FAULTS_REPLAY;
      if (!file || !fs.existsSync(file)) return;
      for (const line of fs.readFileSync(file, 'utf8').split('\n').filter(Boolean)) await inner(JSON.parse(line));
    })();
  }
  return replayed;
}

function faulted(inner) {
  const apply = async (req) => {
    const res = await inner(req);
    journal(req, res);
    return res;
  };
  return async (req) => {
    await replay(inner);
    const answer = faultOf(req);
    if (answer === null) return apply(req);
    if (answer === 'drop') throw hungUp();
    if (answer === 'lost') {
      await apply(req);
      throw hungUp();
    }
    if (answer === 'kill-after') {
      await apply(req);
      process.kill(process.pid, 'SIGKILL');
      return new Promise(() => {});
    }
    if (answer === 'broken') return { statusCode: 200, headers: { 'content-type': 'application/json' }, body: '{"value":[{"id":' };
    if (answer === 'unsent') {
      const { stampAnswerEvidence } = require(path.resolve(PLUGIN_ROOT, 'engine', 'transport', 'answer-evidence.js'));
      return stampAnswerEvidence({ error: `getaddrinfo EAI_AGAIN ${new URL(req.url).host}`, code: 'EAI_AGAIN' }, { kind: 'not-sent', cause: 'dns', diagnosed: false });
    }
    if (answer.body !== undefined) return { statusCode: answer.status, headers: { ...answer.headers }, body: answer.body };
    if (answer === 'cut') {
      const res = await apply(req);
      return { error: 'Response aborted before it completed', incompleteResponse: true, statusCode: res.statusCode };
    }
    const headers = { 'content-type': 'application/json', ...(answer.retryAfter !== undefined ? { 'retry-after': String(answer.retryAfter) } : {}) };
    return { statusCode: answer.status, headers, body: JSON.stringify({ error: { code: answer.code || '0x80040216', message: answer.message || `Refused with ${answer.status}.` } }) };
  };
}

// Wrapped BEFORE the fake loads, so the fake's own `createAzHttpClient` (which replaces the export with one handing the real client its
// `request`) calls this one, and its `request` is the one faulted.
const outer = client.createAzHttpClient;
client.createAzHttpClient = (origin, deps = {}) => (deps && typeof deps.request === 'function' ? outer(origin, { ...deps, request: faulted(deps.request) }) : outer(origin, deps));

if (process.env.WRITE_PIN_FAULTS_INNER) require(process.env.WRITE_PIN_FAULTS_INNER);
