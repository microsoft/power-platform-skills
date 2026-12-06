#!/usr/bin/env node
'use strict';
// Engine two-host parity eval runner: puts every App Spec the model-apps evals and tests ship through the engine's authoring
// operations (spec.validate under each strictness profile, spec.lint, spec.render app/form/doc) and grades two properties per
// fixture (lib/parity.js has the full rules):
//   host independence  the `hosting` profile through the engine bundle in a strict realm and through the engine in Node answer
//                      byte for byte the same;
//   profile agreement  `local` and `hosting` agree on the verdict, the findings' number, codes and paths, and every authored text;
//                      a refusal only `hosting` gives must be a named one (it is counted); an incomplete answer never agrees;
//   known crashes      an operation that throws under both profiles is counted apart, never as agreeing, and only where
//                      known-crashes.json lists it (a list that only shrinks).
// A fixture answered for other operations than the eight above, or for none, fails all three.
// Then the read operation, app.read, on its own fixtures (lib/app-read-parity.js): the command line's download of an app,
// recorded, replayed to the engine in Node and in the strict realm, which must both read it (a refusal on both is not parity),
// send the command line's requests in its order, answer, stage and parse alike, and stage the bytes the command line wrote. A
// fixture that could not be recorded or compared fails all three of its assertions. Then the read-only teardown preview,
// app.teardown.plan, on its own fixtures (lib/teardown-plan-parity.js): the command line's plan mode, recorded, replayed to the
// engine in Node and in the strict realm, which must both answer a plan with lines (a refusal or failed preview on both is not
// parity), send the command line's requests in its order, answer alike, and plan as many lines as the command line printed.
// Neither read set is run for --fixtures (App Specs only).
// Deterministic and offline: no model, no Dataverse, no network.
//
// Usage: node run-engine-parity.js [--tier <smoke|full>] [--fixtures <dir>]
//   (no tier)      the committed App Spec files and every 10th spec of the App Spec contract corpus (CI runs this)
//   --tier smoke   the committed App Spec files only
//   --tier full    the committed files and the whole corpus (a few minutes)
//   --fixtures     every .json file under <dir>, as App Specs
// Exit:  0 all pass · 1 a fixture failed · 2 runner error
const { TapReporter } = require('../genpage/lib/reporter.js');
const { parseEvalArgs } = require('../lib/eval-args.js');
const {
  OPERATION_COUNT, OPERATION_LABELS, collectFixtures, createHosts, compareFixture, readKnownCrashes, crashAccounting,
} = require('./lib/parity.js');
const { APP_READ_FIXTURES, APP_READ_FIXTURE_IDS, appReadSetProblem, compareAppRead, gradeAppRead, disposeAppRead } = require('./lib/app-read-parity.js');
const {
  TEARDOWN_PLAN_FIXTURES, TEARDOWN_PLAN_FIXTURE_IDS, teardownPlanSetProblem, compareTeardownPlan, gradeTeardownPlan,
} = require('./lib/teardown-plan-parity.js');

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const USAGE = 'Usage: run-engine-parity.js [--tier <smoke|full>] [--fixtures <dir>]\n';

function parseArgs(argv, { fail } = {}) {
  const die = fail || ((msg) => { console.error(`error: ${msg}`); process.exit(2); });
  const args = parseEvalArgs(argv, { printHelp: () => process.stdout.write(USAGE), fail });
  // The shared parser knows the other runners' flags; this runner has no eval ids and no stress tier, and silently ignoring
  // either would report a PASS for a scope the caller did not ask for.
  if (args.eval !== null) die('--eval: this runner has no eval ids (use --tier or --fixtures)');
  if (args.tier === 'stress') die('--tier stress: this runner has only the smoke and full tiers');
  return args;
}

