'use strict'; // @test area=support layer=entry kind=guard
// The strict page matrix's manifest controls (helpers/strict-page-completeness.js `selection` and `manifest`). The matrix counts only when
// its selection is the exact ordered case list and its receipts folder holds, for each case, exactly its three side-bound runs and a passing
// verdict that the full judge gives again from the kept bytes. Every row starts from a real passing triple of one case (the checked-in
// candidate twice and the parent commit once), copies its folder, changes one thing in the copy, and must be rejected first by the rule
// named for it; with only that rule left out the same assertion fails (helpers/strict-page-controls.js `prove`).
// STRICT_PAGE_RECEIPTS=<folder> keeps every run and every proof there.
const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const completeness = require('./helpers/strict-page-completeness.js');
const runner = require('./helpers/strict-page-runner.js');
const { bench, scenario } = require('./helpers/strict-page-controls.js');
const { extractTree } = require('./helpers/cli-differential.js');

// The parent the candidate is compared with: STRICT_PAGE_BASE (a commit), as for the matrix; without it, the checked-in commit again. Its
// plugin is read out into a folder of its own, so a result is bound to its side's tree by that folder even when both commits are one.
const PARENT = process.env.STRICT_PAGE_BASE || 'HEAD';
const KEY = 'script:upload/create';
const CASE = `001-${runner.slug(KEY)}`;
// A case that sends nothing and opens nothing by descriptor or by name: it owes neither attempts nor proof.
const QUIET = 'script:upload/draft-word';
const QUIET_CASE = `001-${runner.slug(QUIET)}`;
const B = bench('manifest');
const { SCENARIOS, SUPPLEMENTAL, replayOf, runTriple } = runner;
const ALL = [...SCENARIOS, ...SUPPLEMENTAL];

const asVerdict = (list) => ({ ok: !list.length, rejection: list[0] || null, checks: list, legacy: null });
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'spm-'));
process.on('exit', () => fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5 }));
const plan = { headTree: B.tree, baseTree: extractTree(PARENT, path.join(scratch, 'trees')).plugin, node: process.version };
let triple = null;
let quiet = null;

before(async () => {
  triple = path.join(B.base, 'triple');
  fs.rmSync(triple, { recursive: true, force: true });
  const r = await runTriple(scenario(KEY), { baseTree: plan.baseTree, headTree: plan.headTree, root: path.join(scratch, 'run'), out: path.join(triple, CASE) });
  assert.equal(r.verdict.ok, true, JSON.stringify(r.verdict.rejection));
  quiet = path.join(B.base, 'quiet');
  fs.rmSync(quiet, { recursive: true, force: true });
  const q = await runTriple(scenario(QUIET), { baseTree: plan.baseTree, headTree: plan.headTree, root: path.join(scratch, 'run-quiet'), out: path.join(quiet, QUIET_CASE) });
  assert.equal(q.verdict.ok, true, JSON.stringify(q.verdict.rejection));
});

// ---- the selection ---------------------------------------------------------------------------------------------------------------------
const SELECTION = [
  ['empty', [], [], /empty/],
  ['twice', [KEY, KEY], [KEY, KEY], /twice/],
  ['unknown', [], ['script:upload/none'], /unknown/],
  ['mixed', [SCENARIOS[0].key, SUPPLEMENTAL[0].key], [SCENARIOS[0].key, SUPPLEMENTAL[0].key], /mixed/],
  ['one-short', SCENARIOS.slice(1).map((sc) => sc.key), null, /not the 92 ordered keys/],
];

describe('the selection is the exact case list', () => {
  it('the full matrix and a named pilot are accepted', () => {
    const P = require('./helpers/strict-page-rules.js').plan();
    assert.equal(completeness.selection(SCENARIOS, { only: null, P }).length, 92);
    assert.equal(completeness.selection([scenario(KEY)], { only: [KEY], P }).length, 1);
  });
  for (const [name, keys, only, why] of SELECTION) {
    it(`a selection ${name}: rejected as man.selection, and only by it`, async () => {
      const list = keys.map((k) => ALL.find((sc) => sc.key === k)).filter(Boolean);
      const judge = (P) => {
        try { completeness.selection(list, { only, P }); return asVerdict([]); } catch (e) {
          if (!(e instanceof completeness.ManifestError)) throw e;
          return asVerdict([e.rejection]);
        }
      };
      await B.prove({
        name: `selection-${name}`, key: KEY, rule: 'man.selection', side: 'matrix', event: /^selection$/, witness: [],
        judge, also: (v) => assert.match(v.rejection.why, why),
      });
    });
  }
});

