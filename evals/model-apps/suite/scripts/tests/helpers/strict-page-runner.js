'use strict';
// Runs the 92 ordered page scenarios (helpers/create-ordered-comparison.js SCENARIOS) under the strict page observer, without changing the
// comparison, its preload, its child or its fake service: each run is helpers/create-ordered-comparison.js `runOnce`, unchanged, and the only
// difference is that its Node child is started with the observer's two `--require` files around the preload (helpers/strict-page-boot.js):
//
//   * Before create-ordered-comparison.js is first required, `child_process.spawn` is replaced by `strictSpawn`, and it is put back as soon
//     as the require returns: only that module's own destructured `spawn` is strictSpawn, nothing else in this process sees it. strictSpawn
//     acts only for a run this file has made active (`active`, keyed by the run's case file) and only for page-upload-rerun-child.js; any
//     other spawn - the lease holder, a run nobody made active - is passed through untouched.
//   * Each scenario is run three times in one case folder with one seed: the candidate twice, then the parent. Everything a run leaves (its
//     harness folder: trace, process traces, observer sequences, service log, attempts; its work, config and temp folders; its raw stdout
//     and stderr) is copied into its receipt before the next run empties the folder.
//   * The judge (helpers/strict-page-completeness.js, helpers/strict-page-attribution.js): every run complete; the two candidate runs the same
//     with no exemption at all; the comparison's own `differences` empty (a floor); then the parent against the candidate, event by event in
//     order, after the candidate's record events have each been authorised by a closed rule - an event no rule authorises is a rejection.
//
//   node strict-page-runner.js matrix --base <commit> --head <commit> --out <receipts folder> [--only <key,...>] [--jobs <n>]
//   node strict-page-runner.js parity --base <commit> --head <commit> --out <receipts folder> --only <key,...>
// Every check is a rule of helpers/strict-page-rules.js. A switch-off is a plan with one rule left out (`plan(['<rule>'])`, or
// STRICT_PAGE_OMIT=<rule,...> for a judge run from the command line), and the observer's own capture can be left out for a control run
// (`runKept(..., { omit })`, carried to the child as STRICT_OBSERVE_OMIT). The matrix refuses to run with either, or with a perturbation.
const fs = require('node:fs');
const path = require('node:path');
const childProcess = require('node:child_process');

const BOOT = path.join(__dirname, 'strict-page-boot.js');
const BOUNDARIES = path.join(__dirname, 'strict-page-boundaries.js');
const PRELOAD = path.join(__dirname, 'create-ordered-trace-preload.js');
const CHILD = path.join(__dirname, 'page-upload-rerun-child.js');

