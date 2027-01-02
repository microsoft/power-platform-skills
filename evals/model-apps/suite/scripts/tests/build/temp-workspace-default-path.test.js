'use strict'; // @test area=build layer=unit kind=golden
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// The DEFAULT path of host/temp-workspace.js — what every production caller reaches: no options, `{ mkdtempSync }` (undefined in production) or
// `{ lent: true }` — pinned as the module behaved before strict allocation was added to it. Strict allocation and its sweep of what a strict maker leaves
// are opt-in and reached by no production caller; this test is what shows that adding them changed nothing a caller of the default path can observe.
//
// Fifteen scenarios run against a REAL file system (each in its own temporary folder) through one recording `fs` and the same deterministic owner,
// clock, pause, warning and Windows access-list seams. Eight are the default path's own; seven are what a default sweep meets that strict allocation
// taught the strict sweep to take or changed the handling of — a folder holding only its staged record, a stray staged copy beside one, both at once,
// the interrupted removals (an empty folder, one that will not go, one that is gone) and the one sweep per process — each of which a default sweep must
// handle exactly as before. Windows is modeled (`uid: null`: holds, transient refusals, the access-list seams) on every
// platform, because it is the platform with the most steps. What is compared, step by step: every `fs` call in order with its arguments and its
// outcome, the pauses, the warnings, the returns and exceptions of the module's functions, and a snapshot of the folder after each step. This models,
// not measures, the system's own retries and the end of a process (the `exit` listener is captured and called).
//
// The record is the golden `temp-workspace-default-path.json`. The old module is run through the same scenarios and must produce the golden too.
// That comparison is skipped if the pinned commit is not in this clone. Regenerate with UPDATE_GOLDENS=1 only for an intended change of the
// default path, and say why in the commit.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const { test } = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const { assertGolden, GOLDEN_DIR, UPDATE } = require('../helpers/golden.js');

const LIB = path.join(PLUGIN_ROOT, 'scripts', 'host', 'temp-workspace.js');
// The last commit whose temp-workspace.js had no strict allocation.
const BASE = '3f81a92aff12072e25bb670f2ffc2cfc3f142e25';
const GOLDEN = 'temp-workspace-default-path.json';
const { PARENT_NAME } = require('../../../../../../plugins/model-apps/scripts/host/temp-workspace.js');
const PID = 4242;
const DEAD = 999;
const OWNER = { pid: PID, hostname: () => 'host-a', platform: 'win32', now: () => 1700000000000, probe: (pid) => (pid === PID ? 'alive' : 'gone') };

// A fresh instance of the module from its text, resolving its own requires from lib/: its state (the workspaces it will remove at exit, the folders it
// prunes, its sweep and its access-list verdicts) is per instance, so neither version nor scenario sees another's.
function instance(text) {
  const m = new Module(LIB, module);
  m.filename = LIB;
  m.paths = Module._nodeModulePaths(path.dirname(LIB));
  m._compile(text, LIB);
  return m.exports;
}

function baseText() {
  const options = { cwd: SORTED_TESTS_DIR, encoding: 'utf8' };
  const presenceOptions = { ...options, env: { ...process.env, GIT_NO_LAZY_FETCH: '1', LC_ALL: 'C' } };
  const commit = `${BASE}^{commit}`;
  const found = spawnSync('git', ['cat-file', '-e', commit], presenceOptions);
  assert.ifError(found.error);
  let probeStderr = '';
  if (found.status !== null && found.status !== 0 && !found.signal) {
    // Peeling can fail even for a present object. Require Git to report "<sha> missing" for the raw ID before skipping.
    const probe = spawnSync('git', ['cat-file', '--batch-check'], { ...presenceOptions, input: `${BASE}\n` });
    assert.ifError(probe.error);
    probeStderr = probe.stderr;
    // A damaged object store can report "missing" for an object that should be there:
    //   error: object directory … does not exist; check .git/objects/info/alternates
    // Fail on that error, but do not let a warning turn confirmed absence into a failure:
    //   warning: lazy fetching disabled; some objects may not be available
    if (probe.status === 0 && probe.stdout.trim() === `${BASE} missing` && !/^(?:error|fatal):/m.test(probeStderr)) return null;
  }
  const signal = found.signal ? ` (signal ${found.signal})` : '';
  const probeDetails = probeStderr ? `\nGit object probe: ${probeStderr}` : '';
  assert.strictEqual(found.status, 0, `Could not read pinned commit ${BASE}${signal}: ${found.stderr}${probeDetails}`);

  const blob = spawnSync('git', ['cat-file', 'blob', `${BASE}:plugins/model-apps/scripts/lib/temp-workspace.js`], options);
  assert.ifError(blob.error);
  assert.strictEqual(blob.status, 0, `Could not read the historical temp-workspace.js blob at ${BASE}: ${blob.stderr}`);
  return blob.stdout;
}

