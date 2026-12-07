'use strict'; // @test area=engine-core layer=unit kind=behaviour
// The declared result schemas (engine/result-schema.js) as the safe boundary applies them: a schema that breaks its own rules fails
// at load; a field no schema declares is not emitted and is named by `undeclared`; an engine value outside its registry is a broken
// contract that answers the fixed failure envelope; and a diagnostic list is counted from its own length and cut before anything
// walks it — only the entries a safe answer shows are ever read.

const test = require('node:test');
const assert = require('node:assert/strict');
// The answers are proved under hosting through app.plan or app.verify, which the registered hosting profile has 'later' (engine/tests/
// hosted-scope.test.js pins that refusal): here `profile: 'hosting'` names that profile with those cells on (helpers/registered-engine.js).
const createEngine = require('./helpers/registered-engine.js').deploymentEngine();
const { checkSchema, undeclared, assemble, R, MAX_REQUESTED_DEPTH } = require('../../../../../plugins/model-apps/engine/contract/result-schema.js');
const { OPERATIONS } = require('../../../../../plugins/model-apps/engine/operations/registry.js');
const { memoryVerifyEnvironment } = require('./helpers/verify-environment.js');
const { fallbackEnvelope, MAX_FINDINGS } = require('../../../../../plugins/model-apps/engine/safe-envelope.js');
const { SERVICES } = require('./helpers/node-url-facts.js');
const { planFiles, planSpec } = require('./helpers/plan-files.js');

const ENV = 'https://contoso.crm.dynamics.com';

test('a schema that breaks its own rules is refused when it is checked, which the registry does at load', () => {
  const broken = [
    [{ type: 'string', text: 'engine' }, /draws from a registry/],
    [{ type: 'any', text: 'diagnostic' }, /says how it is projected/],
    [{ type: 'any', text: 'diagnostic', project: 'code', code: 'lower' }, /names it/],
    [{ type: 'any', text: 'diagnostic', project: 'count' }, /only a list is counted/],
    [{ type: 'list', text: 'authored' }, /authored field is a string or a scalar/],
    [{ type: 'string', text: 'free' }, /text must be one of/],
    [{ type: 'string', text: 'authored', withheld: { when: 'kind', in: 'page-extra', code: 'X_Y' } }, /withheld names/],
    [R.object({ ok: R.boolean, nested: R.object({ kind: { type: 'string', text: 'engine', registry: [] } }) }), /result\.nested\.kind/],
  ];
  for (const [schema, why] of broken) assert.throws(() => checkSchema(schema), why);
  for (const op of OPERATIONS) assert.doesNotThrow(() => checkSchema(op.result, op.id), op.id);
});

test('a field the schema does not declare is named by undeclared and is not emitted', async () => {
  // An offline plan hands back what its build phases planned, so they can answer a field the schema does not declare.
  const answer = { ok: true, payload: { ok: true, dryRun: true, planItems: [], extra: 'zqdiag-extra', nested: { deeper: 'zqdiag-deeper' } } };
  const schema = OPERATIONS.find((o) => o.id === 'app.plan').result;
  assert.deepEqual(undeclared(schema, answer), ['result.payload.extra', 'result.payload.nested']);
  const ports = { files: planFiles({ build: () => answer.payload }) };
  const request = { op: 'app.plan', input: { spec: planSpec(), env: ENV, workspaceDir: 'w', options: { livePlan: false } } };
  for (const profile of ['local', 'hosting']) {
    const safe = await createEngine(ports, { profile, capabilities: ['files'], services: SERVICES }).run(request);
    assert.equal(safe.ok, true, JSON.stringify(safe.error));
    assert.ok(!JSON.stringify(safe).includes('zqdiag'), `${profile}: an undeclared field reached the safe envelope`);
    assert.deepEqual(Object.keys(safe.result.payload).sort(), ['dryRun', 'ok', 'planItems']);
  }
});

