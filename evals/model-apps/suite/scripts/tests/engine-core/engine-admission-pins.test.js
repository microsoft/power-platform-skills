'use strict'; // @test area=engine-core layer=unit kind=behaviour
// What the command line's engine admits, and exactly what the operation is handed, pinned case by case: the Node host's request
// (createNodeEngine().run, which turns the CLI's Sets, Maps and undefined options into plain data) and the engine's own snapshot of
// an input (engine/snapshot.js), the latter in a bare V8 context under both profiles' limits. The expected answers were recorded
// from the engine as it admitted requests before the host and the snapshot shared one walk; any change to an accepted value, a
// refusal's text or where it points, a getter run, or the isolation of what was handed over fails here.

const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const PLUGIN = path.resolve(PLUGIN_ROOT);
const { createNodeEngine } = require('../../../../../../plugins/model-apps/scripts/host/engine-node-host.js');
const { legacyTokenGetter } = require('../../../../../../plugins/model-apps/scripts/host/node/engine-node-tokens.js');
const { planFiles } = require('../../../engine/tests/helpers/plan-files.js');
const { loadBare } = require('../../../engine/tests/helpers/bare-vm.js');
const { memoryVerifyEnvironment } = require('../../../engine/tests/helpers/verify-environment.js');
const { CASES_SOURCE, describeValue } = require('../helpers/admission-cases.js');

const sample = () => JSON.parse(fs.readFileSync(path.join(PLUGIN, 'samples', 'app-spec.project-tracker.json'), 'utf8'));
const ENV = 'https://contoso.crm.dynamics.com';
// A long description is pinned by its digest, so the table stays readable.
const pin = (text) => (text.length > 160 ? `sha256:${crypto.createHash('sha256').update(text).digest('hex').slice(0, 16)}` : text);
const foreign = (text) => vm.runInNewContext(text);

function recordingEngine() {
  const seen = [];
  // The plan runs in the engine over a files port whose build records what its phases were handed (engine/tests/helpers/plan-files.js):
  // the engine's copy of the spec and the options the plan ran them with.
  const engine = createNodeEngine({ env: {}, files: planFiles({ build: (command) => { seen.push(command); return { ok: true }; } }) });
  return { engine, seen };
}

async function outcome(engine, seen, request, pick) {
  const before = seen.length;
  const envelope = await engine.run(request);
  if (!envelope.ok) return `${envelope.error.code} ${envelope.error.message}`;
  assert.strictEqual(seen.length, before + 1);
  return `ok ${pin(describeValue(pick(seen[seen.length - 1])))}`;
}

const plan = (spec, options = {}) => ({ op: 'app.plan', input: { spec, env: ENV, workspaceDir: 'w', options } });

