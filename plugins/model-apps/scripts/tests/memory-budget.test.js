'use strict'; // @test area=hosts layer=entry kind=guard
// The memory a command line needs on a large spec, held relative to the same command on a small spec, measured in the same test on
// the same Node (helpers/memory-budget.js `small`: one table, a few rows, no inline resource). Each case runs one ordinary command
// line in fresh Node processes against the repository's fake Dataverse:
//   - unconstrained, for its output and request count, and the reference's, for its peak heap;
//   - with a V8 old-space limit of the reference's peak plus a stated margin, where it must complete with the unconstrained run's
//     output and requests and leave no scratch or lock behind — so a path that again needs a larger limit than its own fails here,
//     on whatever Node runs it, without a fixed heap number that sits at the path's own boundary;
//   - with the young generation held to 1 MiB (--min/--max-semi-space-size) and --trace-gc, where its young-generation collections
//     are counted against the reference's: a measure of the bytes allocated that hardly moves between Node versions and platforms.
// Measured on Windows (count relative to the reference, and the limit each needs; the reference's default peak is 19 MiB for the
// preview, 42 for the live plan, 44 for the download, and its count 25, 54 and 68):
//   preview r128   1.0x (the branch before the preview dropped the sample rows it never draws: 18x); completes at 48 MiB
//   live r128      17.5x (the branch before the engine host dropped its request copies: 83x); completes at 72-80 MiB
//   download w31   1.0-1.2x (the branch before the host decoder reached the engine: 48-51x); completes at 40 MiB (that branch: 80)
//   download w48   1.0-1.2x (that branch: 73-78x); completes at 48 MiB (that branch: 128)
//   download pw48  1.2x (that branch: 73x); completes at 64 MiB (that branch fails at 64, 80 and 128 and leaves its staged pages)
// Each count limit leaves at least 40% head-room over the highest measured ratio and fails the earlier branch by over twice. Each
// limit's margin leaves at least 20 MiB over the largest smallest limit measured; the downloads' at least 44 MiB (about 108 MiB in
// all), as one run of w48 under heavy machine load aborted at the reference's peak + 32 MiB, where 14 runs after it, 10 of them at
// once, passed: a limit near what a path is seen to need is that coin toss again. The earlier download needed 128 MiB at w48.

const test = require('node:test');
const assert = require('node:assert/strict');
const v8 = require('node:v8');
const vm = require('node:vm');
const { measure } = require('./helpers/memory-budget.js');
const { createNodeEngine } = require('../host/engine-node-host.js');
const { createNodeEngine: createCoreEngine, handOver } = require('../host/engine-node-core.js');
// Loaded here, at the top of the file, so its removal of the temp folders is a hook of the file's root test: loaded first inside one of
// the concurrent cases below, it would be that case's hook and remove the other cases' certificates the moment that case ended.
require('./helpers/temp-dirs.js');

// The plan rows (a dry, live or sample-data plan of a large spec): what the engine admitted must not stay live beside the copy its
// plan delegate is handed. Measured in this process, against the size of one copy of the same spec measured here: the live heap
// after a full collection, inside the delegate once the engine's call has returned. The branch before the engine's frames let go of
// the admitted snapshot held two copies there (2.04x one, on Node 20, 22 and 26); now only the delegate's own is (1.20-1.21x: a
// copy the engine builds is a little larger than the spec as written). The limit, 1.6x, is a third over the one and a fifth under
// the other. Run first and alone, so no concurrent case's traffic is in the heap it reads.
test('a plan: once its delegate runs, the engine holds no copy of the spec beside the delegate\'s own', async () => {
  v8.setFlagsFromString('--expose-gc');
  const gc = vm.runInNewContext('gc');
  const rows = 300000;
  const spec = () => ({ appName: 'Memory', probe: Array.from({ length: rows }, (_, i) => ({ i, name: `row ${i}` })) });
  const live = () => { gc(); gc(); return process.memoryUsage().heapUsed; };
  let seen = null;
  const engine = createNodeEngine({ env: {}, legacy: { planBuild: async (args) => {
    await new Promise((resolve) => setImmediate(resolve));
    seen = { heap: live(), rows: args.spec.probe.length };
    args.spec.probe.push('written'); // the delegate's own: it may write it
    return { ok: true, payload: {} };
  } } });
  const request = (given) => ({ op: 'app.plan', input: { spec: given, env: 'https://contoso.crm.dynamics.com', workspaceDir: 'w', options: {} } });
  // A first run loads the operation's modules, so what the measured run reads is its spec alone.
  const first = await engine.run(request({ appName: 'Memory', probe: [] }));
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
  assert.ok(ratio < 1.6, `live while the delegate plans: ${ratio.toFixed(2)}x one copy of the spec (${(copy / 1048576).toFixed(1)} MiB)`);
});

