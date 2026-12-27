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
const PERTURB = require('node:path').join(__dirname, 'strict-page-perturb.js');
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
    existsSync: fs.existsSync, lstatSync: fs.lstatSync, readdirSync: fs.readdirSync, writeFileSync: fs.writeFileSync,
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
  const ownFiles = [SELF, BOUNDARIES, PRELOAD, PERTURB].map((f) => f.replace(/\\/g, '/'));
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
  // The nearest frame of node's own code above the first application frame: [file, function], or null. An environment read made by
  // child_process while it copies the environment for a launch carries `node:child_process`; a read the application makes itself carries none.
  const runtimeFrame = () => {
    const limit = Error.stackTraceLimit;
    Error.stackTraceLimit = 200;
    const stack = new Error().stack;
    Error.stackTraceLimit = limit;
    for (const line of String(stack).split('\n').slice(1)) {
      const m = FRAME.exec(line);
      if (!m) continue;
      const file = m[3].replace(/\\/g, '/');
      if (file.startsWith('node:')) return [file, m[2] || ''];
      if (/[/:]/.test(file) && !ownFiles.includes(file.replace(/^file:\/\/\//, ''))) return null;
    }
    return null;
  };

  // ---- capture beneath the preload ----------------------------------------------------------------------------------------------------
  // The preload wraps each fs function by reading it once (`const original = holder[name]`) and calling it from one of two lines of its
  // wrapFs: the traced public call (`let out = original.apply(this, args);`, followed by its trace line) or the untraced pass-through
  // (`if (quiet || depth > 0 || fromNode(wrapped)) return original.apply(this, args);`). Both lines are found in the preload's own text, so a
  // capture wrapper handed to that read knows which kind of call it is serving without touching the preload. Each Sync call is written
  // into this thread's sequence as ["c", ordinal, class, op, target, fd, extra, outcome] BEFORE its trace line, which the judge binds it to
  // (helpers/strict-page-fs-lifecycle.js); a pass-through call is written only when it names a descriptor. The physical identity of every
  // descriptor and name the record's life rests on (bigint device and inode, links, mode, size, the real process id: the preload fixes
  // `process.pid`) goes to `<root>/proof/<name>-<thread>.jsonl`, outside the harness folder and the measured work, config and temp folders.
  const realPid = process.pid;
  Object.assign(raw, { fstatSync: fs.fstatSync, lstatSync: fs.lstatSync });
  const proofDir = path.join(dir, '..', '..', 'proof');
  let pfd = null;
  const proof = (entry) => {
    if (silent) return;
    if (pfd === null) { raw.mkdirSync(proofDir, { recursive: true }); pfd = raw.openSync(path.join(proofDir, `${name}-${thread}.jsonl`), 'a'); }
    raw.writeSync(pfd, `${JSON.stringify(entry)}\n`);
  };
  const preloadText = String(raw.readFileSync(PRELOAD, 'utf8')).split('\n');
  const lineOf = (text) => preloadText.findIndex((l) => l.includes(text)) + 1;
  const CALL_LINES = { public: lineOf('let out = original.apply(this, args);'), pass: lineOf('fromNode(wrapped)) return original.apply(this, args);') };
  const preloadPath = PRELOAD.replace(/\\/g, '/');
  const callerClass = (fn) => {
    const holder = {};
    const limit = Error.stackTraceLimit;
    Error.stackTraceLimit = 1;
    Error.captureStackTrace(holder, fn);
    Error.stackTraceLimit = limit;
    const m = /\((.*):(\d+):\d+\)\s*$/.exec(String(holder.stack).split('\n')[1] || '');
    if (!m || m[1].replace(/\\/g, '/') !== preloadPath) return 'real';
    const line = Number(m[2]);
    return line === CALL_LINES.public ? 'public' : line === CALL_LINES.pass ? 'pass' : 'real';
  };
  const hash16 = (buf) => require('node:crypto').createHash('sha256').update(buf).digest('hex').slice(0, 16);
  // [dev, ino, nlink, mode, size, uid]: the owner is what the POSIX lock-down checks (0 on Windows, where it means nothing).
  const identity = (st) => (st ? [String(st.dev), String(st.ino), Number(st.nlink), Number(st.mode), String(st.size), String(st.uid)] : null);
  const statFd = (fd) => { try { return identity(raw.fstatSync(fd, { bigint: true })); } catch (e) { return ['!', e.code || 'error']; } };
  const statName = (file) => { try { return identity(raw.lstatSync(file, { bigint: true })); } catch (e) { return ['!', e.code || 'error']; } };
  const FD_OPS = /^(?:write|fsync|fdatasync|fstat|close|read|ftruncate|fchmod|fchown|futimes)Sync$/;
  // The preload keeps the real process id of each child it starts in `trace.jsonl.pids`, beside the trace and apart from it because it is
  // not the same from run to run. The writes Node makes for that file inside the preload's own writeFileSync are captured like any other
  // descriptor use, but with their length and digest left out of this sequence (the proof line keeps the bytes): they are that process id.
  const PIDS = /\/trace\.jsonl(?:\.[^/]+)*\.pids$/;
  const capture = { ordinal: 0, pids: 0 };
  const capturing = (op, fn) => {
    const wrapper = function (...args) {
      const cls = callerClass(wrapper);
      const fdArg = typeof args[0] === 'number' && (FD_OPS.test(op) || op === 'readFileSync') ? args[0] : null;
      if (cls === 'pass' && fdArg === null) return fn.apply(this, args);
      const ord = (capture.ordinal += 1);
      const tokenise = globalThis[Symbol.for('create-ordered-trace')] ? globalThis[Symbol.for('create-ordered-trace')].tokenise : (t) => t;
      const target = fdArg !== null ? 'fd' : typeof args[0] === 'string' ? tokenise(args[0]).replace(/\\/g, '/') : typeof args[0];
      // A descriptor's identity is read before its use (a close retires it); a name's before an unlink takes it away.
      const before = fdArg !== null ? statFd(fdArg) : op === 'unlinkSync' && typeof args[0] === 'string' ? statName(args[0]) : null;
      let out;
      let outcome = 'ok';
      const pids = /^(?:write|append)FileSync$/.test(op) && PIDS.test(target);
      const inPids = capture.pids > 0;
      if (pids) capture.pids += 1;
      try { out = fn.apply(this, args); } catch (e) { outcome = (e && e.code) || 'error'; throw e; } finally {
        if (pids) capture.pids -= 1;
        let extra = null;
        let bytes = null;
        if (outcome === 'ok') {
          if (op === 'openSync') extra = [String(args[1] === undefined ? 'r' : args[1]), args[2] === undefined ? null : Number(args[2]).toString(8), out];
          else if (op === 'writeSync') {
            const data = args[1];
            const buf = typeof data === 'string' ? Buffer.from(data, typeof args[3] === 'string' ? args[3] : 'utf8') : Buffer.from(data.buffer, data.byteOffset, data.byteLength).subarray(args[2] || 0);
            const position = typeof data === 'string' ? args[2] : args[4];
            bytes = buf.subarray(0, out);
            extra = inPids ? ['pid'] : [out, buf.length, hash16(bytes), position === undefined || position === null ? null : Number(position)];
          } else if (op === 'readFileSync' && fdArg !== null) { bytes = Buffer.isBuffer(out) ? out : Buffer.from(String(out)); extra = [bytes.length, hash16(bytes)]; }
          else if (op === 'fstatSync') extra = [String(out && out.size)];
          else if (op === 'fchmodSync') extra = [Number(args[1]).toString(8)];
        }
        write(['c', ord, cls, op, target, fdArg, extra, outcome]);
        const after = op === 'openSync' && outcome === 'ok' ? statFd(out) : op === 'lstatSync' && outcome === 'ok' && typeof args[0] === 'string' ? statName(args[0]) : null;
        if (fdArg !== null || op === 'openSync' || op === 'unlinkSync' || op === 'lstatSync') {
          proof([ord, realPid, fdArg !== null ? fdArg : op === 'openSync' && outcome === 'ok' ? out : null, before || after, bytes ? bytes.toString('base64') : null]);
        }
      }
      return out;
    };
    for (const k of Object.keys(fn)) wrapper[k] = fn[k];
    Object.defineProperty(wrapper, 'name', { value: fn.name });
    Object.defineProperty(wrapper, 'length', { value: fn.length });
    return wrapper;
  };
  const CAPTURED = Object.keys(fs).filter((k) => /^[a-z]\w*Sync$/.test(k) && typeof fs[k] === 'function');
  const captures = Object.fromEntries(CAPTURED.map((k) => [k, capturing(k, fs[k])]));

  // ---- the two taps the preload takes as its own --------------------------------------------------------------------------------------
  const state = { traceFd: null, installing: true, handed: { openSync: false, writeSync: false, mkdirSync: false }, mirrored: 0, captured: CAPTURED.length };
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
      write(['t', data.replace(/\n$/, ''), frames(), runtimeFrame()]);
    }
    return n;
  };
  const fromPreload = () => {
    const holder = {};
    Error.captureStackTrace(holder);
    return String(holder.stack).split('\n').slice(2, 4).some((l) => l.replace(/\\/g, '/').includes('/create-ordered-trace-preload.js:'));
  };
  const restoreTaps = () => {
    for (const key of CAPTURED) {
      const d = Object.getOwnPropertyDescriptor(fs, key);
      if (d && d.get) Object.defineProperty(fs, key, { value: d.get.raw, writable: true, configurable: true, enumerable: true });
    }
  };
  const omitted = new Set(String(rawEnv.STRICT_OBSERVE_OMIT || '').split(',').filter(Boolean));
  for (const key of CAPTURED) {
    const tap = key === 'openSync' ? tapOpen : key === 'writeSync' ? tapWrite : captures[key];
    const plainFn = fs[key];
    const getter = function () {
      if (!state.installing || !fromPreload()) return plainFn;
      // The preload's private `real` block reads openSync, writeSync and mkdirSync first: the two taps, and the capture of the real mkdir
      // its mkdtempSync makes. Every later read by the preload is its wrapFs taking `original`: the capture wrapper.
      if (key in state.handed && !state.handed[key]) { state.handed[key] = true; return tap; }
      return omitted.has('fs-capture') ? plainFn : captures[key];
    };
    getter.raw = plainFn;
    Object.defineProperty(fs, key, {
      configurable: true,
      enumerable: true,
      get: getter,
      set(value) { Object.defineProperty(fs, key, { value, writable: true, configurable: true, enumerable: true }); },
    });
  }

  // ---- Node children: the preload's `--require` bracketed ------------------------------------------------------------------------------
  const settings = (childEnv, childName) => ({
    ...childEnv, STRICT_OBSERVE_DIR: dir, STRICT_OBSERVE_NAME: childName, STRICT_OBSERVE_MODE: rawEnv.STRICT_OBSERVE_MODE || 'full',
    STRICT_PERTURB: rawEnv.STRICT_PERTURB || '', STRICT_PLUGIN_TREE: rawEnv.STRICT_PLUGIN_TREE || '',
    ...(rawEnv.STRICT_OBSERVE_OMIT ? { STRICT_OBSERVE_OMIT: rawEnv.STRICT_OBSERVE_OMIT } : {}),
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
      // Beneath the preload: the call the preload passed on, under the id the observer's outer launch wrapper gave it.
      const call = globalThis[OBS] && globalThis[OBS].launchCall !== undefined ? globalThis[OBS].launchCall : null;
      note('beneath', launcher, call);
      if (globalThis[OBS] && globalThis[OBS].beneath) globalThis[OBS].beneath(launcher);
      if (launcher === 'fork' ? options && isInjected(options.execArgv) : isInjected(args)) {
        const childName = childNameOf(options);
        note('inject', launcher, childName, call);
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
    raw, rawEnv, note, write, frames, framesOf, runtimeFrame, state, proof, capture, omitted, realPid, CALL_LINES, hooks, restoreTaps, thread, name, silent, dir,
    harnessDir, launchers: LAUNCHERS, preload: PRELOAD, self: SELF, boundaries: BOUNDARIES,
  };
  note('boot', process.version, thread, name, rawEnv.ORDERED_TRACE ? 'traced' : 'untraced');
  // The names (never the values) the process starts with: what node's environment copy for a launch enumerates on Node 20 and 22.
  note('env-keys', Object.keys(rawEnv));
  // Loaded now, before the preload, so its own `--require` is a cached module when it comes: the preload writes no load for it. The test-only
  // perturbation module the boundaries file installs is loaded here too, for the same reason: a load the preload saw would be a trace line
  // the observer added, and the transparency pilot compares the run with no observer byte for byte.
  require(BOUNDARIES);
  require(PERTURB);
  hooks.armed = true;
}
module.exports = { OBS };
