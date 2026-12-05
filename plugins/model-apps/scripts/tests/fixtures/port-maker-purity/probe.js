'use strict';
// Makes one port in a fresh process and reports what making it did (architecture-engine-layers.test.js, the port makers' purity).
//   node probe.js <root> <module, relative to root> <export> <options: none | lease | languages>
// Prints one JSON line: { touches, loads, problems }.
//   - touches: the file, environment, clock, timer, random and child-process work the maker's call did itself. The spies are armed
//     BEFORE the maker's module loads, so a reference a module took when it loaded (`const { readFileSync } = require('node:fs')`)
//     is the spy too; they record only during the call.
//   - loads: the modules first loaded during the call. Node's loader reads, stats and resolves files through the public fs and reads
//     the environment, so what happens inside a require is the load's, not the maker's: it is listed here, never as a touch.
//   - problems: the port is not what a port maker answers: a frozen plain object whose own members are functions (nodePorts: getters
//     of such ports, and a key made in its call as a value). An inherited member is a problem too: what the port hands is its own.
const Module = require('node:module');
const path = require('node:path');

const [root, rel, name, optionsName] = process.argv.slice(2);
const touches = [];
const loads = [];
let recording = false;
let loading = 0;
const note = (what) => {
  if (recording && !loading && !touches.includes(what)) touches.push(what);
};

function spy(obj, label, names = Object.keys(obj)) {
  for (const key of names) {
    const d = Object.getOwnPropertyDescriptor(obj, key);
    // A class (fs.Stats, child_process.ChildProcess) is left alone: wrapping it would break `instanceof`, and constructing one is not
    // the work this looks for.
    if (!d || typeof d.value !== 'function' || /^[A-Z]/.test(key) || !(d.writable || d.configurable)) continue;
    const original = d.value;
    const wrapped = function (...args) {
      note(`${label}.${key}`);
      return new.target ? Reflect.construct(original, args, new.target) : original.apply(this, args);
    };
    Object.assign(wrapped, original);
    try { Object.defineProperty(obj, key, { ...d, value: wrapped }); } catch { /* a frozen member: not reachable to replace */ }
  }
}

const fs = require('node:fs');
spy(fs, 'fs');
spy(fs.promises, 'fs.promises');
spy(require('node:child_process'), 'child_process');
spy(globalThis, 'timer', ['setTimeout', 'setInterval', 'setImmediate']);
spy(require('node:timers'), 'timers', ['setTimeout', 'setInterval', 'setImmediate']);
spy(require('node:timers/promises'), 'timers/promises', ['setTimeout', 'setInterval', 'setImmediate']);
spy(Math, 'Math', ['random']);
const crypto = require('node:crypto');
spy(crypto, 'crypto', ['randomBytes', 'randomFill', 'randomFillSync', 'randomInt', 'randomUUID', 'getRandomValues']);
spy(crypto.webcrypto, 'webcrypto', ['getRandomValues', 'randomUUID']);
spy(Date, 'Date', ['now']);
spy(globalThis.performance, 'performance', ['now']);
const { bigint } = process.hrtime;
spy(process, 'process', ['hrtime', 'uptime', 'cpuUsage']);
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
  loading += 1;
  try {
    if (recording) {
      let file;
      try { file = Module._resolveFilename(request, parent, isMain); } catch { /* the load itself reports it */ }
      if (file && path.isAbsolute(file) && !Module._cache[file]) loads.push(path.relative(root, file).split(path.sep).join('/'));
    }
    return load.apply(this, arguments);
  } finally {
    loading -= 1;
  }
};

const OPTIONS = {
  none: () => undefined,
  lease: () => ({ leaseHelpersNow: true }),
  languages: () => ({ languageReads: { load: () => ({}), request: async () => null } }),
};

const problems = [];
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
process.stdout.write(`${JSON.stringify({ touches, loads, problems })}\n`);
