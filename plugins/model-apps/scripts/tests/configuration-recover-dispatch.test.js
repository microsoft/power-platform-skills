'use strict'; // @test area=build layer=unit kind=golden
// The dispatcher's route of configuration recovery (`node scripts/modelapps.js configuration.recover …`, the engine operation
// configuration.recover) against what the command line answered before its rules moved into the engine
// (golden/configuration-recovery-pins.json): for the same command line, the payload the script printed (the envelope's result, or its
// refusal's details.payload; the dispatcher's own refusal of a line carries the script's words), the exit code, every request with a
// hash of its body, every file effect in order and the files left. Only the printing differs: the dispatcher prints the engine's
// envelope on stdout and a warning as the envelope's, not the script's line on stderr. No value the deployment settings bind reaches
// any output, request or file. Every answer (inspect's and prepare's) declares each field it has in the operation's result schema.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { recordAll, GOLDEN } = require('./helpers/configuration-recovery-pins.js');
const { OPERATIONS } = require('../../engine/operations/registry.js');
const { undeclared } = require('../../engine/contract/result-schema.js');

const SCENARIOS = ['lost@3', '429@5', '500@8'];
const FORMS = ['no command', 'two commands', '--help', 'unknown option', '--app-dir with no value', '--app-dir blank', '--app-dir=value form',
  '--spec form', '--app-dir repeated (last wins)', '--env with a path', 'inspect --unit', 'prepare no env', 'quarantine without acknowledgment',
  'quarantine of a valid receipt'];
// Refused at the operation's admission on the dispatcher's route, where the command line reads on and refuses (or runs) later: a token
// that is not one prepare prints, and a value given to a switch (the input is `true`, the one value the command line reads a switch
// as). Each is INVALID_INPUT with nothing read, written or leased; each names the input it refuses.
const ADMITTED = { 'resolve a wrong token': 'approvalToken', 'resolve --accept-current-private-state=yes': 'acceptCurrentPrivateState',
  'quarantine-unreadable --acknowledge-unknown-dispatch=yes': 'acknowledgeUnknownDispatch' };
const PINNED = ['status', 'requests', 'effects', 'files'];

const op = OPERATIONS.find((o) => o.id === 'configuration.recover');
const answered = { inspect: 0, prepare: 0 };
const same = (now, was, where) => {
  if (now.parsed && now.parsed.ok) {
    answered[now.parsed.result.command] += 1;
    assert.deepEqual(undeclared(op.result, now.parsed.result), [], `${where}: a field the result schema does not declare`);
  }
  assert.deepEqual(now.payloadText, was.stdout, `${where}: the payload`);
  for (const key of PINNED) assert.deepEqual(now[key], was[key], `${where}: ${key}`);
};

test('the dispatcher route answers what the command line answered: the sampled faults, argument forms, quarantine and lease', async () => {
  const golden = JSON.parse(fs.readFileSync(GOLDEN, 'utf8'));
  const { golden: now, leaked } = await recordAll({ route: 'dispatch', scenarios: SCENARIOS, forms: [...FORMS, ...Object.keys(ADMITTED)], extras: true });
  assert.deepEqual(leaked, []);
  for (const name of SCENARIOS) {
    assert.equal(now.scenarios[name].length, golden.scenarios[name].length, `${name}: the runs`);
    now.scenarios[name].forEach((run, i) => same(run, golden.scenarios[name][i], `${name} run ${i}`));
  }
  for (const name of FORMS) same(now.arguments[name], golden.arguments[name], name);
  for (const [name, member] of Object.entries(ADMITTED)) {
    const { parsed, status, requests, effects } = now.arguments[name];
    assert.equal(status, 1, name);
    assert.deepEqual([parsed.error.code, parsed.error.outcome, requests, effects], ['INVALID_INPUT', 'nothing', [], []], name);
    assert.ok(parsed.error.message.includes(member), `${name}: ${parsed.error.message}`);
  }
  now.quarantine.runs.forEach((run, i) => same(run, golden.quarantine.runs[i], `quarantine run ${i}`));
  same(now.lease.held, golden.lease.held, 'lease held');
  same(now.lease.gone, golden.lease.gone, 'lease gone');
  // The taken-over lock's warning is the envelope's, with the command line's words.
  const gone = JSON.parse(now.lease.gone.stdout);
  assert.ok(Array.isArray(gone.warnings) && gone.warnings.length > 0, 'the lease warning reaches the envelope');
  assert.ok(golden.lease.gone.stderr.includes(gone.warnings[0]), 'with the command line\'s words');
  assert.ok(answered.inspect > 0 && answered.prepare > 0, `answers held to the result schema: ${JSON.stringify(answered)}`);
});
