'use strict';
// The preload of a pcf command traced by the publish route trace (helpers/publish-route-trace.js tracePcfCommand): `--require`d before
// the command's own script, so its record starts before the first module of the pcf plugin loads. It runs the real command as a maker
// starts it (`node scripts/pcf-push.js …`, `node scripts/pcf-upgrade.js …`), with the three things that would leave the machine
// replaced by doubles, as the pcf suite's own end-to-end children do (pcf tests/helpers/push-token-child.js):
//   scripts/lib/pac-exec.js        runPac: the `pac pcf push` it runs answers what the scenario says, and is recorded
//   scripts/host/dataverse-auth.js makeRequest: each request is recorded and answered by the scenario's fake service;
//                                  getAuthToken / getAuthTokenAsync: a fixed fake token, so the Azure CLI is never started
// Each double replaces only that export, on the module's own exports object, after the real module loaded: every other module loads,
// in the same order, exactly as unobserved. The clock, randomness and ids are fixed (a counter clock, a seeded generator), so two
// checkouts given the same scenario make the same bytes; a timer a pcf file sets is recorded with its delay and fires at once.
//
// What it writes, when the process exits, to the file the configuration names (PCF_ROUTE_TRACE_CONFIG):
//   stream    in order: each request as sent (method, URL, headers, body) and its answer, each pac run (its arguments and folder),
//             each process started, each file written, renamed, made or removed (with the bytes written), and each timer's delay
//   modules   the pcf plugin's modules in the order first loaded, each with how many answers had come back then and the last status
//   exports   each read of an export of the vendored SDK bundle, with the file that read it
//   client    each read of a member of the HTTP client the SDK bundle is handed, with the file that read it
//   counts    per pcf file, how often it asked the clock, the randomness and the id source
//   tree      every file left under the work folder and the home folder, with a digest of its bytes
// Absolute folders are written as tokens (<work>, <home>, <plugin>, <tmp>, and Node's own executable as <node>) and the process id as <pid>.
// The version of the Node that runs the command is the runtime's, not the command's: a push records it in its receipt
// (`"tool":{"pac":"pac pcf push","node":"v26.13.0"}`). That one value, verified, in the project's receipt and in the staged file proven
// renamed to it, is digested as "<node-version>" (helpers/pcf-receipt-span.js), so the same command traced on another Node version is the
// same trace; every other byte is digested as written, and a receipt that fails verification is listed under `unverified`.
const Module = require('node:module');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const childProcess = require('node:child_process');
const receipts = require('./pcf-receipt-span.js');

const config = JSON.parse(fs.readFileSync(process.env.PCF_ROUTE_TRACE_CONFIG, 'utf8'));
const scenario = config.scenario;
const writeFileSync = fs.writeFileSync;
const readFileSync = fs.readFileSync;
const realSha = (data) => crypto.createHash('sha256').update(data).digest('hex');
const fold = (p) => (process.platform === 'win32' ? String(p).toLowerCase() : String(p));
const PLUGIN = path.resolve(config.pluginDir);
const PLUGIN_KEY = fold(PLUGIN + path.sep);
// Today's pcf plugin hands its HTTP client to the core bundle's connection factory and keeps its sign-in in scripts/host/; an older
// release (helpers/plugin-layout.js) hands it to its whole bundle's `createMakerSdk` and kept the sign-in in scripts/lib/.
const layout = require('./plugin-layout.js').layoutOf(PLUGIN);
const CORE = layout.modern ? 'cds-maker-sdk.core.cjs' : 'cds-maker-sdk.cjs';
const FACTORY = layout.modern ? 'createDataverseConnection' : 'createMakerSdk';
const relOf = (file) => (fold(file).startsWith(PLUGIN_KEY) ? file.slice(PLUGIN.length + 1).split(path.sep).join('/') : null);
const ROOTS = [[config.workDir, '<work>'], [config.homeDir, '<home>'], [PLUGIN, '<plugin>'], [os.tmpdir(), '<tmp>'], [process.execPath, '<node>']]
  .sort((a, b) => b[0].length - a[0].length);
const PID = String(process.pid);
// The process id as a whole name segment (`.package.json.4242.…tmp`, `.pcf-receipt-4242-…`), never a run of digits inside a longer number.
const PID_SEGMENT = new RegExp(`(^|[./\\\\-])${PID}(?=$|[./\\\\-])`, 'g');

