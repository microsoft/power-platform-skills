'use strict';
// The bench the strict page observer's controls run on (strict-page-observation.test.js and the receipt, manifest, Windows and wording
// controls next to it). Every run is of the checked-in plugin read out of git, so a control's changed run is judged against an unchanged
// run of the same scenario, made with the same seed in the same folder.
//
// One control is one row, proved by `prove` in five steps, each an assertion of its own:
//   1. every rule on: the row's named rejection comes first - its rule, its literal label, its phase, its side, and the event it points to;
//      where the row says the comparison's own `differences` were blind to the change, they still are;
//   2. the row's protection left out (a plan without that rule, so its predicate never runs, or the observer's capture left out on both
//      sides): the same assertion must now fail as an assertion - a different exception, a skipped fixture or a broken setup does not count -
//      the omitted rule was evaluated zero times, the changed evidence is byte for byte what it was, and an unrelated change (a sentinel)
//      is still rejected under the same plan;
//   3. every rule back on: the row is rejected exactly as in step 1, and an untouched positive of the same route and seed is accepted;
//   4. a focused row (one rule asked of otherwise valid inputs) also shows the complete judge rejects the fault itself;
//   5. what was seen is kept (`proofs/<row>.json`), the switch-off's own rejection included.
// A changed receipt is never a cached run: it is a copy of a kept receipt folder, read back, then changed in memory or on its own disk copy.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const runner = require('./strict-page-runner.js');
const rules = require('./strict-page-rules.js');
const { extractTree } = require('./cli-differential.js');

const { SCENARIOS, SUPPLEMENTAL, runKept, loadRun, judgeControl, slug } = runner;
const SENTINEL_KEY = 'script:upload/create-placed';
const shown = (r) => JSON.stringify(r, null, 1).slice(0, 3000);

function scenario(key) {
  const sc = [...SCENARIOS, ...SUPPLEMENTAL].find((s) => s.key === key);
  assert.ok(sc, `no scenario ${key}`);
  return sc;
}

function filesOf(dir) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const f = path.join(d, e.name);
      if (e.isDirectory()) walk(f); else out.push(f);
    }
  };
  walk(dir);
  return out;
}

/** What a control's evidence is, as one digest: each run's loaded content and every byte of its receipt folder. */
function digest(...runs) {
  const h = crypto.createHash('sha256');
  for (const run of runs) {
    if (!run) continue;
    const { result, traces, observe, proof, log, attempts, snapshot } = run;
    h.update(JSON.stringify({ result, traces, observe, proof, log, attempts, snapshot }));
    for (const b of [run.stdout, run.stderr]) h.update(b || Buffer.alloc(0));
    if (run.dir) for (const f of filesOf(run.dir)) h.update(path.relative(run.dir, f)).update(fs.readFileSync(f));
  }
  return h.digest('hex');
}

/** The row's named rejection, first. `row`: { rule, label, side, event: RegExp }. */
function expectRejection(v, row) {
  assert.ok(v && v.rejection, `not rejected${v && v.legacy ? `; legacy ${shown(v.legacy)}` : ''}`);
  const r = v.rejection;
  const [label, phase] = rules.RULES[row.rule];
  assert.equal(r.rule, row.rule, shown(r));
  assert.equal(r.check, row.label || label, shown(r));
  assert.equal(r.check, label, shown(r));
  assert.equal(r.phase, phase, shown(r));
  assert.equal(r.side, row.side, shown(r));
  assert.match(String(r.event), row.event, shown(r));
}

/**
 * One bench per test file: its own folder (STRICT_PAGE_RECEIPTS/<label> keeps everything; otherwise a temporary folder removed at exit),
 * the checked-in plugin, and the runs it has made, each scenario in a folder of its own so the seed it starts from is its own.
 */
