'use strict';
// The child process of teardown-scenarios-both-routes.test.js: ONE teardown command line, on ONE route, over an in-memory socket
// answered by ONE route-oracle scenario. `node teardown-socket-child.js <config.json> -- <argv…>`, run from the scenario's
// `<run>/app`. The config: { pluginDir, route: 'older'|'engine', scenarios: <module file>, name, transcript: <file>, seed,
// cancelAt?, plant? }.
//
// Order matters, and is the point of this file:
//   0. the run made repeatable, as the route oracle's recorder makes it (route-oracle-recorder.js fixRun): Math.random and
//      crypto.randomBytes from seeded streams, crypto.randomUUID a counter (`dec0de00-0000-4000-8000-<n>`), the host and user
//      names fixed. The clock differs from the recorder's on purpose: the recorder freezes it, and the engine's sleep
//      (host/node/clock.js) re-reads the clock until the time it waits for has come, so a frozen clock never wakes it. Here
//      Date starts at the recorder's fixed time and moves only when a timer fires, to the time that timer was due: a run's
//      times are a function of its timers, not of the machine. A timer of a scenario that asks for it (`jump`: from the
//      first answer it marks (`shared.jumping`), the next timer of at least `jump.atLeastMs`) fires at once, the clock moved
//      past it as if it had waited, and its length is written to the transcript (`wait`) — a long Retry-After honoured
//      without the minute;
//   1. no sockets: net/tls connect throw (and are written to the transcript), so a request the in-memory agent does not carry
//      cannot find a real service;
//   2. the in-memory agent (helpers/in-memory-https.js socketPair under a real node:http server): every request a route sends is a
//      real ClientRequest on a socket, read back by Node's own parser, and appended to the transcript SYNCHRONOUSLY as it is read
//      (so a run the platform ends mid-request still has it): method, URL, the header lines as written — Node's own Host,
//      Connection and Content-Length included — and the body;
//   3. the route's senders, by CALL on the exports the entry destructures at load (so before the entry is required): the older
//      route's Node transport is handed the agent through its `agents` override and the engine's opener is denied; the engine
//      route is handed the agent as the command line hands it — Node's global agent, which this child makes the in-memory
//      one (host/node-transport.js processSocket reads it at the call) — and the older route's two senders are denied. Above the
//      socket, on both routes, the HTTP client the entry hands the SDK (lib/maker-sdk.js createMakerSdk's `httpClient`) is
//      watched as the recorder watches it: each call (`offer`) and how it settled (`settle`), and a scenario's `probes` offered through it before
//      the SDK's first call of its own;
//   4. the entry, behind the production guard: the retained older route through its test entry (teardown-older-entry.js, runOlder:
//      what main() ran before --apply moved to the engine), and main() — what the command line runs — on the engine's.
// The scenario's `answer(req, shared)` answers each request as the route-oracle recorder's port asks it (route-oracle-recorder.js),
// with the request in that shape. Below the socket there is no logical call to number sends by, so `call` is the n-th send of
// its op and `attempt` is 1. An answer is `{ status, headers, body, delayMs? }`, or `{ lost: true }` (the socket destroyed after
// the request was read), or `{ raw }` (bytes written to the socket as they are, e.g. a 101), or null (a request no rule answers:
// 501, and an `unexpected` line, which fails the case).
// A planted fault (`plant`, the test's own proof that the comparison can fail) changes what this route DOES, never only what is
// written down: see PLANTS.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const os = require('node:os');
const { AsyncLocalStorage } = require('node:async_hooks');

const [configFile, separator, ...argv] = process.argv.slice(2);
if (separator !== '--') throw new Error('usage: teardown-socket-child.js <config.json> -- <argv…>');
const config = JSON.parse(fs.readFileSync(configFile, 'utf8'));
const plugin = (rel) => path.join(config.pluginDir, ...rel.split('/'));
const out = fs.openSync(config.transcript, 'a');
const note = (event) => fs.writeSync(out, `${JSON.stringify(event)}\n`);
const recorder = require('./route-oracle-recorder.js');
const scenario = require(config.scenarios).scenarios[config.name];
if (!scenario) throw new Error(`teardown-socket-child: no scenario ${config.name}`);
// Before any of the plugin's modules loads: what a scenario must fix that a module reads once, at load.
if (typeof scenario.preload === 'function') scenario.preload({ plugin });
const shared = {};
const plant = config.plant || {};