// ---- attaching to create-ordered-comparison.js ------------------------------------------------------------------------------------------
const active = new Map();
const realSpawn = childProcess.spawn;
function strictSpawn(file, args, options) {
  const at = Array.isArray(args) ? args.indexOf(CHILD) : -1;
  const ctx = at >= 0 ? active.get(path.resolve(args[at + 1])) : null;
  if (!ctx || args[0] !== '--require' || args[1] !== PRELOAD || at !== 2) return realSpawn.apply(this, arguments);
  ctx.raw = { stdout: [], stderr: [] };
  const keep = (child) => {
    child.stdout.on('data', (d) => ctx.raw.stdout.push(Buffer.from(d)));
    child.stderr.on('data', (d) => ctx.raw.stderr.push(Buffer.from(d)));
    return child;
  };
  // node:test marks the processes it runs with NODE_TEST_CONTEXT / NODE_TEST_WORKER_ID, and the product keeps no telemetry (so starts no
  // child) when it sees the first. The marks are taken off, so a control run under node:test is the run the matrix makes from the command line.
  const { NODE_TEST_CONTEXT, NODE_TEST_WORKER_ID, ...unmarked } = options.env || process.env;
  void NODE_TEST_CONTEXT; void NODE_TEST_WORKER_ID;
  // `bare`: the comparison's own launch, untouched - the transparency pilots hold every observed mode's run to it.
  if (ctx.mode === 'bare') { ctx.launch = { file, args: [...args], added: [] }; return keep(realSpawn.call(this, file, args, { ...options, env: unmarked })); }
  const observe = path.join(path.dirname(args[at + 1]), 'observe');
  const env = {
    ...unmarked, STRICT_OBSERVE_DIR: observe, STRICT_OBSERVE_NAME: 'main', STRICT_OBSERVE_MODE: ctx.mode, STRICT_PERTURB: ctx.strictPerturb ? JSON.stringify(ctx.strictPerturb) : '', STRICT_PLUGIN_TREE: ctx.tree,
  };
  if (ctx.omit && ctx.omit.length) env.STRICT_OBSERVE_OMIT = ctx.omit.join(',');
  const bracketed = ['--require', BOOT, '--require', PRELOAD, '--require', BOUNDARIES, ...args.slice(2)];
  ctx.launch = { file, args: bracketed, added: ['STRICT_OBSERVE_DIR', 'STRICT_OBSERVE_NAME', 'STRICT_OBSERVE_MODE', 'STRICT_PERTURB', 'STRICT_PLUGIN_TREE', ...(env.STRICT_OBSERVE_OMIT ? ['STRICT_OBSERVE_OMIT'] : [])] };
  return keep(realSpawn.call(this, file, bracketed, { ...options, env }));
}
if (require.cache[require.resolve('./create-ordered-comparison.js')]) throw new Error('strict-page-runner.js must be required before create-ordered-comparison.js');
childProcess.spawn = strictSpawn;
let comparison;
try { comparison = require('./create-ordered-comparison.js'); } finally { childProcess.spawn = realSpawn; }
const { SCENARIOS, SUPPLEMENTAL, runOnce, differences, mayKeepRecord } = comparison;
const completeness = require('./strict-page-completeness.js');
const attribution = require('./strict-page-attribution.js');
const effects = require('./strict-page-effects.js');
const rules = require('./strict-page-rules.js');

// ---- one run, kept -----------------------------------------------------------------------------------------------------------------------
const readLines = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : null);

/** The observer's sequences of a kept run: { <process name>: { <thread>: [entry] } }. */
function observations(harness) {
  const dir = path.join(harness, 'observe');
  const out = {};
  if (!fs.existsSync(dir)) return out;
  for (const name of fs.readdirSync(dir).sort()) {
    const m = /^(.+)-(\d+)\.jsonl$/.exec(name);
    if (!m) continue;
    (out[m[1]] = out[m[1]] || {})[m[2]] = readLines(path.join(dir, name));
  }
  return out;
}

/** The physical proof lines of a kept run (helpers/strict-page-boot.js): { <process name>: { <thread>: [[ordinal, pid, fd, identity, bytes]] } }. */
function proofs(dir) {
  const at = path.join(dir, 'proof');
  const out = {};
  if (!fs.existsSync(at)) return out;
  for (const name of fs.readdirSync(at).sort()) {
    const m = /^(.+)-(\d+)\.jsonl$/.exec(name);
    if (m) (out[m[1]] = out[m[1]] || {})[m[2]] = readLines(path.join(at, name));
  }
  return out;
}

/** Loads a kept run back from its receipt folder (what the judge reads; nothing of the live run is used). */
function loadRun(dir) {
  const result = JSON.parse(fs.readFileSync(path.join(dir, 'result.json'), 'utf8'));
  const harness = path.join(dir, 'harness');
  const traceFiles = {};
  if (fs.existsSync(harness)) {
    for (const name of fs.readdirSync(harness).sort()) {
      const m = /^trace\.jsonl(?:\.((?:run|record)-\d+(?:\.(?:run|record)-\d+)*))?$/.exec(name);
      if (m) traceFiles[m[1] || 'main'] = readLines(path.join(harness, name));
    }
  }
  const raw = (n) => (fs.existsSync(path.join(dir, n)) ? fs.readFileSync(path.join(dir, n)) : null);
  return {
    dir, result, traces: traceFiles, observe: observations(harness), proof: proofs(dir),
    log: fs.existsSync(path.join(harness, 'log.json')) ? JSON.parse(fs.readFileSync(path.join(harness, 'log.json'), 'utf8')) : null,
    attempts: readLines(path.join(harness, 'log.json.attempts')) || [],
    stdout: raw('stdout.bin'), stderr: raw('stderr.bin'), launch: result.launch,
    snapshot: fs.existsSync(path.join(dir, 'snapshot.json')) ? JSON.parse(fs.readFileSync(path.join(dir, 'snapshot.json'), 'utf8')) : null,
  };
}