// Paths become `<tmp>/…`, and the parts the module draws at random are masked: writeWhole's staged name (`<file>.<pid>.<random>.tmp`) and a hold's last six hex digits.
function normalizer(root) {
  const roots = [...new Set([root, fs.realpathSync.native(root)])].sort((a, b) => b.length - a.length);
  return (text) => {
    let s = String(text);
    for (const r of roots) s = s.split(r).join('<tmp>');
    return s.replace(/\\/g, '/').replace(/\.\d+\.[a-z0-9]*\.tmp\b/g, '.<pid>.<random>.tmp').replace(/(\.hold-[0-9a-f]{8}-\d+-)[0-9a-f]{6}/g, '$1<random>');
  };
}

const deep = (norm, value) => (typeof value === 'string' ? norm(value) : Array.isArray(value) ? value.map((v) => deep(norm, v))
  : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, deep(norm, v)])) : value);

// The real `fs`, every call recorded: `name(args) -> result` or `name(args) ! CODE`. A fault is `{ op, when(args), code, times }` (times -1: always).
// mkdtempSync gives sequential names (`000001`, …), so the names, and everything that follows from them, are the same on every run.
function recordingFs(norm, log, faults) {
  const show = (value) => {
    if (typeof value === 'string') return JSON.stringify(norm(value));
    if (Buffer.isBuffer(value)) return `<${value.length} bytes>`;
    if (typeof value === 'number') return 'fd';
    if (value && typeof value === 'object') return JSON.stringify(Object.fromEntries(Object.keys(value).sort().filter((k) => typeof value[k] !== 'function').map((k) => [k, value[k]])));
    return String(value);
  };
  const outcome = (name, value) => {
    if (name === 'readdirSync') return JSON.stringify(value.map((e) => norm(typeof e === 'string' ? e : `${e.name}${e.isDirectory() ? '/' : ''}`)).sort());
    if (name === 'lstatSync' || name === 'statSync') return value.isDirectory() ? 'folder' : value.isFile() ? 'file' : 'other';
    if (typeof value === 'string') return JSON.stringify(norm(value));
    return value === undefined ? 'ok' : typeof value === 'number' ? 'fd' : typeof value;
  };
  const wrap = (name, impl) => (...args) => {
    const call = `${name}(${args.map(show).join(', ')})`;
    const fault = faults.find((f) => f.op === name && f.times !== 0 && f.when(args.map((a) => (typeof a === 'string' ? norm(a) : a))));
    if (fault) {
      if (fault.times > 0) fault.times -= 1;
      log.push(`${call} ! ${fault.code}`);
      throw Object.assign(new Error(`${fault.code}: injected, ${name} '${args[0]}'`), { code: fault.code });
    }
    try {
      const value = impl(...args);
      log.push(`${call} -> ${outcome(name, value)}`);
      return value;
    } catch (e) {
      log.push(`${call} ! ${e && e.code}`);
      throw e;
    }
  };
  const out = {};
  for (const key of Object.keys(fs)) out[key] = typeof fs[key] === 'function' && key.endsWith('Sync') ? wrap(key, fs[key].bind(fs)) : fs[key];
  out.realpathSync = wrap('realpathSync', fs.realpathSync.native);
  out.realpathSync.native = out.realpathSync;
  let made = 0;
  out.mkdtempSync = wrap('mkdtempSync', (start) => {
    made += 1;
    const dir = `${start}${String(made).padStart(6, '0')}`;
    fs.mkdirSync(dir, { mode: 0o700 });
    return dir;
  });
  return out;
}

