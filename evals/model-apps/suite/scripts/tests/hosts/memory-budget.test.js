'use strict'; // @test area=hosts layer=entry kind=guard
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// The memory a command line needs on a large spec, held relative to the same command on a small spec, measured in the same test on
// the same Node (helpers/memory-budget.js `small`: one table, no sample rows, no inline resource). Each case runs one ordinary command
// line in fresh Node processes against the repository's fake Dataverse:
//   - unconstrained, for its output and request count, and the reference's, for its peak heap;
//   - with a V8 old-space limit of the reference's peak plus a stated margin, where it must complete with the unconstrained run's
//     output and requests and leave no scratch or lock behind - so a path that again needs a larger limit than its own fails here,
//     on whatever Node runs it, without a fixed heap number that sits at the path's own boundary;
//   - with the young generation held to 1 MiB (--min/--max-semi-space-size) and --trace-gc, where its young-generation collections
//     are counted against the reference's (the live plan's against a fixed total: see CASES): a measure of the bytes allocated that
//     hardly moves between Node versions and platforms.
// Measured on Windows (count relative to the reference, and the limit each needs; the reference's default peak is 19 MiB for the
// preview, 42 for the live plan, 44 for the download, and its count 25, 54 and 68):
//   preview r128   1.0x (the branch before the preview dropped the sample rows it never draws: 18x); completes at 48 MiB
//   live r128      17.5x (the branch before the engine host dropped its request copies: 83x); completes at 72-80 MiB
//   download w31   (run with MEMORY_BUDGET_ALL=1) 1.0-1.2x (the branch before the host decoder reached the engine: 48-51x); completes at 40 MiB (that branch: 80)
//   download w48   1.0-1.2x (that branch: 73-78x); completes at 48 MiB (that branch: 128)
//   download pw48  1.2x (that branch: 73x); completes at 64 MiB (that branch fails at 64, 80 and 128 and leaves its staged pages)
// Each ratio limit leaves at least 40% head-room over the highest measured ratio and fails the earlier branch by over twice. Each
// limit's margin leaves at least 20 MiB over the largest smallest limit measured; the downloads' at least 44 MiB (about 108 MiB in
// all), as one run of w48 under heavy machine load aborted at the reference's peak + 32 MiB, where 14 runs after it, 10 of them at
// once, passed: a limit near what a path is seen to need is that coin toss again. The earlier download needed 128 MiB at w48.

const test = require('node:test');
const assert = require('node:assert/strict');
const v8 = require('node:v8');
const vm = require('node:vm');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { measure } = require('../helpers/memory-budget.js');
const { createNodeEngine } = require('../../../../../../plugins/model-apps/scripts/host/engine-node-host.js');
const { planFiles, planSpec } = require('../../../engine/tests/helpers/plan-files.js');
const { MEASURING_NODE_FLAGS, PAGE_KINDS, measurePageCheckRetention } = require('../helpers/page-check-retention.js');
// Loaded here, at the top of the file, so its removal of the temp folders is a hook of the file's root test: loaded first inside one of
// the concurrent cases below, it would be that case's hook and remove the other cases' certificates the moment that case ended.
const { makeTempDir } = require('../helpers/temp-dirs.js');

test('cancelling a memory measurement joins its child before removing the run folder', async () => {
  const root = makeTempDir('mem-cancel-');
  const continued = path.join(root, 'continued');
  fs.mkdirSync(path.join(root, 'scripts'));
  fs.writeFileSync(path.join(root, 'scripts', 'probe.js'), `
    require('node:https').get('https://contoso.crm.dynamics.com/api/data/v9.0/WhoAmI', (res) => {
      require('node:fs').writeFileSync(${JSON.stringify(continued)}, 'the child kept running');
      res.resume();
    });
  `);
  const controller = new AbortController();
  const reason = new Error('planted case cancellation');
  let runDir;
  let observed = false;
  await assert.rejects(measure({
    command: { script: 'probe.js', args: () => [] }, input: 'small', plugin: root, root,
    signal: controller.signal, prepare: (dir) => { runDir = dir; },
    observe: ({ complete }) => { if (complete) { observed = true; controller.abort(reason); } },
  }), (error) => error === reason);
  assert.ok(observed, 'the child had reached the fake service');
  assert.ok(!fs.existsSync(continued), 'the cancelled child did not continue after its request');
  assert.ok(!fs.existsSync(runDir), 'the measurement joined the child and removed its folder');
});

