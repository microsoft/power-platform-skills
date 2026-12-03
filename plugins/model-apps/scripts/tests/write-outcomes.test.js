'use strict'; // @test area=cli layer=entry kind=behaviour
// A write that was sent is never answered as "nothing written". For each fault position of apps.js create and
// create-connection-reference.js (the cases of write-faults-apps.test.js and write-faults-create-connection-reference.test.js, over the
// same fakes and faults), the engine answer the entry receives (helpers/write-outcome-probe-preload.js) carries the `error.outcome` that
// what the command line PRINTED for that fault says — read from the committed goldens, which hold the scripts' output from before their
// logic moved behind engine operations:
//   apps.js           the printed `written`: true → 'partial', null → 'unknown', false → 'nothing'
//   create-connection-reference.js   "the outcome is unknown" → 'unknown'; "sent nothing" or "Nothing was written", or a refusal the
//                     server answered to the one write (HTTP 4xx) → 'nothing'
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { ENV, fake, faultCase, rerun } = require('./helpers/write-faults-cases.js');
const { runCases } = require('./helpers/cli-characterization.js');
const { makeTempDir } = require('./helpers/temp-dirs.js');
const { GOLDEN_DIR } = require('./helpers/golden.js');

const PROBE = path.join(__dirname, 'helpers', 'write-outcome-probe-preload.js');
// The case's fake, loaded by the probe, which notes each engine answer in the run's own log.
const probing = (over) => ({ preload: PROBE, env: { ...over.env, WRITE_OUTCOME_FAKE: over.preload } });
const logOf = (ctx) => path.join(ctx.run, '..', `${path.basename(ctx.run)}.outcome.jsonl`);
const extra = { env: (ctx) => ({ WRITE_OUTCOME_LOG: logOf(ctx) }) };

const PAGE_A = '0f8fad5b-d9cb-469f-a165-70867728950e';
const PAGE_B = '1f8fad5b-d9cb-469f-a165-70867728950e';
const appsArgv = ['create', '--env', ENV, '--name', 'Account Metrics', '--solution', 'ContosoCore', '--page-id', PAGE_A, '--page-id', PAGE_B, '--publish'];
const appsOrg = probing(fake('fake-apps-org-preload.js', { FAKE_APPS_ORG: JSON.stringify({ pages: [{ id: PAGE_A, name: 'Overview' }, { id: PAGE_B, name: 'Details' }], baseLanguage: 1033 }) }));
const APPS = {
  'first-read': { path: "^/EntityDefinitions\\(LogicalName='solution'\\)", answers: ['401', 'drop'] },
  'app-create': { method: 'POST', path: '^/appmodules$', answers: ['412', '500', 'drop', 'lost'] },
  'sitemap-create': { method: 'POST', path: '^/sitemaps', answers: ['500', 'lost'] },
  'solution-component': { method: 'POST', path: '^/AddSolutionComponent', nth: 1, answers: ['500'] },
  publish: { method: 'POST', path: '^/PublishXml', answers: ['500', 'lost'] },
};

const WEATHER = '/providers/Microsoft.PowerApps/apis/shared_msnweather';
const ccrArgv = [ENV, 'contoso_weather', WEATHER];
const ccrWithSolution = [...ccrArgv, '--connection-id', '0'.repeat(31) + '3', '--display-name', 'Weather', '--solution', 'ContosoSol'];
const ccrOrg = probing(fake('fake-connection-reference-preload.js'));
const CCR = {
  lookup: { method: 'GET', path: '^/connectionreferences\\?', answers: ['401', 'drop'], argv: ccrArgv },
  create: { method: 'POST', path: '^/connectionreferences', answers: ['403', '412', '500', 'lost'], argv: ccrArgv },
  'read-back': { method: 'GET', path: '^/connectionreferences\\(', answers: ['500', 'lost'], argv: ccrWithSolution },
};

const cases = (script, positions, argvOf, org) => Object.entries(positions).flatMap(([position, { answers, argv, ...where }]) =>
  answers.map((answer) => faultCase(script, `${position}-${answer}`, argvOf(argv), org, [{ ...where, answer }], extra)));

const golden = (script) => JSON.parse(fs.readFileSync(path.join(GOLDEN_DIR, `write-faults-${script.replace(/\.js$/, '')}.json`), 'utf8'));
const WRITTEN = new Map([[true, 'partial'], [null, 'unknown'], [false, 'nothing']]);
function printedOutcome(script, record) {
  if (script === 'apps.js') return WRITTEN.get(JSON.parse(record.stdout).written);
  if (/the outcome is unknown/.test(record.stderr)) return 'unknown';
  if (/sent nothing|Nothing was written|failed: HTTP 4\d\d /.test(record.stderr)) return 'nothing';
  return `unread: ${record.stderr}`;
}

test('a write that was sent is answered with the outcome the command line printed, never "nothing" by default', { timeout: 5 * 60 * 1000 }, async () => {
  const all = [...cases('apps.js', APPS, () => appsArgv, appsOrg), ...cases('create-connection-reference.js', CCR, (argv) => argv, ccrOrg)];
  const work = makeTempDir('write-outcomes-');
  await runCases(path.join(work, 'runs'), all, { concurrency: 4 });
  const expected = { 'apps.js': golden('apps.js'), 'create-connection-reference.js': golden('create-connection-reference.js') };
  const seen = [];
  const want = [];
  all.forEach((c, i) => {
    const log = path.join(work, 'runs', `${i}.outcome.jsonl`);
    const answers = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
    seen.push(`${c.script} ${c.id}: ${answers.map((a) => `${a.op} ${a.ok ? 'ok' : a.outcome}`).join(', ') || 'no engine answer'}`);
    const op = c.script === 'apps.js' ? 'app.create' : 'connectionReference.create';
    want.push(`${c.script} ${c.id}: ${op} ${printedOutcome(c.script, expected[c.script][c.id])}`);
  });
  assert.deepEqual(seen, want);
  // The cases cover each answer the base printed: a write left behind, an unknown one and none.
  for (const outcome of ['partial', 'unknown', 'nothing']) assert.ok(want.some((line) => line.endsWith(` ${outcome}`)), outcome);
});