const EXPECTED_PROBE = Object.freeze({
  "plain nested data": "ok Object{a:1,b:Array{0:1,1:string:x,2:object:null,3:boolean:true,4:Object{c:Array{}}},s:string:text}",
  "an undefined property": "ok Object{b:1}",
  "an undefined list entry": "INVALID_INPUT invalid input: the request is not plain data (not-plain-data at input/spec/probe/1)",
  "a list hole": "INVALID_INPUT invalid input: the request is not plain data (not-plain-data at input/spec/probe/1)",
  "NaN, the infinities and -0": "ok Object{n:NaN,i:Infinity,m:-Infinity,z:-0}",
  "a Date": "INVALID_INPUT invalid input: the request is not plain data (not-plain-data at input/spec/probe/d)",
  "a Uint8Array": "INVALID_INPUT invalid input: the request is not plain data (not-plain-data at input/spec/probe/u)",
  "an Int32Array": "INVALID_INPUT invalid input: the request is not plain data (not-plain-data at input/spec/probe/u)",
  "an accessor property": "INVALID_INPUT invalid input: the request is not plain data (not-plain-data at input/spec/probe/b)",
  "a list with an accessor entry": "INVALID_INPUT invalid input: the request is not plain data (not-plain-data at input/spec/probe/1)",
  "a non-enumerable property": "INVALID_INPUT invalid input: the request is not plain data (not-plain-data at input/spec/probe/h)",
  "a symbol key": "INVALID_INPUT invalid input: the request is not plain data (not-plain-data at input/spec/probe)",
  "an own \"__proto__\" key": "ok Object{a:1,__proto__:Object{x:1}}",
  "an object with no prototype": "ok null{a:1,b:Object{c:2}}",
  "a deeply frozen value": "ok Object{a:Array{0:1,1:Object{b:2}}}",
  "an object that contains itself": "INVALID_INPUT invalid input: the request is not plain data (cycle at input/spec/probe/a/self)",
  "a list that contains itself": "INVALID_INPUT invalid input: the request is not plain data (cycle at input/spec/probe/1/back)",
  "one value reached twice": "ok Object{a:Object{x:1},b:Array{0:Object{x:1}}}",
  "a Set": "INVALID_INPUT invalid input: the request is not plain data (not-plain-data at input/spec/probe/s)",
  "a Map": "INVALID_INPUT invalid input: the request is not plain data (not-plain-data at input/spec/probe/m)",
  "a class instance": "INVALID_INPUT invalid input: the request is not plain data (not-plain-data at input/spec/probe/t)",
  "an Array subclass": "ok Object{l:Array{0:1,1:2}}",
  "an object of another realm": "ok Object{o:Object{a:1,b:Array{0:2}}}",
  "a list of another realm": "ok Object{l:Array{0:1,1:Object{a:2}}}",
  "a Map whose prototype was replaced": "ok Object{m:Object{}}",
  "a Date whose prototype was replaced": "ok Object{d:Object{}}",
  "a list with a named key": "ok Array{0:1,1:2}",
  "a proxy of plain data": "ok Object{p:Object{a:1,b:Array{0:2}}}",
  "a proxy whose ownKeys trap throws": "INVALID_INPUT invalid input: the request is not plain data (not-plain-data at input)",
  "a function": "INVALID_INPUT invalid input: the request is not plain data (not-plain-data at input/spec/probe/f)",
  "a BigInt": "INVALID_INPUT invalid input: the request is not plain data (not-plain-data at input/spec/probe/b)",
  "a symbol value": "INVALID_INPUT invalid input: the request is not plain data (not-plain-data at input/spec/probe/s)",
  "an Error": "INVALID_INPUT invalid input: the request is not plain data (not-plain-data at input/spec/probe/e)",
  "a non-enumerable list index": "ok Array{0:9,1:2}",
  "nesting 600 deep": "ok sha256:632d3aa8f2eb70e5",
  "a wide list": "ok sha256:3fe2f64e74a90aa1",
});
const EXPECTED_POSITIONS = Object.freeze({
  "authorizedDestructive given a Set": "ok Set{string:a,string:b}",
  "commandStateApprovals.rows given a Set": "ok Object{rows:Set{string:a,string:b},tables:Set{}}",
  "authorizedDestructive given a list": "ok Set{string:a}",
  "commandStateApprovals.rows given a list": "ok Object{rows:Set{string:a},tables:Set{}}",
  "authorizedDestructive given a Set holding an object": "INVALID_INPUT invalid input for 'app.plan': options.authorizedDestructive has the wrong type",
  "commandStateApprovals.rows given a Set holding an object": "INVALID_INPUT invalid input for 'app.plan': options.commandStateApprovals has the wrong type",
  "authorizedDestructive given a Set holding undefined": "INVALID_INPUT invalid input: the request is not plain data (not-plain-data at input/options/authorizedDestructive/0)",
  "commandStateApprovals.rows given a Set holding undefined": "INVALID_INPUT invalid input: the request is not plain data (not-plain-data at input/options/commandStateApprovals/rows/0)",
  "authorizedDestructive given a Set whose prototype was replaced": "ok Set{string:a}",
  "commandStateApprovals.rows given a Set whose prototype was replaced": "ok Object{rows:Set{string:a},tables:Set{}}",
  "authorizedDestructive given an empty object": "INVALID_INPUT invalid input for 'app.plan': options.authorizedDestructive has the wrong type",
  "commandStateApprovals.rows given an empty object": "INVALID_INPUT invalid input for 'app.plan': options.commandStateApprovals has the wrong type",
  "authorizedDestructive given a Map": "INVALID_INPUT invalid input: the request is not plain data (not-plain-data at input/options/authorizedDestructive)",
  "commandStateApprovals.rows given a Map": "INVALID_INPUT invalid input: the request is not plain data (not-plain-data at input/options/commandStateApprovals/rows)",
  "authorizedDestructive given a string": "INVALID_INPUT invalid input for 'app.plan': options.authorizedDestructive has the wrong type",
  "commandStateApprovals.rows given a string": "INVALID_INPUT invalid input for 'app.plan': options.commandStateApprovals has the wrong type",
  "environmentVariables given a Map": "ok Object{environmentVariables:Map{string:contoso_X=>Object{value:string:1}},connectionReferences:Map{},errors:Array{}}",
  "environmentVariables given a list of entries": "ok Object{environmentVariables:Map{string:contoso_X=>Object{value:string:1}},connectionReferences:Map{},errors:Array{}}",
  "environmentVariables given a Map holding a Set": "INVALID_INPUT invalid input: the request is not plain data (not-plain-data at input/options/configurationBindings/environmentVariables/0/1)",
  "environmentVariables given a Set": "INVALID_INPUT invalid input: the request is not plain data (not-plain-data at input/options/configurationBindings/environmentVariables)",
  "an option left undefined": "ok Object{livePlan:boolean:false,apply:boolean:false}",
});
const EXPECTED_REQUESTS = Object.freeze({
  "a request with no prototype": "ok Object{name:string:Project Tracker,description:string:Track projects}",
  "a request that is a class instance": "INVALID_INPUT invalid input: the request is not plain data (not-plain-data at the top)",
  "a request whose input is a getter": "INVALID_INPUT invalid input: the request is not plain data (not-plain-data at input)",
  "a request with a symbol key": "ok Object{name:string:Project Tracker,description:string:Track projects}",
  "a request with a non-enumerable key": "ok Object{name:string:Project Tracker,description:string:Track projects}",
  "a request with no input": "INVALID_INPUT invalid input for 'app.plan': input must be an object",
  "a request whose input is a list": "INVALID_INPUT invalid input for 'app.plan': input must be an object",
  "a request whose input is a Set": "INVALID_INPUT invalid input: the request is not plain data (not-plain-data at input)",
  "a request with an undefined key": "ok Object{name:string:Project Tracker,description:string:Track projects}",
  "a request that is a frozen tree": "ok Object{name:string:Project Tracker,description:string:Track projects}",
});
const EXPECTED_BARE = Object.freeze({
  "local: plain nested data": "ok Object!{a:1,b:Array!{0:1,1:string:x,2:object:null,3:boolean:true,4:Object!{c:Array!{}}},s:string:text}",
  "local: an undefined property": "not-plain-data at a",
  "local: an undefined list entry": "not-plain-data at 1",
  "local: a list hole": "not-plain-data at ",
  "local: NaN, the infinities and -0": "ok Object!{n:NaN,i:Infinity,m:-Infinity,z:-0}",
  "local: a Date": "not-plain-data at d",
  "local: a Uint8Array": "not-plain-data at u",
  "local: an Int32Array": "not-plain-data at u",
  "local: an accessor property": "not-plain-data at b",
  "local: a list with an accessor entry": "not-plain-data at 1",
  "local: a non-enumerable property": "not-plain-data at h",
  "local: a symbol key": "not-plain-data at ",
  "local: an own \"__proto__\" key": "ok Object!{a:1,__proto__:Object!{x:1}}",
  "local: an object with no prototype": "ok null!{a:1,b:Object!{c:2}}",
  "local: a deeply frozen value": "ok Object!{a:Array!{0:1,1:Object!{b:2}}}",
  "local: an object that contains itself": "cycle at a/self",
  "local: a list that contains itself": "cycle at 1/back",
  "local: one value reached twice": "ok Object!{a:Object!{x:1},b:Array!{0:Object!{x:1}}}",
  "local: a Set": "not-plain-data at s",
  "local: a Map": "not-plain-data at m",
  "local: a class instance": "not-plain-data at t",
  "local: an Array subclass": "not-plain-data at l",
  "local: an object of another realm": "ok Object!{o:Object!{a:1,b:Array!{0:2}}}",
  "local: a list of another realm": "ok Object!{l:Array!{0:1,1:Object!{a:2}}}",
  "local: a Map whose prototype was replaced": "not-plain-data at m",
  "local: a Date whose prototype was replaced": "not-plain-data at d",
  "local: a list with a named key": "not-plain-data at ",
  "local: a proxy of plain data": "ok Object!{p:Object!{a:1,b:Array!{0:2}}}",
  "local: a proxy whose ownKeys trap throws": "not-plain-data at ",
  "local: a function": "not-plain-data at f",
  "local: a BigInt": "not-plain-data at b",
  "local: a symbol value": "not-plain-data at s",
  "local: an Error": "not-plain-data at e",
  "local: a non-enumerable list index": "not-plain-data at 0",
  "local: nesting 600 deep": "ok sha256:ebcf53662415e0b5",
  "local: a wide list": "ok sha256:79c69b373b97d5bd",
  "hosting: plain nested data": "ok Object!{a:1,b:Array!{0:1,1:string:x,2:object:null,3:boolean:true,4:Object!{c:Array!{}}},s:string:text}",
  "hosting: an undefined property": "not-plain-data at a",
  "hosting: an undefined list entry": "not-plain-data at 1",
  "hosting: a list hole": "not-plain-data at ",
  "hosting: NaN, the infinities and -0": "ok Object!{n:NaN,i:Infinity,m:-Infinity,z:-0}",
  "hosting: a Date": "not-plain-data at d",
  "hosting: a Uint8Array": "not-plain-data at u",
  "hosting: an Int32Array": "not-plain-data at u",
  "hosting: an accessor property": "not-plain-data at b",
  "hosting: a list with an accessor entry": "not-plain-data at 1",
  "hosting: a non-enumerable property": "not-plain-data at h",
  "hosting: a symbol key": "not-plain-data at ",
  "hosting: an own \"__proto__\" key": "ok Object!{a:1,__proto__:Object!{x:1}}",
  "hosting: an object with no prototype": "ok null!{a:1,b:Object!{c:2}}",
  "hosting: a deeply frozen value": "ok Object!{a:Array!{0:1,1:Object!{b:2}}}",
  "hosting: an object that contains itself": "cycle at a/self",
  "hosting: a list that contains itself": "cycle at 1/back",
  "hosting: one value reached twice": "ok Object!{a:Object!{x:1},b:Array!{0:Object!{x:1}}}",
  "hosting: a Set": "not-plain-data at s",
  "hosting: a Map": "not-plain-data at m",
  "hosting: a class instance": "not-plain-data at t",
  "hosting: an Array subclass": "not-plain-data at l",
  "hosting: an object of another realm": "ok Object!{o:Object!{a:1,b:Array!{0:2}}}",
  "hosting: a list of another realm": "ok Object!{l:Array!{0:1,1:Object!{a:2}}}",
  "hosting: a Map whose prototype was replaced": "not-plain-data at m",
  "hosting: a Date whose prototype was replaced": "not-plain-data at d",
  "hosting: a list with a named key": "not-plain-data at ",
  "hosting: a proxy of plain data": "ok Object!{p:Object!{a:1,b:Array!{0:2}}}",
  "hosting: a proxy whose ownKeys trap throws": "not-plain-data at ",
  "hosting: a function": "not-plain-data at f",
  "hosting: a BigInt": "not-plain-data at b",
  "hosting: a symbol value": "not-plain-data at s",
  "hosting: an Error": "not-plain-data at e",
  "hosting: a non-enumerable list index": "not-plain-data at 0",
  "hosting: nesting 600 deep": "too-deep at sha256:8dcad37532366979",
  "hosting: a wide list": "ok sha256:79c69b373b97d5bd",
});