// Every file of the case folder's work, config and temp folders, by its raw bytes (no token, no renaming): the candidates must leave the
// same. A folder that is there and cannot be read fails the run rather than leaving its files out (helpers/strict-page-completeness.js).
const { snapshotOf } = completeness;

// The named Windows fallback's end, proved after the process has exited: each process id the PowerShell helper's thread answered with
// (strict-page-boundaries.js `["o","port","answer",{pid}]`) is looked for until it is gone, for at most the helper's own end bound.
async function drainOf(harness) {
  const out = [];
  for (const threads of Object.values(observations(harness))) {
    for (const seq of Object.values(threads)) {
      for (const entry of seq || []) {
        const m = entry[0] === 'o' && entry[1] === 'port' && entry[2] === 'answer' && entry[3] && entry[3][0] === 'o' ? entry[3][3] : null;
        if (!(m && m.length === 1 && m[0][0] === 'pid' && m[0][2][0] === 'n')) continue;
        const pid = Number(m[0][2][1]);
        const started = Date.now();
        let gone = false;
        while (!gone && Date.now() - started < 5000) {
          try { process.kill(pid, 0); await new Promise((r) => setTimeout(r, 50)); } catch (err) { gone = err.code === 'ESRCH'; if (!gone) break; }
        }
        out.push({ pid: String(pid), gone, ms: Date.now() - started });
      }
    }
  }
  return out;
}

// `fallback`: the run is the record's named Windows fallback, so its root must hold a name the ACL tools cannot be given (the judge accepts
// the PowerShell helper only for a run named so, under such a root, and only with each helper's end proved: `drain`).
async function runKept(sc, tree, root, dir, opts = {}) {
  if (!opts.fallback) return keep(sc, tree, root, dir, opts);
  if (!/[^\x00-\x7f]/.test(path.resolve(root))) throw new Error('the named fallback needs a root outside ASCII');
  // Node 22's native `fs.cpSync` folder copy (taken when no `filter` is given) ends this whole process on Windows for a path outside ASCII,
  // with exit 0xC0000409 and no message: https://github.com/nodejs/node/issues/54476, https://github.com/nodejs/node/issues/63970. The
  // named fallback's root must be outside ASCII, and the unchanged `runOnce` copies the case's seed under it with `cpSync`, so for these
  // runs only, and only in this process, each copy is given an accept-all filter: Node then takes its JavaScript copy (the one Node 20
  // always uses) and the same files arrive. The child, its preload and the product are not touched.
  const real = fs.cpSync;
  fs.cpSync = function cpSync(src, dest, o) { return real.call(this, src, dest, { ...o, filter: (o && o.filter) || (() => true) }); };
  try { return await keep(sc, tree, root, dir, opts); } finally { fs.cpSync = real; }
}

async function keep(sc, tree, root, dir, { mode = 'full', strictPerturb, childPerturb, seed, omit, fallback = false } = {}) {
  const caseFile = path.resolve(path.join(root, 'harness', 'case.json'));
  const ctx = { tree, mode, strictPerturb: strictPerturb ? { ...strictPerturb } : null, omit: omit ? [...omit] : null };
  // The physical proof sits beside the harness folder (strict-page-boot.js), so it is emptied here, not by the comparison's own reset.
  fs.rmSync(path.join(root, 'proof'), { recursive: true, force: true, maxRetries: 5 });
  active.set(caseFile, ctx);
  const started = Date.now();
  let result;
  try { result = await runOnce(sc, tree, root, { perturb: childPerturb, seed }); } finally { active.delete(caseFile); }
  const named = fallback ? { fallback: true, root: path.resolve(root), drain: await drainOf(path.join(root, 'harness')) } : {};
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  fs.cpSync(path.join(root, 'harness'), path.join(dir, 'harness'), { recursive: true });
  if (fs.existsSync(path.join(root, 'proof'))) fs.cpSync(path.join(root, 'proof'), path.join(dir, 'proof'), { recursive: true });
  for (const top of ['work', 'config', 'tmp']) if (fs.existsSync(path.join(root, top))) fs.cpSync(path.join(root, top), path.join(dir, 'snapshot', top), { recursive: true });
  fs.writeFileSync(path.join(dir, 'snapshot.json'), JSON.stringify(snapshotOf(root)));
  fs.writeFileSync(path.join(dir, 'stdout.bin'), Buffer.concat(ctx.raw ? ctx.raw.stdout : []));
  fs.writeFileSync(path.join(dir, 'stderr.bin'), Buffer.concat(ctx.raw ? ctx.raw.stderr : []));
  fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify({ ...result, key: sc.key, tree, mode, strictPerturb: strictPerturb || null, childPerturb: childPerturb || null, omit: omit ? [...omit] : null, launch: ctx.launch || null, ms: Date.now() - started, node: process.version, ...named }));
  return loadRun(dir);
}

