'use strict';
// Who left it: a ledger of the processes a batch of test files starts and of the writes they make outside their own temporary
// folders, and a driver that runs the batch, reads the ledger and names each leftover by test file and test.
//
// WHY. A full run of the suite has left node processes running after it ended, an empty `.maker-workspace` in the plugin folder,
// and folders in a home it should not have touched. Nothing about such a leftover says which test made it: a process outlives the
// file that started it, and a folder carries no name. This file records, in every node process of the batch, each child process
// with its id, its parent's id, the test file and the test that started it, so a leftover can be traced back by process id.
//
// As the driver (run from evals/model-apps/suite; never the whole suite — a batch of at most MAX_FILES files):
//   node scripts/tests/helpers/child-ledger-preload.js <test file> [<test file> ...]
// It runs the batch through scripts/run-tests.js runPluginSuite (the suite's own temporary folder, stand-in az, and its check of
// the plugin folder), with this file preloaded into every node process through NODE_OPTIONS. Then it reports, and exits 1 on a failed
// test or on any:
//   - folder the runner says the batch made in the plugin folder, or anything left in the batch's temporary folder;
//   - change to the plugin folder's tree (a file or folder added, removed or rewritten), and any new top-level entry in the
//     user's home, APPDATA or LOCALAPPDATA;
//   - write a process of the batch made under the plugin folder, the home, APPDATA or LOCALAPPDATA (the temporary folder aside);
//   - process the batch started that is still running a few seconds after the batch ended, with the test that started it, and any
//     process started after the batch began whose command line names this checkout or the temporary folder and that the ledger
//     cannot attribute.
// A leftover the ledger proves the batch started (same id, started when the ledger says it was) is then ended by its id, unless
// `--keep` is given. Nothing is ended by name, and nothing the ledger cannot prove to be the batch's.
//
// What it cannot see: a process started with an environment that drops NODE_OPTIONS records nothing itself, but its parent's record
// of starting it still names it, and the process table's parent ids attribute what it starts in turn. Writes made by programs that
// are not node (a shell, PowerShell) are seen only by the before-and-after comparison of the folders, not attributed to a test.
// On Windows a child node starts without `detached` is put in its parent's kill-on-close job object (libuv), so it ends when that
// parent ends: what outlives a batch there is a detached child, or something a still-running process holds open.
// What it changes: every process of the batch loads this file, so a test that asserts no test helper is loaded in its process
// (build-write-parts.test.js, "the write parts load no teardown root, test kit or ambient build host") fails under it, and only so.
// The preload does nothing unless CHILD_LEDGER_FILE is set, and it writes nothing to stdout or stderr.
const { PLUGIN_ROOT: MODEL_APPS_PLUGIN_ROOT, REPO_ROOT } = require('./plugin-root.js');
const fs = require('node:fs');
const path = require('node:path');

const PLUGIN_ROOT = path.join(MODEL_APPS_PLUGIN_ROOT);
const MAX_FILES = 150;
const ENV = { ledger: 'CHILD_LEDGER_FILE', watch: 'CHILD_LEDGER_WATCH', skip: 'CHILD_LEDGER_SKIP', origin: 'CHILD_LEDGER_ORIGIN', test: 'CHILD_LEDGER_TEST' };
const caseless = process.platform === 'win32';
const comparable = (p) => (caseless ? p.toLowerCase() : p);
const isUnder = (p, root) => p === root || p.startsWith(root.endsWith(path.sep) ? root : root + path.sep);

// ---------------------------------------------------------------------------------------------------------------------------
// The preload.