function compare(actual, expected, name) {
  assert.deepStrictEqual(actual, expected, name);
}

test('the Node host: each kind of value in a spec is admitted or refused as it was, and the operation is handed the same copy', async () => {
  const { cases, counter } = vm.runInThisContext(CASES_SOURCE)(foreign);
  const { engine, seen } = recordingEngine();
  const actual = {};
  for (const [label, make] of cases) {
    const spec = sample();
    spec.probe = make();
    actual[label] = await outcome(engine, seen, plan(spec), (args) => args.spec.probe);
  }
  assert.strictEqual(counter.reads, 0, 'no getter of the caller ran');
  compare(actual, EXPECTED_PROBE, 'EXPECTED_PROBE');
});

test('the Node host: a plan option takes the collection it stands for, or a list of it, and refuses anything else as it did', async () => {
  const { engine, seen } = recordingEngine();
  const values = {
    'a Set': () => new Set(['a', 'b']),
    'a list': () => ['a'],
    'a Set holding an object': () => new Set([{ x: 1 }]),
    'a Set holding undefined': () => new Set([undefined]),
    'a Set whose prototype was replaced': () => Object.setPrototypeOf(new Set(['a']), Object.prototype),
    'an empty object': () => ({}),
    'a Map': () => new Map([['a', 1]]),
    'a string': () => 'a',
  };
  const maps = {
    'a Map': () => new Map([['contoso_X', { value: '1', gone: undefined }]]),
    'a list of entries': () => [['contoso_X', { value: '1' }]],
    'a Map holding a Set': () => new Map([['contoso_X', new Set(['v'])]]),
    'a Set': () => new Set(['contoso_X']),
  };
  const actual = {};
  for (const [label, make] of Object.entries(values)) {
    actual[`authorizedDestructive given ${label}`] = await outcome(engine, seen, plan(sample(), { authorizedDestructive: make() }), (args) => args.opts.authorizedDestructive);
    actual[`commandStateApprovals.rows given ${label}`] = await outcome(engine, seen, plan(sample(), { commandStateApprovals: { rows: make(), tables: new Set() } }), (args) => args.opts.commandStateApprovals);
  }
  for (const [label, make] of Object.entries(maps)) {
    actual[`environmentVariables given ${label}`] = await outcome(engine, seen,
      plan(sample(), { configurationBindings: { environmentVariables: make(), connectionReferences: new Map(), errors: [] } }), (args) => args.opts.configurationBindings);
  }
  // The phases are handed every option by name (engine/build/plan-body.js); what was set is what arrives defined.
  const defined = (opts) => Object.fromEntries(['sampleData', 'livePlan', 'apply'].filter((k) => opts[k] !== undefined).map((k) => [k, opts[k]]));
  actual['an option left undefined'] = await outcome(engine, seen, plan(sample(), { sampleData: undefined, livePlan: false }), (args) => defined(args.opts));
  compare(actual, EXPECTED_POSITIONS, 'EXPECTED_POSITIONS');
});

