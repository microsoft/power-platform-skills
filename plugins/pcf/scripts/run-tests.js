#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { runGuardedTestSuite, reportAzCalls } = require('./tests/helpers/az-guard.js');
const root = __dirname;
function findTests(dir) {
  const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  const tests = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) tests.push(...findTests(full));
    else if (/.test.js$/.test(entry.name)) tests.push(full);
  }
  return tests;
}
const tests = findTests(path.join(root, 'tests'));
if (!tests.length) { console.error('No tests found under scripts/tests'); process.exit(1); }

// --area, --layer, --kind, --changed [<git-ref>], --why, --list and --shard, as the model-apps runner takes them
// (plugins/model-apps/AGENTS.md "Test stamps"): its selector, read from the checkout, over this plugin's tests. Without one of them this is
// not read, so an installed plugin, which has no model-apps suite beside it, runs as before.
function selection(args) {
  const pluginRoot = path.dirname(root);
  const repoRoot = path.resolve(pluginRoot, '..', '..');
  const helpers = path.join(repoRoot, 'evals', 'model-apps', 'suite', 'scripts', 'tests', 'helpers');
  if (!fs.existsSync(path.join(helpers, 'test-select.js'))) return { exit: 2, stderr: 'selecting tests needs a checkout of the repository: run with no option\n' };
  const { selectedRun } = require(path.join(helpers, 'test-select.js'));
  const { shardOption, filesOfShard } = require(path.join(helpers, 'test-shard.js'));
  const { changedSelection } = require(path.join(helpers, 'test-changed.js'));
  const { shard, error } = shardOption(args);
  if (error) return { exit: 2, stderr: `${error}\n` };
  const files = tests.map((file) => path.relative(pluginRoot, file));
  const read = (file) => fs.readFileSync(path.join(pluginRoot, file), 'utf8');
  const changedBy = (ref) => ({ ...changedSelection({ repoRoot, testsRoot: pluginRoot, files, read, ref }), timed: false });
  const run = selectedRun(args, files, read, shard, changedBy) || { files: filesOfShard(files, shard), report: '' };
  return run.files ? { ...run, files: run.files.map((file) => path.join(pluginRoot, file)) } : run;
}

function main(args) {
  const selected = args.some((arg) => /^--(?:area|layer|kind|changed|why|list|oracle|shard)/.test(arg)) ? selection(args) : { files: tests, report: '' };
  if ('exit' in selected) {
    process.stdout.write(selected.stdout || '');
    process.stderr.write(selected.stderr);
    return selected.exit;
  }
  process.stdout.write(selected.report);
  // Every test process finds a stand-in `az` first on PATH (tests/helpers/az-guard.js): a signed-out Azure CLI that records the calls made
  // to `az` by name through a shell or the process runner, so the run fails on them even when the test passed (what it misses: az-guard.js).
  const result = runGuardedTestSuite(os.tmpdir(), selected.files, { cwd: path.resolve(root, '..') });
  process.stdout.write(reportAzCalls(result.azCalls));
  if (selected.note) process.stdout.write(`${selected.note}\n`);
  return result.azCalls.length ? 1 : result.status ?? 1;
}

process.exitCode = main(process.argv.slice(2));