// Every spelling of an absolute root (as written, with forward slashes, JSON-escaped once and twice) as its token.
function tokens(value) {
  let out = String(value);
  for (const [root, token] of ROOTS) {
    for (const plain of [root, root.split(path.sep).join('/')]) {
      let form = plain;
      for (let level = 0; level < 3; level += 1) { out = out.split(form).join(token); form = JSON.stringify(form).slice(1, -1); }
    }
  }
  return out.replace(PID_SEGMENT, '$1<pid>');
}
const bytesOf = (data) => (data === undefined || data === null ? '' : Buffer.isBuffer(data) || ArrayBuffer.isView(data) ? Buffer.from(data.buffer, data.byteOffset, data.byteLength) : String(data));
// The bytes a write is given, held until the run ends: a staged receipt is verified on its complete bytes, known only after its rename.
const held = (data) => Buffer.from(bytesOf(data));

const trace = { stream: [], modules: [], exports: [], client: [], counts: {}, tree: [], unverified: [] };
const answers = { count: 0, last: null };
const loadedAt = new Map();
let cached = 0;
function noteLoads() {
  const files = Object.keys(require.cache);
  for (; cached < files.length; cached += 1) if (!loadedAt.has(files[cached])) loadedAt.set(files[cached], [answers.count, answers.last]);
}

function callerOf(skip) {
  const prepare = Error.prepareStackTrace;
  const limit = Error.stackTraceLimit;
  Error.prepareStackTrace = (_, sites) => sites;
  Error.stackTraceLimit = 8;
  const holder = {};
  Error.captureStackTrace(holder, skip);
  const sites = holder.stack;
  Error.prepareStackTrace = prepare;
  Error.stackTraceLimit = limit;
  for (const site of Array.isArray(sites) ? sites : []) {
    const file = site.getFileName();
    if (!file || file === __filename) continue;
    if (file.startsWith('node:')) return file;
    return relOf(file) || '<outside>';
  }
  return '<none>';
}
function count(file, what) {
  if (!file || file === '<outside>' || file === '<none>' || file.startsWith('node:')) return;
  const of = trace.counts[file] || (trace.counts[file] = {});
  of[what] = (of[what] || 0) + 1;
}

// The fixed clock, randomness and ids, counted per pcf file.
const FIXED = Date.UTC(2025, 0, 1, 12, 0, 0);
let tick = 0;
const RealDate = Date;
const now = function fixedNow() { count(callerOf(now), 'clock'); tick += 1; return FIXED + tick; };
const dates = {
  get(t, key, receiver) { return key === 'now' ? now : Reflect.get(t, key, receiver); },
  construct(t, args, newTarget) {
    if (!args.length) { count(callerOf(dates.construct), 'clock'); tick += 1; return Reflect.construct(t, [FIXED + tick], newTarget === globalThis.Date ? t : newTarget); }
    return Reflect.construct(t, args, newTarget === globalThis.Date ? t : newTarget);
  },
  apply() { tick += 1; return new RealDate(FIXED + tick).toString(); },
};
globalThis.Date = new Proxy(RealDate, dates);
let seed = 20250101;
const next = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed; };
const random = function seededRandom() { count(callerOf(random), 'random'); return next() / 2147483648; };
Math.random = random;
const randomBytes = function seededBytes(size, callback) {
  count(callerOf(randomBytes), 'random');
  const out = Buffer.alloc(size);
  for (let i = 0; i < size; i += 1) out[i] = next() & 0xff;
  if (typeof callback === 'function') { process.nextTick(callback, null, out); return undefined; }
  return out;
};
crypto.randomBytes = randomBytes;
let ids = 0;
const randomUUID = function countedUUID() { count(callerOf(randomUUID), 'id'); ids += 1; return `00000000-0000-4000-8000-${String(ids).padStart(12, '0')}`; };
crypto.randomUUID = randomUUID;
if (globalThis.crypto) {
  Object.defineProperty(globalThis.crypto, 'randomUUID', { value: randomUUID, configurable: true, writable: true });
  const getRandomValues = function seededValues(array) { count(callerOf(getRandomValues), 'random'); for (let i = 0; i < array.length; i += 1) array[i] = next(); return array; };
  Object.defineProperty(globalThis.crypto, 'getRandomValues', { value: getRandomValues, configurable: true, writable: true });
}