// The lint and the verification of a large spec: the spec the command line parsed must not stay live beside the engine's once the
// request is handed over (host/engine-node-core.js handOver, as lint-app-spec.js and verify-model-app.js call it). Measured as the
// plan rows are, inside a files port given in place of the host's own, which is handed a copy of its own (so one more copy is live
// there on every branch). The branch before the host let go of a handed-over input kept the caller's copy there too (2.64x one on Node 20,
// 22 and 26); now the engine's and the port's are (2.03-2.04x). The limit, 2.35x, is 0.3x from each.
test('a handed-over request: while the operation runs, the host holds no copy of the spec its caller parsed', async () => {
  v8.setFlagsFromString('--expose-gc');
  const gc = vm.runInNewContext('gc');
  const rows = 300000;
  const live = () => { gc(); gc(); return process.memoryUsage().heapUsed; };
  const spec = () => ({ schemaVersion: 2, probe: Array.from({ length: rows }, (_, i) => ({ i, name: `row ${i}` })) });
  let seen = null;
  const engine = createCoreEngine({ env: {}, files: { appSourceFileErrors: (given) => {
    if (given.probe && given.probe.length === rows) seen = { heap: live() };
    return [];
  } } });
  // The spec is made inside the request, as a command line parses it into one and lets go of its own name for it.
  const lint = (make) => engine.run(handOver({ op: 'spec.lint', input: { spec: make(), profile: 'structural', appDir: 'app' } }));
  // A first run loads the operation's modules, so what the measured run reads is its spec alone.
  const first = await lint(() => ({ schemaVersion: 2, probe: [] }));
  assert.equal(first.ok, true, JSON.stringify(first.error));
  let one = spec();
  const empty = (one = null, live());
  one = spec();
  const copy = live() - empty;
  one = null;
  const before = live();
  const envelope = await lint(spec);
  assert.equal(envelope.ok, true, JSON.stringify(envelope.error));
  assert.ok(seen, 'the files port was asked');
  const ratio = (seen.heap - before) / copy;
  assert.ok(ratio < 2.35, `live while the operation runs: ${ratio.toFixed(2)}x one copy of the spec (${(copy / 1048576).toFixed(1)} MiB)`);
});

// The warm applies (an apply, a changed-only apply, a changed-only apply with nothing to send, over an app already deployed from the
// same spec): the previous deployed spec the build reads must not stay live beside the one it applies. Measured as the most heap
// left after a full collection, against the same apply over an app deployed from the small spec (the same update, with a previous
// spec that holds nothing), on a spec with a 16 MiB inline web resource that the previous spec holds too. Both run at a limit they
// clear with room (their peaks are 90-144 MiB on Node 20 to 26), so each collects at the same pace. The branch before the build
// held only what it reads of the previous spec kept a copy of the resource: +14.9, +15.9 and +17.0 MiB on Node 26, 20 and 22
// (86.8 against 71.9 on 26). Now the difference is -1.1, -0.1 and +1.0 MiB. The limit, half the resource, leaves about 7 MiB
// over the one and 7 under the other.
test('a warm apply: the build holds no copy of the previous deployed spec\'s content beside the spec it applies', { timeout: 120000 }, async () => {
  const [again, over] = await Promise.all(['again', 'over'].map((command) => measure({ command, input: 'w16', budget: 160 })));
  for (const run of [again, over]) assert.equal(run.status, 0, `exit ${run.status} after ${run.requests} requests: ${run.stderr.slice(-2000)}`);
  assert.deepEqual(again.leftovers, { temp: [], locks: [] });
  // The most left after a collection is only seen when a full one falls near the peak: run beside the other, the reference has once
  // read 78.2 where it reads 92-93 alone (Node 20). A reference read low only overstates the difference, so on a failure it is read
  // once more, alone, and the higher reading kept; the branch before still failed by as much.
  let reference = over.retainedMiB;
  if (again.retainedMiB - reference >= 8) {
    const alone = await measure({ command: 'over', input: 'w16', budget: 160 });
    assert.equal(alone.status, 0, `exit ${alone.status} after ${alone.requests} requests: ${alone.stderr.slice(-2000)}`);
    reference = Math.max(reference, alone.retainedMiB);
  }
  const extra = again.retainedMiB - reference;
  assert.ok(extra < 8, `the apply over its own deployed spec kept ${extra.toFixed(1)} MiB more live (${again.retainedMiB} against ${reference})`);
});

