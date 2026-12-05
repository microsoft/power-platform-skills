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
const { OPERATIONS, runDriver, measureAll, measureOperation, validateDrive, measureConstants, readBaseline, baselinePath, comparison, unlisted, lower } = require('./helpers/op-closure-baseline.js');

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
    const problem = comparison(op, 'constants', measureConstants(op, measure()[op].executed, measure()[op].made), readBaseline(op).constants, { allowBetter: fold.relaxed(), executed: readBaseline(op).executed });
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

// Making a port is the host's work, and nothing more is (helpers/op-closure.js, `portMakers`). Each control of the fixture puts work
// where an excuse for the making could hide it: inside the maker, behind a lazy require there, in a method of the port it made (frozen;
// or configurable, inherited, nested), in an accessor or callback the caller handed the maker, at the load of a host composition, or in
// a maker nobody listed. Every one of them is the operation's own work, and so is the adapter constructor a maker wraps when code the
// caller handed the maker calls it, or when it is called after the maker returned. A maker run inside a host factory's call is the
// host's (`madeInjected`). The same fixture with its makers listed as host factories (`--makers-as-factories`: a made port treated as
// handed, its making as injected work) hides seven of the controls, which is what shows the controls can tell the two rules apart.
const fixtureRun = (...args) => {
  const run = spawnSync(process.execPath, [path.join(__dirname, 'fixtures', 'op-closure-recorder', 'run.js'), ...args], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout).seen;
};
const ENTRY = { 'lib/ops.js': ['control'] };
const CHARGED = {
  clean: { calls: { ...ENTRY, 'lib/util.js': ['adapterRead'] }, loaded: [] },
  inMaker: { calls: { ...ENTRY, 'lib/adapter.js': ['createAdapter'], 'lib/util.js': ['inAdapter', 'inMaker'] }, loaded: [] },
  lazyRequire: { calls: { ...ENTRY, 'lib/lazy.js': ['lazyWork'] }, loaded: ['lib/lazy.js'] },
  frozenMethod: { calls: { ...ENTRY, 'lib/util.js': ['inFrozenMethod'] }, loaded: [] },
  openMethod: { calls: { ...ENTRY, 'lib/util.js': ['inInheritedMethod', 'inNestedMethod', 'inOpenMethod'] }, loaded: [] },
  callerSupplied: { calls: { ...ENTRY, 'lib/util.js': ['inCallerCallback', 'inCallerGetter'] }, loaded: [] },
  composition: { calls: { ...ENTRY, 'lib/util.js': ['adapterRead', 'atCompositionLoad'] }, loaded: ['lib/composition.js'] },
  unlisted: { calls: { ...ENTRY, 'lib/unlisted.js': ['newPort'] }, loaded: ['lib/unlisted.js'] },
  factory: { calls: ENTRY, loaded: [] },
  // The adapter constructor a maker wraps, called by code the CALLER handed the maker: queued during the make and run after it returned,
  // run at once during the make, or queued by the caller after the maker returned. And the maker's own call queued past its return.
  queuedCtor: { calls: { ...ENTRY, 'lib/adapter.js': ['createAdapter'] }, loaded: [] },
  afterReturnCtor: { calls: { ...ENTRY, 'lib/adapter.js': ['createAdapter'] }, loaded: [] },
  syncCallerCtor: { calls: { ...ENTRY, 'lib/adapter.js': ['createAdapter'] }, loaded: [] },
  deferredCtor: { calls: { ...ENTRY, 'lib/adapter.js': ['createAdapter'] }, loaded: [] },
  // A maker run inside a host factory's call (a caller's accessor the factory reads): injected work, so nothing is charged.
  inFactory: { calls: ENTRY, loaded: [] },
};
const charged = (s) => Object.fromEntries(Object.keys(CHARGED).map((name) => {
  const o = s.ops[`ctl.${name}`];
  return [name, { calls: o.calls, loaded: o.loaded }];
}));

