'use strict';
// The route oracle's recorder: what one run of a command-line entry did, at the edges a maker and the service can see, as one
// ordered event stream — so a later version of the code that sends the same requests by another route can be compared with the
// one that runs today, after today's route has been deleted.
//
// HOW IT RUNS. The entry script is started as a real child process (its `main` only runs when it is `require.main`), with this
// file `--require`d first. In the child (CHILD_ENV names its configuration) it replaces, before the entry loads:
//   - the request port (scripts/host/node-transport.js `nodeTransport`) with a strict fake service: every physical send is
//     recorded and answered from the scenario's answers (recording) or from the completions the oracle carries (checking);
//     a request nothing answers gets 501 and an `unexpected` event. Sockets are refused outright, so nothing reaches a network;
//   - the SDK's HTTP client (scripts/host/maker-sdk.js `createMakerSdk` options.httpClient) with one that records each logical
//     call (an `offer`) and how it settled, and runs the call inside the recorder's own AsyncLocalStorage so the port can tell
//     which offer each physical send belongs to — out of band: nothing is added to, or taken from, what the request carries;
//   - the clock, randomness, host and user names (FIXED below), so a run is repeatable at its source rather than masked after;
//   - every public file-system call that changes something (`mark` events), the subprocess runner, and stdout/stderr writes.
// Credentials are a fake `az` alone on PATH (helpers/fake-pac.js), answering one fake token. Every event is appended to a file
// synchronously, so a run that is ended from outside still leaves what it did up to that point.
//
// What it does NOT use: the product's AsyncLocalStorage or any store of it (the recorder makes one of its own, through the
// public node:async_hooks API), the request scope a request carries, or any module of the process-wide route. A
// named module list can be denied (`deny`): loading one through CommonJS `require` throws, which is how a later check proves
// the recorded behaviour does not depend on them. The hook sits on CommonJS resolution only — a native `import()` is not seen.
//
// SCOPE (below, written into every fixture's header) says exactly what the stream establishes, what it does not, and which
// fields the parent normalizes — by field name, never by a pattern over arbitrary text: no target, header value or body of a
// send is ever changed before it is compared or hashed.
const { PLUGIN_ROOT, TESTS_ROOT, isTestPath } = require('./plugin-root.js');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const SCHEMA = 'model-apps.route-oracle/2';
const RECORDER_VERSION = 3;
const ENVIRONMENT = 'https://contoso.crm.dynamics.com';
const CHILD_ENV = 'MODEL_APPS_ROUTE_ORACLE_CHILD';
// A fake bearer token, longer than the transport's scrub threshold so it is treated as a real one would be.
const FAKE_TOKEN = `oracle-fake-token-${'0123456789abcdef'.repeat(5)}`;
// Generated ids are `dec0de00-0000-4000-8000-<counter>`, so they can be told from the fixed ids of a scenario. A scenario's
// set-up generates `5eed0000-…` ids instead: they are part of the inputs, written once before the run starts.
const ID_PREFIX = 'dec0de00-0000-4000-8000-';
const SETUP_ID_PREFIX = '5eed0000-0000-4000-8000-';
// The two causal numbers an async mark carries from the child to the parent (installMarks), never into a fixture.
const ISSUED = 'asyncIssued';
const SEEN = 'asyncSeen';
const FIXED = Object.freeze({ time: Date.UTC(2025, 0, 1), hostname: 'oracle-host', username: 'oracle-user' });

// Headers no request of these command lines may carry: a solution header would add what is touched to a solution, the bypass
// headers skip the environment's own logic, and cookies or proxy credentials are not the plugin's to send.
const FORBIDDEN_HEADERS = Object.freeze(['MSCRM.SolutionUniqueName', 'MSCRM.BypassCustomPluginExecution', 'MSCRM.BypassBusinessLogicExecution', 'Cookie', 'Proxy-Authorization']);
const UNEXPECTED_ANSWER = Object.freeze({ status: 501, headers: { 'Content-Type': 'application/json; odata.metadata=minimal' }, body: '{"error":{"code":"0x80040216","message":"route oracle: no answer for this request"}}' });
// What a Windows process that a console Ctrl+C ended exits with (host/node/exit-cleanup.js STATUS_CONTROL_C_EXIT).
const STATUS_CONTROL_C_EXIT = 0xC000013A;
const RUN_LIMIT_MS = 120000;
// The pid a lock left by a killed run names once it is an input of another (seedInputs, writeInputs): one no system assigns, so the
// holder reads as gone wherever the recording replays. Linux never goes above 2^22 and macOS above 99999; Windows hands out small
// multiples of 4 (helpers/kill-target-client.js deadPid). The killed run's own pid is gone too, but a machine may hand it out again.
const GONE_PID = 2 ** 30;

const deepFreeze = (value) => {
  if (value && typeof value === 'object') { Object.values(value).forEach(deepFreeze); Object.freeze(value); }
  return value;
};

// What a recording establishes, and what it does not. Each `doesNotSee` entry is a limit a test states (route-oracle.test.js).
// Every recording's header carries this text as it was recorded, so a module path in it stays as written when the module moves
// (a rename here is a re-recording of every scenario).
const SCOPE = deepFreeze({
  sees: [
    'offer: each call of the SDK HTTP client (method, url, typed headers, body digest) and how it settled; no-send when it settled with no physical send',
    'send: each physical request at the port, keyed op#call#attempt (op: method and full target; call: the n-th offer that sent this op; attempt: the n-th send of it by that offer), with its offer (the offer in whose async context it was made, by identity — carried out of band, so the request is recorded exactly as sent; null when it was made in none; afterSettle or methodDiffers when it came after its offer settled or with another method), typed headers in order and casing, lossless body with the sha256 of its bytes, the transport policy it was given (every enumerable option but url, method, headers and body), what the cancel port its request port was made with answered to isCancelled() as it arrived (cancelled; absent when the port was made with none), and the forbidden headers it lacks or carries',
    'answer: the status, headers and body digest the fake service gave each send, and the delay before it (delayMs); or the transport failure after the send it gave instead (lost: its error code), handed to the client as its request port reports one ({ error, code })',
    'transport: each request port the run made, with its environment and overrides (an object, such as a cancel port, by its type; what a cancel port answers is on each send)',
    'mark: every public fs call (sync, callback, promise and FileHandle forms) that writes, creates, renames, copies, links, truncates, syncs, closes or removes, on any path, in the order it returned or completed',
    'spawn: each subprocess started through the exports of scripts/lib/process-runner.js (program and args); spawn-raw: one started through child_process elsewhere (program name only); kill-tree: a process tree ended through it',
    'stdout, stderr: every write, and what the process printed without one (an uncaught error)',
    'cancel, exit, end: an interrupt delivered at a declared send, the exit code, and how the process ended',
    'probe: a declared request (inputs.probes) the oracle offers through the HTTP client the entry built, before the client\'s first call of its own — what that client, and the gate the entry put around its port, do with a request the entry itself never makes; a probe of several calls offers them at once (with one frozen options object when declared), so each send must be matched to its own offer',
    'external: each call the fake az received',
    'dir, file, temp-left, home-left: the run folder after the process ended (each file digested), and what it left in its temporary folder and home — listed once every subprocess it started outside the runner (a detached one, such as the telemetry dispatcher, included) has ended too',
    'settlement: no mark under the run folder after the last stdout write (a recording or check that sees one fails)',
    'barrier: what the run did to the publication barrier (scripts/lib/publication-barrier.js), from a test-side wrapper of each barrier createPublicationBarrier returned — hold, quarantine, block, blockScope and route with their arguments; release with what it released; the verdict of allow, allowTables, allowTarget, allowScope and checkAppWrite with their arguments (only the outermost of nested calls); pin and unpin of a create (pinCreate and its release, with checked and refused); permit (withSendPermit: token and scope) and permit-dispatch, permit-withheld, permit-refused as its callbacks are called',
    // These two lines are carried by every recording's header as they were recorded: lib/managed-create-transport.js and
    // lib/managed-feature-contract.js have since moved to scripts/host/, where BOUNDARY_MODULES below names them.
    'gate: the verdict of each gate on a request of another method than GET or HEAD, emitted where it is decided, so before that request\'s send — publication (the barrier\'s gateRequest: pass, cut when it hands on another request, answered with the local status and code, refused), pin (pinScreen), publish and publish-permit (publishScreen, for a publish request), workflow-effect (createDeferredWorkflowGate of scripts/lib/deferred-workflow-gate.js) and managed-create (createDeferredManagedCreateGate of scripts/lib/managed-create-transport.js): pass, answered, handle, refused — and, for a handle (a send-once request), its dispatching() before the send and its answered() with the status and code it was handed (handle: dispatching, answered); gate-bind: a deferred gate bound to its run',
    'window: the lifecycle of each attempt send window of createAttemptSendObserver (scripts/lib/managed-feature-contract.js) — open (token, epoch), count (the store noted a dispatch), not-started, close and end',
    'receipt: each dashboard create receipt of that observer (withDashboardCreateReceipt) — open (token, send epoch, root), dispatch (the store noted its create sent), deliver (the create\'s answer handed back to the client: status and code), acknowledge (the store noted the answer), close (returned or threw)',
  ],
  doesNotSee: [
    'barrier queries: blocks, blockedTables, withheld, routedTables, routedWanted and gatesTransport are not events, only what follows from their answers; and a barrier, gate or observer that is not made through the exports of those four modules as they are today (a route that denies them, or builds its own) has no barrier, gate, window or receipt events at all — the wrappers are test-side, around today\'s exports',
    'below the port: TLS, proxies and what a socket would carry — the port is fake, and a socket asked for is refused and is an event of its own (network-refused)',
    'back-off time: how long the client waited between attempts (each attempt, and the Retry-After it was given, are seen; a wait is not)',
    'native import(): the deny list covers CommonJS require only',
    'file reads, opens for reading, metadata changes (chmod, utimes), the fs calls Node makes inside one public call, and the bytes written through a write stream (its creation is a mark; teardown opens none)',
    'the form a body was handed over in (string or bytes): only its bytes',
    // Every recording's header carries this text as it was recorded, so it keeps the paths the two modules had then; a module
    // since moved to scripts/host/ is named where it is now by PLATFORM_CODE below.
    'code that runs on one platform only (scripts/lib/windows-folder-acl.js, and holdParent, releaseHold, protectNewParent and removeUnprotectedParent of scripts/lib/temp-workspace.js: the access list, whoami, icacls, the file a list is saved to, and the hold file of the plugin\'s temporary folder on Windows): a call made under it is not recorded, and its randomness is drawn from a stream of its own; its own tests pin it',
    'which of several overlapping async fs calls completed first: see normalized',
    'non-enumerable request options (the request scope a request carries)',
    'the cancel port beyond isCancelled(): the fake port never subscribes to it, as the real adapter would to stop a send in flight',
  ],
  normalized: [
    'path fields (mark.path, mark.from, dir.path, file.path, temp-left, home-left): the run, temporary, home, fake-bin, work, plugin and node folders as <run>, <temp>, <home>, <bin>, <work>, <plugin>, <node> with / separators; the plugin\'s own temporary folder (<temp>/power-platform-skills-model-apps, with -<uid> where the system has owners) as <private-temp>; the six random characters of each folder mkdtemp made, in order, as <tempdir-N>; the process id, where it is a whole name segment outside an id, as <pid>',
    'text fields (mark.data.text, file.text): the value of a "pid" key as <pid> and of a "platform" key as <platform>',
    'stdout and stderr text: an absolute path under one of those folders (up to the next space, quote or line end) as a path field',
    'spawn.args: each argument as a path field',
    'order among overlapping async fs completions: in a run of consecutive async marks (callback, promise and FileHandle forms) with no other event between them, the marks are listed in the one order that keeps each mark issued after another completed after it (a causal pair is never reordered, also when a third call overlapping both bridges them) and otherwise takes the smallest line first, since the thread pool decides which of overlapping calls completes first; an async mark never moves past another event',
  ],
  fixed: [
    'the clock: Date is 2025-01-01T00:00:00.000Z for the whole run',
    'randomness: Math.random and crypto.randomBytes from seeded generators; crypto.randomUUID a counter (dec0de00-…, and 5eed0000-… while inputs are seeded)',
    'the machine: os.hostname() is oracle-host and os.userInfo().username is oracle-user',
    'answer timing, where a scenario declares inputs.answerTurn "immediate": each answer is given on a turn of the event loop of its own (setImmediate), scheduled as its request arrives, in recording and replay alike — so a service that answers asynchronously answers in the order the requests were sent',
    'answer timing, where a scenario declares inputs.answerTurn "settled": each answer is given in send order, at a join: once every async fs request the run had issued (reads included, whether it is a mark or not) and every Immediate it had scheduled completed, and two turns of the event loop passed with none in flight, however long that takes — so fs work running beside a request (a workspace made while a read is out) completes before its answer, in recording and replay alike, on a slow disk or a busy machine too',
  ],
});

const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');

// A body as the event records it, losslessly: UTF-8 text when the bytes round-trip, base64 otherwise; an object the caller
// handed over (a JSON body before the client serializes it) as its JSON.
function bodyOf(body) {
  if (body === undefined || body === null) return null;
  if (typeof body === 'string') return { text: body };
  if (ArrayBuffer.isView(body)) {
    const bytes = Buffer.from(body.buffer, body.byteOffset, body.byteLength);
    const text = bytes.toString('utf8');
    return Buffer.from(text, 'utf8').equals(bytes) ? { text } : { base64: bytes.toString('base64') };
  }
  try { return { json: JSON.stringify(body) }; } catch { return { unserializable: Object.prototype.toString.call(body) }; }
}

// Headers in the order and casing they were given, each with the type of its value (a number is not a string on the wire).
function headerList(headers) {
  if (!headers || typeof headers !== 'object') return [];
  return Object.keys(headers).map((name) => [name, Array.isArray(headers[name]) ? 'array' : typeof headers[name], headers[name]]);
}

// Options as a send was given them, but for the four that are recorded on their own: primitive values as they are, any other
// value by its type (a signal, an agent). Non-enumerable fields (the request scope) are deliberately not read.
function policyOf(options) {
  const out = {};
  if (!options || typeof options !== 'object') return out;
  for (const key of Object.keys(options).filter((k) => !['url', 'method', 'headers', 'body'].includes(k)).sort()) {
    const value = options[key];
    if (value === null || ['string', 'number', 'boolean'].includes(typeof value)) out[key] = value;
    else out[key] = { type: value === undefined ? 'undefined' : typeof value === 'function' ? 'function' : (value.constructor && value.constructor.name) || 'object' };
  }
  return out;
}

// The `depth` stack frames above `fn`, nearest first, as { file, name, line }. A frame reads `    at fn (node:fs:2345:3)`,
// `    at node:internal/fs/promises:10:2`, `    at Object.holdParent (C:\x\y.js:1:2)` or `    at async C:\x\y.js:1:2`.
function framesOf(fn, depth) {
  const limit = Error.stackTraceLimit;
  const holder = {};
  try {
    Error.stackTraceLimit = depth;
    Error.captureStackTrace(holder, fn);
  } finally {
    Error.stackTraceLimit = limit;
  }
  return String(holder.stack || '').split('\n').slice(1).map((line) => {
    const named = /at (?:async )?(\S+) \((.*):(\d+):\d+\)\s*$/.exec(line);
    if (named) return { file: named[2], name: named[1].split('.').pop(), line: Number(named[3]) };
    const bare = /at (?:async )?(.*):(\d+):\d+\s*$/.exec(line);
    return { file: bare ? bare[1] : '', name: '', line: bare ? Number(bare[2]) : 0 };
  });
}
const callerOf = (fn) => (framesOf(fn, 1)[0] || { file: '' }).file;
// Code that runs on one platform only, by design, and is pinned by its own tests: a call made with it on the stack (within
// PLATFORM_DEPTH frames) is not recorded, and draws its randomness from a stream of its own, so the platform it ran on does not
// shift what the rest of the run generates. On Windows the plugin's temporary folder is given an access list (whoami, icacls,
// a file the list is saved to — all naming the machine's user) and is held by a file while it is judged; elsewhere its mode
// does both, with no call of these.
const PLATFORM_CODE = deepFreeze([
  { file: 'scripts/host/windows-folder-acl.js' },
  // The private folder of this user (the account of what their builds made, host/made-here-account.js): a mode elsewhere, an access list on Windows, and there by
  // whatever its parent hands down. What it leaves is in `home-left`.
  { file: 'scripts/host/private-folder.js' },
  // Made by a thread on Windows, and here elsewhere: what is written into it is recorded (host/made-here-account.js).
  { file: 'scripts/host/private-account-folder.js' },
  { file: 'scripts/host/temp-workspace.js', functions: ['holdParent', 'releaseHold', 'protectNewParent', 'removeUnprotectedParent'] },
]);
const PLATFORM_DEPTH = 12;
// The plugin's own temporary folder (scripts/host/temp-workspace.js PARENT_NAME): `-<uid>` follows it where the system has
// owners, so it is a path root of its own.
const PRIVATE_TEMP_NAME = 'power-platform-skills-model-apps';

// ---------------------------------------------------------------------------------------------------------------------------
// Child side.

