#!/usr/bin/env node
'use strict';
// One-command regression gate for model-apps. Runs the full plugin node:test suite (or, with `--shard=<index>/<total>`, one part of it, as each CI job
// does: tests/helpers/test-shard.js) and, with `--with-sdk <sdk-repo-path>`, the vendored SDK's Jest suite under Node 20 (the canvas native module is
// built for the Node-20 ABI; the default Node fails to load it). Prints a combined PASS/FAIL and exits non-zero on any failure — the "did I break
// anything?" gate to run before every commit. The plugin suite runs in a temporary folder of its own, and the run also fails when a test leaves a file or
// folder in it, makes a `.maker-workspace` in the folder the suite runs in (the suite's root, beside scripts/tests and engine/tests) or in the plugin's
// own (runPluginSuite, below), or changes what git reports under the plugin folder (pluginStatus, below). A `.maker-workspace` is removed again only
// when it is empty: what is in it may be another process's, and the run deletes nothing it cannot show to be its own.
//
// Usage:
//   node scripts/run-tests.js [--shard=2/4]         # plugin suite only (or the second of its four parts)
//   node scripts/run-tests.js --skip-two-cell-files # without the files CI runs in two cells only (tests/helpers/two-cell-files.js)
//   node scripts/run-tests.js <test file>...        # only the files named; a name that is no test file of the suite is refused
//   node scripts/run-tests.js --area teardown [--layer root] [--kind behaviour,pin] [--list]   # stamped files only (tests/helpers/test-select.js); never the merge gate
//   node scripts/run-tests.js --changed [<git-ref>] [--why] [--list] [--yes]   # only the files that reach what changed (tests/helpers/test-changed.js); a long selection waits for --yes; never the merge gate
//   node scripts/run-tests.js --with-sdk <sdk-repo>
//   NODE20_BIN=C:/path/to/node20/dir node scripts/run-tests.js --with-sdk <sdk-repo>

const { runGuardedTestSuite, reportAzCalls } = require('./tests/helpers/az-guard.js');
const { shardOption, filesOfShard } = require('./tests/helpers/test-shard.js');
const { selectedRun, summarize } = require('./tests/helpers/test-select.js');
const { OPTION: SKIP_TWO_CELL, withoutTwoCellFiles } = require('./tests/helpers/two-cell-files.js');
const { PLUGIN_ROOT, findRepoRoot } = require('./tests/helpers/plugin-root.js');
const { installPortRolesWatch, reportUnlisted } = require('./tests/helpers/port-roles-watch.js');
const { spawnResultSync, withPathFirst } = require('../../../../plugins/model-apps/scripts/host/process-runner.js');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { makeWritesBlocking } = require('../../../../plugins/model-apps/scripts/host/output-redaction.js');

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
  // Paths stay `scripts/tests/...`-prefixed and relative to the suite's root (what the runner spawns
  // with), and a nested file keeps its subdirectory segment.
  return out.map((f) => path.join(prefix, path.relative(testsDir, f))).sort();
}

// The suite's test files: scripts/tests, then engine/tests, each sorted. A folder that is missing or holds no test file is an error, not an
// empty part of the run: the suite once lived inside the plugin and now lives in evals/model-apps/suite, and a runner that read a folder it
// could not find as "no tests there" would report a green run of nothing.
function suiteTestFiles(testsRoot) {
  const files = [];
  for (const rel of [path.join('scripts', 'tests'), path.join('engine', 'tests')]) {
    const dir = path.join(testsRoot, rel);
    const found = fs.existsSync(dir) ? pluginTestFiles(dir, rel) : [];
    if (found.length === 0) throw new Error(`no test files under ${dir}: the runner runs from the suite's root (evals/model-apps/suite), which holds scripts/tests and engine/tests`);
    files.push(...found);
  }
  return files;
}