// A timer a pcf file sets: recorded with its delay, fired at once (the publish re-send's waits are seconds long).
const setTimeoutWas = globalThis.setTimeout;
const tracedTimeout = function tracedTimeout(fn, ms, ...rest) {
  const file = callerOf(tracedTimeout);
  if (file && !file.startsWith('node:') && file !== '<outside>' && file !== '<none>') {
    trace.stream.push(['timeout', file, ms === undefined ? null : ms]);
    return Reflect.apply(setTimeoutWas, this, [fn, 0, ...rest]);
  }
  return Reflect.apply(setTimeoutWas, this, [fn, ms, ...rest]);
};
globalThis.setTimeout = tracedTimeout;

// Every file written, renamed, made or removed, with the bytes written. A write through a descriptor (`writeSync`, or `writeFileSync` given
// one) is listed under the file it was opened on, with the open it was made through, so chunks are assembled per descriptor.
const fds = new Map();
let opens = 0;
const wrapFs = (name, record) => {
  const fn = fs[name];
  fs[name] = function tracedFs(...args) {
    const result = Reflect.apply(fn, this, args);
    record(args, result);
    return result;
  };
};
const written = (target, data) => {
  if (typeof target !== 'number') return trace.stream.push(['write', tokens(target), held(data)]);
  const open = fds.get(target);
  return trace.stream.push(open ? ['write-fd', open.file, held(data), open.at] : ['write', '<fd>', held(data)]);
};
wrapFs('writeFileSync', ([file, data]) => written(file, data));
wrapFs('appendFileSync', ([file, data]) => trace.stream.push(['append', tokens(file), held(data)]));
wrapFs('openSync', ([file, flags], fd) => { if (flags !== undefined && flags !== 'r') { opens += 1; fds.set(fd, { file: tokens(file), at: opens }); trace.stream.push(['open', tokens(file), String(flags)]); } });
// writeSync(fd, buffer, offset, length) writes that slice of the buffer; writeSync(fd, string, …) the whole string.
wrapFs('writeSync', ([fd, data, offset, length]) => {
  if (!fds.has(fd)) return;
  const bytes = held(data);
  const from = typeof data !== 'string' && typeof offset === 'number' ? offset : 0;
  written(fd, bytes.subarray(from, typeof data !== 'string' && typeof length === 'number' ? from + length : bytes.length));
});
wrapFs('closeSync', ([fd]) => { fds.delete(fd); });
wrapFs('renameSync', ([from, to]) => trace.stream.push(['rename', tokens(from), tokens(to)]));
wrapFs('mkdirSync', ([dir]) => trace.stream.push(['mkdir', tokens(dir)]));
wrapFs('copyFileSync', ([from, to]) => trace.stream.push(['copy', tokens(from), tokens(to)]));
for (const name of ['rmSync', 'unlinkSync', 'rmdirSync']) wrapFs(name, ([file]) => trace.stream.push([name, tokens(file)]));

// Every process started (a double stands in for pac, so none is expected).
for (const name of ['spawn', 'spawnSync', 'execFile', 'execFileSync', 'exec', 'execSync', 'fork']) {
  const fn = childProcess[name];
  childProcess[name] = function tracedProcess(file, args, ...rest) {
    trace.stream.push(['process', name, tokens(file), Array.isArray(args) ? args.map(tokens) : null]);
    return Reflect.apply(fn, this, [file, args, ...rest]);
  };
}

const sortedHeaders = (headers) => Object.keys(headers || {}).sort().map((key) => [key, tokens(Array.isArray(headers[key]) ? headers[key].join(', ') : headers[key])]);
// The fake service: the scenario's answers, in order, for each request that matches; anything else is a 404 in the service's envelope.
const served = new Map();
function serve({ method, url }) {
  for (const [i, rule] of (scenario.service || []).entries()) {
    if (rule.method !== method || !new RegExp(rule.url).test(decodeURIComponent(url))) continue;
    const turn = served.get(i) || 0;
    served.set(i, turn + 1);
    const answer = rule.answers[Math.min(turn, rule.answers.length - 1)];
    return { statusCode: answer.status, headers: { ...(answer.headers || {}) }, body: answer.body === undefined ? '' : typeof answer.body === 'string' ? answer.body : JSON.stringify(answer.body) };
  }
  return { statusCode: 404, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { code: '0x80040217', message: 'Not found.' } }) };
}

