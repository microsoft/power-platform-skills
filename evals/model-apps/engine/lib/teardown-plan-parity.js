'use strict';
// Two-host parity of the engine's read-only teardown preview, app.teardown.plan: the command line's plan mode (teardown-model-app.js
// --plan), recorded, replayed to the registered operation in two hosts, compared.
//
//   recorded            the plan-mode oracle's case (evals/model-apps/suite/scripts/tests/helpers/teardown-plan-replay.js recordPlan):
//                       an app built into the stateful fake environment, a workspace of page-ownership records, and every request
//                       the command line's plan sent, in order, with its answer — the only thing either host is answered from.
//   two hosts           the engine `require`d in Node over the vendored SDK core loaded in Node, and the engine BUNDLE in a strict
//                       realm with the SDK core in a realm of its own behind the test host's marshalling adapter, both under the
//                       `local` profile, each reading the recorded workspace through the Node host's read-only records port. Each
//                       must answer a plan with lines (a refusal or a failed preview is not parity, even when both answer alike),
//                       sending the command line's requests in its global order and no other.
//   compared            the two answers byte for byte and the requests each sent (all of them, in order); and the plan's line count
//                       against the lines of the command line's printed plan.
// The fixture set is this file's own: TEARDOWN_PLAN_FIXTURES, pinned by id in TEARDOWN_PLAN_FIXTURE_IDS.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pinnedSetProblem } = require('./app-read-parity.js');

// The plugin's test helpers live in the suite, beside this evaluation.
const helpers = path.join(__dirname, '..', '..', 'suite', 'scripts', 'tests', 'helpers');
const plans = () => require(path.join(helpers, 'teardown-plan-replay.js'));
const reads = () => require(path.join(helpers, 'app-read-replay.js'));

// Each an oracle case whose command line printed a plan: the app's generative pages found from the workspace's creation receipts,
// a workspace that also holds the record of a teardown begun, and one with pages pending.
const TEARDOWN_PLAN_FIXTURES = Object.freeze([
  Object.freeze({ id: 'pages', name: 'app.teardown.plan: the app\'s pages found from its creation receipts' }),
  Object.freeze({ id: 'teardown-receipt', name: 'app.teardown.plan: a workspace that records a teardown begun' }),
  Object.freeze({ id: 'pending', name: 'app.teardown.plan: a workspace with pages pending' }),
]);
// The set, pinned by id apart from the fixtures themselves (see app-read-parity.js APP_READ_FIXTURE_IDS). A new fixture is added to both.
const TEARDOWN_PLAN_FIXTURE_IDS = Object.freeze(['pages', 'teardown-receipt', 'pending']);

/** What keeps `fixtures` from being the pinned set, or null. */
const teardownPlanSetProblem = (fixtures = TEARDOWN_PLAN_FIXTURES) => pinnedSetProblem('app.teardown.plan', TEARDOWN_PLAN_FIXTURE_IDS, fixtures);

// One host's run, kept as what the grading compares: never a live object.
function observed(answering, answer, verdict) {
  const plan = answer && answer.ok === true && answer.result && answer.result.ok === true ? answer.result : null;
  return {
    answer: JSON.stringify(answer),
    ok: Boolean(plan),
    lines: plan && Array.isArray(plan.lines) ? plan.lines.length : 0,
    sent: answering.shapes.slice(),
    offOrder: answering.offOrder.slice(),
    problems: verdict ? verdict.problems.slice() : [],
  };
}

/**
 * Records the command line's plan for `fixture` and replays it to both hosts. Never throws: a recording or a run that fails is
 * returned as `error`, which the grading fails on.
 * @returns {Promise<{ recorded: number, cliLines: number, node: object, realm: object } | { error: string }>}
 */
async function compareTeardownPlan(fixture) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'teardown-plan-parity-'));
  try {
    const { recordPlan, runPlanInNode, runPlanInStrictRealm } = plans();
    const { hostAnswering } = reads();
    const recording = await recordPlan(fixture.id, { root });
    const cliLines = recording.result && Array.isArray(recording.result.plan) ? recording.result.plan.length : 0;
    const nodeAnswering = hostAnswering(recording.sent);
    const node = observed(nodeAnswering, (await runPlanInNode(nodeAnswering, recording)).answer, null);
    const realmAnswering = hostAnswering(recording.sent);
    const inRealm = await runPlanInStrictRealm(realmAnswering, recording);
    const realm = observed(realmAnswering, inRealm.answer, inRealm.verdict);
    return { recorded: recording.sent.length, cliLines, node, realm };
  } catch (e) {
    return { error: (e && e.message) || String(e) };
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

/**
 * The app.teardown.plan row's assertions for one fixture's comparison. Each fails when the fixture was not compared at all (no
 * fixture, no recording, an empty one, a command line that printed no plan), so an absent comparison cannot pass as if made.
 */
function gradeTeardownPlan(compared, fixture) {
  const outcome = (problems) => (problems.length ? { status: 'fail', reason: problems.join('; ') } : { status: 'pass' });
  const absent = !fixture ? 'no app.teardown.plan fixture'
    : !compared ? 'not compared'
      : compared.error ? `not compared: ${compared.error}`
        : !(compared.recorded > 0) ? 'the command line\'s plan sent no request'
          : !(compared.cliLines > 0) ? 'the command line printed no plan' : null;
  if (absent) {
    return ['plan', 'host independence', 'command line'].map((what) => ({ text: `app.teardown.plan ${what}`, result: outcome([absent]) }));
  }
  const { node, realm, recorded, cliLines } = compared;
  const plan = [];
  for (const [label, run] of [['node', node], ['realm', realm]]) {
    if (!run.ok) plan.push(`${label}: no plan: ${run.answer.slice(0, 300)}`);
    else if (!(run.lines > 0)) plan.push(`${label}: a plan with no lines`);
    if (run.offOrder.length) plan.push(`${label}: ${run.offOrder[0]}`);
    if (run.sent.length !== recorded) plan.push(`${label}: sent ${run.sent.length} request(s), the command line ${recorded}`);
    for (const p of run.problems) plan.push(`${label}: ${p}`);
  }
  const independent = [];
  if (node.answer !== realm.answer) independent.push(`the answers differ: realm ${realm.answer.slice(0, 200)} | node ${node.answer.slice(0, 200)}`);
  if (node.sent.length !== realm.sent.length || node.sent.some((shape, i) => shape !== realm.sent[i])) {
    const at = node.sent.findIndex((shape, i) => shape !== realm.sent[i]);
    independent.push(`the requests differ at ${at < 0 ? Math.min(node.sent.length, realm.sent.length) + 1 : at + 1}`);
  }
  const cli = [];
  for (const [label, run] of [['node', node], ['realm', realm]]) {
    if (run.lines !== cliLines) cli.push(`${label}: a plan of ${run.lines} line(s), the command line's ${cliLines}`);
  }
  return [
    { text: `app.teardown.plan plan: both hosts answer a plan, sending the command line's ${recorded} requests in its order`, result: outcome(plan) },
    { text: 'app.teardown.plan host independence: Node and the strict realm answer and send alike', result: outcome(independent) },
    { text: `app.teardown.plan command line: the plan has the command line's ${cliLines} line(s)`, result: outcome(cli) },
  ];
}

module.exports = { TEARDOWN_PLAN_FIXTURES, TEARDOWN_PLAN_FIXTURE_IDS, teardownPlanSetProblem, compareTeardownPlan, gradeTeardownPlan };