const YOUNG_1MIB = ['--max-semi-space-size=1', '--min-semi-space-size=1'];
// margin: MiB over the reference's peak for the bounded run; countTimes: young collections at most this many times the reference's.
const CASES = [
  // A preview renders the spec alone: no request.
  { command: 'preview', input: 'r128', margin: 48, countTimes: 3 },
  // A live plan of 128,000 sample rows reads the environment before it plans.
  { command: 'live', input: 'r128', margin: 64, countTimes: 25 },
  // A download over an earlier spec that holds a 31 MiB, or a 48 MiB, inline web resource reads that file back.
  { command: 'download', input: 'w31', margin: 64, countTimes: 3 },
  { command: 'download', input: 'w48', margin: 64, countTimes: 3 },
  // The same over an app with pages, whose earlier spec holds a 48 MiB SVG: the pages are staged on disk before the spec is published.
  { command: 'download', input: 'pw48', margin: 64, countTimes: 3 },
];

const references = new Map();
const referenceOf = (command) => {
  if (!references.has(command)) {
    references.set(command, Promise.all([
      measure({ command, input: 'small', traceGc: false }),
      measure({ command, input: 'small', nodeFlags: YOUNG_1MIB }),
    ]).then(([free, counted]) => {
      assert.equal(free.status, 0, `the reference ${command} of small failed: ${free.stderr.slice(-2000)}`);
      assert.equal(counted.status, 0, `the counted reference ${command} of small failed: ${counted.stderr.slice(-2000)}`);
      assert.ok(counted.youngCollections > 0, 'the reference counted its collections');
      return { peakMiB: free.peakMiB, youngCollections: counted.youngCollections };
    }));
  }
  return references.get(command);
};

test('large specs: each command line completes within its reference plus a margin and allocates about what its reference does', { concurrency: true }, async (t) => {
  await Promise.all(CASES.map(({ command, input, margin, countTimes }) => t.test(`${command} of ${input}: completes within the small reference's peak + ${margin} MiB, at most ${countTimes}x its young collections`, { timeout: 90000 }, async () => {
    const reference = await referenceOf(command);
    const budget = Math.ceil(reference.peakMiB + margin);
    const [free, bounded, counted] = await Promise.all([
      measure({ command, input, traceGc: false }),
      measure({ command, input, budget, traceGc: false }),
      measure({ command, input, nodeFlags: YOUNG_1MIB }),
    ]);
    assert.equal(free.status, 0, `the unconstrained run failed: ${free.stderr.slice(-2000)}`);
    for (const [run, what] of [[bounded, `within ${budget} MiB (reference peak ${reference.peakMiB} + ${margin})`], [counted, 'with a 1 MiB young generation']]) {
      assert.equal(run.status, 0, `exit ${run.status} after ${run.requests} requests ${what}: ${run.stderr.slice(-2000)}`);
      // The counted run's stdout carries --trace-gc lines, broken where they cross output chunks, so only a bounded run's is compared.
      if (run === bounded) assert.equal(run.stdout, free.stdout);
      assert.equal(run.requests, free.requests);
      assert.deepEqual(run.foreign, []);
      assert.deepEqual(run.leftovers, { temp: [], locks: [] });
    }
    const limit = countTimes * reference.youngCollections;
    assert.ok(counted.youngCollections <= limit, `${counted.youngCollections} young-generation collections (at most ${countTimes} x the reference's ${reference.youngCollections} = ${limit})`);
  })));
});
