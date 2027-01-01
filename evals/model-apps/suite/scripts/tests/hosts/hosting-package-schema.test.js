'use strict'; // @test area=hosts layer=root kind=guard
// The wire schema of the hosted engine (.github/hosting-package/engine-schema.json) says what the engine does. It is generated from the
// descriptors a run is admitted with, so what is held here is that the committed file is current, that the translation is right, and what no
// descriptor holds: the details of each error, driven through the engine's own projector, and which ports a call needs, taken away one by one.
// The shape of each port is hosting-package-ports.test.js; every plan of build/data-plan-live.test.js is held to the schema there.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { PLUGIN_ROOT, REPO_ROOT } = require('../helpers/plugin-root.js');
const { problems } = require('../../../../../../.github/hosting-package/schema-check.js');

const engine = (file) => require(path.join(PLUGIN_ROOT, 'engine', ...file.split('/')));
const { engineSchema, errorDetails, render, committed, COMMAND } = require(path.join(REPO_ROOT, '.github', 'hosting-package', 'engine-schema.js'));
const { createEngine, createEngineUrl, CODES, PROFILES } = engine('index.js');
const { createSafeProjector } = engine('safe-envelope.js');
const { findChecked } = engine('operations/registry.js');
const { SAFE } = engine('errors.js');
const { resultSchema, answerSchema } = engine('bindings.js');
const { UNSUPPORTED_RESULT } = engine('contract/unsupported-items.js');
const { SPEC_FEATURES } = engine('contract/spec-features.js');
const { RULE_CODES } = engine('contract/request-policy.js');
require(path.join(PLUGIN_ROOT, 'scripts', 'vendor', 'cds-maker-sdk.node.cjs'));
const core = require(path.join(PLUGIN_ROOT, 'scripts', 'vendor', 'cds-maker-sdk.core.cjs'));

const SCHEMA = engineSchema();
const OPS = Object.keys(SCHEMA['x-operations']);
const HOSTED = engine('hosted-operations.js');
const ORIGIN = 'https://contoso.crm.dynamics.com';
const wrong = (name, value) => problems(SCHEMA.$defs[name], value, SCHEMA);
const fits = (name, value) => assert.deepEqual(wrong(name, value), [], `${name}: ${JSON.stringify(value).slice(0, 400)}`);
const plain = (value) => JSON.parse(JSON.stringify(value));
const hosted = (options = {}) => createEngine({ profile: 'hosting', url: createEngineUrl(), pluginVersion: '99.0.0', ...options });

const specOf = (change = () => {}) => {
  const spec = {
    schemaVersion: 2,
    solution: { uniqueName: 'ContosoTasks', displayName: 'Contoso Tasks', publisherPrefix: 'contoso' },
    app: { name: 'Tasks' },
    entities: [{ schemaName: 'contoso_task', displayName: 'Task', pluralName: 'Tasks', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [] }],
    forms: [{ entity: 'contoso_task', type: 'main', name: 'Task', layout: 'auto' }],
    sampleData: { contoso_task: [{ contoso_name: 'T1' }] },
    appShell: { areas: [{ label: 'Work', groups: [{ label: 'Records', subAreas: [{ entity: 'contoso_task', title: 'Tasks' }] }] }] },
  };
  change(spec);
  return spec;
};

