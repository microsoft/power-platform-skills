'use strict';
// The per-operation closure ratchets' measurement and baselines (op-closure.test.js): which modules OUTSIDE engine/ each operation that
// still delegates to a Node script runs. Each is to run in the engine, where there is no Node; every module on its list is one the
// operation cannot take there yet. The read's own ratchet (read-closure-baseline.js) works the same way over app.read.
//
//   executed   modules the operation called an exported function of, or first loaded, while op-closure-driver.js drove it under the
//              op-closure.js measurement. A leaf alias (architecture-baselines/leaf-aliases.json `aliases`) runs only engine code, so
//              it is not counted. data.add counts its sample-data phase wherever a build ran it (`data.add.phase`) with its own runs.
//   constants  modules the operation's entry files, or a module on `executed`, take a value that is not a function from (a table, a
//              regex, a number) by `const { … } = require('./…')`: the call measurement cannot see those, so they are read from the
//              requires instead.
//
// Both lists may only shrink. `node scripts/tests/helpers/op-closure-baseline.js --lower` removes what has left and never adds.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const fold = require('./fold-switch.js');

const PLUGIN = path.resolve(__dirname, '..', '..', '..');
const BASELINES = path.join(PLUGIN, 'scripts', 'tests', 'architecture-baselines');
const DRIVER = path.join(__dirname, 'op-closure-driver.js');
const LOWER = 'node scripts/tests/helpers/op-closure-baseline.js --lower';

// Each operation: the recorder's operations whose runs it is (data.add's phase is recorded apart, see op-closure.js), the files its
// entries live in (scanned for constants), the fewest runs the driver makes of it, and the driver's steps that must reach it. A step
// names the entry runs it must make (`recorded|file#name`, or `recorded|scope` for an engine run inside hook.scope) and how many: a step
// that stopped reaching its entry, reached a neighbour's (a dry run where the apply was meant), or failed would make the list shrink
// falsely, so the drive is checked before anything is compared or lowered.
const BUILD = 'scripts/build-model-app.js';
const VERIFY = 'scripts/verify-model-app.js';
const TEARDOWN = 'scripts/teardown-model-app.js';
const at = (recorded, entry, min = 1) => ({ recorded, entry, min });
const OPERATIONS = Object.freeze({
  'app.plan': {
    recorded: ['app.plan'], entries: [BUILD], minRuns: 1,
    steps: [
      { label: 'dry run before the first build', expect: [at('app.plan', `${BUILD}#buildModelApp`)] },
      // The engine's app.plan runs natively: it enters no entry of the command, only its own scope.
      { label: 'engine app.plan (the build\'s files port)', expect: [at('app.plan', 'scope')] },
    ],
  },
  'app.build': {
    recorded: ['app.build'], entries: [BUILD], minRuns: 5,
    steps: [
      ...['build', 'rebuild', 'edit'].map((phase) => ({ label: `lifecycle ${phase}`, expect: [at('app.build', `${BUILD}#buildModelApp`)] })),
      { label: 'runBuildCommand apply', expect: [at('app.build', `${BUILD}#runBuildCommand`), at('app.build', `${BUILD}#buildModelApp`)] },
    ],
  },
  'app.verify': {
    recorded: ['app.verify'], entries: [VERIFY, 'scripts/host/verify-spec.js'], minRuns: 10,
    steps: [
      { label: 'lifecycle verify', expect: [at('app.verify', `${VERIFY}#readerFor`), at('app.verify', 'scripts/host/verify-spec.js#verifySpec')] },
      { label: 'engine app.verify (native)', expect: [at('app.verify', 'scope'), at('app.verify', 'scripts/host/verify-spec.js#verifySpec')] },
    ],
  },
  // Dispatched natively (op-closure-driver.js nativeTeardownPlan): the engine's run inside a scope is the operation's only run; it has
  // no entry file of the command line's.
  'app.teardown.plan': { recorded: ['app.teardown.plan'], entries: [], minRuns: 0, steps: [{ label: 'engine app.teardown.plan (native)', expect: [at('app.teardown.plan', 'scope')] }] },
  'app.teardown': { recorded: ['app.teardown'], entries: [TEARDOWN], minRuns: 1, steps: [{ label: 'teardown apply', expect: [at('app.teardown', `${TEARDOWN}#teardownModelApp`)] }] },
  // The same apply on the engine route (teardown-model-app.js main → runEntry), the route the command line runs on --apply. The row
  // above is the older route's body, kept while that route is (as a test-only control); it goes once the older route is deleted.
  'app.teardown.engine': { recorded: ['app.teardown.engine'], entries: [TEARDOWN], minRuns: 1, steps: [{ label: 'teardown apply (engine route)', expect: [at('app.teardown.engine', `${TEARDOWN}#runEntry`)] }] },
  'data.plan': { recorded: ['data.plan'], entries: [BUILD], minRuns: 1, steps: [{ label: '--only sample-data, dry run', expect: [at('data.plan', `${BUILD}#buildModelApp`)] }] },
  'data.add': {
    recorded: ['data.add', 'data.add.phase'], entries: [BUILD, 'engine/build/writer/sample-data.js'], minRuns: 1,
    steps: [{ label: '--stage data, apply', expect: [at('data.add', `${BUILD}#buildModelApp`), at('data.add.phase', 'engine/build/writer/sample-data.js#sampleDataPhase')] }],
  },
});
// The engine operations the driver runs inside a scope (op-closure-driver.js): without one, the engine half of the operation is unseen.
const SCOPED = Object.freeze({ 'app.plan': 1, 'app.verify': 1, 'app.teardown.plan': 1 });

