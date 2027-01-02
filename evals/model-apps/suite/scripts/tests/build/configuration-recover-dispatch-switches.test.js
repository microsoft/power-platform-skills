'use strict'; // @test area=build layer=unit kind=golden
// The dispatcher's command line (`node scripts/modelapps.js configuration.recover …`) reads its flags as the command line
// (scripts/configuration-recovery.js) does, so for the same flags it does what the command line does: each line runs on both routes,
// each over its own copy of the app folder, and is compared as one run (helpers/configuration-recover-dispatch.js lineRun). One group
// of the dispatcher's pins (helpers/configuration-recover-cases.js GROUPS); its three tests share the file's faulted first builds,
// each built once. The sampled faults are in configuration-recover-dispatch.test.js, the unit never sent and the redaction scan in
// configuration-recover-dispatch-redaction.test.js.

const test = require('node:test');
const assert = require('node:assert/strict');
const { TABLES: { SETTLE_CASES, USAGE_REFUSALS, SWITCHES, SPELLINGS, LINES } } = require('../helpers/configuration-recover-cases.js');
const { ROUTES, compared, lineRun, inTurn, faultedWorlds } = require('../helpers/configuration-recover-dispatch.js');

const { stateOf, bothRoutes } = faultedWorlds();

test('the dispatcher route settles an accepted unit with a switch given false or a whitespace value as the command line does', async () => {
  // Built one after another before any run: each is an in-process build under fast timers (helpers/configuration-fold-vectors.js),
  // which two builds at once would restore out of turn.
  const states = {};
  for (const name of new Set(SETTLE_CASES.map(([, stateName]) => stateName))) states[name] = await stateOf(name);
  await inTurn(SETTLE_CASES.map(([name, stateName, extra, code]) => async () => {
    const state = states[stateName];
    const runs = await bothRoutes(state, 'resolve', extra);
    assert.deepEqual(compared(runs.dispatch), compared(runs.script), name);
    assert.equal(runs.script.payload.code, code, name);
    if (code !== 'configuration-create-reconciled') return;
    // Settled: the environment read with GETs only (17 for this Custom API), the receipt changed and the token spent.
    assert.equal(runs.script.status, 1, name);
    assert.equal(runs.script.requests.length, 17, name);
    assert.ok(runs.script.requests.every((line) => JSON.parse(line)[0] === 'GET'), name);
    const again = {};
    for (const route of ROUTES) again[route] = await lineRun(state, route, runs[route].argv, runs[route].app);
    assert.deepEqual(compared(again.dispatch), compared(again.script), `${name}: again`);
    assert.equal(again.script.payload.code, 'configuration-create-approval-stale', `${name}: again`);
  }));
});

test('the dispatcher route carries a line the command line refuses as a usage error whole: its printed object and its stderr text', async () => {
  const state = await stateOf('lost@7');
  await inTurn(USAGE_REFUSALS.map(([command, extra, words]) => async () => {
    const runs = await bothRoutes(state, command, extra);
    const { script, dispatch } = runs;
    assert.ok(script.raw.stderr.startsWith(words) && script.raw.stderr.includes('Usage: node scripts/configuration-recovery.js'), script.raw.stderr);
    assert.deepEqual([dispatch.parsed.error.code, dispatch.parsed.error.outcome], ['INVALID_INPUT', 'nothing'], command);
    assert.deepEqual(dispatch.parsed.error.details.payload, JSON.parse(script.raw.stdout), `${command}: the printed object`);
    assert.equal(dispatch.parsed.error.details.stderr, script.raw.stderr, `${command}: the stderr text`);
    assert.equal(dispatch.status, script.status, command);
    for (const run of [script, dispatch]) assert.deepEqual([run.raw.requests, run.raw.effects], [[], []], `${command}: nothing read or written`);
  }));
});

test('the dispatcher route reads every switch spelling on every command as the command line does', async () => {
  const state = await stateOf('lost@7');
  const cases = [];
  for (const command of Object.keys(LINES)) {
    for (const flag of SWITCHES) for (const [spelling, extra] of Object.entries(SPELLINGS)) cases.push([`${command} --${flag} ${spelling}`, command, extra(flag)]);
  }
  const differing = [];
  await inTurn(cases.map(([name, command, extra]) => async () => {
    const runs = await bothRoutes(state, command, extra);
    try {
      assert.deepEqual(compared(runs.dispatch), compared(runs.script));
    } catch (error) {
      differing.push(`${name}: ${error.message.split('\n').slice(0, 12).join(' ')}`);
    }
  }));
  assert.deepEqual(differing, [], `${differing.length} of ${cases.length} lines differ`);
});
