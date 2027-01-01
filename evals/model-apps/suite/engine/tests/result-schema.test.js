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
const { checkSchema, undeclared, assemble, R, MAX_LIST, MAX_REQUESTED_DEPTH } = require('../../../../../plugins/model-apps/engine/contract/result-schema.js');
const OPERATIONS = require('../../../../../plugins/model-apps/engine/operations/registry.js').allOperations();
const { memoryVerifyEnvironment } = require('./helpers/verify-environment.js');
const { fallbackEnvelope, MAX_FINDINGS } = require('../../../../../plugins/model-apps/engine/safe-envelope.js');
const { SERVICES } = require('./helpers/node-url-facts.js');
const { planFiles, planSpec } = require('./helpers/plan-files.js');

const ENV = 'https://contoso.crm.dynamics.com';

// A run is admitted against one descriptor, checked then. What its answer is assembled from is that descriptor's schema as it was
// admitted — not whatever the operation's module exports by the time the operation has finished (a module's exports can be replaced,
// and a loader can answer a second ask with another object).
test('a safe answer is assembled from the schema the run was admitted with, whatever the operation exports when it settles', async () => {
  const validate = require('../../../../../plugins/model-apps/engine/operations/spec-validate.js');
  const engine = createEngine({}, { profile: 'hosting', services: SERVICES });
  const admitted = validate.result;
  const pending = engine.run({ op: 'spec.validate', input: { spec: planSpec() } });
  // The run has been admitted (run() works up to the operation's first await before it returns); the operation has not settled.
  validate.result = R.object({});
  let answer;
  try {
    answer = await pending;
  } finally {
    validate.result = admitted;
  }
  assert.equal(answer.ok, true, JSON.stringify(answer.error));
  assert.deepEqual(Object.keys(answer.result).sort(), ['errors', 'ok', 'profile', 'unsupported', 'warnings']);
});

// The schema checked IS the schema used: a descriptor's `result` is read once at each ask, that reference is the one checked, and it
// is the one the answer is assembled from. A descriptor that answers a second read with another schema is never read a second time.
test('a descriptor\'s result is read once for a run: the schema that was checked is the schema the answer is assembled from', async () => {
  const validate = require('../../../../../plugins/model-apps/engine/operations/spec-validate.js');
  const declared = Object.getOwnPropertyDescriptor(validate, 'result');
  const real = validate.result;
  let reads = 0;
  Object.defineProperty(validate, 'result', { configurable: true, enumerable: true, get() { reads += 1; return reads === 1 ? real : R.object({}); } });
  let answer;
  try {
    answer = await createEngine({}, { profile: 'hosting', services: SERVICES }).run({ op: 'spec.validate', input: { spec: planSpec() } });
  } finally {
    Object.defineProperty(validate, 'result', declared);
  }
  assert.equal(answer.ok, true, JSON.stringify(answer.error));
  assert.deepEqual(Object.keys(answer.result).sort(), ['errors', 'ok', 'profile', 'unsupported', 'warnings']);
  assert.equal(reads, 1, 'the result schema was read again after it was checked');
});

// A descriptor that answers its result schema once and then throws: the run was admitted with the one it answered, and settles
// with that one — the descriptor is never asked again, so its failure on a later ask cannot reach the run.
test('a descriptor whose later reads of its result schema throw still settles a run with the schema it was admitted with', async () => {
  const validate = require('../../../../../plugins/model-apps/engine/operations/spec-validate.js');
  const declared = Object.getOwnPropertyDescriptor(validate, 'result');
  const real = validate.result;
  let reads = 0;
  Object.defineProperty(validate, 'result', { configurable: true, enumerable: true, get() { reads += 1; if (reads === 1) return real; throw new Error('a later read of the result schema'); } });
  let answer;
  try {
    answer = await createEngine({}, { profile: 'hosting', services: SERVICES }).run({ op: 'spec.validate', input: { spec: planSpec() } });
  } finally {
    Object.defineProperty(validate, 'result', declared);
  }
  assert.equal(answer.ok, true, JSON.stringify(answer.error));
  assert.deepEqual(Object.keys(answer.result).sort(), ['errors', 'ok', 'profile', 'unsupported', 'warnings']);
  assert.equal(reads, 1);
});

