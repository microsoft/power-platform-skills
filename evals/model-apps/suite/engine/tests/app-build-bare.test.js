'use strict'; // @test area=engine-core layer=unit kind=behaviour
// app.build runs where there is no Node: the engine loaded into a bare V8 context (helpers/bare-vm.js — no `process`, `Buffer`,
// `URL`, timers or Node built-ins) applies over memory ports exactly as the same engine loaded by Node does — an apply, an apply
// again, a changed-only apply of the unchanged spec (a no-op) and of a changed one (the build): the same envelopes, the same progress
// text and the same calls to the ports, in the same order. A mutant of the apply that reaches a Node global fails the proof.
//
// What this proves stops at the ports: the build itself (`environment.buildModelApp`) and the construction it runs over
// (`environment.make`) are the host's, answered in memory here (helpers/apply-files.js).
//
// Every module the apply moved into the engine (MOVED) is loaded in the bare realm, not only those an apply over memory ports reaches,
// and a Node global planted in any one of them fails the proof.

const test = require('node:test');
const assert = require('node:assert/strict');
const { loadBare } = require('./helpers/bare-vm.js');
const { SERVICES } = require('./helpers/node-url-facts.js');
const { planSpec } = require('./helpers/plan-files.js');
const { applyPorts } = require('./helpers/apply-files.js');
const nodeEngine = require('../../../../../plugins/model-apps/engine/index.js');

const ENV = 'https://contoso.crm.dynamics.com';
const asData = (abs, source) => (abs.endsWith('.json') ? `module.exports = ${source};` : source);

const request = (spec, extra) => ({ op: 'app.build', input: { spec, env: ENV, workspaceDir: 'w', options: { apply: true, nonInteractive: true }, ...extra } });

// One workspace, four runs in a row: each run's envelope, then the text and the calls of all of them.
async function applyOn(createEngine) {
  const workspace = new Map();
  const ports = applyPorts({ workspace });
  const engine = createEngine({ files: ports.files, environment: ports.environment }, { profile: 'local', capabilities: ['files', 'environment'], services: SERVICES, diagnostics: 'full' });
  const spec = planSpec();
  const changed = { ...spec, description: 'Tracks tasks' };
  const envelopes = [];
  for (const [s, extra] of [[spec, {}], [spec, {}], [spec, { changedOnly: true }], [changed, { changedOnly: true }]]) {
    envelopes.push(JSON.parse(JSON.stringify(await engine.run(request(s, extra)))));
  }
  return { envelopes, text: ports.text.join(''), trace: JSON.parse(JSON.stringify(ports.trace)) };
}

test('app.build in a bare V8 context applies as it does on Node: the same envelopes, progress text and port calls', async () => {
  const bare = loadBare({ index: 'index.js' }, { transform: asData }).exports.index;
  const onNode = await applyOn(nodeEngine.createEngine);
  for (const e of onNode.envelopes) assert.equal(e.ok, true, JSON.stringify(e.error));
  assert.deepEqual(onNode.envelopes.map((e) => e.result.payload.changedOnly && e.result.payload.changedOnly.decision), [undefined, undefined, 'noop', 'full']);
  assert.equal(onNode.trace.filter(([name]) => name === 'environment.buildModelApp').length, 3);
  assert.equal(onNode.trace.filter(([name]) => name === 'files.appLease.release').length, 4);
  assert.match(onNode.text, /live progress: read "w\/build-status\.json"/);
  const there = await applyOn(bare.createEngine);
  assert.deepEqual(there, onNode);
});

// The apply's engine modules (engine/build): the run, its body and every part a host composes it from.
const MOVED = ['apply-body', 'apply-preflight', 'apply-approvals', 'apply-root', 'apply-root-leases', 'apply-create-drivers', 'apply-protected-hookup', 'apply-deps', 'apply-lease-ports', 'changed-only/flow', 'apply-run'];
const movedEntries = () => ({ index: 'index.js', ...Object.fromEntries(MOVED.map((m) => [m, `build/${m}.js`])) });
const isModule = (abs, m) => abs.split(/[\\/]/).join('/').endsWith(`/engine/build/${m}.js`);