// 0. The run made repeatable.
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
Math.random = mulberry(config.seed);
const byteStream = mulberry((config.seed ^ 0x5eed) >>> 0);
crypto.randomBytes = function seededBytes(size, callback) {
  const bytes = Buffer.alloc(size);
  for (let i = 0; i < size; i += 1) bytes[i] = Math.floor(byteStream() * 256);
  if (typeof callback === 'function') { process.nextTick(callback, null, bytes); return undefined; }
  return bytes;
};
let ids = 0;
const uuid = () => `${recorder.ID_PREFIX}${(++ids).toString(16).padStart(12, '0')}`;
crypto.randomUUID = uuid;
if (globalThis.crypto) Object.defineProperty(globalThis.crypto, 'randomUUID', { value: uuid, configurable: true });
os.hostname = () => recorder.FIXED.hostname;
const userInfo = os.userInfo;
os.userInfo = function fixedUserInfo(...args) { return { ...userInfo.apply(this, args), username: recorder.FIXED.username }; };

let elapsed = 0;
const RealDate = Date;
function RunDate(...args) {
  if (!new.target) return new RealDate(recorder.FIXED.time + elapsed).toString();
  return args.length ? new RealDate(...args) : new RealDate(recorder.FIXED.time + elapsed);
}
RunDate.prototype = RealDate.prototype;
Object.setPrototypeOf(RunDate, RealDate);
RunDate.now = () => recorder.FIXED.time + elapsed;
globalThis.Date = RunDate;
const realSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = function runTimer(fn, ms, ...args) {
  const wait = Number.isFinite(Number(ms)) && Number(ms) > 0 ? Number(ms) : 0;
  const due = elapsed + wait;
  const fire = () => {
    if (elapsed < due) elapsed = due;
    return fn(...args);
  };
  if (shared.jumping && wait >= scenario.jump.atLeastMs) {
    // One timer per marked answer: the wait that answer asks for. A later long timer (a request's own time limit, az's) runs
    // on the run's clock as any other.
    shared.jumping = false;
    note({ ev: 'wait', ms: wait });
    return realSetTimeout(fire, 0);
  }
  return realSetTimeout(fire, wait);
};

// 1. No sockets.
for (const [name, mod] of [['net', require('node:net')], ['tls', require('node:tls')]]) {
  for (const fn of ['connect', 'createConnection']) {
    mod[fn] = () => {
      note({ ev: 'network-refused', what: `${name}.${fn}` });
      throw Object.assign(new Error(`teardown-socket-child: ${name}.${fn} is refused; every request goes through the in-memory socket`), { code: 'NO_NETWORK' });
    };
  }
}
// Each token the run asks the Azure CLI for (`az account get-access-token …`, lib/dataverse-auth.js and
// lib/engine-node-tokens.js), written down where it happens among the requests: the liveness facts read re-authentication
// between two sends from it. Patched before any plugin module is loaded, as those modules destructure child_process at load.
const childProcess = require('node:child_process');
for (const fn of ['spawn', 'spawnSync', 'execFile', 'execFileSync']) {
  const real = childProcess[fn];
  // On Windows az is a batch shim, so the arguments may reach here as one cmd.exe line: they are read as one string.
  childProcess[fn] = function noting(file, args, ...rest) {
    const line = [file, ...(Array.isArray(args) ? args : [])].map(String).join(' ');
    if (/\bget-access-token\b/.test(line)) note({ ev: 'token' });
    return real.call(this, file, args, ...rest);
  };
}

// 2. The in-memory agent and the scenario that answers it.
const nodeHttp = require('node:http');
const nodeHttps = require('node:https');
const { socketPair } = require('./in-memory-https.js');
const counts = new Map();
let sent = 0;
let arrived = 0;