// ---- judging ----------------------------------------------------------------------------------------------------------------------------
// Each check is asked of the plan before it is evaluated (helpers/strict-page-rules.js), so a switch-off is a rule that never ran, not a
// rejection filtered away afterwards. The phases run in their order: each run complete on its own; where each record event came from and
// whether its rule allows it; what the record holds against what was sent; the two candidate runs the same; the comparison's own floor;
// then the parent against the candidate, event by event.
const legacyFloor = (sc, base, head, P, side) => {
  if (!P.on('floor.differences')) return null;
  const floor = differences(sc, base.result, head.result);
  return floor.length ? P.reject('floor.differences', { event: JSON.stringify(floor[0]).slice(0, 600), side, why: `${floor.length} difference(s) the comparison itself finds` }) : null;
};

/**
 * The verdict on one scenario's three kept runs: { ok, rejection: null | { check, rule, event, side, phase, why }, checks: [...] }. The first
 * failed check is the rejection; the checks after it are still listed, so a receipt says everything that was wrong.
 */
function judgeTriple(sc, c1, c2, p, { P = rules.planFromEnv() } = {}) {
  const checks = [];
  const add = (r) => { if (r) checks.push(r); };
  for (const [side, run] of [['candidate', c1], ['candidate-again', c2], ['parent', p]]) for (const r of completeness.complete(sc, run, { P, side })) add(r);
  const eligible = mayKeepRecord(sc);
  const lc = attribution.ledger(sc, c1, { P, side: 'candidate', eligible });
  const lp = attribution.ledger(sc, p, { P, side: 'parent', eligible: false });
  for (const r of lc.rejections) add(r);
  for (const r of lp.rejections) add(r);
  for (const r of effects.recordContents(sc, c1, { P, side: 'candidate', eligible, ledger: lc, record: attribution.recordOf(sc, c1) })) add(r);
  for (const r of effects.recordContents(sc, p, { P, side: 'parent', eligible: false, ledger: lp, record: attribution.recordOf(sc, p) })) add(r);
  add(completeness.sameRun(c1, c2, { P }));
  add(legacyFloor(sc, p, c1, P, 'candidate'));
  add(attribution.compare(sc, p, c1, { P, eligible }));
  return { ok: checks.length === 0, rejection: checks[0] || null, checks };
}

/** One control: the changed run against the unchanged one, both of one tree (no record is the other side's). */
function judgeControl(sc, plain, changed, { P = rules.planFromEnv() } = {}) {
  const checks = [];
  const add = (r) => { if (r) checks.push(r); };
  for (const r of completeness.complete(sc, changed, { P, side: 'changed' })) add(r);
  const eligible = mayKeepRecord(sc);
  const lc = attribution.ledger(sc, changed, { P, side: 'changed', eligible });
  for (const r of lc.rejections) add(r);
  for (const r of effects.recordContents(sc, changed, { P, side: 'changed', eligible, ledger: lc, record: attribution.recordOf(sc, changed) })) add(r);
  add(attribution.compare(sc, plain, changed, { P, eligible, sameTree: true }));
  const legacy = differences(sc, plain.result, changed.result);
  return { ok: checks.length === 0, rejection: checks[0] || null, checks, legacy: legacy.length ? legacy[0] : null, counts: { ...P.counts }, omitted: P.omitted };
}

