'use strict'; // @test area=teardown layer=unit kind=behaviour
// The teardown preview RETRIES ITS READS AS THE COMMAND LINE DOES. A read is idempotent, and today's route sends one again on a
// transient failure: the production client's policy (engine/transport/http-client.js under scripts/host/sdk-http-client.js
// createAzHttpClient) re-sends a reset connection and a 429 or 5xx answer, six attempts in all, waiting between them on its backoff
// (throttleBackoffMs: 1 s doubling to 8 s, plus a quarter of it at most of jitter) or the service's Retry-After, whichever is longer.
// The registered operation sends through the run's transport (engine/transport/run-transport.js), whose clients are made over the
// same policy, with the clock port's sleep and the entropy port's jitter. The two must make the same attempts, wait the same waits
// (one declared exception: a Retry-After date without its weekday, in SCENARIOS, for a run with no host reading — the command line's
// own run reads it as the command line did, pinned on the spawned command line by teardown-plan-command-pairs.test.js),
// and end the same way: a read that recovers answers the plan the command line answers, and one that never recovers surfaces as the
// command line surfaces it — never a plan made from less than was read.
//
// Each scenario is one differential, over the 'pages' case of the plan's oracle (helpers/teardown-plan-oracle.js):
//   1. the command line's dry run, in process (teardown-plan-replay.js recordPlan), with the fault answered in place of the n-th
//      read's first attempts (`fault`), its jitter fixed at 0.5 and its waits recorded (`clientDeps`);
//   2. the registered operation over the requests the command line got answers to (app-read-replay.js hostAnswering: ONE GLOBAL
//      ORDER), the same fault answered before that order sees the attempt, the entropy port's four bytes read as 0.5, and the clock
//      port's waits recorded.
// The fault is what each route's transport says for it: a reset is Node's `{ error: 'socket hang up', code: 'ECONNRESET' }` to the
// command line, and the http port's `{ kind: 'no-answer', cause: 'reset', phase: 'before-headers' }` (engine/ports/http.js) to the
// engine, which reads it back as the same words (engine/transport/legacy-request.js); a status is the same status, headers and body.
// A throttle (429) is waited out as the command line's dry run waits it: its client has no throttle budget, so a Retry-After is
// waited at most a minute per attempt, whatever it asked and however many asked, and nothing is said about a budget. The preview's
// read policy keeps its sessions out of the run's budget for that (engine/transport/read-policy.js `throttleBudget`).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { recordPlan, planBuilds, runPlanInNode } = require('../helpers/teardown-plan-replay.js');
const { hostAnswering } = require('../helpers/app-read-replay.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');