test('every module the apply moved into the engine loads in a bare V8 context, and exports there what it exports on Node', () => {
  const { exports } = loadBare(movedEntries(), { transform: asData });
  for (const m of MOVED) {
    const onNode = require(`../../../../../plugins/model-apps/engine/build/${m}.js`);
    assert.deepEqual(Object.keys(exports[m]), Object.keys(onNode), m);
    assert.deepEqual(Object.keys(exports[m]).map((k) => typeof exports[m][k]), Object.keys(onNode).map((k) => typeof onNode[k]), m);
  }
});

test('a Node global planted in any moved apply module fails the bare proof', () => {
  for (const m of MOVED) {
    const plant = (abs, source) => (isModule(abs, m) ? source.replace("'use strict';", "'use strict'; void process.env;") : asData(abs, source));
    assert.throws(() => loadBare(movedEntries(), { transform: plant }), /process is not defined/, m);
  }
});

// A halt, a refusal and a lease another apply holds: each answered in a bare V8 context exactly as on Node.
async function pathsOn(createEngine) {
  const runs = {};
  const halt = Object.assign(new Error('the build halted at forms'), { code: 'BUILD_HALTED', halt: { step: 'forms' } });
  const cases = {
    halt: { build: () => { throw halt; } },
    refusal: { environment: { preflightAuth: async () => ({ ok: false, error: 'sign in as the maker of this environment' }) } },
    leaseHeld: { workspace: new Map([['lease', 'another apply']]) },
  };
  for (const [name, { build, environment = {}, workspace }] of Object.entries(cases)) {
    const ports = applyPorts({ ...(build ? { build } : {}), ...(workspace ? { workspace } : {}) });
    Object.assign(ports.environment, environment);
    const engine = createEngine({ files: ports.files, environment: ports.environment }, { profile: 'local', capabilities: ['files', 'environment'], services: SERVICES, diagnostics: 'full' });
    const envelope = JSON.parse(JSON.stringify(await engine.run(request(planSpec()))));
    runs[name] = { envelope, text: ports.text.join(''), trace: JSON.parse(JSON.stringify(ports.trace)) };
  }
  return runs;
}

test('app.build in a bare V8 context halts, refuses and finds the lease held as it does on Node', async () => {
  const bare = loadBare(movedEntries(), { transform: asData }).exports.index;
  const onNode = await pathsOn(nodeEngine.createEngine);
  assert.equal(onNode.halt.envelope.ok, false);
  assert.match(JSON.stringify(onNode.halt.envelope.error), /the build halted at forms/);
  assert.ok(onNode.halt.trace.some(([n]) => n === 'files.appLease.release'), 'a halt lets the lease go');
  assert.deepEqual(onNode.refusal.envelope.result, { ok: false, payload: { ok: false, error: 'sign in as the maker of this environment' } });
  assert.ok(!onNode.refusal.trace.some(([n]) => n === 'environment.make'), 'a refused sign-in makes nothing');
  assert.equal(onNode.leaseHeld.envelope.ok, false);
  assert.match(JSON.stringify(onNode.leaseHeld.envelope.error), /build-locked/);
  assert.deepEqual(onNode.leaseHeld.trace.map(([n]) => n), ['files.appLease'], 'a held lease is refused before anything else');
  assert.deepEqual(await pathsOn(bare.createEngine), onNode);
});

test('app.build in a bare V8 context: an apply that reaches a Node global fails the proof', async () => {
  const mutant = loadBare({ index: 'index.js' }, {
    transform: (abs, source) => (/[\\/]build[\\/]apply-run\.js$/.test(abs)
      ? source.replace('async function runApplyCommand(input, ports) {', 'async function runApplyCommand(input, ports) {\n  void process.env;')
      : asData(abs, source)),
  }).exports.index;
  const onNode = await applyOn(nodeEngine.createEngine);
  const there = await applyOn(mutant.createEngine);
  assert.equal(there.envelopes[0].ok, false);
  assert.match(JSON.stringify(there.envelopes[0].error), /process is not defined/);
  assert.notDeepEqual(there, onNode);
});

