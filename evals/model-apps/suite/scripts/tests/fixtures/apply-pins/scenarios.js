'use strict';
// The apply pins' command line scenarios (record-apply-pins.js `sweep`): build-model-app.js run whole, through its real command line,
// against the stateful in-memory organisation (helpers/route-oracle-org.js), as the route oracle runs it — but summarised, not
// recorded line by line (fixtures/apply-pins/sweep.json holds each run's end, its digest and its writes).
//
// The sweep: a fault on each write of a cold apply of the smallest app (one table, one declared view), in turn — the answer lost
// after the service carried the write out, a connection reset before it did, 401, 412, 429 with and without Retry-After, 500 — and
// the rerun after each, over the environment and the app folder the faulted run left. The writes, as a cold apply sends them:
//   POST /publishers, /solutions, /EntityDefinitions, /webresourceset (1), /savedqueries, /AddSolutionComponent (1), /webresourceset (2), /PublishXml (1),
//   /AddSolutionComponent (2), /appmodules, /sitemaps, /AddAppComponents, /appmodules(<id>)/appmoduleroles_association/$ref,
//   /appsettings, /PublishXml (2), /AddSolutionComponent (3), /AddSolutionComponent (4), /PublishXml (3)
// The first web resource and the third publish are the solution's creation record's, which no build needs: a fault there never ends one, so none has a rerun here.
// Beside it, a path the route oracle does not show: another process holding the app's build lease.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const org = require('../../helpers/route-oracle-org.js');
const build = require('../route-oracle/build/scenarios.js');

const ENTRY = 'scripts/build-model-app.js';
const APPLY = Object.freeze(['--env', org.ENVIRONMENT, '--spec', '@app-spec.json', '--apply', '--non-interactive']);
// A rerun is run as a maker runs it: a non-interactive run refuses to update an app that exists unless --allow-destructive says so.
const RERUN = Object.freeze(['--env', org.ENVIRONMENT, '--spec', '@app-spec.json', '--apply']);

const WRITES = Object.freeze([
  ['publishers', /^POST \/publishers(\?|$)/, 1],
  ['solutions', /^POST \/solutions(\?|$)/, 1],
  ['entity', /^POST \/EntityDefinitions(\?|$)/, 1],
  ['view', /^POST \/savedqueries(\?|$)/, 1],
  ['component-1', /^POST \/AddSolutionComponent$/, 1],
  ['creation-record', /^POST \/webresourceset$/, 1],
  ['webresource', /^POST \/webresourceset(\?|$)/, 2],
  ['publish-1', /^POST \/PublishXml$/, 1],
  ['component-2', /^POST \/AddSolutionComponent$/, 2],
  ['app', /^POST \/appmodules(\?|$)/, 1],
  ['sitemap', /^POST \/sitemaps(\?|$)/, 1],
  ['app-components', /^POST \/AddAppComponents$/, 1],
  ['app-role', /^POST \/appmodules\([^)]*\)\/appmoduleroles_association\/\$ref$/, 1],
  ['setting', /^POST \/appsettings(\?|$)/, 1],
  ['publish-2', /^POST \/PublishXml$/, 2],
  ['component-3', /^POST \/AddSolutionComponent$/, 3],
  ['component-4', /^POST \/AddSolutionComponent$/, 4],
  ['creation-record-publish', /^POST \/PublishXml$/, 3],
]);

const THROTTLED = 'Number of requests exceeded the limit of 6000 over time window of 300 seconds.';
// Each fault: the answer the first run's send gets instead of the environment's, and how the rerun's prior build met it (setupSpec cut).
const FAULTS = Object.freeze({
  lost: { lost: org.lost(true), cut: {} },
  reset: { lost: org.lost(false), cut: { unapplied: true } },
  401: { answer: org.odataError(401, '0x80040220', 'the token has expired') },
  412: { answer: org.odataError(412, '0x80060882', 'The version of the existing record doesn\'t match the RowVersion property provided.') },
  '429-retry-after': { answer: org.odataError(429, '0x80072322', THROTTLED, { 'retry-after': '1' }) },
  429: { answer: org.odataError(429, '0x80072322', THROTTLED) },
  500: { answer: org.odataError(500, '0x80040216', 'An unexpected error occurred.') },
});
// A status fault answers every try of the send (the HTTP client's own retries included), so the write never lands in that run.
const injectOf = (fault, op, call) => (fault.lost
  ? [{ op, call, answer: fault.lost }]
  : [1, 2, 3, 4, 5, 6].map((attempt) => ({ op, call, attempt, answer: fault.answer })));
const cutOf = (fault, op, call) => ({ op, ...(call > 1 ? { call } : {}), ...(fault.cut || { unapplied: true, answer: { statusCode: fault.answer.status, headers: fault.answer.headers, body: fault.answer.body } }) });

const scenarios = {};
for (const [write, op, call] of WRITES) {
  for (const [name, fault] of Object.entries(FAULTS)) {
    scenarios[`${write}~${name}`] = {
      summary: `a cold apply of one table and one view whose ${write} write meets ${name}`,
      argv: APPLY,
      cwd: '<run>/app',
      setup: org.setupSpec(build.specs.viewSpec()),
      answer: org.answerWith({ inject: injectOf(fault, op, call) }),
    };
    // No rerun after a Retry-After throttle: its prior build waits on the set-up's fixed clock and never ends (the 429 rerun stands for it).
    if (name === '429-retry-after' || write.startsWith('creation-record')) continue;
    scenarios[`${write}~${name}~rerun`] = {
      summary: `the rerun of the same apply after its ${write} write met ${name}`,
      argv: RERUN,
      cwd: '<run>/app',
      setup: org.setupSpec(build.specs.viewSpec(), { prior: { cut: cutOf(fault, op, call), fails: 'either', argv: APPLY } }),
      answer: org.answerWith({}),
    };
  }
}

// Another machine's process holds the app's build lease (a stamp this host cannot judge is never taken over): refused before any send.
scenarios['lease-held'] = {
  summary: 'an apply while another process holds the app\'s build lease',
  argv: APPLY,
  cwd: '<run>/app',
  setup: async (args) => {
    const out = await org.setupSpec(build.specs.viewSpec())(args);
    const ws = path.join(args.runDir, 'app', '.maker-workspace');
    fs.mkdirSync(ws, { recursive: true });
    const key = crypto.createHash('sha256').update('contoso_oraclebuild').digest('hex');
    fs.writeFileSync(path.join(ws, `app-build.${key}.lock`), JSON.stringify({ v: 1, pid: 4242, at: 1735689600000, host: 'another-host', platform: 'linux' }));
    return out;
  },
  answer: org.answerWith({}),
};

module.exports = { operation: 'build', entry: ENTRY, route: 'product', maxBytes: build.maxBytes, answerTurn: build.answerTurn, scenarios, WRITES, FAULTS };
