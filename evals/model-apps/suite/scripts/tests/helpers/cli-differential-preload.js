'use strict';
// Loaded with --require, FIRST, into a command the differential (cli-differential.js) records — the measured run and the set-up runs before
// it. It writes a tape: what the process asked of the world that the run's files and output do not show, one JSON line per event, to the
// file CLI_DIFFERENTIAL_TAPE names (opened here, at load, and written with the fs functions as they were before any other preload).
//
// IT OBSERVES, and makes four things deterministic. No listener is added to anything that can emit 'error' (a request with no error
// handler of its own must still crash the command as it does without the recorder), no header is added or changed, no request is delayed
// or reordered here (the fake service decides when it answers: cli-differential.js answerSequencer). Each observation wraps the call or the
// `emit` it observes and hands the call on unchanged, with the same receiver, arguments and answer. What it changes, so that two runs of a
// tree do the same: Math.random is seeded, crypto.randomBytes answers derived bytes, and Date reads a virtual clock (see below), which a
// child process the command starts gets too (its environment gains NODE_OPTIONS and CLI_DIFFERENTIAL_CLOCK_AT: cli-differential-clock.js), and a request
// times out when the scenario says so, never because the machine was slow (NO ANSWER below).
//
// What the tape holds, and why:
//   rand      every Math.random() draw. Math.random is replaced by a seeded generator (CLI_DIFFERENTIAL_SEED; mulberry32): the product's
//             retry waits add random jitter, and with the same seed both trees draw the same jitter, so a requested wait is compared
//             exactly instead of being blanked. A draw also names temporary files (`.toString(36).slice(2)`), so each value drawn is listed.
//             The seed is CLI_DIFFERENTIAL_SEED and this process's place among the processes that wrote the tape before it (the set-up
//             runs append to one tape, one after another), so two set-up runs do not draw the same values.
//   bytes     crypto.randomBytes() answers DETERMINISTIC bytes (block i of draw n is sha256 of `<seed>:bytes:<n>:<i>`), in its sync and
//             callback forms, so the hex and six-letter temporary names made of them are the same in every run of a commit and the recorder
//             replaces nothing for them: a 3- or 4-byte draw renders as 3–4 letters, which cannot be told from ordinary text ("GET",
//             "xml"), so it must not vary rather than be searched for. An extra draw in one tree shifts every later name, which shows as
//             a difference (fail-safe). The values are not secret here: the process talks only to the fake service. Each draw is listed.
//   uuid      every id crypto.randomUUID() (and the Web Crypto randomUUID) made: the recorder renames exactly these, and no other GUID.
//             They stay random: an id is 36 characters, which no ordinary text equals. With CLI_DIFFERENTIAL_FIXED_IDS=1 (a scenario with `fixedIds`)
//             they are DERIVED instead — id n is sha256 of `<seed>:uuid:<n>`, made a version-4 id — so that a value the command line computes
//             FROM an id it drew is the same in every run: a data fix's plan digest is over the plan, which holds the plan's id. They are
//             listed and renamed like any id.
//   wait      EVERY timer (setTimeout, setInterval, node:timers, node:timers/promises), whatever its delay and wherever it was armed —
//             inside another timer's callback too —, by the delay asked for, never by the time it took, in the order armed among the
//             requests, so the recorder ties each wait to the request dispatched after it. Only a timer armed from the harness's own
//             folder (memory-budget-preload.js samples the heap every 12 ms for as long as the run lasts) is left out, by the frame that
//             armed it.
//   clock     the virtual clock's time, each time it moves (THE RECORDER'S CLOCK below): the next process continues from the last one.
//   proc      on Linux, this process's start time in clock ticks, which an owner stamp holds: the recorder replaces exactly that value.
//   spawn     every child process started (ChildProcess.prototype.spawn, which spawn / execFile / exec / fork go through, and the
//             synchronous spawnSync / execFileSync / execSync), its file and arguments; `spawn-exit` its exit code or error.
//   request   every node:http / node:https request in the order the command made them (its dispatch order), with the requests of this
//             process still open at that moment; `sent` its raw header block and body bytes once ended; `response` the status;
//             `done` how it ended (the answer read to its end, an error and its code, closed early). Open lasts from creation until done.
//             `timeout` that it was told its socket was quiet for longer than the limit in force (NO ANSWER below).
//             `settled` that the process has done everything it does in reply (SETTLED below): the fake answers the next request then.
// Writes are synchronous, so the tape is whole even when the process exits abruptly.
const fs = require('node:fs');
const crypto = require('node:crypto');
const http = require('node:http');
const https = require('node:https');
const timers = require('node:timers');
const timersPromises = require('node:timers/promises');
const childProcess = require('node:child_process');
const { promisify } = require('node:util');
// A THREAD of the recorded process (the one that owns the Windows access helper's program: scripts/host/windows-access-helper-worker.js) loads this file too. It is the same process: it
// writes no `start` line — the tape has one per process — and the programs it starts are listed with the process's own, numbered apart (`t<thread>.<n>`).
const { isMainThread, threadId } = require('node:worker_threads');
// Marked before the clock module loads, so it is never taken for a child of a recorded process (cli-differential-clock.js).
if (process.env.CLI_DIFFERENTIAL_TAPE) globalThis[Symbol.for('cli-differential.recorder')] = true;
const clockModule = require('./cli-differential-clock.js');

