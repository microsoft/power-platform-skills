'use strict';
// Makes one port in a fresh process and reports what making it did (architecture-engine-layers.test.js, the port makers' purity).
//   node probe.js <root> <module, relative to root> <export> <options: none | lease | languages | fs | helpers> [<wraps>]
// <wraps>: the adapter constructors the maker is listed as wrapping, `file#export` joined by commas (op-closure.js portMakers).
// Prints one JSON line: { touches, loads, loadTouches, wraps, problems }.
//   - touches: the file, environment, clock, timer, random, os and child-process work the maker's call did itself. Each API is spied
//     on the object that OWNS it, walking the prototype chain (performance.now and Web Crypto's getRandomValues / randomUUID live on
//     their classes' prototypes, not on the instances Node hands out), and BEFORE the maker's module loads, so a reference a module
//     took when it loaded (`const { readFileSync } = require('node:fs')`, `require('node:perf_hooks').performance`) is the spy too.
//     They record only during the call.
//   - loads: the modules first loaded during the call. Node's loader resolves, stats and reads files through the public fs and
//     reads the environment, so the loader's own work is neither a touch nor a load touch.
//   - loadTouches: the same kinds of work done by the TOP LEVEL of a module loaded during the call (`<module>: <what>`): the time
//     between Module.prototype._compile's start and end, less any nested load. Loading a module is excused only for the makers the
//     test lists, and only while what loads does nothing when it loads.
//   - wraps: which of <wraps> the call ran. Each is replaced, before the maker's module takes it, by a function that notes its call.
//   - problems: the port is not what a port maker answers: a frozen plain object whose own members are functions (nodePorts: getters
//     of such ports, and a key made in its call as a value). An inherited member is a problem too: what the port hands is its own.
const Module = require('node:module');
const path = require('node:path');

const [root, rel, name, optionsName, wrapList = ''] = process.argv.slice(2);
const touches = [];
const loads = [];
const loadTouches = [];
const wrapsRun = [];
const problems = [];
let recording = false;
// What runs now, innermost last: 'loader' while Node's loader resolves and reads a module, or the module (relative path) whose top
// level runs. Empty: the maker's own call.
const running = [];
const relOf = (file) => path.relative(root, file).split(path.sep).join('/');
const add = (list, item) => list.includes(item) || list.push(item);
const note = (what) => {
  if (!recording) return;
  const top = running[running.length - 1];
  if (top === undefined) add(touches, what);
  else if (top !== 'loader') add(loadTouches, `${top}: ${what}`);
};

function spy(obj, label, names = Object.keys(obj)) {
  for (const key of names) {
    let owner = obj;
    while (owner && !Object.prototype.hasOwnProperty.call(owner, key)) owner = Object.getPrototypeOf(owner);
    if (!owner) continue;
    const d = Object.getOwnPropertyDescriptor(owner, key);
    // A class (fs.Stats, child_process.ChildProcess) is left alone: wrapping it would break `instanceof`, and constructing one is not
    // the work this looks for.
    if (typeof d.value !== 'function' || /^[A-Z]/.test(key) || !(d.writable || d.configurable)) continue;
    const original = d.value;
    const wrapped = function (...args) {
      note(`${label}.${key}`);
      return new.target ? Reflect.construct(original, args, new.target) : original.apply(this, args);
    };
    Object.assign(wrapped, original);
    try { Object.defineProperty(owner, key, { ...d, value: wrapped }); } catch { /* a frozen member: not reachable to replace */ }
  }
}