// What an apply refuses before it takes the lease or checks the sign-in: a spec it cannot name the app of, and the plan's options a
// build never runs with. Each is INVALID_INPUT with nothing done; the ports record that neither the lease nor the sign-in was reached.
async function refusedBeforeLease(spec, options, top = {}) {
  const ports = applyPorts();
  const engine = nodeEngine.createEngine({ files: ports.files, environment: ports.environment }, { profile: 'local', capabilities: ['files', 'environment'], services: SERVICES });
  const envelope = await engine.run({ op: 'app.build', input: { spec, env: ENV, workspaceDir: 'w', ...top, options } });
  return { envelope, reached: ports.trace.map(([name]) => name) };
}

test('app.build refuses a spec it cannot name the app of before the lease: INVALID_INPUT, nothing done, never a raw TypeError', async () => {
  const { solution, app } = planSpec();
  for (const spec of [{}, null, [], { solution }, { app }, { app: 'x', solution }, { app, solution: null }]) {
    const { envelope, reached } = await refusedBeforeLease(spec, { apply: true });
    assert.equal(envelope.ok, false, JSON.stringify(spec));
    assert.equal(envelope.error.code, 'INVALID_INPUT', `${JSON.stringify(spec)}: ${JSON.stringify(envelope.error)}`);
    assert.equal(envelope.error.outcome, 'nothing');
    assert.deepEqual(reached, [], JSON.stringify(spec));
  }
});

// Every member of app.build's options (app.plan's PLAN_OPTIONS: app.build's list is the same names), each with values an apply admits
// and values it refuses. The plan-only members — livePlan (a dry run's choice to read the environment) and previewPush (a dry run's push
// preview) — are refused in ANY value; the structural profile is refused; a value of the wrong type is refused. A refusal is
// INVALID_INPUT with nothing done and no port reached; an admitted value reaches the lease and the sign-in check.
const OPTION_VALUES = {
  apply: { admit: [true], refuse: [false, 'yes'] },
  sampleData: { admit: [true, false], refuse: ['yes'] },
  publish: { admit: [true, false], refuse: [1] },
  livePlan: { admit: [], refuse: [true, false, 'yes'] },
  verify: { admit: [true, false], refuse: [null] },
  allowDestructive: { admit: [true, false], refuse: ['yes'] },
  nonInteractive: { admit: [true, false], refuse: [0] },
  previewPush: { admit: [], refuse: [true, false, 'yes'] },
  phases: { admit: [null, ['solution', 'data-model']], refuse: ['solution', [1]] },
  profile: { admit: ['plan', 'deploy'], refuse: ['structural', 'strict'] },
  languageCode: { admit: [1033, '1033'], refuse: [true] },
  appDir: { admit: ['app'], refuse: [1] },
  env: { admit: [ENV], refuse: [1] },
  workspaceDir: { admit: ['w'], refuse: [null] },
  authorizedDestructive: { admit: [[], ['contoso_task']], refuse: ['contoso_task'] },
  authorizedAdoption: { admit: [[], ['contoso_task']], refuse: [[1]] },
  authorizedOverwrite: { admit: [[], ['contoso_task']], refuse: [{}] },
  authorizedWebResourceAdoption: { admit: [[], ['contoso_/x.js']], refuse: [true] },
  authorizedWebResourceOverwrite: { admit: [[], ['contoso_/x.js']], refuse: [true] },
  publicationRisk: { admit: [[], ['forms']], refuse: ['forms'] },
  configurationApprovals: { admit: [[], ['k']], refuse: ['k'] },
  configurationRetirements: { admit: [[], ['k']], refuse: ['k'] },
  // A grant token must approve a grant the spec declares; this spec declares none, so a well-formed one is refused as a stale approval.
  authorizedRoleGrants: { admit: [[]], refuse: ['grant:role:p@root/contact/read=user', ['grant:role:p@root/contact/read=user']] },
  commandStateApprovals: { admit: [{ rows: [], tables: [] }, { rows: ['r'], tables: ['t'] }], refuse: [{ rows: [] }, { rows: [], tables: [], x: [] }] },
  configurationBindings: {
    admit: [{ environmentVariables: [], connectionReferences: [], errors: [] }, { environmentVariables: [['contoso_v', { value: 'a' }]], connectionReferences: [['contoso_c', { connectionId: null }]], errors: [] }],
    refuse: [{}, { environmentVariables: [], connectionReferences: [] }],
  },
};

