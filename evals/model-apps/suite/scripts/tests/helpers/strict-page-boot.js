'use strict';
// The first of the strict page observer's two `node --require` files (helpers/strict-page-runner.js). It is loaded BEFORE
// helpers/create-ordered-trace-preload.js, which it never changes, and the observer's second file (helpers/strict-page-boundaries.js) is
// loaded AFTER it:
//   node --require strict-page-boot.js --require create-ordered-trace-preload.js --require strict-page-boundaries.js page-upload-rerun-child.js ...
// What it does, before the preload runs:
//   * It keeps the process's own, unwrapped functions (fs, the environment object, child_process, Module._load), so the observer reads and
//     writes out of the trace's sight: nothing it does is an event of the run.
//   * It taps the two descriptor calls the preload takes for itself at its start (`real.openSync`, `real.writeSync`, create-ordered-trace-preload.js
//     `const real = { openSync: fs.openSync, writeSync: fs.writeSync, ... }`). fs.openSync and fs.writeSync are made accessors for that one
//     read: the preload's FIRST read of each is answered with the tap, every other read with the real function, and the preload's own
//     assignment (`holder[name] = wrapped`) turns the property back into a plain value. So fs is left as the preload leaves it without the
//     observer, and only the preload's private `real.writeSync` is the tap. The tap learns the trace's descriptor from the one open of
//     ORDERED_TRACE and, from then on, copies each trace line the preload wrote successfully into this thread's observer sequence, with the
//     stack it was written from: that stack, not the trace's own `record` mark, is what helpers/strict-page-attribution.js decides by.
//   * It passes child_process's launch functions through, unchanged except where the preload has just put its own `--require` in front of a
//     Node child (create-ordered-trace-preload.js: `['--require', __filename, ...args]`, or a fork's `execArgv`): there it brackets that
//     `--require` with this file and the boundaries file and hands the child the observer's settings, so every Node process the run starts
//     is observed the same way. A worker inherits the three `--require`s through execArgv.
//   * It puts a pass-through beneath the preload's Module._load. The preload's own hook stays the outer one, so what the trace says of a load is
//     unchanged; beneath it the boundaries file sees every request, cached or not (the preload drops builtins and cached modules from its
//     trace), and the boundaries file itself, required here already, is installed when its own `--require` comes through (a cached module is
//     not a trace event).
// Each thread writes ONE sequence, `<STRICT_OBSERVE_DIR>/<name>-<thread>.jsonl`: ["t", <trace line>, <frames>] for each trace line, in the
// order they were written, and ["o", <kind>, ...facts] for what the observer adds, in the same sequence. STRICT_OBSERVE_MODE=silent installs
// everything and writes nothing (the transparency pilots: the run's own observations must not change with the observer's emission).
const OBS = Symbol.for('strict-page-observer');
const SELF = __filename;
const BOUNDARIES = require('node:path').join(__dirname, 'strict-page-boundaries.js');
const PRELOAD = require('node:path').join(__dirname, 'create-ordered-trace-preload.js');
const LAUNCHERS = ['spawn', 'spawnSync', 'execFile', 'execFileSync', 'exec', 'execSync', 'fork'];

