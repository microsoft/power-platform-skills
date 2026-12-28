'use strict';
// What a strict page comparison may not do without: the exact case list and receipts, every kept run complete, and the two candidate runs
// the same. A complete run reached every stage its route requires (said by the observer AND by the run's own independent evidence: its
// files, requests and cut), mirrored every trace line once, joined every launch to what it started and how it ended, kept a physical proof
// line for every descriptor and name its record rests on, and ended as its case says. Every check is a rule of helpers/strict-page-rules.js,
// asked before it is evaluated. Nothing here compares the parent with the candidate (strict-page-attribution.js): an equal silence on both
// sides is still a failure here, because a run that never reached a boundary has nothing to compare there.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const effects = require('./strict-page-effects.js');

const comparison = () => require('./create-ordered-comparison.js');
const MATRIX = { total: 92, eligible: 22, cases: 36, faults: 10 };
const SIDES = ['candidate', 'candidate-again', 'parent'];
// The fault cases of the matrix, written out here rather than read from the comparison, so a scenario list that lost or gained one is caught.
const FAULT_IDS = [
  'upload/placed-killed-after-batch', 'upload/placed-lost-batch', 'upload/placed-killed-after-publish', 'upload/placed-throttled', 'upload/placed-default-name',
  'upload/unplaced-killed-after-batch', 'upload/unplaced-lost-batch', 'upload/unplaced-throttled', 'upload/update-lost-batch', 'upload/turn-lost-batch',
];
const VERBS = ['upload', 'list', 'download', 'types', 'add-to-app', 'remove-from-app', 'delete', 'prepare-compiler-refresh'];
const ROUTES = ['script', 'dispatch'];
// Only an upload placing a fresh page in an app may keep a record (said again here, not borrowed from the comparison's own predicate).
const eligibleOf = (sc) => sc.entry === 'upload' && sc.argv.some((a) => a === '--add-to-sitemap' || a === '--add-to-sitemap=true') && sc.argv.includes('--app-id') && !sc.argv.includes('--page-id') && !sc.argv.includes('--turn-id');
const verbOf = (sc) => (sc.entry === 'upload' ? 'upload' : sc.argv[0]);

class ManifestError extends Error {
  constructor(rejection) { super(`${rejection.check}: ${rejection.why}`); this.rejection = rejection; }
}

/** The ordered keys of the matrix, derived from the pinned case list and the fault ids above, each case on both routes. */
function expectedKeys() {
  const { CASES } = require('./page-dispatch-pins.js');
  return [...CASES.map((c) => c.id), ...FAULT_IDS].flatMap((id) => ROUTES.map((r) => `${r}:${id}`));
}

/**
 * The scenarios a matrix runs. With no `only`, exactly the 92 ordered scenarios, in order, 22 of them eligible, every verb on both routes,
 * both throttled creates, and the supplemental pair apart from them; with `only`, each named key once, all of the matrix or all of the
 * supplemental pair, never a mix and never none. Anything else throws a ManifestError.
 */
function selection(list, { only, P }) {
  const { SCENARIOS, SUPPLEMENTAL } = comparison();
  const fail = (why) => { throw new ManifestError(P.reject('man.selection', { event: 'selection', side: 'matrix', why })); };
  if (!P.on('man.selection')) return list;
  const keys = list.map((sc) => sc.key);
  if (new Set(keys).size !== keys.length) fail('a scenario is listed twice');
  if (!only) {
    const want = expectedKeys();
    if (want.length !== MATRIX.total || JSON.stringify(keys) !== JSON.stringify(want)) fail(`${keys.length} scenarios that are not the ${MATRIX.total} ordered keys`);
    const eligible = list.filter(eligibleOf).length;
    if (eligible !== MATRIX.eligible || list.length - eligible !== MATRIX.total - MATRIX.eligible) fail(`${eligible} eligible of ${list.length}`);
    for (const route of ROUTES) for (const verb of VERBS) if (!list.some((sc) => sc.route === route && verbOf(sc) === verb)) fail(`no ${verb} on the ${route} route`);
    if (list.filter((sc) => sc.throttleBatches).length !== 4) fail('the two throttled creates are not on both routes');
    if (SUPPLEMENTAL.some((sc) => keys.includes(sc.key))) fail('the supplemental pair inside the matrix');
    return list;
  }
  if (!Array.isArray(only) || only.length === 0) fail('an empty selection');
  if (new Set(only).size !== only.length) fail('a key named twice');
  const known = (set, k) => set.some((sc) => sc.key === k);
  const unknown = only.filter((k) => !known(SCENARIOS, k) && !known(SUPPLEMENTAL, k));
  if (unknown.length) fail(`unknown ${unknown.join(', ')}`);
  if (only.some((k) => known(SCENARIOS, k)) && only.some((k) => known(SUPPLEMENTAL, k))) fail('the matrix and the supplemental pair mixed');
  if (list.length !== only.length || only.some((k) => !keys.includes(k))) fail('the selection is not the scenarios named');
  return list;
}