function snapshot(root, norm) {
  const lines = [];
  const walk = (dir) => {
    for (const name of fs.readdirSync(dir).sort()) {
      const full = path.join(dir, name);
      const st = fs.lstatSync(full);
      if (st.isDirectory()) {
        lines.push(`${norm(full)}/`);
        walk(full);
      } else {
        lines.push(`${norm(full)} = ${st.size <= 512 ? JSON.stringify(norm(fs.readFileSync(full, 'utf8'))) : `<${st.size} bytes>`}`);
      }
    }
  };
  walk(root);
  return lines;
}

// One scenario: `steps` is a list of [label, (tw, deps, at) => value]. Each step's return (or exception), the calls it made and the folder after it are recorded.
function run(text, steps, { faults = [] } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tw-default-'));
  const norm = normalizer(root);
  const log = [];
  const exits = [];
  const realOnce = process.once;
  process.once = function once(event, listener) {
    if (event === 'exit') { exits.push(listener); return process; }
    return realOnce.call(this, event, listener);
  };
  try {
    const tw = instance(text);
    const recorded = recordingFs(norm, log, faults.map((f) => ({ times: -1, ...f })));
    const deps = {
      fs: recorded,
      os: { tmpdir: () => root },
      uid: null,
      owner: OWNER,
      pause: (ms) => log.push(`pause(${ms})`),
      warn: (message) => log.push(`warn(${JSON.stringify(norm(message))})`),
      folderPrivacy: (dir) => { log.push(`folderPrivacy(${JSON.stringify(norm(dir))})`); return { ok: true }; },
      folderProtect: (dir) => { log.push(`folderProtect(${JSON.stringify(norm(dir))})`); return { ok: true }; },
    };
    const at = (...parts) => path.join(root, ...parts);
    const exit = () => { for (const listener of exits.splice(0)) listener(); return 'exited'; };
    const trace = [];
    for (const [label, step] of steps) {
      log.length = 0;
      let answer;
      try {
        const value = step(tw, deps, at, exit);
        answer = `-> ${value === undefined ? 'undefined' : JSON.stringify(deep(norm, value))}`;
      } catch (e) {
        answer = `throws ${e && e.code} ${JSON.stringify(norm(e && e.message))}`;
      }
      trace.push(`== ${label} ${answer}`, ...log.map((line) => `  ${line}`), ...snapshot(root, norm).map((line) => `  | ${line}`));
    }
    return trace;
  } finally {
    process.once = realOnce;
    fs.rmSync(root, { recursive: true, force: true });
  }
}

const make = (options) => (tw, deps) => tw.makeTempWorkspace('genpage-', { ...deps, ...options });
const lastMade = (at, tw, n = 1) => at(PARENT_NAME, `genpage-${PID}-${String(n).padStart(6, '0')}`);
const write = (n = 1) => (tw, deps, at) => fs.writeFileSync(path.join(lastMade(at, tw, n), 'page.tsx'), 'export {};');
// A caller removes its workspace as every production caller does: sdkWorkspace's cleanup (the plain recursive `rmSync`).
const remove = (n = 1) => (tw, deps, at) => tw.sdkWorkspace(lastMade(at, tw, n), { rmSync: deps.fs.rmSync }).cleanup();