// ---- the receipts folder -----------------------------------------------------------------------------------------------------------------
const at = (dir, ...p) => path.join(dir, CASE, ...p);
const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const writeJson = (f, v) => fs.writeFileSync(f, JSON.stringify(v, null, 1));
const change = (f, fn) => { const v = readJson(f); fn(v); writeJson(f, v); };
function firstFile(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const f = path.join(dir, e.name);
    if (e.isFile()) return f;
    if (e.isDirectory()) { const g = firstFile(f); if (g) return g; }
  }
  return null;
}
// A side's own record of what it did, read here independently of the rule, as each row's precondition: the requests its service logged,
// the requests its traces dispatched, its observer sequences holding a capture of a descriptor or of a name the proof records, and
// whether it kept attempts or a proof folder.
const linesOf = (f) => fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
function activity(side) {
  const harness = path.join(side, 'harness');
  const names = fs.readdirSync(harness);
  const proving = fs.readdirSync(path.join(harness, 'observe')).filter((n) => linesOf(path.join(harness, 'observe', n))
    .some((e) => e[0] === 'c' && (e[5] !== null || ['openSync', 'unlinkSync', 'lstatSync'].includes(e[3]))));
  return {
    requests: readJson(path.join(harness, 'log.json')).requests.length,
    dispatches: names.filter((n) => n.startsWith('trace.jsonl') && !n.endsWith('.pids')).flatMap((n) => linesOf(path.join(harness, n))).filter((e) => e[2] === 'dispatch').length,
    proving, attempts: names.includes('log.json.attempts'), proof: fs.existsSync(path.join(side, 'proof')),
  };
}
function provedBy(side, name) {
  const a = activity(side);
  assert.ok(a.proving.includes(name) && fs.existsSync(path.join(side, 'proof', name)), `the precondition: ${name} has a capture its proof rests on`);
}

// [name, rule, event, edit(folder), chosen keys (default: the one case)]
const FOLDER = [
  // The sides: exactly the cases chosen, each with exactly its three runs.
  ['no-receipt', 'man.sides', /^002-/, () => {}, [KEY, 'script:upload/create-placed']],
  ['extra-case', 'man.sides', /^002-/, (d) => fs.cpSync(path.join(d, CASE), path.join(d, `002-${runner.slug(KEY)}`), { recursive: true })],
  ['no-parent', 'man.sides', /^001-/, (d) => fs.rmSync(at(d, 'parent'), { recursive: true })],
  ['extra-side', 'man.sides', /^001-/, (d) => fs.cpSync(at(d, 'candidate'), at(d, 'candidate-3'), { recursive: true })],
  // The schema: a verdict and three kept results, not placeholders.
  ['empty-result', 'man.schema', /candidate\/result\.json$/, (d) => writeJson(at(d, 'candidate', 'result.json'), {})],
  ['empty-verdict', 'man.schema', /verdict\.json$/, (d) => writeJson(at(d, 'verdict.json'), {})],
  // The binding: each run is the planned one.
  ['other-key', 'man.binding', /verdict\.json$/, (d) => change(at(d, 'verdict.json'), (v) => { v.key = 'script:upload/create-placed'; })],
  ['other-eligibility', 'man.binding', /verdict\.json$/, (d) => change(at(d, 'verdict.json'), (v) => { v.eligible = true; })],
  ['other-runtime', 'man.binding', /verdict\.json$/, (d) => change(at(d, 'verdict.json'), (v) => { v.node = 'v0.0.0'; })],
  ['other-tree', 'man.binding', /parent\/result\.json$/, (d) => change(at(d, 'parent', 'result.json'), (r) => { r.tree = plan.headTree; })],
  ['other-mode', 'man.binding', /candidate\/result\.json$/, (d) => change(at(d, 'candidate', 'result.json'), (r) => { r.mode = 'noprobe'; })],
  ['sides-swapped', 'man.binding', /candidate\/result\.json$/, (d) => {
    const a = readJson(at(d, 'candidate', 'result.json'));
    writeJson(at(d, 'candidate', 'result.json'), readJson(at(d, 'parent', 'result.json')));
    writeJson(at(d, 'parent', 'result.json'), a);
  }],
  // The first candidate run copied over the second: two sides that are one run.
  ['bound-twice', 'man.binding', /candidate-again$/, (d) => {
    fs.rmSync(at(d, 'candidate-again'), { recursive: true });
    fs.cpSync(at(d, 'candidate'), at(d, 'candidate-again'), { recursive: true });
  }],
  // The verdict: a pass, and only a pass.
  ['not-ok', 'man.verdict', /verdict\.json$/, (d) => change(at(d, 'verdict.json'), (v) => { v.ok = false; })],
  ['with-rejection', 'man.verdict', /verdict\.json$/, (d) => change(at(d, 'verdict.json'), (v) => { v.rejection = { rule: 'cmp.stream' }; })],
  // The artifacts, the snapshot and the verdict given again from the bytes.
  ['no-log', 'man.artifacts', /candidate\/harness\/log\.json$/, (d) => fs.rmSync(at(d, 'candidate', 'harness', 'log.json'))],
  ['no-proof', 'man.artifacts', /parent\/proof$/, (d) => {
    provedBy(at(d, 'parent'), 'main-0.jsonl');
    fs.rmSync(at(d, 'parent', 'proof'), { recursive: true });
  }],
  // A side that logged requests and lost its attempts; a side whose capture rests on a proof file that was lost, the capture kept.
  ['no-attempts', 'man.artifacts', /^001-script_upload_create\/candidate\/harness\/log\.json\.attempts$/, (d) => {
    const a = activity(at(d, 'candidate'));
    assert.ok(a.requests > 0 && a.dispatches > 0 && a.attempts, 'the precondition: the side sent requests and kept their attempts');
    fs.rmSync(at(d, 'candidate', 'harness', 'log.json.attempts'));
  }],
  ['no-proof-file', 'man.artifacts', /^001-script_upload_create\/candidate-again\/proof\/main-0\.jsonl$/, (d) => {
    provedBy(at(d, 'candidate-again'), 'main-0.jsonl');
    fs.rmSync(at(d, 'candidate-again', 'proof', 'main-0.jsonl'));
  }],
  ['changed-snapshot', 'man.digest', /candidate\/snapshot\.json$/, (d) => {
    const f = firstFile(at(d, 'candidate', 'snapshot'));
    assert.ok(f, 'the snapshot holds no file');
    fs.appendFileSync(f, 'x');
  }],
  ['judge-disagrees', 'man.replay', /verdict\.json$/, (d) => change(at(d, 'candidate', 'result.json'), (r) => { r.stdout = `${r.stdout}x`; })],
];

