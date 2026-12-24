'use strict'; // @test area=engine-core layer=unit kind=behaviour
// What a run hands back when its implementation throws. By default (`diagnostics: 'safe'`) the envelope's error is a projection
// the engine owns: a registered code, the outcome, and either the maker SDK's own safe projection (when the host handed the SDK in)
// or a generic message — never the thrown text, a URL, a token, a service's error body, a stack or the thrown value itself, on any
// property anything can reach. With `diagnostics: 'full'` (the command line, through host/engine-node-host.js) the error is what it
// was before the projection existed: the thrown text as the message and the very thrown value as a non-enumerable `cause`.

const { PLUGIN_ROOT } = require('../../scripts/tests/helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { CODES } = require('../../../../../plugins/model-apps/engine/index.js');
// The safe answers are proved under hosting through app.plan or app.verify, which the registered hosting profile has 'later' (engine/tests/
// hosted-scope.test.js pins that refusal): here `profile: 'hosting'` names that profile with those cells on (helpers/registered-engine.js).
const createEngine = require('./helpers/registered-engine.js').deploymentEngine();
const { planFiles, planSpec } = require('./helpers/plan-files.js');
const { SERVICES } = require('./helpers/node-url-facts.js');
const { memoryVerifyEnvironment, untouchedVerifyEnvironment, withVerifyRun } = require('./helpers/verify-environment.js');
const { leftOnDiskWarning } = require('../../../../../plugins/model-apps/engine/support/left-on-disk.js');
const { projectFailure } = require('../../../../../plugins/model-apps/engine/create-with-profile.js');
const { createCommandLineEngine } = require('./helpers/command-line-engine.js');

const SDK = require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'sdk-bundle.js'));

const URL_TEXT = 'https://contoso.crm.dynamics.com/api/data/v9.2/accounts';
const BEARER = 'Bearer eyJ0eXAiOiJKV1QiLCJhbGciOiJSUzI1NiJ9.c2VjcmV0.c2lnbmF0dXJl';
const ODATA = '{"error":{"code":"0x80040217","message":"account With Id = 1234 Does Not Exist"}}';
const SECRETS = [URL_TEXT, BEARER, 'eyJ0eXAi', '0x80040217', 'Does Not Exist', 'contoso.crm', 'at Object.', 'safe-errors.test.js'];

function leaky() {
  const error = new Error(`GET ${URL_TEXT} failed with ${BEARER}: ${ODATA}`);
  error.response = { headers: { Authorization: BEARER }, body: ODATA };
  return error;
}

// Every string reachable from a value: enumerable or not, own or inherited (short of the built-in prototypes), symbols included.
function reachable(value, seen = new Set()) {
  const out = [];
  const walk = (v) => {
    if (typeof v === 'string') { out.push(v); return; }
    if (typeof v === 'function') { out.push(Function.prototype.toString.call(v)); return; }
    if (!v || typeof v !== 'object' || seen.has(v)) return;
    seen.add(v);
    for (let o = v; o && o !== Object.prototype && o !== Error.prototype && o !== Array.prototype; o = Object.getPrototypeOf(o)) {
      const keys = new Set([...Reflect.ownKeys(o), ...Object.getOwnPropertyNames(o)]);
      for (const key of keys) {
        out.push(String(key));
        const d = Object.getOwnPropertyDescriptor(o, key);
        if (d && 'value' in d) walk(d.value);
      }
    }
    for (const key in v) walk(v[key]);
  };
  walk(value);
  return out;
}

function assertNothingLeaks(envelope, label) {
  const strings = [JSON.stringify(envelope), ...reachable(envelope.error)];
  for (const secret of SECRETS) {
    assert.ok(!strings.some((s) => s.includes(secret)), `${label}: '${secret}' is reachable from the error`);
  }
  assert.ok(!('cause' in envelope.error), `${label}: no cause, enumerable or not`);
  assert.ok(!Reflect.ownKeys(envelope.error).includes('cause'), `${label}: no cause key`);
  assert.ok(!('stack' in envelope.error), `${label}: no stack`);
}

// An offline app.plan makes its plan host through ports.files.openPlanHost, whose make throws whatever the case gives it. (A plan is a read:
// it changes nothing, so its failure says so. The authoring operations run in the engine and have no port to throw.)
function engineThrowing(thrown, options = {}, make = createEngine) {
  const ports = { files: planFiles({ fail: thrown }) };
  return make(ports, { services: SERVICES, profile: 'local', capabilities: ['files'], ...options });
}
const offlinePlan = { op: 'app.plan', input: { spec: planSpec(), env: 'https://fabrikam.crm.dynamics.com', workspaceDir: 'w', options: { livePlan: false } } };

const getters = () => Object.create(null, {
  message: { get() { throw new Error(`getter ${URL_TEXT}`); }, enumerable: true },
  toString: { get() { throw new Error(`getter ${BEARER}`); } },
  [Symbol.toPrimitive]: { get() { throw new Error(ODATA); } },
});

const THROWS = [
  ['an Error holding a URL, a bearer token, an OData body and a stack', leaky],
  ['an SDK error with the same text', () => Object.assign(new SDK.ConnectionError(`GET ${URL_TEXT} ${BEARER} ${ODATA}`, {}), { body: ODATA })],
  ['a string', () => `failed: ${URL_TEXT} ${BEARER}`],
  ['null', () => null],
  ['an object whose getters throw', getters],
];

for (const [label, make] of THROWS) {
  test(`under 'safe' (the default), ${label} becomes a projection that holds none of it`, async () => {
    for (const options of [{}, { diagnostics: 'safe' }, { sdk: SDK }]) {
      const envelope = await engineThrowing(make(), options).run(offlinePlan);
      assert.equal(envelope.ok, false);
      assert.equal(envelope.error.code, CODES.OPERATION_FAILED);
      assert.equal(envelope.error.outcome, 'nothing', 'a plan changes nothing');
      assert.equal(envelope.error.retry, false);
      assertNothingLeaks(envelope, `${label} ${JSON.stringify(Object.keys(options))}`);
      assert.match(envelope.error.message, /^operation 'app\.plan' failed/);
    }
  });
}

