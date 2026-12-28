'use strict';
// Holds one plugin tree to another, run by run and event by event: each scenario below is one page command line, run as a fresh process
// (helpers/page-upload-rerun-child.js) under helpers/create-ordered-trace-preload.js, once on each tree, in the SAME case folder, with the same
// fake service data, clock, ids and process id. What the two runs did is then compared strictly and in order:
//   trace    every module load, environment read, process-id read, file-system call (descriptor calls included), clock read, random draw, wait,
//            process and thread started, request dispatched (before it is carried out or a fault is injected: method, URL, the caller's
//            headers, the body) and answer, as ONE ordered list per thread;
//   stdout, stderr  byte for byte;
//   exit     status and signal;
//   files    every file and folder the run left in its case folder (its work folder, its configuration root, its temp folder), by content;
//   service  what the fake service was asked and holds afterwards (the requests, the pages, the app's navigation).
// Only two things may differ. The case folder and each plugin tree are written as tokens (<ROOT>, <PLUGIN>): that is the only substitution, and
// nothing found in text (an id, a time, a digest) is renamed - each is fixed at its source by the preload. And on a scenario that may keep a
// page-create record (an upload that places a fresh page: --add-to-sitemap with --app-id, no --page-id, no --turn-id), the events the record's own
// modules caused (helpers/create-ordered-trace-preload.js ATTRIBUTION), the record files in <ROOT>/config/model-apps/page-create and what the
// harness read of them at the first `$batch` are its own. On every other scenario a record event is a difference like any other. A run whose
// trace does not end (no exit, no kill, no interrupt), and a scenario that is missing, are differences too.
//
// helpers/cli-differential.js stays the coverage driver and the normalised regression suite; this is the ordered comparison it does not make.
//
//   node create-ordered-comparison.js diff --base <commit> [--head <commit>] [--only <id,...>] [--out <file>] [--jobs <n>]
//     every scenario on both trees (--head: this checkout's plugin by default); exit 1 on any difference, every difference printed.
const { PLUGIN_ROOT } = require('./plugin-root.js');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { CASES, files } = require('./page-dispatch-pins.js');
const { runFolderNormaliser } = require('./run-folder.js');

const PRELOAD = path.join(__dirname, 'create-ordered-trace-preload.js');
const CHILD = path.join(__dirname, 'page-upload-rerun-child.js');
const HOLDER = path.join(__dirname, 'page-upload-pin-child.js');
// The page-create record's own modules: what they cause is the record's. A path ending, matched against each stack frame and each loaded file.
const RECORD_MODULES = ['/scripts/host/page-create-record.js', '/scripts/host/create-intent-store.js'];
const RECORD_FOLDER = 'config/model-apps/page-create';

// ---- the scenarios --------------------------------------------------------------------------------------------------------------------
const flag = (argv, name) => argv.some((a) => a === name || a === `${name}=true`);
const named = (argv, name) => argv.includes(name);
/** May this scenario keep a page-create record? Only an upload placing a fresh page in an app. */
const mayKeepRecord = (sc) => sc.entry === 'upload' && flag(sc.argv, '--add-to-sitemap') && named(sc.argv, '--app-id') && !named(sc.argv, '--page-id') && !named(sc.argv, '--turn-id');