// The clock, randomness and machine names, fixed in every child (the seeding child as well): a generated value that reaches a
// send or a file is made the same at its source, so nothing it touches has to be masked.
function fixRun(config, underPlatform = () => false) {
  const os = require('node:os');
  const RealDate = Date;
  function OracleDate(...args) {
    if (!new.target) return new RealDate(FIXED.time).toString();
    return args.length ? new RealDate(...args) : new RealDate(FIXED.time);
  }
  OracleDate.prototype = RealDate.prototype;
  Object.setPrototypeOf(OracleDate, RealDate);
  OracleDate.now = () => FIXED.time;
  globalThis.Date = OracleDate;
  os.hostname = () => FIXED.hostname;
  const userInfo = os.userInfo;
  os.userInfo = function fixedUserInfo(...args) { return { ...userInfo.apply(this, args), username: FIXED.username }; };

  // mulberry32: small, fast, and the same sequence on every platform for the same seed. Random bytes draw from their own
  // stream, so a route that asks for more of one does not shift the other.
  const mulberry = (seed) => {
    let state = seed >>> 0;
    return () => {
      state = (state + 0x6D2B79F5) >>> 0;
      let t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  };
  const numbers = mulberry(config.seed);
  const platformNumbers = mulberry((config.seed ^ 0x9a7f) >>> 0);
  Math.random = function seededRandom() { return (underPlatform(seededRandom) ? platformNumbers : numbers)(); };
  const byteStream = mulberry((config.seed ^ 0x5eed) >>> 0);
  const platformBytes = mulberry((config.seed ^ 0x9a7e) >>> 0);
  const randomBytes = function seededBytes(size, callback) {
    const stream = underPlatform(seededBytes) ? platformBytes : byteStream;
    const bytes = Buffer.alloc(size);
    for (let i = 0; i < size; i += 1) bytes[i] = Math.floor(stream() * 256);
    if (typeof callback === 'function') { process.nextTick(callback, null, bytes); return undefined; }
    return bytes;
  };
  crypto.randomBytes = randomBytes;
  crypto.pseudoRandomBytes = randomBytes;
  // A run in a new process over what an earlier recorded run left (a chain) counts on from `idsFrom` (inputs.idsFrom, opt-in): its
  // counter would otherwise start where the earlier process's did, and mint the very ids that process minted — which a real
  // randomUUID never does across two processes, and which the page backend reads as the earlier turn sent again.
  let ids = config.mode === 'setup' ? 0 : Number(config.idsFrom) || 0;
  const uuid = () => `${config.mode === 'setup' ? SETUP_ID_PREFIX : ID_PREFIX}${(++ids).toString(16).padStart(12, '0')}`;
  crypto.randomUUID = uuid;
  if (globalThis.crypto) Object.defineProperty(globalThis.crypto, 'randomUUID', { value: uuid, configurable: true });
}

// ---------------------------------------------------------------------------------------------------------------------------
// The gate boundary (SCOPE.sees "barrier", "gate", "window", "receipt"): what the run's gates decided, recorded by wrappers
// around the exports of today's gate modules, installed as each module is first loaded — no product file is changed, and a
// module that is never loaded (or is denied) adds nothing. Every event is emitted synchronously where the decision is made,
// so its place in the stream is the program's own order: a gate verdict on a request comes before that request's send.
// Reads (GET, HEAD) pass every gate untouched, so only a request of another method has a gate event.
const BOUNDARY_MODULES = Object.freeze({
  barrier: 'scripts/host/publication-barrier.js',
  contract: 'scripts/host/managed-feature-contract.js',
  workflowGate: 'scripts/host/deferred-workflow-gate.js',
  createGate: 'scripts/host/managed-create-transport.js',
});
// A value as an event carries it: Sets and Maps as arrays, functions by their kind, depth-limited.
function plainOf(value, depth = 0) {
  if (value === undefined) return null;
  if (value === null || typeof value !== 'object') return typeof value === 'function' ? '[function]' : value;
  if (depth > 4) return '[deep]';
  if (value instanceof Set) return [...value].map((v) => plainOf(v, depth + 1));
  if (value instanceof Map) return [...value].map(([k, v]) => [plainOf(k, depth + 1), plainOf(v, depth + 1)]);
  if (Array.isArray(value)) return value.map((v) => plainOf(v, depth + 1));
  const out = {};
  for (const key of Object.keys(value)) out[key] = plainOf(value[key], depth + 1);
  return out;
}
// What a local or real answer says: its status and, for a JSON error, its code.
function answerOf(res) {
  if (!res || typeof res !== 'object') return { status: null };
  const status = res.statusCode !== undefined ? res.statusCode : res.status !== undefined ? res.status : null;
  let code;
  try { const j = JSON.parse(typeof res.body === 'string' ? res.body : ''); code = j && j.error && j.error.code; } catch { /* not JSON */ }
  return code ? { status, code } : { status };
}
const isRead = (req) => ['GET', 'HEAD'].includes(String((req && req.method) || 'GET').toUpperCase());
const opOf = (req) => `${String((req && req.method) || 'GET').toUpperCase()} ${String(req && req.url)}`;

function installBoundary({ emit, pluginFile, fold, Module, acknowledged = () => {} }) {
  const { AsyncLocalStorage } = require('node:async_hooks');
  const gateCalls = new AsyncLocalStorage();
  const receiptScopes = new AsyncLocalStorage();
  let depth = 0;
  // Emit only the outermost of nested barrier calls (quarantine blocks each scope through blockScope).
  const outer = (fn) => { depth += 1; try { return fn(depth === 1); } finally { depth -= 1; } };

  const wrapMethod = (object, name, around) => {
    const original = object[name];
    if (typeof original !== 'function') return;
    object[name] = function boundaryWrapped(...args) { return around(original.bind(this), args); };
  };

  // A screen `(req) => null | answer | handle`, or one that throws to refuse: its verdict on each request of another method.
  const screenVerdict = (gate, req, run) => {
    if (isRead(req)) return run();
    let result;
    try {
      result = run();
    } catch (error) {
      emit({ ev: 'gate', gate, op: opOf(req), verdict: 'refused', code: (error && error.code) || null });
      throw error;
    }
    if (result === null || result === undefined) emit({ ev: 'gate', gate, op: opOf(req), verdict: 'pass' });
    else if (typeof result === 'object' && (result.statusCode !== undefined || result.status !== undefined)) emit({ ev: 'gate', gate, op: opOf(req), verdict: 'answered', ...answerOf(result) });
    else {
      emit({ ev: 'gate', gate, op: opOf(req), verdict: 'handle' });
      // A send handle makes the request send-once: the client calls dispatching() synchronously before the send and answered()
      // with what came back. Both are told, over the handle itself (its own state stays where it is).
      if (result && typeof result === 'object') {
        const handle = Object.create(result);
        if (typeof result.dispatching === 'function') handle.dispatching = (...args) => { const out = result.dispatching(...args); emit({ ev: 'gate', gate, op: opOf(req), handle: 'dispatching' }); return out; };
        if (typeof result.answered === 'function') handle.answered = (res, ...rest) => { const out = result.answered(res, ...rest); emit({ ev: 'gate', gate, op: opOf(req), handle: 'answered', ...answerOf(res) }); return out; };
        return handle;
      }
    }
    return result;
  };

  function wrapBarrier(barrier) {
    for (const act of ['hold', 'quarantine', 'block', 'blockScope', 'route']) {
      wrapMethod(barrier, act, (original, args) => outer((top) => {
        const result = original(...args);
        if (top) {
          const [first, second, third, fourth] = args;
          if (act === 'hold') emit({ ev: 'barrier', act, token: first, scopes: plainOf(second), ids: plainOf(third), label: fourth === undefined ? null : fourth });
          else if (act === 'quarantine') emit({ ev: 'barrier', act, scopes: plainOf(first), ids: plainOf(second), label: third === undefined ? null : third });
          else emit({ ev: 'barrier', act, scope: plainOf(first), label: second === undefined ? null : second });
        }
        return result;
      }));
    }
    wrapMethod(barrier, 'release', (original, args) => outer((top) => {
      const released = original(...args);
      if (top) emit({ ev: 'barrier', act: 'release', token: args[0], released });
      return released;
    }));
    // Verdicts of the plain publish path and of an app write.
    for (const act of ['allow', 'allowTables', 'allowTarget', 'allowScope', 'checkAppWrite']) {
      wrapMethod(barrier, act, (original, args) => outer((top) => {
        const answer = original(...args);
        if (top) emit({ ev: 'barrier', act, args: plainOf(args), answer: plainOf(answer) });
        return answer;
      }));
    }
    wrapMethod(barrier, 'pinCreate', (original, args) => {
      const pin = original(...args);
      const named = { collection: pin.collection, id: pin.id };
      emit({ ev: 'barrier', act: 'pin', ...named });
      const release = pin.release;
      pin.release = function releasePin(...rest) {
        const out = release.apply(this, rest);
        emit({ ev: 'barrier', act: 'unpin', ...named, checked: pin.checked, refused: pin.refused });
        return out;
      };
      return pin;
    });
    wrapMethod(barrier, 'withSendPermit', (original, args) => {
      const [permit = {}, fn] = args;
      const token = permit.token;
      const told = (act, callback) => (typeof callback === 'function' ? function toldPermit(...rest) { emit({ ev: 'barrier', act, token }); return callback.apply(this, rest); } : callback);
      emit({ ev: 'barrier', act: 'permit', token, scope: plainOf(permit.scope) });
      const wrapped = { ...permit, onDispatch: told('permit-dispatch', permit.onDispatch), onWithheld: told('permit-withheld', permit.onWithheld), onRefused: told('permit-refused', permit.onRefused) };
      return original(wrapped, fn);
    });
    wrapMethod(barrier, 'gateRequest', (original, args) => {
      const request = args.length ? args[0] : require(pluginFile('scripts/host/dataverse-auth.js')).makeRequest;
      const through = typeof request === 'function' ? function throughGate(req) {
        const c = gateCalls.getStore();
        if (c && !c.told) {
          c.told = true;
          emit({ ev: 'gate', gate: 'publication', op: opOf(c.req), verdict: req === c.req ? 'pass' : 'cut' });
        }
        return request.call(this, req);
      } : request;
      const gated = original(through);
      return function gatedRecorded(req) {
        if (isRead(req)) return gated(req);
        const c = { req, told: false };
        const result = gateCalls.run(c, () => gated(req));
        // The gate decides synchronously at dispatch: a request it did not hand on was answered (or refused) here. Its answer is
        // a settled promise, read on the microtask after this call, before any I/O of the run.
        if (!c.told) {
          c.told = true;
          return Promise.resolve(result).then((res) => {
            emit({ ev: 'gate', gate: 'publication', op: opOf(req), verdict: 'answered', ...answerOf(res) });
            return res;
          }, (error) => {
            emit({ ev: 'gate', gate: 'publication', op: opOf(req), verdict: 'refused', code: (error && error.code) || null });
            throw error;
          });
        }
        return result;
      };
    });
    // The screen is called once, with the receiver and every argument it was given, by identity: a caller that shows it the
    // attempt as well as the request (engine/gates/create-facets.js pinStop) must meet the screen it would meet unrecorded. Its
    // own members (answerTo) are carried over as they are; the wrapper observes the verdict and never decides one.
    wrapMethod(barrier, 'pinScreen', (original, args) => {
      const screen = original(...args);
      return Object.assign(function pinScreened(...given) { return screenVerdict('pin', given[0], () => Reflect.apply(screen, this, given)); }, screen);
    });
    wrapMethod(barrier, 'publishScreen', (original, args) => {
      const port = original(...args);
      return Object.freeze({
        ...port,
        screen(req, except) {
          const result = port.screen(req, except);
          if (port.isPublish(req)) emit({ ev: 'gate', gate: except ? 'publish-permit' : 'publish', op: opOf(req), verdict: result.answer ? 'answered' : result.req !== req ? 'cut' : 'pass', ...(result.answer ? answerOf(result.answer) : {}) });
          return result;
        },
      });
    });
    return barrier;
  }

  // A store as a window or a receipt hands it on: the methods they call on it, each told, over the store itself.
  const toldStore = (store, told) => {
    const proxy = Object.create(store);
    for (const [name, event] of Object.entries(told)) {
      if (typeof store[name] !== 'function') continue;
      proxy[name] = (...args) => { const out = store[name](...args); emit(event(args, out)); return out; };
    }
    return proxy;
  };

  function wrapObserver(observer) {
    wrapMethod(observer, 'open', (original, args) => {
      const [store, token, epoch] = args;
      const counted = toldStore(store, {
        noteAttemptDispatch: ([t, e]) => ({ ev: 'window', act: 'count', token: t, epoch: e === undefined ? null : e }),
        noteAttemptNotStarted: ([t, e]) => ({ ev: 'window', act: 'not-started', token: t, epoch: e === undefined ? null : e }),
      });
      const window = original(counted, token, epoch);
      emit({ ev: 'window', act: 'open', token, epoch: epoch === undefined ? null : epoch });
      return {
        close() { emit({ ev: 'window', act: 'close', token }); return window.close(); },
        end() { emit({ ev: 'window', act: 'end', token }); return window.end(); },
      };
    });
    // A dashboard create receipt, entered ambient (withDashboardCreateReceipt) or over a view (withDashboardReceiptView, its push
    // handed the view): recorded the same, so the build's switch to the view leaves the recording as it was.
    const recordReceipt = (original, args) => {
      const [given = {}, fn, kind] = args;
      // A view's refusal witness (kind 'view') is no dashboard create receipt: it has no store and notes nothing of its own, so it
      // passes through unrecorded; its sends and its window's notes are recorded where every send's are.
      if (kind !== undefined) return original(...args);
      const scope = { token: given.token, dispatches: 0 };
      const store = given.store && typeof given.store === 'object' ? toldStore(given.store, {
        noteDashboardCreateDispatch: ([t]) => { scope.dispatches += 1; return { ev: 'receipt', act: 'dispatch', token: t }; },
        noteDashboardCreateAnswer: ([t]) => ({ ev: 'receipt', act: 'acknowledge', token: t }),
      }) : given.store;
      // An interrupt declared after this create's acknowledge (inputs.cancel.after) is delivered once the store has durably
      // noted the answer and before the SDK is handed it: the stop a maker's Ctrl+C makes in that window.
      if (store && store !== given.store && typeof store.noteDashboardCreateAnswer === 'function') {
        const noted = store.noteDashboardCreateAnswer;
        store.noteDashboardCreateAnswer = (...a) => { const out = noted(...a); acknowledged(); return out; };
      }
      emit({ ev: 'receipt', act: 'open', token: given.token, sendEpoch: given.sendEpoch === undefined ? null : given.sendEpoch, root: given.rootId === undefined ? null : String(given.rootId) });
      const closed = (outcome) => emit({ ev: 'receipt', act: 'close', token: given.token, outcome });
      return receiptScopes.run(scope, () => original({ ...given, store }, fn)).then((out) => { closed('returned'); return out; }, (error) => { closed('threw'); throw error; });
    };
    wrapMethod(observer, 'withDashboardCreateReceipt', recordReceipt);
    wrapMethod(observer, 'withDashboardReceiptView', recordReceipt);
    wrapMethod(observer, 'wrap', (original, args) => {
      const observed = original(...args);
      return function observedRecorded(req) {
        const scope = receiptScopes.getStore();
        const before = scope ? scope.dispatches : 0;
        const result = observed(req);
        // The receipt's own create noted its dispatch synchronously, before its send: its answer is delivered to the client here.
        if (!scope || scope.dispatches === before) return result;
        return Promise.resolve(result).then((res) => { emit({ ev: 'receipt', act: 'deliver', token: scope.token, op: opOf(req), ...answerOf(res) }); return res; });
      };
    });
    return observer;
  }

  const wrapGate = (gate, name) => {
    wrapMethod(gate, 'screen', (original, args) => screenVerdict(name, args[0], () => original(...args)));
    wrapMethod(gate, 'bind', (original, args) => { const out = original(...args); emit({ ev: 'gate-bind', gate: name }); return out; });
    return gate;
  };

  const wrappers = new Map([
    [fold(pluginFile(BOUNDARY_MODULES.barrier)), (exported) => wrapMethod(exported, 'createPublicationBarrier', (original, args) => wrapBarrier(original(...args)))],
    [fold(pluginFile(BOUNDARY_MODULES.contract)), (exported) => wrapMethod(exported, 'createAttemptSendObserver', (original, args) => wrapObserver(original(...args)))],
    [fold(pluginFile(BOUNDARY_MODULES.workflowGate)), (exported) => wrapMethod(exported, 'createDeferredWorkflowGate', (original, args) => wrapGate(original(...args), 'workflow-effect'))],
    [fold(pluginFile(BOUNDARY_MODULES.createGate)), (exported) => wrapMethod(exported, 'createDeferredManagedCreateGate', (original, args) => wrapGate(original(...args), 'managed-create'))],
  ]);
  const done = new Set();
  const load = Module._load;
  Module._load = function loadObservingGates(request, parent, isMain) {
    const exported = load.apply(this, arguments);
    if (done.size === wrappers.size || !exported || typeof exported !== 'object') return exported;
    let file;
    try { file = fold(Module._resolveFilename(request, parent, isMain)); } catch { return exported; }
    const wrap = wrappers.get(file);
    if (wrap && !done.has(file)) {
      done.add(file);
      wrap(exported);
    }
    return exported;
  };
}

// The engine route's receipt notes, in a parity child only (runEntry `nodeBridge`). That route notes its dashboard create's
// dispatch and answer on the build's latched binding store itself (engine/build/managed-lifecycle.js dashboardApply, through
// engine/gates/dispatch-facets.js receiptMark and delivered), never through the attempt send observer today's route records
// (installBoundary wrapObserver). So each store handle the store's rules open is observed in place (observeStoreOpeners) — the build compares
// the handle by identity — with every call forwarded with its receiver and arguments (the key included), and its return or
// throw kept as it was. A note is told (`store-note`) only once it returned; nothing is noted for the store or in its place.
// An interrupt declared after a create's acknowledge (inputs.cancel.after) is armed by its send (`arm`, from the port) and is
// delivered once, when the store has durably acknowledged the very receipt that send dispatched: the same root, attempt
// token, send epoch, dispatch token and body. A 2xx, another receipt's note or a note that threw is not that acknowledge.
// Each store handle the managed binding store's rules open (engine/managed/managed-bindings.js createManagedBindings: every set of
// rules made over a file store — the library binding's, host/managed-bindings.js, and the one each build's binding-group openers make,
// engine/build/writer/binding-groups.js), handed to `observe` in place. The factory is wrapped when its module loads, before any
// importer destructures it, and each set of rules it makes has its two openers wrapped before it is returned: openManagedBindings's
// handle, and openManagedContext's `store`. The rules' own call of openManagedBindings from openManagedContext is not wrapped (it is
// the same handle), and every call is forwarded with its receiver and arguments, its return or throw kept as it was.
function observeStoreOpeners({ pluginFile, fold, Module, observe, name }) {
  const file = fold(pluginFile('engine/managed/managed-bindings.js'));
  const load = Module._load;
  let done = false;
  const wrapped = {
    [name](request, parent, isMain) {
      const exported = load.apply(this, arguments);
      if (done || !exported || typeof exported.createManagedBindings !== 'function') return exported;
      let resolved;
      try { resolved = fold(Module._resolveFilename(request, parent, isMain)); } catch { return exported; }
      if (resolved !== file) return exported;
      done = true;
      const make = exported.createManagedBindings;
      exported.createManagedBindings = function createObserved(...args) {
        const rules = Reflect.apply(make, this, args);
        const opened = rules.openManagedBindings;
        rules.openManagedBindings = function openObserved(...a) { return observe(Reflect.apply(opened, this, a)); };
        const context = rules.openManagedContext;
        rules.openManagedContext = function contextObserved(...a) {
          const out = Reflect.apply(context, this, a);
          if (out && typeof out === 'object') observe(out.store);
          return out;
        };
        return rules;
      };
      return exported;
    },
  };
  Module._load = wrapped[name];
}
const STORE_NOTES = ['noteAttemptDispatch', 'noteAttemptNotStarted', 'noteDashboardCreateDraft', 'noteDashboardCreateDispatch', 'noteDashboardCreateAnswer'];
function installStoreNotes({ emit, pluginFile, fold, Module, acknowledged }) {
  const seen = new WeakSet();
  const receipts = new Map();
  let target = null;
  let fired = false;
  const told = {
    noteAttemptDispatch: ([token, epoch]) => ({ token, epoch: epoch === undefined ? null : epoch }),
    noteAttemptNotStarted: ([token, epoch]) => ({ token, epoch: epoch === undefined ? null : epoch }),
    noteDashboardCreateDraft: ([token, o = {}]) => {
      receipts.set(token, { root: String(o.rootId).toLowerCase(), epoch: o.sendEpoch, bodySha256: o.bodySha256, dispatchToken: null });
      return { token, epoch: o.sendEpoch, root: String(o.rootId).toLowerCase(), bodySha256: o.bodySha256 };
    },
    noteDashboardCreateDispatch: ([token, o = {}], out) => {
      const r = receipts.get(token);
      if (r && r.epoch === o.sendEpoch && r.bodySha256 === o.bodySha256) r.dispatchToken = out && out.dispatchToken;
      return { token, epoch: o.sendEpoch };
    },
    noteDashboardCreateAnswer: ([token, o = {}]) => {
      if (target && !fired && token === target.token && o.sendEpoch === target.epoch && o.dispatchToken === target.dispatchToken && o.bodySha256 === target.bodySha256) {
        fired = true;
        return { token, epoch: o.sendEpoch, then: acknowledged };
      }
      return { token, epoch: o.sendEpoch };
    },
  };
  const observe = (store) => {
    if (!store || typeof store !== 'object' || seen.has(store)) return store;
    seen.add(store);
    for (const name of STORE_NOTES) {
      const original = store[name];
      if (typeof original !== 'function') continue;
      store[name] = function storeNoted(...args) {
        const out = Reflect.apply(original, this, args);
        const { then, ...fields } = told[name](args, out);
        emit({ ev: 'store-note', note: name, ...fields });
        if (then) then();
        return out;
      };
    }
    return store;
  };
  observeStoreOpeners({ pluginFile, fold, Module, observe, name: 'loadObservingStore' });
  return {
    // The armed send's body names the receipt it is: the one whose dispatch was noted for exactly this body (a receipt's
    // bodySha256 is the SHA-256 of the body as canonical JSON, engine/gates/receipt-evidence.js), at the root it names.
    arm(body) {
      let sha = null;
      let root = null;
      try {
        const parsed = JSON.parse(Buffer.from(body === undefined || body === null ? '' : body).toString('utf8'));
        sha = sha256(require(pluginFile('engine/contract/canonical.js')).canonicalJson(parsed));
        root = String(parsed.formid).toLowerCase();
      } catch { sha = null; }
      const matching = [...receipts.entries()].filter(([, r]) => sha !== null && r.bodySha256 === sha && r.dispatchToken && r.root === root);
      target = matching.length === 1 ? { token: matching[0][0], ...matching[0][1] } : null;
      emit({ ev: 'store-note', note: 'armed', matched: matching.length });
    },
  };
}
// Today's dashboard draft, in a parity run's evidence sidecar only (runEntry `evidence`, today's route). Today's create records its
// draft on the attempt's store directly (host/dashboard-reconcile.js createReceipted: `store.noteDashboardCreateDraft(token, …)`), before
// it pins the create and long before the observer's receipt opens; the engine records the same draft through its receipt's prepare
// (engine/build/managed-lifecycle.js), which the parity child's store notes tell in the stream (installStoreNotes). So each store
// handle the store's rules open is observed in place (observeStoreOpeners), and a draft note that RETURNED is told to the sidecar with the number of
// stream lines written by then, e.g.
//   {"ev":"draft-note","at":264,"token":"dec0de00-…","epoch":1,"root":"f0574737-…","draftSha256":"c479…","bodySha256":"2dff…"}
// so the comparison can place it where its durable install ended. Nothing reaches the stream, and a note that threw is not told.
function installDraftEvidence({ evidence, written, pluginFile, fold, Module }) {
  const seen = new WeakSet();
  const observe = (store) => {
    if (!store || typeof store !== 'object' || seen.has(store) || typeof store.noteDashboardCreateDraft !== 'function') return store;
    seen.add(store);
    const original = store.noteDashboardCreateDraft;
    store.noteDashboardCreateDraft = function draftNoted(...args) {
      const out = Reflect.apply(original, this, args);
      const [token, o = {}] = args;
      evidence({ ev: 'draft-note', at: written(), token, epoch: o.sendEpoch, root: String(o.rootId).toLowerCase(), draftSha256: o.draftSha256, bodySha256: o.bodySha256 });
      return out;
    };
    return store;
  };
  observeStoreOpeners({ pluginFile, fold, Module, observe, name: 'loadObservingDraft' });
}

// A witness names WHICH producer made a send, rather than which wire it made: a compiler, a classifier or a constant can shape a
// send, but only the code on the call path of the client call sends it. Three kinds, each by declared name only:
//   - modules: [{ file, exports: [name | { name, returns: [method] }] }] — the named export (or, for a factory, each named method
//     of what it returns) runs as a scope: `reach` when it is entered (`at`, the scope it was entered within, and `by`, the
//     plugin frames on the stack that called it) and `reach-end` when it settles (`returned`, or `threw` with the error's
//     code). Wrapped in Module._load before the load returns, so an importer that destructures at load gets the scope too; a call
//     of the function from inside its own module does not (it never reads the export).
//   - sdk: [method] - the same, for the named methods of every SDK the entry builds (host/maker-sdk.js createMakerSdk), by name
//     and in the family the SDK places each in, whose
//     `by` frames name the producer that called the SDK: the one way to see a producer the module does not export.
//   - sends: [pattern] — a send whose `METHOD url` matches carries `from`, the plugin frames on the stack when it reached the
//     port (an await chain keeps its `async` frames; a callback queue does not, and then the scope stamp is the witness).
// Every send made inside a scope carries `reach`: the scopes it was made within, outermost first (an AsyncLocalStorage of the
// recorder's own carries them, as it carries offers). Frames are named by plugin-relative file and function name, never by
// line, so an unrelated edit of a producer file does not move a recording; vendored and test files are not producers, nor is
// the transport every send passes through (spec.transport: plugin-relative path prefixes — the client, the SDK adapter, the
// publication gate). At most spec.depth (default 12) frames are kept, nearest first: the producer and the step that ran it.
function installReach({ emit, pluginDir, fold, Module, spec }) {
  const { AsyncLocalStorage } = require('node:async_hooks');
  const store = new AsyncLocalStorage();
  let count = 0;
  const root = `${fold(path.resolve(pluginDir)).replace(/\\/g, '/')}/`;
  const own = (file) => {
    const f = fold(String(file)).replace(/\\/g, '/');
    if (!f.startsWith(root)) return null;
    const rel = f.slice(root.length);
    return /^(scripts|engine)\//.test(rel) && !/^scripts\/(vendor|tests)\//.test(rel) ? rel : null;
  };
  const transport = spec.transport || [];
  // A transport file cut in two when the writer moved into engine/ (a split in helpers/module-history.js, e.g.
  // scripts/host/managed-feature-contract.js: its old file is now a binding, its code lives in engine/managed/managed-feature-contract.js)
  // is still the transport: the part's frames are the cut file's own code, so they are skipped as its frames were. A split's origin
  // recorded before its binding moved (scripts/lib/ -> scripts/host/, a recorded move) is that binding at its path now, so it is
  // read through the moves too.
  const { readSplits, readMoves } = require('./module-history.js');
  const splits = readSplits();
  const moves = readMoves();
  const isTransport = (rel) => {
    const origin = splits.get(rel);
    const now = origin !== undefined ? moves.get(origin) || origin : undefined;
    return transport.some((prefix) => rel.startsWith(prefix) || (origin !== undefined && (origin.startsWith(prefix) || now.startsWith(prefix))));
  };
  const depth = spec.depth || 12;
  // A port function taken by engine/support/required-ports.js takePorts is called through ONE arrow of that module (boundTo's
  // `(...args) => invoke(fn, receiver, args)`), which reads nothing and decides nothing: that frame is never a producer's, so a
  // producer handed in as a port (a writer default) is witnessed by the frames that called it, as when its caller required it itself.
  // Only that frame is left out: the module's other frames (the check that reads a port, which may run a getter) are callers like any
  // other. The arrow is found by its text, not by a line number written here, so an edit above it does not lose it; the module must
  // hold it exactly once (route-oracle-reach-frames.test.js). The same holds for the arrow the page backend's Node binding hands each
  // library function and page read through (scripts/host/genpage-sdk.js `bare`: `(...args) => fn(...args)`, so the function is called
  // with no receiver and nothing of it is read): it hands on the call, as the base's direct call did, with no frame of its own. And for
  // the arrow verify's Node host hands the reader's artifact reads and translation export through (scripts/host/verify-node.js `bare`).
  const FORWARDING = [['engine/support/required-ports.js', '=> invoke(fn, receiver, args)'], ['scripts/host/genpage-sdk.js', '=> (...args) => fn(...args)'], ['scripts/host/verify-node.js', '=> (...args) => fn(...args)']];
  const forwarding = new Map(FORWARDING.map(([file, arrow]) => {
    const lines = fs.readFileSync(path.join(pluginDir, ...file.split('/')), 'utf8').split('\n');
    const at = lines.flatMap((text, i) => (text.includes(arrow) ? [i + 1] : []));
    if (at.length !== 1) throw new Error(`${file}: expected one forwarding arrow, found ${at.length}`);
    return [file, at[0]];
  }));
  const producers = (fn) => {
    const out = [];
    for (const { file, name, line } of framesOf(fn, 60)) {
      if (out.length === depth) break;
      const rel = own(file);
      if (!rel || forwarding.get(rel) === line || isTransport(rel)) continue;
      const last = out[out.length - 1];
      if (!last || last[0] !== rel || last[1] !== name) out.push([rel, name]);
    }
    return out;
  };
  const codeOf = (error) => (error && (typeof error.code === 'string' ? error.code : error.name)) || 'error';
  const scoped = (at, fn, createdBy) => function reachScope(...args) {
    const n = ++count;
    const parent = store.getStore() || [];
    emit({ ev: 'reach', n, at, within: parent.length ? parent[parent.length - 1] : null, by: producers(reachScope), ...(createdBy ? { createdBy } : {}) });
    const end = (outcome, error) => emit({ ev: 'reach-end', n, outcome, ...(error ? { code: codeOf(error) } : {}) });
    return store.run([...parent, n], () => {
      let out;
      try { out = fn.apply(this, args); } catch (error) { end('threw', error); throw error; }
      if (out && typeof out.then === 'function') return out.then((value) => { end('returned'); return value; }, (error) => { end('threw', error); throw error; });
      end('returned');
      return out;
    });
  };
  // A frozen or read-only member cannot be scoped: said in the stream, so a witness that never fires is not taken for a producer
  // that was never called.
  const scope = (obj, name, at, createdBy) => {
    if (!obj || typeof obj[name] !== 'function') return;
    try { obj[name] = scoped(at, obj[name], createdBy); } catch { /* read-only */ }
    if (!obj[name] || obj[name].name !== 'reachScope') emit({ ev: 'reach-unscoped', at });
  };
  const modules = new Map((spec.modules || []).map((m) => [fold(path.join(pluginDir, ...m.file.split('/'))), m]));
  // A witnessed module may have been split when the writer moved into engine/ (helpers/module-history.js splits): its binding keeps
  // the path and hands on the product's very functions, so a caller in engine/ calls the product past the binding. The product's
  // same-named plain exports are scoped too, under the witness's own `at` (the path the recordings' header names), so that call still
  // opens the scope; the binding, which loads the product first, then re-exports an already scoped function, and it is not scoped
  // twice (below). A factory witness is left to its own path.
  for (const [product, source] of require('./module-history.js').readSplits()) {
    const m = product !== source && (spec.modules || []).find((w) => w.file === source);
    const plain = m ? m.exports.filter((item) => typeof item === 'string') : [];
    if (plain.length) modules.set(fold(path.join(pluginDir, ...product.split('/'))), { file: m.file, exports: plain });
  }
  const done = new Set();
  const load = Module._load;
  Module._load = function loadScopingProducers(request, parent, isMain) {
    const exported = load.apply(this, arguments);
    if (done.size === modules.size || !exported) return exported;
    let file;
    try { file = fold(Module._resolveFilename(request, parent, isMain)); } catch { return exported; }
    const m = modules.get(file);
    if (!m || done.has(file)) return exported;
    done.add(file);
    for (const item of m.exports) {
      const name = typeof item === 'string' ? item : item.name;
      const at = `${m.file}#${name}`;
      if (exported[name] && exported[name].name === 'reachScope') continue;
      if (typeof item === 'string' || !item.returns) { scope(exported, name, at); continue; }
      const factory = exported[name];
      if (typeof factory !== 'function') continue;
      exported[name] = function reachFactory(...args) {
        // A returned method may run long after its factory leaves the stack. Capture the caller
        // at construction, then attach it only to reaches from this instance.
        const createdBy = item.traceFactory ? producers(reachFactory) : undefined;
        const made = factory.apply(this, args);
        for (const method of item.returns) scope(made, method, `${at}.${method}`, createdBy);
        return made;
      };
    }
    return exported;
  };
  const patterns = (spec.sends || []).map((p) => new RegExp(p));
  // The plugin reads an SDK's members where the SDK places them (engine/support/sdk-families.js familiesOf), as well as by name: the
  // families hold the very functions the SDK holds by name, so each one scoped by name is put in its family too, on a copy of the
  // families (another view of the same session keeps its own) - one read is one scope, whichever way it was reached. The symbol is
  // the registered one the plugin puts its families under; a tree that has none (a recording's base) has nothing to put.
  const FAMILIES = Symbol.for('power-platform-skills.model-apps.sdk-families');
  const scopeFamilies = (sdk, was) => {
    const own = Object.getOwnPropertyDescriptor(sdk, FAMILIES);
    if (!own || own.value === null || typeof own.value !== 'object') return;
    const families = {};
    for (const [family, members] of Object.entries(own.value)) {
      families[family] = { ...members };
      for (const [name, fn] of was) if (members[name] === fn && sdk[name] !== fn) families[family][name] = sdk[name];
    }
    try { Object.defineProperty(sdk, FAMILIES, { ...own, value: families }); } catch { /* read-only: its members are said unscoped above */ }
  };
  return {
    sdk: (sdk) => {
      const was = (spec.sdk || []).map((method) => [method, sdk && sdk[method]]);
      for (const method of spec.sdk || []) scope(sdk, method, `sdk.${method}`);
      if (sdk && (spec.sdk || []).length) scopeFamilies(sdk, was);
      return sdk;
    },
    stamp: (op, port) => {
      const within = store.getStore();
      return { ...(within && within.length ? { reach: within } : {}), ...(patterns.some((re) => re.test(op)) ? { from: producers(port) } : {}) };
    },
  };
}

function installChild(configFile) {
  const Module = require('node:module');
  const config = JSON.parse(fs.readFileSync(configFile, 'utf8'));
  global.__modelAppsRouteOracleConfig = config;
  const raw = { writeSync: fs.writeSync, openSync: fs.openSync };
  const out = raw.openSync(config.events, 'a');
  // Lines a derived view's call holds until it is known whether that call is its own offer (see `offer`); null outside one.
  const holding = { lines: null };
  let written = 0;
  const emit = (event) => (holding.lines ? holding.lines.push(event) : (written += 1, raw.writeSync(out, `${JSON.stringify(event)}\n`)));
  // The evidence sidecar (runEntry `evidence`): observer-only lines for the cross-route comparison, appended synchronously through
  // the same raw writer, so a line written before a kill is on disk and none is ever a mark or a line of the oracle's stream. A run
  // given no sidecar writes nothing and runs exactly as before.
  const evidenceOut = typeof config.evidence === 'string' ? raw.openSync(config.evidence, 'a') : null;
  const evidence = evidenceOut === null ? null : (event) => raw.writeSync(evidenceOut, `${JSON.stringify(event)}\n`);
  if (evidence) global.__modelAppsRouteOracleEvidence = evidence;
  // A module is named as today's plugin lays it out; in a checkout of an older release it is found where that release kept it
  // (helpers/plugin-layout.js), and an observer of a module the release does not have is not installed.
  const layout = require('./plugin-layout.js').layoutOf(config.pluginDir);
  const pluginFile = layout.file;
  const fold = (p) => (process.platform === 'win32' ? String(p).toLowerCase() : String(p));
  const os = require('node:os');
  emit({ ev: 'host', pid: process.pid, platform: process.platform, privateTemp: path.join(os.tmpdir(), typeof process.getuid === 'function' ? `${PRIVATE_TEMP_NAME}-${process.getuid()}` : PRIVATE_TEMP_NAME) });
  const platformFiles = new Map(PLATFORM_CODE.map((c) => [fold(pluginFile(c.file)), c.functions ? new Set(c.functions) : null]));
  const underPlatform = (fn) => framesOf(fn, PLATFORM_DEPTH).some(({ file, name }) => {
    const key = fold(file);
    if (!platformFiles.has(key)) return false;
    const only = platformFiles.get(key);
    return !only || only.has(name);
  });
  fixRun(config, underPlatform);
  if (config.mode === 'setup') return;

  // Deny the named modules, by resolved file: a CommonJS load of one throws, and says so in the stream. A native `import()`
  // resolves through the ESM loader, which this hook does not see (SCOPE.doesNotSee).
  if (Array.isArray(config.deny) && config.deny.length) {
    const key = (file) => fold(path.resolve(file));
    const denied = new Map(config.deny.map((rel) => [key(pluginFile(rel)), rel]));
    const resolve = Module._resolveFilename;
    Module._resolveFilename = function resolveDenying(request, ...rest) {
      const file = resolve.call(this, request, ...rest);
      const rel = denied.get(key(file));
      if (rel) {
        emit({ ev: 'denied-module', module: rel });
        const error = new Error(`route oracle: loading ${rel} is denied`);
        error.code = 'ROUTE_ORACLE_DENIED_MODULE';
        throw error;
      }
      return file;
    };
  }

  // No sockets: whatever the fake port does not answer must not find a real service.
  const refuse = (what) => () => {
    emit({ ev: 'network-refused', what });
    const error = new Error(`route oracle: ${what} is refused; every request goes through the fake port`);
    error.code = 'ROUTE_ORACLE_NO_NETWORK';
    throw error;
  };
  for (const [name, mod] of [['net', require('node:net')], ['tls', require('node:tls')]]) {
    mod.connect = refuse(`${name}.connect`);
    mod.createConnection = refuse(`${name}.createConnection`);
  }
  for (const [name, mod] of [['http', require('node:http')], ['https', require('node:https')]]) {
    mod.request = refuse(`${name}.request`);
    mod.get = refuse(`${name}.get`);
  }

  // Offers: each logical call of the SDK's HTTP client, and how it settled. Which offer a physical send belongs to is carried
  // out of band, by the async context the offer's call runs in (an AsyncLocalStorage of the recorder's own): nothing is added
  // to the request, so a header, option or body the product sends is recorded as it was sent — whatever its name — and two
  // calls in flight at once, with equal or frozen options, are each matched to their own sends.
  const { AsyncLocalStorage } = require('node:async_hooks');
  const owners = new AsyncLocalStorage();
  const inflight = new Map();
  // Where the stream stands, and whose offer's context the caller runs in (engine parity child only): the parity preload's port
  // entry observation reads it synchronously at the root port's entry, so the engine's send can be compared at the boundary
  // today's recorder records its own send at. A read only — nothing is written, held or scheduled. `held` counts lines a derived
  // view's call is holding (written after it, in order), so the position is `at + held` once they are written.
  if (config.nodeBridge) {
    global.__modelAppsRouteParityPosition = () => {
      const owner = owners.getStore();
      return { at: written, held: holding.lines ? holding.lines.length : null, o: owner ? owner.o : null };
    };
  }
  let offers = 0;
  const METHOD_OF = { get: 'GET', post: 'POST', patch: 'PATCH', delete: 'DELETE', put: 'PUT', postRaw: 'POST', patchRaw: 'PATCH' };
  const WITH_BODY = new Set(['post', 'patch', 'put', 'postRaw', 'patchRaw']);
  function describeError(error) {
    if (!error || typeof error !== 'object') return { value: String(error) };
    return { name: error.name, code: error.code, status: error.statusCode || error.status, message: String(error.message || '') };
  }

  // A derived view's call (engine parity child only, `observedPiece` below) is its own offer only when it does not reach the
  // offer client of the SDK the view came from: most view pieces hand the call on to that client, whose offer is then the call's
  // one logical offer (as it is on today's route), and the view adds only the evidence of which view made it. Whether it does is
  // known when the piece's synchronous part returns (a compat SDK member opens, sends and closes its door in one turn), so the
  // stream lines written meanwhile are held and written in order once that is known: with the view's offer line first when it is
  // its own offer, without it when an inner offer owns the call. Outside a view's call nothing is held.
  const viewCalls = [];
  const handing = [];
  const handOn = (entry, fn) => {
    handing.push(entry);
    try { return fn(); } finally { handing.pop(); }
  };
  async function offer(name, args, call, producer = null) {
    const at = WITH_BODY.has(name) ? 2 : 1;
    const options = args[at];
    const line = { ev: 'offer', o: 0, call: name, url: String(args[0]), headers: headerList(options && options.headers), body: bodyOf(WITH_BODY.has(name) ? args[1] : undefined) };
    const entry = { o: 0, method: METHOD_OF[name], sends: 0 };
    const own = () => {
      line.o = entry.o = ++offers;
      for (const viewCall of viewCalls) if (!viewCall.inner) viewCall.inner = entry.o;
      emit(line);
      inflight.set(entry.o, entry);
    };
    let sent;
    if (producer) {
      const viewCall = { inner: 0 };
      const kept = holding.lines;
      holding.lines = [];
      viewCalls.push(viewCall);
      let thrown = null;
      try {
        sent = handOn(entry, () => owners.run(entry, () => call(args)));
      } catch (error) {
        thrown = { error };
      } finally {
        viewCalls.pop();
        const held = holding.lines;
        holding.lines = kept;
        if (!viewCall.inner) own();
        for (const event of held) emit(event);
      }
      if (evidence) evidence({ ev: 'offer-producer', o: viewCall.inner || entry.o, nested: !!viewCall.inner, ...producer });
      if (viewCall.inner) {
        if (thrown) throw thrown.error;
        return sent;
      }
      if (thrown) {
        done({ error: describeError(thrown.error) });
        throw thrown.error;
      }
    } else {
      own();
      // The nearest offer handing this one on: a view piece between them (an SDK made over a lease view's piece) owns no offer.
      const by = handing.findLast((h) => h.o);
      if (evidence && by) evidence({ ev: 'offer-in', o: entry.o, in: by.o });
    }
    function done(event) {
      inflight.delete(entry.o);
      if (!entry.sends) emit({ ev: 'no-send', o: entry.o });
      emit({ ev: 'settle', o: entry.o, ...event });
    }
    try {
      const value = await (producer ? sent : handOn(entry, () => owners.run(entry, () => call(args))));
      // The caller-visible value's preimage, the very text digestValue hashes, for a comparison that must read a differing settle.
      if (evidence) evidence({ ev: 'settle-preimage', o: entry.o, text: valueText(value) });
      done({ value: digestValue(value) });
      return value;
    } catch (error) {
      done({ error: describeError(error) });
      throw error;
    }
  }
  // Installed before any plugin module loads (the SDK below loads many), so every importer of a gate module gets its wrapped
  // exports, whether it reads them at load or at call time.
  // A cancel declared `after: 'acknowledge'` is armed by its send (below) and delivered when that create's receipt has noted
  // the service's answer, not at the send itself.
  let armed = false;
  installBoundary({ emit, pluginFile, fold, Module, acknowledged: () => { if (armed) { armed = false; cancel(); } } });
  const storeNotes = config.nodeBridge ? installStoreNotes({ emit, pluginFile, fold, Module, acknowledged: () => cancel() }) : null;
  if (!config.nodeBridge && evidence) installDraftEvidence({ evidence, written: () => written, pluginFile, fold, Module });
  // The engine's managed-create window (engine parity child only). Today's configuration driver runs each managed set through
  // its context's `run` member, which the reach witness scopes (createManagedCreateContext.run); the engine's create drivers run
  // the same body through the context's sealed checked run instead (host/managed-checked-run.js checkedRunOf, called by
  // host/build-create-drivers.js), which is no member of the context, so no reach opens for it. Each such run is told to the
  // evidence sidecar only (`checked-run`: where in the stream it began and ended, how it settled), and each reach opened in its
  // async context (`reach-in`), so the comparison can hold the window and what it owned to today's — no reach is made for it.
  // Only where the scenario's reach witness scopes that member (scenarios.js managed-value-retry): elsewhere today's run shows no
  // window either, so an engine one would be a difference of the witness, not of the route.
  const scopesContextRun = Boolean(config.reach && (config.reach.modules || []).some((m) => m.file === 'scripts/host/managed-create-context.js'
    && (m.exports || []).some((x) => x.name === 'createManagedCreateContext' && (x.returns || []).includes('run'))));
  const checkedRuns = config.nodeBridge && evidence && scopesContextRun ? new AsyncLocalStorage() : null;
  const reachEmit = checkedRuns ? (line) => {
    const k = line.ev === 'reach' ? checkedRuns.getStore() : undefined;
    if (k !== undefined) evidence({ ev: 'reach-in', n: line.n, k });
    emit(line);
  } : emit;
  if (checkedRuns) {
    const sealed = require(pluginFile('scripts/host/managed-checked-run.js'));
    const checkedRunOf = sealed.checkedRunOf;
    let runs = 0;
    try {
      sealed.checkedRunOf = function observedCheckedRunOf(...given) {
        const runChecked = Reflect.apply(checkedRunOf, this, given);
        return function observedCheckedRun(...args) {
          const k = ++runs;
          const begin = written;
          const told = (how) => evidence({ ev: 'checked-run', k, begin, end: written, ...how });
          let out;
          try {
            out = checkedRuns.run(k, () => Reflect.apply(runChecked, this, args));
          } catch (error) {
            told({ outcome: 'threw', thrown: describeError(error) });
            throw error;
          }
          if (out && typeof out.then === 'function') out.then(() => told({ outcome: 'returned' }), (error) => told({ outcome: 'threw', error: describeError(error) }));
          else told({ outcome: 'returned', sync: true });
          return out;
        };
      };
    } catch { /* read-only: said below */ }
    if (sealed.checkedRunOf === checkedRunOf) evidence({ ev: 'view-unobserved', base: 'checked-run' });
  }
  const reach = config.reach ? installReach({ emit: reachEmit, pluginDir: config.pluginDir, fold, Module, spec: config.reach }) : null;
  // The engine route's publish permits (engine parity child only). Today's publish runs under the barrier's own withSendPermit,
  // which the barrier wrapper above tells as `permit` and its callbacks as `permit-dispatch` / `-withheld` / `-refused`. On the
  // engine route the barrier's withSendPermit is never called: every permit, managed or ordinary, enters the run's
  // runPublishPermit (engine/gates/dispatch-facets.js, reached through engine/gates/build-dispatch.js createBuildPermit and, for an
  // ordinary dashboard, engine/build/apply-lease-ports.js ordinaryProducer.permit), which keeps the callbacks and calls them at the
  // handoff the run admits. The same records are told here, at that entrance and as those callbacks are called — the run's own
  // checks still decide, over the same arguments, the callbacks only told before each runs, exactly as today's wrapper does.
  if (config.nodeBridge && layout.has('engine/gates/dispatch-facets.js')) {
    const facets = require(pluginFile('engine/gates/dispatch-facets.js'));
    const made = facets.createDispatchFacets;
    try {
      facets.createDispatchFacets = function observedDispatchFacets(...given) {
        const out = Reflect.apply(made, this, given);
        const methods = out && out.methods;
        const runPermit = methods && methods.runPublishPermit;
        if (typeof runPermit === 'function') {
          methods.runPublishPermit = function observedPublishPermit(from, args, fn) {
            if (args === null || typeof args !== 'object') return Reflect.apply(runPermit, this, [from, args, fn]);
            const token = args.token;
            const told = (act, callback) => (typeof callback === 'function' ? function toldPermit(...rest) { emit({ ev: 'barrier', act, token }); return callback.apply(this, rest); } : callback);
            emit({ ev: 'barrier', act: 'permit', token, scope: plainOf(args.scope) });
            const wrapped = { ...args, onDispatch: told('permit-dispatch', args.onDispatch), onWithheld: told('permit-withheld', args.onWithheld), onRefused: told('permit-refused', args.onRefused) };
            return Reflect.apply(runPermit, this, [from, wrapped, fn]);
          };
        }
        return out;
      };
    } catch { /* read-only: said below */ }
    if (facets.createDispatchFacets === made && evidence) evidence({ ev: 'view-unobserved', base: 'publish-permit' });
  }
  const scoped = (sdk) => (reach && sdk ? reach.sdk(sdk) : sdk);
  const makerSdk = require(pluginFile('scripts/host/maker-sdk.js'));
  const createMakerSdk = makerSdk.createMakerSdk;
  // The engine route's derived views (engine parity child only). A lease's SDKs are views of the build's two SDKs made by
  // `withTransport(wrap)` (host/build-root-leases.js derive), and a fork of a reader SDK likewise: each view sends through what
  // `wrap` returns for each of its pieces, bound to the lease's lineage, never through the client the SDK was made with, so the
  // offer client above never sees its calls and the reach scope never sees its members. Each piece `wrap` returns is observed
  // as an offer client of its own (the same `offer`, the same stream shape), and the view itself is reach-scoped and observed in
  // turn, before anything fences it. `wrap` is called with the very transport and receiver it was given; the piece it returns is
  // copied with every own key (the call-entry symbol included) and only its request methods replaced, so a door the SDK opens on
  // it reaches the same bound view synchronously. Which view made an offer goes to the evidence sidecar only.
  let views = 0;
  const observedPiece = (piece, producer) => {
    if (!piece || typeof piece !== 'object') return piece;
    const out = {};
    for (const key of Reflect.ownKeys(piece)) {
      const own = Object.getOwnPropertyDescriptor(piece, key);
      if (own && own.enumerable) out[key] = piece[key];
    }
    for (const name of Object.keys(METHOD_OF)) {
      if (typeof piece[name] === 'function') out[name] = (...args) => offer(name, args, (given) => Reflect.apply(piece[name], piece, given), producer);
    }
    return out;
  };
  // A view is derived through `withTransport`, or, by the engine over one of its own layers, through the session's AUTHORIZED_VIEW
  // (engine/transport/write-outcome.js), which keeps the session's write permission: both are observed alike, in place, so a route
  // tells the same views wherever it derives them. The derivation observed is the session's own, called as it is: the permission is
  // never read, made or handed on here. Its key is taken from the session's module only once an SDK is made, when that module has
  // loaded it already, so the recorder loads no plugin module of its own.
  const observeViews = (made, base) => {
    if (!config.nodeBridge || !made || typeof made.withTransport !== 'function') return made;
    const observing = (derive) => function observedDerivation(wrap, ...more) {
      const view = ++views;
      let piece = 0;
      const observed = typeof wrap === 'function' ? function observedWrap(...given) { return observedPiece(Reflect.apply(wrap, this, given), { view, base, piece: ++piece }); } : wrap;
      const derived = Reflect.apply(derive, this, [observed, ...more]);
      if (evidence) evidence({ ev: 'view', view, base, pieces: piece });
      return observeViews(scoped(derived), `${base}>${view}`);
    };
    const derive = made.withTransport;
    try { made.withTransport = observing(derive); } catch { /* read-only: said below */ }
    if (made.withTransport === derive && evidence) evidence({ ev: 'view-unobserved', base });
    // A release has no engine and so no session view of its own: only its `withTransport` derivations are observed there. In today's
    // layout the session's module is loaded already when an SDK is made, so taking its key here rather than first loads nothing new.
    if (!layout.modern) return made;
    const { AUTHORIZED_VIEW } = require(pluginFile('engine/transport/write-outcome.js'));
    const authorized = made[AUTHORIZED_VIEW];
    if (typeof authorized === 'function') try { made[AUTHORIZED_VIEW] = observing(authorized); } catch { /* read-only: never derived through then */ }
    return made;
  };
  // A gate run's role clients (engine/gates/gate-run.js viewOf: `view.dataverse`, `view['translation-export']`, ...) are views bound
  // straight over the run's connection of that role, not derived from an SDK: today's route has no offer client in their place
  // (its equivalent call is an SDK's offer, an offer an SDK hands on to another SDK's, or no offer at all), so none is made for
  // them. Each call is told to the evidence sidecar only (`role-call`): its role, request, the offer it was handed on by (if any),
  // where in the stream it began and ended, how it settled, and each send made in it (`role-send`). A view bound over a piece's
  // transport (made with a `receiver`, the `bind` an SDK's pieces are made through) is that piece, observed above.
  const roleCalls = new AsyncLocalStorage();
  if (config.nodeBridge && evidence) {
    const lineage = require(pluginFile('engine/context/scope-lineage.js'));
    const bindView = lineage.bindView;
    let roleViews = 0;
    let calls = 0;
    const roleCall = (name, args, fn, role, view) => {
      const at = WITH_BODY.has(name) ? 2 : 1;
      const options = args[at];
      const by = handing[handing.length - 1];
      const pending = viewCalls[viewCalls.length - 1];
      const call = { r: ++calls, role, view, call: name, url: String(args[0]), headers: headerList(options && options.headers), body: bodyOf(WITH_BODY.has(name) ? args[1] : undefined), begin: written };
      const told = (how) => evidence({ ev: 'role-call', ...call, in: by ? by.o || (pending && pending.inner) || null : null, end: written, ...how });
      let result;
      try {
        result = roleCalls.run(call, () => Reflect.apply(fn, null, [args]));
      } catch (error) {
        told({ thrown: describeError(error) });
        throw error;
      }
      if (!result || typeof result.then !== 'function') {
        told({ value: digestValue(result), text: valueText(result), sync: true });
        return result;
      }
      return result.then((value) => { told({ value: digestValue(value), text: valueText(value) }); return value; }, (error) => { told({ error: describeError(error) }); throw error; });
    };
    try {
      lineage.bindView = function observedRole(base, line, role, options = {}) {
        const bound = Reflect.apply(bindView, this, [base, line, role, options]);
        if (options && options.receiver !== undefined) return bound;
        const view = ++roleViews;
        const out = {};
        for (const key of Reflect.ownKeys(bound)) {
          const own = Object.getOwnPropertyDescriptor(bound, key);
          if (own && own.enumerable) out[key] = bound[key];
        }
        for (const name of Object.keys(METHOD_OF)) {
          if (typeof bound[name] === 'function') out[name] = (...args) => roleCall(name, args, (given) => Reflect.apply(bound[name], bound, given), String(role), view);
        }
        return Object.isFrozen(bound) ? Object.freeze(out) : out;
      };
    } catch { /* read-only: said below */ }
    if (lineage.bindView === bindView) evidence({ ev: 'view-unobserved', base: 'roles' });
  }
  let sdks = 0;
  makerSdk.createMakerSdk = function recordingOffers(options, ...rest) {
    const client = options && options.httpClient;
    if (!client) return observeViews(scoped(createMakerSdk.call(this, options, ...rest)), `sdk${++sdks}`);
    const wrapped = {};
    // The client's own keys, and the request methods it answers without owning them: the page backend's client is a Proxy over an
    // empty object (host/genpage-sdk.js watchThrottles, host/app-component-scope.js wrap), so it has no own keys at all, and copying
    // only those would hand the SDK a client with no `get`.
    const names = new Set([...Object.keys(client), ...Object.keys(METHOD_OF).filter((name) => typeof client[name] === 'function')]);
    for (const name of names) {
      wrapped[name] = typeof client[name] === 'function' && METHOD_OF[name] ? (...args) => offer(name, args, (given) => client[name](...given)) : client[name];
    }
    const sdk = observeViews(scoped(createMakerSdk.call(this, { ...options, httpClient: wrapped }, ...rest)), `sdk${++sdks}`);
    // Probes (inputs.probes): offered once, through the client the entry built, before the SDK's first call of its own (its
    // workspace set-up), one after the other — so where they fall in the stream is fixed. Each is an offer like any other. A
    // probe of `together` calls offers them at once (all in flight before any is answered), each given the same deeply frozen
    // options object when `sharedOptions` is set: what the port must tell apart by identity alone. Every SDK the entry builds
    // with a client gets the hook and the first whose set-up RUNS offers them: the build makes two and sets up the first only
    // when its spec uses configuration (build-model-app.js), so a hook on the first SDK alone would never fire for the rest.
    // A probe declared `to: 'service'` is the oracle's own observation of the organisation, not a request of the run: it is still
    // an offer (same line, same ordinal, same place), but its call goes straight to the fake service's port, never through the
    // entry's client. The product route's client sends only what holds a ticket of the run, so a probe offered through it is
    // refused unsent (gate-scope-refused) and would observe nothing; one that tests that client or its gate is left without `to`.
    const probes = Array.isArray(config.probes) ? config.probes : [];
    if (probes.length && sdk && typeof sdk.initWorkspace === 'function') {
      const init = sdk.initWorkspace;
      sdk.initWorkspace = async function probingFirst(...args) {
        if (probed) return init.apply(this, args);
        probed = true;
        for (const p of probes) {
          emit({ ev: 'probe', name: p.name });
          if (Array.isArray(p.together)) {
            const options = p.sharedOptions ? deepFreeze(JSON.parse(JSON.stringify(p.sharedOptions))) : undefined;
            await Promise.all(p.together.map((q) => Promise.resolve().then(() => wrapped[q.call](...q.args, ...(options ? [options] : []))).catch(() => { /* the settle line says how it ended */ })));
            continue;
          }
          if (p.to === 'service') {
            try { await offer(p.call, p.args, (given) => port({ method: METHOD_OF[p.call], url: given[0] })); } catch { /* the settle line says how it ended */ }
            continue;
          }
          try { await wrapped[p.call](...p.args); } catch { /* the settle line says how it ended */ }
        }
        return init.apply(this, args);
      };
    }
    return sdk;
  };
  let probed = false;

  // The port: a strict fake service. A send is keyed by its op (method and full target, as sent), its call (the n-th offer to
  // send that op; a send no offer owns is a call of its own) and its attempt (the n-th send of that op by that offer).
  const http = require('node:http');
  const calls = new Map();
  const completions = new Map((config.completions || []).map((c) => [`${c.op}#${c.call}#${c.attempt}`, c]));
  const scenario = config.mode === 'record' ? require(config.scenarioModule).scenarios[config.scenario] : null;
  const shared = {};
  // "settled" answers (SCOPE): each waits for the one before it, then for the run to reach a join — no fs request and no
  // Immediate of the run's own in flight — and two quiet turns past it. A request is counted from its async resource's init to
  // its callback's after hook (or its destroy, for one cancelled): the libuv request of a callback or promise fs call and a
  // FileHandle's close (the FileHandle itself lives until it is closed and is not a request). A read is counted too: a chain
  // such as stat, then mkdir, has no write in flight while its stat is out. There is no turn limit: a limit is a time budget in
  // disguise (a slow disk or a busy machine used it up, and an answer overtook the fs work beside it), so an fs request that
  // never completed holds the answer until the run limit fails the run, which is a failure that says so rather than another
  // order. Only a scenario that asks for it pays for the hook.
  let settledChain = Promise.resolve();
  const joinPending = new Set();
  let ownTurn = false;
  if (config.answerTurn === 'settled') {
    const counted = new Set(['FSREQCALLBACK', 'FSREQPROMISE', 'FILEHANDLECLOSEREQ', 'Immediate']);
    require('node:async_hooks').createHook({
      init(id, type) { if (!ownTurn && counted.has(type)) joinPending.add(id); },
      after(id) { joinPending.delete(id); },
      destroy(id) { joinPending.delete(id); },
    }).enable();
  }
  const ownImmediate = () => {
    ownTurn = true;
    try { return new Promise((resolve) => setImmediate(resolve)); } finally { ownTurn = false; }
  };
  const fsSettled = async () => {
    for (let quiet = 0; quiet < 2;) {
      await ownImmediate();
      quiet = joinPending.size === 0 ? quiet + 1 : 0;
    }
  };
  // What a cancel port's isCancelled() answered, or how it failed: the one fact of it a send depends on.
  const cancelAnswer = (cancelPort) => {
    try { return cancelPort.isCancelled(); } catch (error) { return { threw: (error && error.name) || 'error' }; }
  };
  // `node`: the send is a Node request the parity bridge served (below); it is recorded as handed to Node and answered in the
  // answer's own shape, which the bridge delivers to Node's request as the service would. Every other send is the fake port's.
  async function port(req, transportOptions = {}, node = false) {
    const options = req || {};
    new URL(options.url); // eslint-disable-line no-new
    const headers = options.headers || {};
    for (const name of Object.keys(headers)) {
      http.validateHeaderName(name);
      for (const value of Array.isArray(headers[name]) ? headers[name] : [headers[name]]) http.validateHeaderValue(name, value);
    }
    const method = String(options.method || 'GET').toUpperCase();
    const url = String(options.url);
    const op = `${method} ${url}`;
    // The offer whose call this send was made in, by identity; a send made in no offer's context belongs to none. One made
    // after its offer settled, or of another method than its offer's, is still that offer's, and says so.
    const owner = owners.getStore() || null;
    const ownership = owner && !inflight.has(owner.o) ? { afterSettle: true } : owner && owner.method !== method ? { methodDiffers: owner.method } : {};
    if (owner) owner.sends += 1;
    const slot = calls.get(op) || { count: 0, byOffer: new Map() };
    calls.set(op, slot);
    let call;
    let attempt;
    if (owner && slot.byOffer.has(owner.o)) {
      const c = slot.byOffer.get(owner.o);
      c.attempts += 1;
      ({ call } = c);
      attempt = c.attempts;
    } else {
      slot.count += 1;
      call = slot.count;
      attempt = 1;
      if (owner) slot.byOffer.set(owner.o, { call, attempts: 1 });
    }
    const lower = new Set(Object.keys(headers).map((h) => h.toLowerCase()));
    const inRole = roleCalls.getStore();
    if (inRole && evidence) evidence({ ev: 'role-send', r: inRole.r, op, call, attempt });
    emit({
      ev: 'send', op, call, attempt, offer: owner ? owner.o : null, ...ownership, method, url, headers: headerList(headers), body: bodyOf(options.body), policy: policyOf(options), ...(node ? { node: true } : {}),
      ...(transportOptions.cancel ? { cancelled: cancelAnswer(transportOptions.cancel) } : {}),
      ...(reach ? reach.stamp(op, port) : {}),
      forbiddenAbsent: FORBIDDEN_HEADERS.filter((h) => !lower.has(h.toLowerCase())), forbiddenPresent: FORBIDDEN_HEADERS.filter((h) => lower.has(h.toLowerCase())),
    });
    if (config.cancel && config.cancel.op === op && config.cancel.call === call && config.cancel.attempt === attempt) {
      if (config.cancel.after !== 'acknowledge') return cancel();
      // In a parity child the receipt notes on the latched store are the authority (installStoreNotes), never the observer's.
      if (storeNotes) storeNotes.arm(options.body);
      else armed = true;
    }
    // Scheduled as the request arrives, so the turns come in send order whichever answer is computed first.
    const turn = config.answerTurn === 'immediate' ? new Promise((resolve) => setImmediate(resolve)) : null;
    let previous = null;
    let release = () => {};
    if (config.answerTurn === 'settled') {
      previous = settledChain;
      settledChain = new Promise((resolve) => { release = resolve; });
    }
    let answer = null;
    if (scenario) {
      const text = typeof options.body === 'string' ? options.body : options.body ? Buffer.from(options.body).toString('utf8') : '';
      let json;
      try { json = text ? JSON.parse(text) : undefined; } catch { json = undefined; }
      const at = url.indexOf('/api/data/');
      const rest = at < 0 ? url : url.slice(url.indexOf('/', at + '/api/data/'.length));
      answer = scenario.answer({ method, url, path: decodeURIComponent(rest), headers, text, json, call, attempt, op }, shared);
      // An in-memory organisation answers asynchronously (helpers/fake-lifecycle-org.js request); a rule list answers at once.
      // Only a promise is awaited, so a scenario that answers synchronously keeps the timing it was recorded with.
      if (answer && typeof answer.then === 'function') answer = await answer;
      answer = answer || null;
    } else {
      answer = completions.get(`${op}#${call}#${attempt}`) || null;
    }
    if (turn) await turn;
    if (previous) {
      await previous;
      await fsSettled();
    }
    if (!answer) {
      emit({ ev: 'unexpected', op, call, attempt });
      answer = UNEXPECTED_ANSWER;
    }
    const delayMs = Number.isInteger(answer.delayMs) && answer.delayMs > 0 ? answer.delayMs : 0;
    if (delayMs) await new Promise((resolve) => setTimeout(resolve, delayMs));
    // An answer lost after the send: the port reports the failure the way the Node adapter does, `{ error, code }`.
    if (answer.lost) {
      emit({ ev: 'answer', op, call, attempt, lost: answer.lost, message: answer.message, ...(delayMs ? { delayMs } : {}) });
      release();
      return node ? { lost: answer.lost, message: answer.message } : { error: answer.message, code: answer.lost };
    }
    const body = answer.body === undefined ? '' : String(answer.body);
    const pieces = node && Array.isArray(answer.chunks) ? { chunks: answer.chunks.map(String), ...(Number.isInteger(answer.cutAfter) ? { cutAfter: answer.cutAfter } : {}) } : {};
    emit({ ev: 'answer', op, call, attempt, status: answer.status, headers: headerList(answer.headers), body, ...pieces, ...(delayMs ? { delayMs } : {}) });
    release();
    if (node) return { status: answer.status, headers: { ...(answer.headers || {}) }, body, ...pieces };
    return { statusCode: answer.status, headers: { ...(answer.headers || {}) }, body: options.binary ? Buffer.from(body, 'utf8') : body };
  }
  // A cancel at a declared send: the interrupt is delivered as a terminal or console delivers it — to the process's SIGINT
  // listeners when it has any (host/node/exit-cleanup.js then ends it as the platform would), otherwise by the platform's default.
  function cancel() {
    const listeners = process.listenerCount('SIGINT');
    emit({ ev: 'cancel', signal: 'SIGINT', handled: listeners > 0, ...(config.cancel && config.cancel.after ? { after: config.cancel.after } : {}) });
    // In a parity child the engine preload's port snapshot is written now, synchronously, before the interrupt (which may end the
    // process with no exit handler running); a child without the preload has no such hook and is cut exactly as before.
    if (config.nodeBridge && typeof global.__modelAppsRouteParityCut === 'function') global.__modelAppsRouteParityCut();
    if (listeners > 0) process.emit('SIGINT', 'SIGINT');
    // With no listener the platform's default ends the process at once, no exit handler running: a SIGINT on POSIX, and on
    // Windows (where Node delivers a signal to itself by terminating the process) exit status 1.
    else process.kill(process.pid, 'SIGINT');
    return new Promise(() => {});
  }
  // A release has no request port: its sends are Node requests (dataverse-auth.js makeRequest), answered by the release peer below.
  if (layout.has('scripts/host/node-transport.js')) {
    const transport = require(pluginFile('scripts/host/node-transport.js'));
    transport.nodeTransport = (envUrl, overrides = {}) => {
      emit({ ev: 'transport', environment: String(envUrl), overrides: policyOf(overrides) });
      const given = overrides || {};
      return { request: (req) => port(req, given) };
    };
  }
  // The engine route's own sends (scripts/host/node/http.js dispatch) are Node requests below every port above. Only in a child
  // its parent started with the parity preload, or for a product-route recording (runEntry `nodeBridge`), are those to the fixture's exact origin answered, by the
  // same port; any other target, `get`, and every direct net/TLS connect stay refused, as do all of them in every other child.
  // An older release (helpers/plugin-layout.js) sends only in Node's classic form, from dataverse-auth.js makeRequest; its peer
  // answers that form, whatever kind of recording this is.
  if (!layout.modern) {
    const { createReleaseRequest } = require('./release-node-request.js');
    require('node:https').request = createReleaseRequest({ origin: config.environment, serve: (req) => port(req, {}), refuse: refuse('https.request') });
  } else if (config.nodeBridge) {
    // A recording of the product route (runEntry `productRoute`) has no preload to bring the logical clock, and needs it: this
    // child freezes Date.now (fixRun), and the engine's node clock re-arms until now() passes a backoff's end, so a retry's wait
    // would never elapse. Only the HTTP client's backoffs are made logical; no file is written (no workDir), so the run's own
    // marks are all it records.
    if (config.productRoute) require('./route-parity-clock.js').installRouteClock({ Module, pluginDir: config.pluginDir, logical: true, epoch: FIXED.time });
    const { createNodeRequest } = require('./route-parity-node-request.js');
    require('node:https').request = createNodeRequest({
      origin: config.environment,
      serve: (req) => port(req, {}, true),
      refuse: refuse('https.request'),
      interrupted: (what) => emit({ ev: 'network-refused', what }),
    });
  }
  // The Power Apps service client (host/power-apps-service-client.js: the SDK's connectivity reads, GET only, on the Business
  // Application Platform and Power Apps runtime hosts) sends through dataverse-auth.js makeRequest, which it takes at load, so
  // it would ask for a socket. Its `request` seam is given the port instead, as its exports are first loaded: each of its
  // reads is then a send like any other, answered by the scenario (with no offer — it is not the SDK's Dataverse client).
  const serviceClient = fold(pluginFile('scripts/host/power-apps-service-client.js'));
  const loadBeforeClient = Module._load;
  let clientWrapped = false;
  Module._load = function loadGivingClientPort(request, parent, isMain) {
    const exported = loadBeforeClient.apply(this, arguments);
    if (clientWrapped || !exported || typeof exported.createPowerAppsServiceClient !== 'function') return exported;
    let file;
    try { file = fold(Module._resolveFilename(request, parent, isMain)); } catch { return exported; }
    if (file !== serviceClient) return exported;
    clientWrapped = true;
    const create = exported.createPowerAppsServiceClient;
    exported.createPowerAppsServiceClient = (deps = {}) => create({ ...deps, request: deps.request || ((req) => port(req)) });
    return exported;
  };

  installMarks(emit, underPlatform);
  installSpawns(emit, pluginFile, fold, underPlatform);

  for (const name of ['stdout', 'stderr']) {
    const stream = process[name];
    const write = stream.write;
    stream.write = function recordingWrite(chunk, ...rest) {
      emit({ ev: name, text: typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8') });
      return write.call(this, chunk, ...rest);
    };
  }
  process.on('exit', (code) => emit({ ev: 'exit', code }));
}

// Durable marks: every public fs call that changes something, on any path, recorded when it returns (sync) or completes
// (callback, promise, FileHandle). A call Node's own fs code makes inside one public call is not a mark of its own: Node
// versions differ in whether, say, writeFileSync opens through the module's exports (Node 20) or in one binding call (later),
// so a call whose caller is a `node:` frame is passed through unrecorded.
function installMarks(emit, underPlatform) {
  const { fileURLToPath } = require('node:url');
  const fromNode = (fn) => callerOf(fn).startsWith('node:') || underPlatform(fn);
  const abs = (p) => {
    if (typeof p === 'string') return path.resolve(p);
    if (Buffer.isBuffer(p)) return path.resolve(p.toString('utf8'));
    if (p instanceof URL) return fileURLToPath(p);
    return null;
  };
  const fdPaths = new Map();
  const mark = (op, facts, more) => emit({ ev: 'mark', op, path: facts.path, ...facts.extra, ...more });
  // Causal order of async calls: each is numbered when it is issued (`issued`), and its completion notes how many had been
  // issued by then (`seen`). One issued after another completed (its `issued` > the other's `seen`) may depend on it, so the
  // parent keeps their order; only calls that overlapped are put in a canonical order (canonicalOrder). Both numbers are
  // dropped from the oracle's lines.
  let asyncIssued = 0;
  const issue = () => { asyncIssued += 1; return asyncIssued; };
  const order = (k) => ({ [ISSUED]: k, [SEEN]: asyncIssued });
  const encodingOf = (opt) => (typeof opt === 'string' ? opt : opt && typeof opt === 'object' ? opt.encoding : undefined);
  const dataOf = (data, encoding) => {
    if (typeof data === 'string') return bodyOf(encoding && !/^utf-?8$/i.test(encoding) ? Buffer.from(data, encoding) : data);
    if (ArrayBuffer.isView(data)) return bodyOf(data);
    return null;
  };
  // write(fd, buffer, offset?, length?, position?) / write(fd, buffer, { offset, length, position }) / write(fd, string, position?, encoding?)
  const writeData = (data, a, b) => {
    if (typeof data === 'string') return dataOf(data, typeof b === 'string' ? b : 'utf8');
    if (!ArrayBuffer.isView(data)) return null;
    const bytes = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
    const [offset, length] = a && typeof a === 'object' ? [a.offset || 0, a.length] : [a || 0, b];
    return dataOf(bytes.subarray(offset, length === undefined || length === null ? undefined : offset + length));
  };
  const vectorData = (list) => dataOf(Buffer.concat((list || []).map((v) => Buffer.from(v.buffer, v.byteOffset, v.byteLength))));
  const writing = (flags) => (typeof flags === 'number' ? (flags & 3) !== 0 || (flags & 64) !== 0 : /[wax+]/.test(String(flags || 'r')));
  const handles = new WeakMap();
  const target = (arg) => {
    if (typeof arg === 'number') return fdPaths.get(arg) || null;
    if (arg && typeof arg === 'object' && handles.has(arg)) return handles.get(arg);
    return abs(arg);
  };

  const one = (args) => { const p = abs(args[0]); return p ? { path: p, extra: {} } : null; };
  const two = (args) => { const from = abs(args[0]); const to = abs(args[1]); return to ? { path: to, extra: { from } } : null; };
  const symlink = (args) => { const to = abs(args[1]); return to ? { path: to, extra: { from: String(args[0]) } } : null; };
  const content = (args) => { const p = target(args[0]); return p ? { path: p, extra: { data: dataOf(args[1], encodingOf(args[2])) } } : null; };
  const removal = (args) => { const p = abs(args[0]); return p ? { path: p, extra: { recursive: Boolean(args[1] && args[1].recursive) } } : null; };
  const mkdir = (args) => { const p = abs(args[0]); return p ? { path: p, extra: {}, after: (made) => ({ created: made !== undefined }) } : null; };
  const mkdtemp = (args) => { const p = abs(args[0]); return p ? { path: p, extra: {}, after: (made) => ({ path: made }) } : null; };
  const open = (args) => { const p = abs(args[0]); const flags = typeof args[1] === 'function' ? undefined : args[1]; return p && writing(flags) ? { path: p, extra: { flags: flags === undefined ? 'r' : flags }, after: (fd) => { fdPaths.set(fd, p); return {}; } } : null; };
  const fdWrite = (args) => { const p = fdPaths.get(args[0]); return p ? { path: p, extra: { data: writeData(args[1], args[2], args[3]) } } : null; };
  const fdVector = (args) => { const p = fdPaths.get(args[0]); return p ? { path: p, extra: { data: vectorData(args[1]) } } : null; };
  const fdOnly = (args) => { const p = fdPaths.get(args[0]); return p ? { path: p, extra: {} } : null; };
  const fdClose = (args) => { const p = fdPaths.get(args[0]); if (p) fdPaths.delete(args[0]); return p ? { path: p, extra: {} } : null; };
  const FACTS = {
    writeFile: content, appendFile: content, rename: two, copyFile: two, link: two, symlink, cp: two,
    unlink: one, rmdir: one, truncate: one, rm: removal, mkdir, mkdtemp, open, write: fdWrite, writev: fdVector,
    fsync: fdOnly, fdatasync: fdOnly, ftruncate: fdOnly, close: fdClose,
  };

  for (const [name, describe] of Object.entries(FACTS)) {
    const sync = fs[`${name}Sync`];
    if (typeof sync === 'function') {
      fs[`${name}Sync`] = function recordingSync(...args) {
        if (fromNode(recordingSync)) return sync.apply(this, args);
        const facts = describe(args);
        let result;
        try {
          result = sync.apply(this, args);
        } catch (error) {
          if (facts) mark(`${name}Sync`, facts, { failed: error.code || 'error' });
          throw error;
        }
        if (facts) mark(`${name}Sync`, facts, facts.after ? facts.after(result) : {});
        return result;
      };
    }
    const callback = fs[name];
    if (typeof callback === 'function') {
      const wrapped = function recordingCallback(...args) {
        if (fromNode(recordingCallback) || typeof args[args.length - 1] !== 'function') return callback.apply(this, args);
        const cb = args.pop();
        const facts = describe(args);
        const k = facts ? issue() : 0;
        return callback.call(this, ...args, (error, ...results) => {
          if (facts) mark(name, facts, { ...(error ? { failed: error.code || 'error' } : facts.after ? facts.after(...results) : {}), ...order(k) });
          cb(error, ...results);
        });
      };
      // util.promisify reads the argument names of a callback with several results (fs.write) from a symbol on the function.
      for (const symbol of Object.getOwnPropertySymbols(callback)) if (typeof callback[symbol] !== 'function') wrapped[symbol] = callback[symbol];
      fs[name] = wrapped;
    }
    const promised = fs.promises[name];
    if (typeof promised === 'function' && !['write', 'writev', 'fsync', 'fdatasync', 'ftruncate', 'close'].includes(name)) {
      fs.promises[name] = async function recordingPromise(...args) {
        if (fromNode(recordingPromise)) return promised.apply(this, args);
        const facts = describe(args);
        const k = facts ? issue() : 0;
        let result;
        try {
          result = await promised.apply(this, args);
        } catch (error) {
          if (facts) mark(`promises.${name}`, facts, { failed: error.code || 'error', ...order(k) });
          throw error;
        }
        if (facts) {
          if (name === 'open') { handles.set(result, facts.path); instrumentHandle(result, facts.path); mark('promises.open', facts, order(k)); } else mark(`promises.${name}`, facts, { ...(facts.after ? facts.after(result) : {}), ...order(k) });
        }
        return result;
      };
    }
  }
  // The methods of a FileHandle opened for writing through fs.promises.open.
  const HANDLE = {
    write: (args) => ({ data: writeData(args[0], args[1], args[2]) }),
    writev: (args) => ({ data: vectorData(args[0]) }),
    writeFile: (args) => ({ data: dataOf(args[0], encodingOf(args[1])) }),
    appendFile: (args) => ({ data: dataOf(args[0], encodingOf(args[1])) }),
    truncate: () => ({}), sync: () => ({}), datasync: () => ({}), close: () => ({}),
  };
  function instrumentHandle(handle, file) {
    for (const [method, describe] of Object.entries(HANDLE)) {
      const real = handle[method];
      if (typeof real !== 'function') continue;
      Object.defineProperty(handle, method, {
        configurable: true,
        writable: true,
        value: async function recordingHandle(...args) {
          if (fromNode(recordingHandle)) return real.apply(handle, args);
          const extra = describe(args);
          const k = issue();
          try {
            const result = await real.apply(handle, args);
            mark(`handle.${method}`, { path: file, extra }, order(k));
            return result;
          } catch (error) {
            mark(`handle.${method}`, { path: file, extra }, { failed: error.code || 'error', ...order(k) });
            throw error;
          }
        },
      });
    }
  }
  const createWriteStream = fs.createWriteStream;
  fs.createWriteStream = function recordingStream(...args) {
    const p = fromNode(recordingStream) ? null : abs(args[0]);
    if (p) mark('createWriteStream', { path: p, extra: {} }, {});
    return createWriteStream.apply(this, args);
  };
}

// Subprocesses: the plugin starts them through scripts/host/process-runner.js, whose exports are wrapped before any module
// destructures them (host/dataverse-auth.js takes execFileAsync at load). A child_process call that does not come from the
// runner (or from Node itself) is a raw spawn, recorded by its program name only: its arguments may carry a machine's paths.
function installSpawns(emit, pluginFile, fold, underPlatform) {
  const childProcess = require('node:child_process');
  const runnerFile = fold(pluginFile('scripts/host/process-runner.js'));
  // Only exec and execSync take a command line (`git status`); the other forms take the program itself, whose path may hold a
  // space (`C:\\Program Files\\nodejs\\node.exe`), so it is not split.
  const programOf = (file, via) => path.basename(via === 'exec' || via === 'execSync' ? String(file).trim().split(/\s+/)[0] || '' : String(file)).replace(/\.(cmd|bat|exe)$/i, '');
  for (const name of ['spawn', 'spawnSync', 'execFile', 'execFileSync', 'exec', 'execSync', 'fork']) {
    const real = childProcess[name];
    if (typeof real !== 'function') continue;
    childProcess[name] = function recordingRawSpawn(file, ...rest) {
      const from = callerOf(recordingRawSpawn);
      const raw = !from.startsWith('node:') && fold(from) !== runnerFile && !underPlatform(recordingRawSpawn);
      if (raw) emit({ ev: 'spawn-raw', via: name, name: programOf(file, name) });
      const child = real.call(this, file, ...rest);
      // Out of band (never a line): the process the parent waits for before it lists what the run left (waitForSpawned).
      if (raw && child && Number.isInteger(child.pid)) emit({ ev: 'spawned', pid: child.pid });
      return child;
    };
  }
  let runner;
  try { runner = require(pluginFile('scripts/host/process-runner.js')); } catch { return; }
  for (const name of ['execFileAsync', 'runSync', 'spawnProcess', 'spawnResultSync', 'spawnResultTree']) {
    const real = runner[name];
    if (typeof real !== 'function') continue;
    runner[name] = function recordingSpawn(program, args, ...rest) {
      const seen = !underPlatform(recordingSpawn);
      if (seen) emit({ ev: 'spawn', via: name, name: String(program), args: Array.isArray(args) ? args.map(String) : [] });
      if (name !== 'runSync') return real.call(this, program, args, ...rest);
      // A synchronous tree call (`deps.tree`) ends its tree inside a helper process this recorder is not loaded in, so its kill is seen
      // here instead: the error it throws carries `containment` exactly when that helper ended the tree.
      try { return real.call(this, program, args, ...rest); } catch (error) {
        if (seen && error && error.containment) emit({ ev: 'kill-tree' });
        throw error;
      }
    };
  }
  if (typeof runner.killProcessTree === 'function') {
    const kill = runner.killProcessTree;
    runner.killProcessTree = function recordingKill(...args) { if (!underPlatform(recordingKill)) emit({ ev: 'kill-tree' }); return kill.apply(this, args); };
  }
}

// What a settled call answered, as a digest: the SDK's view of it, which the oracle compares without carrying it twice.
function digestValue(value) {
  if (value === undefined) return { undefined: true };
  const text = valueText(value);
  if (text === null) return { unserializable: true };
  return { sha256: sha256(text), ...(value && typeof value === 'object' && 'status' in value ? { status: value.status } : {}) };
}

/** The text digestValue hashes for a settled value: undefined is undefined, an unserializable value is null. */
function valueText(value) {
  if (value === undefined) return undefined;
  try {
    const text = JSON.stringify(value, (k, v) => (v && v.type === 'Buffer' && Array.isArray(v.data) ? { buffer: Buffer.from(v.data).toString('base64') } : v));
    return text === undefined ? String(value) : text;
  } catch {
    return null;
  }
}

if (process.env[CHILD_ENV] && !global.__modelAppsRouteOracleChild) {
  global.__modelAppsRouteOracleChild = true;
  const configFile = process.env[CHILD_ENV];
  delete process.env[CHILD_ENV];
  installChild(configFile);
}

// ---------------------------------------------------------------------------------------------------------------------------
// Parent side.

const PLUGIN_DIR = path.resolve(PLUGIN_ROOT);
const RECORDER = __filename;
const SETUP_CODE = 'const c = global.__modelAppsRouteOracleConfig; require(c.scenarioModule).scenarios[c.scenario].setup(c.setupArgs);';

// The folders of one run inside `workDir`: the run folder (the maker's app folder lives in it), the temporary folder the
// child is given, its home, the fake `az`, and the recorder's own files.
function runFolders(workDir) {
  fs.mkdirSync(workDir, { recursive: true });
  // The real path: a process's working folder is the real one on macOS (/var is a link to /private/var), and a short 8.3 name
  // in a Windows temporary folder (RUNNER~1) is expanded by some calls and not by others.
  const real = fs.realpathSync.native(workDir);
  const at = (name) => path.join(real, name);
  const dirs = { work: real, run: at('run'), temp: at('tmp'), home: at('home'), bin: at('bin') };
  for (const dir of Object.values(dirs)) fs.mkdirSync(dir, { recursive: true });
  return { ...dirs, events: at('events.jsonl'), config: at('child.json'), stdout: at('stdout.txt'), stderr: at('stderr.txt') };
}

// The preloads that choose the build command line's host: none. The build has one route, the product's own selection (`null`: every
// committed build recording was made on it and is replayed with nothing injected, record-route-oracle.js buildRouteOf), so a build run
// that names no route, or any other, is refused rather than run on a host the product no longer has. An entry other than the build
// command line chooses no build host, and naming one for it is refused too.
const BUILD_ENTRY = 'scripts/build-model-app.js';
function buildRoutePreloads(entry, buildRoute) {
  if (entry !== BUILD_ENTRY) {
    if (buildRoute !== undefined) throw new Error(`${entry} chooses no build host, so it is given none (asked for ${JSON.stringify(buildRoute)})`);
    return [];
  }
  if (buildRoute !== null) throw new Error(`a build runs only on the product's own selection (null), not ${JSON.stringify(buildRoute)}`);
  return [];
}

// The file a recording's `source.entry` names in the plugin copy `pluginDir`. The name is the one the suite gave it when it lived inside the
// plugin, plugin-relative: a product entry (`scripts/teardown-model-app.js`) or a test driver (`scripts/tests/helpers/teardown-engine-entry.js`).
// The suite now lives outside the plugin (evals/model-apps/suite), so a test driver is found in the suite beside `pluginDir`; a copy keeps the
// repository's layout (helpers/route-oracle-kit.js copyPlugin). Recorded names are evidence and are never rewritten.
function entryFile(pluginDir, entry) {
  const base = isTestPath(entry) ? path.join(pluginDir, path.relative(PLUGIN_DIR, TESTS_ROOT)) : pluginDir;
  return path.join(base, ...entry.split('/'));
}

// The child's environment: nothing of the caller's but what Windows needs to start a process, a PATH that holds only the fake
// `az`, the run's own temporary folder and home, and every telemetry opt-out (a recording is not usage).
function childEnv(dirs, fakeAz, extra) {
  const env = {};
  for (const key of ['SystemRoot', 'SYSTEMROOT', 'windir', 'WINDIR', 'ComSpec', 'COMSPEC', 'PATHEXT']) if (process.env[key] !== undefined) env[key] = process.env[key];
  Object.assign(env, {
    PATH: dirs.bin, TEMP: dirs.temp, TMP: dirs.temp, TMPDIR: dirs.temp, HOME: dirs.home, USERPROFILE: dirs.home, APPDATA: dirs.home, LOCALAPPDATA: dirs.home, XDG_CONFIG_HOME: dirs.home,
    FAKE_PAC_CONFIG: fakeAz.configPath,
    POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1', POWER_PLATFORM_SKILLS_TELEMETRY_PCF_OPTOUT: '1',
    ...extra,
  });
  return env;
}

function spawnChild(args, { cwd, env, dirs, timeoutMs = RUN_LIMIT_MS }) {
  const { spawn } = require('node:child_process');
  const outFd = fs.openSync(dirs.stdout, 'w');
  const errFd = fs.openSync(dirs.stderr, 'w');
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { cwd, env, stdio: ['ignore', outFd, errFd], windowsHide: true });
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = child.kill('SIGKILL'); }, timeoutMs);
    child.on('error', (error) => { clearTimeout(timer); reject(error); });
    child.on('close', (status, signal) => {
      clearTimeout(timer);
      fs.closeSync(outFd);
      fs.closeSync(errFd);
      resolve({ status, signal, timedOut });
    });
  });
}

