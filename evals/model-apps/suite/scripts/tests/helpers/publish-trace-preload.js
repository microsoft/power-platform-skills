'use strict';
// The first preload of a publish route trace (helpers/publish-route-trace.js): `--require`d before the route oracle's recorder
// (route-oracle-recorder.js runEntry `firstPreloads`), so it is in place before the first module of the plugin loads, the recorder's
// own included. It changes nothing a run does; it only writes, when the process exits, what the recorder's stream does not hold:
//
//   modules   the plugin's modules in the order they were first loaded (require.cache keeps that order), plugin-relative, each with
//             how many answers the HTTP client had been given when it was loaded and the status of the last of them (null before the
//             first): a module loaded only once a request has failed shows the failed answer it was loaded after
//   exports   each read of an export of the vendored SDK bundle (scripts/vendor/cds-maker-sdk.core.cjs), with the file that read it
//   client    each read of a member of the HTTP client the SDK bundle is handed (its createDataverseConnection), with the file that read it
//   waits     each wait the plugin asked for: the HTTP client's backoff sleeps and every setTimeout a plugin file set, with its delay
//   counts    per plugin file, how often it asked the clock (Date.now, new Date(), performance.now), the randomness (Math.random,
//             crypto.randomBytes / getRandomValues) and the id source (crypto.randomUUID)
//
// "The file that read it" is the first stack frame outside this file, as a plugin-relative path, or `<outside>` for a frame outside the
// plugin (the recorder, a test driver). The recorder replaces the clock, the randomness and the ids (fixRun) after this file has run, so
// they are counted from the moment the entry module loads, over the recorder's own replacements: the entry is where the run starts.
// The sidecar is written beside the recorder's events file, outside every folder the run lists, through the raw fs functions taken here.
const Module = require('node:module');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

// A thread of the command loads this too; the command's own thread is what is traced, and the variable below is gone by then.
if (!require('node:worker_threads').isMainThread) return;
const configFile = process.env.MODEL_APPS_ROUTE_ORACLE_CHILD;
const config = JSON.parse(fs.readFileSync(configFile, 'utf8'));
const OUT = path.join(path.dirname(config.events), 'publish-trace.json');
const writeFileSync = fs.writeFileSync;
const fold = (p) => (process.platform === 'win32' ? String(p).toLowerCase() : String(p));
const PLUGIN = path.resolve(config.pluginDir);
const PLUGIN_KEY = fold(PLUGIN + path.sep);
// Today's plugin hands its HTTP client to the core bundle's connection factory; an older release (helpers/plugin-layout.js) to its
// whole bundle's `createMakerSdk`, and sent through dataverse-auth.js makeRequest, whose answers are counted there instead.
const layout = require('./plugin-layout.js').layoutOf(PLUGIN);
const CORE = layout.modern ? 'cds-maker-sdk.core.cjs' : 'cds-maker-sdk.cjs';
const FACTORY = layout.modern ? 'createDataverseConnection' : 'createMakerSdk';
const HTTP_CLIENT = fold(path.join(PLUGIN, 'engine', 'transport', 'http-client.js'));
const RELEASE_AUTH = layout.modern ? null : fold(layout.file('scripts/host/dataverse-auth.js'));
const relOf = (file) => (fold(file).startsWith(PLUGIN_KEY) ? file.slice(PLUGIN.length + 1).split(path.sep).join('/') : null);

const trace = { modules: [], exports: [], client: [], waits: [], counts: {} };
// The answers the HTTP client has been given so far, and the status of the last one, for the load order (`modules`).
const answers = { count: 0, last: null };
const loadedAt = new Map();
let cached = 0;
function noteLoads() {
  const files = Object.keys(require.cache);
  for (; cached < files.length; cached += 1) if (!loadedAt.has(files[cached])) loadedAt.set(files[cached], [answers.count, answers.last]);
}

// The first frame below `skip` that is not this file: who made the read or the call.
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

// A read-only observer: every trap forwards to the target, so the bundle and the client answer exactly what they answer unobserved.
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