const PLACED = CASES.find((c) => c.id === 'upload/create-placed');
const UNPLACED = CASES.find((c) => c.id === 'upload/create');
const UPDATE = CASES.find((c) => c.id === 'upload/update');
const TURN = CASES.find((c) => c.id === 'upload/turn');
const withoutName = (argv) => argv.filter((a, i) => a !== '--name' && argv[i - 1] !== '--name');
// The faults a record exists for, and the same faults where no record is kept.
const FAULTS = [
  { ...PLACED, id: 'upload/placed-killed-after-batch', killAfterWrite: 1 },
  { ...PLACED, id: 'upload/placed-lost-batch', loseAnswerAtWrite: 1 },
  { ...PLACED, id: 'upload/placed-killed-after-publish', killAfterWrite: 2 },
  { ...PLACED, id: 'upload/placed-throttled', throttleBatches: 1 },
  { ...PLACED, id: 'upload/placed-default-name', argv: withoutName(PLACED.argv) },
  { ...UNPLACED, id: 'upload/unplaced-killed-after-batch', killAfterWrite: 1 },
  { ...UNPLACED, id: 'upload/unplaced-lost-batch', loseAnswerAtWrite: 1 },
  { ...UNPLACED, id: 'upload/unplaced-throttled', throttleBatches: 1 },
  { ...UPDATE, id: 'upload/update-lost-batch', loseAnswerAtWrite: 1 },
  { ...TURN, id: 'upload/turn-lost-batch', loseAnswerAtWrite: 1 },
];
const routes = (list) => list.flatMap((c) => ['script', 'dispatch'].map((route) => ({ ...c, route, key: `${route}:${c.id}` })));
const SCENARIOS = routes([...CASES, ...FAULTS]);
// Beside the matrix, compared only when asked for by name: a placed create whose first batch the service refuses before carrying any of it out.
// The record is made and retired again with nothing said, so the run must be the parent's in every stream.
const SUPPLEMENTAL = routes([{ ...PLACED, id: 'upload/placed-refused-400', refuseFirstBatch: true }]);

// ---- one run --------------------------------------------------------------------------------------------------------------------------
function listFiles(root, tokenise) {
  const out = [];
  const walk = (at, rel) => {
    let names;
    try { names = fs.readdirSync(at).sort(); } catch { return; }
    for (const name of names) {
      const abs = path.join(at, name);
      const r = `${rel}/${name}`;
      const st = fs.lstatSync(abs);
      if (st.isDirectory()) { out.push(`${r}/`); walk(abs, r); continue; }
      const text = tokenise(fs.readFileSync(abs).toString('latin1'));
      out.push(`${r} ${crypto.createHash('sha256').update(text).digest('hex').slice(0, 16)}:${st.size}`);
    }
  };
  for (const top of ['work', 'config', 'tmp']) { out.push(`${top}/`); walk(path.join(root, top), top); }
  return out;
}