// What git reports under the plugin folder, tracked and untracked, one line each (`git status --porcelain`, e.g. ` M scripts/lib/x.js`,
// `?? engine/new.js`), or null where git cannot say (no git on PATH, or not a checkout: an archive). The tests live outside the plugin, so a run
// that changes what git reports there was a test writing into the product tree; lines already there before the run are the developer's own edits.
// `--no-optional-locks`: a status refreshes the index and takes .git/index.lock to write it back, and two runs side by side (or a developer's own git) would contend for it; reading is all this needs.
function pluginStatus(pluginRoot, run = spawnResultSync) {
  const result = run('git', ['--no-optional-locks', 'status', '--porcelain', '--untracked-files=all', '--', '.'], { cwd: pluginRoot, encoding: 'utf8' });
  if (result.error || result.status !== 0) return null;
  return result.stdout.split('\n').filter(Boolean);
}

// The status lines a run added: what is in `after` and not in `before`. A file a developer had already changed, and a test changed again,
// keeps its line and is not seen: the check catches a test writing into a clean product tree, which is what CI runs on.
function statusAdded(before, after) {
  if (!before || !after) return null;
  return after.filter((line) => !before.includes(line));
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

// Folders a test must not make in the folder the suite runs in, or in the plugin's own. A build opens its workspace, `<app folder>/.maker-workspace`, unless it is given another, so a test that hands a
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
// The folder the suite runs in is watched too, and each folder in `watch` (the plugin's own, from main): `made` is what the run made in them that was not there before it (STRAY_NAMES, above), and `kept` the part of that which the run left in place (settleStrayFolders). `env` is the environment the suite starts from (this process's unless a runner adds to it, as tests/helpers/test-results.js does).
function runPluginSuite(files, { cwd, stdio = 'inherit', tempParent = os.tmpdir(), env = process.env, watch = [] } = {}) {
  const tempDir = fs.mkdtempSync(path.join(tempParent, 'model-apps-tests-'));
  const watched = [...new Set([path.resolve(cwd || process.cwd()), ...watch.map((dir) => path.resolve(dir))])];
  const before = watched.map((dir) => strayFoldersIn(dir));
  try {
    const run = runGuardedTestSuite(tempParent, files, { cwd, stdio, env: withTempDir(env, tempDir) });
    const settled = watched.map((dir, i) => settleStrayFolders(dir, before[i]));
    return { status: run.status, left: fs.readdirSync(tempDir).sort(), made: settled.flatMap((s) => s.made), kept: settled.flatMap((s) => s.kept), azCalls: run.azCalls };
  } finally {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    } catch (error) {
      // A process a test left running can still hold a file in it. Say where the folder is, rather than lose the summary.
      process.stderr.write(`could not remove the suite's temporary folder ${tempDir}: ${error.message}\n`);
    }
  }
}