const SCENARIOS = {
  'normal allocation, use and removal': { steps: [['make', make()], ['write', write()], ['remove', remove()], ['exit', (tw, d, a, exit) => exit()]] },
  'the preferred folder is refused': {
    faults: [{ op: 'mkdirSync', when: ([p]) => p === `<tmp>/${PARENT_NAME}`, code: 'EPERM' }],
    steps: [['make (six attempts, then the plain temp folder)', make()], ['make again (not asked again)', make()], ['exit', (tw, d, a, exit) => exit()]],
  },
  'a busy removal, asked again by the caller': {
    faults: [{ op: 'rmSync', when: ([p]) => p.endsWith(`/genpage-${PID}-000001`), code: 'EBUSY', times: 2 }],
    steps: [['make', make()], ['write', write()], ['remove (busy)', remove()], ['remove (busy)', remove()], ['remove', remove()], ['exit', (tw, d, a, exit) => exit()]],
  },
  'a leftover of a previous run': {
    steps: [
      ['plant', (tw, deps, at) => {
        const dir = at(PARENT_NAME, `genpage-${DEAD}-AbC123`);
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, 'page.tsx'), 'export {};');
        fs.writeFileSync(path.join(dir, tw.OWNER_FILE), JSON.stringify({ v: 1, pid: DEAD, at: 1600000000000, host: 'host-a', platform: 'win32' }));
      }],
      ['make (sweeps it)', make()], ['remove', remove()], ['exit', (tw, d, a, exit) => exit()],
    ],
  },
  'two allocations': { steps: [['make', make()], ['make with the mkdtempSync seam unset', make({ mkdtempSync: undefined })], ['remove the first', remove(1)], ['remove the second', remove(2)], ['exit', (tw, d, a, exit) => exit()]] },
  'the end of the process': { steps: [['make', make()], ['write', write()], ['make', make()], ['exit', (tw, d, a, exit) => exit()], ['prune again', (tw) => tw.pruneWorkspaceParents()]] },
  'the end of the process, busy': {
    faults: [{ op: 'rmSync', when: ([p]) => p.endsWith('/page.tsx'), code: 'EBUSY' }],
    steps: [['make', make()], ['write', write()], ['exit', (tw, d, a, exit) => exit()]],
  },
  'a lent workspace': {
    steps: [['make lent', make({ lent: true })], ['write', write()], ['exit (keeps it)', (tw, d, a, exit) => exit()], ['remove', remove()], ['prune', (tw) => tw.pruneWorkspaceParents()]],
  },
  // What a default sweep meets of a strict maker's: each shape its sweep is taught to take, and the removals in progress it already finished. A default sweep
  // must leave each of the first as the module before strict allocation did, and finish each of the second as it did.
  'a strict maker\'s staged files before a default sweep': {
    steps: [['plant both staged shapes', (tw, deps, at) => { plantStagedRecord(tw, at); plantStrayStaging(tw, at); }], ['make (sweeps; both kept)', make()], ['remove', remove()], ['exit', (tw, d, a, exit) => exit()]],
  },
  'a folder holding only its staged record, its record beside it': {
    steps: [['plant', (tw, deps, at) => plantStagedRecord(tw, at)], ['make (sweeps; kept)', make()], ['remove', remove()], ['exit', (tw, d, a, exit) => exit()]],
  },
  'a staged copy of the file beside a folder, alone': {
    steps: [['plant', (tw, deps, at) => plantStrayStaging(tw, at)], ['make (sweeps; kept)', make()], ['remove', remove()], ['exit', (tw, d, a, exit) => exit()]],
  },
  'an interrupted removal: the empty folder and its record beside it': {
    steps: [['plant', (tw, deps, at) => plantInterrupted(tw, at)], ['make (sweeps; finished)', make()], ['remove', remove()], ['exit', (tw, d, a, exit) => exit()]],
  },
  'an interrupted removal whose folder will not go': {
    faults: [{ op: 'rmdirSync', when: ([p]) => p.endsWith(`/genpage-${DEAD}-AbC123`), code: 'EBUSY' }],
    steps: [['plant', (tw, deps, at) => plantInterrupted(tw, at)], ['make (sweeps; reported, record kept)', make()], ['remove', remove()], ['exit', (tw, d, a, exit) => exit()]],
  },
  'an interrupted removal whose folder is gone': {
    steps: [['plant', (tw, deps, at) => plantInterrupted(tw, at, { folder: false })], ['make (sweeps; the record goes)', make()], ['remove', remove()], ['exit', (tw, d, a, exit) => exit()]],
  },
  'one sweep per process': {
    steps: [['make', make()], ['plant a leftover after it', (tw, deps, at) => plantLeftover(tw, at, 'Late00')], ['make again (no second sweep)', make()], ['remove the first', remove(1)], ['remove the second', remove(2)], ['exit', (tw, d, a, exit) => exit()]],
  },
};