// The plan rows (a dry, live or sample-data plan of a large spec): what the engine admitted must not stay live beside the copy its
// plan's build is handed (the plan runs in the engine; its build's phases are this test's, engine/tests/helpers/plan-files.js).
// Measured in this process, against the size of one copy of the same spec measured here: the live heap after a full collection,
// inside the build once the engine's call has returned. The branch before the engine's frames let go of
// the admitted snapshot held two copies there (2.04x one, on Node 20, 22 and 26); now only the delegate's own is (1.20-1.21x: a
// copy the engine builds is a little larger than the spec as written). The limit, 1.6x, is a third over the one and a fifth under
// the other. Run first and alone, so no concurrent case's traffic is in the heap it reads.
test('a plan: once its build runs, the engine holds no copy of the spec beside the build\'s own', async () => {
  v8.setFlagsFromString('--expose-gc');
  const gc = vm.runInNewContext('gc');
  const rows = 300000;
  const spec = () => ({ ...planSpec(), probe: Array.from({ length: rows }, (_, i) => ({ i, name: `row ${i}` })) });
  const live = () => { gc(); gc(); return process.memoryUsage().heapUsed; };
  let seen = null;
  const engine = createNodeEngine({ env: {}, files: planFiles({ build: async (args) => {
    await new Promise((resolve) => setImmediate(resolve));
    seen = { heap: live(), rows: args.spec.probe.length };
    args.spec.probe.push('written'); // the build's own: it may write it
    return { ok: true };
  } }) });
  const request = (given) => ({ op: 'app.plan', input: { spec: given, env: 'https://contoso.crm.dynamics.com', workspaceDir: 'w', options: {} } });
  // A first run loads the operation's modules, so what the measured run reads is its spec alone.
  const first = await engine.run(request({ ...planSpec(), probe: [] }));
  assert.equal(first.ok, true, JSON.stringify(first.error));
  let one = spec();
  const empty = (one = null, live());
  one = spec();
  const copy = live() - empty;
  one = null;
  const before = live();
  const envelope = await engine.run(request(spec()));
  assert.equal(envelope.ok, true, JSON.stringify(envelope.error));
  assert.equal(seen.rows, rows);
  const ratio = (seen.heap - before) / copy;
  assert.ok(ratio < 1.6, `live while the build plans: ${ratio.toFixed(2)}x one copy of the spec (${(copy / 1048576).toFixed(1)} MiB)`);
});

// The pages phase's parser check on the command line's route (pages-create.js refuseParserlessReader with `pageCheck: 'streaming'`,
// which only the engine entry pair scripts/host/sdk-build.js composes for build-model-app.js sets): it reads every page's source, and
// must not keep the text of a page it has proved the reader reads without its parser while it reads the next. The branch before this
// change kept every text until the last page was read: the 200-page warm rebuild (`again` of helpers/memory-budget.js `pages`) then
// held all 200 sources at once and failed now and then at an 80 MiB limit, where release 2.28.0 passed. Measured in a child Node (helpers/
// page-check-retention.js, which says why it is started with MEASURING_NODE_FLAGS), by the files port as each source is read: the heap
// and the external memory (Buffers) left after a full collection, against what was left before the check, in copies of all the decoded
// sources (one copy measured there first, and checked here to be about the size of the text, so a calibration that measured nothing
// cannot pass the ratio); the HIGHEST of the last ten readings is judged. The pages are that helper's PAGE_KINDS. The limit is 40% of
// one copy of all decoded sources.
// Run alone, after the plan's reading, for the same reason.
for (const kind of Object.keys(PAGE_KINDS)) {
  test(`the pages preflight retains less than 40% of the decoded sources across its late reads: ${kind}`, (t) => {
    const { chars, copy, readings } = measurePageCheckRetention(kind);
    assert.ok(copy > 0.8 * chars && copy < 3 * chars, `one copy of the decoded sources measured ${copy} bytes, for ${chars} one-byte characters`);
    assert.equal(readings.length, 40);
    const ratio = Math.max(...readings.slice(-10)) / copy;
    t.diagnostic(`late reads: ${readings.slice(-10).map((r) => (r / copy).toFixed(3)).join(' ')}x of ${(copy / 1048576).toFixed(1)} MiB`);
    assert.ok(ratio < 0.4, `live while the check reads the pages: ${ratio.toFixed(2)}x one copy of their sources (${(copy / 1048576).toFixed(1)} MiB)`);
  });
}