// A scenario answer with `delayMs` (fixtures/route-oracle/teardown/scenarios.js: `delayed-response`, the reset publish answered
// late; `gate-at-entry-client`, the first of two overlapping reads answered last) is answered at a rendezvous, not after a wall
// clock sleep: it is held until it is the ONLY request on the agent still waiting for its answer — every request sent beside it
// has been answered and its exchange closed — and then the run's clock is moved on by `delayMs`, as if it had waited that long.
// So the order it asks for holds however slow the machine is, and no healthy run sleeps. One held answer at a time is what the
// scenarios need; a second held beside it would wait for the first, and the run limit would end the run (a failure).
const outstanding = new Set();
const held = [];
function heldUntilAlone(delayMs) {
  const from = elapsed;
  return new Promise((resolve) => {
    const ready = () => {
      if (outstanding.size > 1) return false;
      if (elapsed < from + delayMs) elapsed = from + delayMs;
      resolve();
      return true;
    };
    if (!ready()) held.push(ready);
  });
}
function closed(req) {
  if (!outstanding.delete(req)) return;
  for (const ready of held.splice(0)) if (!ready()) held.push(ready);
}

function cancel() {
  const listeners = process.listenerCount('SIGINT');
  note({ ev: 'cancel', signal: 'SIGINT', handled: listeners > 0 });
  // As a terminal delivers it: to the process's SIGINT listeners when it has any (lib/exit-cleanup.js then ends it as the platform
  // would), otherwise the platform's default ends the process at once (on Windows, where Node delivers a signal to itself by
  // terminating, exit status 1).
  if (listeners > 0) process.emit('SIGINT', 'SIGINT');
  else process.kill(process.pid, 'SIGINT');
}

const FRAMING = new Set(['host', 'connection', 'content-length', 'transfer-encoding']);
const clientEnd = new WeakMap();
const requestAt = new WeakMap();
// The server's own Date header is off: Node caches it on its own timer, outside the run's clock, and a scenario's answer is
// what the recorder's port would return, which has none.
const server = nodeHttp.createServer((req, res) => {
  res.sendDate = false;
  // The request's place in the order requests ARRIVE (its header block parsed), taken here and not when its body has been read:
  // two requests in flight at once are written down in the order they were sent, whichever body ends first.
  arrived += 1;
  const n = arrived;
  const socket = clientEnd.get(req.socket);
  if (socket) requestAt.set(socket, n);
  const parts = [];
  req.on('data', (b) => parts.push(b));
  req.on('end', async () => {
    const bytes = Buffer.concat(parts);
    // The body losslessly: as text when its bytes are UTF-8 that reads back to the same bytes, otherwise as base64 (an invalid
    // byte is not the replacement character it would decode to). The scenario reads it decoded, as the recorder's port does.
    const decoded = bytes.toString('utf8');
    const lossless = !parts.length ? undefined : Buffer.from(decoded, 'utf8').equals(bytes) ? decoded : { base64: bytes.toString('base64') };
    const url = `https://${req.headers.host}${req.url}`;
    const method = req.method;
    const rawHeaders = [];
    for (let i = 0; i < req.rawHeaders.length; i += 2) rawHeaders.push([req.rawHeaders[i], req.rawHeaders[i + 1]]);
    const headers = Object.fromEntries(rawHeaders.filter(([name]) => !FRAMING.has(name.toLowerCase())));
    sent += 1;
    note({ ev: 'request', n, method, url, rawHeaders, ...(lossless === undefined ? {} : { body: lossless }) });
    if (plant.extraRequestAfter === sent) extraRequest(url);
    const op = `${method} ${url}`;
    const call = (counts.get(op) || 0) + 1;
    counts.set(op, call);
    if (config.cancelAt && config.cancelAt.op === op && config.cancelAt.call === call) return cancel();
    const at = url.indexOf('/api/data/');
    let rest = at < 0 ? url : url.slice(url.indexOf('/', at + '/api/data/'.length));
    if (plant.swapAnswers) {
      const [a, b] = plant.swapAnswers;
      if (rest.includes(a)) rest = rest.split(a).join(b);
      else if (rest.includes(b)) rest = rest.split(b).join(a);
    }
    let json;
    try { json = parts.length ? JSON.parse(decoded) : undefined; } catch { json = undefined; }
    let answer = scenario.answer({ method, url, path: decodeURIComponent(rest), headers, text: parts.length ? decoded : '', json, call, attempt: 1, op }, shared);
    if (answer && typeof answer.then === 'function') answer = await answer;
    if (!answer) {
      note({ ev: 'unexpected', op, call });
      answer = { status: 501, headers: { 'Content-Type': 'text/plain' }, body: 'no rule of the scenario answers this request' };
    }
    if (Number.isInteger(answer.delayMs) && answer.delayMs > 0) await heldUntilAlone(answer.delayMs);
    if (answer.lost) { req.socket.destroy(); return undefined; }
    if (answer.raw !== undefined) { req.socket.write(answer.raw); return undefined; }
    const text = answer.body === undefined || answer.body === null ? '' : String(answer.body);
    for (const name of Object.keys(answer.headers || {})) answerCasing.set(name.toLowerCase(), name);
    res.writeHead(answer.status, { ...(answer.headers || {}), 'Content-Length': Buffer.byteLength(text) });
    res.end(text);
    return undefined;
  });
});
const agent = new nodeHttps.Agent();
agent.createConnection = () => {
  const [client, served] = socketPair();
  clientEnd.set(served, client);
  server.emit('connection', served);
  return client;
};
const agents = { https: agent };