const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return undefined; } };
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
function filesUnder(dir, rel = '') {
  const at = path.join(dir, rel);
  if (!fs.existsSync(at)) return [];
  return fs.readdirSync(at).sort().flatMap((n) => (fs.statSync(path.join(at, n)).isDirectory() ? filesUnder(dir, path.join(rel, n)) : [path.join(rel, n)]));
}
// Every file of a kept snapshot by its raw bytes, as strict-page-runner.js snapshotOf writes it from the live folders.
function snapshotOf(root) {
  const out = [];
  const walk = (at, rel) => {
    let names;
    try { names = fs.readdirSync(at).sort(); } catch (e) { if (e.code === 'ENOENT') return; throw e; }
    for (const name of names) {
      const abs = path.join(at, name);
      const st = fs.lstatSync(abs);
      if (st.isDirectory()) { out.push([`${rel}/${name}/`]); walk(abs, `${rel}/${name}`); } else out.push([`${rel}/${name}`, st.size, crypto.createHash('sha256').update(fs.readFileSync(abs)).digest('hex')]);
    }
  };
  for (const top of ['work', 'config', 'tmp']) walk(path.join(root, top), top);
  return out;
}
// What every kept side must hold, whatever it did: its result, both raw streams (empty is valid), its snapshot, the main trace, the
// observer's main sequence and the service log. The attempts file and the physical proof files are owed only by a side that did what they
// record (`owed` below).
const ARTIFACTS = ['result.json', 'stdout.bin', 'stderr.bin', 'snapshot.json', path.join('harness', 'trace.jsonl'), path.join('harness', 'observe', 'main-0.jsonl'), path.join('harness', 'log.json')];
// The trace files and observer sequences of a side, named as strict-page-runner.js loadRun reads them: `trace.jsonl`, `trace.jsonl.run-1`,
// `trace.jsonl.run-1.record-2`, ...; `observe/main-0.jsonl`, `observe/run-1-3.jsonl` (process name, then thread).
const TRACE_FILE = /^trace\.jsonl(?:\.(?:run|record)-\d+(?:\.(?:run|record)-\d+)*)?$/;
const SEQUENCE_FILE = /^(.+)-(\d+)\.jsonl$/;
// A capture (helpers/strict-page-boot.js) is `['c', ordinal, class, op, target, fdArg, extra, outcome]`, e.g.
//   ["c",8,"public","lstatSync","<ROOT>/work/prompt.txt",null,null,"ok"]
// It rests on a physical proof line when it names a descriptor (fdArg not null) or is one of the name calls the proof records - whatever
// its outcome, so a failed open still owes its line.
const PROVED_BY_NAME = new Set(['openSync', 'unlinkSync', 'lstatSync']);

// One JSON value per line, or the reason the file cannot be read as that: missing, unreadable or malformed evidence is never "nothing".
function jsonLinesOf(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) { return { why: `unreadable ${e.code}` }; }
  const rows = [];
  for (const line of text.split('\n')) {
    if (!line) continue;
    try { rows.push(JSON.parse(line)); } catch { return { why: 'a line that is not JSON' }; }
  }
  return { rows, bytes: text.length };
}

/**
 * What one side owes beyond ARTIFACTS, decided only from that side's own log, traces and observer sequences (never from a scenario's name,
 * another side, or the file being asked for): answers [[path relative to the side, why]] for every owed file missing, empty or malformed,
 * every file kept that nothing owes, and every piece of evidence the decision could not be read from.
 *   attempts: owed, nonempty, one request object per line, when the service logged a request or any trace dispatched one (an interrupted
 *   attempt included); a run that did neither keeps none, not even an empty file.
 *   proof/<f>.jsonl: owed, nonempty, for each observer sequence observe/<f>.jsonl with a capture that rests on a proof line; no other.
 */