test("with the SDK handed in, an SDK error is answered with the SDK's own safe projection and its allow-listed fields", async () => {
  const thrown = new SDK.ConnectionError(`GET ${URL_TEXT} ${BEARER}`, { statusCode: 404 });
  const safe = SDK.toSafeError(thrown);
  const envelope = await engineThrowing(thrown, { sdk: SDK }).run(offlinePlan);
  assert.equal(envelope.error.message, `operation 'app.plan' failed: ${safe.message}`);
  assert.equal(envelope.error.details.sdkCode, safe.code);
  for (const key of Object.keys(envelope.error.details)) assert.ok(['sdkCode', 'statusCode', 'unknown', 'transient', 'recoverable'].includes(key), key);
  // Without the SDK the engine cannot tell an SDK error from any other, so it gets the generic projection.
  const generic = await engineThrowing(thrown).run(offlinePlan);
  assert.equal(generic.error.details, undefined);
  assert.equal(generic.error.message, "operation 'app.plan' failed; it changed nothing");
  // An SDK error whose own projection says the outcome is unknown says so even for a read.
  const unknown = await engineThrowing(new SDK.UpsertOutcomeUnknownError('x', {}), { sdk: SDK }).run(offlinePlan);
  assert.equal(unknown.error.outcome, 'unknown');
  assert.equal(unknown.error.details.unknown, true);
});

test('the projection says what is known about the target: nothing changed for a read, not known for an operation that mutates', () => {
  const read = projectFailure({ id: 'app.read', mutates: false }, leaky(), null);
  const write = projectFailure({ id: 'app.build', mutates: true }, leaky(), null);
  assert.deepEqual({ ...read }, { code: CODES.OPERATION_FAILED, message: "operation 'app.read' failed; it changed nothing", retry: false, outcome: 'nothing' });
  assert.deepEqual({ ...write }, { code: CODES.OPERATION_FAILED, message: "operation 'app.build' failed; whether it changed anything is not known", retry: false, outcome: 'unknown' });
  // A host that hands in something that only looks like the SDK, or whose projection throws, gets the generic answer.
  const broken = { SdkError: Error, toSafeError: () => { throw new Error(BEARER); } };
  assert.equal(projectFailure({ id: 'app.read', mutates: false }, leaky(), broken).message, read.message);
});

test("under 'full' the error is what the command line printed before: the thrown text, and the very thrown value as a non-enumerable cause", async () => {
  for (const [label, make] of THROWS.filter(([l]) => !l.includes('getters'))) {
    const thrown = make();
    const envelope = await engineThrowing(thrown, { diagnostics: 'full' }, createCommandLineEngine).run(offlinePlan);
    assert.equal(envelope.error.code, CODES.OPERATION_FAILED, label);
    assert.equal(envelope.error.cause, thrown, label);
    assert.equal(Object.getOwnPropertyDescriptor(envelope.error, 'cause').enumerable, false, label);
    assert.ok(!JSON.stringify(envelope).includes('"cause"'), label);
    assert.equal(envelope.error.message, thrown && thrown.message ? String(thrown.message) : String(thrown), label);
  }
  // A thrown value that cannot even be turned into text is still answered, with the projection's message and the value as the cause.
  const odd = getters();
  const envelope = await engineThrowing(odd, { diagnostics: 'full' }, createCommandLineEngine).run(offlinePlan);
  assert.equal(envelope.error.cause, odd);
  assert.equal(envelope.error.message, "operation 'app.plan' failed; it changed nothing");
  // A host that embeds the engine asks for full diagnostics through the public entry: the thrown text read by the engine's rule,
  // and what was thrown not handed back.
  const embedded = await engineThrowing(leaky(), { diagnostics: 'full' }).run(offlinePlan);
  assert.equal(embedded.error.code, CODES.OPERATION_FAILED);
  assert.equal(Object.getOwnPropertyDescriptor(embedded.error, 'cause'), undefined);
  assert.ok(embedded.error.message.startsWith(`GET ${URL_TEXT} failed with Bearer <token>`), embedded.error.message);
  assert.ok(!JSON.stringify(embedded).includes('eyJ0eXAi'));
});

test('an unknown diagnostics level, or an SDK that is not one, is refused when the engine is made', () => {
  for (const diagnostics of ['verbose', 'FULL', true, null, 1]) {
    assert.throws(() => createEngine({ legacy: {} }, { services: SERVICES, profile: 'local', diagnostics }), (err) => err instanceof TypeError && /diagnostics/.test(err.message));
  }
  for (const sdk of [null, {}, { toSafeError: () => ({}) }, 'sdk']) {
    assert.throws(() => createEngine({ legacy: {} }, { services: SERVICES, profile: 'local', sdk }), (err) => err instanceof TypeError && /sdk/.test(err.message));
  }
});

// ---------------------------------------------------------------------------------------------------------------------------------
// Safe errors are rebuilt, not filtered: under 'safe' every envelope is a newly built plain object of a registered code, a fixed
// message for that code (engine-owned identifiers only), the outcome and allow-listed details.

const { CAPABILITIES } = require('../../../../../plugins/model-apps/engine/index.js');
const { fallbackEnvelope, WITHHELD_WARNINGS } = require('../../../../../plugins/model-apps/engine/safe-envelope.js');
const PRIVATE = 'private service diagnostic at https://contoso.crm.dynamics.com/api Bearer eyJ0eXAi';
// A spec verification accepts, so an app.verify run reaches the environment's port (verification judges the spec in the engine).
const VALID_SPEC = Object.freeze({
  solution: { uniqueName: 'ContosoTasks', publisherPrefix: 'contoso' },
  app: { name: 'Task Tracker' },
  entities: [{ schemaName: 'contoso_task', displayName: 'Task', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [] }],
});

// Every value reachable from the envelope is plain data built by the engine: ordinary objects and arrays, own enumerable string keys
// only, no accessor, no symbol, no Error.
function assertRebuilt(value, at = 'envelope') {
  if (value === null || typeof value !== 'object') {
    assert.ok(['string', 'number', 'boolean'].includes(typeof value) || value === null, `${at} is ${typeof value}`);
    return;
  }
  const proto = Object.getPrototypeOf(value);
  assert.ok(proto === Object.prototype || proto === Array.prototype, `${at} has its own prototype`);
  for (const key of Reflect.ownKeys(value)) {
    if (Array.isArray(value) && key === 'length') continue;
    assert.equal(typeof key, 'string', `${at} has a symbol key`);
    const d = Object.getOwnPropertyDescriptor(value, key);
    assert.ok('value' in d && d.enumerable, `${at}.${key} is an accessor or not enumerable`);
    assertRebuilt(d.value, `${at}.${key}`);
  }
}
const assertNoPrivate = (envelope, label) => {
  const strings = [JSON.stringify(envelope), ...reachable(envelope)];
  for (const s of ['private service diagnostic', 'contoso.crm', 'eyJ0eXAi']) assert.ok(!strings.some((x) => x.includes(s)), `${label}: '${s}' is reachable`);
  assertRebuilt(envelope, label);
};

