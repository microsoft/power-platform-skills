'use strict';
// The wide measurement, for analysis only (never in a test, never in CI): runs the feature tests that reach an operation's entry
// functions under the op-closure.js recorder (op-closure-preload.js in every process, the spawned command lines included) and reports
// per operation what they executed beyond op-closure-driver.js. The driver is the ratchet because it is fast and deterministic; the
// feature tests reach the branches one fake environment does not (refusals, recoveries, halts, other spec shapes), so the analysis
// needs both. A test that fails under the recorder still counts for what it ran: its outcome is reported, not asserted.
//
//   node scripts/tests/helpers/op-closure-wide.js <out.json> [--concurrency N] [test files…]
//
// With no files it takes every test file that names an operation's entry (ENTRY below), less the closure ratchets themselves.
const { PLUGIN_ROOT, TESTS_ROOT } = require('./plugin-root.js');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { OPERATIONS, measureOperation } = require('./op-closure-baseline.js');

const PLUGIN = path.resolve(PLUGIN_ROOT);
const TESTS = path.join(TESTS_ROOT, 'scripts', 'tests');
const ENTRY = /\b(buildModelApp|runBuildCommand|verifyDeployment|teardownModelApp|readerFor|verifySpec|createLifecycleHarness)\b|(build|verify|teardown)-model-app\.js/;
// The ratchets spawn drivers of their own and measure nothing a feature test does not already reach.
const SKIP = new Set(['architecture/op-closure.test.js', 'architecture/read-closure.test.js']);

function selectTests() {
  return fs.readdirSync(TESTS, { recursive: true }).map((f) => f.split(path.sep).join('/')).filter((f) => f.endsWith('.test.js') && !SKIP.has(f) && ENTRY.test(fs.readFileSync(path.join(TESTS, f), 'utf8'))).sort();
}

function wide(files, concurrency) {
  const out = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'op-closure-wide-'));
  const env = { ...process.env, OP_CLOSURE_OUT: out, NODE_OPTIONS: `--require ${JSON.stringify(path.join(__dirname, 'op-closure-preload.js'))}` };
  delete env.NODE_TEST_CONTEXT;
  delete env.OP_CLOSURE_COVERAGE;
  const run = spawnSync(process.execPath, ['--test', `--test-concurrency=${concurrency}`, ...files.map((f) => path.join('scripts', 'tests', f))], { cwd: PLUGIN, env, encoding: 'utf8', timeout: 3600000, maxBuffer: 256 * 1024 * 1024 });
  const summary = Object.fromEntries([...(run.stdout || '').matchAll(/^ℹ (tests|pass|fail|cancelled|duration_ms) (\S+)$/gm)].map(([, k, v]) => [k, Number(v)]));
  // The default reporter on a pipe is `spec`; its closing section lists each failure as
  //   ✖ failing tests:
  //
  //   test at scripts\tests\some.test.js:12:3
  //   ✖ the test's name (35.1ms)
  // so the file is the `test at` line before the name. `✖` lines above that section are the same failures as they ran.
  const tail = (run.stdout || '').split(/^✖ failing tests:$/m)[1] || '';
  const failed = [...new Set([...tail.matchAll(/^test at (.+?):\d+:\d+\r?\n\s*✖ (.+?)(?: \([\d.]+m?s\))?$/gm)].map(([, at, t]) => `${path.basename(at)}: ${t}`))];
  // Every process's record, merged as one run would have made it: the union of calls, loads and handed labels, and the sum of runs.
  const seen = { runs: {}, scoped: {}, ops: {} };
  const byFile = {};
  for (const name of fs.readdirSync(out)) {
    const one = JSON.parse(fs.readFileSync(path.join(out, name), 'utf8'));
    const from = (one.argv || []).find((a) => a.endsWith('.test.js')) || (one.argv || [])[0] || '?';
    for (const [op, n] of Object.entries(one.runs)) {
      seen.runs[op] = (seen.runs[op] || 0) + n;
      (byFile[op] || (byFile[op] = new Set())).add(from);
    }
    for (const [op, n] of Object.entries(one.scoped)) seen.scoped[op] = (seen.scoped[op] || 0) + n;
    for (const [op, o] of Object.entries(one.ops)) {
      const t = seen.ops[op] || (seen.ops[op] = { calls: {}, loaded: [], injected: {}, handed: [], host: {} });
      for (const [file, fns] of Object.entries(o.calls)) t.calls[file] = [...new Set([...(t.calls[file] || []), ...fns])].sort();
      for (const [file, fns] of Object.entries(o.injected)) t.injected[file] = [...new Set([...(t.injected[file] || []), ...fns])].sort();
      t.loaded = [...new Set([...t.loaded, ...o.loaded])].sort();
      t.handed = [...new Set([...t.handed, ...o.handed])].sort();
    }
  }
  fs.rmSync(out, { recursive: true, force: true });
  const ops = Object.fromEntries(Object.keys(OPERATIONS).map((op) => [op, { ...measureOperation(seen, op), drivers: [...(byFile[op] || [])].sort() }]));
  const handed = Object.fromEntries(Object.keys(OPERATIONS).map((op) => [op, [...new Set(OPERATIONS[op].recorded.flatMap((r) => (seen.ops[r] ? seen.ops[r].handed : [])))].sort()]));
  return { files, exit: run.status, summary, failed, ops, handed };
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const target = args[0];
  if (!target || target.startsWith('--')) {
    process.stderr.write('usage: node scripts/tests/helpers/op-closure-wide.js <out.json> [--concurrency N] [test files…]\n');
    process.exitCode = 2;
  } else {
    const at = args.indexOf('--concurrency');
    const concurrency = at > 0 ? Number(args[at + 1]) : 4;
    const named = args.slice(1).filter((a, i, all) => a !== '--concurrency' && all[i - 1] !== '--concurrency');
    const result = wide(named.length ? named : selectTests(), concurrency);
    fs.writeFileSync(path.resolve(target), `${JSON.stringify(result, null, 1)}\n`);
    process.stdout.write(`op-closure-wide: ${result.files.length} file(s), ${JSON.stringify(result.summary)}; wrote ${target}\n`);
  }
}

module.exports = { selectTests, wide };