function owed(side) {
  const out = [];
  const harness = path.join(side, 'harness');
  const log = path.join(harness, 'log.json');
  let requests = null;
  if (fs.existsSync(log)) {
    const v = readJson(log);
    if (isObj(v) && Array.isArray(v.requests)) requests = v.requests.length; else out.push(['harness/log.json', 'the service log has no list of requests']);
  }
  let dispatched = 0;
  let traced = true;
  for (const name of fs.existsSync(harness) ? fs.readdirSync(harness).filter((n) => TRACE_FILE.test(n)).sort() : []) {
    const t = jsonLinesOf(path.join(harness, name));
    const bad = t.why || (t.rows.some((e) => !Array.isArray(e)) && 'a line that is not a trace event');
    if (bad) { out.push([`harness/${name}`, `a trace the attempts cannot be decided from: ${bad}`]); traced = false; continue; }
    dispatched += t.rows.filter((e) => e[2] === 'dispatch').length;
  }
  const attempts = path.join(harness, 'log.json.attempts');
  if (requests !== null && traced && fs.existsSync(path.join(harness, 'trace.jsonl'))) {
    const requesting = requests > 0 || dispatched > 0;
    if (requesting && !fs.existsSync(attempts)) out.push(['harness/log.json.attempts', `${requests} logged and ${dispatched} dispatched requests and no attempts`]);
    else if (requesting) {
      const a = jsonLinesOf(attempts);
      if (a.why || !a.rows.length || !a.rows.every(isObj)) out.push(['harness/log.json.attempts', `not a list of attempts: ${a.why || 'empty or not one object per line'}`]);
    } else if (fs.existsSync(attempts)) out.push(['harness/log.json.attempts', 'attempts kept by a run that logged and dispatched no request']);
  }
  const observeDir = path.join(harness, 'observe');
  const proofDir = path.join(side, 'proof');
  const due = new Set();
  let decided = true;
  for (const name of fs.existsSync(observeDir) ? fs.readdirSync(observeDir).filter((n) => SEQUENCE_FILE.test(n)).sort() : []) {
    const s = jsonLinesOf(path.join(observeDir, name));
    const captures = s.why ? [] : s.rows.filter((e) => Array.isArray(e) && e[0] === 'c');
    const bad = s.why || (captures.some((e) => e.length !== 8 || typeof e[3] !== 'string' || e[5] === undefined) && 'a capture that is not well formed');
    if (bad) { out.push([`harness/observe/${name}`, `a sequence the proof cannot be decided from: ${bad}`]); decided = false; continue; }
    if (captures.some((e) => e[5] !== null || PROVED_BY_NAME.has(e[3]))) due.add(name);
  }
  if (!decided) return out;
  const kept = fs.existsSync(proofDir) ? fs.readdirSync(proofDir).sort() : [];
  // No proof folder at all where proof is owed: one finding for the folder, as a lost folder is one loss.
  if (due.size && !fs.existsSync(proofDir)) return [...out, ['proof', 'no physical proof']];
  for (const name of due) {
    if (!kept.includes(name)) { out.push([`proof/${name}`, 'a capture rests on this proof and it is missing']); continue; }
    const p = jsonLinesOf(path.join(proofDir, name));
    if (p.why || !p.rows.length) out.push([`proof/${name}`, `not a physical proof: ${p.why || 'empty'}`]);
  }
  for (const name of kept) if (!due.has(name)) out.push([`proof/${name}`, 'a proof no capture of this run rests on']);
  return out;
}

/**
 * A receipts folder against the scenarios it must hold, read back from bytes: one folder per scenario in order, each with exactly its three
 * sides and its verdict, every result bound to its plan (key, tree, eligibility, mode, runtime, an unchanged launch), every artifact there
 * and exactly the attempts and proof the side owes (`owed`),
 * every snapshot hash recomputed, and the verdict replayed by the full judge from the kept bytes (`replay(sc, dir) -> verdict`).
 * `plan`: { headTree, baseTree, node }. Answers [rejection].
 */