const CASE = 'pages';
// The scenarios plan over one build made for the file (helpers/teardown-plan-replay.js planBuilds): a dry run changes nothing there.
const BUILDS = planBuilds(makeTempDir('teardown-plan-retry-builds-'));
const THROTTLED = JSON.stringify({ error: { code: '0x80072322', message: 'Number of requests exceeded the limit of 6000 over time window of 300 seconds.' } });
const UNAVAILABLE = JSON.stringify({ error: { code: '0x80040216', message: 'The service is unavailable.' } });
// What each route's transport answers for a throttle that asks `retryAfter`.
const throttled = (retryAfter) => ({
  cli: () => ({ statusCode: 429, headers: { 'retry-after': retryAfter, 'content-type': 'application/json' }, body: THROTTLED }),
  engine: () => ({ kind: 'reply', status: 429, headers: { 'retry-after': [retryAfter], 'content-type': ['application/json'] }, body: new Uint8Array(Buffer.from(THROTTLED, 'utf8')) }),
});
// What each route's transport answers for a fault.
const FAULTS = Object.freeze({
  reset: {
    cli: () => ({ error: 'socket hang up', code: 'ECONNRESET' }),
    engine: () => ({ kind: 'no-answer', cause: 'reset', phase: 'before-headers' }),
  },
  429: throttled('2'),
  // Longer than the minute a client without a throttle budget waits at most per attempt: the command line waits the minute.
  '429 for 90 s': throttled('90'),
  // Longer than a run's whole throttle budget (throttle-budget.js, five minutes): the command line still waits its minute.
  '429 for 99999 s': throttled('99999'),
  // An HTTP date long after any clock this runs on: both read it as a wait past the minute, whatever the time is now.
  '429 until 2100': throttled('Fri, 01 Jan 2100 00:00:00 GMT'),
  // The obsolete asctime form a recipient must also read (RFC 9110 section 5.6.7), and a date without its weekday. A LIMIT: an asctime
  // date has no zone, which a run with no host reading reads as UTC and Date.parse as the host's local time; a date this far off waits
  // the minute either way, so the zone is not observed here (teardown-plan-command-pairs.test.js observes it, on the command line).
  '429 until 2100, asctime': throttled('Fri Jan  1 00:00:00 2100'),
  '429 until 2100, no weekday': throttled('01 Jan 2100 00:00:00 GMT'),
  503: {
    cli: () => ({ statusCode: 503, headers: { 'content-type': 'application/json' }, body: UNAVAILABLE }),
    engine: () => ({ kind: 'reply', status: 503, headers: { 'content-type': ['application/json'] }, body: new Uint8Array(Buffer.from(UNAVAILABLE, 'utf8')) }),
  },
});
// The scenarios: the read (its index among the case's requests: golden/teardown-plan-oracle/pages.json without the lookups helpers/known-lookups.js names) and the faults its first
// attempts are answered with, and the words the preview fails with when the faults outlast the attempts. Each read is of another
// kind: the SDK's queryRecords, a saved layer read through the Dataverse client, the paged form scan.
const SCENARIOS = Object.freeze({
  'a reset connection, then the answer': { at: 0, faults: ['reset'] },
  'resets until the attempts run out': { at: 1, faults: Array(6).fill('reset'), fails: /socket hang up/ },
  'a 429 with Retry-After, then the answer': { at: 9, faults: ['429'] },
  'a 503, then the answer': { at: 6, faults: ['503', '503'] },
  // Throttles: the preview waits them out as the command line's dry run does, which gives its client no throttle budget.
  'a 429 asking 90 s, then the answer': { at: 9, faults: ['429 for 90 s'] },
  'a 429 asking 99999 s, then the answer': { at: 9, faults: ['429 for 99999 s'] },
  'a 429 asking until an HTTP date, then the answer': { at: 0, faults: ['429 until 2100'] },
  'a 429 asking until an asctime date, then the answer': { at: 0, faults: ['429 until 2100, asctime'] },
  // A DECLARED DIFFERENCE, old/new pair, for a run with NO HOST READING (this file's runs, and a hosted one): a date without its
  // weekday is no HTTP-date. The command line's Date.parse reads it, and waits its minute; such a run's transport reads it as no date
  // (engine/transport/run-transport.js parseDate, the list in engine/support/time.js) and waits its own backoff — 1 s, plus a quarter
  // of it at the fixed jitter of 0.5. The plan it then answers is the same. The command line's run hands in its socket's reading
  // (scripts/host/node-command-run.js SOCKET_READING, Date.parse) and waits the minute, as the command line did.
  'a 429 asking until a date without its weekday, then the answer': { at: 0, faults: ['429 until 2100, no weekday'], engineWaits: [1125] },
  // Five waits of a minute: more, together, than a run's throttle budget would allow — the command line recovers all the same.
  'five 429s asking 90 s each, then the answer': { at: 9, faults: Array(5).fill('429 for 90 s') },
  'a 429 until the attempts run out': { at: 1, faults: Array(6).fill('429 for 90 s'), fails: /429|exceeded the limit/ },
});

