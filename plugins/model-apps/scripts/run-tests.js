#!/usr/bin/env node
'use strict';
// One-command regression gate for model-apps. Runs the full plugin node:test suite (or, with `--shard=<index>/<total>`, one part of it, as each CI job
// does: tests/helpers/test-shard.js) and, with `--with-sdk <sdk-repo-path>`, the vendored SDK's Jest suite under Node 20 (the canvas native module is
// built for the Node-20 ABI; the default Node fails to load it). Prints a combined PASS/FAIL and exits non-zero on any failure — the "did I break
// anything?" gate to run before every commit. The plugin suite runs in a temporary folder of its own, and the run also fails when a test leaves a file or
// folder in it, or makes a `.maker-workspace` in the plugin's own folder, which is the folder the suite runs in (runPluginSuite, below). That one is
// removed again only when it is empty: what is in it may be another process's, and the run deletes nothing it cannot show to be its own.
//
// Usage:
//   node scripts/run-tests.js [--shard=2/4]         # plugin suite only (or the second of its four parts)
//   node scripts/run-tests.js --area teardown [--layer root] [--kind behaviour,pin] [--list]   # stamped files only (tests/helpers/test-select.js); never the merge gate
//   node scripts/run-tests.js --with-sdk <sdk-repo>
//   NODE20_BIN=C:/path/to/node20/dir node scripts/run-tests.js --with-sdk <sdk-repo>

const { runGuardedTestSuite, reportAzCalls } = require('./tests/helpers/az-guard.js');
const { shardOption, filesOfShard } = require('./tests/helpers/test-shard.js');
const { selectedRun, summarize } = require('./tests/helpers/test-select.js');
const { spawnResultSync, withPathFirst } = require('./host/process-runner.js');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { makeWritesBlocking } = require('./host/output-redaction.js');

// Node-20 bin dir for the SDK Jest suite (its canvas native module is built for the Node-20 ABI).
// Portable: set NODE20_BIN=<dir-containing-node20> or pass nothing to skip the SDK suite.
const NODE20_BIN = process.env.NODE20_BIN || null;

// The plugin test files to run, as repo-relative paths (sorted, stable order).
//
// RECURSIVE on purpose. This used to be a flat `readdirSync`, which silently ran zero tests from any
// `scripts/tests/<subdir>/*.test.js` — the file would be committed, reviewed and green, and never
// execute. Nothing else in CI would notice, because the runner reports success on the files it did
// find. Every test file today happens to be top-level, so this changes nothing now; it removes the
// trap for the first one that is not. `helpers/` holds fixtures, not tests, so the `.test.js` suffix
// (not the directory) remains the selector.
function pluginTestFiles(testsDir, prefix = path.join('scripts', 'tests')) {
  const out = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.test.js')) out.push(full);
    }
  };
  walk(testsDir);
  // Paths stay `scripts/tests/...`-prefixed and relative to the PLUGIN root (what the runner spawns
  // with), and a nested file keeps its subdirectory segment.
  return out.map((f) => path.join(prefix, path.relative(testsDir, f))).sort();
}

// Resolve the SDK package dir + whether it (and a Node-20 bin dir) are present.
function sdkTestSpec(sdkPath, node20Bin) {
  const pkgDir = sdkPath ? path.join(sdkPath, 'packages', 'cds-maker-sdk') : null;
  return {
    pkgDir,
    pkgExists: !!pkgDir && fs.existsSync(pkgDir),
    node20Bin,
    node20Exists: !!node20Bin && fs.existsSync(node20Bin),
  };
}

// Folders a test must not make in the folder the suite runs in, which is the plugin's own. A build opens its workspace, `<app folder>/.maker-workspace`, unless it is given another, so a test that hands a
// build `process.cwd()` as its app folder (or none, which a build reads as `.`) made `plugins/model-apps/.maker-workspace` and left it there: empty, and in no .gitignore. Nothing about such a folder says
// which test made it, and the next run finds it already there and takes it for one that always was, so a leak of this kind can only be caught by the run that makes it.
const STRAY_NAMES = ['.maker-workspace'];

// Which of them `dir` holds, whatever they are (a link is there too).
function strayFoldersIn(dir) {
  return STRAY_NAMES.filter((name) => {
    try {
      fs.lstatSync(path.join(dir, name));
      return true;
    } catch {
      return false;
    }
  });
}

// Remove `folder` when it is a plain folder with nothing in it, and say whether it is gone. A link is not a plain folder, whatever it points at — Node reports a junction on Windows as a link too — and is never removed:
// a removal that follows it reaches what it points at. `rmdir` is not recursive and refuses a folder that has anything in it (ENOTEMPTY, or EEXIST where the system says so), which is what spares another process's
// workspace. A folder that cannot be removed for any other reason (an empty one that another process holds open, on Windows) is kept too: failing to remove is the safe answer here.
function removeIfEmpty(folder) {
  try {
    if (!fs.lstatSync(folder).isDirectory()) return false;
    fs.rmdirSync(folder);
    return true;
  } catch {
    return false;
  }
}