// A quiet side keeps neither attempts nor proof; one kept anyway, even empty, is a file nothing of the run accounts for.
const atQuiet = (dir, ...p) => path.join(dir, QUIET_CASE, ...p);
const QUIET_FOLDER = [
  ['stray-attempts', 'man.artifacts', /^001-script_upload_draft-word\/candidate-again\/harness\/log\.json\.attempts$/, (d) => fs.writeFileSync(atQuiet(d, 'candidate-again', 'harness', 'log.json.attempts'), '')],
  ['stray-proof', 'man.artifacts', /^001-script_upload_draft-word\/parent\/proof\/main-0\.jsonl$/, (d) => {
    fs.mkdirSync(atQuiet(d, 'parent', 'proof'));
    fs.copyFileSync(path.join(triple, CASE, 'parent', 'proof', 'main-0.jsonl'), atQuiet(d, 'parent', 'proof', 'main-0.jsonl'));
  }],
];

describe('the receipts folder, read back from its bytes', () => {
  const P0 = () => require('./helpers/strict-page-rules.js').plan();
  const check = (dir, chosen, P) => completeness.manifest(dir, chosen, { P, plan, replay: replayOf, scenarios: ALL });
  it('the untouched receipt of a passing triple is accepted', () => {
    assert.deepEqual(check(triple, [KEY], P0()), []);
  });
  it('the untouched receipt of a quiet passing triple, with neither attempts nor proof, is accepted', () => {
    for (const s of ['candidate', 'candidate-again', 'parent']) {
      assert.deepEqual(activity(atQuiet(quiet, s)), { requests: 0, dispatches: 0, proving: [], attempts: false, proof: false }, `the precondition on ${s}`);
    }
    assert.deepEqual(check(quiet, [QUIET], P0()), []);
  });
  const rows = [...FOLDER.map((r) => [...r.slice(0, 4), r[4] || [KEY], 'triple', KEY]), ...QUIET_FOLDER.map((r) => [...r, [QUIET], 'quiet', QUIET])];
  for (const [name, rule, event, edit, chosen, from, key] of rows) {
    it(`${name}: rejected as ${rule}, and only by it`, async () => {
      const dir = path.join(B.base, 'copies', `manifest-${name}`);
      fs.rmSync(dir, { recursive: true, force: true });
      fs.cpSync(from === 'quiet' ? quiet : triple, dir, { recursive: true });
      edit(dir);
      const judge = (P) => asVerdict(check(dir, chosen, P).map((r) => ({ ...r, event: String(r.event).replace(/\\/g, '/') })));
      await B.prove({
        name: `manifest-${name}`, key, rule, side: 'matrix', event, witness: [{ dir }], judge,
        // The whole manifest, every rule on (the replay of the full judge from the kept bytes among them), rejects the changed folder.
        complete: rule === 'man.artifacts' ? judge : undefined,
      });
    });
  }
});