test("under 'safe', an invalid spec's findings are bounded structured findings — never the validator's text or its Error objects", async () => {
  // The one port that can hand the engine a crafted list — Error objects and objects among its text — is app.plan's plan host, whose
  // build phases answer a refused plan with its list; under 'safe' it is the same bounded findings.
  const nested = Object.assign(new Error(PRIVATE), { response: { body: PRIVATE } });
  const errors = ['entities[0].columns[2]: ' + PRIVATE, nested, { message: PRIVATE }, ...Array.from({ length: 30 }, (_, i) => `forms[${i}] ${PRIVATE}`)];
  const planPorts = { files: planFiles({ build: () => ({ ok: false, errors }) }), environment: {} };
  const plan = { op: 'app.plan', input: { spec: planSpec(), env: 'https://contoso.crm.dynamics.com', workspaceDir: 'w', options: {} } };
  const refused = await createEngine(planPorts, { services: SERVICES, profile: 'local', capabilities: [...CAPABILITIES] }).run(plan);
  assert.equal(refused.error.code, CODES.PLAN_REFUSED);
  assertNoPrivate(refused, 'app.plan');
  assert.equal(refused.error.details.count, errors.length);
  assert.equal(refused.error.details.truncated, true);
  assert.ok(refused.error.details.findings.length <= 20);
  assert.deepEqual(refused.error.details.findings[0], { code: 'SPEC_ERROR', path: ['entities', 0] });
  assert.deepEqual(refused.error.details.findings[1], { code: 'SPEC_ERROR', path: [] });
  // Under 'full' (the command line) the build's own list is handed back as it always was.
  const fullPlan = await createCommandLineEngine(planPorts, { services: SERVICES, profile: 'local', capabilities: [...CAPABILITIES], diagnostics: 'full' }).run(plan);
  assert.equal(fullPlan.result.payload.errors, errors);
  // spec.render and app.verify judge the spec in the engine: the real validator's messages name the caller's tables, and under
  // 'safe' they are findings too. There is no delegate to hand them crafted text, so the caller's own values carry the private text.
  const invalid = { entities: [{ schemaName: PRIVATE }, ...Array.from({ length: 30 }, () => ({ displayName: PRIVATE }))] };
  const verifyPorts = { files: {}, environment: untouchedVerifyEnvironment(assert.fail) };
  for (const [request, ports, options] of [
    [{ op: 'spec.render', input: { view: 'form', spec: invalid } }, { legacy: {} }, {}],
    [{ op: 'app.verify', input: { spec: invalid, env: 'https://contoso.crm.dynamics.com', specPath: 's', workspaceDir: 'w' } }, verifyPorts, { capabilities: [...CAPABILITIES] }],
  ]) {
    const safe = await createEngine(ports, { services: SERVICES, profile: 'local', ...options }).run(request);
    assert.equal(safe.error.code, CODES.SPEC_INVALID, request.op);
    assertNoPrivate(safe, request.op);
    const full = await createEngine(ports, { services: SERVICES, profile: 'local', ...options, diagnostics: 'full' }).run(request);
    assert.ok(full.error.details.errors.some((e) => String(e).includes('contoso.crm')), `${request.op}: under 'full' the validator's own text, naming the caller's table`);
    assert.equal(safe.error.details.count, full.error.details.errors.length);
    assert.equal(safe.error.details.truncated, true);
    assert.ok(safe.error.details.findings.length <= 20);
  }
});

test("under 'safe', an answer that is not plain data is refused with a fixed message that names none of its keys", async () => {
  const key = `${PRIVATE} key`;
  // app.plan hands back what its build phases planned, as its payload: a Map there is not plain data.
  const ports = { files: planFiles({ build: () => Object.assign(new Map([[key, key]]), { ok: true }) }) };
  const envelope = await createEngine(ports, { services: SERVICES, profile: 'local', capabilities: ['files'] }).run(offlinePlan);
  assert.equal(envelope.error.code, CODES.NOT_PLAIN_DATA);
  assertNoPrivate(envelope, 'not plain data');
});

test("under 'safe', a refusal never echoes a caller's value in its message: unknown input keys, web resource names, table names", async () => {
  const engine = createEngine({ legacy: {} }, { services: SERVICES, profile: 'hosting', capabilities: [...CAPABILITIES] });
  const unknownKey = await engine.run({ op: 'spec.validate', input: { spec: {}, [PRIVATE]: 1 } });
  assert.equal(unknownKey.error.code, CODES.INVALID_INPUT);
  assertNoPrivate(unknownKey, 'unknown input key');
  assert.deepEqual(unknownKey.error.details.findings, [{ code: 'unknown-property', path: ['*'] }]);

  // A style sheet, not a script: hosting has script web resources 'later', and that feature refusal is not what this case is about.
  const s = { solution: { uniqueName: 'ContosoTasks' }, webResources: [{ name: PRIVATE, type: 'css', contentPath: 'x.css' }],
    entities: [{ schemaName: PRIVATE, existing: true, icon: 'x.svg', primaryAttribute: { schemaName: 'name' } }] };
  const refused = await engine.run({ op: 'app.plan', input: { spec: s, env: 'https://contoso.example', workspaceDir: 'w', options: {} } });
  assert.equal(refused.error.code, CODES.POLICY_REFUSED);
  assert.ok(!refused.error.message.includes('private'), refused.error.message);
  for (const r of refused.error.details.refusals) {
    assert.ok(!r.message.includes('private'), r.message);
    for (const value of Object.values(r.details)) if (typeof value === 'string') assert.ok(value.length <= 128, 'a caller value is bounded');
  }
  assert.deepEqual(refused.error.details.refusals.map((r) => r.code), ['HOSTED_INLINE_CONTENT_REQUIRED', 'HOSTED_EXISTING_TABLE_MUTATION']);
  assertRebuilt(refused, 'policy refusal');
});

