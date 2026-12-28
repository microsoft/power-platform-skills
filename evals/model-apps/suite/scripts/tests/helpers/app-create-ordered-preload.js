'use strict';
// The app half of the ordered comparison (helpers/app-create-ordered-comparison.js): a `node --require` preload that runs AFTER
// helpers/create-ordered-trace-preload.js and BEFORE the real `apps.js` (run as the process's main module, as a maker runs it: the create's
// record is kept only then). It puts ONE fault layer on whichever plugin tree it is pointed at - the same one on both revisions:
// helpers/app-rerun-preload.js (the fake environment, its refusal-capable fault rules and the world an earlier run left) - and around it the
// request events the ordered trace compares:
//   dispatch  method, URL, the caller's headers in their order, the body as text - written as the request is handed to the fault layer,
//             before any fault, so the faulted request itself is compared;
//   answer    what came back: the status, the headers and a digest of the body, or the error (code and message), or the cut answer's flags -
//             so the injected bytes are compared too.
// These two are written with no stack (Error.prepareStackTrace answers ''), so they are never taken for the record's own events: every
// request of an unnamed create passes through the record's wrappers (scripts/host/app-create-record.js, app-create-ledger.js), and a request
// is the run's, never the record's. The ordered trace's attribution is left to mark only the record's file work.
//
// The harness's own files (the case, the attempts it lists, the fault layer's journal of the world and its state) live in the case's
// `harness` folder and are read and written out of the trace's sight (`quietly`): they are not the run's. A kill the fault layer asks for
// (`process.kill(process.pid, 'SIGKILL')`) names the trace's fixed process id; it is written as a `kill` event and sent to the real process.
//
// Environment (read quietly): APP_ORDERED_CASE, the case file:
//   { perturb?: { kind, ... } }   perturb: one of helpers/app-create-ordered-comparison.js CONTROLS, made in this run only.
// helpers/app-rerun-preload.js reads its own variables (APP_RERUN_PLUGIN_ROOT, _ORG, _FAULTS, _JOURNAL, _STATE).
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const TRACE = globalThis[Symbol.for('create-ordered-trace')];
const quietly = TRACE ? TRACE.quietly : (fn) => fn();
const CASE = quietly(() => process.env.APP_ORDERED_CASE);
const HARNESS = path.dirname(CASE);
const TREE = quietly(() => process.env.APP_RERUN_PLUGIN_ROOT);
const FIXED_PID = quietly(() => Number(process.env.ORDERED_TRACE_PID || 4242));
const spec = quietly(() => JSON.parse(fs.readFileSync(CASE, 'utf8')));
const perturb = spec.perturb || {};
const ATTEMPTS = path.join(HARNESS, 'attempts.jsonl');

// An event that is the run's wherever it is made: written with an empty stack, so no frame of a record module can mark it.
const plain = (kind, facts) => {
  if (!TRACE) return;
  const prepare = Error.prepareStackTrace;
  Error.prepareStackTrace = () => '';
  try { TRACE.event(kind, facts); } finally { Error.prepareStackTrace = prepare; }
};

// The harness's files, out of the trace's sight. The fault layer names them by absolute path under the case's harness folder.
const isHarness = (p) => typeof p === 'string' && path.resolve(p).toLowerCase().startsWith(HARNESS.toLowerCase() + path.sep);
for (const name of ['appendFileSync', 'writeFileSync', 'readFileSync', 'existsSync']) {
  const traced = fs[name];
  fs[name] = function harnessQuiet(p, ...rest) {
    return isHarness(p) ? quietly(() => traced.call(this, p, ...rest)) : traced.call(this, p, ...rest);
  };
}

const realKill = process.kill;
process.kill = function kill(pid, signal) {
  if (TRACE && Number(pid) === FIXED_PID) {
    plain('kill', [String(signal)]);
    return realKill.call(process, TRACE.realPid, signal);
  }
  return realKill.apply(process, arguments);
};