// The same in the real command line (`cold`, the app of helpers/memory-budget.js `pages3` with its pages replaced by 40 of the pages
// above), on the route pages-check-route.test.js proves the command line takes: helpers/page-read-sampler.js, preloaded, reads the live
// heap and external memory before each first read of a page source, and ends the process when the check is over. The command line runs
// with MEASURING_NODE_FLAGS, for the reason helpers/page-check-retention.js gives (on Node 22 a background optimisation job otherwise
// still held an earlier page's source and lexer arrays at the 37th read, 0.46x here). Judged against the
// characters of all the sources (one byte each in a V8 string; the case above checks that one decoded copy is about that size). The
// branch before this change kept every text read so far (0.75x to 0.98x over the last ten reads, both kinds); this one 0.03x to 0.04x.
// The limit is the one above.
// The persona the bound-route cases add (helpers/memory-budget.js `persona`'s): its grant is admitted before the first write, over this
// invocation's binding, and written in the security phase, after the pages phase this measures.
const KITCHEN_PLANNER = { persona: 'Kitchen Planner', jobs: [{ name: 'Plan projects', surfaces: ['Projects'], privileges: [{ entity: 'contoso_project', access: ['read'], scope: 'businessUnit' }] }] };
const GUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
// `scanned`: the readings go on through the scan that follows the check, which reads each page again, to the last page but one.
async function commandLinePageRetention(t, sourceOf, { personas = null, nodeFlags = [], env = {}, scanned = false } = {}) {
  const pages = 40;
  const reads = scanned ? 2 * pages - 1 : pages;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'page-read-sampler-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const record = path.join(dir, 'readings.json');
  const preload = path.join(dir, 'preload.js');
  fs.writeFileSync(preload, `require(${JSON.stringify(path.join(SORTED_TESTS_DIR, 'helpers', 'page-read-sampler.js'))})(process.env.PAGE_READ_RECORD, ${reads});\n`);
  let chars = 0;
  const seen = [];
  const result = await measure({
    command: 'cold', input: 'pages3', traceGc: false, nodeFlags: [...MEASURING_NODE_FLAGS, ...nodeFlags, '--require', preload], env: { ...env, PAGE_READ_RECORD: record },
    observe: (a) => { if (!a.foreign && a.complete) seen.push(`${a.method} ${a.url.replace(GUID, '<id>')}`); },
    prepare: (run) => {
      const app = path.join(run, 'app');
      const specFile = path.join(app, 'app-spec.json');
      const spec = JSON.parse(fs.readFileSync(specFile, 'utf8'));
      const [template] = spec.pages;
      spec.pages = Array.from({ length: pages }, (_, i) => ({ ...template, key: `page${i}`, name: `Page ${i}`, source: { kind: 'tsx', codeFile: `Page${i}.tsx` } }));
      for (const area of spec.appShell.areas) {
        for (const group of area.groups) {
          if (group.subAreas.some((sub) => sub.page)) group.subAreas = [...group.subAreas.filter((sub) => !sub.page), ...spec.pages.map((page) => ({ page: page.key, title: page.name }))];
        }
      }
      if (personas) spec.personas = personas;
      for (let i = 0; i < pages; i += 1) {
        const source = sourceOf(i);
        chars += source.length;
        fs.writeFileSync(path.join(app, `Page${i}.tsx`), source);
      }
      fs.writeFileSync(specFile, JSON.stringify(spec));
    },
  });
  assert.equal(result.status, 0, result.stderr.slice(-2000));
  const readings = JSON.parse(fs.readFileSync(record, 'utf8'));
  assert.equal(readings.length, reads, 'every page source was read once before any was read again');
  const ratio = Math.max(...readings.slice(-10)) / chars;
  t.diagnostic(`late reads: ${readings.slice(-10).map((r) => (r / chars).toFixed(3)).join(' ')}x of ${(chars / 1048576).toFixed(1)} MiB`);
  return { ratio, chars, seen };
}
for (const [kind, sourceOf] of Object.entries(PAGE_KINDS)) {
  test(`the command line's pages check retains less than 40% of the decoded sources across its late reads: ${kind}`, { timeout: 300000 }, async (t) => {
    const { ratio, chars } = await commandLinePageRetention(t, sourceOf);
    assert.ok(ratio < 0.4, `live while the command line's check reads the pages: ${ratio.toFixed(2)}x their sources (${(chars / 1048576).toFixed(1)} MiB)`);
  });
}