const TAPE = process.env.CLI_DIFFERENTIAL_TAPE;
if (TAPE) {
  const writeSync = fs.writeSync;
  const fd = fs.openSync(TAPE, 'a');
  let writes = 0;
  const put = (event) => { writes += 1; writeSync(fd, `${JSON.stringify(event)}\n`); };
  // The first line says the preload loaded: a command that draws nothing, waits for nothing and sends nothing still has a tape.
  if (isMainThread) put({ e: 'start' });

  // This process's place among those that wrote the tape before it: each wrote one `start` line first.
  let place = 0;
  try { place = fs.readFileSync(TAPE, 'utf8').split('\n').filter((l) => l === '{"e":"start"}').length - 1; } catch { place = 0; }
  const seed = `${process.env.CLI_DIFFERENTIAL_SEED || 'cli-differential'}#${place}`;
  // Seeded Math.random: mulberry32 (a public-domain 32-bit generator), seeded by a hash of the seed.
  let state = crypto.createHash('sha256').update(seed).digest().readUInt32LE(0);
  Math.random = function random() {
    state = (state + 0x6D2B79F5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    const v = ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    put({ e: 'rand', v });
    return v;
  };

  const fixedIds = process.env.CLI_DIFFERENTIAL_FIXED_IDS === '1';
  let ids = 0;
  const derivedId = () => {
    ids += 1;
    const bytes = crypto.createHash('sha256').update(`${seed}:uuid:${ids}`).digest().subarray(0, 16);
    // A version-4 id: the version in the 7th byte's high half, the variant in the 9th byte's two high bits. https://www.rfc-editor.org/rfc/rfc9562#section-5.4
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = bytes.toString('hex');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  };
  const realUUID = crypto.randomUUID;
  crypto.randomUUID = function randomUUID(...args) {
    const v = fixedIds ? derivedId() : realUUID.apply(crypto, args);
    put({ e: 'uuid', v });
    return v;
  };
  const webProto = globalThis.crypto && Object.getPrototypeOf(globalThis.crypto);
  if (webProto && typeof webProto.randomUUID === 'function') {
    const realWebUUID = webProto.randomUUID;
    webProto.randomUUID = function randomUUID() {
      const v = fixedIds ? derivedId() : realWebUUID.call(this);
      put({ e: 'uuid', v });
      return v;
    };
  }
  // A size Node would refuse (not an integer, negative, too large) goes to the real function, which throws as it always does.
  // createHash draws nothing, so this cannot recurse.
  const realRandomBytes = crypto.randomBytes;
  let draws = 0;
  const deterministic = (size) => {
    draws += 1;
    const out = Buffer.alloc(size);
    for (let filled = 0, block = 0; filled < size; block += 1) filled += crypto.createHash('sha256').update(`${seed}:bytes:${draws}:${block}`).digest().copy(out, filled);
    return out;
  };
  crypto.randomBytes = function randomBytes(size, callback) {
    if (!Number.isSafeInteger(size) || size < 0 || size > 0x7fffffff) return realRandomBytes.call(crypto, size, callback);
    const bytes = deterministic(size);
    put({ e: 'bytes', hex: bytes.length <= 64 ? bytes.toString('hex') : `<${bytes.length} bytes>` });
    if (typeof callback !== 'function') return bytes;
    process.nextTick(callback, null, bytes);
    return undefined;
  };
  // Random bytes filled into an array the caller holds: a bundled uuid library (the cds maker SDK's) makes its version-4 ids from 16 of
  // them. `fill` lists each, so the recorder can rename the ids made of them.
  const noteFill = (data) => {
    if (data && ArrayBuffer.isView(data)) put({ e: 'fill', hex: Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('hex') });
  };
  if (webProto && typeof webProto.getRandomValues === 'function') {
    const realGetRandomValues = webProto.getRandomValues;
    webProto.getRandomValues = function getRandomValues(data) {
      const answer = realGetRandomValues.call(this, data);
      noteFill(data);
      return answer;
    };
  }
  const realRandomFillSync = crypto.randomFillSync;
  crypto.randomFillSync = function randomFillSync(data, ...rest) {
    const answer = realRandomFillSync.call(crypto, data, ...rest);
    noteFill(data);
    return answer;
  };

  // The frame that armed a timer is the first one outside this file, e.g. `    at sample (D:\…\helpers\memory-budget-preload.js:40:3)`
  // or `    at D:\…\helpers\memory-budget-preload.js:52:1`. One in the harness's own folder (this file's) is the harness's timer.
  const armedByHarness = () => {
    const held = {};
    Error.captureStackTrace(held, armedByHarness);
    const caller = held.stack.split('\n').slice(1).find((frame) => !frame.includes(__filename));
    return caller !== undefined && caller.includes(__dirname);
  };

  // THE RECORDER'S CLOCK. Date reads a virtual clock that starts at a fixed instant and moves only when one of the command's own waits
  // ends: a timer it armed fires (to the time it was armed plus the delay it asked), a promised timeout resolves, or a synchronous
  // Atomics.wait times out (by its timeout). So every time the command writes or prints is the same in every run of a tree, and is
  // compared exactly — a time shifted by one second, inside the run or not, is a difference. The instant is in the past (2025-01-01), so a
  // file's real modification time is always "in the future" of the command's clock: an age computed from one is negative, never stale.
  // Each process continues the clock of the processes before it (the set-up runs append to one tape, and the measured run is pointed at
  // the set-up tape by CLI_DIFFERENTIAL_CLOCK_FROM), so a record a set-up run stamped is a little older than the measured run's now, as
  // it is in a real sequence of commands. `{e:'clock', at}` lines carry it. Only Date is virtual: performance.now() and process.hrtime()
  // (elapsed times, which the recorder blanks by their named fields) are the machine's. A timer the harness armed, and this file's own,
  // move nothing. A child process the command starts gets a clock of its own that starts at this one's time at the spawn
  // (cli-differential-clock.js, added to the child's NODE_OPTIONS: `childEnv` below). Not modelled: Timeout.prototype.refresh()
  // (re-arming a timer in place).
  const { effective, installVirtualDate } = clockModule;
  const EPOCH = Date.UTC(2025, 0, 1);
  let clockAt = EPOCH;
  try {
    const before = [TAPE, ...String(process.env.CLI_DIFFERENTIAL_CLOCK_FROM || '').split(require('node:path').delimiter)].filter(Boolean);
    for (const file of before) {
      let text = '';
      try { text = fs.readFileSync(file, 'utf8'); } catch { continue; }
      for (const m of text.matchAll(/^\{"e":"clock","at":(\d+)\}$/gm)) clockAt = Math.max(clockAt, Number(m[1]) + (isMainThread ? 1 : 0));
    }
  } catch { clockAt = EPOCH; }
  // A THREAD is the same process at the same time, so it moves the tape's clock neither by starting nor by its own waits. Whether the process has one can be the machine's doing (the Windows
  // access helper's thread, by the account's name in an access list): a later command would otherwise read another time there, and so print another digest of a record that holds it.
  const advance = (to) => {
    if (!(to > clockAt)) return;
    clockAt = to;
    if (isMainThread) put({ e: 'clock', at: clockAt });
  };
  if (isMainThread) put({ e: 'clock', at: clockAt });
  // A scenario with `tickingClock` (CLI_DIFFERENTIAL_CLOCK_TICK=1) moves the clock by 1 ms at EVERY read, so how many times a command reads
  // the clock is in what it writes: a time it stamps a second record with is not the first's. Without it a command could read the clock once
  // more between two waits, and the frozen clock would hide it.
  const TICK = process.env.CLI_DIFFERENTIAL_CLOCK_TICK === '1';
  // Not counted: the Windows access helper's own time limits (scripts/host/windows-access-helper.js). Whether that program is started, and how often it is waited for, is the machine's doing
  // (the account's name in an access list), and those reads are compared with a limit, never written or printed.
  const readForALimit = () => {
    const held = {};
    Error.captureStackTrace(held, readForALimit);
    const caller = held.stack.split('\n').slice(1).find((frame) => !frame.includes(__filename) && !/cli-differential-clock\.js/.test(frame));
    return caller !== undefined && /[\\/]scripts[\\/]host[\\/]windows-access-helper\.js/.test(caller);
  };
  installVirtualDate(TICK ? () => { if (!readForALimit()) advance(clockAt + 1); return clockAt; } : () => clockAt);
  const realAtomicsWait = Atomics.wait;
  Atomics.wait = function wait(array, index, value, timeout) {
    const answer = realAtomicsWait.call(Atomics, array, index, value, timeout);
    if (answer === 'timed-out' && Number.isFinite(Number(timeout)) && Number(timeout) > 0) advance(clockAt + Number(timeout));
    return answer;
  };

  // The command's own timers that are still to fire and are short (100 ms or less): while one is pending the process is not quiet (see
  // `settled` below). A longer wait — a retry's back-off — is the command waiting, which is quiet.
  const SHORT_MS = 100;
  const shortTimers = new Set();
  const noteWait = (kind, ms) => {
    if (armedByHarness()) return false;
    // Kept as asked: Node runs a delay that is not a number of 1 or more after 1 ms, which is the product's choice to compare.
    const delay = Number(ms);
    put({ e: 'wait', kind, ms: Number.isFinite(delay) ? delay : String(ms) });
    return true;
  };
  const realPromiseTimeout = timersPromises.setTimeout;
  const promiseTimeout = function setTimeout(ms, ...rest) {
    if (!noteWait('timeout', ms)) return realPromiseTimeout.call(this, ms, ...rest);
    const armedAt = clockAt;
    const token = {};
    if (effective(ms) <= SHORT_MS) shortTimers.add(token);
    return realPromiseTimeout.call(this, ms, ...rest).then(
      (value) => { shortTimers.delete(token); advance(armedAt + effective(ms)); return value; },
      (error) => { shortTimers.delete(token); throw error; },
    );
  };
  const realPromiseInterval = timersPromises.setInterval;
  timersPromises.setTimeout = promiseTimeout;
  // A promised interval is taped but moves no clock (the command has none: scripts/ never uses one).
  timersPromises.setInterval = function setInterval(ms, ...rest) { noteWait('interval', ms); return realPromiseInterval.call(this, ms, ...rest); };
  const realTimeout = globalThis.setTimeout;
  const realInterval = globalThis.setInterval;
  const realClearTimeout = globalThis.clearTimeout;
  const realClearInterval = globalThis.clearInterval;
  const wrappedTimeout = function setTimeout(callback, ms, ...rest) {
    if (!noteWait('timeout', ms) || typeof callback !== 'function') return realTimeout.call(this, callback, ms, ...rest);
    const armedAt = clockAt;
    let timer = null;
    timer = realTimeout.call(this, function fired(...args) {
      shortTimers.delete(timer);
      advance(armedAt + effective(ms));
      return callback.apply(this, args);
    }, ms, ...rest);
    if (effective(ms) <= SHORT_MS) shortTimers.add(timer);
    return timer;
  };
  const wrappedInterval = function setInterval(callback, ms, ...rest) {
    if (!noteWait('interval', ms) || typeof callback !== 'function') return realInterval.call(this, callback, ms, ...rest);
    const armedAt = clockAt;
    let fires = 0;
    let timer = null;
    timer = realInterval.call(this, function fired(...args) {
      fires += 1;
      advance(armedAt + fires * effective(ms));
      return callback.apply(this, args);
    }, ms, ...rest);
    if (effective(ms) <= SHORT_MS) shortTimers.add(timer);
    return timer;
  };
  const wrappedClear = (real) => function clear(timer) {
    shortTimers.delete(timer);
    return real.call(this, timer);
  };
  // util.promisify(setTimeout) answers the function this symbol names (node:timers/promises): kept, through the wrapped one.
  wrappedTimeout[promisify.custom] = promiseTimeout;
  globalThis.setTimeout = wrappedTimeout;
  globalThis.setInterval = wrappedInterval;
  globalThis.clearTimeout = wrappedClear(realClearTimeout);
  globalThis.clearInterval = wrappedClear(realClearInterval);
  timers.setTimeout = wrappedTimeout;
  timers.setInterval = wrappedInterval;
  timers.clearTimeout = globalThis.clearTimeout;
  timers.clearInterval = globalThis.clearInterval;

  // On Linux an owner stamp names this process by its start time in clock ticks (/proc/self/stat field 22; scripts/host/process-owner.js):
  // `proc` lists it, so the recorder replaces exactly this process's ticks. The command (field 2) is in parentheses and may hold spaces,
  // so the fields are counted after its closing one: `4242 (node) S 1 … <starttime> …` → field 22 is the 20th after `)`.
  if (process.platform === 'linux') {
    try {
      const stat = fs.readFileSync('/proc/self/stat', 'utf8');
      const ticks = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19];
      if (/^\d+$/.test(ticks)) put({ e: 'proc', ticks });
    } catch { /* no /proc: nothing to list */ }
  }
  // A child's environment with the recorder's clock added (cli-differential-clock.js): NODE_OPTIONS gains `--require "<clock file>"`
  // (kept after what the command set; a Node child honours it, any other ignores it) and CLI_DIFFERENTIAL_CLOCK_AT is this clock's time.
  // On Windows a variable's name is matched without regard to case, as the system does, so an existing `Node_Options` is extended.
  const CLOCK_FILE = require.resolve('./cli-differential-clock.js');
  const withClock = (pairs) => {
    const isOptions = (k) => (process.platform === 'win32' ? k.toUpperCase() === 'NODE_OPTIONS' : k === 'NODE_OPTIONS');
    const nodeOptions = pairs.find(([k]) => isOptions(k));
    const required = `--require ${JSON.stringify(CLOCK_FILE)}`;
    const rest = pairs.filter(([k]) => !isOptions(k) && k !== 'CLI_DIFFERENTIAL_CLOCK_AT');
    return [...rest, ['NODE_OPTIONS', nodeOptions && nodeOptions[1] ? `${nodeOptions[1]} ${required}` : required], ['CLI_DIFFERENTIAL_CLOCK_AT', String(clockAt)]];
  };
  // ChildProcess.prototype.spawn gets the environment as `envPairs` (`NAME=value` strings, made by child_process.spawn).
  const childEnvPairs = (envPairs) => withClock(envPairs.map((p) => { const i = p.indexOf('='); return [p.slice(0, i), p.slice(i + 1)]; })).map(([k, v]) => `${k}=${v}`);
  // spawnSync / execFileSync (file, args?, options?) and execSync (command, options?): the options object, copied, with its env (or this
  // process's) extended. The caller's object is not changed.
  const childSyncArgs = (args) => {
    const out = args.slice();
    let i = out.findIndex((a, k) => k > 0 && a !== null && typeof a === 'object' && !Array.isArray(a));
    if (i < 0) i = Array.isArray(out[1]) ? 2 : 1;
    while (out.length < i) out.push(undefined);
    const options = out[i] || {};
    out[i] = { ...options, env: Object.fromEntries(withClock(Object.entries(options.env || process.env))) };
    return out;
  };
  let spawned = 0;
  // Children the command still waits for (see `settled`): one counts from its start until 'close' or 'error', or until the command lets
  // it go with unref() — a detached child (the telemetry dispatcher) outlives the command and is not waited for.
  let openSpawns = 0;
  const realSpawn = childProcess.ChildProcess.prototype.spawn;
  childProcess.ChildProcess.prototype.spawn = function spawn(options) {
    spawned += 1;
    const n = isMainThread ? spawned : `t${threadId}.${spawned}`;
    put({ e: 'spawn', n, file: options && options.file, args: options && options.args });
    let counted = true;
    openSpawns += 1;
    const release = () => { if (counted) { counted = false; openSpawns -= 1; } };
    const realEmit = this.emit;
    this.emit = function emit(event, ...args) {
      if (event === 'exit') put({ e: 'spawn-exit', n, code: args[0], signal: args[1] });
      else if (event === 'error') put({ e: 'spawn-exit', n, error: (args[0] && args[0].code) || 'error' });
      if (event === 'close' || event === 'error') release();
      return realEmit.call(this, event, ...args);
    };
    const realUnref = this.unref;
    this.unref = function unref(...args) { release(); return realUnref.apply(this, args); };
    // No envPairs means an empty environment (a direct ChildProcess#spawn): kept as it is.
    const withChildClock = options && typeof options === 'object' && Array.isArray(options.envPairs) ? { ...options, envPairs: childEnvPairs(options.envPairs) } : options;
    try { return realSpawn.call(this, withChildClock); } catch (error) { release(); throw error; }
  };
  for (const name of ['spawnSync', 'execFileSync', 'execSync']) {
    const real = childProcess[name];
    childProcess[name] = function syncSpawn(...args) {
      spawned += 1;
      const n = spawned;
      put({ e: 'spawn', n, sync: name, file: args[0], args: Array.isArray(args[1]) ? args[1] : [] });
      let answer;
      try {
        answer = real.apply(this, childSyncArgs(args));
      } catch (error) {
        put({ e: 'spawn-exit', n, code: error.status === undefined ? null : error.status, signal: error.signal || null, error: error.code || null });
        throw error;
      }
      if (name === 'spawnSync') put({ e: 'spawn-exit', n, code: answer.status, signal: answer.signal, error: (answer.error && answer.error.code) || null });
      else put({ e: 'spawn-exit', n, code: 0, signal: null, error: null });
      return answer;
    };
  }

  // SETTLED. The recorder's fake answers the requests one at a time, in dispatch order (cli-differential.js answerSequencer), and answers
  // the next only once the process has done all it does in reply to the last: `{e:'settled', n}` says so for request n. After `done` n,
  // the process is checked every turn of its event loop (an immediate, then a 1 ms timer of the machine's, neither keeping it alive);
  // it is quiet when, since the last check, it wrote nothing to the tape (no request, wait, draw or spawn), no child it waits for is
  // running, no short timer of its own is pending, and no I/O is in flight (process.getActiveResourcesInfo() lists only the handles
  // an idle process holds: sockets, pipes, terminals, timers, immediates, signal and file watchers). Three quiet checks in a row and
  // every request done since is settled. https://nodejs.org/api/process.html#processgetactiveresourcesinfo
  const IDLE_RESOURCES = new Set(['TCPSocketWrap', 'TCPServerWrap', 'TLSWrap', 'PipeWrap', 'TTYWrap', 'Timeout', 'Immediate', 'SignalWrap', 'FSEventWrap', 'StatWatcher']);
  const toSettle = [];
  let checking = false;
  const settleAfter = (n) => {
    toSettle.push(n);
    if (checking) return;
    checking = true;
    let quiet = 0;
    let seen = -1;
    const check = () => {
      const busy = writes !== seen || openSpawns > 0 || shortTimers.size > 0
        || (typeof process.getActiveResourcesInfo === 'function' && process.getActiveResourcesInfo().some((r) => !IDLE_RESOURCES.has(r)));
      seen = writes;
      quiet = busy ? 0 : quiet + 1;
      if (quiet >= 3) {
        checking = false;
        for (const m of toSettle.splice(0)) put({ e: 'settled', n: m });
        return;
      }
      const immediate = setImmediate(() => { const t = realTimeout(check, 1); if (t && t.unref) t.unref(); });
      if (immediate && immediate.unref) immediate.unref();
    };
    check();
  };

  // NO ANSWER. A socket's inactivity limit (the request's `timeout`, its setTimeout, or else the agent's: Node's global agent gives every socket 5 s) runs on the machine's clock, so on a slow one it ran out while the
  // fake was still to answer, in one run and not in the next. While a request holds the socket its timer therefore says nothing. What runs the limit out is the scenario: a fault with `{ silent: true }` is never
  // answered, and the fake (memory-budget.js startService) says that with an informational response, which an HTTP client hands to nobody who did not ask for it:
  //   HTTP/1.1 102 Processing\r\nx-recorder: silent\r\n\r\n
  // The limit in force then runs out at once, whatever its length, and the recorder's clock moves by it. With no limit nothing happens, as a command without one would wait for good.
  // https://nodejs.org/api/http.html#httprequesturl-options-callback (timeout), https://nodejs.org/api/net.html#socketsettimeouttimeout-callback, https://nodejs.org/api/http.html#event-information
  const ranOut = new WeakSet();
  const quietTimers = new WeakSet();
  const holdLimit = (socket) => {
    if (!socket || quietTimers.has(socket)) return;
    quietTimers.add(socket);
    const socketEmit = socket.emit;
    // An idle socket of the agent's pool has no request (`_httpMessage`), and its timer closes it as ever.
    socket.emit = function emit(event, ...args) { return event === 'timeout' && this._httpMessage && !ranOut.has(this) ? false : socketEmit.call(this, event, ...args); };
  };
  const runOut = (socket) => {
    if (!socket || !(socket.timeout > 0)) return;
    advance(clockAt + socket.timeout);
    ranOut.add(socket);
    try { socket.emit('timeout'); } finally { ranOut.delete(socket); }
  };

  let requested = 0;  const open = new Set();
  const asBuffer = (chunk, encoding) => {
    if (chunk === undefined || chunk === null || typeof chunk === 'function') return null;
    if (typeof chunk === 'string') return Buffer.from(chunk, typeof encoding === 'string' ? encoding : 'utf8');
    if (ArrayBuffer.isView(chunk)) return Buffer.from(Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength));
    return null;
  };
  function observe(req, scheme) {
    requested += 1;
    const n = requested;
    put({ e: 'request', n, open: [...open], scheme, method: req.method, host: req.host, path: req.path });
    open.add(n);
    const done = (how, extra = {}) => {
      if (!open.has(n)) return;
      open.delete(n);
      put({ e: 'done', n, how, ...extra });
      settleAfter(n);
    };
    const chunks = [];
    let sent = false;
    const realWrite = req.write;
    req.write = function write(chunk, encoding) {
      const bytes = asBuffer(chunk, encoding);
      if (bytes) chunks.push(bytes);
      return realWrite.apply(this, arguments);
    };
    const realEnd = req.end;
    req.end = function end(chunk, encoding) {
      const bytes = asBuffer(chunk, encoding);
      if (bytes) chunks.push(bytes);
      const answer = realEnd.apply(this, arguments);
      if (!sent) {
        sent = true;
        // `_header` is the block Node wrote on the wire, `GET /path HTTP/1.1\r\nName: value\r\n…\r\n\r\n`, set by end() at the latest.
        put({ e: 'sent', n, header: typeof this._header === 'string' ? this._header : null, body: Buffer.concat(chunks).toString('base64') });
      }
      return answer;
    };
    const realEmit = req.emit;
    req.emit = function emit(event, ...args) {
      if (event === 'information' && args[0] && args[0].headers && args[0].headers['x-recorder'] === 'silent') { runOut(this.socket); return true; }
      if (event === 'socket') holdLimit(args[0]);
      if (event === 'response') {
        const res = args[0];
        put({ e: 'response', n, status: res.statusCode });
        const resEmit = res.emit;
        res.emit = function emitResponse(resEvent, ...resArgs) {
          if (resEvent === 'end') done('end');
          else if (resEvent === 'aborted') done('aborted');
          else if (resEvent === 'error') done('error', { code: (resArgs[0] && resArgs[0].code) || 'error' });
          else if (resEvent === 'close') done('closed');
          return resEmit.call(this, resEvent, ...resArgs);
        };
      } else if (event === 'error') done('error', { code: (args[0] && args[0].code) || 'error' });
      else if (event === 'timeout') put({ e: 'timeout', n });
      else if (event === 'close' && !this.res) done('closed');
      return realEmit.call(this, event, ...args);
    };
  }
  for (const [mod, scheme] of [[http, 'http'], [https, 'https']]) {
    const realRequest = mod.request;
    mod.request = function request(...args) {
      const req = realRequest.apply(this, args);
      observe(req, scheme);
      return req;
    };
    // get() calls the module's own request function, not the export: it is made again through the wrapped one, as Node makes it.
    mod.get = function get(...args) {
      const req = mod.request(...args);
      req.end();
      return req;
    };
  }
}
