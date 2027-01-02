'use strict'; // @test area=cli layer=root kind=pin
// What stands in for the run's own bearer in what the download and the teardown plan print, when a service echoes that bearer inside a
// SUCCESSFUL answer, in data the command then quotes (a view's name, an app's unique name, a page's name in the page manifest). A
// successful answer is the caller's data, so the transport hands it on as it came; the text reaches the engine's answer, and the two
// commands have always printed it like this:
//   - the bearer WHOLE becomes `[REDACTED]` — in a warning, in the result, in a refusal and in a plan line;
//   - the bearer spelled another way (folded onto lines, with an escape in it) becomes `<token>`.
// Both commands run the engine's native operations over a token source of their own (scripts/host/node-command-run.js) and hand the
// engine the redactor that writes the first stand-in; the engine's rule, which reads every answer after it, writes the second.
// The teardown plan's WARNINGS are made of the App Spec alone (engine/operations/app-teardown-plan.js), so no answer of a service
// reaches one: its plan lines and its step errors are where such a text can stand.
//
// Each case is the real command line in a process of its own, against the suite's fake Dataverse over loopback TLS with a fake `az`
// (the command-line differential's recorder and its `bearer-echo-*` scenarios, helpers/cli-differential.js), so what is read here is
// what a maker reads: stdout, stderr and the exit code. The teardown plan's step error is recorded here only: its text quotes the URL
// of the read that failed, so it is no scenario of the differential (the helper says why).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { record, SCENARIOS } = require('../helpers/cli-differential.js');
const { REPO_ROOT } = require('../helpers/plugin-root.js');

const PLUGIN = path.join(REPO_ROOT, 'plugins', 'model-apps');
const IDS = ['bearer-echo-download-warning', 'bearer-echo-download-spelled', 'bearer-echo-download-error', 'bearer-echo-download-retry', 'bearer-echo-teardown-plan'];
// The teardown plan's scenario with one more scheduled answer: the look-up of the page the manifest names (its saved layer) is refused.
const SAVED_PAGES = /^\/api\/data\/v9\.\d\/uxagentprojects\/Microsoft\.Dynamics\.CRM\.RetrieveUnpublishedMultiple\(\)\?/;
const REFUSED = { statusCode: 403, headers: { 'content-type': 'application/json' }, body: { error: { code: '0x80040220', message: 'Principal user is missing prvReadUxAgentProject privilege.' } } };
const pageLookupRefused = (plan) => ({ ...plan, id: 'bearer-echo-teardown-plan-error', faults: [...plan.faults, { method: 'GET', path: SAVED_PAGES, nth: 1, answer: REFUSED }] });
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bearer-echo-stand-in-'));
let runs;

test.before(async () => {
  const listed = IDS.map((id) => SCENARIOS.find((scenario) => scenario.id === id));
  assert.ok(listed.every(Boolean), 'every bearer-echo scenario is one of the differential\'s');
  const scenarios = [...listed, pageLookupRefused(listed[listed.length - 1])];
  runs = (await record(PLUGIN, { scenarios, jobs: scenarios.length, root })).scenarios;
});
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

// The run of a scenario, held to a recording that proves something: its echo was sent (every scheduled answer fired) and the run ended.
function ran(id, exit) {
  const run = runs[id];
  assert.deepEqual(run.problems, [], `${id}: the recording`);
  assert.equal(run.exit, exit, `${id}: exit code\n${run.stderr.join('\n')}`);
  // The recorder names a token the fake `az` issued `<token gN>` wherever it stands whole: none is printed.
  assert.ok(![...run.stdout, ...run.stderr].some((line) => line.includes('<token g')), `${id}: no token is printed`);
  return { ...run, result: JSON.parse(run.stdout[0]) };
}
const NOTE_OF_VIEWS = '    contoso_project — forms: Information; views: ';

test('download: the bearer a service echoes whole reads [REDACTED] in the warning, the result and the refusal; spelled another way it reads <token>', () => {
  const warned = ran('bearer-echo-download-warning', 0);
  assert.ok(warned.stderr.includes(`${NOTE_OF_VIEWS}Active Projects [REDACTED], Inactive Projects [REDACTED]`), warned.stderr.join('\n'));
  assert.deepEqual(warned.result.notRoundTripped.entities[0].views, ['Active Projects [REDACTED]', 'Inactive Projects [REDACTED]']);

  const refused = ran('bearer-echo-download-error', 1);
  const refusal = '\'contoso_memoryreview\' is a DISPLAY name shared by 2 apps — display names are not unique, so re-run --app with one of these unique names: [REDACTED], contoso_other';
  assert.deepEqual(refused.result, { ok: false, error: refusal });
  assert.ok(refused.stderr.includes(refusal), refused.stderr.join('\n'));

  const spelled = ran('bearer-echo-download-spelled', 0);
  assert.ok(spelled.stderr.includes(`${NOTE_OF_VIEWS}Active Projects <token>, Inactive Projects <token>`), spelled.stderr.join('\n'));
  assert.deepEqual(spelled.result.notRoundTripped.entities[0].views, ['Active Projects <token>', 'Inactive Projects <token>']);
});

// What the engine answers is not only printed: the download reads the unique name of the app a display name resolved to out of the
// refusal, and opens its read again for that name. A stand-in in the name would send the second read after another app.
test('download: an app name that spells the bearer another way is used as the service gave it, so the read opened again reaches the look-up by the app\'s id', () => {
  const run = runs['bearer-echo-download-retry'];
  assert.deepEqual(run.problems, []);
  const lookups = run.requests.map((request) => request.line).filter((line) => line.includes('/appmodules?'));
  assert.equal(lookups.length, 5, lookups.join('\n'));
  assert.match(lookups[4], /^GET \/api\/data\/v9\.0\/appmodules\?\$select=uniquename&\$filter=appmoduleid%20eq%20/);
  assert.equal(run.requests.length, 8);
  assert.equal(run.exit, 1);
  assert.match(run.stderr.join('\n'), /APP_IDENTITY_CHANGED: app 'contoso_memoryreview' was read as 'contoso_/);
});

test('teardown plan: the bearer a service echoes whole reads [REDACTED] in the plan line and in the step\'s error', () => {
  const PAGE = 'generative pages proven for this app: 33333333-3333-4333-8333-333333333333 "Echo [REDACTED]" ';
  const planned = ran('bearer-echo-teardown-plan', 0);
  assert.equal(planned.result.plan[1], `${PAGE}(not found — manifest name only)`);
  assert.ok(planned.stderr.includes(`  [2/6] ▢ ${PAGE}(not found — manifest name only)`), planned.stderr.join('\n'));

  const failed = ran('bearer-echo-teardown-plan-error', 1);
  assert.equal(failed.result.ok, false);
  const kept = `${PAGE}(kept — page proof unreadable: could not check which of the 1 page(s) in 'contoso_memoryreview_pagemanifest' still exist (`;
  assert.ok(failed.result.plan[1].startsWith(kept), failed.result.plan[1]);
  // The step's error quotes the candidate by the name the manifest gave it.
  const quoted = 'Candidates: 33333333-3333-4333-8333-333333333333 "Echo [REDACTED]" (stored name unreadable)';
  assert.ok(failed.result.errors.some((error) => error.message.includes(quoted)), JSON.stringify(failed.result.errors));
  assert.ok(failed.stderr.some((line) => line.includes(quoted)), failed.stderr.join('\n'));
});