// A raw subprocess may outlive the run: the build's telemetry dispatcher is detached and, under the opt-out, still writes its
// local mirror under <home> after the build exits. What the run left is listed once it has ended, so the listing does not race
// it; at the limit the listing goes ahead, and a pid still running is left alone: it may have been handed out again to another
// process (helpers/detached-children.js waitForPids).
const waitForSpawned = (pids) => require('./detached-children.js').waitForPids(pids);

// A lock a killed run left, as an input of the next (host/process-owner.js stamps it), e.g.
//   {"v":1,"pid":1073741824,"at":1735689600000,"host":"oracle-host","platform":"win32","rnd":"tvfby7bag2"}
// (on Linux also "ns" and "start"). Its holder is GONE_PID on the recording's fixed host; what names the machine — the platform,
// the Linux pid namespace — cannot be carried from the machine that recorded it to one that replays it (a lock of another
// platform is kept, rightly), so the input keeps the rest, `{ at, rnd, … }`, and writeInputs stamps it for the machine it is
// written on, as the killed run would have stamped it there.
const STAMP_KEYS = ['v', 'pid', 'at', 'host', 'platform', 'ns', 'start'];
function goneHolderOf(text) {
  let value;
  try { value = JSON.parse(text); } catch { return null; }
  if (!value || typeof value !== 'object' || value.v !== 1 || value.pid !== GONE_PID || value.host !== FIXED.hostname) return null;
  const rest = Object.fromEntries(Object.entries(value).filter(([key]) => !STAMP_KEYS.includes(key)));
  return { at: value.at, ...rest };
}
function goneHolderText({ at, ...rest }) {
  const { ownerStamp } = require(path.join(PLUGIN_DIR, 'scripts', 'host', 'process-owner.js'));
  return JSON.stringify({ ...ownerStamp({ pid: GONE_PID, hostname: () => FIXED.hostname, now: () => at }), ...rest });
}