function manifest(out, chosen, { P, plan, replay, scenarios }) {
  const problems = [];
  const R = (id, event, why) => problems.push(P.reject(id, { event, side: 'matrix', why }));
  const slug = (key) => key.replace(/[:/]/g, '_');
  const expected = chosen.map((k, i) => `${String(i + 1).padStart(3, '0')}-${slug(k)}`);
  const found = fs.existsSync(out) ? fs.readdirSync(out).filter((n) => fs.statSync(path.join(out, n)).isDirectory()).sort() : [];
  if (P.on('man.sides')) {
    for (const name of found) if (!expected.includes(name)) R('man.sides', name, 'a receipt that is not of the selection');
    for (const name of expected) {
      if (!found.includes(name)) { R('man.sides', name, 'no receipt'); continue; }
      const sides = fs.readdirSync(path.join(out, name)).filter((n) => fs.statSync(path.join(out, name, n)).isDirectory()).sort();
      if (JSON.stringify(sides) !== JSON.stringify([...SIDES].sort())) R('man.sides', name, `sides ${sides.join(', ')}`);
    }
  }
  chosen.forEach((key, i) => {
    const name = expected[i];
    const dir = path.join(out, name);
    if (!fs.existsSync(dir)) return;
    const sc = scenarios.find((s) => s.key === key);
    const verdict = readJson(path.join(dir, 'verdict.json'));
    const results = Object.fromEntries(SIDES.map((s) => [s, readJson(path.join(dir, s, 'result.json'))]));
    if (P.on('man.schema')) {
      const vOk = isObj(verdict) && typeof verdict.key === 'string' && typeof verdict.eligible === 'boolean' && typeof verdict.mode === 'string' && typeof verdict.node === 'string'
        && typeof verdict.ok === 'boolean' && (verdict.rejection === null || isObj(verdict.rejection)) && Array.isArray(verdict.checks);
      if (!vOk) R('man.schema', `${name}/verdict.json`, 'not a verdict');
      for (const s of SIDES) {
        const r = results[s];
        const rOk = isObj(r) && typeof r.key === 'string' && typeof r.tree === 'string' && typeof r.mode === 'string' && isObj(r.exit) && Array.isArray(r.files) && typeof r.node === 'string' && isObj(r.launch);
        if (!rOk) R('man.schema', `${name}/${s}/result.json`, 'not a kept result');
      }
    }
    if (P.on('man.binding') && isObj(verdict)) {
      const trees = { candidate: plan.headTree, 'candidate-again': plan.headTree, parent: plan.baseTree };
      if (verdict.key !== key || verdict.eligible !== eligibleOf(sc) || verdict.mode !== 'full' || verdict.node !== plan.node) R('man.binding', `${name}/verdict.json`, 'the verdict is not bound to its planned case, eligibility, mode and runtime');
      const seen = new Set();
      for (const s of SIDES) {
        const r = results[s];
        if (!isObj(r)) continue;
        const launch = isObj(r.launch) ? r.launch : {};
        const unchanged = Array.isArray(launch.args) && launch.args.includes(path.join(__dirname, 'page-upload-rerun-child.js')) && Array.isArray(launch.added)
          && !launch.added.some((v) => /OMIT|PERTURB_ON/.test(v)) && r.strictPerturb === null && r.childPerturb === null && !r.omit;
        if (r.key !== key || r.tree !== trees[s] || r.mode !== 'full' || r.node !== plan.node || !unchanged) R('man.binding', `${name}/${s}/result.json`, 'the result is not bound to its planned case, tree, mode, runtime and an unchanged launch');
        // One run is one process: its physical proof lines carry its process id and the identities of the files it made, so two sides whose
        // proof bytes are the same are one run bound twice. (The side's own name is not part of this: it is what a copy changes.)
        const proofHash = crypto.createHash('sha256');
        for (const f of filesUnder(path.join(dir, s), 'proof')) proofHash.update(f).update(fs.readFileSync(path.join(dir, s, f)));
        const id = JSON.stringify([r.ms, r.exit, proofHash.digest('hex')]);
        if (seen.has(id)) R('man.binding', `${name}/${s}`, 'a result bound twice');
        seen.add(id);
      }
    }
    if (P.on('man.verdict') && isObj(verdict) && !(verdict.ok === true && verdict.rejection === null && Array.isArray(verdict.checks) && verdict.checks.length === 0)) R('man.verdict', `${name}/verdict.json`, 'the verdict is not a pass');
    if (P.on('man.artifacts')) {
      for (const s of SIDES) {
        for (const a of ARTIFACTS) if (!fs.existsSync(path.join(dir, s, a))) R('man.artifacts', `${name}/${s}/${a.replace(/\\/g, '/')}`, 'a required artifact is missing');
        for (const [rel, why] of owed(path.join(dir, s))) R('man.artifacts', `${name}/${s}/${rel}`, why);
      }
    }
    if (P.on('man.digest')) {
      for (const s of SIDES) {
        const kept = readJson(path.join(dir, s, 'snapshot.json'));
        let again;
        try { again = snapshotOf(path.join(dir, s, 'snapshot')); } catch (e) { again = `unreadable ${e.code}`; }
        if (JSON.stringify(kept) !== JSON.stringify(again)) R('man.digest', `${name}/${s}/snapshot.json`, 'the snapshot is not the kept files');
        const r = results[s];
        if (isObj(r) && Array.isArray(again) && Array.isArray(r.files) && !r.files.every((f) => typeof f === 'string')) R('man.digest', `${name}/${s}/result.json`, 'the result names files it could not have');
      }
    }
    if (P.on('man.replay') && replay) {
      let again;
      try { again = replay(sc, dir); } catch (e) { again = { ok: false, rejection: { check: 'replay threw', why: String(e && e.message) }, checks: [] }; }
      if (!(again.ok === true && again.rejection === null && again.checks.length === 0) || !isObj(verdict) || JSON.stringify([verdict.ok, verdict.rejection]) !== JSON.stringify([again.ok, again.rejection])) {
        R('man.replay', `${name}/verdict.json`, `the judge replayed from the kept bytes says ${JSON.stringify(again.rejection).slice(0, 300)}`);
      }
    }
  });
  return problems;
}