// PLANTS — each a fault in what one route does, so the comparison has something real to catch:
//   extraRequestAfter: n   a GET of the same address sent on the same agent once the n-th request is read (an extra request);
//   dropHeader: name       that header removed from every request the route's client hands Node (a dropped header);
//   headerOn: [k, name, value]  that header added to the k-th request (from 0) the route's client hands Node;
//   exitBeforeEntry: true  the process ends with status 0 before the entry is called (a run that never ran);
//   swapAnswers: [a, b]    a request whose address holds `a` answered as the one holding `b`, and the other way round;
//   stdoutEdit: [from, to] the first `from` in what the run writes to stdout written as `to`, of the same length;
//   exitAs: n              an exit with status 0 made status n;
//   workspaceEdit: [from, to]  as the process exits, the first `from` in the workspace's files (.maker-workspace, in name order)
//                          written as `to`, of the same length (a same-size byte edit);
//   workspaceSwap: [a, b]  as the process exits, every `a` in those files written as `b` and every `b` as `a`, both of one length
//                          (two ids the normalisation does not map, swapped).
function extraRequest(url) {
  nodeHttps.request(url, { method: 'GET', agent, headers: { Accept: 'application/json' } }).on('error', () => {}).end();
}
if (plant.dropHeader || plant.headerOn) {
  let made = 0;
  const request = nodeHttps.request;
  nodeHttps.request = function planting(...args) {
    const index = made;
    made += 1;
    const options = args.find((a) => a && typeof a === 'object' && !(a instanceof URL));
    if (options && options.headers && plant.dropHeader) {
      options.headers = Object.fromEntries(Object.entries(options.headers).filter(([name]) => name.toLowerCase() !== plant.dropHeader.toLowerCase()));
    }
    if (options && options.headers && plant.headerOn && plant.headerOn[0] === index) options.headers = { ...options.headers, [plant.headerOn[1]]: plant.headerOn[2] };
    return request.apply(this, args);
  };
}
if (plant.stdoutEdit) {
  const write = process.stdout.write;
  let done = false;
  process.stdout.write = function editing(chunk, ...rest) {
    const text = String(chunk);
    if (!done && text.includes(plant.stdoutEdit[0])) { done = true; return write.call(this, text.replace(plant.stdoutEdit[0], plant.stdoutEdit[1]), ...rest); }
    return write.call(this, chunk, ...rest);
  };
}
if (Number.isInteger(plant.exitAs)) {
  const exit = process.exit;
  process.exit = function exiting(code) { return exit.call(this, code === 0 || code === undefined ? plant.exitAs : code); };
}
if (plant.workspaceEdit || plant.workspaceSwap) {
  const [a, b] = plant.workspaceEdit || plant.workspaceSwap;
  if (a.length !== b.length) throw new Error('teardown-socket-child: a workspace plant keeps the size: give two strings of one length');
  const workspace = path.join(process.cwd(), '.maker-workspace');
  process.on('exit', () => {
    let edited = false;
    for (const name of fs.existsSync(workspace) ? fs.readdirSync(workspace).sort() : []) {
      const file = path.join(workspace, name);
      if (!fs.statSync(file).isFile()) continue;
      const text = fs.readFileSync(file, 'utf8');
      let next = text;
      if (plant.workspaceSwap) next = text.split(a).map((part) => part.split(b).join(a)).join(b);
      else if (!edited && text.includes(a)) { next = text.replace(a, b); edited = true; }
      if (next !== text) fs.writeFileSync(file, next);
    }
  });
}

