'use strict'; // @test area=engine-core layer=root kind=behaviour
// The engine parity eval on a small subset, so a break shows in the eval tests without the runner: the two samples, one eval
// fixture with findings, and a slice of the App Spec contract corpus that reaches refused and invalid specs. Then the comparison
// itself is checked against planted differences, so an `agree` that passed everything could not pass here.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const {
  collectFixtures, createHosts, compareFixture, agree, expectedFinding, crashKey, readKnownCrashes, operationsFor, OPERATION_COUNT, OPERATION_LABELS,
} = require('../lib/parity.js');
const { parseArgs, grade } = require('../run-engine-parity.js');
const { APP_READ_FIXTURES, APP_READ_FIXTURE_IDS, appReadSetProblem, gradeAppRead } = require('../lib/app-read-parity.js');
// The app.read fixtures, pinned here as well: removing one fails this test and the runner (appReadSetProblem), not only one of them.
const PINNED_READS = ['kitchen-lexer', 'kitchen-guessed', 'secured-columns', 'kitchen-paged'];
const {
  TEARDOWN_PLAN_FIXTURES, TEARDOWN_PLAN_FIXTURE_IDS, teardownPlanSetProblem, gradeTeardownPlan,
} = require('../lib/teardown-plan-parity.js');
// The app.teardown.plan fixtures, pinned here as well (teardownPlanSetProblem).
const PINNED_PLANS = ['pages', 'teardown-receipt', 'pending'];

const hosts = createHosts();
const knownCrashes = readKnownCrashes();

test('hosting in the strict realm and in Node answer byte for byte alike, and local and hosting agree, on a subset', async () => {
  const files = collectFixtures({ tier: 'smoke' });
  const subset = [
    ...files.filter((f) => /samples\/app-spec\.|4-hardening/.test(f.name)),
    ...collectFixtures({ stride: 150 }).filter((f) => f.source === 'corpus'),
  ];
  assert.ok(subset.length >= 15, `the subset has ${subset.length} fixtures`);
  const verdicts = new Set();
  const problems = [];
  for (const fixture of subset) {
    const compared = await compareFixture(hosts, fixture.spec);
    assert.equal(compared.rows.length, OPERATION_COUNT);
    for (const { result } of grade(compared, { fixture: fixture.name, knownCrashes })) {
      if (result.status !== 'pass') problems.push(`${fixture.name}: ${result.reason}`);
    }
    for (const row of compared.rows) verdicts.add(row.verdict);
  }
  assert.deepEqual(problems, []);
  // A comparison that saw only clean answers proves little: the slice must reach a spec the validator finds invalid and a spec
  // an operation refuses.
  for (const verdict of ['ok', 'ok (spec invalid)', 'SPEC_INVALID']) assert.ok(verdicts.has(verdict), `no answer was ${verdict}: ${[...verdicts]}`);
});