test("under 'safe', a warning given before a failure carries no raw text out: the failed envelope holds one fixed note", async () => {
  const delivered = [];
  // The verification warns, then fails: the page backend could not remove a folder it made (the warning names it — raw text the engine
  // did not write), and the comparison throws.
  const leftBehind = { dispose: async () => ({ left: [PRIVATE] }) };
  const ports = {
    files: {},
    environment: memoryVerifyEnvironment({ openPageBackend: () => leftBehind, verifySpec: async () => { throw new Error(PRIVATE); } }),
  };
  const request = { op: 'app.verify', input: { spec: VALID_SPEC, env: 'https://contoso.crm.dynamics.com', specPath: 's', workspaceDir: 'w' } };
  const envelope = await createEngine(ports, { services: SERVICES, profile: 'local', capabilities: [...CAPABILITIES] }).run(request, { onWarning: (m) => delivered.push(m) });
  assert.equal(envelope.error.code, CODES.OPERATION_FAILED);
  assertNoPrivate(envelope, 'warning then throw');
  assert.equal(envelope.warnings.length, 1);
  assert.match(envelope.warnings[0], /warnings? .*dropped/);
  assert.deepEqual(delivered, [], 'nothing was delivered before the failure was known');
  // An answer that succeeds carries no warning text either: one fixed note, delivered once the answer is known.
  ports.environment.verifySpec = async () => ({ ok: true, checks: [], missing: [] });
  const ok = await createEngine(ports, { services: SERVICES, profile: 'local', capabilities: [...CAPABILITIES] }).run(request, { onWarning: (m) => delivered.push(m) });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.warnings, [WITHHELD_WARNINGS]);
  assert.deepEqual(delivered, [WITHHELD_WARNINGS]);
  assertNoPrivate(ok, 'warning then success');
  // Verification's own judgement of the spec warns too (an AutoNumber column with no format, its text naming the caller's column);
  // before a failure that is the same one fixed note, and nothing is delivered.
  const judged = [];
  const warningSpec = JSON.parse(JSON.stringify(VALID_SPEC));
  warningSpec.entities[0].columns.push({ schemaName: 'contoso_ref', displayName: 'Ref', type: 'AutoNumber' });
  ports.environment.openPageBackend = () => ({});
  ports.environment.verifySpec = async () => { throw new Error(PRIVATE); };
  const judgedThenFailed = await createEngine(ports, { services: SERVICES, profile: 'local', capabilities: [...CAPABILITIES] })
    .run({ ...request, input: { ...request.input, spec: warningSpec } }, { onWarning: (m) => judged.push(m) });
  assert.equal(judgedThenFailed.error.code, CODES.OPERATION_FAILED);
  assert.equal(judgedThenFailed.warnings.length, 1);
  assert.match(judgedThenFailed.warnings[0], /warnings? .*dropped/);
  assert.ok(!JSON.stringify(judgedThenFailed).includes('contoso_ref'), 'the judged warning names the column; the safe answer does not');
  assert.deepEqual(judged, []);
  // Under 'full' (the command line) a warning is delivered as it is given, and kept on a failure, as before.
  const live = [];
  ports.environment.openPageBackend = () => leftBehind;
  const full = await createEngine(ports, { services: SERVICES, profile: 'local', capabilities: [...CAPABILITIES], diagnostics: 'full' }).run(request, { onWarning: (m) => live.push(m) });
  const said = leftOnDiskWarning({ left: [PRIVATE] });
  assert.deepEqual(full.warnings, [said]);
  assert.deepEqual(live, [said]);
});

// A domain answer that reports a failure — an invalid spec judged by spec.validate, a lint report, a verify report with missing
// checks — is the operation's answer, so the envelope succeeds; under 'safe' its diagnostics are still structured findings, as a
// thrown failure's are. What the person authored or the renderer drew (a check's name, the rendered text) is kept.
const DIAGNOSTIC = 'fixture-diagnostic';
const assertNoDiagnostic = (envelope, label) => {
  const strings = [JSON.stringify(envelope), ...reachable(envelope)];
  assert.equal(strings.find((x) => x.includes(DIAGNOSTIC)), undefined, `${label}: diagnostic text in ${JSON.stringify(envelope)}`);
  assertRebuilt(envelope, label);
};

test("under 'safe', a validator's failed answer inside a successful envelope is structured findings, not its text", async () => {
  // The validator and the linter run in the engine; their messages name the caller's tables, which here carry the marker.
  const spec = { entities: [{ schemaName: DIAGNOSTIC, displayName: DIAGNOSTIC }, {}], views: [{ entity: DIAGNOSTIC, name: DIAGNOSTIC }] };
  const engine = createEngine({ legacy: {} }, { services: SERVICES, profile: 'local' });
  const envelope = await engine.run({ op: 'spec.validate', input: { spec } });
  assert.equal(envelope.ok, true);
  assertNoDiagnostic(envelope, 'spec.validate');
  const app = { code: 'SPEC_ERROR', path: ['app'] };
  const solution = { code: 'SPEC_ERROR', path: ['solution'] };
  const unplaced = { code: 'SPEC_ERROR', path: [] };
  assert.deepEqual(envelope.result, {
    ok: false, profile: 'plan',
    errors: { findings: [solution, solution, app, unplaced, unplaced, unplaced], count: 6, truncated: false },
    warnings: { findings: [], count: 0, truncated: false },
  });
  const full = await createEngine({ legacy: {} }, { services: SERVICES, profile: 'local', diagnostics: 'full' }).run({ op: 'spec.validate', input: { spec } });
  assert.ok(full.result.errors.some((e) => e.includes(DIAGNOSTIC)), "under 'full' the validator's own list, as before");

  const linted = await engine.run({ op: 'spec.lint', input: { spec } });
  assertNoDiagnostic(linted, 'spec.lint');
  const lint = (code, path = []) => ({ code, path });
  assert.deepEqual(linted.result, {
    ok: false, profile: 'plan', schemaVersion: 2,
    errors: { findings: [solution, solution, app, unplaced, unplaced, unplaced, lint('LINT_ERROR'), lint('LINT_ERROR')], count: 8, truncated: false },
    warnings: { findings: [lint('LINT_WARNING', ['appShell']), lint('LINT_WARNING'), lint('LINT_WARNING'), lint('LINT_WARNING')], count: 4, truncated: false },
  });
  const fullLint = await createEngine({ legacy: {} }, { services: SERVICES, profile: 'local', diagnostics: 'full' }).run({ op: 'spec.lint', input: { spec } });
  assert.ok(fullLint.result.errors.some((e) => e.includes(DIAGNOSTIC)), "under 'full' the linter's own list, as before");
});