const baselinePath = (op) => path.join(BASELINES, `${op}-closure.json`);
const leafAliases = () => {
  const recorded = JSON.parse(fs.readFileSync(path.join(BASELINES, 'leaf-aliases.json'), 'utf8'));
  return new Set(Object.keys(recorded.groups.aliases).map((key) => key.split(' -> ')[0]));
};
const outside = (aliases) => (key) => !key.startsWith('engine/') && !aliases.has(key);

// Runs the driver in a process of its own: the measurement replaces Module._load and must be in place before the scripts load.
function runDriver() {
  const env = { ...process.env };
  // A child of `node --test` that inherits NODE_TEST_CONTEXT reports to its parent's runner instead of running as a run of its own.
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_OPTIONS;
  delete env.OP_CLOSURE_OUT;
  delete env.OP_CLOSURE_COVERAGE;
  const run = spawnSync(process.execPath, [DRIVER], { cwd: PLUGIN, env, encoding: 'utf8', timeout: 300000, maxBuffer: 64 * 1024 * 1024 });
  // The builds print their progress on stdout: the measurement is the one line that is JSON.
  const line = (run.stdout || '').split(/\r?\n/).find((l) => l.startsWith('{'));
  if (run.status !== 0 || !line) throw new Error(`op-closure-driver.js failed (${run.status}):\n${(run.stderr || '').slice(-4000)}`);
  return JSON.parse(line);
}

// One operation's view of a driver run: the recorder's operations merged, split into outside engine/ and inside it.
function measureOperation(seen, op, aliases = leafAliases()) {
  const { recorded } = OPERATIONS[op];
  const keep = outside(aliases);
  const all = new Set();
  const made = new Set();
  const calls = {};
  for (const name of recorded) {
    const o = seen.ops[name];
    if (!o) continue;
    for (const [file, fns] of Object.entries(o.calls)) {
      all.add(file);
      calls[file] = [...new Set([...(calls[file] || []), ...fns])].sort();
    }
    for (const file of o.loaded) all.add(file);
    for (const file of Object.keys(o.made || {})) made.add(file);
  }
  const runs = recorded.reduce((n, name) => n + (seen.runs[name] || 0), 0);
  return {
    runs,
    scoped: seen.scoped[op] || 0,
    executed: [...all].filter(keep).sort(),
    // The port makers (and the adapter constructors they wrap) the operation's own work had made: not executed, but their modules'
    // data is read as the port is made, so measureConstants scans them as it scans what the operation executed. A maker run inside a
    // host factory's call (`madeInjected`) is the host's making, as the factory's own work is, and is not read here.
    made: [...made].filter(keep).sort(),
    engine: [...all].filter((k) => k.startsWith('engine/')).sort(),
    calls,
  };
}

function measureAll(seen = runDriver()) {
  const aliases = leafAliases();
  const problems = validateDrive(seen);
  const incomplete = blindOutside(seen, aliases);
  return Object.fromEntries(Object.keys(OPERATIONS).map((op) => [op, { ...measureOperation(seen, op, aliases), problems: problems[op], incomplete }]));
}