test('the Node host: the request around the input is classified as it was', async () => {
  const { engine, seen } = recordingEngine();
  const requests = {
    'a request with no prototype': () => Object.assign(Object.create(null), plan(sample())),
    'a request that is a class instance': () => Object.assign(new (class Request {})(), plan(sample())),
    'a request whose input is a getter': () => { const r = plan(sample()); const { input } = r; delete r.input; Object.defineProperty(r, 'input', { get: () => input, enumerable: true }); return r; },
    'a request with a symbol key': () => Object.assign(plan(sample()), { [Symbol('s')]: 1 }),
    'a request with a non-enumerable key': () => Object.defineProperty(plan(sample()), 'note', { value: 1, enumerable: false }),
    'a request with no input': () => ({ op: 'app.plan' }),
    'a request whose input is a list': () => ({ op: 'app.plan', input: [] }),
    'a request whose input is a Set': () => ({ op: 'app.plan', input: new Set() }),
    'a request with an undefined key': () => Object.assign(plan(sample()), { extra: undefined }),
    'a request that is a frozen tree': () => { const r = plan(sample()); r.input.spec = JSON.parse(JSON.stringify(r.input.spec), (k, v) => Object.freeze(v)); return Object.freeze(r); },
  };
  const actual = {};
  for (const [label, make] of Object.entries(requests)) actual[label] = await outcome(engine, seen, make(), (args) => args.spec.app);
  compare(actual, EXPECTED_REQUESTS, 'EXPECTED_REQUESTS');
});