// The same with a persona in the spec, so the command line opens its pair with the invocation's admission binding (the route a
// grant-bearing apply takes): the admission's reads and the writes before the pages phase reached the environment, and the pages check
// still releases each source. Against the same route with the adapter replaced so that it forwards the binding to the ambient pair
// (helpers/engine-entry-variant.js `ambient-pages`), which admits the same grant but checks pages as a programmatic build does: there the
// late reads hold most of the sources, so a bound route that fell back to the ambient check fails the case above it.
for (const [kind, sourceOf] of Object.entries(PAGE_KINDS)) {
  test(`the command line's pages check retains less than 40% of the decoded sources on the route that admits a grant: ${kind}`, { timeout: 300000 }, async (t) => {
    const { ratio, chars, seen } = await commandLinePageRetention(t, sourceOf, { personas: [KITCHEN_PLANNER] });
    assert.ok(seen.some((line) => /^GET \S*\/roles\?/.test(line)), 'the admission read the persona role');
    assert.ok(seen.some((line) => /^GET \S*EntityDefinitions\?\$select=LogicalName%2CMetadataId%2CPrivileges&\$filter=\S*contoso_project/.test(line)), 'the admission read the granted table');
    assert.ok(seen.some((line) => !line.startsWith('GET ')), 'the admitted build wrote before its pages phase');
    assert.ok(ratio < 0.4, `live while the command line's check reads the pages: ${ratio.toFixed(2)}x their sources (${(chars / 1048576).toFixed(1)} MiB)`);
  });
}
test('the route that admits a grant fails the retention limit when its adapter checks pages as the ambient pair does', { timeout: 300000 }, async (t) => {
  const [kind] = Object.keys(PAGE_KINDS);
  const { ratio, seen } = await commandLinePageRetention(t, PAGE_KINDS[kind], {
    personas: [KITCHEN_PLANNER], nodeFlags: ['--require', path.join(SORTED_TESTS_DIR, 'helpers', 'engine-entry-variant.js')], env: { ENGINE_ENTRY_VARIANT: 'ambient-pages' },
  });
  assert.ok(seen.some((line) => !line.startsWith('GET ')), 'the admitted build wrote before its pages phase');
  assert.ok(ratio >= 0.4, `the ambient check held ${ratio.toFixed(2)}x of the sources, under the limit the bound route is held to`);
});

// After that check the build scans the pages: it reads each again and keeps its decoded text for the run (pages-create.js `sourceByKey`), one copy
// a page, and a digest of each text. Anything of a page's size kept beside that text - its bytes, a rewritten text - doubles what the run holds.
// The same readings, taken on through the scan of 40 pages that all differ: before the last page but one is read again, 38 texts are held (1.06x of
// all the sources, with what the build itself keeps; twice that with each page's bytes kept). The limit is about midway. The pages must differ: V8
// keeps equal texts once, so 40 pages of the same bytes read 0.13x. And it is what a full
// collection leaves, not the highest heap of the run, which moves with V8's own pace.
test('the command line\'s pages scan holds one copy of each decoded source', { timeout: 300000 }, async (t) => {
  const { ratio } = await commandLinePageRetention(t, PAGE_KINDS['ordinary pages'], { scanned: true });
  assert.ok(ratio > 0.8, `the scan was measured: ${ratio.toFixed(2)}x the sources are held`);
  assert.ok(ratio < 1.5, `live at the end of the pages scan: ${ratio.toFixed(2)}x the sources`);
});
// The lint of a large spec: the spec the command line parsed must not stay live beside the engine's copy while the operation runs. The
// command parses it into a request held in a holder the host opens at the call (host/engine-node-core.js heldRequest; verify too):
// the engine runs much of an operation within the call, where the command's own frames are still on the stack. Measured in the real
// command line, by a probe in its stock files port (helpers/memory-port-probe.js): the live heap after a full collection, there, for
// a 220,000-row spec over a 32,000-row one, in copies of the spec (one more copy of each, measured there too). The branch before the
// command handed its spec over held two (1.47x: the parsed spec is smaller than the copy the engine builds); now only the engine's
// is (1.02x). The limit, 1.25x, is a fifth from each. Both children run at once, and the reading is the child's own.
const lintHoldsOneCopy = async ({ signal }) => {
  const probe = ['--require', path.join(SORTED_TESTS_DIR, 'helpers', 'memory-port-probe.js')];
  const read = (r) => {
    assert.equal(r.status, 0, r.stderr.slice(-2000));
    const m = /memory-port-probe (\d+) (\d+)/.exec(r.stderr);
    assert.ok(m, `the files port was asked: ${r.stderr.slice(-500)}`);
    return { held: Number(m[1]), one: Number(m[2]) };
  };
  const [small, large] = (await Promise.all(['r32', 'r220'].map((input) => measure({ command: 'lint', input, traceGc: false, nodeFlags: probe, signal })))).map(read);
  const ratio = (large.held - small.held) / (large.one - small.one);
  assert.ok(ratio < 1.25, `live while the operation runs: ${ratio.toFixed(2)}x one copy of the spec (${((large.one - small.one) / 1048576).toFixed(1)} MiB)`);
};