test('app.build admits or refuses every member of its options at admission: the plan-only ones in any value, with no port reached', async () => {
  const { PLAN_OPTIONS } = require('../../../../../plugins/model-apps/engine/operations/app-plan.js');
  assert.deepEqual(Object.keys(OPTION_VALUES).sort(), Object.keys(PLAN_OPTIONS).sort(), 'the table covers every member of the options');
  for (const [name, { admit, refuse }] of Object.entries(OPTION_VALUES)) {
    for (const value of refuse) {
      const options = name === 'apply' ? { apply: value } : { apply: true, [name]: value };
      const { envelope, reached } = await refusedBeforeLease(planSpec(), options);
      const label = JSON.stringify(options);
      assert.equal(envelope.error && envelope.error.code, 'INVALID_INPUT', `${label}: ${JSON.stringify(envelope.error)}`);
      assert.equal(envelope.error.outcome, 'nothing', label);
      assert.deepEqual(reached, [], `${label}: neither the lease nor the sign-in check is reached`);
    }
    for (const value of admit) {
      const options = name === 'apply' ? { apply: value } : { apply: true, [name]: value };
      // An explicit language in the options is the request's own, repeated (as the env and the workspace above are).
      const { envelope, reached } = await refusedBeforeLease(planSpec(), options, name === 'languageCode' ? { languageCode: value } : {});
      const label = JSON.stringify(options);
      assert.notEqual(envelope.error && envelope.error.code, 'INVALID_INPUT', `${label}: ${JSON.stringify(envelope.error)}`);
      assert.deepEqual(reached.slice(0, 1), ['files.appLease'], label);
      assert.ok(reached.includes('environment.preflightAuth'), label);
    }
  }
  // Not a member, and the member an apply cannot go without.
  for (const options of [{ apply: true, buildLease: {} }, {}]) {
    const { envelope, reached } = await refusedBeforeLease(planSpec(), options);
    assert.equal(envelope.error && envelope.error.code, 'INVALID_INPUT', JSON.stringify(options));
    assert.deepEqual(reached, [], JSON.stringify(options));
  }
});

// The request's own environment, workspace and language are the apply's: a caller that names them only at the top level (the documented
// shape) gets a build whose options carry them, so the lease and the body see one workspace; options that name a different value are
// refused before the lease and before any port, and options that repeat the same value are admitted.
test('app.build hands the request\'s env, workspaceDir and languageCode to the apply, and refuses options that name others', async () => {
  const seen = [];
  const ports = applyPorts({ build: (spec, opts) => { seen.push({ env: opts.env, workspaceDir: opts.workspaceDir, languageCode: opts.languageCode }); return { ok: true, applied: true, errors: [], warnings: [] }; } });
  const engine = nodeEngine.createEngine({ files: ports.files, environment: ports.environment }, { profile: 'local', capabilities: ['files', 'environment'], services: SERVICES });
  const envelope = await engine.run({ op: 'app.build', input: { spec: planSpec(), env: ENV, workspaceDir: 'bespoke', languageCode: 1036, options: { apply: true } } });
  assert.equal(envelope.ok, true, JSON.stringify(envelope.error));
  assert.deepEqual(seen, [{ env: ENV, workspaceDir: 'bespoke', languageCode: 1036 }]);
  assert.deepEqual(ports.trace.find(([name]) => name === 'files.appLease').slice(0, 2), ['files.appLease', 'bespoke']);

  const top = { env: ENV, workspaceDir: 'w', languageCode: 1033 };
  for (const [name, other] of [['env', 'https://fabrikam.crm.dynamics.com'], ['workspaceDir', 'elsewhere'], ['languageCode', 1036]]) {
    const { envelope: refused, reached } = await refusedBeforeLease(planSpec(), { apply: true, [name]: other }, top);
    assert.equal(refused.error && refused.error.code, 'INVALID_INPUT', `${name}: ${JSON.stringify(refused.error)}`);
    assert.equal(refused.error.outcome, 'nothing', name);
    assert.deepEqual(reached, [], `${name}: neither the lease nor any other port is reached`);
    const { envelope: same, reached: went } = await refusedBeforeLease(planSpec(), { apply: true, [name]: top[name] }, top);
    assert.equal(same.ok, true, `${name}: ${JSON.stringify(same.error)}`);
    assert.deepEqual(went.slice(0, 1), ['files.appLease'], name);
  }
  // An explicit language only in the options has no request value to equal.
  const { envelope: alone } = await refusedBeforeLease(planSpec(), { apply: true, languageCode: 1033 });
  assert.equal(alone.error && alone.error.code, 'INVALID_INPUT', JSON.stringify(alone.error));
});