// Fixture-level grading: three assertions, each failing with the operations that broke it. Every assertion also fails unless the
// fixture was put through exactly the operations OPERATION_LABELS names, in order: a fixture answered for fewer operations (or
// none) has not been compared, and must not pass as if it had.
function grade({ rows, leaks }, { fixture, knownCrashes }) {
  const labels = rows.map((r) => r.label);
  const unanswered = same(labels, OPERATION_LABELS) ? null : `answered ${JSON.stringify(labels)}, expected ${JSON.stringify(OPERATION_LABELS)}`;
  const dependent = rows.filter((r) => r.independent !== true);
  const differing = rows.filter((r) => r.agreement.status === 'differ');
  const refused = rows.filter((r) => r.agreement.status === 'refused');
  const crashes = crashAccounting(fixture, rows, knownCrashes);
  const outcome = (problems) => (problems.length ? { status: 'fail', reason: problems.join('; ') } : { status: 'pass' });
  return [
    {
      text: `host independence: hosting in the strict realm and in Node answer byte for byte the same (${rows.length} operations)`,
      result: outcome([
        ...(unanswered ? [unanswered] : []),
        ...dependent.map((r) => `${r.label}: realm ${r.independent.realm} | node ${r.independent.node}`),
        ...leaks.map((l) => `realm: ${l}`),
      ]),
    },
    {
      text: `profile agreement: local and hosting agree on verdict, findings and authored text (${rows.length} operations${refused.length ? `, ${refused.length} named refusal(s)` : ''})`,
      result: outcome([...(unanswered ? [unanswered] : []), ...differing.map((r) => `${r.label}: ${r.agreement.reason}`)]),
    },
    {
      text: `known crashes: an operation crashes under both profiles only where known-crashes.json lists it (${crashes.known.length} listed crash(es))`,
      result: outcome([
        ...(unanswered ? [unanswered] : []),
        ...crashes.fresh.map((key) => `a new crash: ${key}`),
        ...crashes.changed.map((what) => `a listed crash with another error: ${what}`),
        ...crashes.gone.map((key) => `no longer crashes, take it off known-crashes.json: ${key}`),
      ]),
    },
  ];
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  let fixtures;
  let hosts;
  let knownCrashes;
  try {
    fixtures = collectFixtures({ tier: args.tier, dir: args.fixtures });
    hosts = createHosts();
    knownCrashes = readKnownCrashes();
  } catch (e) {
    console.error(`error: ${e.message}`);
    process.exit(2);
  }
  if (!fixtures.length) { console.error('error: no fixtures matched the filter'); process.exit(2); }
  // An empty app.read set is graded as one fixture that fails, never as nothing to compare.
  const readFixtures = args.fixtures ? [] : (APP_READ_FIXTURES.length ? APP_READ_FIXTURES : [null]);
  // A set that is not the pinned one is a fixture that fails, never a smaller comparison that passes.
  const readSet = args.fixtures ? null : appReadSetProblem();
  const planFixtures = args.fixtures ? [] : (TEARDOWN_PLAN_FIXTURES.length ? TEARDOWN_PLAN_FIXTURES : [null]);
  const planSet = args.fixtures ? null : teardownPlanSetProblem();

  const reporter = new TapReporter();
  reporter.start(fixtures.length + readFixtures.length + (readSet ? 1 : 0) + planFixtures.length + (planSet ? 1 : 0));
  const tally = { comparisons: 0, independent: 0, agree: 0, crash: 0, refused: new Map(), verdicts: new Map() };
  for (const fixture of fixtures) {
    reporter.startFixture(fixture.name);
    const compared = await compareFixture(hosts, fixture.spec);
    for (const row of compared.rows) {
      tally.comparisons += 1;
      if (row.independent === true) tally.independent += 1;
      if (row.agreement.status === 'equal') tally.agree += 1;
      if (row.agreement.status === 'crash') tally.crash += 1;
      if (row.agreement.status === 'refused') tally.refused.set(row.agreement.code, (tally.refused.get(row.agreement.code) || 0) + 1);
      tally.verdicts.set(row.verdict, (tally.verdicts.get(row.verdict) || 0) + 1);
    }
    for (const { text, result } of grade(compared, { fixture: fixture.name, knownCrashes })) reporter.assertion(text, result);
    reporter.endFixture();
  }
  let readPassed = 0;
  if (readSet) {
    reporter.startFixture('app.read: the pinned fixture set');
    reporter.assertion('app.read fixture set: every pinned app.read fixture is compared, once', { status: 'fail', reason: readSet });
    reporter.endFixture();
  }
  let planPassed = 0;
  if (planSet) {
    reporter.startFixture('app.teardown.plan: the pinned fixture set');
    reporter.assertion('app.teardown.plan fixture set: every pinned app.teardown.plan fixture is compared, once', { status: 'fail', reason: planSet });
    reporter.endFixture();
  }
  try {
    for (const fixture of readFixtures) {
      reporter.startFixture(fixture ? fixture.name : 'app.read: no fixture');
      const graded = gradeAppRead(fixture ? await compareAppRead(fixture) : null, fixture);
      if (graded.every(({ result }) => result.status === 'pass')) readPassed += 1;
      for (const { text, result } of graded) reporter.assertion(text, result);
      reporter.endFixture();
    }
    for (const fixture of planFixtures) {
      reporter.startFixture(fixture ? fixture.name : 'app.teardown.plan: no fixture');
      const graded = gradeTeardownPlan(fixture ? await compareTeardownPlan(fixture) : null, fixture);
      if (graded.every(({ result }) => result.status === 'pass')) planPassed += 1;
      for (const { text, result } of graded) reporter.assertion(text, result);
      reporter.endFixture();
    }
  } finally {
    if (readFixtures.length || planFixtures.length) disposeAppRead();
  }
  reporter.end();
  const refused = [...tally.refused].map(([code, n]) => `${code} ${n}`).join(', ') || 'none';
  reporter.write(`# parity ${fixtures.length} fixtures x ${OPERATION_COUNT} operations = ${tally.comparisons} comparisons`);
  reporter.write(`# parity host independence: ${tally.independent} of ${tally.comparisons} byte-identical`);
  reporter.write(`# parity profile agreement: ${tally.agree} of ${tally.comparisons} agree; named refusals: ${refused}`);
  reporter.write(`# parity known crashes (both profiles, listed in known-crashes.json, not counted as agreeing): ${tally.crash}`);
  reporter.write(`# parity hosting verdicts: ${[...tally.verdicts].sort().map(([v, n]) => `${v} ${n}`).join(', ')}`);
  if (readFixtures.length) reporter.write(`# parity app.read: ${readPassed} of ${APP_READ_FIXTURE_IDS.length} recorded downloads read alike in Node and the strict realm`);
  if (planFixtures.length) reporter.write(`# parity app.teardown.plan: ${planPassed} of ${TEARDOWN_PLAN_FIXTURE_IDS.length} recorded plans answered alike in Node and the strict realm`);
  // Set the exit code rather than calling process.exit(): a piped stdout is written asynchronously on macOS and Linux, and
  // exiting at once can cut off the end of the TAP output.
  process.exitCode = reporter.exitCode;
}

if (require.main === module) main();
module.exports = { main, parseArgs, grade };