const fs = require('node:fs');
spy(fs, 'fs');
spy(fs.promises, 'fs.promises');
spy(require('node:child_process'), 'child_process');
spy(require('node:os'), 'os');
spy(globalThis, 'timer', ['setTimeout', 'setInterval', 'setImmediate', 'queueMicrotask']);
spy(require('node:timers'), 'timers', ['setTimeout', 'setInterval', 'setImmediate']);
spy(require('node:timers/promises'), 'timers/promises', ['setTimeout', 'setInterval', 'setImmediate']);
spy(Math, 'Math', ['random']);
const crypto = require('node:crypto');
spy(crypto, 'crypto', ['randomBytes', 'randomFill', 'randomFillSync', 'randomInt', 'randomUUID', 'getRandomValues']);
// globalThis.crypto is crypto.webcrypto; its methods are Crypto.prototype's.
spy(crypto.webcrypto, 'webcrypto', ['getRandomValues', 'randomUUID']);
spy(Date, 'Date', ['now']);
// globalThis.performance is perf_hooks' performance; `now` is Performance.prototype's.
spy(globalThis.performance, 'performance', ['now']);
const { bigint } = process.hrtime;
spy(process, 'process', ['hrtime', 'uptime', 'cpuUsage', 'cwd', 'nextTick']);
process.hrtime.bigint = function () { note('process.hrtime.bigint'); return bigint(); };
globalThis.Date = new Proxy(Date, {
  construct(target, args, newTarget) {
    if (!args.length) note('new Date()');
    return Reflect.construct(target, args, newTarget);
  },
  apply(target, self, args) {
    note('Date()');
    return Reflect.apply(target, self, args);
  },
});
process.env = new Proxy(process.env, {
  get(target, key) {
    if (typeof key === 'string') note(`env.${key}`);
    return Reflect.get(target, key);
  },
  has(target, key) {
    if (typeof key === 'string') note(`env.${key}`);
    return Reflect.has(target, key);
  },
  ownKeys(target) {
    note('env (listed)');
    return Reflect.ownKeys(target);
  },
  set(target, key, value) {
    note(`env.${String(key)} (written)`);
    return Reflect.set(target, key, value);
  },
});

const load = Module._load;
Module._load = function (request, parent, isMain) {
  running.push('loader');
  try {
    if (recording) {
      let file;
      try { file = Module._resolveFilename(request, parent, isMain); } catch { /* the load itself reports it */ }
      if (file && path.isAbsolute(file) && !Module._cache[file]) loads.push(relOf(file));
    }
    return load.apply(this, arguments);
  } finally {
    running.pop();
  }
};
const compile = Module.prototype._compile;
Module.prototype._compile = function (content, filename, ...rest) {
  running.push(relOf(filename));
  try {
    return compile.call(this, content, filename, ...rest);
  } finally {
    running.pop();
  }
};

for (const wrap of wrapList.split(',').filter(Boolean)) {
  const [file, fn] = wrap.split('#');
  const mod = require(path.join(root, file));
  const original = mod[fn];
  try {
    mod[fn] = function (...args) {
      if (recording) add(wrapsRun, wrap);
      return new.target ? Reflect.construct(original, args, new.target) : original.apply(this, args);
    };
  } catch { /* reported below */ }
  if (mod[fn] === original) problems.push(`${wrap} could not be watched`);
}

const OPTIONS = {
  none: () => undefined,
  lease: () => ({ leaseHelpersNow: true }),
  languages: () => ({ languageReads: { load: () => ({}), request: async () => null } }),
  fs: () => ({ fs: {} }),
  helpers: () => ({ leaseHelpers: {} }),
};

function checkPort(port, where, { getters = false } = {}) {
  if (!port || typeof port !== 'object') return void problems.push(`${where} is not an object`);
  if (!Object.isFrozen(port)) problems.push(`${where} is not frozen`);
  const proto = Object.getPrototypeOf(port);
  if (proto !== Object.prototype && proto !== null) problems.push(`${where} inherits from a prototype of its own`);
  for (const key of Reflect.ownKeys(port)) {
    const d = Object.getOwnPropertyDescriptor(port, key);
    const at = `${where}.${String(key)}`;
    if (getters && d.get && !d.set) checkPort(d.get.call(port), at);
    else if (getters && 'value' in d && typeof d.value === 'object') checkPort(d.value, at);
    else if (!('value' in d)) problems.push(`${at} is an accessor`);
    else if (typeof d.value !== 'function') problems.push(`${at} is not a function`);
  }
}

const mod = require(path.join(root, rel));
const options = OPTIONS[optionsName]();
recording = true;
let port;
try {
  port = options === undefined ? mod[name]() : mod[name](options);
} finally {
  recording = false;
}
checkPort(port, name, { getters: name === 'nodePorts' });
process.stdout.write(`${JSON.stringify({ touches, loads, loadTouches, wraps: wrapsRun, problems })}\n`);