// What a host hands with a call of data.plan. Every read is answered 403, so a run goes through admission, its session and its answer.
function invocation(change = () => {}) {
  let next = 1;
  const given = {
    ports: {
      cancel: { isCancelled: () => false, subscribe: () => () => {} },
      clock: { now: () => 1000, sleep: () => Promise.resolve({ kind: 'elapsed' }) },
      entropy: { uuid: () => `00000000-0000-4000-8000-${String(next++).padStart(12, '0')}`, bytes: (n) => new Uint8Array(n) },
      url: createEngineUrl(),
      sdk: { core, attestation: { sha256: '0'.repeat(64), byteLength: 1 } },
      http: {
        audiences: ['dataverse'], idleTimeout: false, credentials: 'engine',
        tokens: { identity: () => 'maker', read: () => ({ token: 'schema-token-0123456789abcdef', expiresOn: 9000000, identity: 'maker' }) },
        send: async () => ({ kind: 'reply', status: 403, headers: { 'content-type': ['application/json'] }, body: Uint8Array.from(Buffer.from('{"error":{"message":"no"}}')) }),
      },
    },
    target: ORIGIN, deadlineMs: 10000000, maxResponseBytes: 4000000, app: { uniqueName: 'contoso_tasks' },
  };
  change(given);
  return given;
}
const planned = (spec = specOf(), change = undefined, hooks = {}) => hosted().run({ op: 'data.plan', input: { spec } }, { ...hooks, invocation: invocation(change) });

test('the committed schema is what the engine says now', () => {
  assert.equal(committed(), render(), `engine-schema.json is out of date: run \`${COMMAND}\`, look at what changed for a host, and commit it`);
});

test('it names every operation a host can call, and every error code but the one that is thrown before there is an engine', () => {
  assert.deepEqual(OPS, hosted().describe().operations.map((o) => o.id));
  assert.deepEqual(Object.keys(errorDetails()).sort(), Object.keys(CODES).filter((code) => code !== CODES.PROFILE_INCOMPLETE).sort());
});

test('an input fits the schema exactly when the engine takes it', async () => {
  const spec = specOf();
  const TAKEN = {
    'spec.validate': [{ spec }, { spec, profile: 'deploy' }],
    'spec.lint': [{ spec }],
    'spec.render': [{ spec, view: 'app' }, { spec, view: 'form', entity: 'contoso_task' }, { spec, view: 'doc', envLabel: 'Contoso' }],
    'data.plan': [{ spec }],
  };
  const REFUSED = {
    'spec.validate': [{}, { spec, profile: 'loose' }, { spec, extra: 1 }],
    'spec.lint': [{ spec, appDir: 'C:/app' }, { spec, profile: 1 }],
    'spec.render': [{ spec }, { spec, view: 'page' }, { spec, view: 'doc', envUrl: ORIGIN }, { spec, view: 'app', entity: 'contoso_task' }, { spec, view: 'form', envLabel: 'Contoso' }],
    'data.plan': [{}, { spec: 'text' }, { spec: [] }],
  };
  assert.deepEqual([Object.keys(TAKEN), Object.keys(REFUSED)], [OPS, OPS], 'an operation that is new here needs inputs of both kinds');
  const notTaken = (answer) => answer.error !== undefined && [CODES.INVALID_INPUT, CODES.NOT_ENABLED_IN_PROFILE].includes(answer.error.code);
  for (const op of OPS) {
    for (const [inputs, taken] of [[TAKEN[op], true], [REFUSED[op], false]]) {
      for (const input of inputs) {
        const answer = plain(await hosted().run({ op, input }, { invocation: invocation() }));
        assert.equal(!notTaken(answer), taken, `${op} ${JSON.stringify(Object.keys(input))}: ${JSON.stringify(answer.error)}`);
        assert.equal(wrong(`request.${op}`, { op, input }).length === 0, taken, `${op} ${JSON.stringify(Object.keys(input))}`);
        fits(`answer.${op}`, answer);
      }
    }
  }
});

test('a request with a member beside op and input is no request of a host, though the engine passes over it', async () => {
  const request = { op: 'spec.validate', input: { spec: specOf() }, id: 'a host\'s own' };
  assert.equal((await hosted().run(request)).ok, true);
  assert.match(wrong('request.spec.validate', request).join(), /id: is not declared/);
});