test("under 'safe', a verify report that failed, and the warnings beside it, carry no diagnostic text — to the envelope or to onWarning", async () => {
  const report = {
    ok: false,
    errors: [DIAGNOSTIC],
    checks: [{ kind: 'view', name: 'Active Tasks', present: false, detail: DIAGNOSTIC }, { kind: 'entity', name: 'contoso_task', present: true, note: DIAGNOSTIC }],
    missing: [{ kind: 'view', name: 'Active Tasks', present: false, detail: DIAGNOSTIC }],
    unableToRun: true,
    unverified: [{ kind: 'label', reason: DIAGNOSTIC }],
  };
  const components = { ok: false, summary: { pass: 1, fail: 1, unverified: 0 }, problems: [DIAGNOSTIC], note: DIAGNOSTIC };
  // The operation's answer, { report, components }, and a warning beside it, as a run gives them: the run is stood in (an inspection's
  // problems and note are the inspection's own text, which no memory environment gives), so the engine's projection is what is tested.
  const ports = { files: {}, environment: {} };
  const answering = ({ warn }) => { warn(DIAGNOSTIC); return { report, components }; };
  const request = { op: 'app.verify', input: { spec: VALID_SPEC, env: 'https://contoso.crm.dynamics.com', specPath: 's', workspaceDir: 'w' } };
  const delivered = [];
  const envelope = await withVerifyRun(answering, () => createEngine(ports, { services: SERVICES, profile: 'local', capabilities: [...CAPABILITIES] }).run(request, { onWarning: (m) => delivered.push(m) }));
  assert.equal(envelope.ok, true);
  assertNoDiagnostic(envelope, 'app.verify');
  assert.deepEqual(delivered, [WITHHELD_WARNINGS]);
  assert.deepEqual(envelope.result, {
    report: {
      ok: false,
      checks: [
        { kind: 'view', name: 'Active Tasks', present: false, detail: 'VERIFY_CHECK_DETAIL' },
        { kind: 'entity', name: 'contoso_task', present: true, note: 'VERIFY_CHECK_NOTE' },
      ],
      missing: 1, unableToRun: true, unverified: 1,
      errors: { findings: [{ code: 'VERIFY_ERROR', path: [] }], count: 1, truncated: false },
    },
    components: { ok: false, summary: { pass: 1, fail: 1, unverified: 0 }, problems: 1, note: 'COMPONENTS_NOTE' },
  });
  // Under 'full' (the command line) the report and the warning are handed back exactly as before.
  const live = [];
  const full = await withVerifyRun(answering, () => createEngine(ports, { services: SERVICES, profile: 'local', capabilities: [...CAPABILITIES], diagnostics: 'full' }).run(request, { onWarning: (m) => live.push(m) }));
  assert.deepEqual(full.result, { report, components });
  assert.deepEqual(full.warnings, [DIAGNOSTIC]);
  assert.deepEqual(live, [DIAGNOSTIC]);
});

test('every registered operation declares the schema its safe answer is assembled from, and no hand-written projection', () => {
  const { checkSchema } = require('../../../../../plugins/model-apps/engine/contract/result-schema.js');
  for (const op of OPERATIONS) {
    assert.doesNotThrow(() => checkSchema(op.result, op.id), op.id);
    assert.equal(op.safeResult, undefined, `${op.id}: a safe answer is assembled from the schema, not rebuilt by hand`);
  }
});

test("a redactor that answers anything but a string breaks its contract: the fixed error envelope, never the value it returned", async () => {
  const returned = new Error(DIAGNOSTIC);
  const spec = JSON.parse(require('node:fs').readFileSync(require('node:path').join(PLUGIN_ROOT, 'samples', 'app-spec.support-desk.json'), 'utf8'));
  const make = (redact) => createEngine({
    environment: { readAppAccess: async (url, s, { tokens }) => { await tokens.get(url); return { roles: [] }; } },
    tokens: { identity: () => 'maker', read: () => ({ token: 'inert-token-0123456789abcdef', expiresOn: null, identity: 'maker' }), now: () => 0 },
    redact,
  }, { profile: 'local', capabilities: [...CAPABILITIES] });
  const request = { op: 'spec.render', input: { view: 'doc', spec, envUrl: 'https://contoso.crm.dynamics.com' } };
  const envelope = await make(() => returned).run(request);
  assert.equal(envelope.ok, false);
  assert.deepEqual(envelope, fallbackEnvelope('spec.render'));
  assertNoDiagnostic(envelope, 'a redactor that answers an Error');
  // A redactor that keeps its contract: the rendered markdown and its gaps are kept, as it scrubbed them.
  const kept = await make((text) => text.split('Support Desk').join('[REDACTED]')).run(request);
  assert.equal(kept.ok, true, JSON.stringify(kept.error));
  assert.equal(kept.result.view, 'doc');
  assert.ok(kept.result.markdown.includes('[REDACTED]') && !kept.result.markdown.includes('Support Desk'), 'the scrubbed markdown is kept');
  assert.ok(Array.isArray(kept.result.gaps));
});

test("under 'safe', a plan whose build answers { ok: false } is a refused plan, not a successful answer carrying its payload", async () => {
  const ports = { files: planFiles({ build: () => ({ ok: false, error: PRIVATE }) }), environment: {} };
  const request = { op: 'app.plan', input: { spec: planSpec(), env: 'https://contoso.crm.dynamics.com', workspaceDir: 'w', options: {} } };
  const envelope = await createEngine(ports, { services: SERVICES, profile: 'local', capabilities: [...CAPABILITIES] }).run(request);
  assert.equal(envelope.ok, false);
  assert.equal(envelope.error.code, CODES.PLAN_REFUSED);
  assert.equal(envelope.error.outcome, 'nothing');
  assertNoPrivate(envelope, 'plan refused');
  const full = await createEngine(ports, { services: SERVICES, profile: 'local', capabilities: [...CAPABILITIES], diagnostics: 'full' }).run(request);
  assert.equal(full.ok, true, 'the command line prints the plan answer itself, as before');
  assert.deepEqual(full.result, { ok: false, payload: { ok: false, error: PRIVATE } });
});