// Writes the scenario's input files (paths as `<run>/…`) into the run folder.
function writeInputs(dirs, files) {
  for (const file of files || []) {
    const abs = path.join(dirs.run, ...file.path.replace(/^<run>\//, '').split('/'));
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, file.goneHolder ? goneHolderText(file.goneHolder) : file.base64 !== undefined ? Buffer.from(file.base64, 'base64') : file.text);
  }
}

// Every file and folder under `root`, sorted, as posix paths relative to it.
function listTree(root) {
  const out = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      const abs = path.join(dir, entry.name);
      const rel = path.relative(root, abs).split(path.sep).join('/');
      if (entry.isDirectory()) { out.push({ rel, abs, dir: true }); walk(abs); } else out.push({ rel, abs, dir: false });
    }
  };
  if (fs.existsSync(root)) walk(root);
  return out;
}

// Runs a scenario's set-up (seeding the files it starts from) in a child with the fixed clock and seeded ids, and answers the
// files it left under the run folder, as `<run>/…` paths with their exact bytes. `pluginDir` runs the set-up in another checkout,
// with this suite copied into it (its scenario module is the caller's to name there): an older release (helpers/plugin-layout.js)
// cannot read the files today's build leaves, so a set-up's prior build there is the release's own. A release's set-up child gets
// the same fake Azure CLI a recorded run gets (runEntry): its token reads go through it, and today's set-up never reads one.
async function seedInputs({ scenarioModule, scenario, workDir, seed, pluginDir = PLUGIN_DIR }) {
  const dirs = runFolders(workDir);
  const config = { mode: 'setup', events: dirs.events, runDir: dirs.run, pluginDir, seed, scenarioModule, scenario, setupArgs: { runDir: dirs.run, environment: ENVIRONMENT } };
  fs.writeFileSync(dirs.config, JSON.stringify(config));
  // A set-up's prior build (helpers/route-oracle-org.js) runs in this process through helpers/reach-cli.js on the engine host, as a
  // maker's apply does, over an in-memory socket answered by the scenario's environment (reach-cli.js engineRouteOver).
  const release = !require('./plugin-layout.js').layoutOf(pluginDir).modern;
  const fakeAz = release ? require('./fake-pac.js').installFakePac(dirs.bin, { name: 'az', responses: [{ match: ['account', 'get-access-token'], status: 0, stdout: `${FAKE_TOKEN}\n` }] }) : { configPath: '' };
  const env = childEnv(dirs, fakeAz, { [CHILD_ENV]: dirs.config });
  const recorder = pluginDir === PLUGIN_DIR ? RECORDER : path.join(pluginDir, path.relative(PLUGIN_DIR, RECORDER));
  const { status } = await spawnChild(['--require', recorder, '-e', SETUP_CODE], { cwd: dirs.run, env, dirs });
  if (status !== 0) throw new Error(`the set-up of ${scenario} failed (${status}): ${fs.readFileSync(dirs.stderr, 'utf8')}`);
  const roots = rootsOf(dirs, pluginDir);
  return listTree(dirs.run).filter((e) => !e.dir).map((e) => {
    const bytes = fs.readFileSync(e.abs);
    const text = bytes.toString('utf8');
    const file = { path: `<run>/${e.rel}` };
    const goneHolder = goneHolderOf(text);
    if (goneHolder) return { ...file, goneHolder };
    if (Buffer.from(text, 'utf8').equals(bytes)) {
      // Seeded inputs must not carry the recording machine's paths; a set-up that writes one is refused rather than masked.
      if (roots.some(([abs]) => text.includes(abs) || text.includes(JSON.stringify(abs).slice(1, -1)))) throw new Error(`the set-up of ${scenario} wrote a local path into ${e.rel}`);
      file.text = text;
    } else file.base64 = bytes.toString('base64');
    return file;
  });
}