function install(ledger) {
  const cp = require('node:child_process');
  const Module = require('node:module');
  const url = require('node:url');
  const { AsyncLocalStorage } = require('node:async_hooks');
  // The ledger is written with the functions as they are now, before this file or a test's own spy wraps them, so its own lines are
  // never recorded. Not with appendFileSync: Node's appendFileSync calls the exported fs.writeFileSync at call time, so a test that
  // records its child's file effects (helpers/fs-effects-preload.js) would see every ledger line as a write of the command's.
  const [open, write, close] = [fs.openSync, fs.writeSync, fs.closeSync];
  const append = (file, line) => { const fd = open(file, 'a'); try { write(fd, line); } finally { close(fd); } };
  const roots = (name) => (process.env[name] || '').split(path.delimiter).filter(Boolean).map((p) => comparable(path.resolve(p)));
  const watched = roots(ENV.watch);
  const skipped = roots(ENV.skip);
  const current = new AsyncLocalStorage();

  // The test file is the first `*.test.js` a process of the chain ran: a test worker sets it, and every process it starts inherits it.
  if (!process.env[ENV.origin] && /\.test\.[cm]?js$/.test(process.argv[1] || '')) {
    process.env[ENV.origin] = path.relative(PLUGIN_ROOT, process.argv[1]).split(path.sep).join('/');
  }
  const note = (entry) => {
    try {
      append(ledger, `${JSON.stringify({ ...entry, by: process.pid, t: Date.now(), origin: process.env[ENV.origin] || null, test: current.getStore() || process.env[ENV.test] || null })}\n`);
    } catch { /* a ledger that cannot be written must not fail the test it watches */ }
  };
  note({ ev: 'start', pid: process.pid, ppid: process.ppid, cmd: process.argv.slice(1, 4).join(' ').slice(0, 300) });

  // Child processes. Node's exec, execFile and fork call the module's own spawn, not this export, so each start is noted once.
  const command = (child) => [child.spawnfile, ...(child.spawnargs || []).slice(1)].join(' ').slice(0, 400);
  for (const how of ['spawn', 'fork', 'exec', 'execFile']) {
    const real = cp[how];
    cp[how] = keepShape(real, function (...args) {
      const child = Reflect.apply(real, this, args);
      try {
        note({ ev: 'spawn', how, pid: child.pid ?? null, cmd: command(child) });
        // When it ended, so that a later process given the same id (Windows reuses ids quickly, and other runs share the machine)
        // is not taken for this child or for something it started. A listener on 'exit' keeps nothing alive.
        if (child.pid) child.once('exit', () => note({ ev: 'exit', pid: child.pid }));
      } catch { /* see note */ }
      return child;
    });
  }
  // A synchronous child is gone when the call returns, but what IT started may not be: the time span lets a leftover whose parent
  // was such a child be put next to the call. spawnSync's answer has the child's id; execSync's and execFileSync's do not.
  for (const how of ['spawnSync', 'execSync', 'execFileSync']) {
    const real = cp[how];
    cp[how] = keepShape(real, function (...args) {
      const from = Date.now();
      const shown = [args[0], ...(Array.isArray(args[1]) ? args[1] : [])].map(String).join(' ').slice(0, 400);
      let result;
      try {
        result = Reflect.apply(real, this, args);
        return result;
      } finally {
        note({ ev: 'sync', how, from, pid: (result && typeof result === 'object' && result.pid) || null, cmd: shown });
      }
    });
  }

  // Writes under a watched folder that is not a skipped one (the batch's own temporary folder).
  const resolved = (p) => {
    try {
      if (p instanceof URL) return path.resolve(url.fileURLToPath(p));
      if (typeof p === 'string' || Buffer.isBuffer(p)) return path.resolve(String(p));
    } catch { /* not a path */ }
    return null;
  };
  const noteWrite = (op, p) => {
    const at = resolved(p);
    if (!at) return;
    const key = comparable(at);
    if (watched.some((root) => isUnder(key, root)) && !skipped.some((root) => isUnder(key, root))) note({ ev: 'write', op, path: at });
  };
  const writing = (flags) => flags !== undefined && flags !== null && flags !== 'r' && flags !== 'rs' && flags !== 0 && flags !== fs.constants.O_RDONLY;
  const wrapWrite = (target, op, pick) => {
    const real = target[op];
    if (typeof real !== 'function') return;
    target[op] = keepShape(real, function (...args) {
      try { for (const p of pick(args)) noteWrite(op, p); } catch { /* see note */ }
      return Reflect.apply(real, this, args);
    });
  };
  const first = (args) => [args[0]];
  const second = (args) => [args[1]];
  for (const target of [fs, fs.promises]) {
    for (const op of ['mkdir', 'mkdirSync', 'mkdtemp', 'mkdtempSync', 'writeFile', 'writeFileSync', 'appendFile', 'appendFileSync', 'rm', 'rmSync', 'rmdir', 'rmdirSync', 'unlink', 'unlinkSync']) wrapWrite(target, op, first);
    for (const op of ['rename', 'renameSync', 'copyFile', 'copyFileSync', 'cp', 'cpSync', 'symlink', 'symlinkSync', 'link', 'linkSync']) wrapWrite(target, op, second);
    for (const op of ['open', 'openSync']) wrapWrite(target, op, (args) => (writing(args[1]) ? [args[0]] : []));
  }

  // The test that is running: node:test's registrars are wrapped so each test body (and what it awaits) runs with its full name in
  // an AsyncLocalStorage, and the name is also put in the environment, for the processes the body starts.
  const realLoad = Module._load;
  let wrappedTestModule = null;
  Module._load = function (request, ...rest) {
    const loaded = Reflect.apply(realLoad, this, [request, ...rest]);
    if (request !== 'node:test') return loaded;
    if (!wrappedTestModule) wrappedTestModule = registrar(loaded, 'test');
    return wrappedTestModule;
  };
  const KINDS = { test: 'test', it: 'test', describe: 'suite', suite: 'suite', before: 'hook', after: 'hook', beforeEach: 'hook', afterEach: 'hook' };
  const proxies = new Map();
  function registrar(fn, kind) {
    const key = `${kind}`;
    if (!proxies.has(fn)) proxies.set(fn, new Map());
    const cached = proxies.get(fn);
    if (cached.has(key)) return cached.get(key);
    const proxy = new Proxy(fn, {
      apply: (target, self, args) => Reflect.apply(target, self, withNamedBody(args, kind)),
      get: (target, prop, receiver) => {
        const value = Reflect.get(target, prop, receiver);
        const own = Object.getOwnPropertyDescriptor(target, prop);
        // A proxy must answer a fixed property with its own value.
        if (typeof value !== 'function' || (own && !own.configurable && !own.writable)) return value;
        if (prop === 'skip' || prop === 'only' || prop === 'todo') return registrar(value, kind);
        return KINDS[prop] ? registrar(value, KINDS[prop]) : value;
      },
    });
    cached.set(key, proxy);
    return proxy;
  }
  function withNamedBody(args, kind) {
    let at = -1;
    for (let i = args.length - 1; i >= 0; i -= 1) if (typeof args[i] === 'function') { at = i; break; }
    if (at < 0) return args;
    const fn = args[at];
    const parent = current.getStore();
    const own = typeof args[0] === 'string' ? args[0] : fn.name || '<anonymous>';
    const name = kind === 'hook' ? `${parent || '(file)'} [hook]` : parent ? `${parent} > ${own}` : own;
    const out = args.slice();
    out[at] = keepShape(fn, function (...bodyArgs) {
      if (kind === 'test') {
        process.env[ENV.test] = name;
        const context = bodyArgs[0];
        if (context && typeof context === 'object' && typeof context.test === 'function') {
          const subtest = context.test;
          try { context.test = keepShape(subtest, (...subArgs) => Reflect.apply(subtest, context, withNamedBody(subArgs, 'test'))); } catch { /* a sealed context */ }
        }
      }
      return current.run(name, () => Reflect.apply(fn, this, bodyArgs));
    });
    return out;
  }
}