// One fault script, for one route: every attempt of the dry run is noted, and the scenario's read is answered with its faults first.
function faultScript({ at, faults }, side) {
  const attempts = [];
  let left = [...faults];
  return {
    attempts,
    answer(request, index) {
      attempts.push(`${request.method} ${request.url}${index === at && left.length ? ` <- ${left[0]}` : ''}`);
      if (index !== at || !left.length) return null;
      const [kind, ...rest] = left;
      left = rest;
      return FAULTS[kind][side]();
    },
  };
}
const withoutLines = ({ lines, ...rest }) => rest;
// The command line's URL as its transport saw it, and the engine's as its http port did: the client encodes the query's quotes and
// spaces on the way out (helpers/teardown-plan-replay.js `wire`), so the attempts are compared encoded.
const wire = (line) => line.replace(/\?(\S*)/, (q) => q.replace(/'/g, '%27'));

for (const [title, scenario] of Object.entries(SCENARIOS)) {
  test(`${title}: the registered operation makes the command line's attempts and waits, and ends as it does`, async (t) => {
    const root = makeTempDir('teardown-plan-retry-');
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));

    const cli = faultScript(scenario, 'cli');
    const cliWaits = [];
    const recorded = await recordPlan(CASE, {
      root,
      builds: BUILDS,
      fault: (sent, index) => cli.answer(sent, index),
      clientDeps: { random: () => 0.5, sleep: async (ms) => { cliWaits.push(ms); } },
    });

    const engine = faultScript(scenario, 'engine');
    const engineWaits = [];
    const answering = hostAnswering(recorded.sent);
    const { answer, warnings } = await runPlanInNode(answering, recorded, {
      diagnostics: 'full',
      ports: (ports) => ({
        ...ports,
        http: { ...ports.http, send: (request, ...rest) => { const f = engine.answer(request, answering.sentCount()); return f ? Promise.resolve(f) : ports.http.send(request, ...rest); } },
        clock: { now: () => ports.clock.now(), sleep: (ms) => { engineWaits.push(ms); return Promise.resolve({ kind: 'elapsed' }); } },
        entropy: { uuid: () => ports.entropy.uuid(), bytes: (n) => (n === 4 ? new Uint8Array([0x80, 0, 0, 0]) : ports.entropy.bytes(n)) },
      }),
    });

    // The scenario happened: the faulted read was attempted once per fault, and once more when the faults ran out before the attempts.
    const faulted = cli.attempts.filter((a) => a.includes(' <- '));
    assert.equal(faulted.length, scenario.faults.length, cli.attempts.join('\n'));
    assert.deepEqual(engine.attempts.map(wire), cli.attempts.map(wire), 'the same attempts, in the same order');
    assert.deepEqual(engineWaits, scenario.engineWaits || cliWaits, scenario.engineWaits ? 'the declared waits' : 'the same waits');
    assert.ok(cliWaits.length >= Math.min(scenario.faults.length, 5), `the command line waited between its attempts: ${cliWaits}`);
    // A throttle asking past a minute is waited a minute (the cap of a client without a budget), not what it asked.
    if (scenario.faults.some((kind) => /^429 (?:for|until)/.test(kind))) assert.ok(cliWaits.length > 0 && cliWaits.every((ms) => ms === 60000), `${cliWaits}`);
    assert.deepEqual(answering.offOrder, []);
    assert.equal(answer.ok, true, JSON.stringify(answer.error));
    assert.deepEqual(withoutLines(answer.result), recorded.result, 'the same plan, or the same failed preview');
    // No line of a throttle budget, on either route: the command line's dry run has none, so it says none.
    const budgetLines = (lines) => lines.map((line) => JSON.stringify(line)).filter((line) => /throttled|budget/i.test(line));
    assert.deepEqual(budgetLines(warnings), budgetLines(recorded.log), 'the same throttle lines (none)');
    assert.deepEqual(budgetLines(recorded.log), []);
    if (scenario.fails) {
      assert.equal(recorded.result.ok, false, 'a read that never recovers fails the preview');
      assert.match(JSON.stringify(recorded.result.errors), scenario.fails);
    } else {
      assert.equal(recorded.result.ok, true);
    }
  });
}