test('the Node host: what the caller changes after the call, synchronously or later, changes nothing the operation reads', async () => {
  const { engine, seen } = recordingEngine();
  const spec = sample();
  spec.probe = { a: 1, list: [1, 2], nested: { b: 'x' } };
  const approvals = new Set(['contoso_task']);
  const bindings = new Map([['contoso_X', { value: '1' }]]);
  const request = plan(spec, { authorizedDestructive: approvals, configurationBindings: { environmentVariables: bindings, connectionReferences: new Map(), errors: [] } });
  const expected = describeValue(JSON.parse(JSON.stringify(spec)));
  const pending = engine.run(request);
  spec.probe.a = 2;
  spec.probe.list.push(3);
  delete spec.probe.nested;
  spec.entities.length = 0;
  approvals.add('contoso_other');
  bindings.get('contoso_X').value = '2';
  request.input.env = 'https://other.crm.dynamics.com';
  const envelope = await pending;
  assert.strictEqual(envelope.ok, true, envelope.error && envelope.error.message);
  const [args] = seen;
  assert.strictEqual(describeValue(args.spec), expected);
  assert.strictEqual(args.env, ENV);
  assert.deepStrictEqual(args.opts.authorizedDestructive, new Set(['contoso_task']));
  assert.deepStrictEqual(args.opts.configurationBindings.environmentVariables, new Map([['contoso_X', { value: '1' }]]));
  assert.ok(!Object.isFrozen(spec) && !Object.isFrozen(spec.probe) && !Object.isFrozen(request), 'the caller\'s objects are left as they were');
});