// What is wrong with the drive, per operation: each required step ran, as the operation, made the entry runs it must, and none failed;
// and the operation ran at least its fewest runs (and engine runs). An empty list is a drive the lists can be compared with.
function validateDrive(seen) {
  const byLabel = new Map((seen.steps || []).map((s) => [s.label, s]));
  return Object.fromEntries(Object.entries(OPERATIONS).map(([op, row]) => {
    const problems = [];
    for (const want of row.steps) {
      const ran = byLabel.get(want.label);
      if (!ran) { problems.push(`step "${want.label}" did not run`); continue; }
      if (ran.op !== op) problems.push(`step "${want.label}" ran as ${ran.op}, not ${op}`);
      const entered = ran.entries || {};
      for (const { recorded, entry, min } of want.expect) {
        const key = `${recorded}|${entry}`;
        const counts = entered[key] || { entered: 0, completed: 0, failed: 0 };
        // What the step reached instead names the neighbour (a data.plan run where data.add's was meant).
        const instead = Object.keys(entered).filter((k) => k !== key).join(', ') || 'nothing';
        if (counts.entered < min) problems.push(`step "${want.label}" entered ${key} ${counts.entered} time(s), expected at least ${min} (it entered: ${instead})`);
        else if (counts.completed < min) problems.push(`step "${want.label}" completed ${key} ${counts.completed} time(s), expected at least ${min}`);
        if (counts.failed) problems.push(`step "${want.label}": ${key} failed ${counts.failed} time(s)`);
      }
    }
    const runs = row.recorded.reduce((n, name) => n + ((seen.runs || {})[name] || 0), 0);
    if (runs < row.minRuns) problems.push(`the driver ran ${op} ${runs} time(s); expected at least ${row.minRuns}`);
    const scoped = (seen.scoped || {})[op] || 0;
    if (SCOPED[op] && scoped < SCOPED[op]) problems.push(`the driver ran the engine's ${op} ${scoped} time(s); expected at least ${SCOPED[op]}`);
    return [op, problems];
  }));
}

// Frozen function members of modules outside engine/ (op-closure.js `blind`): a call to one cannot be seen, so a list that does not name
// its module may be short. Any such member makes every operation's measurement incomplete: which operation calls it is what is unseen.
const blindOutside = (seen, aliases = leafAliases()) => (seen.blind || []).filter((member) => outside(aliases)(member.split('#')[0])).sort();

// The operations the driver ran that no row of OPERATIONS records: one the recorder learns to tell apart (a new entry in
// op-closure.js's profile) would otherwise be measured and never compared with anything.
const unlisted = (seen) => {
  const rowed = new Set(Object.values(OPERATIONS).flatMap((o) => o.recorded));
  return [...new Set([...Object.keys(seen.ops), ...Object.keys(seen.runs)])].filter((name) => !rowed.has(name)).sort();
};

// `const { A, b: c } = require('./lib/x.js');` in the operation's entry files, in each module it executes and in each port maker's module
// it had made (`made`), one statement per module.
// A member whose value is not a function names a module the operation takes data from; the call measurement never sees it.
function measureConstants(op, executed, made = []) {
  const keep = outside(leafAliases());
  const found = new Set();
  for (const rel of [...new Set([...OPERATIONS[op].entries, ...executed, ...made])]) {
    const from = path.join(PLUGIN, rel);
    if (!/\.js$/.test(rel) || !fs.existsSync(from)) continue;
    const source = fs.readFileSync(from, 'utf8');
    for (const [, names, spec] of source.matchAll(/const\s*\{([^}]+)\}\s*=\s*require\('(\.[^']+)'\)/g)) {
      let file;
      try { file = require.resolve(path.resolve(path.dirname(from), spec)); } catch { continue; }
      const key = path.relative(PLUGIN, file).split(path.sep).join('/');
      if (!keep(key) || !file.endsWith('.js')) continue;
      const exported = require(file);
      for (const part of names.split(',')) {
        const name = part.split(':')[0].trim();
        if (name && name in exported && typeof exported[name] !== 'function') found.add(key);
      }
    }
  }
  return [...found].sort();
}