// An existing reference outside the solution is added to it (AddSolutionComponent, acknowledged), then read and patched. The add is
// durable, so a fault after it — on the read or on the patch — leaves a write behind: the engine says 'partial', never 'nothing', while
// the command line prints what the base printed (its "Nothing was written." included: shipped wording). A rerun patches without adding
// the reference to the solution again.
const ORIGINAL = '00000000000000000000000000000001';
const EXISTING = '11111111-2222-4333-8444-555555555555';
const ccrExisting = { CCR_FAKE_SCENARIO: JSON.stringify({ seed: [{ connectionreferenceid: EXISTING, connectionreferencelogicalname: 'contoso_weather', connectorid: WEATHER, connectionreferencedisplayname: 'Weather', connectionid: ORIGINAL }] }) };
const ccrRebind = [...ccrWithSolution, '--authorize', 'connectionReference:contoso_weather:connectionId'];
const AFTER_ADD = {
  'read-after-add': { method: 'GET', path: '^/connectionreferences\\(', nth: 2 },
  patch: { method: 'PATCH', path: '^/connectionreferences\\(' },
};

test('a reference added to its solution before a failed read or patch is answered as a partial write; a rerun does not add it again', { timeout: 5 * 60 * 1000 }, async () => {
  const org = probing(fake('fake-connection-reference-preload.js', ccrExisting));
  const all = Object.entries(AFTER_ADD).flatMap(([position, where]) => ['403', 'lost'].map((answer) =>
    faultCase('create-connection-reference.js', `${position}-${answer}`, ccrRebind, org, [{ ...where, answer }], extra)));
  all.push(...['403', 'lost'].map((answer) => rerun('create-connection-reference.js', `rerun-after-patch-${answer}`, ccrRebind,
    fake('fake-connection-reference-preload.js', ccrExisting), [{ ...AFTER_ADD.patch, answer }])));
  const work = makeTempDir('write-outcomes-');
  const records = (await runCases(path.join(work, 'runs'), all, { concurrency: 4 }))['create-connection-reference.js'];
  const seen = {};
  all.forEach((c, i) => {
    const log = path.join(work, 'runs', `${i}.outcome.jsonl`);
    const requests = path.join(work, 'runs', `${i}.requests.json`);
    seen[c.id] = {
      exit: records[c.id].exit,
      stderr: records[c.id].stderr,
      outcome: fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).map((a) => (a.ok ? 'ok' : a.outcome)) : [],
      sent: fs.existsSync(requests) ? JSON.parse(fs.readFileSync(requests, 'utf8')).map((r) => `${r.method} ${new URL(r.url).pathname.replace(/^\/api\/data\/v9\.\d/, '').replace(/%3Cguid-\d+%3E|[0-9a-f-]{36}/g, '<id>')}`) : null,
    };
  });
  const READS = ['GET /connectionreferences', 'GET /connectionreferences(<id>)', "GET /EntityDefinitions(LogicalName='connectionreference')",
    "GET /EntityDefinitions(LogicalName='solution')", 'GET /solutions', "GET /EntityDefinitions(LogicalName='solutioncomponent')", 'GET /solutioncomponents'];
  const ADDED = [...READS, 'POST /AddSolutionComponent', 'GET /connectionreferences(<id>)'];
  const refused = (stderr, sent, outcome) => ({ exit: 1, stderr, outcome: [outcome], sent });
  const NOT_READ = 'Create connection reference contoso_weather failed (CONNECTION_ERROR). Nothing was written.\n';
  assert.deepEqual(seen, {
    'read-after-add-403': refused(NOT_READ, ADDED, 'partial'),
    'read-after-add-lost': refused(NOT_READ, ADDED, 'partial'),
    'patch-403': refused('Create connection reference contoso_weather failed: HTTP 403 — Principal user is missing a privilege.\n', [...ADDED, 'PATCH /connectionreferences(<id>)'], 'partial'),
    'patch-lost': refused(`Create connection reference contoso_weather failed: the outcome is unknown (CONFIGURATION_WRITE_UNKNOWN, PUSH_OUTCOME_UNKNOWN). The write may have been saved as connectionreferences(${EXISTING}). Check the environment for connection reference contoso_weather before running this again.\n`, [...ADDED, 'PATCH /connectionreferences(<id>)'], 'unknown'),
    // The add the first run made is durable: the rerun finds the reference in the solution (its solutioncomponents read) and only patches.
    'rerun-after-patch-403': { exit: 0, stderr: '', outcome: [], sent: [...READS, 'PATCH /connectionreferences(<id>)', 'GET /connectionreferences(<id>)', 'GET /solutions', 'GET /solutioncomponents'] },
    'rerun-after-patch-lost': { exit: 0, stderr: '', outcome: [], sent: [...READS, 'GET /solutions', 'GET /solutioncomponents'] },
  });
});