test("the SDK's projection is read guarded, and only a code the SDK's own table pins is accepted, with the pinned message", async () => {
  class FakeSdkError extends Error {}
  const pinned = require('../../../../../plugins/model-apps/engine/sdk-safe-codes.json');
  const cases = [
    ['a throwing message getter', () => Object.defineProperty({ code: 'AMBIGUOUS_ARTIFACT' }, 'message', { get() { throw new Error(PRIVATE); } }), 'pinned'],
    // An embedding run reads the projection as it reads what it hands over: a trap that throws is its reading's failure (the fixed
    // envelope), not the generic answer.
    ['a throwing trap', () => new Proxy({}, { get() { throw new Error(PRIVATE); }, getOwnPropertyDescriptor() { throw new Error(PRIVATE); } }), 'fixed'],
    ['an unknown code', () => ({ code: PRIVATE, message: PRIVATE }), 'generic'],
    ['a known code with injected text', () => ({ code: 'AMBIGUOUS_ARTIFACT', message: PRIVATE, statusCode: PRIVATE, unknown: 'yes' }), 'pinned'],
    ['a number as the code', () => ({ code: 7, message: 'x' }), 'generic'],
  ];
  for (const [label, projection, expect] of cases) {
    const sdk = { SdkError: FakeSdkError, toSafeError: () => projection() };
    const envelope = await engineThrowing(new FakeSdkError(PRIVATE), { sdk }).run(offlinePlan);
    assert.equal(envelope.error.code, CODES.OPERATION_FAILED, label);
    assertNoPrivate(envelope, label);
    if (expect === 'fixed') {
      assert.deepEqual(envelope, fallbackEnvelope('app.plan'), label);
    } else if (expect === 'generic') {
      assert.equal(envelope.error.message, "operation 'app.plan' failed; it changed nothing", label);
      assert.equal(envelope.error.details, undefined, label);
    } else {
      assert.equal(envelope.error.message, `operation 'app.plan' failed: ${pinned.AMBIGUOUS_ARTIFACT.message}`, label);
      assert.deepEqual(envelope.error.details, { sdkCode: 'AMBIGUOUS_ARTIFACT' }, label);
    }
  }
});

// Read once: each member of the projection is looked up one time in an embedding run, so a projection whose answer changes between
// two looks is not read as two answers. The command line's runs read it as they always did.
test("an embedding run looks up each member of the SDK's projection once", async () => {
  class FakeSdkError extends Error {}
  const looked = {};
  const projection = new Proxy({ code: 'AMBIGUOUS_ARTIFACT', statusCode: 409, transient: true, recoverable: false }, {
    getOwnPropertyDescriptor(target, key) { looked[key] = (looked[key] || 0) + 1; return Reflect.getOwnPropertyDescriptor(target, key); },
  });
  const envelope = await engineThrowing(new FakeSdkError(PRIVATE), { sdk: { SdkError: FakeSdkError, toSafeError: () => projection } }).run(offlinePlan);
  assert.deepEqual(envelope.error.details, { sdkCode: 'AMBIGUOUS_ARTIFACT', statusCode: 409, transient: true, recoverable: false });
  assert.ok(Object.values(looked).every((count) => count === 1), JSON.stringify(looked));
});

// A plan refused with a list read once: a second look that answers otherwise does not turn the refusal into a success.
test("under 'safe', a refused plan's errors are read once: a list that changes between two looks is still PLAN_REFUSED", async () => {
  const op = require('../../../../../plugins/model-apps/engine/operations/app-plan.js');
  const own = op.run;
  let looks = 0;
  op.run = async () => ({ ok: false, payload: { get errors() { looks += 1; return looks === 1 ? ['refused'] : null; } } });
  try {
    const ports = { files: planFiles({ build: () => ({ ok: true }) }), environment: {} };
    const envelope = await createEngine(ports, { services: SERVICES, profile: 'local', capabilities: [...CAPABILITIES] }).run(offlinePlan);
    assert.deepEqual([envelope.ok, envelope.error && envelope.error.code, looks], [false, CODES.PLAN_REFUSED, 1], JSON.stringify(envelope));
  } finally {
    op.run = own;
  }
});

test("under 'safe', every failure envelope is newly built plain data, whatever the operation's own failure carried", async () => {
  const thrown = leaky();
  for (const make of THROWS.map(([, m]) => m)) {
    const envelope = await engineThrowing(make(), { sdk: SDK }).run(offlinePlan);
    assertRebuilt(envelope, 'thrown');
  }
  assertRebuilt(await engineThrowing(thrown).run({ op: 'nope' }), 'unknown op');
});

// ---------------------------------------------------------------------------------------------------------------------------------
// No caller text anywhere in a safe envelope. One case per kind of answer a safe run can give — every code the projector rebuilds,
// every refusal a rule makes (each aspect of an existing table's), the per-call kind check, each kind of profile refusal and every
// notice — each with a marker in every caller string it can hold. The marker must be absent from the whole serialized envelope and
// from every string reachable from it. The kinds are derived from the engine's own lists, so a new kind without a case fails here.

const { createEngineWithProfile } = require('../../../../../plugins/model-apps/engine/create-with-profile.js');
const { createSafeProjector } = require('../../../../../plugins/model-apps/engine/safe-envelope.js');
const { RULE_CODES, KIND_CODE, NOTICE_MESSAGES, REFUSAL_MESSAGES } = require('../../../../../plugins/model-apps/engine/contract/request-policy.js');
const OPERATIONS = require('../../../../../plugins/model-apps/engine/operations/registry.js').allOperations();
const PROFILES = require('../../../../../plugins/model-apps/engine/profiles/index.js');

const MARK = 'zqmark';
const MARKED_ENV = 'https://zqmark.crm.dynamics.com';
const markedSpec = (over = {}) => ({
  solution: { uniqueName: 'ZqmarkSolution', publisherPrefix: 'zqmark' },
  app: { name: 'zqmark app' },
  entities: [{ schemaName: 'zqmark_task', displayName: 'zqmark', primaryAttribute: { schemaName: 'zqmark_name', displayName: 'zqmark' }, columns: [] }],
  ...over,
});
const existing = (over = {}) => ({ schemaName: 'zqmark_existing', existing: true, primaryAttribute: { schemaName: 'zqmark_name' }, ...over });
const markedPlan = (s, extra = {}) => ({ op: 'app.plan', input: { spec: s, env: MARKED_ENV, workspaceDir: 'zqmark', options: {}, ...extra } });
const planning = (payload = { ok: true, planned: true }) => ({
  files: planFiles({ build: () => payload }), environment: {},
});
const hostingEngine = (ports = planning()) => createEngine(ports, { services: SERVICES, profile: 'hosting', capabilities: [...CAPABILITIES] });
const localEngine = (ports, options = {}) => createEngine(ports, { services: SERVICES, profile: 'local', capabilities: [...CAPABILITIES], ...options });