if (process.env.STRICT_OBSERVE_DIR && !globalThis[OBS]) {
  const fs = require('node:fs');
  const path = require('node:path');
  const Module = require('node:module');
  const childProcess = require('node:child_process');
  const { isMainThread, threadId } = require('node:worker_threads');
  const rawEnv = process.env;
  const raw = {
    openSync: fs.openSync, writeSync: fs.writeSync, closeSync: fs.closeSync, mkdirSync: fs.mkdirSync, readFileSync: fs.readFileSync,
    existsSync: fs.existsSync, lstatSync: fs.lstatSync, readdirSync: fs.readdirSync,
  };
  const dir = rawEnv.STRICT_OBSERVE_DIR;
  const name = rawEnv.STRICT_OBSERVE_NAME || 'main';
  const silent = rawEnv.STRICT_OBSERVE_MODE === 'silent';
  const thread = isMainThread ? 0 : threadId;
  raw.mkdirSync(dir, { recursive: true });
  const ofd = raw.openSync(path.join(dir, `${name}-${thread}.jsonl`), 'a');
  const write = (entry) => { if (!silent) raw.writeSync(ofd, `${JSON.stringify(entry)}\n`); };
  const note = (kind, ...facts) => write(['o', kind, ...facts]);

  // A stack frame as the observer keeps it: [file, function, line, async]. Frames of node's own code, of the preload and of the observer are
  // dropped: the first frame left is the code that caused the event (the harness's or the product's). Paths are tokenised by the preload
  // (<PLUGIN>, <ROOT>), and the helpers folder is written <HARNESS>.
  const harnessDir = __dirname.replace(/\\/g, '/');
  const ownFiles = [SELF, BOUNDARIES, PRELOAD].map((f) => f.replace(/\\/g, '/'));
  const FRAME = /^\s*at (?:(async) )?(?:(.*?) \()?(.*?):(\d+):\d+\)?$/;
  const framesOf = (stack) => {
    const out = [];
    const tokenise = globalThis[Symbol.for('create-ordered-trace')] ? globalThis[Symbol.for('create-ordered-trace')].tokenise : (t) => t;
    for (const line of String(stack).split('\n').slice(1)) {
      const m = FRAME.exec(line);
      if (!m) continue;
      let file = m[3].replace(/^file:\/\/\//, '').replace(/\\/g, '/');
      if (file.startsWith('node:') || !/[/:]/.test(file) || ownFiles.includes(file)) continue;
      if (file.startsWith(`${harnessDir}/`)) file = `<HARNESS>/${file.slice(harnessDir.length + 1)}`;
      else file = tokenise(file);
      out.push([file, m[2] || '', Number(m[4]), m[1] ? 1 : 0]);
    }
    return out;
  };
  const frames = () => {
    const limit = Error.stackTraceLimit;
    Error.stackTraceLimit = 200;
    const stack = new Error().stack;
    Error.stackTraceLimit = limit;
    return framesOf(stack);
  };

  // ---- the two taps the preload takes as its own --------------------------------------------------------------------------------------
  const state = { traceFd: null, installing: true, handed: { openSync: false, writeSync: false }, mirrored: 0 };
  const tapOpen = function openSync(file, ...rest) {
    const fd = raw.openSync.call(this, file, ...rest);
    if (state.installing && state.traceFd === null && String(file) === rawEnv.ORDERED_TRACE) state.traceFd = fd;
    return fd;
  };
  const tapWrite = function writeSync(fd, data, ...rest) {
    const n = raw.writeSync.call(this, fd, data, ...rest);
    // Only a whole trace line the preload wrote (one JSON line per emit) is copied; the copy follows the successful write.
    if (fd === state.traceFd && state.traceFd !== null && typeof data === 'string') {
      state.mirrored += 1;
      write(['t', data.replace(/\n$/, ''), frames()]);
    }
    return n;
  };
  const fromPreload = () => {
    const holder = {};
    Error.captureStackTrace(holder);
    return String(holder.stack).split('\n').slice(2, 4).some((l) => l.replace(/\\/g, '/').includes('/create-ordered-trace-preload.js:'));
  };
  const restoreTaps = () => {
    for (const key of ['openSync', 'writeSync']) {
      const d = Object.getOwnPropertyDescriptor(fs, key);
      if (d && d.get) Object.defineProperty(fs, key, { value: raw[key], writable: true, configurable: true, enumerable: true });
    }
  };
  for (const key of ['openSync', 'writeSync']) {
    const tap = key === 'openSync' ? tapOpen : tapWrite;
    Object.defineProperty(fs, key, {
      configurable: true,
      enumerable: true,
      get() {
        if (state.installing && !state.handed[key] && fromPreload()) { state.handed[key] = true; return tap; }
        return raw[key];
      },
      set(value) { Object.defineProperty(fs, key, { value, writable: true, configurable: true, enumerable: true }); },
    });
  }

  // ---- Node children: the preload's `--require` bracketed ------------------------------------------------------------------------------
  const settings = (childEnv, childName) => ({
    ...childEnv, STRICT_OBSERVE_DIR: dir, STRICT_OBSERVE_NAME: childName, STRICT_OBSERVE_MODE: rawEnv.STRICT_OBSERVE_MODE || 'full',
    STRICT_PERTURB: rawEnv.STRICT_PERTURB || '', STRICT_PLUGIN_TREE: rawEnv.STRICT_PLUGIN_TREE || '',
  });
  const isInjected = (list) => Array.isArray(list) && list[0] === '--require' && list[1] === PRELOAD;
  const bracket = (list) => ['--require', SELF, '--require', PRELOAD, '--require', BOUNDARIES, ...list.slice(2)];
  // No clock here: the preload's Date is virtual and every read of it is a trace event.
  let unnamed = 0;
  const childNameOf = (options) => {
    const trace = options && options.env && options.env.ORDERED_TRACE;
    // The preload names a child's trace `<its parent's trace>.<run|record>-<n>`, so the whole suffix is unique: `run-1`, `run-1.run-1`.
    const m = /\.jsonl\.((?:(?:run|record)-\d+\.)*(?:run|record)-\d+)$/.exec(String(trace || ''));
    return m ? m[1] : `${name}.child-${(unnamed += 1)}`;
  };
  for (const launcher of LAUNCHERS) {
    const original = childProcess[launcher];
    const passed = function (file, args, ...rest) {
      const options = rest[0] && typeof rest[0] === 'object' ? rest[0] : null;
      if (launcher === 'fork' ? options && isInjected(options.execArgv) : isInjected(args)) {
        const childName = childNameOf(options);
        note('inject', launcher, childName);
        const next = { ...options, env: settings(options.env || {}, childName) };
        if (launcher === 'fork') return original.call(this, file, args, { ...next, execArgv: bracket(options.execArgv) }, ...rest.slice(1));
        return original.call(this, file, bracket(args), next, ...rest.slice(1));
      }
      return original.call(this, file, args, ...rest);
    };
    Object.defineProperty(passed, 'name', { value: original.name });
    Object.defineProperty(passed, 'length', { value: original.length });
    childProcess[launcher] = passed;
  }

  // ---- beneath the preload's Module._load ------------------------------------------------------------------------------------------------
  // `armed` is set only after this file's own early require of the boundaries file below: the install waits for the boundaries file's
  // `--require`, which node makes after the preload has run.
  const hooks = { load: null, installed: false, armed: false };
  const realLoad = Module._load;
  Module._load = function _load(request, parent, isMain) {
    if (hooks.armed && !hooks.installed && typeof request === 'string' && path.resolve(request) === BOUNDARIES) {
      hooks.installed = true;
      const out = realLoad.apply(this, arguments);
      out.install(globalThis[OBS]);
      return out;
    }
    return hooks.load ? hooks.load(realLoad, this, arguments) : realLoad.apply(this, arguments);
  };

  globalThis[OBS] = {
    raw, rawEnv, note, write, frames, framesOf, state, hooks, restoreTaps, thread, name, silent, dir,
    harnessDir, launchers: LAUNCHERS, preload: PRELOAD, self: SELF, boundaries: BOUNDARIES,
  };
  note('boot', process.version, thread, name, rawEnv.ORDERED_TRACE ? 'traced' : 'untraced');
  // Loaded now, before the preload, so its own `--require` is a cached module when it comes: the preload writes no load for it.
  require(BOUNDARIES);
  hooks.armed = true;
}
module.exports = { OBS };