const flipped = (text) => (text.length ? `${text.slice(0, -1)}${text.endsWith('x') ? 'y' : 'x'}` : 'x');
const bodyText = (body) => (body === undefined || body === null ? null : Buffer.isBuffer(body) ? body.toString('utf8') : String(body));
const digestOf = (text) => {
  const t = text === undefined || text === null ? '' : String(text);
  return `${crypto.createHash('sha256').update(TRACE ? TRACE.tokenise(t) : t).digest('hex').slice(0, 16)}:${Buffer.byteLength(t)}`;
};

// `request-before-fault`: one byte of the body of the `nth` write (1 = the app's POST) changed before it is handed over; `header-byte`: one
// byte of the first header's value of that write.
let writes = 0;
function traced(request) {
  return async (raw) => {
    const method = String(raw.method || 'GET').toUpperCase();
    if (method !== 'GET') writes += 1;
    let req = raw;
    if (perturb.kind === 'request-before-fault' && method !== 'GET' && writes === (perturb.write || 1) && typeof raw.body === 'string') {
      // `from` -> `to`: one byte inside a value, so the request stays one the service takes; otherwise the body's last byte.
      req = { ...raw, body: perturb.from ? raw.body.replace(perturb.from, perturb.to) : flipped(raw.body) };
    }
    if (perturb.kind === 'header-byte' && method !== 'GET' && writes === (perturb.write || 1)) {
      const [first] = Object.keys(raw.headers || {});
      req = { ...raw, headers: { ...raw.headers, [first]: flipped(String(raw.headers[first])) } };
    }
    const headers = { ...(req.headers || {}) };
    plain('dispatch', [method, String(req.url), JSON.stringify(headers), JSON.stringify(bodyText(req.body))]);
    quietly(() => fs.appendFileSync(ATTEMPTS, `${JSON.stringify({ method, url: String(req.url), headers, body: bodyText(req.body) })}\n`));
    let res;
    try {
      res = await request(req);
    } catch (e) {
      plain('answer', ['error', String(e && e.code), String(e && e.message)]);
      throw e;
    }
    if (res && res.error !== undefined) {
      // A failed answer: `{ error, code?, incompleteResponse?, statusCode? }` - a cut-off body keeps the status it was cut from.
      plain('answer', ['failed', String(res.error), String(res.code), Boolean(res.incompleteResponse), res.statusCode === undefined ? null : res.statusCode]);
    } else {
      plain('answer', [res && res.statusCode, JSON.stringify((res && res.headers) || {}), digestOf(res && res.body)]);
    }
    return res;
  };
}

// The tree's az-token client hands its request function to helpers/app-rerun-preload.js, which replaces `createAzHttpClient` as it loads and
// keeps what it found as the real one: the traced wrapper is put there first, so it is what the fault layer calls with its own request.
// Both are loaded quietly: the harness is not the run (its own files sit outside both trees, so they could not be written alike), and the
// tree modules this loads first are loaded the same way on both trees - the run's later loads of them are then cache hits on both.
quietly(() => {
  const client = require(path.join(TREE, 'scripts', 'host', 'sdk-http-client.js'));
  const actual = client.createAzHttpClient;
  client.createAzHttpClient = (origin, deps) => actual(origin, { ...deps, request: traced(deps.request) });
  require('./app-rerun-preload.js');
});

// ---- the comparison's own controls: each adds one thing to the run, at a known place -----------------------------------------------------
if (perturb.kind === 'guid-character') {
  // The last character of the fixed id `perturb.id` changed wherever the command line names it.
  const changed = `${perturb.id.slice(0, -1)}${perturb.id.endsWith('0') ? '1' : '0'}`;
  process.argv = process.argv.map((a) => (a === perturb.id ? changed : a));
}
if (perturb.kind === 'load') require(path.join(TREE, ...perturb.module.split('/')));
// One environment read and one random draw the run does not make, at the start of the run.
if (perturb.kind === 'env-read') void process.env.APP_ORDERED_CONTROL;
if (perturb.kind === 'draw') crypto.randomUUID();
if (perturb.kind === 'leave-file') {
  // `at` is relative to the case folder (`work/...`, `config/...`): an unrelated file the failed run left behind.
  process.on('exit', () => quietly(() => {
    const at = path.join(HARNESS, '..', ...perturb.at.split('/'));
    fs.mkdirSync(path.dirname(at), { recursive: true });
    fs.writeFileSync(at, 'left\n');
  }));
}