function bench(label) {
  const keepAll = Boolean(process.env.STRICT_PAGE_RECEIPTS);
  const base = keepAll ? path.resolve(process.env.STRICT_PAGE_RECEIPTS, label) : fs.mkdtempSync(path.join(os.tmpdir(), `sp-${label}-`));
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'spr-'));
  fs.mkdirSync(base, { recursive: true });
  process.on('exit', () => {
    fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5 });
    if (!keepAll) fs.rmSync(base, { recursive: true, force: true, maxRetries: 5 });
  });
  // The checked-in product, read out of git like the matrix's trees: a checkout's own folder is a development install, which keeps no
  // telemetry and so starts no child process, and the controls must see what the matrix sees.
  const tree = extractTree('HEAD', path.join(scratch, 'trees')).plugin;
  const roots = new Map();
  const queues = new Map();
  const rootOf = (key) => { if (!roots.has(key)) roots.set(key, path.join(scratch, String(roots.size + 1))); return roots.get(key); };
  // The runs of one scenario share its folder (the seed copied on the first run), so they run one after another.
  const serial = (key, fn) => {
    const next = (queues.get(key) || Promise.resolve()).then(fn, fn);
    queues.set(key, next.catch(() => {}));
    return next;
  };
  const cache = new Map();
  const once = (id, fn) => { if (!cache.has(id)) cache.set(id, fn()); return cache.get(id); };
  const optsSlug = (o) => (o && Object.keys(o).length ? `-${crypto.createHash('sha256').update(JSON.stringify(o)).digest('hex').slice(0, 8)}` : '');

  const b = {
    base, tree, scenario,
    /** A run of `key` kept under `name` (STRICT_PERTURB `strict`, child `child`, observer capture `omit`). */
    run(key, name, opts = {}) {
      return serial(key, () => runKept(scenario(key), tree, rootOf(key), path.join(base, 'runs', slug(name)), opts));
    },
    /** The unchanged run of a scenario every changed run of it is judged against (`opts`: the same for both sides of a pair). */
    plain(key, opts = {}) { return once(`plain|${key}|${JSON.stringify(opts)}`, () => b.run(key, `plain-${slug(key)}${optsSlug(opts)}`, opts)); },
    /** A second unchanged run of the scenario: the untouched positive. */
    positive(key) { return once(`positive|${key}`, () => b.run(key, `positive-${slug(key)}`)); },
    /** A changed run, once per name. */
    changed(name, key, opts) { return once(`changed|${name}`, () => b.run(key, `changed-${name}`, opts)); },
    /** A copy of a kept receipt, read back from its own folder: changing it changes nothing of the original. */
    copy(run, name) {
      const dir = path.join(base, 'copies', name);
      fs.rmSync(dir, { recursive: true, force: true });
      fs.cpSync(run.dir, dir, { recursive: true });
      return loadRun(dir);
    },
    /** The verdict on an untouched positive of the scenario (step 3). */
    async positiveVerdict(key) {
      const v = judgeControl(scenario(key), await b.plain(key), await b.positive(key), { P: rules.plan() });
      assert.equal(v.ok, true, `the untouched positive of ${key} is rejected: ${shown(v.rejection)}`);
      return v;
    },
    /** An unrelated change still rejected under `P`: one more stderr byte (cmp.stream), or no service log when that comparator is the one off. */
    async sentinel(P) {
      const plainRun = await b.plain(SENTINEL_KEY);
      const changedRun = b.copy(await b.positive(SENTINEL_KEY), `sentinel-${crypto.randomBytes(4).toString('hex')}`);
      if (P.omitted.includes('cmp.stream')) changedRun.log = null; else changedRun.result.stderr = `${changedRun.result.stderr || ''}x`;
      const v = judgeControl(scenario(SENTINEL_KEY), plainRun, changedRun, { P });
      fs.rmSync(changedRun.dir, { recursive: true, force: true });
      return v;
    },
    /**
     * Proves one row (the five steps above). `row`: { name, key, rule, label, side, event, judge(P) -> verdict, off?: rule id (default the
     * row's rule), offRun?: async () -> verdict (a capture left out instead of a rule), witness: [run], blind?: true (the legacy comparison
     * saw nothing), complete?: (P) -> verdict (a focused row's complete judge on the raw fault), also?: (verdict) -> void }.
     */
    async prove(row) {
      const first = row.judge(rules.plan());
      expectRejection(first, row);
      if (row.blind) assert.equal(first.legacy, null, `the legacy comparison was not blind: ${shown(first.legacy)}`);
      if (row.also) row.also(first);
      const before = digest(...row.witness);
      let off;
      let P;
      if (row.offRun) {
        off = await row.offRun();
        P = rules.plan();
      } else {
        const id = row.off || row.rule;
        P = rules.plan([id]);
        off = row.judge(P);
        assert.equal(P.counts[id], undefined, `${id} was evaluated with it left out`);
      }
      assert.throws(() => expectRejection(off, row), assert.AssertionError, `left out, ${row.off || row.rule} is still what rejects ${row.name}`);
      assert.equal(digest(...row.witness), before, 'the changed evidence changed while it was judged');
      const s = await b.sentinel(P);
      assert.ok(s.rejection, `the sentinel was not rejected with ${row.off || row.rule} left out`);
      const again = row.judge(rules.plan());
      expectRejection(again, row);
      assert.deepEqual(again.rejection, first.rejection);
      await b.positiveVerdict(row.key);
      let whole = null;
      if (row.complete) {
        whole = row.complete(rules.plan());
        assert.ok(whole.rejection, 'the complete judge accepts the fault the focused rule rejects');
      }
      const out = path.join(base, 'proofs');
      fs.mkdirSync(out, { recursive: true });
      fs.writeFileSync(path.join(out, `${slug(row.name)}.json`), JSON.stringify({
        row: row.name, key: row.key, rule: row.rule, node: process.version, first: first.rejection, legacy: first.legacy || null, off: row.offRun ? 'capture' : (row.off || row.rule),
        offRejection: off.rejection || null, offChecks: (off.checks || []).slice(0, 4), sentinel: s.rejection, restored: again.rejection, complete: whole && whole.rejection,
      }, null, 1));
      return { first, off, sentinel: s, again, whole };
    },
  };
  return b;
}

// ---- receipt editors (on copies only) --------------------------------------------------------------------------------------------------
const seq = (run, name = 'main', thread = '0') => run.observe[name][thread];
/** Removes the observer entries `pick` chooses from one thread's sequence; answers how many went (a row that removes nothing is a broken setup). */
function dropNotes(run, pick, { name = 'main', thread = '0', count = Infinity } = {}) {
  let n = 0;
  run.observe[name][thread] = seq(run, name, thread).filter((e) => { if (n < count && pick(e)) { n += 1; return false; } return true; });
  assert.ok(n > 0, 'the edit removed nothing');
  return n;
}
/** Changes the observer entries `pick` chooses by `fn`; answers how many changed. */
function editNotes(run, pick, fn, { name = 'main', thread = '0', count = Infinity } = {}) {
  let n = 0;
  run.observe[name][thread] = seq(run, name, thread).map((e) => (n < count && pick(e) ? (n += 1, fn(JSON.parse(JSON.stringify(e)))) : e));
  assert.ok(n > 0, 'the edit changed nothing');
  return n;
}
const note = (kind, ...facts) => (e) => e[0] === 'o' && e[1] === kind && facts.every((f, i) => f === undefined || e[2 + i] === f);

module.exports = { bench, scenario, expectRejection, digest, dropNotes, editNotes, note, seq, shown, SENTINEL_KEY };