// The warm applies (an apply, a changed-only apply, a changed-only apply with nothing to send, over an app already deployed from the
// same spec): the previous deployed spec the build reads must not stay live beside the one it applies. Measured as the most heap
// left after a full collection, against the same apply over an app deployed from the small spec (the same update, with a previous
// spec that holds nothing), on a spec with a 16 MiB inline web resource that the previous spec holds too. Both run at a limit they
// clear with room (160 MiB; their peaks are 73-110 MiB on Node 20 to 26).
// Every collection is a full one (--gc-global, FULL_ONLY): at V8's own pace a full collection lands inside the apply's short
// windows that also hold the resource's ~21 MiB request body only now and then, so the most left read 93 or 72 for the same run
// (Node 20: the reference read 72.3-93.8 over ten runs of this file, on this branch and the one before it alike, where the warm
// apply read 93.6-93.7; a branch that held the previous spec read 67.2 once, below the reference). With every collection full, each
// run reads the same to 0.1 MiB, run after run. A build that holds the whole previous spec again (deployed-baseline.js
// baselineForBuild returning the snapshot as read) keeps +15.4, +15.6 and +14.9 MiB on Node 26, 20 and 22 (87.8 against 72.2 on 20);
// this branch -0.6, -0.4 and -1.1 MiB. The limit, half the resource, leaves about 8 MiB over the one and 7 under the other.
const FULL_ONLY = ['--gc-global'];
const warmApplyHoldsOneSpec = async ({ signal }) => {
  const [again, ...overs] = await Promise.all(['again', 'over', 'over'].map((command) => measure({ command, input: 'w16', budget: 160, nodeFlags: FULL_ONLY, signal })));
  for (const run of [again, ...overs]) assert.equal(run.status, 0, `exit ${run.status} after ${run.requests} requests: ${run.stderr.slice(-2000)}`);
  assert.deepEqual(again.leftovers, { temp: [], locks: [] });
  // Two readings of the reference, the higher kept: a reference read low could only overstate the difference.
  const reference = Math.max(...overs.map((run) => run.retainedMiB));
  const extra = again.retainedMiB - reference;
  assert.ok(extra < 8, `the apply over its own deployed spec kept ${extra.toFixed(1)} MiB more live (${again.retainedMiB} against ${reference})`);
};

const YOUNG_1MIB = ['--max-semi-space-size=1', '--min-semi-space-size=1'];
// margin: MiB over the reference's peak for the bounded run; countTimes: young collections at most this many times the reference's;
// totalCount, in its place: young collections at most this many in all.
const CASES = [
  // A preview renders the spec alone: no request.
  { command: 'preview', input: 'r128', margin: 48, countTimes: 3 },
  // A live plan of 128,000 sample rows reads the environment before it plans.
  // Budget the whole live plan for 128,000 sample rows. The small plan has no sample rows:
  // cheaper module loading there must not lower this plan's allowance. With 1 MiB
  // semi-spaces, 1048 is midway between the highest measured fixed count (954) and the
  // lowest measured unfixed count (1142). Report small and r128-small for diagnosis;
  // only r128 decides the collection check. The peak-heap check still uses small.
  { command: 'live', input: 'r128', margin: 64, totalCount: 1048 },
  // A download over an earlier spec that holds a 48 MiB (or, with MEMORY_BUDGET_ALL=1, a 31 MiB) inline web resource reads that file
  // back. The 31 MiB case reads the same path as the 48 MiB one, which fails wherever it does, so by default it is left out.
  ...(process.env.MEMORY_BUDGET_ALL === '1' ? [{ command: 'download', input: 'w31', margin: 64, countTimes: 3 }] : []),
  { command: 'download', input: 'w48', margin: 64, countTimes: 3 },
  // The same over an app with pages, whose earlier spec holds a 48 MiB SVG: the pages are staged on disk before the spec is published.
  { command: 'download', input: 'pw48', margin: 64, countTimes: 3 },
];