// A request member whose command-line flag requires a value (--env, --workspace, --language-code, --acknowledge-quarantined-configuration)
// given explicitly empty or blank is refused at admission, as the command refuses `--<flag> ''`: INVALID_INPUT with nothing done, no
// token read and no port reached. Left out keeps its meaning (the default workspace, no acknowledgment), and a real value is admitted.
test('app.build refuses an empty or blank value where the command line requires one, before any token, lease or port', async () => {
  const run = async (top) => {
    const ports = applyPorts();
    const tokenCalls = [];
    const tokens = { identity: () => { tokenCalls.push('identity'); return 'maker'; }, read: () => { tokenCalls.push('read'); return { token: 'inert-token-0123456789abcdef', expiresOn: null, identity: 'maker' }; }, now: () => 0 };
    const engine = nodeEngine.createEngine({ files: ports.files, environment: ports.environment, tokens, redact: (text) => text }, { profile: 'local', capabilities: ['files', 'environment'], services: SERVICES });
    const envelope = await engine.run({ op: 'app.build', input: { spec: planSpec(), env: ENV, workspaceDir: 'w', options: { apply: true }, ...top } });
    return { envelope, reached: [...tokenCalls, ...ports.trace.map(([name]) => name)] };
  };
  for (const name of ['env', 'workspaceDir', 'languageCode', 'acknowledgeQuarantined']) {
    for (const value of ['', '   ']) {
      const { envelope, reached } = await run({ [name]: value });
      const label = `${name}: ${JSON.stringify(value)}`;
      assert.equal(envelope.error && envelope.error.code, 'INVALID_INPUT', `${label}: ${JSON.stringify(envelope.error)}`);
      assert.equal(envelope.error.outcome, 'nothing', label);
      assert.ok(envelope.error.details.findings.some((f) => f.path.join('.') === name && f.code === 'required'), `${label}: ${JSON.stringify(envelope.error)}`);
      assert.deepEqual(reached, [], `${label}: no token, lease or port`);
    }
  }
  for (const top of [{}, { acknowledgeQuarantined: 'q1' }, { languageCode: '1033' }]) {
    const { envelope, reached } = await run(top);
    assert.notEqual(envelope.error && envelope.error.code, 'INVALID_INPUT', `${JSON.stringify(top)}: ${JSON.stringify(envelope.error)}`);
    assert.ok(reached.includes('files.appLease'), JSON.stringify(top));
  }
});

// A spec that names page or web resource source files needs the folder they are read from: the command line reads them beside --spec,
// a request carries the spec with no folder, so one without options.appDir is refused at admission (the refusal names appDir) rather
// than finding them missing after the apply has changed the environment. A spec with only inline content, or the same spec with an
// appDir, is admitted.
test('app.build refuses a spec naming source files without options.appDir, before the lease, and names appDir', async () => {
  const withSources = [
    { ...planSpec(), pages: [{ name: 'home', source: { kind: 'tsx', codeFile: 'src/Home.tsx' } }] },
    { ...planSpec(), pages: [{ name: 'home', codeFile: 'src/Home.tsx' }] },
    { ...planSpec(), webResources: [{ name: 'contoso_/x.js', contentPath: 'web/x.js' }] },
  ];
  for (const spec of withSources) {
    const { envelope, reached } = await refusedBeforeLease(spec, { apply: true });
    const label = JSON.stringify(spec.pages || spec.webResources);
    assert.equal(envelope.error && envelope.error.code, 'INVALID_INPUT', `${label}: ${JSON.stringify(envelope.error)}`);
    assert.equal(envelope.error.outcome, 'nothing', label);
    assert.ok(envelope.error.details.findings.some((f) => f.path.join('.') === 'options.appDir' && f.code === 'required'), label);
    assert.match(envelope.error.message, /options\/appDir/, label);
    assert.deepEqual(reached, [], label);
    const { envelope: admitted, reached: went } = await refusedBeforeLease(spec, { apply: true, appDir: 'app' });
    assert.notEqual(admitted.error && admitted.error.code, 'INVALID_INPUT', `${label}: ${JSON.stringify(admitted.error)}`);
    assert.deepEqual(went.slice(0, 1), ['files.appLease'], label);
  }
  const inline = { ...planSpec(), webResources: [{ name: 'contoso_/x.js', contentPath: 'web/x.js', content: 'x' }] };
  const { envelope, reached } = await refusedBeforeLease(inline, { apply: true });
  assert.notEqual(envelope.error && envelope.error.code, 'INVALID_INPUT', JSON.stringify(envelope.error));
  assert.deepEqual(reached.slice(0, 1), ['files.appLease']);
});