function spawnNode(args, opts) {
  const child = spawn(process.execPath, args, { ...opts, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  const out = { stdout: [], stderr: [] };
  child.stdout.on('data', (d) => out.stdout.push(d));
  child.stderr.on('data', (d) => out.stderr.push(d));
  out.done = new Promise((resolve) => child.on('close', (status, signal) => resolve({ stdout: Buffer.concat(out.stdout), stderr: Buffer.concat(out.stderr), status, signal })));
  out.child = child;
  return out;
}

/**
 * Runs scenario `sc` on the plugin tree `tree` in the case folder `root` (emptied first) and returns what it did, every machine path written
 * as its token. `perturb` is one of PERTURBATIONS' changes, made in this run only.
 */
async function runOnce(sc, tree, root, { perturb, seed = 'ordered' } = {}) {
  for (const d of ['work', 'config', 'tmp', 'harness']) fs.rmSync(path.join(root, d), { recursive: true, force: true, maxRetries: 5 });
  for (const d of ['work', 'config', 'tmp', 'harness']) fs.mkdirSync(path.join(root, d), { recursive: true });
  const work = path.join(root, 'work');
  const harness = path.join(root, 'harness');
  // The case's files are made once and the same bytes are given to every run of it: a fixture that stamps the time or draws an id when it is
  // made (the managed store's seeded debt, a base marker's recordedAt) would otherwise differ between the two runs before either began.
  const seeded = path.join(root, 'seed');
  if (fs.existsSync(seeded)) fs.cpSync(seeded, work, { recursive: true });
  else { (sc.setup || files)(work); fs.cpSync(work, seeded, { recursive: true }); }
  const trace = path.join(harness, 'trace.jsonl');
  const log = path.join(harness, 'log.json');
  fs.writeFileSync(path.join(harness, 'case.json'), JSON.stringify({
    route: sc.route, entry: sc.entry, argv: sc.argv, world: sc.world || { pages: [] }, pluginRoot: tree,
    killAfterWrite: sc.killAfterWrite, loseAnswerAtWrite: sc.loseAnswerAtWrite, sigintAtWrite: !!sc.sigintAtWrite, throttleBatches: sc.throttleBatches, refuseFirstBatch: sc.refuseFirstBatch, perturb,
  }));
  const roots = [['<PLUGIN>', tree], ['<ROOT>', root]];
  const env = {
    ...process.env,
    POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1', POWER_PLATFORM_SKILLS_TELEMETRY_PCF_OPTOUT: '1',
    POWER_PLATFORM_SKILLS_CONFIG_DIR: path.join(root, 'config'), TMP: path.join(root, 'tmp'), TEMP: path.join(root, 'tmp'), TMPDIR: path.join(root, 'tmp'),
    ORDERED_TRACE: trace, ORDERED_TRACE_SEED: seed, ORDERED_TRACE_ROOTS: JSON.stringify(roots), ORDERED_TRACE_ATTRIBUTE: JSON.stringify(RECORD_MODULES),
  };
  delete env.NODE_OPTIONS;
  let holder = null;
  if (sc.hold) {
    holder = spawnNode([HOLDER, '--hold', path.join(work, 'app'), sc.hold], { cwd: work, env: { ...env, ORDERED_TRACE: '' } });
    await new Promise((resolve, reject) => {
      holder.child.stdout.on('data', () => { if (Buffer.concat(holder.stdout).toString().includes('held')) resolve(); });
      holder.done.then((r) => reject(new Error(`the lease holder ended: ${r.stderr}`)));
    });
  }
  const run = await spawnNode(['--require', PRELOAD, CHILD, path.join(harness, 'case.json'), log], { cwd: work, env }).done;
  if (holder) { holder.child.stdin.end(); await holder.done; }
  // A Node process the run started (the telemetry dispatcher is detached) can outlive it: it is waited for before anything is read.
  const pids = fs.existsSync(`${trace}.pids`) ? fs.readFileSync(`${trace}.pids`, 'utf8').split('\n').filter(Boolean).map(Number) : [];
  const alive = (p) => { try { process.kill(p, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
  for (const deadline = Date.now() + 30000; pids.some(alive) && Date.now() < deadline;) await new Promise((r) => setTimeout(r, 50));
  const outlived = pids.filter(alive);
  const replacers = roots.map(([token, dir]) => runFolderNormaliser(dir, token));
  const tokenise = (text) => replacers.reduce((t, r) => r(t), String(text)).replace(/<[A-Z]+>(?:\\\\|\\|\/|[\w.@$ -])*/g, (p) => p.replace(/\\\\|\\/g, '/'));
  const read = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)) : []);
  const events = read(trace);
  // Each started Node process's own trace, by the order it was started in (`run-<n>`, or `record-<n>` for one the record started).
  const children = {};
  for (const name of fs.readdirSync(harness).sort()) {
    const m = /^trace\.jsonl\.((?:run|record)-\d+)$/.exec(name);
    if (m) children[m[1]] = read(path.join(harness, name));
  }
  const recorded = fs.existsSync(log) ? JSON.parse(tokenise(fs.readFileSync(log, 'utf8'))) : null;
  return {
    events,
    children,
    outlived: outlived.length,
    stdout: tokenise(run.stdout.toString('latin1')),
    stderr: tokenise(run.stderr.toString('latin1')),
    exit: { status: run.status, signal: run.signal },
    files: listFiles(root, tokenise),
    service: recorded ? { requests: recorded.requests, pages: recorded.pages, app: recorded.app } : null,
    recordsAtFirstBatch: recorded ? recorded.recordsAtFirstBatch : null,
  };
}

// ---- the comparison --------------------------------------------------------------------------------------------------------------------
const isRecord = (e) => e[e.length - 1] === 'record';
const factsOf = (e) => e.slice(2, isRecord(e) ? -1 : undefined);
const show = (e) => (e ? JSON.stringify([e[1], ...factsOf(e)]) : '(nothing)');
const ended = (events) => events.some((e) => e[1] === 0 && ['exit', 'kill', 'sigint'].includes(e[2]));

// Threads: the main thread is 0; a worker is named by the order its `worker` event came in among the workers that are not the record's.
function threadsOf(events, allowRecord) {
  const order = new Map([[0, 'main']]);
  const recordThreads = new Set();
  let n = 0;
  for (const e of events) {
    if (e[1] !== 0 || e[2] !== 'worker') continue;
    const id = e[4];
    if (isRecord(e) && allowRecord) recordThreads.add(id);
    else order.set(id, `worker-${(n += 1)}`);
  }
  const by = new Map();
  for (const e of events) {
    if (recordThreads.has(e[1])) continue;
    const name = order.get(e[1]) || `thread-${e[1]}`;
    if (!by.has(name)) by.set(name, []);
    by.get(name).push(e[2] === 'worker' && e[1] === 0 && order.has(e[4]) ? [e[0], e[1], 'worker', e[3], order.get(e[4]), ...(isRecord(e) ? ['record'] : [])] : e);
  }
  return by;
}

/** The first place `head` differs from `base` in one thread's events, or null. Record events are passed over where `allowRecord`. */
function firstTraceDifference(base, head, allowRecord, thread) {
  let i = 0;
  let j = 0;
  const loadedByRecord = new Set();
  for (;;) {
    while (j < head.length && isRecord(head[j])) {
      if (!allowRecord) return { section: 'trace', thread, index: i, headIndex: j, base: show(base[i]), head: show(head[j]), why: 'a record event on a route that keeps no record' };
      if (head[j][2] === 'load') loadedByRecord.add(head[j][3]);
      j += 1;
    }
    while (i < base.length && isRecord(base[i])) {
      if (!allowRecord) return { section: 'trace', thread, index: i, headIndex: j, base: show(base[i]), head: show(head[j]), why: 'a record event on a route that keeps no record' };
      i += 1;
    }
    if (i >= base.length && j >= head.length) return null;
    const b = base[i];
    const h = head[j];
    if (b && h && JSON.stringify(factsOf(b)) === JSON.stringify(factsOf(h))) { i += 1; j += 1; continue; }
    // A module the record loaded first is not loaded again where the run loads it: that one load moved, and only into the record.
    if (allowRecord && b && b[2] === 'load' && loadedByRecord.has(b[3])) { i += 1; continue; }
    return { section: 'trace', thread, index: i, headIndex: j, base: show(b), head: show(h) };
  }
}

const firstByte = (a, b) => { let k = 0; while (k < a.length && a[k] === b[k]) k += 1; return k; };

/** Every difference between two runs of scenario `sc`: [] when they are the same. */
function differences(sc, base, head) {
  const out = [];
  const allowRecord = mayKeepRecord(sc);
  for (const [label, run] of [['base', base], ['head', head]]) {
    if (!run.events.length || !ended(run.events)) out.push({ section: 'incomplete', run: label, why: 'the trace does not reach the end of the run' });
    if (run.outlived) out.push({ section: 'incomplete', run: label, why: `${run.outlived} process(es) it started did not end` });
    for (const [name, events] of Object.entries(run.children || {})) {
      if (!ended(events)) out.push({ section: 'incomplete', run: label, process: name, why: 'the trace of a process the run started does not reach its end' });
    }
  }
  if (out.length) return out;
  const bt = threadsOf(base.events, allowRecord);
  const ht = threadsOf(head.events, allowRecord);
  for (const thread of new Set([...bt.keys(), ...ht.keys()])) {
    const d = firstTraceDifference(bt.get(thread) || [], ht.get(thread) || [], allowRecord, thread);
    if (d) out.push(d);
  }
  for (const name of new Set([...Object.keys(base.children || {}), ...Object.keys(head.children || {})])) {
    if (name.startsWith('record-') && allowRecord) continue;
    const d = firstTraceDifference((base.children || {})[name] || [], (head.children || {})[name] || [], allowRecord, name);
    if (d) out.push(d);
  }
  for (const stream of ['stdout', 'stderr']) {
    if (base[stream] !== head[stream]) {
      const at = firstByte(base[stream], head[stream]);
      out.push({ section: stream, index: at, base: base[stream].slice(Math.max(0, at - 40), at + 40), head: head[stream].slice(Math.max(0, at - 40), at + 40) });
    }
  }
  if (JSON.stringify(base.exit) !== JSON.stringify(head.exit)) out.push({ section: 'exit', base: base.exit, head: head.exit });
  const own = (entry) => allowRecord && (entry === 'config/model-apps/' || entry.startsWith(`${RECORD_FOLDER}/`));
  const baseFiles = new Set(base.files);
  const headFiles = new Set(head.files);
  const missing = base.files.filter((f) => !headFiles.has(f));
  const extra = head.files.filter((f) => !baseFiles.has(f) && !own(f));
  if (missing.length || extra.length) out.push({ section: 'files', missing, extra });
  if (JSON.stringify(base.service) !== JSON.stringify(head.service)) out.push({ section: 'service', base: base.service, head: head.service });
  if (!allowRecord && JSON.stringify(base.recordsAtFirstBatch) !== JSON.stringify(head.recordsAtFirstBatch)) out.push({ section: 'records', base: base.recordsAtFirstBatch, head: head.recordsAtFirstBatch });
  return out;
}

/** Runs `sc` on `baseTree` then on `headTree` in `root`, and compares them. */
async function compareScenario(sc, { baseTree, headTree, root, perturb }) {
  fs.mkdirSync(root, { recursive: true });
  fs.rmSync(path.join(root, 'seed'), { recursive: true, force: true, maxRetries: 5 });
  const base = await runOnce(sc, baseTree, root);
  const head = await runOnce(sc, headTree, root, { perturb });
  return { key: sc.key, mayKeepRecord: mayKeepRecord(sc), differences: differences(sc, base, head), base, head };
}

// ---- the matrix -----------------------------------------------------------------------------------------------------------------------
async function compareAll({ baseTree, headTree, scratch, only, jobs = 4, onResult }) {
  const chosen = only ? [...SCENARIOS, ...SUPPLEMENTAL].filter((sc) => only.includes(sc.key) || only.includes(sc.id)) : SCENARIOS;
  const results = new Map();
  let next = 0;
  const worker = async () => {
    for (;;) {
      const k = next;
      next += 1;
      if (k >= chosen.length) return;
      const sc = chosen[k];
      const r = await compareScenario(sc, { baseTree, headTree, root: path.join(scratch, String(k)) });
      results.set(sc.key, r);
      if (onResult) onResult(r);
    }
  };
  await Promise.all(Array.from({ length: jobs }, worker));
  // A scenario asked for and not compared is a difference.
  for (const sc of chosen) if (!results.has(sc.key)) results.set(sc.key, { key: sc.key, differences: [{ section: 'absent' }] });
  return chosen.map((sc) => results.get(sc.key));
}

// The deliberate differences the comparison must find, each made in the second run only, and where each must be found.
const PERTURBATIONS = {
  'guid-character': 'one character of the fixed app id changed in the command line',
  'leave-file': 'an unrelated file left in the work folder',
  'request-before-lost': 'one byte of the request whose answer is lost changed before it is dispatched',
  load: 'a module loaded that the run does not load',
  getter: 'an environment variable read',
  draw: 'a random id drawn',
  wait: 'a timer armed',
  'header-byte': 'one byte of a request header changed',
  'body-byte': 'one byte of a request body changed',
  'stderr-byte': 'one byte added to stderr',
  telemetry: 'the telemetry consent file looked for',
  'record-operation': 'the record folder touched by a module named as a record module, on a route that keeps no record',
};

module.exports = { SCENARIOS, SUPPLEMENTAL, FAULTS, PERTURBATIONS, RECORD_MODULES, mayKeepRecord, runOnce, differences, compareScenario, compareAll, firstTraceDifference };

if (require.main === module) {
  const args = process.argv.slice(2);
  const opt = (name) => { const k = args.indexOf(name); return k >= 0 ? args[k + 1] : undefined; };
  if (args[0] !== 'diff' || !opt('--base')) {
    process.stderr.write('usage: node create-ordered-comparison.js diff --base <commit> [--head <commit>] [--only <id,...>] [--out <file>] [--jobs <n>]\n');
    process.exit(2);
  }
  const { extractTree } = require('./cli-differential.js');
  const cache = path.join(os.tmpdir(), 'ordered-trees');
  const base = extractTree(opt('--base'), cache);
  // Without --head the checkout is compared as git would commit it: its files are staged into a private index (the real index and every
  // ref are left alone) and written as a commit object, which is extracted like the base. Copying the working files instead would compare
  // checked-out line endings (autocrlf) against committed ones, and a file that hashes its own plugin's sources would differ for that alone.
  const checkout = () => {
    const { spawnSync } = require('node:child_process');
    const index = path.join(os.tmpdir(), `ordered-index-${process.pid}`);
    const git = (args) => {
      const r = spawnSync('git', args, { cwd: path.resolve(PLUGIN_ROOT, '..', '..'), encoding: 'utf8', env: { ...process.env, GIT_INDEX_FILE: index }, windowsHide: true });
      if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${String(r.stderr).trim()}`);
      return r.stdout.trim();
    };
    try {
      git(['read-tree', 'HEAD']);
      git(['add', '-A', '--', 'plugins/model-apps']);
      const tree = git(['write-tree']);
      return extractTree(git(['commit-tree', tree, '-p', 'HEAD', '-m', 'checkout under comparison']), cache);
    } finally {
      fs.rmSync(index, { force: true });
    }
  };
  const head = opt('--head') ? extractTree(opt('--head'), cache) : checkout();
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-'));
  const only = opt('--only') ? opt('--only').split(',') : undefined;
  compareAll({ baseTree: base.plugin, headTree: head.plugin, scratch, only, jobs: Number(opt('--jobs') || 4),
    onResult: (r) => process.stdout.write(`${r.differences.length ? 'DIFF' : 'same'} ${r.key}${r.mayKeepRecord ? ' (may keep a record)' : ''} events=${r.base ? r.base.events.length : 0}/${r.head ? r.head.events.length : 0} record-events=${r.head ? r.head.events.filter(isRecord).length : 0}\n`) })
    .then((results) => {
      const report = { base: base.commit, head: head.commit, node: process.version, platform: process.platform, scenarios: results.map((r) => ({ key: r.key, mayKeepRecord: r.mayKeepRecord, events: r.base ? r.base.events.length : 0, headEvents: r.head ? r.head.events.length : 0, recordEvents: r.head ? r.head.events.filter(isRecord).length : 0, exit: r.head ? r.head.exit : null, differences: r.differences })) };
      if (opt('--out')) fs.writeFileSync(opt('--out'), `${JSON.stringify(report, null, 2)}\n`);
      const failing = results.filter((r) => r.differences.length);
      for (const r of failing) process.stdout.write(`\n${r.key}\n${JSON.stringify(r.differences, null, 2)}\n`);
      process.stdout.write(`\n${results.length - failing.length}/${results.length} scenarios the same\n`);
      fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5 });
      process.exit(failing.length ? 1 : 0);
    });
}
