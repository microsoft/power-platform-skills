'use strict'; // @test area=features layer=recorded kind=golden
// The words a build with commandStates says of a service answer (serviceAnswerText) and of an error it marked (withCheckedDisplay,
// checkedDisplay) must not change by a byte: every case of helpers/command-state-text-cases.js gives the answer recorded in
// fixtures/command-state-checked-text.json, which was captured from scripts/host/command-state-contract.js before anything moved.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { runCommandStateTextCases } = require('./helpers/command-state-text-cases.js');
const { createHostedRealm } = require('./helpers/hosted-realm.js');

const recorded = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'command-state-checked-text.json'), 'utf8'));
const expected = { serviceAnswer: recorded.serviceAnswer.map((i) => recorded.answers[i]), display: recorded.display };

function assertRecorded(answersText, where) {
  const got = JSON.parse(answersText);
  assert.equal(got.serviceAnswer.length, expected.serviceAnswer.length, `${where}: the number of serviceAnswerText cases`);
  const differ = got.serviceAnswer.map((answer, i) => ({ i, answer })).filter(({ i, answer }) => JSON.stringify(answer) !== JSON.stringify(expected.serviceAnswer[i]));
  assert.deepEqual(differ.slice(0, 5), [], `${where}: ${differ.length} serviceAnswerText cases differ`);
  assert.deepEqual(got.display, expected.display, `${where}: withCheckedDisplay / checkedDisplay`);
}

test('the recording covers every problem, a refusal of no facts and every error shape', () => {
  assert.ok(expected.serviceAnswer.length > 1600, `${expected.serviceAnswer.length} cases`);
  assert.ok(recorded.answers.some((a) => a.threw === 'TypeError'), 'serviceAnswerText(null) is recorded as the TypeError it throws');
  assert.ok(recorded.display.some((d) => d.markBySharedKey === null && d.name === 'frozen'), 'a frozen error keeps its own words');
});

test('scripts/host/command-state-contract.js gives every case the recorded answer', () => {
  assertRecorded(runCommandStateTextCases(require('../../../../../plugins/model-apps/scripts/host/command-state-contract.js')), 'scripts/lib');
});

test('engine/contract/command-state-contract.js gives every case the recorded answer, and the library re-exports its very functions', () => {
  const engine = require('../../../../../plugins/model-apps/engine/contract/command-state-contract.js');
  assertRecorded(runCommandStateTextCases(engine), 'engine/contract');
  const lib = require('../../../../../plugins/model-apps/scripts/host/command-state-contract.js');
  for (const name of ['serviceAnswerText', 'withCheckedDisplay', 'checkedDisplay', 'SERVICE_PROBLEMS', 'SERVICE_FIELDS', 'ROW_SELECT']) {
    assert.equal(lib[name], engine[name], `scripts/lib re-exports the engine's ${name}`);
  }
});

test('on the hosting worker\'s bare V8 the engine module gives every case the recorded answer and reaches for nothing', () => {
  const hosted = createHostedRealm({ entries: { contract: 'contract/command-state-contract.js' }, helpers: { cases: 'command-state-text-cases.js' } });
  assertRecorded(hosted.helpers.cases.runCommandStateTextCases(hosted.engine.contract), 'bare V8');
  assert.deepEqual(hosted.trespass(), [], 'the checked words read nothing the hosting worker lacks');
});