/**
 * Runs the entry once in a child: `header.inputs` say what it is given, `mode` 'record' answers from the scenario module and
 * 'replay' from `header.completions`. `preloads` are extra `--require`d files after the recorder (a planted fault), `deny`
 * module paths (relative to the plugin) that must not load, and `pluginDir` the plugin copy to run. `buildRoute` is the build route
 * the build command line's child is given (buildRoutePreloads). `firstPreloads` are `--require`d BEFORE the recorder: an observer that must be
 * in place before the recorder itself loads a module of the plugin (helpers/publish-trace-preload.js).
 */
async function runEntry({ header, mode, workDir, scenarioModule, preloads = [], firstPreloads = [], deny = [], pluginDir = PLUGIN_DIR, evidence = false, supply = null, buildRoute, credentials = null, timeoutMs = RUN_LIMIT_MS }) {
  const routePreloads = buildRoutePreloads(header.source.entry, buildRoute);
  const dirs = runFolders(workDir);
  writeInputs(dirs, header.inputs.files);
  const { installFakePac } = require('./fake-pac.js');
  // `credentials`: what the fake Azure CLI answers each token request, in order, the last repeated (fake-pac-program.js `sequence`):
  // 'token' hands out the header's token, 'refused' fails as an Azure CLI whose sign-in has lapsed does. Without it every request gets the token.
  const REFUSED = { status: 1, stdout: '', stderr: "ERROR: The refresh token has expired due to inactivity. Please run 'az login' to setup account.\n" };
  const answers = credentials && credentials.map((c) => (c === 'refused' ? REFUSED : { status: 0, stdout: `${header.inputs.credentials.token}\n`, stderr: '' }));
  const fakeAz = installFakePac(dirs.bin, { name: 'az', responses: [{ match: ['account', 'get-access-token'], status: 0, stdout: `${header.inputs.credentials.token}\n`, ...(answers ? { sequence: answers } : {}) }] });
  const config = {
    mode, events: dirs.events, runDir: dirs.run, pluginDir, seed: header.replaySeed, deny,
    cancel: header.inputs.cancel || null,
    probes: header.inputs.probes || null,
    reach: header.inputs.reach || null,
    idsFrom: header.inputs.idsFrom || 0,
    answerTurn: header.inputs.answerTurn || null,
    ...(mode === 'record' ? { scenarioModule, scenario: header.scenario } : { completions: header.completions }),
  };
  const recorder = pluginDir === PLUGIN_DIR ? RECORDER : path.join(pluginDir, path.relative(PLUGIN_DIR, RECORDER));
  // The parity bridge (installChild) is for a run given the exact parity preload of this plugin copy, and for nothing else: not
  // another preload (the old route seam's included). Without it the config is what it always was.
  const fold = (p) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
  const parity = path.join(path.dirname(recorder), 'engine-route-preload.js');
  if (preloads.some((p) => fold(p) === fold(parity))) Object.assign(config, { nodeBridge: true, environment: header.inputs.environment });
  // A recording made on the product route (header `source.route: 'product'`, from its scenario module's `route`) is the product's
  // own sends, below every port, at Node's request: it gets the same bridge and the engine's logical clock, with no preload, so
  // nothing but the run itself writes into its stream. Recorded and replayed alike, since both read the header.
  if (header.source.route === 'product') Object.assign(config, { nodeBridge: true, productRoute: true, environment: header.inputs.environment });
  // An older release has no request port, so its sends are always answered at Node's request (installChild); it needs the origin.
  if (!require('./plugin-layout.js').layoutOf(pluginDir).modern) config.environment = header.inputs.environment;
  // The sidecar lives beside the events file, outside the run folder, home and temp the oracle lists.
  if (evidence) config.evidence = path.join(path.dirname(dirs.events), 'evidence.jsonl');
  // The jitter draws another run made, for the parity preload to draw again at their source (helpers/route-parity-clock.js).
  if (supply) config.supply = supply;
  fs.writeFileSync(dirs.config, JSON.stringify(config));
  const env = childEnv(dirs, fakeAz, { [CHILD_ENV]: dirs.config });
  const cwd = path.join(dirs.run, ...header.inputs.cwd.replace(/^<run>\/?/, '').split('/').filter(Boolean));
  // The route preload is the last, outermost loader hook, so a passive witness among `preloads` still observes the selector itself. They are loaded by one file, in the run's main thread alone: a
  // `--require` of Node goes to every thread of the process as well, where there is no recorder and a preload of it throws - which ends the thread before it began, and a build that starts one
  // (host/private-account-folder.js) then waits for what never comes.
  const loader = path.join(dirs.work, 'preloads.js');
  const later = [...preloads, ...routePreloads].map((p) => path.resolve(p));
  if (later.length) fs.writeFileSync(loader, `if (require('node:worker_threads').isMainThread) for (const file of ${JSON.stringify(later)}) require(file);\n`);
  const args = [...firstPreloads.flatMap((p) => ['--require', p]), '--require', recorder, ...(later.length ? ['--require', loader] : []), entryFile(pluginDir, header.source.entry), ...header.inputs.argv];
  const exit = await spawnChild(args, { cwd, env, dirs, timeoutMs });
  // The recorder opens the events file as the child starts, so a child with none died before that (a module that failed to load, or
  // a process Windows could not start): say how it ended and what it printed, not only that the file is missing.
  if (!fs.existsSync(dirs.events)) {
    const stderr = fs.existsSync(dirs.stderr) ? fs.readFileSync(dirs.stderr, 'utf8').slice(-2000) : '';
    const ended = exit.timedOut ? `deadline ${timeoutMs} ms expired` : `status ${exit.status}, signal ${exit.signal}`;
    throw new Error(`${header.scenario}: the child wrote no events (${ended}); its stderr: ${stderr || '(empty)'}`);
  }
  const events = fs.readFileSync(dirs.events, 'utf8').split('\n').filter(Boolean).flatMap((line) => {
    try { return [JSON.parse(line)]; } catch { return []; } // a line cut short by a kill is not an event
  });
  await waitForSpawned(events.filter((e) => e.ev === 'spawned').map((e) => e.pid));
  if (exit.timedOut) throw new Error(`${header.scenario}: recorder deadline ${timeoutMs} ms expired after ${events.filter((e) => e.ev === 'send').length} sends`);
  // A sidecar line a kill cut short is no evidence; the comparison then finds that evidence missing.
  const sidecar = !evidence ? null : (fs.existsSync(config.evidence) ? fs.readFileSync(config.evidence, 'utf8') : '').split('\n').filter(Boolean).flatMap((line) => {
    try { return [JSON.parse(line)]; } catch { return []; }
  });
  return { dirs, exit, events, pluginDir, azCalls: fakeAz.calls().map((c) => c.args), ...(sidecar ? { evidence: sidecar } : {}) };
}