const references = new Map();
const referenceOf = (command, signal) => {
  if (!references.has(command)) {
    references.set(command, Promise.all([
      measure({ command, input: 'small', traceGc: false, signal }),
      measure({ command, input: 'small', nodeFlags: YOUNG_1MIB, signal }),
    ]).then(([free, counted]) => {
      assert.equal(free.status, 0, `the reference ${command} of small failed: ${free.stderr.slice(-2000)}`);
      assert.equal(counted.status, 0, `the counted reference ${command} of small failed: ${counted.stderr.slice(-2000)}`);
      assert.ok(counted.youngCollections > 0, 'the reference counted its collections');
      return { peakMiB: free.peakMiB, youngCollections: counted.youngCollections };
    }));
  }
  return references.get(command);
};

// Every command line below runs in its own processes, so they all run at once, after the plan's in-process reading.
test('command lines', { concurrency: true }, async (t) => {
  await Promise.all([
    t.test('the lint of a large spec: while the operation runs, the command line holds no copy of the spec it parsed', lintHoldsOneCopy),
    t.test('a warm apply: the build holds no copy of the previous deployed spec\'s content beside the spec it applies', { timeout: 120000 }, warmApplyHoldsOneSpec),
    // The no-op row (helpers/memory-budget.js `noop`) measures a changed-only apply with nothing to send, not an ineligible one that
    // falls back to a full build: measure() fails a noop run that reports another decision or writes.
    t.test('the no-op benchmark: a changed-only apply over a certified baseline sends no write', async ({ signal }) => {
      const run = await measure({ command: 'noop', input: 'small', traceGc: false, signal });
      assert.equal(run.status, 0, run.stderr.slice(-2000));
      assert.equal(run.writes, 0);
      assert.match(run.stdout, /"changedOnly":\{"decision":"noop"/);
    }),
    ...CASES.map(largeSpec),
  ]);
  function largeSpec({ command, input, margin, countTimes, totalCount }) {
    const counts = totalCount ? ` and makes at most ${totalCount} young collections in total` : `, at most ${countTimes}x its young collections`;
    return t.test(`${command} of ${input}: completes within the small reference's peak + ${margin} MiB${counts}`, { timeout: 90000 }, async (st) => {
      // Only the bounded run needs the reference's peak, so the other two start beside the reference.
      const { signal } = st;
      const unbounded = Promise.all([measure({ command, input, traceGc: false, signal }), measure({ command, input, nodeFlags: YOUNG_1MIB, signal })]);
      unbounded.catch(() => {}); // awaited below; a failed reference must not leave its rejection unhandled
      const reference = await referenceOf(command, t.signal);
      const budget = Math.ceil(reference.peakMiB + margin);
      const [[free, counted], bounded] = await Promise.all([unbounded, measure({ command, input, budget, traceGc: false, signal })]);
      assert.equal(free.status, 0, `the unconstrained run failed: ${free.stderr.slice(-2000)}`);
      for (const [run, what] of [[bounded, `within ${budget} MiB (reference peak ${reference.peakMiB} + ${margin})`], [counted, 'with a 1 MiB young generation']]) {
        assert.equal(run.status, 0, `exit ${run.status} after ${run.requests} requests ${what}: ${run.stderr.slice(-2000)}`);
        // The counted run's stdout carries --trace-gc lines, broken where they cross output chunks, so only a bounded run's is compared.
        if (run === bounded) assert.equal(run.stdout, free.stdout);
        assert.equal(run.requests, free.requests);
        assert.deepEqual(run.foreign, []);
        assert.deepEqual(run.leftovers, { temp: [], locks: [] });
      }
      if (totalCount) {
        // Both counts and their difference are printed on a passing run too, so each platform's figures can be read off any run.
        const figures = `${command} ${input} young collections (${process.platform}, Node ${process.versions.node.split('.')[0]}): ${input}=${counted.youngCollections}, `
          + `small=${reference.youngCollections}, ${input}-small=${counted.youngCollections - reference.youngCollections}`;
        st.diagnostic(figures);
        assert.ok(counted.youngCollections <= totalCount, `${figures}; total limit=${totalCount}, exceeded by ${counted.youngCollections - totalCount}`);
        return;
      }
      const limit = countTimes * reference.youngCollections;
      assert.ok(counted.youngCollections <= limit, `${counted.youngCollections} young-generation collections (at most ${countTimes} x the reference's ${reference.youngCollections} = ${limit})`);
    });
  }
});