test('real answers of a spec that is wrong in many ways, and of one a hosted build would refuse, fit it', async () => {
  const broken = specOf((s) => { s.entities[0].columns = Array.from({ length: 30 }, (_, i) => ({ schemaName: `contoso_c${i}`, displayName: 'C', type: 'Hologram' })); s.forms[0].entity = 'contoso_nowhere'; });
  const refused = specOf((s) => {
    s.dashboards = [{ name: 'Board', entity: 'contoso_task', components: [] }];
    s.webResources = [{ name: 'contoso_a.js', type: 'js', content: 'var a;' }];
  });
  for (const spec of [broken, refused, {}, 'text']) {
    for (const input of [{ op: 'spec.validate', input: { spec } }, { op: 'spec.lint', input: { spec } }, ...['app', 'form', 'doc'].map((view) => ({ op: 'spec.render', input: { spec, view } }))]) {
      fits(`answer.${input.op}`, plain(await hosted().run(input)));
    }
  }
  const { result } = plain(await hosted().run({ op: 'spec.validate', input: { spec: broken } }));
  assert.equal(result.errors.truncated, true, 'the list of findings was cut, so its bound was met');
  assert.ok(plain(await hosted().run({ op: 'spec.lint', input: { spec: refused } })).result.unsupported.length > 1);
});

test('the sample-data plan: an undecided answer, and each way the policy refuses its spec, fit it', async () => {
  const undecided = plain(await planned());
  assert.equal(undecided.result.status, 'undecided', JSON.stringify(undecided));
  fits('answer.data.plan', undecided);
  const REFUSALS = {
    [CODES.POLICY_REFUSED]: [planned(specOf((s) => { delete s.solution; })), planned(specOf(), undefined, { enabledKinds: ['entities'] }), planned(specOf((s) => { s.dashboards = [{ name: 'Board' }]; s.personas = [{ persona: 'Lead', assignTo: { users: ['a'] } }]; }))],
    [CODES.NOT_ENABLED_IN_PROFILE]: [planned(specOf((s) => { s.dashboards = [{ name: 'Board' }]; }))],
    [CODES.SPEC_INVALID]: [planned(specOf((s) => { s.forms[0].entity = 'contoso_nowhere'; }))],
  };
  for (const [code, runs] of Object.entries(REFUSALS)) {
    for (const run of runs) {
      const answer = plain(await run);
      assert.equal(answer.error && answer.error.code, code, JSON.stringify(answer));
      fits('answer.data.plan', answer);
    }
  }
});

test('refusals and notices are whole however many there are: more of one kind than a list names is one entry with their number', async () => {
  const many = (n) => Array.from({ length: n }, (_, i) => ({ name: `contoso_/f${i}.css`, type: 'css', contentPath: `f${i}.css` }));
  const inline = { section: 'webResources' };
  for (const n of [1, 100, 101, 10001]) {
    const answer = plain(await planned(specOf((s) => { s.webResources = many(n); s.personas = [{ persona: 'Lead', assignTo: { users: ['a'] } }]; })));
    assert.equal(answer.error.code, CODES.POLICY_REFUSED, JSON.stringify(answer).slice(0, 300));
    fits('answer.data.plan', answer);
    const { refusals } = answer.error.details;
    const files = refusals.filter((r) => r.rule === 'inlineContent');
    assert.deepEqual(files.map((r) => [r.details, r.count]), n > 100 ? [[inline, n]] : Array.from({ length: n }, (_, index) => [{ ...inline, index }, undefined]), String(n));
    assert.deepEqual(refusals.filter((r) => r.rule === 'noAssignment').map((r) => [r.details, r.count]), [[{ section: 'personas', index: 0 }, undefined]], 'another kind is named beside it');
    assert.equal(answer.error.message, refusals.map((r) => r.message).join(' '));
  }
  const notices = (n) => projector().notices(Array.from({ length: n }, (_, index) => ({ code: 'TEARDOWN_LEAVES_ROWS', details: { section: 'sampleData', index, rows: 2 } })));
  assert.equal(notices(100).length, 100);
  const [notice, ...rest] = plain(notices(10001));
  assert.deepEqual([rest, notice.count, notice.details], [[], 10001, { section: 'sampleData', rows: 2 }], 'what each of them says is still said');
  fits('notice', notice);
  // One nobody can word is not passed over: the answer would look whole.
  const unworded = { code: CODES.POLICY_REFUSED, outcome: 'nothing', details: { refusals: [{ code: RULE_CODES.inlineContent, details: inline }, { code: 'NO_SUCH_CODE' }] } };
  assert.equal(projector().error(unworded, 'data.plan').code, CODES.OPERATION_FAILED);
  assert.throws(() => projector().notices([{ code: 'NO_SUCH_CODE' }]));
  // The command line's profile answers as it did.
  const local = createSafeProjector({ profile: PROFILES.local, capabilities: [], services: [], operations: [] });
  const raw = (n) => ({ code: CODES.POLICY_REFUSED, details: { refusals: [{ code: 'NO_SUCH_CODE' }, ...Array.from({ length: n }, (_, index) => ({ code: RULE_CODES.inlineContent, details: { ...inline, index } }))] } });
  assert.deepEqual(local.error(raw(101), null).details.refusals.map((r) => [r.details.index, r.count]), Array.from({ length: 101 }, (_, i) => [i, undefined]));
  assert.deepEqual(local.notices([{ code: 'NO_SUCH_CODE' }]), []);
});

