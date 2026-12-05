'use strict';
// The child process of helpers/teardown-socket-run.js: ONE teardown command line, on the engine route, over an in-memory socket
// answered by ONE scenario (helpers/teardown-rollback-scenarios.js, helpers/teardown-socket-scenarios.js). `node teardown-socket-child.js
// <config.json> -- <argv…>`, run from the scenario's `<run>/app`. The config: { pluginDir, scenarios: <module file>, name, transcript: <file>, seed }.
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
//   3. the route's sender, by CALL on the exports the entry destructures at load (so before the entry is required): the engine
//      route is handed the agent as the command line hands it — Node's global agent, which this child makes the in-memory
//      one (host/node-transport.js processSocket reads it at the call) — and the SDK-client senders it must not reach
//      (nodeTransport, createAzHttpClient) are denied. Above the socket, the HTTP client the entry hands the SDK
//      (host/maker-sdk.js createMakerSdk's `httpClient`) is watched as the recorder watches it: each call (`offer`) and how it
//      settled (`settle`);
//   4. the entry, behind the production guard: main(), what the command line runs.
// The scenario's `answer(req, shared)` answers each request as the route-oracle recorder's port asks it (route-oracle-recorder.js),
// with the request in that shape. Below the socket there is no logical call to number sends by, so `call` is the n-th send of
// its op and `attempt` is 1. An answer is `{ status, headers, body }`, or null (a request no rule answers: 501, and an
// `unexpected` line, which fails the case).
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
// Each token the run asks the Azure CLI for (`az account get-access-token …`, host/dataverse-auth.js and
// host/node/engine-node-tokens.js), written down where it happens among the requests: the liveness facts read re-authentication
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
let arrived = 0;

function cancel() {
  const listeners = process.listenerCount('SIGINT');
  note({ ev: 'cancel', signal: 'SIGINT', handled: listeners > 0 });
  // As a terminal delivers it: to the process's SIGINT listeners when it has any (host/node/exit-cleanup.js then ends it as the platform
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
    note({ ev: 'request', n, method, url, rawHeaders, ...(lossless === undefined ? {} : { body: lossless }) });
    const op = `${method} ${url}`;
    const call = (counts.get(op) || 0) + 1;
    counts.set(op, call);
    const at = url.indexOf('/api/data/');
    const rest = at < 0 ? url : url.slice(url.indexOf('/', at + '/api/data/'.length));
    let json;
    try { json = parts.length ? JSON.parse(decoded) : undefined; } catch { json = undefined; }
    let answer = scenario.answer({ method, url, path: decodeURIComponent(rest), headers, text: parts.length ? decoded : '', json, call, attempt: 1, op }, shared);
    if (answer && typeof answer.then === 'function') answer = await answer;
    if (!answer) {
      note({ ev: 'unexpected', op, call });
      answer = { status: 501, headers: { 'Content-Type': 'text/plain' }, body: 'no rule of the scenario answers this request' };
    }
    const text = answer.body === undefined || answer.body === null ? '' : String(answer.body);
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

// 3. The route's sender, by call, and the client above the socket.
const deny = (name) => () => {
  note({ ev: 'denied', name });
  throw new Error(`the engine route called ${name}, which it must not reach`);
};
// The route's own sender, when it is called, is written down (`route`): the run's witness that it went through the engine route.
const transport = require(plugin('scripts/host/node-transport.js'));
const httpClient = require(plugin('scripts/host/sdk-http-client.js'));
const teardownApply = require(plugin('scripts/host/teardown-apply.js'));
transport.nodeTransport = deny('nodeTransport');
httpClient.createAzHttpClient = deny('createAzHttpClient');
const realOpen = teardownApply.openTeardownApply;
teardownApply.openTeardownApply = function opening(...args) {
  note({ ev: 'route', name: 'openTeardownApply' });
  return realOpen.apply(this, args);
};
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
    settle({ value: recorder.digestValue(value) });
    return value;
  } catch (error) {
    settle({ error: error && typeof error === 'object' ? { name: error.name, code: error.code, status: error.statusCode || error.status, message: String(error.message || '') } : { value: String(error) } });
    throw error;
  }
}
const makerSdk = require(plugin('scripts/host/maker-sdk.js'));
const createMakerSdk = makerSdk.createMakerSdk;
makerSdk.createMakerSdk = function watchingOffers(options, ...rest) {
  const client = options && options.httpClient;
  if (!client) return createMakerSdk.call(this, options, ...rest);
  // The SDK is handed a client of the same methods that tells each call to `offer` first: a wrapper, as the recorder's, never the
  // client itself changed (the engine route's is the root's frozen client).
  const wrapped = {};
  const names = new Set([...Object.keys(client), ...[...CALLS].filter((name) => typeof client[name] === 'function')]);
  for (const name of names) wrapped[name] = typeof client[name] === 'function' && CALLS.has(name) ? (...args) => offer(name, args, (given) => client[name](...given)) : client[name];
  const sdk = createMakerSdk.call(this, { ...options, httpClient: wrapped }, ...rest);
  return sdk;
};
if (typeof scenario.child === 'function') scenario.child({ plugin, note, shared, cancel });

// 4. The entry, behind the production guard.
process.argv = [process.argv[0], plugin('scripts/teardown-model-app.js'), ...argv];
const { emitResult } = require(plugin('scripts/host/dataverse-auth.js'));
const { main } = require(plugin('scripts/teardown-model-app.js'));
// The witness that the run reached its entry; the route's own sender (`route`, above) is the witness it went through it.
note({ ev: 'entered', route: 'engine' });
nodeHttps.globalAgent = agent;
main().catch((err) => emitResult(false, err));
