#!/usr/bin/env node
'use strict';
// Writes into scripts/tests/helpers/tree-readers.json, for each test file given (from evals/model-apps/suite; default all of the
// suite's and pcf's), the folders it reads that no chain of references leads it to: node scripts/record-tree-readers.js [<file>...]
//
// Each file is run with this file preloaded, which records what its process and the Node processes it starts load, read and list.
// A file that fails is left as it was. What a child process reads that is not Node (git) is written by hand under `byHand`.

const fs = require('node:fs');
const path = require('node:path');

const REPO = path.resolve(__dirname, '..', '..', '..', '..');

// Under NODE_OPTIONS in the recorded processes: each path read or listed under the repository, as `R <file>` or `D <folder>`.
function record(log) {
  const Module = require('node:module');
  const childProcess = require('node:child_process');
  const append = fs.openSync(log, 'a');
  const write = fs.writeSync;
  const seen = new Set();
  const note = (type, target) => {
    if (typeof target !== 'string' && !(target instanceof URL)) return;
    const rel = path.relative(REPO, path.resolve(target instanceof URL ? require('node:url').fileURLToPath(target) : target)).split(path.sep).join('/');
    if (rel.startsWith('..') || path.isAbsolute(rel) || /(^|\/)(node_modules|\.git)(\/|$)/.test(rel) || seen.has(`${type} ${rel}`)) return;
    seen.add(`${type} ${rel}`);
    write(append, `${type} ${rel}\n`);
  };
  const wrap = (owner, name, type) => {
    const original = owner[name];
    owner[name] = function recorded(target, ...rest) { note(type, target); return original.call(this, target, ...rest); };
    Object.defineProperties(owner[name], Object.getOwnPropertyDescriptors(original));
  };
  const compile = Module.prototype._compile;
  Module.prototype._compile = function compiled(content, filename, ...rest) { note('R', filename); return compile.call(this, content, filename, ...rest); };
  for (const name of ['readFileSync', 'readFile', 'openSync', 'open', 'createReadStream', 'copyFileSync', 'copyFile', 'cpSync', 'existsSync', 'statSync']) wrap(fs, name, 'R');
  for (const name of ['readdirSync', 'readdir', 'opendirSync', 'opendir']) wrap(fs, name, 'D');
  for (const name of ['readFile', 'open', 'copyFile', 'cp', 'stat']) wrap(fs.promises, name, 'R');
  for (const name of ['readdir', 'opendir']) wrap(fs.promises, name, 'D');
  // A child given an environment of its own would lose the preload.
  for (const name of ['spawn', 'spawnSync', 'execFile', 'execFileSync', 'fork', 'exec', 'execSync']) {
    const original = childProcess[name];
    childProcess[name] = function traced(...args) {
      const at = args.findIndex((arg, k) => k && arg && typeof arg === 'object' && !Array.isArray(arg) && arg.env);
      if (at > 0) args[at] = { ...args[at], env: { ...args[at].env, RECORD_READS: log, NODE_OPTIONS: `${args[at].env.NODE_OPTIONS || ''} ${process.env.NODE_OPTIONS}` } };
      return original.apply(this, args);
    };
    Object.defineProperties(childProcess[name], Object.getOwnPropertyDescriptors(original));
  }
  Module.syncBuiltinESMExports();
}

// The folders (test-changed.js folderOf) of what `rows` read or listed that `reaches(file)` says the graph does not lead to.
// A file that is not the repository's is a test's own; a listed folder counts when a file of it is not reached.
function foldersRead(rows, { files, reaches, folderOf }) {
  const folders = new Set();
  for (const row of rows) {
    const [type, target] = [row[0], row.slice(2)];
    if (type === 'R' && files.has(target) && !reaches(target)) folders.add(folderOf(target));
    if (type === 'D' && [...files].some((file) => file.startsWith(`${target}/`) && !reaches(file))) folders.add(folderOf(`${target}/x`));
  }
  return [...folders].sort().join(' ');
}