async function runTriple(sc, { baseTree, headTree, root, out, mode = 'full' }) {
  fs.mkdirSync(root, { recursive: true });
  fs.rmSync(path.join(root, 'seed'), { recursive: true, force: true, maxRetries: 5 });
  const c1 = await runKept(sc, headTree, root, path.join(out, 'candidate'), { mode });
  const c2 = await runKept(sc, headTree, root, path.join(out, 'candidate-again'), { mode });
  const p = await runKept(sc, baseTree, root, path.join(out, 'parent'), { mode });
  const verdict = judgeTriple(sc, c1, c2, p);
  fs.writeFileSync(path.join(out, 'verdict.json'), JSON.stringify({ key: sc.key, eligible: mayKeepRecord(sc), mode, node: process.version, ms: [c1, c2, p].map((r) => r.result.ms), ...verdict }, null, 1));
  return { key: sc.key, verdict, runs: { c1, c2, p } };
}

/** The verdict judged again from a receipt folder's kept bytes alone, with every rule (the manifest's replay). */
const replayOf = (sc, dir) => judgeTriple(sc, loadRun(path.join(dir, 'candidate')), loadRun(path.join(dir, 'candidate-again')), loadRun(path.join(dir, 'parent')), { P: rules.plan() });

/**
 * The transparency pilot of one scenario on one tree, one seed: the observer in full, without the inspector probe, installed but silent,
 * and not there at all. Everything the run itself did (harness files but the observer's own, streams, snapshot, exit) must be the same.
 */
async function parity(sc, { tree, root, out }) {
  fs.mkdirSync(root, { recursive: true });
  fs.rmSync(path.join(root, 'seed'), { recursive: true, force: true, maxRetries: 5 });
  const runs = {};
  for (const mode of ['full', 'noprobe', 'silent', 'bare']) runs[mode] = await runKept(sc, tree, root, path.join(out, mode), { mode });
  const differ = ['noprobe', 'silent', 'bare'].map((m) => [m, completeness.sameOriginal(runs.full, runs[m], { footprint: m === 'bare' ? runs.full.launch.added : [] })]).filter(([, r]) => r);
  // The full run must have observed something: an empty observation is as transparent as no observer, and proves nothing.
  const incomplete = completeness.complete(sc, runs.full, { P: rules.plan(), side: 'full' });
  const empty = !(runs.full.traces.main && runs.full.traces.main.length && runs.full.observe.main && runs.full.observe.main['0'] && runs.full.observe.main['0'].length) || Object.keys(runs.bare.observe).length !== 0;
  const ok = differ.length === 0 && incomplete.length === 0 && !empty;
  fs.writeFileSync(path.join(out, 'parity.json'), JSON.stringify({ key: sc.key, tree, node: process.version, ok, differ, incomplete, empty }, null, 1));
  return { ok, differ, incomplete, empty };
}

const slug = (key) => key.replace(/[:/]/g, '_');

// What a matrix may not run with: a rule left out, the observer's capture left out, or a perturbation of either kind.
const UNCHANGED = ['STRICT_PAGE_OMIT', 'STRICT_OBSERVE_OMIT', 'STRICT_PERTURB', 'STRICT_PAGE_DISABLE'];

async function matrix({ baseTree, headTree, scratch, out, only, jobs = 4, mode = 'full', onResult, stopOnFailure = true }) {
  const set = UNCHANGED.filter((k) => process.env[k]);
  if (set.length) throw new Error(`the matrix runs unchanged; unset ${set.join(', ')}`);
  const P = rules.plan();
  const chosen = completeness.selection(only ? [...SCENARIOS, ...SUPPLEMENTAL].filter((sc) => only.includes(sc.key)) : SCENARIOS, { only, P });
  const results = new Map();
  let next = 0;
  let stopped = null;
  const worker = async () => {
    for (;;) {
      if (stopped) return;
      const k = next;
      next += 1;
      if (k >= chosen.length) return;
      const sc = chosen[k];
      const n = String(k + 1).padStart(3, '0');
      const r = await runTriple(sc, { baseTree, headTree, root: path.join(scratch, String(k)), out: path.join(out, `${n}-${slug(sc.key)}`), mode });
      results.set(sc.key, r.verdict);
      if (onResult) onResult(sc, r.verdict);
      if (!r.verdict.ok && stopOnFailure) stopped = sc.key;
    }
  };
  await Promise.all(Array.from({ length: jobs }, worker));
  return { chosen: chosen.map((sc) => sc.key), results, stopped };
}

module.exports = {
  SCENARIOS, SUPPLEMENTAL, mayKeepRecord, runKept, loadRun, runTriple, judgeTriple, judgeControl, replayOf, matrix, parity, observations, proofs, slug, strictSpawn, active, UNCHANGED,
};