test('a name the engine does not run is answered in the shape of a refusal', async () => {
  for (const op of ['app.build', 'app.plan', 'no.such', 7]) fits('answer.refused', plain(await hosted().run({ op, input: {} })));
});

// A value of every shape a result descriptor allows: each field filled that goes with the others, each registry entry used, one undeclared member
// in each object.
const ID = '00000000-0000-4000-8000-000000000001';
const REQUESTED = { json: { any: [1, null, 'x'] }, guid: ID, text: 'text', record: { name: 'x', count: 1, on: true, none: null } };
const goes = (d, value) => (d.only ? [...new Set(Object.values(d.only.of).flat())].filter((name) => !(d.only.of[value] || []).includes(name)) : []);
const filled = (d, i = 0) => {
  if (d.type === 'object') {
    const value = Object.fromEntries(Object.entries(d.fields).map(([name, field]) => [name, filled(field, i)]));
    for (const name of goes(d, d.only && value[d.only.by])) delete value[name];
    return { ...value, undeclared: 'x' };
  }
  if (d.type === 'list' && d.items) return Array.from({ length: Math.max(2, ...registries(d.items)) }, (_, n) => filled(d.items, n));
  if (d.text === 'requested') return REQUESTED[d.type];
  if (d.type === 'list') return ['entities[0]: wrong', 'lint: forms: wrong', new Error('x')];
  if (d.registry) return d.registry[i % d.registry.length];
  return { boolean: true, count: 3, scalar: i % 2 ? 'text' : 1.5, string: 'text', any: 'told by a service' }[d.type];
};
const registries = (d) => (d.type === 'object' ? Object.values(d.fields).flatMap(registries) : d.registry ? [d.registry.length] : []);
// The declared fields of `d` that none of `values` has.
const absent = (d, values, at) => (d.type === 'object' ? Object.entries(d.fields).flatMap(([name, f]) => {
  const held = values.filter((v) => v[name] !== undefined).map((v) => v[name]);
  return held.length ? absent(f, held, `${at}.${name}`) : [`${at}.${name}`];
}) : d.type === 'list' && d.items ? absent(d.items, values.flat(), `${at}[]`) : []);
// Each object of `d` in `value`, with what puts a changed one in its place.
function* objects(d, value, put = (v) => v) {
  if (d.type === 'object') {
    yield [d, value, put];
    for (const [name, f] of Object.entries(d.fields)) if (value[name] !== undefined) yield* objects(f, value[name], (v) => put({ ...value, [name]: v }));
  } else if (d.type === 'list' && d.items) for (const [i, entry] of value.entries()) yield* objects(d.items, entry, (v) => put(value.map((old, at) => (at === i ? v : old))));
}

function* zip(a, b) { for (let x = a.next(), y = b.next(); !x.done; x = a.next(), y = b.next()) yield [x.value, y.value]; }
const projector = () => createSafeProjector({
  profile: PROFILES.hosting, capabilities: ['http', 'cancel', 'selection'], services: ['url', 'facts'],
  operations: OPS.map((id) => findChecked(id, HOSTED).record), findings: () => engine('contract/finding-rules.js'),
});

