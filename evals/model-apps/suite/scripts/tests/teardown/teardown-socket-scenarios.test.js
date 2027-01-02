'use strict'; // @test area=teardown layer=entry kind=behaviour
// The teardown scenarios the route oracle has not recorded (helpers/teardown-socket-scenarios.js), each run end to end on the
// engine apply route — the command line's main() on --apply, in its own process over an in-memory socket answered by the
// scenario (helpers/teardown-socket-run.js runOn, helpers/teardown-socket-child.js) — and held to the run it is expected to make.
//
// A run is held to anything only once it is shown to have done its scenario: runOn rejects a run that could not start, that its
// run limit ended, that never reached its entry or never called the route's own sender; no request may go unanswered, and the
// run must keep its scenario's facts (brokenFacts below: how it ended, what arrived on the socket, the token asked for again,
// the wait taken, the result on stdout) — so a run that ended early never passes.
//
// Then the whole run is compared with its expected run (evals/model-apps/engine/recordings/teardown-socket/<name>.json): every
// request on the socket (method, URL, every header line as Node wrote it, the body), every call above it and how it settled,
// stdout, stderr, how the run ended, and every file of the workspace, temp and home folders. The expected runs are what the
// engine route did in these scenarios while the older apply route was still beside it and the two runs had to be the same;
// they are not rewritten from a later run. A changed run fails here so an intended change can be documented alongside a new
// expected run. One was: batch-throttled, whose change set is now sent again; its file holds today's run, without the reads the comparison takes out.
//
// What the comparison sets aside (portable below), so that one expected run holds on every platform the suite runs on:
//   - the name of the folder the temp workspaces are made in, in a sweep's warning (killed-run-workspace): Windows names it
//     power-platform-skills-model-apps, POSIX adds the user's id (host/temp-workspace.js workspaceParent), as `<temp-workspaces>`;
//   - an empty folder in home or temp (Windows makes AppData/Roaming under a home it is handed; nothing is written in it);
//   - in the expected runs only, a settled call's `asRecorded` digest: the harness once also wrote each value with its header
//     names in the casing the fake answered with, to link the older route to the committed recordings; the engine route's
//     own settled value (`value`) is kept and compared.
const { describe, test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { ENVIRONMENT, runOn } = require('../helpers/teardown-socket-run.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { withoutKnownLookups, callsWithoutKnownLookups, callsWithoutPreflight, withoutFirstLook, isLookedAgain } = require('../helpers/known-lookups.js');
const { recordingsDir, recordingsSkip } = require('../helpers/recordings-dir.js');
const { scenarios, API, ID, RULE, SWEPT_PARENT } = require('../helpers/teardown-socket-scenarios.js');

const SCENARIOS = require.resolve('../helpers/teardown-socket-scenarios.js');
const EXPECTED = recordingsDir('teardown-socket');
const skip = recordingsSkip('teardown-socket');

/**
 * Which of a run's facts it broke (none: []). A fact is one of
 *   { kind: 'end', status }        it ended by itself with that status, one result on stdout (dryRun false, ok as the status);
 *   { kind: 'sends', op, count, bodyIncludes? }  `op` ("METHOD url", the url as the SDK was given it) arrived `count` times;
 *   { kind: 'retried', op }        `op` arrived at least twice;
 *   { kind: 'reauthenticated', op }  `op` arrived at least twice, and the token was asked for again between its first two;
 *   { kind: 'waited', ms }         the run's clock skipped one wait of `ms`;
 *   { kind: 'stdout-json', match } the result on stdout holds `match`;
 *   { kind: 'stderr', line }       one line of stderr, as runOn normalises it, is `line`.
 */
function brokenFacts(run, facts) {
  const events = run.transcript;
  const broken = [];
  const contains = (actual, expected) => {
    if (expected === null || typeof expected !== 'object') return actual === expected;
    if (Array.isArray(expected)) return Array.isArray(actual) && actual.length === expected.length && expected.every((v, i) => contains(actual[i], v));
    return actual !== null && typeof actual === 'object' && Object.keys(expected).every((k) => contains(actual[k], expected[k]));
  };
  // An op is written with the URL the SDK was given (`$filter=name%20eq%20'x'`); on the wire it is the one Node wrote, with the
  // characters WHATWG URL serialisation escapes in a query escaped (`'` → `%27`).
  const opOf = (op) => { const at = op.indexOf(' '); return `${op.slice(0, at)} ${new URL(op.slice(at + 1)).href}`; };
  const arrivals = (op) => events.map((e, i) => [e, i]).filter(([e]) => e.ev === 'request' && `${e.method} ${e.url}` === opOf(op));
  const textOf = (body) => (body === undefined ? '' : typeof body === 'string' ? body : Buffer.from(body.base64, 'base64').toString('utf8'));
  let result;
  try { result = JSON.parse(run.stdout); } catch { result = undefined; }
  const want = facts.find((f) => f.kind === 'end')?.status ?? run.status;
  if (!(result && typeof result === 'object' && typeof result.ok === 'boolean' && result.dryRun === false && run.status === (result.ok ? 0 : 1) && run.status === want)) {
    broken.push(`expected a completed run (one result on stdout, dryRun false, ok as the status ${want}), it ended ${run.status}/${run.signal} with stdout ${JSON.stringify(run.stdout).slice(0, 200)}`);
  }
  for (const fact of facts) {
    if (fact.kind === 'end') {
      if (run.status !== fact.status || run.signal !== null) broken.push(`expected the run to end by itself with status ${fact.status}, it ended ${run.status}/${run.signal}`);
    } else if (fact.kind === 'sends') {
      const seen = arrivals(fact.op).map(([e]) => e);
      if (seen.length !== fact.count) broken.push(`expected ${fact.count} request(s) ${fact.op}, saw ${seen.length}`);
      for (const piece of fact.bodyIncludes || []) {
        if (!seen.some((e) => textOf(e.body).includes(piece))) broken.push(`expected a request ${fact.op} whose body includes ${piece}`);
      }
    } else if (fact.kind === 'retried') {
      if (arrivals(fact.op).length < 2) broken.push(`expected ${fact.op} sent again`);
    } else if (fact.kind === 'reauthenticated') {
      const [first, second] = arrivals(fact.op).map(([, i]) => i);
      if (second === undefined || !events.slice(first, second).some((e) => e.ev === 'token')) broken.push(`expected the token asked for again between the first two requests ${fact.op}`);
    } else if (fact.kind === 'waited') {
      if (!events.some((e) => e.ev === 'wait' && e.ms === fact.ms)) broken.push(`expected the run's clock to skip a wait of ${fact.ms} ms`);
    } else if (fact.kind === 'stdout-json') {
      if (!contains(result, fact.match)) broken.push(`expected the result on stdout to match ${JSON.stringify(fact.match)}`);
    } else if (fact.kind === 'stderr') {
      if (typeof run.stderr !== 'string' || run.stderr.split(/\r?\n/).filter((l) => l === fact.line).length !== 1) broken.push(`expected one line of stderr ${JSON.stringify(fact.line)}`);
    } else broken.push(`unknown fact ${JSON.stringify(fact)}`);
  }
  return broken;
}

/** Where two observations differ, as `path: expected → actual` lines (empty when they are the same). */
function differences(a, b, at = '') {
  if (Object.is(a, b)) return [];
  const isObject = (v) => v !== null && typeof v === 'object';
  if (!isObject(a) || !isObject(b) || Array.isArray(a) !== Array.isArray(b)) return [`${at || '.'}: ${JSON.stringify(a)} → ${JSON.stringify(b)}`];
  const keys = Array.isArray(a) ? [...Array(Math.max(a.length, b.length)).keys()] : [...new Set([...Object.keys(a), ...Object.keys(b)])];
  return keys.flatMap((k) => differences(a[k], b[k], `${at}${Array.isArray(a) ? `[${k}]` : `.${k}`}`));
}

// The run as the comparison reads it: the platform's parts set aside as the header says, nothing else changed.
function portable(run) {
  const pruned = (dir) => {
    if (!dir) return dir;
    const out = {};
    for (const [name, value] of Object.entries(dir)) {
      if (!name.endsWith('/')) { out[name] = value; continue; }
      const inner = pruned(value);
      if (Object.keys(inner).length) out[name] = inner;
    }
    return out;
  };
  const text = (value) => (typeof value === 'string' ? value.split(SWEPT_PARENT).join('<temp-workspaces>') : value);
  const { requests, calls, stdout, stderr, status, signal, workspace, temp, home, cancel } = run;
  return { requests, calls, stdout: text(stdout), stderr: text(stderr), status, signal, workspace, temp: pruned(temp), home: pruned(home), cancel };
}

// The expected runs are older than the question of the app step and of the solution step whether theirs is managed, which is one column more in the find each
// always made (the app's is now sent by the engine's own client, which hands the query on as it is written), and so another answer to that one find (`value` holds the answer's digest). Everything else of them is compared as it is.
const SOLUTION_FIND = ['/solutions?$select=solutionid%2Cuniquename&', '/solutions?$select=solutionid%2Cuniquename%2Cismanaged&'];
const APP_FIND = '?$select=appmoduleid%2Cname%2Cappmoduleidunique&';
// Where the app's delete is refused for good, whether the app is gone was asked by its name and is asked by its id now.
const REFUSED_FOR_GOOD = new Set(['batch-deadlock']);
const BY_ID = `/appmodules(${ID(1)})/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=appmoduleid,name,appmoduleidunique,ismanaged`;
function withManagedAsked(recorded, ran, name) {
  // Only the first find of the app is the step's; a later one is the SDK's own, which proves the app gone.
  const askedIn = (entries, appUrl) => {
    const app = entries.findIndex(({ url }) => typeof url === 'string' && url.includes(APP_FIND));
    const last = REFUSED_FOR_GOOD.has(name) ? entries.findLastIndex(({ url }) => typeof url === 'string' && url.includes(APP_FIND)) : -1;
    return entries.map((entry, i) => (i === last && last > app ? { ...entry, url: entry.url.replace(/\/appmodules\/.*$/, () => BY_ID) } : i === app ? { ...entry, url: appUrl(entry.url.replace(APP_FIND, '?$select=appmoduleid,name,appmoduleidunique,ismanaged&')) }
      : typeof entry.url === 'string' && entry.url.includes(SOLUTION_FIND[0]) ? { ...entry, url: entry.url.replace(...SOLUTION_FIND) } : entry));
  };
  const calls = askedIn(recorded.calls, (url) => url.replaceAll('%20', ' '));
  for (const { o } of calls.filter((call, i) => call !== recorded.calls[i])) {
    const settled = calls.findIndex((call) => call.ev === 'settle' && call.o === o);
    if (settled >= 0) calls[settled] = { ...calls[settled], value: ran.calls[settled] && ran.calls[settled].value };
  }
  return { ...recorded, requests: askedIn(recorded.requests, (url) => url), calls };
}

const expectedOf = (name) => JSON.parse(fs.readFileSync(path.join(EXPECTED, `${name}.json`), 'utf8'));

describe('teardown scenarios on the engine route', { concurrency: 2, skip }, () => {
  const root = makeTempDir('teardown-socket-');
  after(() => fs.rmSync(root, { recursive: true, force: true }));
  const starts = {};
  const startOf = (name) => {
    if (!starts[name]) {
      starts[name] = fs.mkdtempSync(path.join(root, `${name}-start-`));
      scenarios[name].setup({ runDir: starts[name], environment: ENVIRONMENT });
    }
    return starts[name];
  };
  const runs = {};
  const runOf = (name) => (runs[name] ??= runOn(SCENARIOS, name, startOf(name), { root }));

  for (const name of Object.keys(scenarios)) {
    test(`${name}: it does what the scenario is about, and makes its expected run`, async () => {
      const run = await runOf(name);
      assert.deepEqual(run.refused, [], 'each request was answered by the scenario');
      assert.deepEqual(brokenFacts(run, scenarios[name].facts), [], `${run.stdout}\n${run.stderr}`);
      const expected = expectedOf(name);
      assert.equal(expected.scenario, name);
      assert.equal(Object.hasOwn(expected.source, 'sha'), false, `${name}: the recording carries no source revision`);
      assert.equal(Object.hasOwn(expected, 'sha'), false, `${name}: the recording carries no top-level revision`);
      // Recorded before the engine knew the platform tables' collection names, so read without those lookups (helpers/known-lookups.js).
      const recorded = { ...expected.run, requests: withoutKnownLookups(expected.run.requests), calls: callsWithoutKnownLookups(expected.run.calls) };
      // They are older than the preflight's reads too (engine/teardown/preflight.js), and than those right before a step writes.
      const now = portable(run);
      const ran = { ...now, requests: withoutFirstLook(now.requests, (req) => req.url).filter((req) => !isLookedAgain(req.url)), calls: callsWithoutPreflight(now.calls) };
      assert.deepEqual(differences(withManagedAsked(recorded, ran, name), ran), [], `${name}: the run differs from its expected run`);
    });
  }

  test('retry-after-long: the route waits the capped 60 s for a Retry-After of 600 s, then sends the DELETE once more', async () => {
    const run = await runOf('retry-after-long');
    assert.deepEqual(run.calls.filter((e) => e.ev === 'wait'), [{ ev: 'wait', ms: 60000 }]);
    assert.equal(run.requests.filter((req) => req.method === 'DELETE' && req.url === `${API}/RelationshipDefinitions(${ID(31)})`).length, 2);
  });

  test('workflow-uncertain: the rule is deactivated and deleted, and the store keeps the unconfirmed effect', async () => {
    const run = await runOf('workflow-uncertain');
    const workspace = path.join(startOf('workflow-uncertain'), 'app', '.maker-workspace');
    const store = (dir) => Object.entries(dir).filter(([name]) => name.startsWith('managed-bindings.'));
    const before = fs.readdirSync(workspace).filter((name) => name.startsWith('managed-bindings.')).map((name) => [name, fs.readFileSync(path.join(workspace, name), 'utf8')]);
    assert.deepEqual(run.requests.filter((req) => req.url === `${API}/workflows(${RULE.id})`).map((req) => req.method), ['PATCH', 'DELETE']);
    assert.equal(run.status, 0);
    assert.deepEqual(store(run.workspace), before, 'the binding store is left as it was');
    assert.match(store(run.workspace)[0][1], /"state": "unconfirmed"/);
  });
});