// Each kind of operation a command line starts, with the port it reaches: what that port is handed tells which spec, identity and port
// behaviour the run was bound to.
const STARTS = Object.freeze([
  { op: 'spec.lint', input: (spec) => ({ spec, appDir: 'w' }), port: 'files', method: 'appSourceFileErrors', seen: (spec) => [spec], synchronous: true },
  // A verification reaches its environment first through openClient, within the call, handed the run's tokens; the spec reaches the
  // environment only once the session is open (its snapshot is pinned in engine/tests/admission.test.js), so this row names no spec, and its
  // second caller's port rejects from openSession, the other member called within the call.
  { op: 'app.verify', input: (spec) => ({ spec, env: ENV, specPath: 's.json', workspaceDir: 'w' }), port: 'environment',
    seen: (env, auth) => [null, auth.tokens],
    members: (method, host) => memoryVerifyEnvironment({
      openClient: (env, auth) => { const answer = method(env, auth); if (answer && typeof answer.catch === 'function') answer.catch(() => {}); return {}; },
      openSession: () => Promise.reject(new Error(`rejected port, ${host.phase}`)),
    }) },
  { op: 'spec.render', input: (spec) => ({ spec, view: 'doc', envUrl: ENV }), port: 'environment', method: 'readAppAccess',
    seen: (env, spec, options) => [spec, options.tokens] },
  // A plan starts the build's host at once and makes it after it awaited the workspace's own checks (engine/build/plan-run.js), so
  // once the calls have returned: what the host is made with is still the spec and the identity of the call.
  { op: 'app.plan', input: (spec) => ({ spec, env: ENV, workspaceDir: 'w', options: {} }), port: 'files', method: 'openPlanHost',
    wrap: (method) => (env, options) => ({ make: (request) => method(request, options) }),
    seen: (request, options) => [request.spec, options.tokens], reached: 'after the calls' },
]);