const seqOf = (run, name, thread) => (run.observe[name] && run.observe[name][thread]) || [];
const notesIn = (seq, kind) => seq.filter((e) => e[0] === 'o' && e[1] === kind);
const bkey = (e) => e.slice(2, 5).join(' ');

/** Every check of one kept run that does not need the other side. `opts`: { P, side }. */
function complete(sc, run, { P, side }) {
  const out = [];
  const R = (id, event, why) => out.push(P.reject(id, { event, side, why }));
  if (P.on('run.service') && !(run.log && run.result.service && effects.serviceOf(run).present)) R('run.service', 'log.json', 'the fake service left no readable log or no record of its own');

  const processes = [...new Set([...Object.keys(run.traces), ...Object.keys(run.observe)])].sort();
  for (const name of processes) {
    const file = run.traces[name];
    if (!run.observe[name]) { if (P.on('run.mirror')) R('run.mirror', name, 'a trace and no observer sequence'); continue; }
    const written = file || [];
    const threads = [...new Set([...Object.keys(run.observe[name]).map(Number), ...written.map((e) => e[1])])].sort((a, b) => a - b);
    for (const t of threads) {
      const seq = seqOf(run, name, String(t));
      if (P.on('run.worker-install')) {
        // Each thread's own observer: booted first, its trace taps on, the file system put back, and finished installing.
        const install = notesIn(seq, 'install')[0];
        const ok = install && install[2].taps && install[2].taps.openSync && install[2].taps.writeSync && install[2].traceFd && install[2].restored;
        if (!seq[0] || seq[0][0] !== 'o' || seq[0][1] !== 'boot') R('run.worker-install', `${name}/${t}`, 'the thread did not start with the observer');
        else if (written.some((e) => e[1] === t) && !ok) R('run.worker-install', `${name}/${t}`, 'the observer did not tap the trace and restore the file system');
        else if (written.some((e) => e[1] === t) && !notesIn(seq, 'installed').length) R('run.worker-install', `${name}/${t}`, 'the observer never finished installing');
      }
      if (P.on('run.mirror')) {
        // Each thread numbers its own lines from 1 and they share one file (a worker's lines sit between the main thread's, e.g.
        // [1326,0,"worker",...] then [1,1,"load",...]), so the check is per thread: what a thread mirrored, in its order, is what it wrote.
        const mirrored = seq.filter((e) => e[0] === 't').map((e) => JSON.parse(e[1]));
        const own = written.filter((e) => e[1] === t);
        if (JSON.stringify(mirrored) !== JSON.stringify(own)) R('run.mirror', `${name}/${t}`, `${mirrored.length} lines mirrored, ${own.length} written`);
        else if (own.some((e, i) => e[0] !== 1 + i)) R('run.mirror', `${name}/${t}`, 'the trace\'s ordinals are not contiguous');
      }
      if (P.on('run.proof')) {
        // Every descriptor or name capture has exactly one proof line by its ordinal, written by one real process, naming the same descriptor;
        // a proof line no capture asked for is not proof of anything.
        const lines = ((run.proof && run.proof[name] && run.proof[name][String(t)]) || []);
        const byOrd = new Map();
        let bad = null;
        for (const p of lines) { if (byOrd.has(p[0])) bad = bad || `proof ordinal ${p[0]} twice`; byOrd.set(p[0], p); }
        const pids = new Set(lines.map((p) => p[1]));
        if (pids.size > 1) bad = bad || 'proof from more than one process';
        const wanted = seq.filter((e) => e[0] === 'c' && (e[5] !== null || /^(?:open|unlink|lstat)Sync$/.test(e[3])));
        for (const c of wanted) {
          const p = byOrd.get(c[1]);
          if (!p) { bad = bad || `no proof for capture ${c[1]} (${c[3]})`; continue; }
          byOrd.delete(c[1]);
          if (c[5] !== null && p[2] !== c[5]) bad = bad || `proof ${c[1]} names descriptor ${p[2]}, the call ${c[5]}`;
        }
        if (byOrd.size) bad = bad || `${byOrd.size} proof line(s) no capture asked for`;
        if (bad) R('run.proof', `${name}/${t}`, bad);
      }
    }
    if (!file && name !== 'main' && P.on('run.mirror')) R('run.mirror', name, 'observed and wrote no trace');
  }
  if ((!run.traces.main || !run.traces.main.length) && P.on('run.mirror')) R('run.mirror', 'main', 'no trace of the run');

  // ---- the launch graph -----------------------------------------------------------------------------------------------------------
  for (const name of processes) {
    for (const [t, seq] of Object.entries(run.observe[name] || {})) {
      const where = `${name}/${t}`;
      const launches = notesIn(seq, 'launch');
      for (const l of launches) {
        const call = l[2];
        const done = (seq || []).find((e) => e[0] === 'o' && e[1] === 'launched' && e[2] === call);
        if (P.on('launch.outcome') && !done) R('launch.outcome', `${where} ${call}`, 'a launch with no outcome');
        if (l[3] === 'Worker' && done && done[4] === 'returned') {
          const thread = (seq || []).find((e) => e[0] === 'o' && e[1] === 'thread' && e[2] === call);
          if (P.on('launch.thread') && !(thread && run.observe[name][String(thread[3])])) { R('launch.thread', `${where} ${call}`, 'a Worker with no thread of its own that reported'); continue; }
          // The thread's own end: an exit or error of the Worker, or the end of its whole process (a helper that ends with it). Only the main
          // thread's own end counts: a worker writes its own [n,<thread>,"exit",0] line, which says nothing about the process.
          const ended = (seq || []).some((e) => e[0] === 'o' && e[1] === 'ended' && e[2] === call);
          const processEnded = name === 'main' ? run.traces.main && run.traces.main.some((e) => e[1] === 0 && (e[2] === 'exit' || e[2] === 'kill' || e[2] === 'sigint')) : true;
          if (P.on('launch.terminal') && !ended && !processEnded) R('launch.terminal', `${where} ${call}`, 'a Worker with no end');
        }
      }
      if (P.on('launch.reverse')) {
        // Every thread the process has beyond its main one was started by a Worker launch of this process.
        for (const other of Object.keys(run.observe[name])) {
          if (other === '0' || t !== '0') continue;
          const started = Object.values(run.observe[name]).some((s) => (s || []).some((e) => e[0] === 'o' && e[1] === 'thread' && String(e[3]) === other));
          if (!started) R('launch.reverse', `${name}/${other}`, 'a thread no Worker launch started');
        }
      }
      for (const inject of notesIn(seq, 'inject')) if (P.on('launch.injected') && !run.observe[inject[3]]) R('launch.injected', `${where} ${inject[3]}`, 'a started process that never reported');
    }
  }
  if (P.on('launch.injected')) {
    for (const name of processes) {
      if (name === 'main') continue;
      const parent = name.includes('.') ? name.slice(0, name.lastIndexOf('.')) : 'main';
      const started = Object.values(run.observe[parent] || {}).some((seq) => notesIn(seq || [], 'inject').some((e) => e[3] === name));
      if (!started) R('launch.injected', name, 'reported without being started by the observer');
    }
  }
  if (P.on('launch.outlived') && run.result.outlived) R('launch.outlived', 'outlived', `${run.result.outlived} process(es) outlived the run`);

  // ---- the stages the run reached -------------------------------------------------------------------------------------------------
  const main = seqOf(run, 'main', '0');
  const b = main.filter((e) => e[0] === 'o' && e[1] === 'b');
  const probes = notesIn(main, 'probe');
  const t = run.traces.main || [];
  const dispatched = t.some((e) => e[2] === 'dispatch');
  const has = (k) => b.some((e) => bkey(e) === k);
  if (sc.route === 'dispatch' && run.result.mode !== 'noprobe') {
    const located = probes.find((e) => e[2] === 'located');
    if (P.on('stage.located') && (!located || located.slice(3).some((v) => v !== true) || probes.some((e) => e[2] === 'interference' || e[2] === 'unreadable'))) R('stage.located', 'probe located', 'the dispatcher\'s entry and ports were not located, or the probe was interfered with');
    if (P.on('stage.dispatcher') && !has('dispatcher call runPageLine')) R('stage.dispatcher', 'dispatcher call runPageLine', 'the dispatcher was never called');
    const entry = probes.find((e) => e[2] === 'entry');
    if (P.on('stage.entry') && !(entry && probes.some((e) => e[2] === 'hit' && e[3] === 'entry' && e[4] === 'ok'))) R('stage.entry', 'probe hit entry', 'the dispatcher\'s entry was never witnessed');
    const op = entry && Array.isArray(entry[3]) && entry[3][0] && entry[3][0][0] === 's' ? entry[3][0][1] : null;
    if (op === 'page.upload') {
      // The dispatcher's ports, before the engine is made: both hits, and exactly its four members.
      const hit = main.findIndex((e) => e[0] === 'o' && e[1] === 'probe' && e[2] === 'hit' && e[3] === 'ports' && e[4] === 'ok');
      const engine = main.findIndex((e) => e[0] === 'o' && e[1] === 'b' && (e[2] === 'environment' || e[2] === 'sdk') && e[3] === 'call');
      if (P.on('stage.ports-hit') && (hit < 0 || (engine >= 0 && hit > engine))) R('stage.ports-hit', 'probe hit ports', 'the dispatcher\'s ports were not witnessed before the engine was made');
      const ports = probes.find((e) => e[2] === 'ports');
      const names = ports && ports[3] && ports[3][0] === 'o' ? ports[3][3].map((m) => m[0]) : [];
      if (P.on('stage.ports-members') && JSON.stringify(names) !== JSON.stringify(['environment', 'files', 'early', 'settle'])) R('stage.ports-members', 'probe ports', `ports members ${names.join(', ')}`);
      // The code file the run read (its own trace) was read through the files port, and the marker store was opened through it.
      const readCode = t.some((e) => e[2] === 'fs' && /^readFileSync$/.test(e[3]) && /^<ROOT>\/work\//.test(String(e[4])));
      if (P.on('stage.files-port') && readCode && !(has('upload call filesPort') && b.some((e) => e[2] === 'files' && e[3] === 'call'))) R('stage.files-port', 'files call', 'the code file was read and the files port was never used');
      if (P.on('stage.marker') && !(has('files call openMarker') && has('files return openMarker'))) R('stage.marker', 'files call openMarker', 'the marker store was never opened');
    }
  }
  if (sc.entry === 'upload' && dispatched) {
    if (P.on('stage.sdk') && !has('sdk call makeGenpageSdk')) R('stage.sdk', 'sdk call makeGenpageSdk', 'the upload sent requests and its sdk was never seen made');
    if (P.on('stage.backend-port') && !has('upload call backendPort')) R('stage.backend-port', 'upload call backendPort', 'the upload sent requests and its backend port was never seen asked for');
  }
  // Each call through a port or the backend was looked up on it before (a member taken once may be called again); each port call reached
  // the backend's member of its name, except the port's `backend`, which hands back the backend the sdk made, or what the record's watch
  // made of that backend within the same call. Before the record exists the watch gives the backend back unchanged:
  //   ["o","b","record","call","watchedBackend",["self"],1,[["o",102,...]]] → ["o","b","record","return","watchedBackend",["o",102,...]]
  // and once it exists it gives a watching view of it (["o",158,"?"], encoded by name only), which the port returns.
  // Each call returned (or threw), unless the process was cut while it ran.
  const cut = t.some((e) => e[2] === 'kill' || e[2] === 'sigint');
  const made = b.find((e) => bkey(e) === 'sdk return makeGenpageSdk');
  for (let i = 0; i < b.length; i += 1) {
    const [, , site, what, key] = b[i];
    if (what !== 'call') continue;
    if ((site === 'port' || site === 'backend') && P.on('stage.getter') && !b.slice(0, i).some((e) => e[2] === site && e[4] === key && e[3] === 'get')) {
      R('stage.getter', bkey(b[i]), `a ${site} call of ${key} that was not looked up first`);
    }
    if (site === 'port' && P.on('stage.member')) {
      const rest = b.slice(i + 1);
      if (key === 'backend') {
        const at = rest.findIndex((e) => e[2] === 'port' && e[4] === 'backend' && e[3] === 'return');
        const back = at >= 0 ? rest[at] : null;
        const idOf = (v) => (Array.isArray(v) && v[0] === 'o' ? v[1] : null);
        const sdkId = made ? idOf(made[5]) : null;
        const within = at >= 0 ? rest.slice(0, at) : [];
        const watchCall = within.find((e) => bkey(e) === 'record call watchedBackend');
        const watchBack = within.find((e) => bkey(e) === 'record return watchedBackend');
        const watched = watchCall && watchBack && idOf((watchCall[7] || [])[0]) === sdkId && idOf(watchBack[5]) === idOf(back[5]);
        if (back && !(sdkId !== null && (idOf(back[5]) === sdkId || watched))) R('stage.member', bkey(b[i]), 'the port\'s backend is not the backend the sdk made');
      } else if (!rest.some((e) => (e[2] === 'backend' || e[2] === 'record') && e[3] === 'call' && e[4] === key)) R('stage.member', bkey(b[i]), `a port call of ${key} that never reached the backend's member`);
    }
    if (P.on('stage.return') && !cut && !b.slice(i + 1).some((e) => e[2] === site && e[4] === key && (e[3] === 'return' || e[3] === 'throw'))) R('stage.return', bkey(b[i]), `a ${site} call of ${key} that never returned`);
  }

  for (const r of effects.prefix(sc, run, { P, side })) out.push(r);
  for (const r of effects.terminal(sc, run, { P, side })) out.push(r);
  return out;
}

const bytesOf = (dir, rel) => { const f = path.join(dir, rel); return fs.existsSync(f) ? fs.readFileSync(f) : null; };

/** The two candidate runs, raw: every harness file but the real process ids, both streams, the snapshot and the exit, with no exemption. */
function sameRun(c1, c2, { P }) {
  if (!P.on('same.raw')) return null;
  const R = (why) => P.reject('same.raw', { event: 'candidate-again', side: 'candidate-again', why });
  const a = filesUnder(c1.dir, 'harness').filter((f) => !f.endsWith('trace.jsonl.pids'));
  const b = filesUnder(c2.dir, 'harness').filter((f) => !f.endsWith('trace.jsonl.pids'));
  if (JSON.stringify(a) !== JSON.stringify(b)) return R('the two candidate runs left different harness files');
  for (const rel of [...a, 'stdout.bin', 'stderr.bin', 'snapshot.json']) {
    const x = bytesOf(c1.dir, rel);
    const y = bytesOf(c2.dir, rel);
    if (!x || !y || !x.equals(y)) return R(`${rel} differs between the two candidate runs`);
  }
  if (JSON.stringify(c1.result.exit) !== JSON.stringify(c2.result.exit)) return R('the two candidate runs exited differently');
  return null;
}

/**
 * Probe on against probe off (or the observer not there at all), one tree: everything the run did but the observer's own sequences, raw.
 * Against a run without the observer, the one thing the observer cannot keep from the run is its own launch variables: the product reads
 * its whole environment (an `env get` per name, in the trace), so those lines - by exact name, nothing else - are taken out of the
 * observed trace and the ordinals after them renumbered before the bytes are held equal:
 *   [339,0,"env","get","STRICT_OBSERVE_DIR"]   [1639,0,"env","get","STRICT_OBSERVE_DIR","record"]  (the legacy mark kept as written)
 */
function sameOriginal(on, offRun, { footprint = [] } = {}) {
  const strip = (dir) => filesUnder(dir, 'harness').filter((f) => !f.endsWith('trace.jsonl.pids') && !f.startsWith(`harness${path.sep}observe`));
  const own = new Set(footprint);
  const unobserved = (rel, bytes) => {
    if (!own.size || !/trace\.jsonl(\.[^.]+)*$/.test(rel) || /\.pids$/.test(rel)) return bytes;
    let seq = null;
    const kept = [];
    for (const line of bytes.toString('utf8').split('\n')) {
      if (!line) { kept.push(line); continue; }
      const e = JSON.parse(line);
      if (seq === null) seq = e[0];
      if (e[2] === 'env' && e[3] === 'get' && (e.length === 5 || (e.length === 6 && e[5] === 'record')) && own.has(e[4])) continue;
      kept.push(line.replace(/^\[\d+,/, `[${seq},`));
      seq += 1;
    }
    return Buffer.from(kept.join('\n'), 'utf8');
  };
  const a = strip(on.dir);
  const b = strip(offRun.dir);
  if (JSON.stringify(a) !== JSON.stringify(b)) return { check: 'probe parity', why: 'different harness files', a, b };
  for (const rel of [...a, 'stdout.bin', 'stderr.bin', 'snapshot.json']) {
    const x = bytesOf(on.dir, rel);
    const y = bytesOf(offRun.dir, rel);
    if (!x || !y || !unobserved(rel, x).equals(y)) return { check: 'probe parity', why: `${rel} differs with the probe on and off` };
  }
  return JSON.stringify(on.result.exit) === JSON.stringify(offRun.result.exit) ? null : { check: 'probe parity', why: 'exited differently' };
}

module.exports = { selection, manifest, complete, sameRun, sameOriginal, snapshotOf, expectedKeys, eligibleOf, ManifestError, MATRIX, SIDES, FAULT_IDS, VERBS };