// Once a run is admitted, its descriptor's result is not read again: a getter put there while the operation runs is never called.
test('a descriptor\'s result is not read after the run was admitted', async () => {
  const validate = require('../../../../../plugins/model-apps/engine/operations/spec-validate.js');
  const declared = Object.getOwnPropertyDescriptor(validate, 'result');
  let reads = 0;
  const pending = createEngine({}, { profile: 'hosting', services: SERVICES }).run({ op: 'spec.validate', input: { spec: planSpec() } });
  Object.defineProperty(validate, 'result', { configurable: true, enumerable: true, get() { reads += 1; return R.object({}); } });
  let answer;
  try {
    answer = await pending;
  } finally {
    Object.defineProperty(validate, 'result', declared);
  }
  assert.equal(answer.ok, true, JSON.stringify(answer.error));
  assert.deepEqual(Object.keys(answer.result).sort(), ['errors', 'ok', 'profile', 'unsupported', 'warnings']);
  assert.equal(reads, 0, 'the result schema was read after admission');
});

// An answer the safe boundary cannot observe — a list whose every look throws — in a declared result field, or in the path of an
// invalid-input finding the operation returned: the run's reading is marked failed, so the safe answer is the fixed failure envelope,
// never a success or an error assembled around the part that could not be read (an empty list, an empty path). A stable answer is
// handed on as it is (the control).
test('an observation that throws in a declared result field or in a finding\'s path answers the fixed failure envelope', async () => {
  const { withVerifyRun } = require('./helpers/verify-environment.js');
  const unobservable = () => new Proxy([], {
    get(target, key, receiver) { if (typeof key === 'string') throw new Error('an observation of the answer'); return Reflect.get(target, key, receiver); },
    getOwnPropertyDescriptor() { throw new Error('an observation of the answer'); },
    ownKeys() { throw new Error('an observation of the answer'); },
  });
  const tokens = { identity: () => 'someone', read: () => ({ token: 'zq-token', expiresOn: null, identity: 'someone' }), now: () => 0 };
  const engine = createEngine({ files: {}, environment: {}, tokens }, { profile: 'local', capabilities: ['files', 'environment'], diagnostics: 'safe', services: SERVICES });
  const valid = { solution: { uniqueName: 'ContosoTasks', publisherPrefix: 'contoso' }, app: { name: 'Task Tracker' }, entities: [{ schemaName: 'contoso_task', displayName: 'Task', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [] }] };
  const request = { op: 'app.verify', input: { spec: valid, env: ENV, specPath: 'app-spec.json', workspaceDir: 'w' } };
  const answering = (stand) => withVerifyRun(stand, () => engine.run(request));
  const stable = await answering(async () => ({ report: { ok: true, checks: [], missing: [] } }));
  assert.equal(stable.ok, true, JSON.stringify(stable.error));
  assert.deepEqual(stable.result.report.checks, []);
  const stableFinding = await answering(async ({ failure, CODES }) => failure(CODES.INVALID_INPUT, 'x', { safe: { findings: [{ code: 'required', path: ['spec'] }] } }));
  assert.equal(stableFinding.error.code, 'INVALID_INPUT');
  assert.deepEqual(stableFinding.error.details.findings, [{ code: 'required', path: ['spec'] }]);
  assert.deepEqual(await answering(async () => ({ report: { ok: true, checks: unobservable(), missing: [] } })), fallbackEnvelope('app.verify'));
  assert.deepEqual(await answering(async ({ failure, CODES }) => failure(CODES.INVALID_INPUT, 'x', { safe: { findings: [{ code: 'required', path: unobservable() }] } })), fallbackEnvelope('app.verify'));
});

// A projector made over a LIST of descriptors holds what it was given: each one's result schema as it stood when the projector was
// made. (An engine hands a lookup instead, and the schema a run was admitted with; only that form reads a descriptor later.)
test('a projector made over a list of descriptors assembles from the schemas it was made with, whatever a descriptor declares later', () => {
  const { createSafeProjector } = require('../../../../../plugins/model-apps/engine/safe-envelope.js');
  const { CAPABILITIES } = require('../../../../../plugins/model-apps/engine/index.js');
  const planted = { id: 'spec.validate', input: { type: 'object', required: [], properties: {} }, result: R.object({}) };
  const projector = createSafeProjector({ profile: 'local', capabilities: [...CAPABILITIES], services: SERVICES, operations: [planted] });
  planted.result = R.object({ flag: R.boolean });
  planted.input = { type: 'object', required: [], properties: { later: { type: 'string' } } };
  assert.deepEqual(projector.result('spec.validate', { flag: true }), {});
});