// [absolute, token] pairs, longest first, each with its realpath twin (macOS /var → /private/var).
function rootsOf(dirs, pluginDir = PLUGIN_DIR, privateTemp = null) {
  const pairs = [...(privateTemp ? [[privateTemp, '<private-temp>']] : []), [dirs.run, '<run>'], [dirs.temp, '<temp>'], [dirs.home, '<home>'], [dirs.bin, '<bin>'], [dirs.work, '<work>'], [pluginDir, '<plugin>'], [path.dirname(process.execPath), '<node>']];
  const all = [];
  for (const [abs, token] of pairs) {
    all.push([abs, token]);
    try { const real = fs.realpathSync.native(abs); if (real !== abs) all.push([real, token]); } catch { /* not there */ }
  }
  return all.sort((a, b) => b[0].length - a[0].length);
}

const UUID_SPLIT = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i;
const MKDTEMP = new Set(['mkdtempSync', 'mkdtemp', 'promises.mkdtemp']);

// The normalizer of one run, field by field (SCOPE.normalized): `path` for the path fields, `text` for the text fields.
// Nothing else is ever normalized.
function normalizerOf(run) {
  const host = run.events.find((e) => e.ev === 'host') || {};
  const win = process.platform === 'win32';
  const posix = (s) => (win ? s.replace(/\\/g, '/') : s);
  const fold = (s) => (win ? s.toLowerCase() : s);
  const roots = rootsOf(run.dirs, run.pluginDir, host.privateTemp).map(([abs, token]) => [fold(posix(abs)), token]);
  // The pid as a whole name segment (`teardown-4242-`, `.json.4242.`), never inside an id: `…-0000-4000-8000-…` holds a
  // segment a pid of 4000 would match.
  const pidSegment = host.pid ? new RegExp(`(^|[./-])${host.pid}(?=$|[./-])`, 'g') : null;
  const pids = (s) => (pidSegment ? s.split(UUID_SPLIT).map((part, i) => (i % 2 ? part : part.replace(pidSegment, '$1<pid>'))).join('') : s);
  const under = (s, list) => {
    const f = fold(s);
    for (const [from, to] of list) if (f === from || f.startsWith(`${from}/`)) return [to, s.slice(from.length)];
    return null;
  };
  // The folders mkdtemp made, in order: `<prefix><six random characters>` (libuv draws them, not the seeded generator).
  const temps = [];
  for (const e of run.events) {
    if (e.ev !== 'mark' || !MKDTEMP.has(e.op) || e.failed || typeof e.path !== 'string') continue;
    const made = posix(e.path);
    const stem = made.slice(0, -6);
    const rooted = under(stem, roots);
    temps.push([fold(made), `${rooted ? rooted[0] + pids(rooted[1]) : pids(stem)}<tempdir-${temps.length + 1}>`]);
  }
  temps.sort((a, b) => b[0].length - a[0].length);
  const pathOf = (p) => {
    if (typeof p !== 'string') return p;
    const s = posix(p);
    const hit = under(s, temps) || under(s, roots);
    return hit ? hit[0] + pids(hit[1]) : pids(s);
  };
  // A Linux owner stamp (host/process-owner.js ownerStamp) carries two fields no other system writes, after `platform`:
  //   {"v":1,"pid":4242,"at":…,"host":"oracle-host","platform":"linux","ns":"pid:[4026531836]","start":"<boot id>:9822","rnd":"x"}
  // the pid namespace and the process's boot id and start ticks, which differ from run to run. They are dropped, with their comma,
  // so a run on Linux records the text (and so the bytes and hash) a run elsewhere does. Only those exact value shapes are dropped,
  // at any level of JSON escaping, as for `pid` and `platform`; SCOPE.normalized is in every recording's header, so it is not
  // changed to name them.
  const text = (t) => String(t)
    .replace(/(\\*"pid\\*"\s*:\s*)-?\d+/g, '$1<pid>')
    .replace(/(\\*"platform\\*"\s*:\s*\\*")[^"\\]*(\\*")/g, '$1<platform>$2')
    .replace(/,\s*\\*"ns\\*"\s*:\s*\\*"pid:\[\d+\]\\*"/g, '')
    .replace(/,\s*\\*"start\\*"\s*:\s*\\*"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}:\d+\\*"/gi, '');
  // A path a command prints (`read "C:\\…\\run\\app\\.maker-workspace\\build-status.json" for the current step`): any of
  // the folders, written with either separator, then the rest of the path up to a space, quote or line end.
  const rootText = [...temps.map(([abs]) => abs), ...rootsOf(run.dirs, run.pluginDir, host.privateTemp).map(([abs]) => abs)]
    .filter(Boolean).sort((a, b) => b.length - a.length)
    .map((abs) => abs.replace(/[.*+?^${}()|[\]\\/]/g, (c) => (c === '\\' || c === '/' ? '[\\\\/]' : `\\${c}`)));
  const printed = rootText.length ? new RegExp(`(?:${rootText.join('|')})(?:[\\\\/][^\\s"'\`]*)?`, win ? 'gi' : 'g') : null;
  const output = (t) => (printed ? String(t).replace(printed, (p) => pathOf(p)) : String(t));
  return { path: pathOf, text, output };
}

// A body's digest over its bytes: text and JSON as UTF-8, base64 decoded. `normalize` is given only for a text field
// (SCOPE.normalized), and the hash is of exactly the text that is compared.
function digestOf(b, { keep = Infinity, normalize = null } = {}) {
  if (!b) return null;
  if (b.base64 !== undefined) {
    const bytes = Buffer.from(b.base64, 'base64');
    return { base64: bytes.length <= keep ? b.base64 : undefined, bytes: bytes.length, sha256: sha256(bytes) };
  }
  if (b.unserializable !== undefined) return { unserializable: b.unserializable };
  const kind = b.json !== undefined ? 'json' : 'text';
  const value = normalize ? normalize(b[kind]) : b[kind];
  const bytes = Buffer.from(value, 'utf8');
  return { [kind]: bytes.length <= keep ? value : undefined, bytes: bytes.length, sha256: sha256(bytes) };
}
const headerValue = (list, name) => { const h = (list || []).find(([k]) => k.toLowerCase() === name); return h ? String(h[2]) : ''; };

// The parts of a multipart `$batch` body, in order: each part's Content-ID with its request line or its status line.
function batchParts(text) {
  const parts = [];
  for (const m of String(text).matchAll(/(?:Content-ID:\s*(\S+)\s*\r?\n)?(?:\r?\n)*((?:GET|POST|PATCH|PUT|DELETE) \S+ HTTP\/1\.1|HTTP\/1\.1 \d{3}[^\r\n]*)/gi)) {
    parts.push(m[1] ? `${m[1]} ${m[2]}` : m[2]);
  }
  return parts;
}

// One event of the child as the oracle line says it, or null when it is not a line. Only the declared path and text fields
// are normalized; a send, an answer and an offer are as they were. `preimages` (the parity sidecar only) takes the text of each
// written mark the line keeps only as a digest — the very text that digest is of — so a comparison can read it; the line is the same.
const MARK_KEEP = 2048;
// A Node answer delivered in pieces, or cut part-way (`cutAfter`): kept in its line and its completion, so a replay delivers it as
// recorded. An answer delivered whole carries neither, and its line is as it always was.
const piecesOf = (e) => (Array.isArray(e.chunks) ? { chunks: e.chunks, ...(Number.isInteger(e.cutAfter) ? { cutAfter: e.cutAfter } : {}) } : {});
function bodyLine(e, n, preimages = null) {
  switch (e.ev) {
    case 'host': case 'spawned': return null;
    case 'offer': return { ev: 'offer', o: e.o, call: e.call, url: e.url, headers: e.headers, body: digestOf(e.body, { keep: 0 }) };
    case 'send': {
      const multipart = /multipart\/mixed/i.test(headerValue(e.headers, 'content-type'));
      const { ev, body, forbiddenAbsent, forbiddenPresent, ...rest } = e;
      return { ev, ...rest, body: digestOf(body), ...(multipart && body ? { parts: batchParts(body.text !== undefined ? body.text : Buffer.from(body.base64 || '', 'base64').toString('latin1')) } : {}), forbiddenAbsent, forbiddenPresent };
    }
    case 'answer': {
      if (e.lost) return { ev: 'answer', op: e.op, call: e.call, attempt: e.attempt, lost: e.lost, message: e.message, ...(e.delayMs ? { delayMs: e.delayMs } : {}) };
      const multipart = /multipart\/mixed/i.test(headerValue(e.headers, 'content-type'));
      const bytes = Buffer.from(String(e.body), 'utf8');
      return { ev: 'answer', op: e.op, call: e.call, attempt: e.attempt, status: e.status, headers: e.headers, body: { bytes: bytes.length, sha256: sha256(bytes) }, ...(multipart ? { parts: batchParts(e.body) } : {}), ...piecesOf(e), ...(e.delayMs ? { delayMs: e.delayMs } : {}) };
    }
    case 'mark': {
      const { ev, op, path: p, from, data, ...rest } = e;
      const digest = data ? digestOf(data, { keep: MARK_KEEP, normalize: n.text }) : null;
      if (preimages && digest && digest.sha256 && data.text !== undefined && digest.text === undefined) preimages.push({ ev: 'mark-preimage', sha256: digest.sha256, text: n.text(data.text) });
      return { ev, op, path: n.path(p), ...(from !== undefined ? { from: n.path(from) } : {}), ...(digest ? { data: digest } : {}), ...rest };
    }
    case 'spawn': return { ...e, args: (e.args || []).map(n.path) };
    case 'stdout': case 'stderr': return { ...e, text: n.output(e.text) };
    default: return e;
  }
}
// Whether a mark is of an async form (it completed on the thread pool), from its op: the sync forms end in `Sync`, and a
// stream's creation is recorded when it is called.
const asyncMark = (line) => line.ev === 'mark' && !/Sync$/.test(line.op) && line.op !== 'createWriteStream';
// A run of consecutive async marks in a canonical order (SCOPE.normalized): which of overlapping calls completes first is the
// thread pool's choice, so the run is listed in the one order that keeps every causal pair — a mark issued after another
// completed stays after it — and otherwise takes the smallest line first. Every causal pair is kept, also one that a third
// mark overlapping both would have put in one sorted block (a, then b issued after a completed, and c in flight across both:
// c may move, b never moves before a). No mark moves past another event. The causal numbers each mark carries (installMarks
// `order`) are dropped here; a caller that passes `ordinals` is handed
// them, one [issued, seen] per async mark in the order listed, and the lines are the same either way.
function canonicalOrder(lines, ordinals = null) {
  const out = [];
  const bare = (l) => { const { [ISSUED]: k, [SEEN]: c, ...rest } = l; return rest; };
  for (let i = 0; i < lines.length;) {
    if (!asyncMark(lines[i])) { out.push(lines[i]); i += 1; continue; }
    let end = i;
    while (end < lines.length && asyncMark(lines[end])) end += 1;
    const run = lines.slice(i, end).map((l) => ({ issued: Number(l[ISSUED]) || 0, seen: Number(l[SEEN]) || 0, text: JSON.stringify(bare(l)), line: bare(l) }));
    // y must come before x when y completed before x was issued (x.issued > y.seen).
    const left = new Set(run);
    while (left.size) {
      let next = null;
      for (const x of left) {
        if ([...left].some((y) => y !== x && x.issued > y.seen)) continue;
        if (!next || x.text < next.text) next = x;
      }
      // The numbers come from one counter, so a cycle cannot happen; were one ever built by hand, keep the listed order.
      if (!next) next = run.find((x) => left.has(x));
      out.push(next.line);
      if (ordinals) ordinals.push([next.issued, next.seen]);
      left.delete(next);
    }
    i = end;
  }
  return out;
}

// How the process ended, the same on every platform: a cancel is `cancelled`, whatever the platform ended the process with.
function endOf(run) {
  const { status, signal } = run.exit;
  const cancel = run.events.find((e) => e.ev === 'cancel');
  const ended = cancel && (cancel.handled
    ? signal === 'SIGINT' || status === STATUS_CONTROL_C_EXIT || status === 130
    : signal === 'SIGINT' || (process.platform === 'win32' && status === 1));
  if (ended) return { ev: 'end', cancelled: 'SIGINT' };
  return { ev: 'end', ...(signal ? { signal } : { status }) };
}

/** The oracle's lines for one run: the header, then the ordered stream, then what is left after the process ended. */
function oracleLines(header, run, { ordinals = null, markPreimages = null } = {}) {
  const n = normalizerOf(run);
  const lines = [];
  const completions = [];
  const unexpected = new Set(run.events.filter((u) => u.ev === 'unexpected').map((u) => `${u.op}#${u.call}#${u.attempt}`));
  for (const e of run.events) {
    const line = bodyLine(e, n, markPreimages);
    if (!line) continue;
    if (e.ev === 'answer' && e.lost) {
      completions.push({ op: e.op, call: e.call, attempt: e.attempt, lost: e.lost, message: e.message, ...(e.delayMs ? { delayMs: e.delayMs } : {}) });
    } else if (e.ev === 'answer' && !unexpected.has(`${e.op}#${e.call}#${e.attempt}`)) {
      completions.push({ op: e.op, call: e.call, attempt: e.attempt, status: e.status, headers: Object.fromEntries((e.headers || []).map(([k, , v]) => [k, v])), body: String(e.body), ...piecesOf(e), ...(e.delayMs ? { delayMs: e.delayMs } : {}) });
    }
    lines.push(line);
  }
  lines.splice(0, lines.length, ...canonicalOrder(lines, ordinals));
  // What Node printed itself (an error that ended the process) never passes through the stream's write.
  for (const name of ['stdout', 'stderr']) {
    const file = fs.readFileSync(run.dirs[name], 'utf8');
    const seen = run.events.filter((l) => l.ev === name).map((l) => l.text).join('');
    if (file !== seen) lines.push(file.startsWith(seen) ? { ev: `${name}-unwritten`, text: n.output(file.slice(seen.length)) } : { ev: `${name}-file`, text: n.output(file) });
  }
  lines.push(endOf(run));
  for (const args of run.azCalls) lines.push({ ev: 'external', command: 'az', args });
  for (const entry of listTree(run.dirs.run)) {
    const p = n.path(entry.abs);
    if (entry.dir) { lines.push({ ev: 'dir', path: p }); continue; }
    lines.push({ ev: 'file', path: p, ...digestOf(bodyOf(fs.readFileSync(entry.abs)), { keep: 16384, normalize: n.text }) });
  }
  lines.push({ ev: 'temp-left', entries: listTree(run.dirs.temp).map((e) => n.path(e.abs)) });
  lines.push({ ev: 'home-left', entries: withoutPreparation(listTree(run.dirs.home)).map((e) => n.path(e.abs)) });
  const head = { ...header, completions };
  return `${JSON.stringify(head)}\n${lines.map((l) => JSON.stringify(l)).join('\n')}\n`;
}

// What a build makes ready on Windows alone, beside its requests, for notes it may never come to write: this user's private folder and an empty journal in it (host/private-account-folder.js). A run that was
// stopped leaves it there; elsewhere nothing is made ready.
function withoutPreparation(entries) {
  const at = (e) => e.abs.split(path.sep).join('/');
  const notes = (e) => /\/\.power-platform-skills(?:\/model-apps(?:\/|$)|$)/.test(at(e));
  const left = entries.filter((e) => e.dir || !notes(e) || !/\/made-here\.\d+\.jsonl$/.test(at(e)) || fs.statSync(e.abs).size > 0);
  // The Windows PowerShell that reads the folder's access list makes its own profile folders, now and then, under the home it is given: <home>/AppData and <home>/AppData/Roaming, both empty.
  const profile = (e) => /\/AppData(?:\/Roaming)?$/.test(at(e));
  return left.filter((e) => !e.dir || !(notes(e) || profile(e)) || left.some((f) => !f.dir && at(f).startsWith(`${at(e)}/`)));
}

// A readable line diff (longest common subsequence), `-` expected and `+` actual, with a line of context around each change.
function diffLines(expected, actual, { limit = 60 } = {}) {
  const a = expected.split('\n');
  const b = actual.split('\n');
  if (expected === actual) return [];
  const m = a.length;
  const k = b.length;
  const lcs = Array.from({ length: m + 1 }, () => new Uint32Array(k + 1));
  for (let i = m - 1; i >= 0; i -= 1) for (let j = k - 1; j >= 0; j -= 1) lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
  const ops = [];
  let i = 0;
  let j = 0;
  while (i < m || j < k) {
    if (i < m && j < k && a[i] === b[j]) { ops.push([' ', i + 1, a[i]]); i += 1; j += 1; } else if (j < k && (i === m || lcs[i][j + 1] >= lcs[i + 1][j])) { ops.push(['+', j + 1, b[j]]); j += 1; } else { ops.push(['-', i + 1, a[i]]); i += 1; }
  }
  const out = [];
  // A long line is shown around where it first differs from its counterpart (the k-th removed line of a change against the
  // k-th added one), so a changed header deep in a send is in view.
  const focus = new Map();
  for (let at = 0; at < ops.length;) {
    if (ops[at][0] === ' ') { at += 1; continue; }
    let end = at;
    while (end < ops.length && ops[end][0] !== ' ') end += 1;
    const minus = ops.slice(at, end).filter(([s]) => s === '-');
    const plus = ops.slice(at, end).filter(([s]) => s === '+');
    for (let x = 0; x < Math.min(minus.length, plus.length); x += 1) {
      const [p, q] = [minus[x][2], plus[x][2]];
      let c = 0;
      while (c < p.length && c < q.length && p[c] === q[c]) c += 1;
      focus.set(minus[x], c);
      focus.set(plus[x], c);
    }
    at = end;
  }
  const cut = (op) => {
    const s = op[2];
    if (s.length <= 400) return s;
    const from = Math.max(0, Math.min((focus.get(op) || 0) - 120, s.length - 400));
    return `${from ? '…' : ''}${s.slice(from, from + 400)}${from + 400 < s.length ? '…' : ''}`;
  };
  ops.forEach((op, at) => {
    const [sign, line] = op;
    const near = ops.slice(Math.max(0, at - 1), at + 2).some(([s]) => s !== ' ');
    if (sign !== ' ' || near) out.push(`${sign} ${String(line).padStart(4)} ${cut(op)}`);
  });
  return out.length > limit ? [...out.slice(0, limit), `… ${out.length - limit} more diff lines`] : out;
}

module.exports = {
  SCHEMA, RECORDER_VERSION, ENVIRONMENT, CHILD_ENV, FAKE_TOKEN, ID_PREFIX, FIXED, FORBIDDEN_HEADERS, UNEXPECTED_ANSWER, STATUS_CONTROL_C_EXIT, RUN_LIMIT_MS, PLUGIN_DIR, SCOPE, GONE_PID,
  sha256, bodyOf, headerList, policyOf, digestOf, digestValue, seedInputs, writeInputs, runEntry, buildRoutePreloads, oracleLines, diffLines, listTree, canonicalOrder, rootsOf,
  BOUNDARY_MODULES, installBoundary, STORE_NOTES, installStoreNotes, installSpawns, installReach,
};