// node:test decides between a callback test and a promise test by the body's `length`, so a wrapper keeps it, and its name.
function keepShape(original, wrapper) {
  Object.defineProperty(wrapper, 'length', { value: original.length });
  Object.defineProperty(wrapper, 'name', { value: original.name });
  return wrapper;
}

// ---------------------------------------------------------------------------------------------------------------------------
// The driver.

// The process table: id, parent id, start time (ms since the epoch), name and command line.
//   Windows  Get-CimInstance Win32_Process, as JSON; CreationDate is put out as an ISO time in UTC.
//   other    `ps -A -o pid=,ppid=,etimes=,args=`, e.g. "  4242     1     37 node build-model-app.js"; the start is now minus the
//            elapsed seconds, so it is good to a second.
function processTable() {
  const { spawnSync } = require('node:child_process');
  if (process.platform === 'win32') {
    // A command line can hold a raw control character, which Windows PowerShell 5.1's ConvertTo-Json passes through unescaped
    // (and JSON.parse then refuses the whole table), so each is put out as a space.
    const script = "Get-CimInstance Win32_Process | ForEach-Object { [pscustomobject]@{ pid = $_.ProcessId; ppid = $_.ParentProcessId; created = $_.CreationDate.ToUniversalTime().ToString('o'); name = $_.Name; cmd = ($_.CommandLine -replace '[\\x00-\\x1f]', ' ') } } | ConvertTo-Json -Compress";
    const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const r = spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, windowsHide: true, timeout: 120000 });
    if (r.status !== 0) throw new Error(`the process table could not be read: ${r.stderr || r.error}`);
    return JSON.parse(r.stdout).map((p) => ({ pid: p.pid, ppid: p.ppid, created: Date.parse(p.created), name: p.name, cmd: p.cmd || '' }));
  }
  const r = spawnSync('ps', ['-A', '-o', 'pid=,ppid=,etimes=,args='], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`the process table could not be read: ${r.stderr || r.error}`);
  const now = Date.now();
  return r.stdout.split('\n').map((line) => /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/.exec(line)).filter(Boolean)
    .map(([, pid, ppid, etimes, cmd]) => ({ pid: Number(pid), ppid: Number(ppid), created: now - Number(etimes) * 1000, name: cmd.split(' ')[0], cmd }));
}

