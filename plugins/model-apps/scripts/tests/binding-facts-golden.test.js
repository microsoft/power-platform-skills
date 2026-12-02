'use strict'; // @test area=build layer=recorded kind=golden
// The binding facts a managed build reads off its store's records, pinned as recorded from the code before they moved into the
// engine: the classification of every persisted-record shape (which decides what a build withholds), the proofs that an attempt
// sent nothing or may resume its create, the typed approval and remedy a withheld publication offers, the declaration rule with
// its byte limit, and beside them whether a publish answer proves its publication, a carrier's bound runner, the workflow port's
// bind and the shared-form-cells note's byte budget. A changed answer can let a build publish over a publish that may still land,
// resume a create it must not, or keep a declaration it should refuse, so the record is never regenerated to make this pass: a
// difference is a behaviour change to explain.
const test = require('node:test');
const assert = require('node:assert');
const GOLDEN = require('./fixtures/binding-facts-golden.json');
const V = require('../../engine/tests/helpers/binding-facts-vectors.js');

test('every verdict over a persisted record, and the declaration rule, are exactly as recorded', () => {
  const facts = require('../lib/managed-bindings.js');
  // The library's checkDeclaration refuses a token this process obtained, through the process-wide redaction.
  require('../lib/output-redaction.js').noteToken(V.TOKEN);
  const answers = V.factsAnswers(facts);
  for (const [verdict, list] of Object.entries(GOLDEN.facts)) {
    assert.strictEqual(answers[verdict].length, list.length, verdict);
    for (const [i, a] of answers[verdict].entries()) assert.deepStrictEqual(a, list[i], `${verdict}: ${a.name || JSON.stringify(a.args)}`);
  }
});

test('whether a publish answer proves its publication is exactly as recorded', () => {
  const { publishAnswerProvesPublication } = require('../lib/managed-feature-contract.js');
  assert.deepStrictEqual(V.publishAnswers(publishAnswerProvesPublication), GOLDEN.publish);
});

test('a carrier\'s bound runner, and what each refusing runner throws, are exactly as recorded', async () => {
  const { boundRunner } = require('../lib/dashboard-recovery-workspace.js');
  assert.deepStrictEqual(await V.boundRunnerAnswers(boundRunner), GOLDEN.boundRunner);
});

test('the workflow port\'s bind and its check are exactly as recorded', () => {
  assert.deepStrictEqual(V.workflowPortAnswers(require('../lib/workflow-drive.js')), GOLDEN.workflowPort);
});

test('the shared-form-cells note counts its budget in UTF-8 bytes exactly as recorded', () => {
  const { renderFormCaptionSharing } = require('../../engine/managed/form-caption-sharing.js');
  assert.deepStrictEqual(V.captionSharingAnswers(renderFormCaptionSharing), GOLDEN.captionSharing);
});