// What a list of descriptors is read for, in the order it always was: every one's input names, then every one's result schema. A
// descriptor whose `input` is read through an accessor that declares a result field is assembled with that field, as before.
test('a projector made over a list of descriptors reads each one\'s input names before any result schema', () => {
  const { createSafeProjector } = require('../../../../../plugins/model-apps/engine/safe-envelope.js');
  const { CAPABILITIES } = require('../../../../../plugins/model-apps/engine/index.js');
  const order = [];
  const planted = {
    id: 'spec.validate',
    get input() { order.push('input'); this.schema = R.object({ flag: R.boolean }); return { type: 'object', required: [], properties: {} }; },
    schema: R.object({}),
    get result() { order.push('result'); return this.schema; },
  };
  const projector = createSafeProjector({ profile: 'local', capabilities: [...CAPABILITIES], services: SERVICES, operations: [planted] });
  assert.deepEqual(order, ['input', 'result']);
  assert.deepEqual(projector.result('spec.validate', { flag: true }), { flag: true });
});

test('a schema that breaks its own rules is refused when it is checked, which the registry does when it loads the descriptor', () => {
  const broken = [
    [{ type: 'string', text: 'engine' }, /draws from a registry/],
    [{ type: 'any', text: 'diagnostic' }, /says how it is projected/],
    [{ type: 'any', text: 'diagnostic', project: 'code', code: 'lower' }, /names it/],
    [{ type: 'any', text: 'diagnostic', project: 'count' }, /only a list is counted/],
    [{ type: 'list', text: 'authored' }, /authored field is a string or a scalar/],
    [{ type: 'string', text: 'free' }, /text must be one of/],
    [{ type: 'string', text: 'authored', withheld: { when: 'kind', in: 'page-extra', code: 'X_Y' } }, /withheld names/],
    [R.object({ ok: R.boolean }, { always: ['okay'] }), /`always` names fields it declares/],
    [R.object({ ok: R.boolean, text: R.authored }, { always: ['ok'], only: { by: 'ok', of: { true: ['text'] } } }), /goes by an engine field with a registry/],
    [R.object({ kind: R.engine(['a']), text: R.authored }, { only: { by: 'kind', of: { a: ['text'] } } }), /that is always there/],
    [R.object({ kind: R.engine(['a']), text: R.authored }, { always: ['kind'], only: { by: 'kind', of: { b: ['text'] } } }), /names values of that field/],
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

// A person approves by a hosted answer, and a shorter list looks like a whole one: a list is answered whole or the run has no answer.
test('a list is whole or the answer is a broken contract: one entry over its bound, and an entry that can not be stated', () => {
  const list = (value, schema = R.list(R.count)) => assemble(R.object({ rows: schema }), { rows: value }, { findings: () => null }).rows;
  const broken = (value, schema) => assert.throws(() => list(value, schema), (e) => e.code === 'RESULT_CONTRACT');
  assert.deepEqual(list([1, 2]), [1, 2]);
  assert.equal(list(new Array(MAX_LIST).fill(1)).length, MAX_LIST);
  broken(new Array(MAX_LIST + 1).fill(1));
  broken([1, 2, 3], R.list(R.count, 2));
  const hole = [1, 2, 3];
  delete hole[1];
  for (const value of [[1, null, 3], [1, 'two'], hole]) broken(value);
  broken([{ row: 1 }, null], R.list(R.object({ row: R.count })));
});

test('a field an answer always has, or has for one value of another, is there and right or there is no answer', () => {
  const row = R.object({ row: R.count, state: R.engine(['present', 'missing']), id: R.guid, send: R.record, note: R.text }, { always: ['row', 'state'], only: { by: 'state', of: { present: ['id'], missing: ['send'] } } });
  const id = '00000000-0000-4000-8000-000000000001';
  const make = (value) => assemble(row, value, { findings: () => null });
  const present = { row: 0, state: 'present', id };
  const missing = { row: 1, state: 'missing', send: { name: 'A', count: 1, on: true, none: null }, note: 'n' };
  assert.deepEqual([make(present), make(missing)], [present, missing]);
  for (const [what, value] of Object.entries({
    'no row': { state: 'present', id }, 'a row that is no number': { ...present, row: '0' }, 'no state': { row: 0, id }, 'no id': { row: 0, state: 'present' },
    'an id that is none': { ...present, id: false }, 'an id in braces': { ...present, id: `{${id}}` }, 'the other value\'s field': { ...present, send: {} },
    'nothing to send': { row: 1, state: 'missing' }, 'null to send': { ...missing, send: null }, 'a list to send': { ...missing, send: ['a'] },
    'a value to send that is no single one': { ...missing, send: { name: { a: 1 } } }, 'an empty text': { ...missing, note: '' },
  })) assert.throws(() => make(value), (e) => e.code === 'RESULT_CONTRACT', what);
});