// Every file and folder under `dir` (the .git link of a worktree aside), with size and time for a file: what changed shows.
function treeOf(dir) {
  const out = new Map();
  const walk = (at) => {
    let entries;
    try { entries = fs.readdirSync(at, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const full = path.join(at, entry.name);
      const rel = path.relative(dir, full);
      if (rel === '.git') continue;
      if (entry.isDirectory()) { out.set(rel, 'dir'); walk(full); } else {
        try { const s = fs.lstatSync(full); out.set(rel, `${s.size}:${s.mtimeMs}`); } catch { /* gone meanwhile */ }
      }
    }
  };
  walk(dir);
  return out;
}
const namesIn = (dir) => { try { return new Set(fs.readdirSync(dir)); } catch { return new Set(); } };

function treeChanges(before, after) {
  const changes = [];
  for (const [rel, v] of after) if (!before.has(rel)) changes.push(`added ${rel}`); else if (before.get(rel) !== v) changes.push(`changed ${rel}`);
  for (const rel of before.keys()) if (!after.has(rel)) changes.push(`removed ${rel}`);
  return changes.sort();
}

// Clocks: the ledger's times are this machine's Date.now() and the table's are the system's start times; a second either way is
// the same process start.
const SAME_START_MS = 3000;

// A process id is only a name while its process lives: Windows hands a freed id out again within seconds, and other runs on the
// machine take them. So a ledger process counts as the live one with its id only when the live one started when the ledger says,
// and a live process counts as started by a ledger process that has ended only when it started while that one ran (between its
// start and its recorded exit). A ledger process whose exit is not recorded (a test worker, which records its start but not its
// end) and whose id no live process holds may have ended at any time, so a process naming it as parent must also name this checkout
// or the temporary folder on its command line to count.
function attribute(ledgerLines, table, { since, self, mentions }) {
  const born = new Map();
  const ended = new Map();
  for (const e of ledgerLines) {
    if (e.ev === 'start') born.set(e.pid, { ...born.get(e.pid), pid: e.pid, t: e.t, origin: e.origin, test: born.get(e.pid)?.test || e.test, cmd: e.cmd });
    if (e.ev === 'spawn' && e.pid) born.set(e.pid, { ...born.get(e.pid), pid: e.pid, t: born.get(e.pid)?.t ?? e.t, origin: e.origin, test: e.test, cmd: e.cmd, by: e.by });
    if (e.ev === 'exit' && e.pid) ended.set(e.pid, e.t);
  }
  const live = new Map(table.map((p) => [p.pid, p]));
  const sameStart = (p, b) => Math.abs(p.created - b.t) <= SAME_START_MS;
  const left = new Map();
  for (const b of born.values()) {
    const p = live.get(b.pid);
    const gone = ended.has(b.pid) && ended.get(b.pid) >= b.t;
    if (p && !gone && sameStart(p, b)) left.set(p.pid, { ...p, origin: b.origin, test: b.test, why: 'in the ledger' });
  }
  const named = (p) => mentions.some((m) => comparable(p.cmd).includes(m));
  const startedBy = (p, b) => {
    const holder = live.get(b.pid);
    if (holder && !sameStart(holder, b)) return false;
    if (p.created < b.t - SAME_START_MS) return false;
    if (ended.has(b.pid)) return p.created <= ended.get(b.pid) + SAME_START_MS;
    return Boolean(holder) || named(p);
  };
  // What a leftover or a ledger process started, by the table's parent ids: started while its parent ran, and after the batch began.
  for (let grew = true; grew;) {
    grew = false;
    for (const p of table) {
      if (left.has(p.pid) || p.created < since) continue;
      const parent = left.get(p.ppid) || (born.has(p.ppid) && startedBy(p, born.get(p.ppid)) ? born.get(p.ppid) : null);
      if (parent) { left.set(p.pid, { ...p, origin: parent.origin, test: parent.test, why: `started by ${p.ppid}` }); grew = true; }
    }
  }
  // A process whose live parent is one of the driver's own ancestors (the shell that ran the driver, the agent or terminal above it)
  // is that ancestor's other work, a sibling of the batch: everything the batch starts descends from the driver.
  const ancestors = new Set();
  for (const s of self) for (let p = live.get(live.get(s)?.ppid); p && !ancestors.has(p.pid) && !self.has(p.pid); p = live.get(p.ppid)) ancestors.add(p.pid);
  const unattributed = table.filter((p) => p.created >= since && !left.has(p.pid) && !self.has(p.pid) && !ancestors.has(p.ppid) && named(p));
  return { left: [...left.values()], unattributed };
}

function drive(argv) {
  const os = require('node:os');
  const keep = argv.includes('--keep');
  const files = argv.filter((a) => a !== '--keep');
  if (files.length === 0 || files.length > MAX_FILES) {
    process.stderr.write(`Usage: node scripts/tests/helpers/child-ledger-preload.js [--keep] <test file> ... (1 to ${MAX_FILES} files)\n`);
    return 2;
  }
  for (const f of files) if (!fs.existsSync(path.resolve(PLUGIN_ROOT, f))) { process.stderr.write(`no such test file: ${f}\n`); return 2; }
  const { runPluginSuite } = require('../../run-tests.js');
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'child-ledger-'));
  const ledger = path.join(work, 'ledger.jsonl');
  const log = path.join(work, 'suite.log');
  fs.writeFileSync(ledger, '');
  const home = os.homedir();
  const appData = [process.env.APPDATA, process.env.LOCALAPPDATA].filter(Boolean);
  const tops = [home, ...appData];
  const tempParent = os.tmpdir();
  const snapshot = () => ({ plugin: treeOf(PLUGIN_ROOT), tops: tops.map(namesIn) });
  const before = snapshot();
  const since = Date.now();
  const saved = {};
  const set = { [ENV.ledger]: ledger, [ENV.watch]: [PLUGIN_ROOT, ...tops].join(path.delimiter), [ENV.skip]: [tempParent].join(path.delimiter), NODE_OPTIONS: `${process.env.NODE_OPTIONS || ''} --require "${__filename.replace(/["\\]/g, '\\$&')}"`.trim() };
  for (const name of [...Object.keys(set), ENV.origin, ENV.test]) saved[name] = process.env[name];
  Object.assign(process.env, set);
  delete process.env[ENV.origin];
  delete process.env[ENV.test];
  let run;
  const fd = fs.openSync(log, 'w');
  try {
    run = runPluginSuite(files, { cwd: PLUGIN_ROOT, stdio: ['ignore', fd, fd] });
  } finally {
    fs.closeSync(fd);
    for (const [name, value] of Object.entries(saved)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
  }
  // A process that is ending as the batch ends is not a leftover: give it a moment.
  const grace = Date.now() + 3000;
  while (Date.now() < grace) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
  const after = snapshot();
  const table = processTable();
  const lines = fs.readFileSync(ledger, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const self = new Set([process.pid]);
  const { left, unattributed } = attribute(lines, table, { since, self, mentions: [comparable(path.resolve(REPO_ROOT, '.')), comparable(tempParent)] });
  const writes = lines.filter((e) => e.ev === 'write');
  const pluginChanges = treeChanges(before.plugin, after.plugin);
  const topChanges = tops.flatMap((dir, i) => [...after.tops[i]].filter((n) => !before.tops[i].has(n)).map((n) => `added ${path.join(dir, n)}`));

  const out = [];
  const summary = fs.readFileSync(log, 'utf8').split(/\r?\n/).filter((l) => /^ℹ (tests|pass|fail|cancelled|skipped) /.test(l));
  out.push(`batch of ${files.length} files: suite exit ${run.status}; ${summary.join('; ')}`);
  for (const l of fs.readFileSync(log, 'utf8').split(/\r?\n/).filter((x) => /^✖ /.test(x)).slice(0, 30)) out.push(`  ${l}`);
  out.push(`made in the plugin folder (runner's check): ${run.made.length ? run.made.join(', ') : 'none'}${run.kept.length ? ` (left in place: ${run.kept.join(', ')})` : ''}`);
  out.push(`left in the batch's temporary folder: ${run.left.length ? run.left.slice(0, 20).join(', ') : 'none'}`);
  out.push(`calls to the stand-in az: ${run.azCalls.length}`);
  out.push(`plugin folder changes: ${pluginChanges.length ? '' : 'none'}`);
  for (const c of pluginChanges.slice(0, 40)) out.push(`  ${c}`);
  out.push(`new top-level entries in home/APPDATA/LOCALAPPDATA: ${topChanges.length ? '' : 'none'}`);
  for (const c of topChanges) out.push(`  ${c}`);
  out.push(`writes under the plugin folder, home or APPDATA by a test: ${writes.length ? '' : 'none'}`);
  for (const w of writes.slice(0, 40)) out.push(`  ${w.op} ${w.path}  <- ${w.origin} :: ${w.test} (pid ${w.by})`);
  out.push(`leftover processes: ${left.length}`);
  for (const p of left) out.push(`  pid ${p.pid} (parent ${p.ppid}, ${p.name}, ${p.why}) <- ${p.origin} :: ${p.test}  [${p.cmd.slice(0, 160)}]`);
  out.push(`unattributed processes naming this checkout or the temporary folder: ${unattributed.length}`);
  for (const p of unattributed) out.push(`  pid ${p.pid} (parent ${p.ppid}, ${p.name})  [${p.cmd.slice(0, 160)}]`);
  if (!keep && left.length) {
    // Children first, so an ended parent does not hand its children on to another.
    const order = [...left].sort((a, b) => b.created - a.created);
    const ended = [];
    for (const p of order) { try { process.kill(p.pid); ended.push(p.pid); } catch { /* gone meanwhile */ } }
    out.push(`ended by id (the ledger's own): ${ended.join(', ') || 'none'}`);
  }
  out.push(`ledger and log: ${work}`);
  process.stdout.write(`${out.join('\n')}\n`);
  fs.writeFileSync(path.join(work, 'report.json'), JSON.stringify({ files, status: run.status, made: run.made, left: run.left, azCalls: run.azCalls, pluginChanges, topChanges, writes, leftover: left, unattributed }, null, 2));
  // A batch that ran no test (a preload that could not be loaded, say) proves nothing about leftovers.
  const ran = summary.some((l) => /^ℹ tests [1-9]/.test(l));
  if (!ran) process.stdout.write('the batch ran no test: see its log\n');
  const dirty = !ran || run.status !== 0 || run.made.length || run.left.length || run.azCalls.length || pluginChanges.length || topChanges.length || writes.length || left.length || unattributed.length;
  return dirty ? 1 : 0;
}

if (require.main === module) {
  process.exitCode = drive(process.argv.slice(2));
} else if (process.env[ENV.ledger]) {
  install(process.env[ENV.ledger]);
}

module.exports = { attribute, treeChanges, processTable };