const DOUBLES = {
  'scripts/lib/pac-exec.js': (real) => ({
    runPac(args, options = {}) {
      trace.stream.push(['pac', (args || []).map(tokens), tokens(options.cwd || '')]);
      return { error: null, signal: null, ...scenario.pac };
    },
  }),
  [layout.rel('scripts/host/dataverse-auth.js')]: () => ({
    makeRequest(options) {
      const { method = 'GET', url, headers = {}, body = null } = options || {};
      trace.stream.push(['send', method, tokens(url), sortedHeaders(headers), body === null || body === undefined ? null : realSha(bytesOf(body))]);
      const answer = serve({ method, url });
      answers.count += 1;
      answers.last = answer.statusCode;
      trace.stream.push(['answer', answer.statusCode, sortedHeaders(answer.headers), answer.body]);
      return Promise.resolve(answer);
    },
    getAuthToken: () => config.token,
    getAuthTokenAsync: () => Promise.resolve(config.token),
  }),
};

function watched(target, into, wrapExport) {
  const handler = {
    get(t, key, receiver) {
      into.push(`${callerOf(handler.get)} get ${String(key)}`);
      const value = Reflect.get(t, key, receiver);
      return wrapExport ? wrapExport(key, value) : value;
    },
    has(t, key) {
      into.push(`${callerOf(handler.has)} has ${String(key)}`);
      return Reflect.has(t, key);
    },
  };
  return new Proxy(target, handler);
}
let connectionFactory = null;
const wrapExport = (key, value) => {
  if (key !== FACTORY || typeof value !== 'function') return value;
  if (connectionFactory && connectionFactory.of === value) return connectionFactory.fn;
  const fn = function createObservedConnection(options, ...rest) {
    if (!options || typeof options !== 'object' || !options.httpClient || typeof options.httpClient !== 'object') return Reflect.apply(value, this, [options, ...rest]);
    const given = Object.create(Object.getPrototypeOf(options), Object.getOwnPropertyDescriptors(options));
    Object.defineProperty(given, 'httpClient', { ...Object.getOwnPropertyDescriptor(options, 'httpClient'), value: watched(options.httpClient, trace.client) });
    return Reflect.apply(value, this, [given, ...rest]);
  };
  connectionFactory = { of: value, fn };
  return fn;
};

let core = null;
const doubled = new Set();
const load = Module._load;
Module._load = function loadTraced(request, parent, isMain) {
  const exported = load.apply(this, arguments);
  noteLoads();
  if (typeof request === 'string' && request.endsWith(CORE) && exported && typeof exported === 'object') {
    if (!core || core.of !== exported) core = { of: exported, proxy: watched(exported, trace.exports, wrapExport) };
    return core.proxy;
  }
  let file = null;
  try { file = Module._resolveFilename(request, parent, isMain); } catch { /* a built-in */ }
  const rel = file && relOf(file);
  if (rel && DOUBLES[rel] && !doubled.has(rel)) {
    doubled.add(rel);
    Object.assign(exported, DOUBLES[rel](exported));
  }
  return exported;
};

function treeOf(root, token, digest) {
  const out = [];
  const walk = (dir) => {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else out.push([`${token}/${path.relative(root, full).split(path.sep).join('/')}`.replace(PID_SEGMENT, '$1<pid>'), digest(tokens(full), readFileSync(full))]);
    }
  };
  walk(root);
  return out;
}

process.on('exit', () => {
  noteLoads();
  trace.modules = Object.keys(require.cache).map((file) => [relOf(file), ...(loadedAt.get(file) || [null, null])]).filter(([rel]) => rel);
  const digested = receipts.digestStream(trace.stream, { version: process.version, receipt: tokens(config.receipt) });
  trace.stream = digested.stream;
  trace.unverified = digested.unverified;
  const digest = (file, bytes) => receipts.digestFile(file, bytes, { version: process.version, proven: digested.proven, unverified: trace.unverified });
  trace.tree = [...treeOf(config.workDir, '<work>', digest), ...treeOf(config.homeDir, '<home>', digest)];
  writeFileSync(config.out, JSON.stringify(trace));
});