if (require.main === module) {
  const args = process.argv.slice(2);
  const opt = (name) => { const k = args.indexOf(name); return k >= 0 ? args[k + 1] : undefined; };
  if (!['matrix', 'parity'].includes(args[0]) || !opt('--base') || !opt('--head') || !opt('--out')) {
    process.stderr.write('usage: node strict-page-runner.js matrix|parity --base <commit> --head <commit> --out <folder> [--only <key,...>] [--jobs <n>] [--mode full|noprobe]\n');
    process.exit(2);
  }
  const { extractTree } = require('./cli-differential.js');
  const os = require('node:os');
  const cache = path.join(os.tmpdir(), 'strict-trees');
  const baseTree = extractTree(opt('--base'), cache).plugin;
  const headTree = extractTree(opt('--head'), cache).plugin;
  const out = path.resolve(opt('--out'));
  fs.mkdirSync(out, { recursive: true });
  const log = fs.openSync(path.join(out, 'progress.jsonl'), 'a');
  const only = opt('--only') ? opt('--only').split(',') : null;
  const base = { base: opt('--base'), head: opt('--head'), baseTree, headTree, node: process.version };
  const done = (summary, failed) => {
    fs.writeFileSync(path.join(out, 'summary.json'), JSON.stringify(summary, null, 1));
    process.stdout.write(`${JSON.stringify(summary)}\n`);
    process.exit(failed ? 1 : 0);
  };
  const crash = (e) => { process.stderr.write(`${e && e.stack}\n`); process.exit(2); };
  if (args[0] === 'parity') {
    // Each named scenario on both trees, one after the other; the first difference stops the pilot.
    (async () => {
      const chosen = completeness.selection([...SCENARIOS, ...SUPPLEMENTAL].filter((sc) => only && only.includes(sc.key)), { only, P: rules.plan() });
      let k = 0;
      for (const sc of chosen) {
        for (const [side, tree] of [['candidate', headTree], ['parent', baseTree]]) {
          k += 1;
          const r = await parity(sc, { tree, root: path.join(os.tmpdir(), 'strict-parity'), out: path.join(out, `${String(k).padStart(3, '0')}-${slug(sc.key)}-${side}`) });
          fs.writeSync(log, `${JSON.stringify({ key: sc.key, side, ok: r.ok, differ: r.differ, at: new Date().toISOString() })}\n`);
          process.stdout.write(`${r.ok ? 'parity' : 'DIFFERS'} ${sc.key} ${side}${r.ok ? '' : ` ${JSON.stringify(r.differ).slice(0, 400)}`}\n`);
          if (!r.ok) return done({ ...base, mode: 'parity', chosen: chosen.length, pilots: k, stopped: `${sc.key} ${side}` }, true);
        }
      }
      return done({ ...base, mode: 'parity', chosen: chosen.length, pilots: k, stopped: null }, false);
    })().catch(crash);
  } else {
    matrix({
      baseTree, headTree, scratch: path.join(os.tmpdir(), 'strict-runs'), out, only, jobs: Number(opt('--jobs') || 4), mode: opt('--mode') || 'full',
      onResult: (sc, v) => {
        fs.writeSync(log, `${JSON.stringify({ key: sc.key, ok: v.ok, rejection: v.rejection, at: new Date().toISOString() })}\n`);
        process.stdout.write(`${v.ok ? 'same' : 'REJECTED'} ${sc.key}${v.ok ? '' : ` ${JSON.stringify(v.rejection).slice(0, 400)}`}\n`);
      },
    }).then(({ chosen, results, stopped }) => {
      const same = [...results.values()].filter((v) => v.ok).length;
      // A stopped matrix is incomplete by design; a finished one must hold exactly its selection's receipts.
      const receipts = stopped ? [] : completeness.manifest(out, chosen, { P: rules.plan(), plan: { headTree, baseTree, node: process.version }, scenarios: [...SCENARIOS, ...SUPPLEMENTAL], replay: replayOf });
      done({ ...base, mode: opt('--mode') || 'full', chosen: chosen.length, judged: results.size, same, stopped, receipts }, stopped || same !== chosen.length || receipts.length > 0);
    }, crash);
  }
}