test('every operation starts within the call: its input, identity and ports are bound before run() returns, whatever else the options carry', async () => {
  for (const start of STARTS) {
    // A host naming each caller as its request starts, and a port whose behaviour the host changes once the calls have returned: the
    // first caller's port throws at once, the second's rejects (lint's file check is synchronous: it answers). An option this host does not name — even one whose getter throws — is
    // never read.
    const host = { caller: null, phase: 'during the call' };
    const seen = [];
    const tokens = {
      identity: () => host.caller,
      now: () => Date.UTC(2030, 0, 1),
      read: ({ identity }) => ({ token: `synthetic.${identity}.not-a-credential`, expiresOn: Date.UTC(2030, 0, 2), identity }),
    };
    const method = (...args) => {
      const [spec, tokenView] = start.seen(...args);
      const token = tokenView ? legacyTokenGetter(tokenView)(ENV) : null;
      seen.push(spec ? `${start.op} ${spec.app.displayName} ${spec.probe.z} ${token} ${host.phase}` : `${start.op} ${token} ${host.phase}`);
      if (spec ? spec.probe.mode === 'throw' : String(token).includes('caller-A')) throw new Error(`immediate port, ${host.phase}`);
      return start.synchronous ? [] : Promise.reject(new Error(`rejected port, ${host.phase}`));
    };
    const options = { env: {}, defaults: true, tokens, startAfterCall: true, [start.port]: start.members ? start.members(method, host) : { [start.method]: start.wrap ? start.wrap(method) : method } };
    Object.defineProperty(options, 'startAfterLater', { enumerable: true, get() { throw new Error('an option this host does not name was read'); } });
    const engine = createNodeEngine(options);
    const specs = ['A', 'B'].map((caller) => {
      const spec = foreign(`(${JSON.stringify(sample())})`);
      spec.app.displayName = caller;
      spec.probe = foreign(`({ z: 1, mode: '${caller === 'A' ? 'throw' : 'reject'}' })`);
      return spec;
    });
    const runs = specs.map((spec, index) => {
      host.caller = `caller-${'AB'[index]}`;
      const run = engine.run({ op: start.op, input: start.input(spec) });
      spec.probe.z = 2;
      spec.app.displayName = 'changed after the call';
      return run;
    });
    host.caller = 'caller-after';
    host.phase = 'after the calls';
    const envelopes = await Promise.all(runs);
    const credentialed = start.op !== 'spec.lint';
    const reached = start.reached || 'during the call';
    const token = (caller) => (credentialed ? `synthetic.caller-${caller}.not-a-credential` : null);
    assert.deepStrictEqual(seen, ['A', 'B'].map((caller) => (start.members ? `${start.op} ${token(caller)} ${reached}` : `${start.op} ${caller} 1 ${token(caller)} ${reached}`)), start.op);
    assert.deepStrictEqual(envelopes.map((envelope) => envelope.ok ? 'ok' : envelope.error.message),
      [`immediate port, ${reached}`, start.synchronous ? 'ok' : `rejected port, ${reached}`], start.op);
  }
});

test('the engine\'s snapshot in a bare V8 context: each kind of value is copied or refused as it was, under both profiles\' limits', () => {
  const { exports: { snapshot: { snapshot } }, context } = loadBare({ snapshot: 'snapshot.js' });
  const realm = { object: vm.runInContext('Object.prototype', context), array: vm.runInContext('Array.prototype', context) };
  const { cases, counter } = vm.runInContext(CASES_SOURCE, context)(foreign);
  const actual = {};
  for (const profile of ['local', 'hosting']) {
    const { limits } = JSON.parse(fs.readFileSync(path.join(PLUGIN, 'engine', 'profiles', `${profile}.json`), 'utf8'));
    for (const [label, make] of cases) {
      const result = snapshot(make(), limits);
      actual[`${profile}: ${label}`] = result.refusal ? `${result.refusal.code} at ${pin(result.refusal.path.join('/'))}` : `ok ${pin(describeValue(result.value, realm))}`;
    }
  }
  assert.strictEqual(counter.reads, 0, 'no getter ran');
  compare(actual, EXPECTED_BARE, 'EXPECTED_BARE');
});

// The engine's run is the async function it was (util.types.isAsyncFunction, length 1, name run): a caller that tells an async
// function from a plain one that returns a promise sees no change from the engine letting go of the request it admitted.
test('the engine\'s run is a native async function of length 1 named run', () => {
  const { createEngine } = require('../../../../../../plugins/model-apps/engine/index.js');
  const { run } = createEngine({}, { profile: 'local' });
  assert.deepStrictEqual([require('node:util').types.isAsyncFunction(run), run.length, run.name], [true, 1, 'run']);
});