test('the comparison notices a planted difference in verdict, findings, authored text and warnings, and names a refusal', async () => {
  const sample = collectFixtures({ tier: 'smoke' }).find((f) => f.name.endsWith('samples/app-spec.support-desk.json')).spec;
  const lint = { op: 'spec.lint', input: { spec: sample } };
  const render = { op: 'spec.render', input: { spec: sample, view: 'doc' } };
  const [localLint, hostingLint] = [await hosts.local(lint), JSON.parse(await hosts.hostingText(lint))];
  const [localDoc, hostingDoc] = [await hosts.local(render), JSON.parse(await hosts.hostingText(render))];
  assert.equal(agree(localLint, hostingLint, 'spec.lint').status, 'equal');
  assert.equal(agree(localDoc, hostingDoc, 'spec.render doc').status, 'equal');
  const check = { op: 'spec.validate', input: { spec: { ...sample, app: { ...sample.app, name: '' } }, profile: 'design' } };
  const [localCheck, hostingCheck] = [await hosts.local(check), JSON.parse(await hosts.hostingText(check))];
  assert.equal(agree(localCheck, hostingCheck, 'spec.validate design').status, 'equal');
  assert.deepEqual(expectedFinding(localCheck.r.result.errors[0], 'ERROR').path, ['app']);
  assert.ok(localLint.r.result.warnings.length > 0, 'the sample has lint warnings to plant against');

  const planted = (answer, change) => { const copy = structuredClone(answer); change(copy.r); return copy; };
  const cases = [
    ['a dropped finding', planted(hostingLint, (r) => { r.result.warnings.findings.pop(); }), 'spec.lint', localLint, /result\.warnings/],
    ['a miscounted finding', planted(hostingLint, (r) => { r.result.warnings.count += 1; }), 'spec.lint', localLint, /result\.warnings/],
    ['a misfiled finding', planted(hostingLint, (r) => { r.result.warnings.findings[0].code = 'SPEC_WARNING'; }), 'spec.lint', localLint, /result\.warnings/],
    ['a finding in another section', planted(hostingCheck, (r) => { r.result.errors.findings[0].path = ['views']; }), 'spec.validate design', localCheck, /result\.errors/],
    ['a finding without words', planted(hostingLint, (r) => { delete r.result.warnings.findings[0].message; }), 'spec.lint', localLint, /result\.warnings/],
    ['an authored text off by a byte', planted(hostingDoc, (r) => { r.result.markdown += ' '; }), 'spec.render doc', localDoc, /result\.markdown/],
    ['a warning carried as text', planted(hostingLint, (r) => { r.warnings = ['lint: a free-text warning']; }), 'spec.lint', localLint, /warnings/],
    ['a different verdict', planted(hostingLint, (r) => { r.ok = false; r.result = null; r.error = { code: 'OPERATION_FAILED', message: 'x', retry: false, outcome: 'nothing' }; }), 'spec.lint', localLint, /verdict/],
  ];
  for (const [what, changed, label, local, reason] of cases) {
    const verdict = agree(local, changed, label);
    assert.equal(verdict.status, 'differ', `${what} was not noticed`);
    assert.match(verdict.reason, reason, what);
  }
  const refused = planted(hostingDoc, (r) => { r.ok = false; r.result = null; r.error = { code: 'NOT_ENABLED_IN_PROFILE', message: 'x', retry: false, outcome: 'nothing' }; });
  assert.deepEqual(agree(localDoc, refused, 'spec.render doc'), { status: 'refused', code: 'NOT_ENABLED_IN_PROFILE' });
});

test('an incomplete answer never agrees, even with an answer just as incomplete', async () => {
  const sample = collectFixtures({ tier: 'smoke' }).find((f) => f.name.endsWith('samples/app-spec.support-desk.json')).spec;
  const render = { op: 'spec.render', input: { spec: sample, view: 'app' } };
  const [local, hosting] = [await hosts.local(render), JSON.parse(await hosts.hostingText(render))];
  assert.equal(agree(local, hosting, 'spec.render app').status, 'equal');
  const both = (change) => [local, hosting].map((a) => { const copy = structuredClone(a); change(copy.r); return copy; });
  const cases = [
    ['no result on either side', (r) => { delete r.result; }, /incomplete local answer: no result/],
    ['an empty result on either side', (r) => { r.result = {}; }, /incomplete local answer: result fields/],
    ['an envelope with no ok', (r) => { delete r.ok; }, /ok is/],
    ['an answer for another operation', (r) => { r.op = 'spec.lint'; }, /op is/],
    ['a failure with no code', (r) => { r.ok = false; r.error = { message: 'x' }; }, /no error code/],
    ['a result field of another type', (r) => { r.result.text = null; }, /result\.text is not string/],
    ['a failure with only a code', (r) => { r.ok = false; r.result = null; r.error = { code: 'SPEC_INVALID' }; }, /failure fields: message/],
    ['a failure whose outcome is not one', (r) => { r.ok = false; r.result = null; r.error = { code: 'X', message: 'x', retry: false, outcome: 'maybe' }; }, /error\.outcome/],
    ['a failure that carries a result', (r) => { r.ok = false; r.error = { code: 'X', message: 'x', retry: false, outcome: 'nothing' }; }, /a failure with a result/],
    ['the form answered for the app', (r) => { r.result.view = 'form'; }, /result\.view is "form", asked "app"/],
  ];
  for (const [what, change, reason] of cases) {
    const [l, h] = both(change);
    const verdict = agree(l, h, 'spec.render app');
    assert.equal(verdict.status, 'differ', `${what} was taken as agreeing`);
    assert.match(verdict.reason, reason, what);
  }
  assert.equal(agree({ r: null }, { r: null }, 'spec.render app').status, 'differ');
  // The right answer to the wrong question is incomplete too: a render's result is not a lint's.
  assert.match(agree(local, hosting, 'spec.lint').reason, /op is "spec.render"/);
});