// The bundle's connection factory, given the HTTP client the session composed (engine/transport/sdk-session.js): the client is handed
// on observed, its options otherwise as given (each own property with its own descriptor). One wrapper, so every read answers the same.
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
let started = false;
let authCounted = false;
const countAnswer = (answer) => { answers.count += 1; answers.last = answer && typeof answer === 'object' ? (answer.statusCode === undefined ? null : answer.statusCode) : null; };
const load = Module._load;
Module._load = function loadTraced(request, parent, isMain) {
  if (isMain && !started) { started = true; countFromHere(); }
  const exported = load.apply(this, arguments);
  noteLoads();
  if (typeof request === 'string' && request.endsWith(CORE) && exported && typeof exported === 'object') {
    if (!core || core.of !== exported) core = { of: exported, proxy: watched(exported, trace.exports, wrapExport) };
    return core.proxy;
  }
  // A release's sends: each answer its makeRequest hands back is counted beside the caller's own wait for it, as below.
  if (RELEASE_AUTH && !authCounted && exported && typeof exported.makeRequest === 'function') {
    let file = null;
    try { file = fold(Module._resolveFilename(request, parent, isMain)); } catch { /* not a file */ }
    if (file === RELEASE_AUTH) {
      authCounted = true;
      const send = exported.makeRequest;
      exported.makeRequest = function countedRequest(...args) {
        const pending = Reflect.apply(send, this, args);
        if (pending && typeof pending.then === 'function') pending.then(countAnswer, () => { answers.count += 1; answers.last = 'failed'; });
        return pending;
      };
    }
  }
  if (exported && typeof exported.createHttpClient === 'function') {
    let file = null;
    try { file = fold(Module._resolveFilename(request, parent, isMain)); } catch { /* not a file */ }
    if (file === HTTP_CLIENT && !exported.createHttpClient.traced) {
      const create = exported.createHttpClient;
      const traced = function createTracedHttpClient(orgUrl, deps, ...rest) {
        if (!deps || typeof deps !== 'object' || typeof deps.sleep !== 'function') return Reflect.apply(create, this, [orgUrl, deps, ...rest]);
        const counted = (answer) => { answers.count += 1; answers.last = answer && typeof answer === 'object' ? (answer.statusCode === undefined ? null : answer.statusCode) : null; return answer; };
        const failed = () => { answers.count += 1; answers.last = 'failed'; };
        // The answer is counted beside the client's own wait for it, never in front of it: the client is handed the request's own promise,
        // so the trace adds no turn of the event loop to its sends (a chained `.then` handed on would, and could reorder what settles).
        const observed = (pending) => { if (pending && typeof pending.then === 'function') pending.then(counted, failed); else counted(pending); return pending; };
        const host = Object.assign(Object.create(Object.getPrototypeOf(deps)), deps, {
          sleep(ms, ...more) { trace.waits.push(['http sleep', ms]); return Reflect.apply(deps.sleep, this, [ms, ...more]); },
          ...(typeof deps.request === 'function' ? { request(...args) { return observed(Reflect.apply(deps.request, this, args)); } } : {}),
        });
        return Reflect.apply(create, this, [orgUrl, host, ...rest]);
      };
      traced.traced = true;
      exported.createHttpClient = traced;
    }
  }
  return exported;
};

function count(file, what) {
  if (!file || file === '<outside>' || file === '<none>' || file.startsWith('node:')) return;
  const of = trace.counts[file] || (trace.counts[file] = {});
  of[what] = (of[what] || 0) + 1;
}

// From the entry module on: the recorder's clock, randomness and ids are in place, and each call is counted to the plugin file that
// made it, then answered by them unchanged.
function countFromHere() {
  const counted = (target, name, what) => {
    const fn = target[name];
    if (typeof fn !== 'function') return;
    const wrapper = function countedCall(...args) { count(callerOf(wrapper), what); return Reflect.apply(fn, this, args); };
    Object.defineProperty(target, name, { value: wrapper, writable: true, configurable: true });
  };
  const RealDate = globalThis.Date;
  const now = function countedNow() { count(callerOf(now), 'clock'); return RealDate.now(); };
  const dates = {
    get(t, key, receiver) { return key === 'now' ? now : Reflect.get(t, key, receiver); },
    construct(t, args, newTarget) {
      if (!args.length) count(callerOf(dates.construct), 'clock');
      return Reflect.construct(t, args, newTarget === globalThis.Date ? t : newTarget);
    },
  };
  globalThis.Date = new Proxy(RealDate, dates);
  counted(globalThis.performance, 'now', 'clock');
  counted(Math, 'random', 'random');
  counted(crypto, 'randomBytes', 'random');
  counted(crypto, 'randomUUID', 'id');
  if (globalThis.crypto) {
    counted(globalThis.crypto, 'getRandomValues', 'random');
    counted(globalThis.crypto, 'randomUUID', 'id');
  }
  const setTimeoutWas = globalThis.setTimeout;
  const timeout = function tracedTimeout(fn, ms, ...rest) {
    const file = callerOf(timeout);
    if (file && !file.startsWith('node:') && file !== '<outside>' && file !== '<none>') trace.waits.push([`timeout ${file}`, ms === undefined ? null : ms]);
    return Reflect.apply(setTimeoutWas, this, [fn, ms, ...rest]);
  };
  globalThis.setTimeout = timeout;
}

process.on('exit', () => {
  noteLoads();
  trace.modules = Object.keys(require.cache).map((file) => [relOf(file), ...(loadedAt.get(file) || [null, null])]).filter(([rel]) => rel);
  writeFileSync(OUT, JSON.stringify(trace));
});
