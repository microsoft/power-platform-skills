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
const nodeEngine = require('../index.js');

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
    const onNode = require(`../build/${m}.js`);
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
async function refusedBeforeLease(spec, options) {
  const ports = applyPorts();
  const engine = nodeEngine.createEngine({ files: ports.files, environment: ports.environment }, { profile: 'local', capabilities: ['files', 'environment'], services: SERVICES });
  const envelope = await engine.run({ op: 'app.build', input: { spec, env: ENV, workspaceDir: 'w', options } });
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

test('app.build refuses the plan options an apply never runs with at admission: the structural profile and a push preview', async () => {
  for (const options of [{ apply: true, profile: 'structural' }, { apply: true, previewPush: true }, { apply: true, livePlan: false, previewPush: true }]) {
    const { envelope, reached } = await refusedBeforeLease(planSpec(), options);
    assert.equal(envelope.error && envelope.error.code, 'INVALID_INPUT', JSON.stringify(options));
    assert.equal(envelope.error.outcome, 'nothing');
    assert.deepEqual(reached, [], `${JSON.stringify(options)}: neither the lease nor the sign-in check is reached`);
  }
  // What the command line accepts beside --apply is admitted: --no-live-plan, a plan or deploy profile, previewPush false.
  for (const options of [{ apply: true, livePlan: false }, { apply: true, profile: 'deploy' }, { apply: true, profile: 'plan', previewPush: false }]) {
    const { envelope, reached } = await refusedBeforeLease(planSpec(), options);
    assert.equal(envelope.ok, true, `${JSON.stringify(options)}: ${JSON.stringify(envelope.error)}`);
    assert.ok(reached.includes('environment.preflightAuth'));
  }
});

test('app.build hands its lease a warning writer: a stale lock taken over is a report line of the run', async () => {
  const workspace = new Map([['staleLease', true]]);
  const ports = applyPorts({ workspace });
  const engine = nodeEngine.createEngine({ files: ports.files, environment: ports.environment }, { profile: 'local', capabilities: ['files', 'environment'], services: SERVICES });
  const envelope = await engine.run(request(planSpec()));
  assert.equal(envelope.ok, true, JSON.stringify(envelope.error));
  assert.match(ports.text.join(''), /^⚠ took over a stale build lock of \S+\n/m);
});