// While relaxed, read through the moves recorded during the fold (fold-switch.js), so a moved module is the same entry under its
// new path; the strict run reads the baseline as committed (--integrate wrote the moves into it).
const readBaseline = (op) => fold.baselineOf(JSON.parse(fs.readFileSync(baselinePath(op), 'utf8')));

// null when the measurement equals the baseline; else what grew (fix the code) and what shrank (lower the baseline).
// `allowBetter` (the fold switch): a module that no longer runs passes; one that newly runs still fails. `folding`: a Node
// adapter the shared factory hands a split module's binding may newly run (fold-switch.js isFoldNodePort), never under the strict
// variable, whatever `folding` says. `executed` (the operation's recorded run closure): with `allowBetter`, a part of a module cut into
// a folder of its own (fold-switch.js foldSplitOrigin) is carried by the split when that closure holds the file it was cut from — in
// either list, since data the old file kept to itself now crosses a module.
function comparison(op, list, measured, recorded, { allowBetter = false, folding = fold.relaxed(), executed = recorded } = {}) {
  const carried = (m) => allowBetter && executed.includes(fold.foldSplitOrigin(m, folding));
  const grew = measured.filter((m) => !recorded.includes(m) && !(folding && fold.isFoldNodePort(m)) && !carried(m));
  const shrank = recorded.filter((m) => !measured.includes(m));
  const lines = [];
  if (grew.length) {
    lines.push(`${op} now runs ${list === 'constants' ? 'data from ' : ''}${grew.length} module(s) outside engine/ that it did not: ${grew.join(', ')}.`,
      `${op} is moving into the engine, where there is no Node: use the engine module (or move this one there) instead of adding to the operation's reach.`,
      `If this is intended, add it to "${list}" in scripts/tests/architecture-baselines/${op}-closure.json by hand, for review.`);
  }
  if (shrank.length && !allowBetter) lines.push(`${op} no longer runs ${shrank.join(', ')} (${list}): run \`${LOWER}\` (from plugins/model-apps) and commit the baseline.`);
  return lines.length ? lines.join('\n') : null;
}

// Lowers each baseline to what a valid, complete drive still runs. A drive with a problem (a step that did not reach its entry: a zero-run
// sample would otherwise strip every list) or an incomplete measurement lowers nothing: it throws before any file is written.
function lower({ seen = runDriver(), write = true } = {}) {
  const measured = measureAll(seen);
  const refusals = Object.entries(measured).flatMap(([op, m]) => [
    ...m.problems.map((p) => `${op}: ${p}`),
    ...(m.incomplete.length ? [`${op}: the measurement is incomplete (frozen members whose calls cannot be seen: ${m.incomplete.join(', ')})`] : []),
  ]);
  if (refusals.length) throw new Error(`op-closure: refusing to lower from this drive:\n${refusals.join('\n')}`);
  const removed = [];
  for (const op of Object.keys(OPERATIONS)) {
    const file = baselinePath(op);
    const baseline = readBaseline(op);
    const { executed, made } = measured[op];
    const constants = measureConstants(op, executed, made);
    const next = { ...baseline, executed: baseline.executed.filter((m) => executed.includes(m)), constants: baseline.constants.filter((m) => constants.includes(m)) };
    const gone = [...baseline.executed.filter((m) => !next.executed.includes(m)), ...baseline.constants.filter((m) => !next.constants.includes(m))];
    if (!gone.length) continue;
    removed.push(...gone.map((m) => `${op}: ${m}`));
    if (!write) continue;
    // Keep the file's own line endings: the working copy may be CRLF while the repository holds LF.
    const eol = fs.readFileSync(file, 'utf8').includes('\r\n') ? '\r\n' : '\n';
    fs.writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`.replace(/\n/g, eol));
  }
  return removed;
}

if (require.main === module) {
  if (!process.argv.includes('--lower')) {
    process.stderr.write(`usage: ${LOWER}\n`);
    process.exitCode = 2;
  } else {
    try {
      const removed = lower();
      process.stdout.write(removed.length ? `op-closure: removed ${removed.join(', ')}\n` : 'op-closure: nothing to lower\n');
    } catch (error) {
      process.stderr.write(`${error.message}\n`);
      process.exitCode = 1;
    }
  }
}

module.exports = { OPERATIONS, SCOPED, LOWER, baselinePath, runDriver, measureOperation, measureAll, validateDrive, blindOutside, measureConstants, readBaseline, comparison, unlisted, lower };