// What a run made: the stray folders `dir` holds now that it did not hold before the run, named by path (`made`). One that was there before the run is not the run's to answer for, and stays as it is.
//
// That a folder is there now and was not before the run does not make it the suite's. Another process can open its own workspace in the same folder while the suite runs — a build started by hand beside it opens
// `<app folder>/.maker-workspace` — and what is in it is that process's baseline and lock; a removal of everything in the folder, which this once was, took a live build's workspace away. The run cannot tell the two
// apart, so it deletes nothing it cannot show to be its own: it names the folder, and fails on it, and takes it away only when it is empty (removeIfEmpty). What it leaves — a folder with something in it, a link, a
// file — is `kept`, for the developer to delete when they know whose it is. The next run finds a kept folder already there and takes it for one that always was, which is why the report says to delete it (reportStrayFolders).
function settleStrayFolders(dir, before) {
  const made = strayFoldersIn(dir).filter((name) => !before.includes(name)).map((name) => path.join(dir, name));
  const kept = [];
  for (const folder of made) if (!removeIfEmpty(folder)) kept.push(folder);
  return { made, kept };
}

// The plugin suite runs in a temporary folder of its own: TEMP, TMP and TMPDIR point into it, so os.tmpdir() does too,
// in every test file and in every process a test starts. Whatever is still in it when the suite ends was left by a test
// that did not clean up after itself, so the run names it and fails. A full run used to leave about 260 folders in the
// developer's own temp folder, which grew by hundreds of thousands of entries; tests/helpers/temp-dirs.js is the shared
// way to clean up. The private folder is removed either way, so a leak never reaches the developer's temp folder.
// The folder the suite runs in is watched too: `made` is what the run made in it that was not there before it (STRAY_NAMES, above), and `kept` the part of that which the run left in place (settleStrayFolders). `env` is the environment the suite starts from (this process's unless a runner adds to it, as tests/helpers/test-results.js does).
function runPluginSuite(files, { cwd, stdio = 'inherit', tempParent = os.tmpdir(), env = process.env } = {}) {
  const tempDir = fs.mkdtempSync(path.join(tempParent, 'model-apps-tests-'));
  const here = cwd || process.cwd();
  const before = strayFoldersIn(here);
  try {
    const run = runGuardedTestSuite(tempParent, files, { cwd, stdio, env: withTempDir(env, tempDir) });
    return { status: run.status, left: fs.readdirSync(tempDir).sort(), ...settleStrayFolders(here, before), azCalls: run.azCalls };
  } finally {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    } catch (error) {
      // A process a test left running can still hold a file in it. Say where the folder is, rather than lose the summary.
      process.stderr.write(`could not remove the suite's temporary folder ${tempDir}: ${error.message}\n`);
    }
  }
}

// What the run says of the folders it made in the plugin's own folder: each by path, whether it took the folder away again (it was empty) or left it in place, and what to do about it. Nothing is said when it made none.
function reportStrayFolders({ made, kept }) {
  if (made.length === 0) return '';
  const lines = [`\n${made.length} folder(s) made in the plugin's own folder while the suite ran:`];
  for (const folder of made) lines.push(`  ${folder}  ${kept.includes(folder) ? '(left in place)' : '(empty: removed again)'}`);
  if (kept.length) {
    lines.push('A folder left in place has something in it, or is not a plain folder, and the run does not remove what it cannot show to be its own: another process may have made it while the suite ran (a build started beside the suite opens .maker-workspace in the folder it is given). Delete it by hand once you know it is not in use; until then the next run takes it for one that was always there, and a leak is not caught again.');
  }
  lines.push('A test that runs a build must give it a folder and a workspace of its own: a temporary folder it removes (scripts/tests/helpers/temp-dirs.js), never process.cwd(). With no workspace given, a build opens <app folder>/.maker-workspace.');
  return `${lines.join('\n')}\n`;
}

// os.tmpdir() reads TEMP, then TMP, on Windows, and TMPDIR on macOS and Linux. Windows names are case-insensitive, so every
// spelling already in the environment is dropped first: a child handed both `Temp` and `TEMP` would see only one of them,
// and not necessarily ours.
function withTempDir(env, dir) {
  const rest = {};
  for (const [name, value] of Object.entries(env)) if (!/^(TEMP|TMP|TMPDIR)$/i.test(name)) rest[name] = value;
  return { ...rest, TEMP: dir, TMP: dir, TMPDIR: dir };
}

