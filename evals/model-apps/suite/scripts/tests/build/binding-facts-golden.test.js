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
const GOLDEN = require('../fixtures/binding-facts-golden.json');
const V = require('../../../engine/tests/helpers/binding-facts-vectors.js');

test('every verdict over a persisted record, and the declaration rule, are exactly as recorded', () => {
  const facts = require('../../../../../../plugins/model-apps/scripts/host/managed-bindings.js');
  // The library's checkDeclaration refuses a token this process obtained, through the process-wide redaction.
  require('../../../../../../plugins/model-apps/scripts/host/output-redaction.js').noteToken(V.TOKEN);
  const answers = V.factsAnswers(facts);
  for (const [verdict, list] of Object.entries(GOLDEN.facts)) {
    assert.strictEqual(answers[verdict].length, list.length, verdict);
    for (const [i, a] of answers[verdict].entries()) assert.deepStrictEqual(a, list[i], `${verdict}: ${a.name || JSON.stringify(a.args)}`);
  }
});

test('whether a publish answer proves its publication is exactly as recorded', () => {
  const { publishAnswerProvesPublication } = require('../../../../../../plugins/model-apps/scripts/host/managed-feature-contract.js');
  assert.deepStrictEqual(V.publishAnswers(publishAnswerProvesPublication), GOLDEN.publish);
});

test('a carrier\'s bound runner, and what each refusing runner throws, are exactly as recorded', async () => {
  const { boundRunner } = require('../../../../../../plugins/model-apps/scripts/host/dashboard-recovery-workspace.js');
  assert.deepStrictEqual(await V.boundRunnerAnswers(boundRunner), GOLDEN.boundRunner);
});

test('the workflow port\'s bind and its check are exactly as recorded', () => {
  assert.deepStrictEqual(V.workflowPortAnswers(require('../../../../../../plugins/model-apps/scripts/host/workflow-drive.js')), GOLDEN.workflowPort);
});

test('the shared-form-cells note counts its budget in UTF-8 bytes exactly as recorded', () => {
  const { renderFormCaptionSharing } = require('../../../../../../plugins/model-apps/engine/managed/form-caption-sharing.js');
  assert.deepStrictEqual(V.captionSharingAnswers(renderFormCaptionSharing), GOLDEN.captionSharing);
});

// The same scenarios on the engine modules alone, bundled and run in a strict realm laid out as the hosting worker's V8 (no Node
// built-in, no Buffer, no TextEncoder): every answer must be the recorded one, and nothing may reach outside the realm. The bundle
// refuses a module that requires a Node built-in, so this is also the proof that each of them loads without one. Compared as JSON,
// since the realm's objects carry the realm's own prototypes.
test('the same answers, from the engine modules alone in a bare-V8 realm, are exactly as recorded and touch nothing outside it', async () => {
  const { createHostedRealm } = require('../../../engine/tests/helpers/hosted-realm.js');
  const hosted = createHostedRealm({
    entries: {
      facts: 'managed/binding-facts.js',
      publish: 'managed/publish-answer.js',
      bound: 'managed/bound-runner.js',
      port: 'managed/workflow-port-bind.js',
      sharing: 'managed/form-caption-sharing.js',
    },
    helpers: { vectors: 'binding-facts-vectors.js', hosted: 'binding-facts-hosted.js' },
  });
  const answers = JSON.parse(JSON.stringify(await hosted.helpers.hosted.hostedAnswers()));
  assert.deepStrictEqual(answers, GOLDEN);
  assert.deepStrictEqual(hosted.trespass(), []);
});

// The library paths hand on the engine's own objects, so a caller of either gets the same function; only the declaration check
// differs, as the library binds it to the process's output redaction.
test('each library path re-exports the engine module\'s own objects', () => {
  const pairs = [
    ['../../../../../../plugins/model-apps/scripts/host/managed-bindings.js', '../../../../../../plugins/model-apps/engine/managed/binding-facts.js'],
    ['../../../../../../plugins/model-apps/scripts/host/managed-feature-contract.js', '../../../../../../plugins/model-apps/engine/managed/publish-answer.js'],
    ['../../../../../../plugins/model-apps/scripts/host/dashboard-recovery-workspace.js', '../../../../../../plugins/model-apps/engine/managed/bound-runner.js'],
    ['../../../../../../plugins/model-apps/scripts/host/workflow-drive.js', '../../../../../../plugins/model-apps/engine/managed/workflow-port-bind.js'],
  ];
  let checked = 0;
  for (const [lib, engine] of pairs) {
    const L = require(lib);
    const E = require(engine);
    for (const name of Object.keys(L).filter((k) => k in E)) {
      assert.ok(L[name] === E[name], `${lib} ${name} is not ${engine}'s own`);
      checked += 1;
    }
  }
  // managed-bindings 17, managed-feature-contract 1, dashboard-recovery-workspace 1, workflow-drive 2: an empty scan proves nothing.
  assert.strictEqual(checked, 21);
  assert.strictEqual(typeof require('../../../../../../plugins/model-apps/scripts/host/managed-bindings.js').checkDeclaration, 'function');
});