for (const op of OPS) {
  test(`${op}: what the engine assembles from an answer with every field fits the schema, and one undeclared field does not`, () => {
    const { record } = findChecked(op, HOSTED);
    const schema = answerSchema(resultSchema(record, true), (record.uses || []).includes('unsupported') ? { UNSUPPORTED_RESULT } : null);
    const assembled = (raw) => plain(projector().result(op, raw, { schema }));
    const samples = Array.from({ length: schema.only ? schema.fields[schema.only.by].registry.length : 1 }, (_, i) => assembled(filled(schema, i)));
    assert.deepEqual(absent(schema, samples, 'result'), [], 'every declared field is in a sample');
    for (const result of samples) {
      fits(`result.${op}`, result);
      assert.match(wrong(`result.${op}`, { ...result, undeclared: 'x' }).join(), /undeclared: is not declared/);
    }
  });

  test(`${op}: an answer that lost a part it always has, or holds one that does not go with the rest, is refused by the engine and by the schema`, () => {
    const { record } = findChecked(op, HOSTED);
    const schema = answerSchema(resultSchema(record, true), (record.uses || []).includes('unsupported') ? { UNSUPPORTED_RESULT } : null);
    const count = Math.max(1, schema.only ? schema.fields[schema.only.by].registry.length : 1);
    let tried = 0;
    for (let i = 0; i < count; i += 1) {
      const raw = filled(schema, i);
      const shown = plain(projector().result(op, raw, { schema }));
      for (const [[d, value, put], [, seen, putSeen]] of zip(objects(schema, raw), objects(schema, shown))) {
        const own = d.only ? d.only.of[value[d.only.by]] || [] : [];
        const drop = [...(d.always || []), ...own].map((name) => [name, (v) => { const { [name]: gone, ...rest } = v; return rest; }]);
        const add = goes(d, d.only && value[d.only.by]).map((name) => [name, (v, engineSide) => ({ ...v, [name]: engineSide ? filled(d.fields[name]) : plain(filled(d.fields[name])) })]);
        for (const [name, change] of [...drop, ...add]) {
          tried += 1;
          assert.throws(() => projector().result(op, put(change(value, true)), { schema }), (e) => e.code === 'RESULT_CONTRACT', `the engine and ${name}`);
          assert.notDeepEqual(wrong(`result.${op}`, putSeen(change(seen, false))), [], `the schema and ${name}`);
        }
      }
    }
    assert.ok(tried > 1, String(tried));
  });
}

// The document describes what is open. One that is closed is held to the rule already, so that opening its cell is no work on its answer.
test('every hosted operation says which fields its answer always has, a closed one too', () => {
  const silent = Object.keys(HOSTED).filter((id) => !resultSchema(findChecked(id, HOSTED).record, true).always);
  assert.deepEqual(silent, []);
});