const MARKED_CASES = {
  'error:UNKNOWN_OPERATION': () => hostingEngine().run({ op: 'zqmark.op', input: { spec: markedSpec() } }),
  'error:OPERATION_NOT_CALLABLE': () => hostingEngine().run({ op: 'app.build', input: { spec: markedSpec(), zqmark: 'zqmark' } }),
  'error:INVALID_INPUT': () => hostingEngine().run({ op: 'spec.validate', input: { spec: markedSpec(), zqmark: 'zqmark' } }),
  // Verification judges the spec in the engine, so its refusal is of a marked spec it finds invalid (a column of a marked type),
  // with a judged warning beside it (an AutoNumber column with no format). Crafted Error objects in a list are the plan's case below.
  'error:SPEC_INVALID': () => localEngine({
    files: {}, environment: untouchedVerifyEnvironment(assert.fail),
  }).run({ op: 'app.verify', input: { spec: markedSpec({ entities: [{ ...markedSpec().entities[0], columns: [
    { schemaName: 'zqmark_bad', displayName: 'zqmark', type: 'zqmark' }, { schemaName: 'zqmark_ref', displayName: 'zqmark', type: 'AutoNumber' },
  ] }] }), env: MARKED_ENV, specPath: 'zqmark', workspaceDir: 'zqmark' } }),
  'error:PLAN_REFUSED': () => localEngine(planning({ ok: false, errors: ['zqmark', { message: 'zqmark' }, 'entities[0] zqmark', new Error('zqmark')] })).run(markedPlan(markedSpec())),
  // The registered hosting profile, whose app.plan cell is 'later'.
  'error:NOT_ENABLED_IN_PROFILE:operation': () => createEngineWithProfile(planning(), PROFILES.hosting, { capabilities: [...CAPABILITIES] }).run(markedPlan(markedSpec())),
  'error:NOT_ENABLED_IN_PROFILE:variant': () => hostingEngine().run(markedPlan(markedSpec(), { changedOnly: true })),
  'error:NOT_ENABLED_IN_PROFILE:feature': () => hostingEngine().run(markedPlan(markedSpec({ pages: [{ key: 'zqmark', name: 'zqmark' }] }))),
  'error:FEATURE_DISABLED': () => localEngine(planning()).run(markedPlan(markedSpec({ forms: [{ entity: 'zqmark_task', name: 'zqmark', reconcile: 'declared' }] }))),
  'error:CAPABILITY_UNAVAILABLE': () => createEngine(planning(), { services: SERVICES, profile: 'local', capabilities: [] }).run(markedPlan(markedSpec())),
  'error:SERVICE_UNAVAILABLE': () => createEngine({}, { profile: 'hosting' }).run({ op: 'spec.validate', input: { spec: markedSpec(), profile: 'deploy' } }),
  'error:IDENTITY_CHANGED': () => localEngine({
    files: {},
    environment: memoryVerifyEnvironment({ openClient: (env, auth) => { auth.tokens.get(env); return {}; } }),
    tokens: { identity: () => 'zqmark-maker', read: () => ({ token: 'zqmark-token-0123456789abcdef', expiresOn: null, identity: 'zqmark-other' }), now: () => 0 },
  }).run({ op: 'app.verify', input: { spec: markedSpec(), env: MARKED_ENV, specPath: 'zqmark', workspaceDir: 'zqmark' } }),
  'error:NOT_PLAIN_DATA': () => localEngine(planning(Object.assign(new Map([['zqmark', 'zqmark']]), { ok: true }))).run(markedPlan(markedSpec())),
  'error:OPERATION_FAILED': () => localEngine({ files: planFiles({ fail: new Error(`zqmark ${MARKED_ENV}`) }), environment: {} })
    .run(markedPlan(markedSpec()), { onWarning: () => {} }),
  [`refusal:${RULE_CODES.solutionRequired}`]: () => hostingEngine().run(markedPlan(markedSpec({ solution: { publisherPrefix: 'zqmark', friendlyName: 'zqmark' } }))),
  [`refusal:${RULE_CODES.existingTableUnchanged}:ai-summary`]: () => hostingEngine().run(
    markedPlan(markedSpec({ entities: [existing({ columns: [{ schemaName: 'zqmark_notes' }] })], ai: { summaries: { tables: { zqmark_existing: { enabled: true } } } } }))),
  [`refusal:${RULE_CODES.existingTableUnchanged}:icon`]: () => hostingEngine().run(markedPlan(markedSpec({ entities: [existing({ icon: 'zqmark.svg' })] }))),
  [`refusal:${RULE_CODES.existingTableUnchanged}:default-views`]: () => hostingEngine().run(markedPlan(markedSpec({ entities: [existing({ enrichDefaultViews: true })] }))),
  [`refusal:${RULE_CODES.existingTableUnchanged}:column-visualization`]: () => hostingEngine().run(
    markedPlan(markedSpec({ entities: [existing({ columns: [{ schemaName: 'zqmark_score', visualization: 'zqmark' }] })] }))),
  [`refusal:${RULE_CODES.inlineContent}`]: () => hostingEngine().run(markedPlan(markedSpec({ webResources: [{ name: 'zqmark_/zqmark.js', contentPath: 'zqmark.js' }] }))),
  [`refusal:${RULE_CODES.sampleDataKeyed}`]: () => hostingEngine().run(markedPlan(markedSpec({ sampleData: { zqmark_task: [{ zqmark_notes: 'zqmark' }] } }))),
  [`refusal:${RULE_CODES.sampleDataBounded}`]: () => hostingEngine().run(
    markedPlan(markedSpec({ sampleData: { zqmark_task: Array.from({ length: 201 }, (_, i) => ({ zqmark_name: `zqmark ${i}` })) } }))),
  [`refusal:${RULE_CODES.noAssignment}`]: () => hostingEngine().run(markedPlan(markedSpec({ personas: [{ name: 'zqmark', assignTo: { teams: ['zqmark'], users: ['zqmark'] } }] }))),
  [`refusal:${RULE_CODES.chartMeasurePrimaryCount}`]: () => hostingEngine().run(markedPlan(markedSpec({ charts: [{ entity: 'zqmark_task', name: 'zqmark', measure: 'zqmark' }] }))),
  [`refusal:${KIND_CODE}`]: () => hostingEngine().run(markedPlan(markedSpec({ views: [{ entity: 'zqmark_task', name: 'zqmark' }] })), { enabledKinds: ['entities'] }),
  'notice:TEARDOWN_LEAVES_ROWS': () => hostingEngine().run(markedPlan(markedSpec({ entities: [existing()], sampleData: { zqmark_existing: [{ zqmark_name: 'zqmark' }] } }))),
};

