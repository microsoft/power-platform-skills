'use strict'; // @test area=build layer=entry kind=pin
// What the build command's dry run takes from this machine, and when, is the old entry's: each Node function it calls (the
// configuration receipt guard, the deployed baseline, the content hashes, the engine entry and its transport, the run id, the
// publication barrier, the language read) is taken at the moment the old entry took it, called with the receiver it was called with,
// in the order it was called; and the retained exports (runBuildCommand, buildModelApp) still offer a JavaScript caller what they did.
//
// helpers/plan-capture-probe.js replaces every one of those functions on its module before the entry loads (a strict stand-in that
// records [name, when it was installed, its receiver]); the configuration receipt guard's first call installs a second set and a
// plan host that refuses to be made, and one scenario installs a third set after the entry's import. A binding taken at the entry's
// import therefore keeps calling the first set, one taken when the guard ran calls the second, one taken at the call calls the
// latest. fixtures/plan-node-captures.json is the same probe's answer on the code before the dry run became the engine's app.plan,
// recorded by `node scripts/tests/helpers/plan-capture-probe.js --record <that checkout's plugins/model-apps>`.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const { runScenarios } = require('./helpers/plan-capture-probe.js');
const { specs } = require('./fixtures/route-oracle/build/scenarios.js');
const reference = require('./fixtures/plan-node-captures.json');

const ROOT = path.resolve(__dirname, '..', '..');

// The one deliberate difference: the dispatcher's app.plan checks the app's source files through the Node host's stock files port,
// the same port spec.lint reads, which calls the content-hash module's function as a method of that module. The command line's
// dry run (cli-dry above) still calls it bare, as before.
function withHostedFileCheck(answer) {
  return {
    ...answer,
    trace: answer.trace.map((row) => (row[0] === 'appSourceFileErrors' ? [row[0], row[1], 'module'] : row)),
  };
}

// The second: a plan roots nothing (a root is an apply's, engine/build/apply-body.js), so the dry run no longer asks its deps for a
// root's end (`complete`) and makes its own connections reader and barrier whatever it is handed.
function withoutRootRead(answer) {
  const { deps } = answer.facts;
  return { ...answer, facts: { ...answer.facts, deps: { ...deps, reads: deps.reads.filter((name) => name !== 'complete') } } };
}

let answers;
test.before(async () => {
  answers = await runScenarios(ROOT, specs.appSpec());
});

for (const scenario of Object.keys(reference)) {
  test(`${scenario}: the same Node functions, taken at the same moment, called on the same receiver, in the same order`, () => {
    const expected = reference[scenario];
    const actual = answers[scenario];
    const want = scenario === 'dispatcher-dry' ? { ...expected, answer: withHostedFileCheck(expected.answer) }
      : scenario === 'exports' ? { ...expected, answer: withoutRootRead(expected.answer) } : expected;
    assert.deepEqual(actual, want);
  });
}

// With no clock from the caller, a retry's clock is the Date.now taken where the dependencies are resolved, called bare: replaced
// during the first attempt, the replacement is never read, and the 429's not-before (11,000, read at 2,000) is waited in full.
test('the reference: both retained exports wait what the service asked, read on the clock taken before the call', () => {
  const { facts } = reference.exports.answer;
  for (const name of ['clockCommand', 'clockLibrary']) {
    const clock = facts[name];
    assert.deepEqual([clock.ok, clock.attempts, clock.waits], [true, 2, [9000]], name);
    assert.equal(clock.reads.at(-1).join(' '), 'before bare', name);
    assert.ok(!clock.reads.some(([tag]) => tag === 'during'), name);
    assert.match(clock.retryLines.join('\n'), /after 9000ms/, name);
  }
});

test('the reference covers the moments a capture can be taken in, and every function it names', () => {
  const rows = Object.values(reference).flatMap((r) => (r.answer && r.answer.trace) || []);
  const phases = new Set(rows.map((r) => r[1]));
  for (const phase of ['import', 'guard', 'after-import', 'second']) assert.ok(phases.has(phase), phase);
  const names = new Set(rows.map((r) => r[0]));
  for (const name of ['assertConfigurationCreatesClear', 'confinedReader', 'baselinePath', 'annotateContentHashes', 'appSourceFileErrors',
    'createEngineEntry', 'nodeTransport', 'randomUUID', 'createPublicationBarrier', 'readProvisionedLanguages', 'dataverseRequest',
    'planBuildHost.make']) {
    assert.ok(names.has(name), name);
  }
});