async function main(args) {
  const { spawn } = require('node:child_process');
  const { buildGraph, reverse, distances, SUITE } = require('./tests/helpers/test-impact.js');
  const { folderOf, changesSince } = require('./tests/helpers/test-changed.js');
  const { suiteTestFiles } = require('./run-tests.js');
  const { installAzGuard, guardedEnv } = require('./tests/helpers/az-guard.js');
  const recordFile = path.join(__dirname, 'tests', 'helpers', 'tree-readers.json');
  const { files } = changesSince(REPO, 'HEAD');
  const text = (file) => { try { return fs.readFileSync(path.join(REPO, file), 'utf8'); } catch { return ''; } };
  const reversed = reverse(buildGraph(files, text));
  const present = new Set(files);
  const given = args.length ? args.map((arg) => path.relative(REPO, path.resolve(arg)).split(path.sep).join('/'))
    : [...suiteTestFiles(path.join(REPO, SUITE)).map((file) => path.posix.join(SUITE, file.split(path.sep).join('/'))), ...files.filter((file) => /^plugins\/pcf\/scripts\/tests\/.*\.test\.js$/.test(file))];
  const work = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'tree-readers-'));
  const guard = installAzGuard(work);
  const results = new Map();
  const run = (test, at) => new Promise((done) => {
    const log = path.join(work, `${at}.reads`);
    const env = guardedEnv({ ...process.env, RECORD_READS: log, NODE_OPTIONS: `--require="${__filename.split(path.sep).join('/')}"`,
      POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1', POWER_PLATFORM_SKILLS_TELEMETRY_PCF_OPTOUT: '1' }, guard);
    delete env.NODE_TEST_CONTEXT;
    const cwd = path.join(REPO, test.startsWith('plugins/pcf/') ? 'plugins/pcf' : SUITE);
    spawn(process.execPath, [path.join(REPO, test)], { cwd, env, stdio: 'ignore' }).on('exit', (code) => {
      if (code === 0) results.set(test, fs.readFileSync(log, 'utf8').split('\n').filter(Boolean));
      else process.stdout.write(`failed, not recorded: ${test}\n`);
      done();
    });
  });
  let next = 0;
  const worker = async () => { while (next < given.length) { const at = next++; await run(given[at], at); } };
  await Promise.all([worker(), worker(), worker()]);
  guard.remove();
  fs.rmSync(work, { recursive: true, force: true });
  const held = JSON.parse(fs.readFileSync(recordFile, 'utf8'));
  const reached = new Map();
  const reachedFrom = (file) => reached.get(file) || reached.set(file, distances(reversed, [file])).get(file);
  for (const [test, rows] of results) {
    const pcf = test.startsWith('plugins/pcf/');
    const root = pcf ? 'plugins/pcf' : SUITE;
    const plugin = pcf ? 'plugins/pcf' : undefined;
    // A test's own file is how it is run, not something it reads.
    const reaches = (file) => file === test || reachedFrom(file).has(test);
    (pcf ? held.pcf : held.readers)[path.posix.relative(root, test)] = foldersRead(rows, { files: present, reaches, folderOf: (file) => folderOf(file, plugin) });
  }
  for (const section of ['readers', 'pcf']) {
    const root = section === 'pcf' ? 'plugins/pcf' : SUITE;
    held[section] = Object.fromEntries(Object.entries(held[section]).filter(([file]) => present.has(path.posix.join(root, file))).sort(([a], [b]) => (a < b ? -1 : 1)));
  }
  fs.writeFileSync(recordFile, `${JSON.stringify(held, null, 2)}\n`);
  process.stdout.write(`recorded ${results.size} of ${given.length} test files\n`);
}

if (process.env.RECORD_READS) record(process.env.RECORD_READS);
else if (require.main === module) main(process.argv.slice(2));

module.exports = { foldersRead };