// 3. The route's senders, by call, and the client above the socket.
const deny = (name) => () => {
  note({ ev: 'denied', name });
  throw new Error(`the ${config.route} route called ${name}, which is the other route's`);
};
// Each route's own sender, when it is called, is written down (`route`): the run's witness that it went through ITS route.
const transport = require(plugin('scripts/host/node-transport.js'));
const httpClient = require(plugin('scripts/lib/sdk-http-client.js'));
const teardownApply = require(plugin('scripts/host/teardown-apply.js'));
if (config.route === 'engine') {
  transport.nodeTransport = deny('nodeTransport');
  httpClient.createAzHttpClient = deny('createAzHttpClient');
  const realOpen = teardownApply.openTeardownApply;
  teardownApply.openTeardownApply = function opening(...args) {
    note({ ev: 'route', name: 'openTeardownApply' });
    return realOpen.apply(this, args);
  };
} else {
  const realNodeTransport = transport.nodeTransport;
  transport.nodeTransport = (env, overrides = {}) => {
    note({ ev: 'route', name: 'nodeTransport' });
    return realNodeTransport(env, { ...overrides, agents });
  };
  teardownApply.openTeardownApply = deny('openTeardownApply');
}
// A settled value as the recorder's in-memory port would have produced it, for the link to the committed recordings only. A
// socket answer reaches the SDK as Node's IncomingMessage headers, e.g.
//   { 'content-type': 'application/json; odata.metadata=minimal', 'odata-version': '4.0', 'content-length': '34', connection: 'close' }
// where the port returned the scenario's own headers as written: { 'Content-Type': '…', 'OData-Version': '4.0' }. So the names
// are given back their scenario casing and the two framing headers this server or Node added are dropped; nothing else moves.
const answerCasing = new Map();
function asRecorded(value) {
  if (!value || typeof value !== 'object' || !value.headers || typeof value.headers !== 'object' || Array.isArray(value.headers)) return value;
  const headers = {};
  for (const [name, v] of Object.entries(value.headers)) {
    const given = answerCasing.get(name.toLowerCase());
    if (given === undefined && (name === 'content-length' || name === 'connection')) continue;
    headers[given === undefined ? name : given] = v;
  }
  return { ...value, headers };
}
const WITH_BODY = new Set(['post', 'patch', 'put', 'postRaw', 'patchRaw']);
const CALLS = new Set(['get', 'post', 'patch', 'delete', 'put', 'postRaw', 'patchRaw']);
// Which offer a request on the agent belongs to, as the recorder's port knows it (its `owners`): a ClientRequest calls the
// agent's addRequest synchronously from its constructor, in the async context of the call that sent it. An offer no request
// was made for settles after a `no-send` line, as in the recordings.
const owners = new AsyncLocalStorage();
const addRequest = agent.addRequest;
agent.addRequest = function owned(req, ...rest) {
  const entry = owners.getStore();
  if (entry) entry.sends += 1;
  if (scenario.observeAnswers) {
    req.once('response', (res) => {
      // Join through the two ends of the same socket, not response order: a
      // delayed reply can arrive after a later request's reply.
      const n = requestAt.get(req.socket);
      const parts = [];
      res.on('data', (part) => parts.push(part));
      res.once('end', () => {
        const headers = [];
        for (let i = 0; i < res.rawHeaders.length; i += 2) {
          if (!FRAMING.has(res.rawHeaders[i].toLowerCase())) headers.push(`${res.rawHeaders[i]}: ${res.rawHeaders[i + 1]}`);
        }
        const body = Buffer.concat(parts);
        note({
          ev: 'socket-answer', n, status: res.statusCode, headers,
          body: { bytes: body.length, sha256: recorder.sha256(body) },
          ...(scenario.observeAnswers === 'text' ? { text: body.toString('utf8') } : {}),
        });
      });
    });
  }
  outstanding.add(req);
  req.once('close', () => closed(req));
  return addRequest.call(this, req, ...rest);
};
let offers = 0;
async function offer(name, args, call) {
  const o = ++offers;
  const options = args[WITH_BODY.has(name) ? 2 : 1];
  note({ ev: 'offer', o, call: name, url: String(args[0]), headers: recorder.headerList(options && options.headers), body: recorder.bodyOf(WITH_BODY.has(name) ? args[1] : undefined) });
  const entry = { sends: 0 };
  const settle = (event) => {
    if (!entry.sends) note({ ev: 'no-send', o });
    note({ ev: 'settle', o, ...event });
  };
  try {
    const value = await owners.run(entry, () => call(args));
    settle({ value: recorder.digestValue(value), asRecorded: recorder.digestValue(asRecorded(value)) });
    return value;
  } catch (error) {
    settle({ error: error && typeof error === 'object' ? { name: error.name, code: error.code, status: error.statusCode || error.status, message: String(error.message || '') } : { value: String(error) } });
    throw error;
  }
}
const makerSdk = require(plugin('scripts/lib/maker-sdk.js'));
const createMakerSdk = makerSdk.createMakerSdk;
let probed = false;
makerSdk.createMakerSdk = function watchingOffers(options, ...rest) {
  const client = options && options.httpClient;
  if (!client) return createMakerSdk.call(this, options, ...rest);
  // The SDK is handed a client of the same methods that tells each call to `offer` first: a wrapper, as the recorder's, never the
  // client itself changed (the engine route's is the root's frozen client).
  const wrapped = {};
  const names = new Set([...Object.keys(client), ...[...CALLS].filter((name) => typeof client[name] === 'function')]);
  for (const name of names) wrapped[name] = typeof client[name] === 'function' && CALLS.has(name) ? (...args) => offer(name, args, (given) => client[name](...given)) : client[name];
  const sdk = createMakerSdk.call(this, { ...options, httpClient: wrapped }, ...rest);
  const probes = Array.isArray(scenario.probes) ? scenario.probes : [];
  if (probes.length && !probed && sdk && typeof sdk.initWorkspace === 'function') {
    probed = true;
    const init = sdk.initWorkspace;
    sdk.initWorkspace = async function probingFirst(...args) {
      for (const p of probes) {
        note({ ev: 'probe', name: p.name });
        if (Array.isArray(p.together)) {
          const shape = p.sharedOptions ? Object.freeze(JSON.parse(JSON.stringify(p.sharedOptions))) : undefined;
          if (shape && shape.headers) Object.freeze(shape.headers);
          await Promise.all(p.together.map((q) => Promise.resolve().then(() => wrapped[q.call](...q.args, ...(shape ? [shape] : []))).catch(() => {})));
          continue;
        }
        try { await wrapped[p.call](...p.args); } catch { /* its settle line says how it ended */ }
      }
      return init.apply(this, args);
    };
  }
  return sdk;
};
if (typeof scenario.child === 'function') scenario.child({ plugin, note, shared, cancel });

// 4. The entry, behind the production guard.
process.argv = [process.argv[0], plugin('scripts/teardown-model-app.js'), ...argv];
const { emitResult } = require(plugin('scripts/lib/dataverse-auth.js'));
const { main } = require(plugin('scripts/teardown-model-app.js'));
const { enterOlder } = require(plugin('scripts/tests/helpers/teardown-older-entry.js'));
if (plant.exitBeforeEntry) process.exit(0);
// The witness that the run reached its route's entry; the route's own sender (`route`, above) is the witness it went through it.
note({ ev: 'entered', route: config.route });
if (config.route === 'engine') {
  nodeHttps.globalAgent = agents.https;
  main().catch((err) => emitResult(false, err));
} else enterOlder();