test('a fixture is graded only on all eight operations, and an operation that crashes on both profiles only where the list says', () => {
  const fixture = 'corpus#0';
  const row = (label, status = 'equal') => ({ label, independent: true, agreement: status === 'crash' ? { status, message: 'x' } : { status }, verdict: 'ok' });
  const all = (status = () => 'equal') => OPERATION_LABELS.map((label) => row(label, status(label)));
  const failures = (rows, list = new Map()) => grade({ rows, leaks: [] }, { fixture, knownCrashes: list })
    .filter((a) => a.result.status !== 'pass').map((a) => a.result.reason);

  assert.deepEqual(failures(all()), []);
  // No answers, a missing operation, or the operations in another order: every assertion fails, none passes vacuously.
  for (const rows of [[], all().slice(1), [...all()].reverse()]) {
    const reasons = failures(rows);
    assert.equal(reasons.length, 3, JSON.stringify(rows.map((r) => r.label)));
    for (const reason of reasons) assert.match(reason, /expected \["spec\.validate design"/);
  }
  const renderCrash = all((label) => (label === 'spec.render app' ? 'crash' : 'equal'));
  const key = crashKey(fixture, 'spec.render app');
  assert.deepEqual(failures(renderCrash), [`a new crash: ${key}`], 'a crash on both profiles is not an agreement');
  assert.deepEqual(failures(renderCrash, new Map([[key, 'x']])), [], 'a listed crash is counted apart');
  assert.deepEqual(failures(all(), new Map([[key, 'x']])), [`no longer crashes, take it off known-crashes.json: ${key}`]);
  // A listed crash is the crash it names: the same key crashing with another error is not the one that was listed.
  assert.deepEqual(failures(renderCrash, new Map([[key, 'y']])), [`a listed crash with another error: ${key}: listed "y", now "x"`]);
  assert.deepEqual(failures(all(), new Map([[crashKey('corpus#1', 'spec.render app'), 'x']])), [], 'another fixture\'s entry is not this one\'s');
});

test('the former app-preview crash is a structured refusal and the crash list stays empty', async () => {
  // Found by what it holds: its place in the corpus moves whenever the contract tests hand the corpus another spec before it.
  const crashed = collectFixtures({ tier: 'full' }).filter((f) => f.source === 'corpus' && Array.isArray(f.spec.personas) && f.spec.personas.includes(null));
  assert.equal(crashed.length, 1, 'one spec of the corpus has a persona that is null');
  const [{ spec }] = crashed;
  const label = 'spec.render app';
  const { request } = operationsFor(spec).find((o) => o.label === label);
  const [local, hosting] = [await hosts.local(request), JSON.parse(await hosts.hostingText(request))];
  assert.deepEqual(agree(local, hosting, label), { status: 'equal' });
  assert.equal(local.r.ok, false);
  const { code, outcome, retry, details } = local.r.error;
  assert.deepEqual({ code, outcome, retry }, { code: 'SPEC_INVALID', outcome: 'nothing', retry: false });
  assert.ok(details.errors.includes('personas[0] must be an object'));
  assert.equal(knownCrashes.size, 0, 'known-crashes.json must not grow');
});

test('a result line becomes the finding of the gate and section it names', () => {
  assert.deepEqual(expectedFinding('schema: entities[1].columns: a column is missing', 'ERROR'), { code: 'SPEC_ERROR', path: ['entities', 1] });
  assert.deepEqual(expectedFinding('lint: forms: the form has no tab', 'WARNING'), { code: 'LINT_WARNING', path: ['forms'] });
  assert.deepEqual(expectedFinding('app.name is required', 'ERROR'), { code: 'SPEC_ERROR', path: ['app'] });
  assert.deepEqual(expectedFinding('lint: no personas[] are recorded', 'WARNING'), { code: 'LINT_WARNING', path: [] });
});

test('the runner refuses what it has no scope for, and grades the committed files', () => {
  const fail = (msg) => { throw new Error(msg); };
  assert.throws(() => parseArgs(['--eval', '1'], { fail }), /no eval ids/);
  assert.throws(() => parseArgs(['--tier', 'stress'], { fail }), /only the smoke and full tiers/);
  const run = spawnSync(process.execPath, [path.join(__dirname, '..', 'run-engine-parity.js'), '--tier', 'smoke'], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  const files = collectFixtures({ tier: 'smoke' }).length;
  assert.deepEqual(APP_READ_FIXTURES.map((f) => f.id), PINNED_READS, 'the app.read fixtures are the pinned ones');
  assert.deepEqual(TEARDOWN_PLAN_FIXTURES.map((f) => f.id), PINNED_PLANS, 'the app.teardown.plan fixtures are the pinned ones');
  const all = files + PINNED_READS.length + PINNED_PLANS.length;
  assert.match(run.stdout, new RegExp(`^# fixtures ${all} \\(pass ${all}, fail 0\\)$`, 'm'));
  assert.match(run.stdout, new RegExp(`^# parity app.read: ${PINNED_READS.length} of ${PINNED_READS.length} recorded downloads read alike in Node and the strict realm$`, 'm'));
  assert.match(run.stdout, new RegExp(`^# parity app.teardown.plan: ${PINNED_PLANS.length} of ${PINNED_PLANS.length} recorded plans answered alike in Node and the strict realm$`, 'm'));
  assert.match(run.stdout, new RegExp(`^# parity host independence: ${files * OPERATION_COUNT} of ${files * OPERATION_COUNT} byte-identical$`, 'm'));
  assert.match(run.stdout, /^# parity known crashes \(both profiles, listed in known-crashes\.json, not counted as agreeing\): 0$/m);
});

test('the app.read fixture set cannot shrink, grow or repeat silently', () => {
  assert.deepEqual([...APP_READ_FIXTURE_IDS], PINNED_READS);
  assert.equal(appReadSetProblem(), null);
  assert.match(appReadSetProblem(APP_READ_FIXTURES.filter((f) => f.id !== 'kitchen-paged')), /missing kitchen-paged/);
  assert.match(appReadSetProblem([...APP_READ_FIXTURES, { id: 'other' }]), /not pinned other/);
  assert.match(appReadSetProblem([...APP_READ_FIXTURES, APP_READ_FIXTURES[0]]), /more than once kitchen-lexer/);
  assert.match(appReadSetProblem([]), /missing kitchen-lexer, kitchen-guessed, secured-columns, kitchen-paged/);
});

test('app.read is graded only on a recorded download both hosts read alike: absent, refused or differing fails', () => {
  assert.ok(APP_READ_FIXTURES.length >= 3, 'a page the lexer reads alone, one it guesses on, and an app with secured columns');
  assert.deepEqual([...new Set(APP_READ_FIXTURES.map((f) => f.parserLoads))].sort(), [0, 1]);
  assert.ok(APP_READ_FIXTURES.some((f) => f.secured), 'the field-security reads are compared too');
  const fixture = { name: 'app.read: planted', parserLoads: 1 };
  const run = (change = () => {}) => {
    const r = { answer: '{"ok":true}', ok: true, sent: ['a', 'b'], offOrder: [], staged: { spec: '01', baseline: '01', tree: { 'pages/p/page.tsx': '02' } }, loads: 1, problems: [] };
    change(r);
    return r;
  };
  const compared = (node = run(), realm = run()) => ({ recorded: 2, files: { 'app-spec.json': '01', 'pages/p/page.tsx': '02', '.maker-workspace/last-applied.json': '03' }, node, realm });
  const failures = (c, f = fixture) => gradeAppRead(c, f).filter((a) => a.result.status !== 'pass').map((a) => a.result.reason);
  assert.deepEqual(failures(compared()), []);
  // Nothing compared: every assertion fails, none passes vacuously.
  for (const [c, f, reason] of [[compared(), null, /no app\.read fixture/], [null, fixture, /not compared/], [{ error: 'boom' }, fixture, /not compared: boom/], [{ ...compared(), recorded: 0 }, fixture, /sent no request/]]) {
    const reasons = failures(c, f);
    assert.equal(reasons.length, 3, String(reason));
    for (const r of reasons) assert.match(r, reason);
  }
  const refused = (r) => { r.ok = false; r.answer = '{"ok":false}'; r.sent = []; r.staged = { spec: null, baseline: null, tree: {} }; r.loads = 0; };
  const cases = [
    ['both hosts refusing alike', compared(run(refused), run(refused)), [/node: not read/, /realm: not read/, /node: sent 0 request/]],
    ['a request off the order', compared(run(), run((r) => { r.offOrder = ['request 2: GET x']; })), [/realm: request 2: GET x/]],
    ['one more request', compared(run(), run((r) => { r.sent = ['a', 'b', 'c']; })), [/realm: sent 3 request\(s\), the command line 2/, /the requests differ at 3/]],
    ['a request in another order', compared(run(), run((r) => { r.sent = ['b', 'a']; })), [/the requests differ at 1/]],
    ['another answer', compared(run(), run((r) => { r.answer = '{"ok":true,"x":1}'; })), [/the answers differ/]],
    ['a staged page off by a byte', compared(run(), run((r) => { r.staged.tree['pages/p/page.tsx'] = '03'; })), [/the staged tree differs/, /realm: pages\/p\/page\.tsx differs from the command line's/]],
    ['the parser loaded twice', compared(run((r) => { r.loads = 2; }), run((r) => { r.loads = 2; })), [/node loaded the parser 2 time\(s\), expected 1/]],
    ['a spec both stage alike, not the command line\'s', compared(run((r) => { r.staged.spec = '09'; }), run((r) => { r.staged.spec = '09'; })), [/node: the staged app-spec\.json differs/]],
    ['a realm problem', compared(run(), run((r) => { r.problems = ['a leak']; })), [/realm: a leak/]],
  ];
  for (const [what, c, reasons] of cases) {
    const got = failures(c).join(' | ');
    assert.ok(got, `${what} was not noticed`);
    for (const reason of reasons) assert.match(got, reason, what);
  }
});

test('the app.teardown.plan fixture set cannot shrink, grow or repeat silently', () => {
  assert.deepEqual([...TEARDOWN_PLAN_FIXTURE_IDS], PINNED_PLANS);
  assert.equal(teardownPlanSetProblem(), null);
  assert.match(teardownPlanSetProblem(TEARDOWN_PLAN_FIXTURES.filter((f) => f.id !== 'pending')), /^the app\.teardown\.plan fixtures are not the pinned set .*missing pending$/);
  assert.match(teardownPlanSetProblem([...TEARDOWN_PLAN_FIXTURES, { id: 'other' }]), /not pinned other/);
  assert.match(teardownPlanSetProblem([...TEARDOWN_PLAN_FIXTURES, TEARDOWN_PLAN_FIXTURES[0]]), /more than once pages/);
  assert.match(teardownPlanSetProblem([]), /missing pages, teardown-receipt, pending/);
});

test('app.teardown.plan is graded only on a recorded plan both hosts answer alike: absent, refused, empty or differing fails', () => {
  const fixture = { id: 'pages', name: 'app.teardown.plan: planted' };
  const run = (change = () => {}) => {
    const r = { answer: '{"ok":true}', ok: true, lines: 3, sent: ['a', 'b'], offOrder: [], problems: [] };
    change(r);
    return r;
  };
  const compared = (node = run(), realm = run()) => ({ recorded: 2, cliLines: 3, node, realm });
  const failures = (c, f = fixture) => gradeTeardownPlan(c, f).filter((a) => a.result.status !== 'pass').map((a) => a.result.reason);
  assert.deepEqual(failures(compared()), []);
  // Nothing compared: every assertion fails, none passes vacuously.
  for (const [c, f, reason] of [
    [compared(), null, /no app\.teardown\.plan fixture/], [null, fixture, /not compared/], [{ error: 'boom' }, fixture, /not compared: boom/],
    [{ ...compared(), recorded: 0 }, fixture, /sent no request/], [{ ...compared(), cliLines: 0 }, fixture, /printed no plan/],
  ]) {
    const reasons = failures(c, f);
    assert.equal(reasons.length, 3, String(reason));
    for (const r of reasons) assert.match(r, reason);
  }
  const refused = (r) => { r.ok = false; r.answer = '{"ok":false}'; r.lines = 0; r.sent = []; };
  const cases = [
    ['both hosts refusing alike', compared(run(refused), run(refused)), [/node: no plan/, /realm: no plan/, /node: sent 0 request/]],
    ['a plan with no lines on both', compared(run((r) => { r.lines = 0; }), run((r) => { r.lines = 0; })), [/node: a plan with no lines/, /node: a plan of 0 line\(s\), the command line's 3/]],
    ['a request off the order', compared(run(), run((r) => { r.offOrder = ['request 2: GET x']; })), [/realm: request 2: GET x/]],
    ['one more request', compared(run(), run((r) => { r.sent = ['a', 'b', 'c']; })), [/realm: sent 3 request\(s\), the command line 2/, /the requests differ at 3/]],
    ['a request in another order', compared(run(), run((r) => { r.sent = ['b', 'a']; })), [/the requests differ at 1/]],
    ['another answer', compared(run(), run((r) => { r.answer = '{"ok":true,"x":1}'; })), [/the answers differ/]],
    ['a line count both plan alike, not the command line\'s', compared(run((r) => { r.lines = 4; }), run((r) => { r.lines = 4; })), [/node: a plan of 4 line\(s\)/]],
    ['a realm problem', compared(run(), run((r) => { r.problems = ['a leak']; })), [/realm: a leak/]],
  ];
  for (const [what, c, reasons] of cases) {
    const got = failures(c).join(' | ');
    assert.ok(got, `${what} was not noticed`);
    for (const reason of reasons) assert.match(got, reason, what);
  }
});