const DEAD_STAMP = JSON.stringify({ v: 1, pid: DEAD, at: 1600000000000, host: 'host-a', platform: 'win32' });
function plantLeftover(tw, at, suffix) {
  const dir = at(PARENT_NAME, `genpage-${DEAD}-${suffix}`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'page.tsx'), 'export {};');
  fs.writeFileSync(path.join(dir, tw.OWNER_FILE), DEAD_STAMP);
}
// A removal in progress (`<name>.removing` beside the folder, the folder's record moved there): with the folder empty, or gone.
function plantInterrupted(tw, at, { folder = true } = {}) {
  fs.mkdirSync(at(PARENT_NAME), { recursive: true });
  if (folder) fs.mkdirSync(at(PARENT_NAME, `genpage-${DEAD}-AbC123`));
  fs.writeFileSync(at(PARENT_NAME, `genpage-${DEAD}-AbC123${tw.REMOVING_SUFFIX}`), DEAD_STAMP);
}
// A strict maker killed inside the write of the folder's own record: the folder holds only that record's staged copy, with the file beside it.
function plantStagedRecord(tw, at) {
  plantInterrupted(tw, at);
  fs.writeFileSync(at(PARENT_NAME, `genpage-${DEAD}-AbC123`, `${tw.OWNER_FILE}.${DEAD}.k3j4.tmp`), '{"pid":');
}
// A strict maker killed inside the write of the file beside the folder: only that write's staged copy, no folder.
function plantStrayStaging(tw, at) {
  fs.mkdirSync(at(PARENT_NAME), { recursive: true });
  fs.writeFileSync(at(PARENT_NAME, `genpage-${DEAD}-XyZ789${tw.REMOVING_SUFFIX}.${DEAD}.k3j4.tmp`), '{"pid":');
}

function traces(text) {
  const out = {};
  for (const [name, { steps, faults }] of Object.entries(SCENARIOS)) out[name] = run(text, steps, { faults });
  return `${JSON.stringify(out, null, 1)}\n`;
}

// What each scenario must show, so that a recording that silently stopped reaching its subject (a fault that matches nothing) cannot pass: [pattern, how many lines].
const WITNESSES = {
  'normal allocation, use and removal': [/^ {2}\| .*genpage-4242-000001\/page\.tsx/, 1],
  'the preferred folder is refused': [/mkdirSync\(.* ! EPERM$/, 6],
  'a busy removal, asked again by the caller': [/^== remove \(busy\) throws EBUSY/, 2],
  'a leftover of a previous run': [/^ {2}warn\(.*genpage-999-AbC123/, 1],
  'two allocations': [/^== make.*genpage-4242-00000[12]/, 2],
  'the end of the process': [/^== prune again/, 1],
  'the end of the process, busy': [/page\.tsx.* ! EBUSY$/, 1],
  'a lent workspace': [/\\?"lent\\?":true/, 1],
  'a strict maker\'s staged files before a default sweep': [/^ {2}\| .*(genpage-999-AbC123\/\.owner\.json|genpage-999-XyZ789\.removing)\.<pid>\.<random>\.tmp/, 8],
  'a folder holding only its staged record, its record beside it': [/^ {2}\| .*genpage-999-AbC123\/\.owner\.json\.<pid>\.<random>\.tmp/, 4],
  'a staged copy of the file beside a folder, alone': [/^ {2}\| .*genpage-999-XyZ789\.removing\.<pid>\.<random>\.tmp/, 4],
  'an interrupted removal: the empty folder and its record beside it': [/rmdirSync\(".*genpage-999-AbC123"\) -> ok$/, 1],
  'an interrupted removal whose folder will not go': [/rmdirSync\(".*genpage-999-AbC123"\) ! EBUSY$/, 1],
  'an interrupted removal whose folder is gone': [/rmSync\(".*genpage-999-AbC123\.removing"/, 1],
  'one sweep per process': [/^ {2}\| .*genpage-999-Late00\/page\.tsx/, 4],
};

test('the default path of temp-workspace.js is the one the golden records', () => {
  const current = traces(fs.readFileSync(LIB, 'utf8'));
  for (const [name, lines] of Object.entries(JSON.parse(current))) {
    const [pattern, count] = WITNESSES[name];
    assert.ok(lines.filter((l) => pattern.test(l)).length >= count, `${name}: fewer than ${count} lines match ${pattern}`);
  }
  assertGolden(GOLDEN, current);
});

test('the golden is what temp-workspace.js did before strict allocation', (t) => {
  if (UPDATE) return t.skip('UPDATE_GOLDENS=1: the golden is being written by the test above');
  const text = baseText();
  if (text === null) return t.skip(`pinned commit ${BASE.slice(0, 8)} is not in this clone: the golden alone pins the default path here`);
  assert.strictEqual(traces(text), fs.readFileSync(path.join(GOLDEN_DIR, GOLDEN), 'utf8').replace(/\r\n/g, '\n'));
});