function main(argv, { pluginRoot = path.join(__dirname, '..') } = {}) {
  const args = argv.slice(2);
  const { shard, error: shardError } = shardOption(args);
  if (shardError) { process.stderr.write(`${shardError}\n`); return 2; }
  const sdkIdx = args.indexOf('--with-sdk');
  const sdkPath = sdkIdx > -1 && args[sdkIdx + 1] && !args[sdkIdx + 1].startsWith('--') ? args[sdkIdx + 1] : null;
  if (sdkIdx > -1 && !sdkPath) {
    // `--with-sdk` is a regression gate opt-in; silently skipping on a missing path makes a
    // supposedly SDK-covered run green, so treat the omitted value as a usage error.
    process.stderr.write('Usage: node scripts/run-tests.js [--with-sdk <sdk-repo-path>]\n');
    return 2;
  }
  const results = [];

  // 1) Plugin suite (current Node), with the engine's own tests (engine/tests): a test folder the runner does not walk never runs.
  const engineTests = path.join(pluginRoot, 'engine', 'tests');
  const all = [...pluginTestFiles(path.join(pluginRoot, 'scripts', 'tests')), ...(fs.existsSync(engineTests) ? pluginTestFiles(engineTests, path.join('engine', 'tests')) : [])];
  // Only the stamped files an --area, --layer or --kind asks for (tests/helpers/test-select.js); null without one, and the full run is as it was.
  const selected = selectedRun(args, all, (file) => fs.readFileSync(path.join(pluginRoot, file), 'utf8'), shard);
  if (selected && 'exit' in selected) { makeWritesBlocking(process.stdout, process.stderr); process.stdout.write(selected.stdout || ''); process.stderr.write(selected.stderr); return selected.exit; }
  const files = selected ? selected.files : filesOfShard(all, shard);
  process.stdout.write(`\n=== plugin node:test (${files.length} files${shard ? `, part ${shard.index} of ${shard.total}` : ''}) ===\n${selected ? selected.report : ''}`);
  const plugin = runPluginSuite(files, { cwd: pluginRoot });
  results.push({ name: 'plugin node:test', ok: plugin.status === 0 });
  // What follows is this process's own report, and `process.exit(main())` follows it at once: blocking writes put it in the
  // pipe whole (host/output-redaction.js makeWritesBlocking). Made again before the summary, because the SDK suite's children
  // share these streams, and a child that dies before Node restores the pipe's flags can leave it non-blocking.
  makeWritesBlocking(process.stdout, process.stderr);
  if (plugin.left.length) {
    process.stdout.write(`\n${plugin.left.length} file(s) or folder(s) left in the suite's temporary folder:\n`);
    for (const name of plugin.left.slice(0, 50)) process.stdout.write(`  ${name}\n`);
    if (plugin.left.length > 50) process.stdout.write(`  ... and ${plugin.left.length - 50} more\n`);
    process.stdout.write('A test must remove every file and folder it makes (scripts/tests/helpers/temp-dirs.js).\n');
  }
  results.push({ name: 'nothing left in the temporary folder', ok: plugin.left.length === 0 });
  process.stdout.write(reportStrayFolders(plugin) + reportAzCalls(plugin.azCalls));
  results.push({ name: 'nothing made in the plugin folder', ok: plugin.made.length === 0 });
  results.push({ name: 'no call to the stand-in az (by name, through a shell or the process runner)', ok: plugin.azCalls.length === 0 });

  // 2) SDK Jest suite (opt-in, Node 20).
  if (sdkPath) {
    const node20Bin = process.env.NODE20_BIN || NODE20_BIN;
    const spec = sdkTestSpec(sdkPath, node20Bin);
    if (!spec.pkgExists) {
      process.stdout.write(`\n(skipping SDK tests — ${spec.pkgDir} not found)\n`);
      results.push({ name: 'cds-maker-sdk Jest', ok: true, skipped: 'SDK package not found' });
    } else if (!spec.node20Exists) {
      process.stdout.write(`\n(skipping SDK tests — set NODE20_BIN to a Node-20 bin dir${node20Bin ? ` (not found at ${node20Bin})` : ''})\n`);
      results.push({ name: 'cds-maker-sdk Jest', ok: true, skipped: 'no Node 20 (set NODE20_BIN)' });
    } else {
      process.stdout.write('\n=== cds-maker-sdk Jest (Node 20) ===\n');
      // Node 20 first on the path. On Windows, where names are case-insensitive, an added `PATH` beside the
      // inherited `Path` would leave two values, of which Node passes the child only one.
      const env = withPathFirst(process.env, spec.node20Bin);
      // npm is resolved from the Node 20 PATH above, and started without a shell.
      const sdk = spawnResultSync('npm', ['test'], { cwd: spec.pkgDir, stdio: 'inherit', env }, { env });
      results.push({ name: 'cds-maker-sdk Jest', ok: sdk.status === 0 });
    }
  }

  // Summary.
  makeWritesBlocking(process.stdout, process.stderr);
  process.stdout.write('\n=== regression summary ===\n');
  const { lines, exitCode } = summarize(results, selected && selected.note);
  for (const l of lines) process.stdout.write(`${l}\n`);
  return exitCode;
}

if (require.main === module) {
  process.exit(main(process.argv));
}

module.exports = { pluginTestFiles, sdkTestSpec, summarize, runPluginSuite, reportStrayFolders, withTempDir, main };
