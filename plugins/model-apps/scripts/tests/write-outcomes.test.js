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
const { ENV, fake, faultCase } = require('./helpers/write-faults-cases.js');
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
