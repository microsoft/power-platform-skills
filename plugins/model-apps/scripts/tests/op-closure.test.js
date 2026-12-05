'use strict'; // @test area=architecture layer=root kind=guard
// The per-operation closure ratchets: for each operation that still delegates to a Node script (app.plan, app.build, app.verify,
// app.teardown.plan, app.teardown, app.teardown.engine, data.plan, data.add), the modules outside engine/ it runs may only shrink,
// toward an operation that runs wholly in the engine, where there is no Node. How it is measured: tests/helpers/op-closure.js (the
// hook), op-closure-driver.js (the runs it drives, one process, about 5 s), op-closure-baseline.js (the lists and the --lower
// command). app.read has its own ratchet, read-closure.test.js, over the same hook.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const fold = require('./helpers/fold-switch.js');
const { OPERATIONS, runDriver, measureAll, validateDrive, measureConstants, readBaseline, baselinePath, comparison, unlisted, lower } = require('./helpers/op-closure-baseline.js');

// One driver run serves every row: it drives all eight operations over one fake environment.
let seen;
let measured;
const drive = () => seen || (seen = runDriver());
const measure = () => measured || (measured = measureAll(drive()));
const copy = (value) => JSON.parse(JSON.stringify(value));

test('op closure: every operation the driver runs has a row', { timeout: 300000 }, () => {
  assert.deepEqual(unlisted(drive()), [], 'add a row to OPERATIONS in helpers/op-closure-baseline.js and its baseline file');
});

for (const op of Object.keys(OPERATIONS)) {
  test(`${op} closure: runs no module outside engine/ that its baseline does not list, and still runs every one it does`, { timeout: 300000 }, () => {
    const m = measure()[op];
    assert.deepEqual(m.problems, [], `the drive did not reach ${op} as its steps require`);
    assert.deepEqual(m.incomplete, [], 'a frozen member outside engine/ hides its calls from the measurement');
    const problem = comparison(op, 'executed', m.executed, readBaseline(op).executed, { allowBetter: fold.relaxed(), executed: readBaseline(op).executed });
    assert.equal(problem, null, problem || '');
  });

  test(`${op} closure: takes data (not functions) from no module outside engine/ that its baseline does not list`, { timeout: 300000 }, () => {
    const problem = comparison(op, 'constants', measureConstants(op, measure()[op].executed), readBaseline(op).constants, { allowBetter: fold.relaxed(), executed: readBaseline(op).executed });
    assert.equal(problem, null, problem || '');
  });
}

