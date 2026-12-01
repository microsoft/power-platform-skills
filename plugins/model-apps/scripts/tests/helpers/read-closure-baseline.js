'use strict';
// The read-closure ratchet's measurement and baseline (read-closure.test.js): which modules OUTSIDE engine/ readModelApp still runs.
// app.read is to run in the engine, where there is no Node; every module on these lists is one the read cannot take there yet.
//
//   executed   modules readModelApp called an exported function of, or first loaded, while read-closure-driver.js ran it under the
//              read-closure.js measurement. A leaf alias (architecture-baselines/leaf-aliases.json `aliases`) runs only engine code,
//              so it is not counted; a host wrapper (`wrappers`, e.g. page-bindings.js with Node's URL parser) is.
//   constants  modules download-model-app.js takes a value that is not a function from (a table, a regex, a number): the call
//              measurement cannot see those, so they are read from its requires instead.
//
// Both lists may only shrink. `node scripts/tests/helpers/read-closure-baseline.js --lower` removes what has left and never adds.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const fold = require('./fold-switch.js');

const PLUGIN = path.resolve(__dirname, '..', '..', '..');
const BASELINE = path.join(PLUGIN, 'scripts', 'tests', 'architecture-baselines', 'read-closure.json');
const DRIVER = path.join(__dirname, 'read-closure-driver.js');
const DOWNLOAD = path.join(PLUGIN, 'scripts', 'download-model-app.js');
const LOWER = 'node scripts/tests/helpers/read-closure-baseline.js --lower';

const leafAliases = () => {
  const recorded = JSON.parse(fs.readFileSync(path.join(PLUGIN, 'scripts', 'tests', 'architecture-baselines', 'leaf-aliases.json'), 'utf8'));
  return new Set(Object.keys(recorded.groups.aliases).map((key) => key.split(' -> ')[0]));
};
const outside = (aliases) => (key) => !key.startsWith('engine/') && !aliases.has(key);

// Runs the driver in a process of its own: the measurement replaces Module._load and must be in place before the download loads.
function measureExecuted() {
  const env = { ...process.env };
  // A child of `node --test` that inherits NODE_TEST_CONTEXT reports to its parent's runner instead of running as a run of its own.
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_OPTIONS;
  delete env.READ_CLOSURE_OUT;
  const run = spawnSync(process.execPath, [DRIVER], { cwd: PLUGIN, env, encoding: 'utf8', timeout: 300000 });
  // The driver's helpers load node:test, whose summary follows on stdout: the measurement is the one line that is JSON.
  const line = (run.stdout || '').split(/\r?\n/).find((l) => l.startsWith('{'));
  if (run.status !== 0 || !line) throw new Error(`read-closure-driver.js failed (${run.status}):\n${(run.stderr || '').slice(-4000)}`);
  const seen = JSON.parse(line);
  if (!seen.runs) throw new Error('read-closure-driver.js ran no readModelApp: the measurement saw nothing');
  const keep = outside(leafAliases());
  return { runs: seen.runs, executed: [...new Set([...Object.keys(seen.calls), ...seen.loaded])].filter(keep).sort(), calls: seen.calls };
}

// `const { A, b: c } = require('./lib/x.js');` in download-model-app.js, one statement per module. A member whose value is not a
// function names a module the read takes data from; the call measurement never sees it.
function measureConstants() {
  const source = fs.readFileSync(DOWNLOAD, 'utf8');
  const keep = outside(leafAliases());
  const found = new Set();
  for (const [, names, spec] of source.matchAll(/const\s*\{([^}]+)\}\s*=\s*require\('(\.[^']+)'\)/g)) {
    const file = require.resolve(path.resolve(path.dirname(DOWNLOAD), spec));
    const key = path.relative(PLUGIN, file).split(path.sep).join('/');
    if (!keep(key)) continue;
    const exported = require(file);
    for (const part of names.split(',')) {
      const name = part.split(':')[0].trim();
      if (name && name in exported && typeof exported[name] !== 'function') found.add(key);
    }
  }
  return [...found].sort();
}

// While relaxed, read through the moves recorded during the fold (fold-switch.js), so a moved module is the same entry under its
// new path; the strict run reads the baseline as committed (--integrate wrote the moves into it).
const readBaseline = () => fold.baselineOf(JSON.parse(fs.readFileSync(BASELINE, 'utf8')));

// null when the measurement equals the baseline; else what grew (fix the code) and what shrank (lower the baseline).
// `allowBetter` (the fold switch): a module that no longer runs passes; one that newly runs still fails. `folding`: a Node
// adapter the shared factory hands a split module's binding may newly run (fold-switch.js isFoldNodePort), never under the strict
// variable, whatever `folding` says.
function comparison(list, measured, recorded, { allowBetter = false, folding = fold.relaxed() } = {}) {
  const grew = measured.filter((m) => !recorded.includes(m) && !(folding && fold.isFoldNodePort(m)));
  const shrank = recorded.filter((m) => !measured.includes(m));
  const lines = [];
  if (grew.length) {
    lines.push(`readModelApp now runs ${list === 'constants' ? 'data from ' : ''}${grew.length} module(s) outside engine/ that it did not: ${grew.join(', ')}.`,
      'app.read is moving into the engine, where there is no Node: use the engine module (or move this one there) instead of adding to the read\'s reach.',
      `If this is intended, add it to "${list}" in scripts/tests/architecture-baselines/read-closure.json by hand, for review.`);
  }
  if (shrank.length && !allowBetter) lines.push(`readModelApp no longer runs ${shrank.join(', ')} (${list}): run \`${LOWER}\` (from plugins/model-apps) and commit the baseline.`);
  return lines.length ? lines.join('\n') : null;
}

function lower() {
  const baseline = readBaseline();
  const executed = measureExecuted().executed;
  const constants = measureConstants();
  const next = { ...baseline, executed: baseline.executed.filter((m) => executed.includes(m)), constants: baseline.constants.filter((m) => constants.includes(m)) };
  const removed = [...baseline.executed.filter((m) => !next.executed.includes(m)), ...baseline.constants.filter((m) => !next.constants.includes(m))];
  // Keep the file's own line endings: the working copy may be CRLF while the repository holds LF.
  const eol = fs.readFileSync(BASELINE, 'utf8').includes('\r\n') ? '\r\n' : '\n';
  fs.writeFileSync(BASELINE, `${JSON.stringify(next, null, 2)}\n`.replace(/\n/g, eol));
  return removed;
}

if (require.main === module) {
  if (!process.argv.includes('--lower')) {
    process.stderr.write(`usage: ${LOWER}\n`);
    process.exitCode = 2;
  } else {
    const removed = lower();
    process.stdout.write(removed.length ? `read-closure: removed ${removed.join(', ')}\n` : 'read-closure: nothing to lower\n');
  }
}

module.exports = { BASELINE, LOWER, measureExecuted, measureConstants, readBaseline, comparison };