test('every error code, with all the details its projection can carry, fits the schema', () => {
  const rolledOut = SPEC_FEATURES.find((f) => f.rollout);
  const position = { section: 'entities', index: 1, columnIndex: 2, rows: 3, filterLength: 4, maxRows: 5 };
  const details = {
    [CODES.UNKNOWN_OPERATION]: [{}], [CODES.IDENTITY_CHANGED]: [{}], [CODES.NOT_PLAIN_DATA]: [{}],
    [CODES.OPERATION_NOT_CALLABLE]: [{}],
    [CODES.INVALID_INPUT]: [{}],
    [CODES.SPEC_INVALID]: [{ errors: ['entities[1].columns: wrong', new Error('x')] }],
    [CODES.PLAN_REFUSED]: [{ errors: Array.from({ length: 21 }, () => 'forms: wrong') }],
    [CODES.POLICY_REFUSED]: [{ refusals: [
      { code: RULE_CODES.existingTableUnchanged, details: { ...position, aspect: 'icon' } }, { code: 'HOSTED_KIND_NOT_ENABLED', details: { ...position, kind: 'charts' } },
      { code: CODES.NOT_ENABLED_IN_PROFILE, details: { feature: 'dashboards' } }, { code: CODES.FEATURE_DISABLED, details: { feature: rolledOut.key } },
    ] }],
    [CODES.NOT_ENABLED_IN_PROFILE]: [{}, { feature: 'dashboards' }, { variant: 'spec.lint.appDir' }],
    [CODES.FEATURE_DISABLED]: [{ feature: rolledOut.key }],
    [CODES.CAPABILITY_UNAVAILABLE]: [{ capability: 'http' }, { capability: 'selection' }],
    [CODES.SERVICE_UNAVAILABLE]: [{ service: 'url' }],
    [CODES.OPERATION_FAILED]: [{}, { sdkCode: 'CONNECTION_ERROR', statusCode: 503, unknown: true, transient: true, recoverable: false }, { faultCode: 'SESSION_FAULTED' }],
  };
  assert.deepEqual(Object.keys(details).sort(), [...projector().codes].sort(), 'a code the projector rebuilds needs a case here');
  const opOf = { [CODES.OPERATION_NOT_CALLABLE]: 'app.build', [CODES.NOT_ENABLED_IN_PROFILE]: 'app.plan' };
  for (const [code, each] of Object.entries(details)) {
    for (const given of each) {
      const raw = { code, message: 'free text', outcome: 'nothing', details: given };
      if (code === CODES.INVALID_INPUT) raw[SAFE] = { findings: [{ code: 'required', path: ['spec', 'a caller\'s own key', 3] }, { code: 'no-such-code', path: [] }] };
      const answered = plain(projector().error(raw, opOf[code] || 'data.plan'));
      assert.equal(answered.code, code, `${code} was not rebuilt from ${JSON.stringify(given)}: ${JSON.stringify(answered)}`);
      if (code === CODES.POLICY_REFUSED) assert.equal(answered.details.refusals.length, 4);
      fits(`error.${code}`, answered);
      fits('error', answered);
    }
  }
  assert.notDeepEqual(wrong('error', { code: CODES.IDENTITY_CHANGED, message: 'x', retry: true, outcome: 'nothing', details: {} }), []);
});

test('each port, service and invocation member it names is needed, and nothing else is', async () => {
  const { services, ports, invocation: members, later } = SCHEMA['x-operations']['data.plan'];
  assert.deepEqual([members, later], [Object.keys(invocation()), []]);
  const named = ports.map((p) => p.capability);
  assert.deepEqual([...named].sort(), Object.keys(invocation().ports).sort());
  assert.deepEqual(ports.find((p) => p.capability === 'http').signing, ['engine', 'host']);
  // What signs is a need of its own to the engine: the http port's `tokens` here, its `issuance` where the host signs.
  for (const name of [...named, 'credentials']) {
    const { error } = plain(await planned(specOf(), ({ ports: given }) => { if (name === 'credentials') delete given.http.tokens; else delete given[name]; }));
    assert.deepEqual([error && error.code, error && error.details.capability], [CODES.CAPABILITY_UNAVAILABLE, name]);
  }
  for (const member of members) assert.equal((await planned(specOf(), (given) => { delete given[member]; })).ok, false, member);
  for (const [op, input] of [['data.plan', { spec: specOf() }], ['spec.validate', { spec: specOf() }], ['spec.lint', { spec: specOf() }], ['spec.render', { spec: specOf(), view: 'form' }]]) {
    const wanted = op === 'data.plan' ? services : SCHEMA['x-operations'][op].services;
    for (const { service } of wanted) {
      const { error } = plain(await hosted(service === 'url' ? { url: undefined } : { pluginVersion: undefined }).run({ op, input }, { invocation: invocation() }));
      assert.deepEqual([error && error.code, error && error.details.service], [CODES.SERVICE_UNAVAILABLE, service], op);
    }
  }
});