test('an engine value outside its registry is a broken contract: the run answers the fixed failure envelope, not "other"', async () => {
  const report = (kind) => ({ ok: false, checks: [{ kind, name: 'contoso_task', present: false, detail: '' }] });
  const verifying = (kind) => ({
    files: {},
    environment: memoryVerifyEnvironment({ verifySpec: async () => report(kind) }),
  });
  // A spec verification accepts, so the run reaches the environment's port; verification judges it with the engine services.
  const valid = { solution: { uniqueName: 'ContosoTasks', publisherPrefix: 'contoso' }, app: { name: 'Task Tracker' }, entities: [{ schemaName: 'contoso_task', displayName: 'Task', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [] }] };
  const request = { op: 'app.verify', input: { spec: valid, env: ENV, specPath: 'app-spec.json', workspaceDir: 'w' } };
  const options = { profile: 'local', capabilities: ['environment', 'files'], services: SERVICES };
  const known = await createEngine(verifying('entity'), options).run(request);
  assert.equal(known.ok, true, JSON.stringify(known.error));
  assert.equal(known.result.report.checks[0].kind, 'entity');
  const unknown = await createEngine(verifying('zq-unknown'), options).run(request);
  assert.deepEqual(unknown, fallbackEnvelope('app.verify'));
  // A plan item's state is the same: three states, and nothing else is handed on.
  const planning = (state) => ({
    files: planFiles({ build: () => ({ ok: true, dryRun: true, planItems: [{ phase: 'data-model', label: 'table', state }] }) }),
    environment: {},
  });
  const planRequest = { op: 'app.plan', input: { spec: planSpec(), env: ENV, workspaceDir: 'w', options: {} } };
  assert.equal((await createEngine(planning('reuse'), options).run(planRequest)).result.payload.planItems[0].state, 'reuse');
  assert.deepEqual(await createEngine(planning('zq-state'), options).run(planRequest), fallbackEnvelope('app.plan'));
});

test('a long diagnostic list is counted from its own length, and only the entries the safe answer shows are read', async () => {
  for (const total of [MAX_FINDINGS + 1, 12345]) {
    const reads = new Set();
    const errors = new Proxy(new Array(total).fill('entities[0]: bad'), {
      get(target, key, receiver) {
        if (typeof key === 'string' && /^\d+$/.test(key)) reads.add(key);
        return Reflect.get(target, key, receiver);
      },
      getOwnPropertyDescriptor(target, key) {
        if (typeof key === 'string' && /^\d+$/.test(key)) reads.add(key);
        return Reflect.getOwnPropertyDescriptor(target, key);
      },
    });
    // An offline plan's payload carries the build's findings as its build phases gave them.
    const ports = { files: planFiles({ build: () => ({ ok: true, dryRun: true, errors, warnings: [] }) }) };
    const request = { op: 'app.plan', input: { spec: planSpec(), env: ENV, workspaceDir: 'w', options: { livePlan: false } } };
    for (const profile of ['local', 'hosting']) {
      reads.clear();
      const envelope = await createEngine(ports, { profile, capabilities: ['files'], services: SERVICES }).run(request);
      assert.equal(envelope.ok, true, JSON.stringify(envelope.error));
      const found = envelope.result.payload.errors;
      assert.equal(found.count, total);
      assert.equal(found.findings.length, MAX_FINDINGS);
      assert.equal(found.truncated, true);
      assert.ok(reads.size <= MAX_FINDINGS, `${profile}, ${total}: ${reads.size} entries were read, more than the ${MAX_FINDINGS} shown`);
      assert.ok([...reads].every((k) => Number(k) < MAX_FINDINGS), `${profile}: an entry past the shown ones was read`);
    }
  }
});

test('a requested field is a new copy of plain JSON, bounded: deeper is a broken contract, anything not plain is refused', () => {
  assert.throws(() => checkSchema({ type: 'string', text: 'requested' }), /a requested field is json/);
  const copy = (value) => assemble(R.object({ data: R.requested }), { data: value }, { findings: () => null }).data;
  const data = JSON.parse('{"value":[{"name":"A","n":1,"ok":true,"none":null}],"__proto__":{"own":"key"}}');
  const copied = copy(data);
  assert.deepEqual(copied, data);
  assert.notEqual(copied, data);
  assert.notEqual(copied.value, data.value);
  assert.equal(Object.getPrototypeOf(copied), Object.prototype, 'an own __proto__ key stays a key');
  assert.equal(copy(null), null);
  let deep = 'leaf';
  for (let i = 0; i <= MAX_REQUESTED_DEPTH; i += 1) deep = [deep];
  assert.throws(() => copy(deep), (e) => e.code === 'RESULT_CONTRACT');
  let read = false;
  const accessor = Object.defineProperty({}, 'name', { enumerable: true, get() { read = true; return 'A'; } });
  for (const value of [accessor, { n: Number.NaN }, new Map(), { when: new Date(0) }, () => 1]) {
    assert.throws(() => copy(value), (e) => e.code === 'NOT_PLAIN_DATA');
  }
  assert.equal(read, false, 'no getter ran');
});