// The drive is checked step by step: the standalone `--stage data` apply is data.add's only direct run (its phase also runs inside every
// build), so a drive without it, or with a dry run in its place, or with its build failing, still has data.add.phase runs to spare.
test('op closure: a required step that did not run, reached a neighbour, or failed is a problem, and lowers nothing', { timeout: 300000 }, () => {
  const label = '--stage data, apply';
  const key = 'data.add|scripts/build-model-app.js#buildModelApp';
  const missing = copy(drive());
  missing.steps = missing.steps.filter((s) => s.label !== label);
  const neighbour = copy(drive());
  const ran = neighbour.steps.find((s) => s.label === label);
  ran.entries = Object.fromEntries(Object.entries(ran.entries).map(([k, v]) => [k.replace(/^data\.add\|/, 'data.plan|'), v]));
  const failed = copy(drive());
  failed.steps.find((s) => s.label === label).entries[key].failed = 1;
  const empty = { runs: {}, scoped: {}, ops: {}, steps: [] };
  for (const [name, broken, expected] of [['missing', missing, /did not run/], ['neighbour', neighbour, /entered data\.add\|scripts\/build-model-app\.js#buildModelApp 0 time\(s\).*data\.plan\|/], ['failed', failed, /failed 1 time/], ['empty', empty, /did not run/]]) {
    const problems = validateDrive(broken)['data.add'];
    assert.ok(problems.some((p) => expected.test(p)), `${name}: ${JSON.stringify(problems)}`);
    const before = fs.readFileSync(baselinePath('data.add'), 'utf8');
    assert.throws(() => lower({ seen: broken, write: false }), /refusing to lower/, name);
    assert.equal(fs.readFileSync(baselinePath('data.add'), 'utf8'), before, name);
  }
  assert.deepEqual(Object.values(validateDrive(drive())).flat(), []);
});

test('op closure: an incomplete measurement (a frozen member outside engine/) lowers nothing', { timeout: 300000 }, () => {
  const blind = { ...copy(drive()), blind: ['scripts/lib/example.js#frozen', 'engine/x.js#frozen'] };
  assert.deepEqual(measureAll(blind)['app.build'].incomplete, ['scripts/lib/example.js#frozen']);
  assert.throws(() => lower({ seen: blind, write: false }), /incomplete.*scripts\/lib\/example\.js#frozen/);
});

// The innermost operation owns a call: the verification and the sample-data phase a build runs are app.verify's and data.add's.
test('op closure: a build\'s inline verification and sample-data phase are counted for their own operations, not the build', { timeout: 300000 }, () => {
  const { ops, nests } = drive();
  assert.ok((nests['app.build'] || {})['app.verify'] >= 1, JSON.stringify(nests));
  assert.ok((nests['app.build'] || {})['data.add.phase'] >= 1, JSON.stringify(nests));
  assert.equal(ops['app.build'].calls['scripts/host/verify-spec.js'], undefined);
  assert.ok(!(ops['app.build'].calls['scripts/verify-model-app.js'] || []).includes('readerFor'));
  // The phase's home, not the facade that re-exports it: a check on the facade would pass whoever owned the call.
  assert.ok(!(ops['app.build'].calls['engine/build/writer/sample-data.js'] || []).includes('sampleDataPhase'));
  assert.ok((ops['data.add.phase'].calls['engine/build/writer/sample-data.js'] || []).includes('sampleDataPhase'), 'the phase is seen where it lives');
  assert.ok(ops['app.verify'].calls['scripts/host/verify-spec.js'].includes('verifySpec'));
});

// The recorder over a fixture of its own (fixtures/op-closure-recorder): nesting, handed readers, identity and frozen members.
test('op closure recorder: inner owns nested calls, handed readers are apart, re-exports keep identity, frozen members are blind', () => {
  const run = spawnSync(process.execPath, [path.join(__dirname, 'fixtures', 'op-closure-recorder', 'run.js')], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  const { seen: s, identity } = JSON.parse(run.stdout);
  assert.deepEqual(s.ops['op.outer'].calls, { 'lib/ops.js': ['outer'], 'lib/util.js': ['used'] });
  assert.deepEqual(s.ops['op.inner'].calls, { 'lib/ops.js': ['inner'], 'lib/util.js': ['innerOnly'] });
  assert.deepEqual(s.nests, { 'op.outer': { 'op.inner': 1 } });
  // A reader an entry made is the operations' own code; one the caller made is handed, and what it calls is counted apart.
  assert.deepEqual(s.ops['op.check'].calls, { 'lib/ops.js': ['check'], 'lib/util.js': ['madeOnly'] });
  assert.deepEqual(s.ops['op.check'].injected, { 'lib/util.js': ['externalOnly'] });
  assert.deepEqual(s.ops['op.check'].handed, ['reader.get']);
  assert.deepEqual(identity, {
    reexportedFunction: true, reexportedClass: true, instanceOfReexport: true, name: 'used', length: 2, ownProperty: 'own property', entryName: 'outer', entryLength: 1,
  });
  assert.deepEqual(s.blind, ['lib/util.js#frozen']);
  assert.deepEqual(s.stats['op.inner|lib/ops.js#inner'], { entered: 1, completed: 1, failed: 0 });
});

test('op closure: a module an operation starts to run fails the ratchet, and one it stops running asks for --lower', () => {
  const grew = comparison('app.build', 'executed', ['scripts/lib/a.js', 'scripts/lib/new.js'], ['scripts/lib/a.js']);
  assert.match(grew, /scripts\/lib\/new\.js/);
  assert.match(grew, /app\.build-closure\.json/);
  assert.doesNotMatch(grew, /--lower/);
  const shrank = comparison('app.build', 'executed', [], ['scripts/lib/a.js']);
  assert.match(shrank, /--lower/);
  assert.equal(comparison('app.build', 'executed', ['scripts/lib/a.js'], ['scripts/lib/a.js']), null);
});

// A part of the writer (cut from host/sdk-build.js into build-writer/, now host/build-writer/) is carried by the split only while relaxed, only when
// the operation's recorded closure ran the file it was cut from, and only for a part of that cut: a module elsewhere still fails. The relaxed answers
// are asked for with `folding: true`, so they are the same under the strict variable, which only changes what `folding` defaults to.
test('op closure: a part cut from a module the operation ran is carried by the split while the fold is relaxed, and nothing else is', () => {
  const part = 'scripts/host/build-writer/part.js';
  const ran = ['scripts/host/sdk-build.js'];
  assert.equal(comparison('app.build', 'executed', [...ran, part], ran, { allowBetter: true, executed: ran, folding: true }), null);
  assert.equal(comparison('app.build', 'constants', [part], [], { allowBetter: true, executed: ran, folding: true }), null, 'data the old file kept to itself');
  assert.match(comparison('app.build', 'executed', [...ran, part], ran, { allowBetter: false, executed: ran }), /build-writer\/part\.js/, 'strict: the baseline lists it');
  assert.match(comparison('app.build', 'executed', [part], [], { allowBetter: true, executed: [], folding: true }), /build-writer\/part\.js/, 'the old file never ran');
  assert.match(comparison('app.build', 'executed', [...ran, 'scripts/host/other.js'], ran, { allowBetter: true, executed: ran, folding: true }), /other\.js/, 'not a part');
  assert.match(comparison('app.build', 'executed', [...ran, part], ran, { allowBetter: true, executed: ran, folding: false }), /part\.js/, 'the fold is over');
});
