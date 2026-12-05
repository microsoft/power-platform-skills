'use strict'; // @test area=architecture layer=root kind=guard
// The read-closure ratchet: the modules outside engine/ that readModelApp (app.read) runs may only shrink, toward an app.read that
// runs wholly in the engine, where there is no Node. How it is measured: tests/helpers/read-closure.js (the hook),
// read-closure-driver.js (the reads it drives), read-closure-baseline.js (the lists and the --lower command).
const test = require('node:test');
const assert = require('node:assert/strict');
const { measureExecuted, measureConstants, readBaseline, comparison } = require('./helpers/read-closure-baseline.js');
const fold = require('./helpers/fold-switch.js');

test('read closure: readModelApp runs no module outside engine/ that the baseline does not list, and still runs every one it does', { timeout: 300000 }, () => {
  const measured = measureExecuted();
  // Each scenario of the driver is a read; far fewer means a scenario stopped reaching readModelApp and the list would shrink falsely.
  assert.ok(measured.runs >= 10, `the driver ran readModelApp ${measured.runs} time(s); expected at least 10`);
  const problem = comparison('executed', measured.executed, readBaseline().executed, { allowBetter: fold.relaxed() });
  assert.equal(problem, null, problem || '');
});

test('read closure: download-model-app.js takes data (not functions) from no module outside engine/ that the baseline does not list', () => {
  const problem = comparison('constants', measureConstants(), readBaseline().constants, { allowBetter: fold.relaxed() });
  assert.equal(problem, null, problem || '');
});

test('read closure: a module the read starts to run fails the ratchet, and one it stops running asks for --lower', () => {
  const grew = comparison('executed', ['scripts/lib/a.js', 'scripts/lib/new.js'], ['scripts/lib/a.js']);
  assert.match(grew, /scripts\/lib\/new\.js/);
  assert.doesNotMatch(grew, /--lower/);
  const shrank = comparison('executed', [], ['scripts/lib/a.js']);
  assert.match(shrank, /--lower/);
  assert.equal(comparison('executed', ['scripts/lib/a.js'], ['scripts/lib/a.js']), null);
});