test('op closure recorder: a port maker excuses its own call and the adapter it wraps, and no work placed in, behind or around it', () => {
  const s = fixtureRun();
  assert.deepEqual(charged(s), CHARGED);
  // The making is recorded apart (`made`), with the adapter constructor each maker is listed as wrapping, and nowhere else.
  assert.deepEqual(s.ops['ctl.clean'].made, { 'lib/adapter.js': ['createAdapter'], 'lib/makers.js': ['cleanPort'] });
  assert.deepEqual(s.ops['ctl.inMaker'].made, { 'lib/adapter.js': ['createChattyAdapter'], 'lib/makers.js': ['busyPort', 'chattyPort'] });
  assert.deepEqual(s.ops['ctl.composition'].made, { 'lib/adapter.js': ['createAdapter'], 'lib/makers.js': ['cleanPort'] });
  assert.deepEqual(s.ops['ctl.unlisted'].made, {});
  // The maker's own constructor call is made; the caller's call of the same constructor is not (it is in `calls` above).
  for (const name of ['queuedCtor', 'afterReturnCtor', 'syncCallerCtor']) {
    assert.deepEqual(s.ops[`ctl.${name}`].made, { 'lib/adapter.js': ['createAdapter'], 'lib/makers.js': ['readsPort'] }, name);
  }
  assert.deepEqual(s.ops['ctl.deferredCtor'].made, { 'lib/makers.js': ['deferPort'] }, 'the window closed when the maker returned');
  // A maker run inside injected work is recorded apart from the operation's own making, so its modules are not scanned for constants.
  assert.deepEqual(s.ops['ctl.inFactory'].made, {});
  assert.deepEqual(s.ops['ctl.inFactory'].madeInjected, { 'lib/adapter.js': ['createAdapter'], 'lib/makers.js': ['cleanPort'] });
  assert.deepEqual(s.ops['ctl.inFactory'].host, { 'lib/factory.js': ['makeVia'] });
  for (const name of Object.keys(CHARGED)) {
    assert.deepEqual(s.ops[`ctl.${name}`].injected, name === 'factory' ? { 'lib/util.js': ['clientOnly'] } : {}, name);
    assert.deepEqual(s.ops[`ctl.${name}`].handed, name === 'factory' ? ['makeClient().get'] : [], name);
    if (name !== 'inFactory') assert.deepEqual(s.ops[`ctl.${name}`].madeInjected, {}, name);
  }
  // A host factory keeps its own rule: its call is the host's and what it made is handed.
  assert.deepEqual(s.ops['ctl.factory'].host, { 'lib/factory.js': ['makeClient'] });
  assert.deepEqual(s.ops['ctl.factory'].made, {});
});

test('op closure recorder: listed as host factories, the same makers would hide seven of the controls', () => {
  const s = fixtureRun('--makers-as-factories');
  const hidden = Object.entries(charged(s)).filter(([name, seen]) => !require('node:util').isDeepStrictEqual(seen, CHARGED[name])).map(([name]) => name);
  assert.deepEqual(hidden, ['inMaker', 'lazyRequire', 'openMethod', 'callerSupplied', 'queuedCtor', 'syncCallerCtor', 'deferredCtor']);
  for (const name of hidden) assert.deepEqual(charged(s)[name], { calls: ENTRY, loaded: [] }, name);
});

// The constants scan reads the modules of the operation's own making (`made`) and not those of a maker that ran inside a host
// factory's call (`madeInjected`): the data such a module takes is the host's, as the factory's own is.
test('op closure: the constants scan takes the modules of the operation\'s own port making, not of making inside injected work', () => {
  const ops = { 'app.teardown.plan': { calls: {}, loaded: [], made: { 'scripts/host/node/ports/files.js': ['filesPort'] }, madeInjected: { 'scripts/host/node/ports/hash.js': ['hashPort'] } } };
  const measured = measureOperation({ ops, runs: {}, scoped: {} }, 'app.teardown.plan');
  assert.deepEqual(measured.made, ['scripts/host/node/ports/files.js']);
});

// A new Node port key that no one has listed is charged like any module, and the strict run names it. (While relaxed the fold excuses
// every existing file of the Node ports' folder, fold-switch.js isFoldNodePort; the listing guard in architecture-engine-layers.test.js
// is what makes a new key file red in both modes until its maker is listed.)
test('op closure: an unlisted new Node port maker fails the strict ratchet', () => {
  const ran = ['scripts/host/sdk-build.js'];
  const key = 'scripts/host/node/ports/brandNew.js';
  assert.match(comparison('app.build', 'executed', [...ran, key], ran, { folding: false }), /ports\/brandNew\.js/);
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