// What the run says of the folders it made in the suite's or the plugin's folder: each by path, whether it took the folder away again (it was empty) or left it in place, and what to do about it. Nothing is said when it made none.
function reportStrayFolders({ made, kept }) {
  if (made.length === 0) return '';
  const lines = [`\n${made.length} folder(s) made in the suite's or the plugin's folder while the suite ran:`];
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

// The plugin suite, WATCHED for a function an operation hands its host at a role the inventory of port roles does not list, and
// for a call that carries more arguments than it lists (tests/helpers/port-roles.js, port-roles-watch.js): `unlisted` is each
// such place, and the run fails on one. Every process the suite starts loads the
// watcher (NODE_OPTIONS), which writes to a log in a folder of the run's own, outside the suite's temporary folder.
// PORT_ROLES_WRITE=<file> adds every role the run saw to <file> instead — the input the inventory is written from — and then
// only what the watch could not look into (`!unread`) is unlisted.
function runWatchedSuite(files, options, { env = process.env, tempParent = os.tmpdir() } = {}) {
  const rolesFile = env.PORT_ROLES_WRITE || null;
  const roles = installPortRolesWatch(tempParent, { all: rolesFile !== null });
  try {
    const run = runPluginSuite(files, { ...options, env: roles.env(env) });
    if (rolesFile !== null) fs.appendFileSync(rolesFile, roles.seen().map((line) => `${line}\n`).join(''));
    return { ...run, unlisted: roles.unlisted() };
  } finally {
    try {
      roles.remove();
    } catch (error) {
      process.stderr.write(`could not remove the port roles watch's folder: ${error.message}\n`);
    }
  }
}

// What --changed picks: test-changed.js in a process of its own (it says why).
function changedBy(testsRoot, files, ref) {
  const input = JSON.stringify({ repoRoot: findRepoRoot(testsRoot), testsRoot, files, ref });
  const result = spawnSync(process.execPath, [path.join(__dirname, 'tests', 'helpers', 'test-changed.js')], { input, encoding: 'utf8', maxBuffer: 1 << 27 });
  if (result.error || result.status !== 0) throw new Error(result.stderr || (result.error && result.error.message) || 'the --changed selector failed');
  return { ...JSON.parse(result.stdout), cores: os.availableParallelism() };
}

// `testsRoot` is the suite's root, which holds scripts/tests and engine/tests (evals/model-apps/suite); the suite runs there, so a test names
// itself and its neighbours `scripts/tests/...`. `pluginRoot` is the product the tests exercise (plugins/model-apps).
function main(argv, { testsRoot = path.join(__dirname, '..'), pluginRoot = PLUGIN_ROOT } = {}) {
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
  let all;
  try {
    all = suiteTestFiles(testsRoot);
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    return 2;
  }
  const readTest = (file) => fs.readFileSync(path.join(testsRoot, file), 'utf8');
  if (args.includes(SKIP_TWO_CELL)) all = withoutTwoCellFiles(all, readTest);
  // Only the stamped files an --area, --layer or --kind asks for (tests/helpers/test-select.js); null without one, and the full run is as it was.
  // --skip-two-cell-files is this runner's own, taken above: the selector, which pcf's runner reads too, refuses what it does not know.
  const selected = selectedRun(args.filter((arg) => arg !== SKIP_TWO_CELL), all, readTest, shard, (ref) => changedBy(testsRoot, all, ref));
  if (selected && 'exit' in selected) { makeWritesBlocking(process.stdout, process.stderr); process.stdout.write(selected.stdout || ''); process.stderr.write(selected.stderr); return selected.exit; }
  const files = selected ? selected.files : filesOfShard(all, shard);
  process.stdout.write(`\n=== plugin node:test (${files.length} files${shard ? `, part ${shard.index} of ${shard.total}` : ''}) ===\n${selected ? selected.report : ''}`);
  const statusBefore = pluginStatus(pluginRoot);
  const plugin = runWatchedSuite(files, { cwd: testsRoot, watch: [pluginRoot] });
  const changed = statusAdded(statusBefore, pluginStatus(pluginRoot));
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
  process.stdout.write(reportStrayFolders(plugin) + reportAzCalls(plugin.azCalls) + reportUnlisted(plugin.unlisted));
  results.push({ name: 'nothing made in the suite or plugin folder', ok: plugin.made.length === 0 });
  if (changed && changed.length) {
    process.stdout.write(`\n${changed.length} change(s) in the plugin folder (git status) that were not there before the suite ran:\n${changed.slice(0, 50).map((line) => `  ${line}\n`).join('')}A test must write into a temporary folder (scripts/tests/helpers/temp-dirs.js), never into plugins/model-apps.\n`);
  }
  const statusCheck = 'nothing changed in the plugin folder (git status)';
  results.push(changed ? { name: statusCheck, ok: changed.length === 0 } : { name: statusCheck, ok: true, skipped: 'git cannot say: no git, or not a checkout' });
  results.push({ name: 'no call to the stand-in az (by name, through a shell or the process runner)', ok: plugin.azCalls.length === 0 });
  results.push({ name: 'no function and no argument position handed to a host that the inventory of port roles does not list', ok: plugin.unlisted.length === 0 });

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

module.exports = { pluginTestFiles, suiteTestFiles, pluginStatus, statusAdded, sdkTestSpec, summarize, runPluginSuite, reportStrayFolders, withTempDir, main };