// A direct apply with no phases selected runs the command line's default list (the one stagePhasesOrResolve answers with no selector),
// so its journal and status file record the phases the command's would; a list the caller selected is kept as given.
test('app.build without options.phases hands the apply the command line\'s default phase list', async () => {
  const { stagePhasesOrResolve } = require('../../../../../plugins/model-apps/engine/support/stages.js');
  for (const [options, want] of [[{ apply: true }, stagePhasesOrResolve({})], [{ apply: true, phases: null }, stagePhasesOrResolve({})], [{ apply: true, phases: ['solution'] }, ['solution']]]) {
    const seen = [];
    const ports = applyPorts({ build: (spec, opts) => { seen.push(opts.phases); return { ok: true, applied: true, errors: [], warnings: [] }; } });
    const engine = nodeEngine.createEngine({ files: ports.files, environment: ports.environment }, { profile: 'local', capabilities: ['files', 'environment'], services: SERVICES });
    const envelope = await engine.run({ op: 'app.build', input: { spec: planSpec(), env: ENV, workspaceDir: 'w', options } });
    assert.equal(envelope.ok, true, JSON.stringify(envelope.error));
    assert.deepEqual(seen, [want], JSON.stringify(options));
  }
  assert.ok(stagePhasesOrResolve({}).length > 1);
});

test('app.build hands its lease a warning writer: a stale lock taken over is a report line of the run', async () => {
  const workspace = new Map([['staleLease', true]]);
  const ports = applyPorts({ workspace });
  const engine = nodeEngine.createEngine({ files: ports.files, environment: ports.environment }, { profile: 'local', capabilities: ['files', 'environment'], services: SERVICES });
  const envelope = await engine.run(request(planSpec()));
  assert.equal(envelope.ok, true, JSON.stringify(envelope.error));
  assert.match(ports.text.join(''), /^⚠ took over a stale build lock of \S+\n/m);
});
test('a refusal of the app\'s lease, before the apply runs, answers outcome \'nothing\': in its own words under full diagnostics, naming only the operation under safe ones', async () => {
  const refusal = Object.assign(new Error('the build journal at /work/w/build-log.jsonl has a second hard link'), { code: 'build-workspace-unsafe' });
  for (const diagnostics of ['full', 'safe']) {
    const ports = applyPorts({ workspace: new Map() });
    const files = { ...ports.files, appLease: () => { throw refusal; } };
    const engine = nodeEngine.createEngine({ files, environment: ports.environment }, { profile: 'local', capabilities: ['files', 'environment'], services: SERVICES, diagnostics });
    const envelope = await engine.run(request(planSpec()));
    assert.equal(envelope.ok, false, diagnostics);
    assert.equal(envelope.error.code, 'OPERATION_FAILED', diagnostics);
    assert.equal(envelope.error.outcome, 'nothing', diagnostics);
    assert.equal(envelope.error.message, diagnostics === 'full' ? refusal.message : 'operation \'app.build\' failed; it changed nothing');
    assert.equal(ports.trace.filter(([name]) => name === 'environment.buildModelApp').length, 0, diagnostics);
  }
});