// What each case must have produced, so a case that drifts into another kind of answer fails rather than pass vacuously.
function kindsOf(envelope) {
  const kinds = [];
  const { error } = envelope;
  if (error) {
    if (error.code === CODES.POLICY_REFUSED) {
      for (const r of error.details.refusals) kinds.push(r.details.aspect ? `refusal:${r.code}:${r.details.aspect}` : `refusal:${r.code}`);
    } else if (error.code === CODES.NOT_ENABLED_IN_PROFILE) {
      kinds.push(`error:${error.code}:${['feature', 'variant'].find((k) => error.details[k] !== undefined) || 'operation'}`);
    } else {
      kinds.push(`error:${error.code}`);
    }
  }
  for (const n of envelope.policyNotices || []) kinds.push(`notice:${n.code}`);
  return kinds;
}

test('no caller text anywhere in a safe envelope: every kind of answer, its refusals, details, notices and warnings', async () => {
  const projector = createSafeProjector({ profile: PROFILES.hosting, capabilities: [...CAPABILITIES], services: require('../../../../../plugins/model-apps/engine/services.js').SERVICES, operations: OPERATIONS });
  const derived = [
    ...projector.codes.filter((c) => c !== CODES.POLICY_REFUSED && c !== CODES.NOT_ENABLED_IN_PROFILE).map((c) => `error:${c}`),
    ...['operation', 'variant', 'feature'].map((k) => `error:${CODES.NOT_ENABLED_IN_PROFILE}:${k}`),
    ...Object.values(RULE_CODES).flatMap((code) => (typeof REFUSAL_MESSAGES[code] === 'string' ? [`refusal:${code}`]
      : Object.keys(REFUSAL_MESSAGES[code]).map((aspect) => `refusal:${code}:${aspect}`))),
    `refusal:${KIND_CODE}`,
    ...Object.keys(NOTICE_MESSAGES).map((code) => `notice:${code}`),
  ];
  assert.deepEqual(Object.keys(MARKED_CASES).sort(), [...new Set(derived)].sort(), 'a case for every kind, and no case for a kind that does not exist');
  for (const [kind, make] of Object.entries(MARKED_CASES)) {
    const envelope = await make();
    assert.ok(kindsOf(envelope).includes(kind), `${kind}: the case produced ${JSON.stringify(kindsOf(envelope))} (${JSON.stringify(envelope.error)})`);
    const strings = [JSON.stringify(envelope), ...reachable(envelope)];
    const leaked = strings.find((s) => s.toLowerCase().includes(MARK));
    assert.equal(leaked, undefined, `${kind}: caller text in the envelope: ${JSON.stringify(envelope)}`);
    assertRebuilt(envelope, kind);
  }
});

test('a finding count is the real number of findings, however many there are, and only the first ones are shown', async () => {
  const { MAX_FINDINGS } = require('../../../../../plugins/model-apps/engine/safe-envelope.js');
  for (const total of [MAX_FINDINGS + 1, 12345]) {
    const errors = new Array(total).fill('entities[0]: bad');
    // spec.validate judges the spec in the engine, so its many findings come from a spec with many faulty tables; the count is
    // the length of the validator's own list, which the command line's 'full' answer hands back.
    const spec = { entities: Array.from({ length: Math.ceil(total / 2) }, () => ({})) };
    const validated = await createEngine({}, { services: SERVICES, profile: 'hosting' }).run({ op: 'spec.validate', input: { spec } });
    assert.equal(validated.ok, true, JSON.stringify(validated.error));
    const full = await createEngine({}, { services: SERVICES, profile: 'local', diagnostics: 'full' }).run({ op: 'spec.validate', input: { spec } });
    assert.ok(full.result.errors.length > MAX_FINDINGS);
    assert.equal(validated.result.errors.count, full.result.errors.length);
    assert.equal(validated.result.errors.findings.length, MAX_FINDINGS);
    assert.equal(validated.result.errors.truncated, true);
    // app.verify judges the spec in the engine too, so it refuses the same spec; its count is the length of its validator's own list.
    const verifyPorts = { environment: untouchedVerifyEnvironment(assert.fail), files: {} };
    const verifyRequest = { op: 'app.verify', input: { spec, env: 'https://contoso.crm.dynamics.com', specPath: 'app-spec.json', workspaceDir: 'w' } };
    const verified = await createEngine(verifyPorts, { services: SERVICES, profile: 'local', capabilities: ['environment', 'files'] }).run(verifyRequest);
    const fullVerified = await createEngine(verifyPorts, { services: SERVICES, profile: 'local', capabilities: ['environment', 'files'], diagnostics: 'full' }).run(verifyRequest);
    assert.equal(verified.error.code, CODES.SPEC_INVALID);
    assert.ok(fullVerified.error.details.errors.length > MAX_FINDINGS);
    assert.equal(verified.error.details.count, fullVerified.error.details.errors.length);
    assert.equal(verified.error.details.findings.length, MAX_FINDINGS);
    assert.match(verified.error.message, new RegExp(`\\(${fullVerified.error.details.errors.length} findings\\)`));
    // A list handed in through a port — app.plan's build phases, the one left — is counted from its own length, to the exact number.
    const planned = await createEngine({ files: planFiles({ build: () => ({ ok: false, errors }) }) }, { services: SERVICES, profile: 'local', capabilities: ['files'] })
      .run({ op: 'app.plan', input: { spec: planSpec(), env: 'https://contoso.crm.dynamics.com', workspaceDir: 'w', options: { livePlan: false } } });
    assert.equal(planned.error.code, CODES.PLAN_REFUSED);
    assert.equal(planned.error.details.count, total);
    assert.equal(planned.error.details.findings.length, MAX_FINDINGS);
    assert.match(planned.error.message, new RegExp(`\\(${total} findings\\)`));
  }
});
