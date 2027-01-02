'use strict'; // @test area=features layer=root kind=behaviour
// The decisions of the one classifier and answer check a value-only completion hands its managed run.
//
// A protected environment variable whose definition landed but whose value the service refused is completed later by
// ONE value POST (configuration-protected.js completeValueOnce). That POST goes through the managed run's gate, which
// lets a request leave only when the run's `classify` names it as a planned row, and settles the run only when its
// `acceptResult` takes the service's answer. These tests capture both functions from the real build (the real store,
// SDK, send-once gate and fake org) and pin what they decide, so moving them elsewhere cannot change a decision.
//
// The base classifier (configuration-create-bindings.js createSetClassifier) is built from the same token and plan, so
// a real request can never make it answer another token, key or id for the value row. Those clauses are reached by
// letting the test's wrapper of the base answer a chosen descriptor for a request that carries a private symbol; every
// other request gets the base's own answer.
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { createConfigOrg } = require('../helpers/fake-config-org.js');
const { createAzHttpClient } = require('../../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');
const { createMakerSdk, createNodeWorkspaceStorage } = require('../../../../../../plugins/model-apps/scripts/host/maker-sdk.js');
const { configurationSendOnce } = require('../../../../../../plugins/model-apps/scripts/host/configuration-transport.js');
const { createDeferredManagedCreateGate } = require('../../../../../../plugins/model-apps/scripts/host/managed-create-transport.js');
const { createManagedCreateContext } = require('../../../../../../plugins/model-apps/scripts/host/managed-create-context.js');
const { openManagedBindings } = require('../../../../../../plugins/model-apps/scripts/host/managed-bindings.js');
const { createConfigurationRuntime } = require('../../../../../../plugins/model-apps/scripts/host/configuration-build.js');
const { readDeploymentBindings } = require('../../../../../../plugins/model-apps/scripts/host/configuration-artifacts.js');
const { attachConfigurationCreateBridge } = require('../../../../../../plugins/model-apps/scripts/host/configuration-create-writer.js');
const B = require('../../../../../../plugins/model-apps/scripts/host/configuration-create-bindings.js');
const P = require('../../../../../../plugins/model-apps/scripts/host/configuration-protected.js');
const E = require('../../../../../../plugins/model-apps/scripts/host/configuration-value-entrance.js');

const SOL = 'ContosoSol';
const KV = '/subscriptions/00000000-0000-4000-8000-000000000001/resourceGroups/rg/providers/Microsoft.KeyVault/vaults/vault-sample/secrets/key-sample';
const OTHER_ID = '00000000-0000-4000-8000-0000000000ff';
const VALUE_KIND = 'environmentVariableValue';
const SOLUTION_HEADER = /^mscrm\.solutionuniquename$/i;

const secretSpec = () => ({
  minimumPluginVersion: '2.21.0', configurationIdentity: 'stable-v1',
  solution: { uniqueName: SOL, displayName: 'Contoso', publisherPrefix: 'contoso' },
  app: { name: 'Configured', uniqueName: 'contoso_configured' }, schemaVersion: 2, entities: [],
  appShell: { areas: [{ label: 'Main', groups: [{ label: 'Links', subAreas: [{ url: 'https://contoso.example/help', title: 'Help' }] }] }] },
  environmentVariables: [{ schemaName: 'contoso_Key', type: 'secret' }],
  customApis: [], duplicateDetectionRules: [],
});
const secretValue = () => ({ configurationBindings: readDeploymentBindings({ EnvironmentVariables: [{ SchemaName: 'contoso_Key', Value: KV }] }, secretSpec()) });
// The failed push left the workspace copy as the SDK wrote it, so the completing build carries the maker's overwrite
// approval, as build-model-app.js reads `--authorize overwrite:environmentVariable:contoso_key`.
const overwriteCopy = { authorizedOverwrite: new Set(['environmentVariable:contoso_key']) };
const isValuePost = (r) => r.method === 'POST' && r.path.split('?')[0] === '/environmentvariablevalues';
const VALUE_REFUSAL = { statusCode: 400, body: { error: { code: '0x80072040', message: 'the Key Vault reference was refused' } } };

// The build's protected configuration over the fake org, as configuration-protected.test.js builds it.
async function harness(intercept) {
  const org = createConfigOrg({ tables: [], solution: { uniqueName: SOL, version: '1.0.0.0', prefix: 'contoso' }, intercept });
  const gate = createDeferredManagedCreateGate();
  const httpClient = createAzHttpClient(org.origin, { getToken: () => 'test-token-0123456789abcdef', request: org.request, sleep: async () => {}, sendOnce: configurationSendOnce, workflowEffectGate: gate });
  const sdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(makeTempDir('cfg-value-entrance-sdk-')), instanceUrl: org.origin, httpClient, solutionUniqueName: SOL });
  await sdk.initWorkspace();
  const storeDir = makeTempDir('cfg-value-entrance-store-');
  attachConfigurationCreateBridge(sdk, { httpClient, apiUrl: (p) => sdk.dataverse.apiUrl(p), workspaceDir: storeDir });
  const store = openManagedBindings({ workspaceDir: storeDir, environment: org.origin, appUniqueName: 'contoso_configured', solutionUniqueName: SOL });
  gate.bind(store);
  return { org, sdk, store, gate, ...contextOver(store, gate, org) };
}
function contextOver(store, gate, org) {
  const ctx = createManagedCreateContext({ store, notFoundCode: B.NOT_FOUND_CODE });
  return { ctx, protectedConfiguration: P.createProtectedConfiguration({ store, gate, ctx, apiBase: `${org.origin}/api/data/v9.0` }) };
}
async function pass(h, spec, opts) {
  const mark = h.org.requests.length;
  const runtime = createConfigurationRuntime({ spec, sdk: h.sdk, opts: { protectedConfiguration: h.protectedConfiguration, ...opts }, appUniqueName: 'contoso_configured' });
  let halt = null;
  try {
    await runtime.preflight();
    runtime.throwIfIncomplete(await runtime.apply('data-model'));
  } catch (error) {
    halt = error;
  }
  return { halt, sent: h.org.requests.slice(mark).filter((r) => r.method !== 'GET') };
}

const FORGED = Symbol('forged base answer');
const forged = (descriptor) => ({ [FORGED]: descriptor });
const jsonOf = (body) => (typeof body === 'string' ? JSON.parse(body) : body);
const bodyLike = (template, json) => (typeof template === 'string' ? JSON.stringify(json) : json);

// A first build whose value POST the service refuses, then a later build that completes only the value. Answers what
// the completing build's value run was handed, the plan and answer of its one value POST, and every request the base
// classifiers saw in each build, in the gate's own `{ method, url, body, headers }` shape.
async function captureValueRun(t) {
  const realSet = B.createSetClassifier;
  let seen = [];
  t.mock.method(B, 'createSetClassifier', function (entries) {
    const base = Reflect.apply(realSet, this, [entries]);
    return (req) => {
      if (req && typeof req === 'object' && Object.prototype.hasOwnProperty.call(req, FORGED)) return req[FORGED];
      seen.push(req);
      return base(req);
    };
  });
  let refuse = true;
  const h = await harness((req) => (refuse && isValuePost(req) ? VALUE_REFUSAL : undefined));
  const first = await pass(h, secretSpec(), secretValue());
  assert.equal(first.halt && first.halt.code, 'configuration-incomplete', first.halt && first.halt.message);
  const pending = h.store.readGroup('environmentVariable', 'contoso_key').pending;
  assert.ok(pending, 'the definition landed: the attempt stays pending, owing only its value');
  const firstSeen = seen;
  seen = [];

  refuse = false;
  const next = { ...h, ...contextOver(h.store, h.gate, h.org) };
  const runs = [];
  const run = next.ctx.run;
  t.mock.method(next.ctx, 'run', function (...args) {
    runs.push(args[0]);
    return Reflect.apply(run, this, args);
  });
  const posts = [];
  const post = B.postPlannedVariableValue;
  t.mock.method(B, 'postPlannedVariableValue', async function (...args) {
    const answer = await Reflect.apply(post, this, args);
    posts.push({ planned: args[1], answer });
    return answer;
  });
  const done = await pass(next, secretSpec(), { ...secretValue(), ...overwriteCopy });
  assert.equal(done.halt, null, done.halt && `${done.halt.code}: ${done.halt.message}`);
  assert.equal(done.sent.filter(isValuePost).length, 1, 'only the value, once');
  const valueRuns = runs.filter((r) => /^configuration value /.test(r.label));
  assert.equal(valueRuns.length, 1);
  assert.equal(posts.length, 1);
  return { pending, sent: done.sent, args: valueRuns[0], ...posts[0], realSet, firstSeen, seen };
}

test('a value-only completion hands its managed run a classifier that admits only that value row\'s own create', async (t) => {
  const c = await captureValueRun(t);
  const { classify, attempts: [claimed] } = c.args;
  assert.equal(claimed.token, c.pending.token);
  const valueRow = c.pending.rowProtocol.rows.find((r) => r.kind === VALUE_KIND);
  const rootId = c.pending.root.id;
  const base = c.realSet([{ token: claimed.token, planned: c.planned }]);
  const atUrl = (req, suffix) => req.url.replace(/\/environmentvariablevalues\?.*$/, suffix);

  const own = c.seen.find((r) => r.method === 'POST' && /\/environmentvariablevalues\?/.test(r.url));
  assert.ok(own, 'the value POST went through the run\'s classifier');
  // The value row is never part of the solution: neither the request the gate classified nor the one that left
  // carries the solution header.
  assert.deepEqual(Object.keys(own.headers || {}).filter((n) => SOLUTION_HEADER.test(n)), []);
  assert.deepEqual(Object.keys(c.sent.find(isValuePost).headers || {}).filter((n) => SOLUTION_HEADER.test(n)), []);
  const definition = c.firstSeen.find((r) => r.method === 'POST' && /\/environmentvariabledefinitions\?/.test(r.url));
  assert.ok(definition, 'the first build sent the definition through its create set');
  const ownBody = jsonOf(own.body);
  const member = c.planned.plan.members.find((m) => m.id === rootId);
  assert.ok(member, 'the plan adds the definition to the solution');
  const membership = {
    method: 'POST', url: atUrl(own, '/AddSolutionComponent'), headers: {},
    body: JSON.stringify({ ComponentId: rootId, ComponentType: member.componentType, SolutionUniqueName: SOL, AddRequiredComponents: false }),
  };
  const ownDescriptor = base(own);
  assert.ok(ownDescriptor, 'the base classifier names the value POST');
  const ownRow = ownDescriptor.rows[0];
  const describe = (over) => forged({ ...ownDescriptor, ...over });
  const describeRow = (over) => describe({ rows: [{ ...ownRow, ...over }] });

  // [case, request, what the base classifier answers, whether the run's classifier admits it]
  const table = [
    ['the value row\'s own create', own, 'rows', true],
    ['the definition POST', definition, 'rows', false],
    ['a PATCH of the definition', { method: 'PATCH', url: atUrl(own, `/environmentvariabledefinitions(${rootId})?$select=environmentvariabledefinitionid`), headers: { 'If-Match': 'W/"1"' }, body: JSON.stringify({ displayname: 'Key' }) }, null, false],
    ['the value create as a $batch constituent', { ...own, contentId: '1' }, null, false],
    ['the definition\'s solution membership', membership, 'effect', false],
    ['a value create of another id', { ...own, body: bodyLike(own.body, { ...ownBody, environmentvariablevalueid: OTHER_ID }) }, null, false],
    ['the value create carrying the solution header', { ...own, headers: { ...own.headers, 'MSCRM.SolutionUniqueName': SOL } }, null, false],
    ['the value row answered under another attempt\'s token', describe({ token: `${claimed.token}-other` }), 'forged', false],
    ['the value row answered under another key', describeRow({ key: `${ownRow.key}-other` }), 'forged', false],
    ['the value row answered under another id', describeRow({ id: OTHER_ID }), 'forged', false],
    ['the value row answered as another kind', describeRow({ kind: 'environmentVariable' }), 'forged', false],
    ['the value row answered with its own id in upper case', describeRow({ id: ownRow.id.toUpperCase() }), 'forged', true],
    ['the value row answered with a second row', describe({ rows: [ownRow, { ...ownRow }] }), 'forged', false],
    ['the value row answered as an effect', forged({ type: 'effect', token: claimed.token, kind: 'membership', id: valueRow.id }), 'forged', false],
    ['the definition answered as the one row', describeRow({ kind: 'environmentVariable', key: 'contoso_key', id: rootId }), 'forged', false],
  ];
  assert.equal(ownRow.kind, VALUE_KIND);
  assert.equal(ownRow.id, valueRow.id);
  for (const [name, req, baseSays, admitted] of table) {
    if (baseSays !== 'forged') {
      const b = base(req);
      assert.equal(b ? b.type : null, baseSays, `${name}: the base classifier`);
    }
    const out = classify(req);
    const expected = req && req[FORGED] ? req[FORGED] : base(req);
    if (admitted) assert.deepEqual(out, expected, `${name}: admitted as the base names it`);
    else assert.equal(out, null, `${name}: refused`);
  }
});

test('a value-only completion accepts only an empty answer or the value row it created', async (t) => {
  const c = await captureValueRun(t);
  const { acceptResult } = c.args;
  const id = c.pending.rowProtocol.rows.find((r) => r.kind === VALUE_KIND).id;
  // The SDK's client answers its envelope { status, headers, body }, so this check reads no row id from the real answer:
  // the gate itself proves the answered row (the descriptor's expectTable / expectKey) before the run is checked.
  assert.equal(c.answer.body.environmentvariablevalueid, id, 'the fake service answers the created row');
  const table = [
    ['the service\'s own answer', c.answer, true],
    ['the client\'s envelope around another row', { ...c.answer, body: { ...c.answer.body, environmentvariablevalueid: OTHER_ID } }, true],
    ['no answer', undefined, true],
    ['a null answer', null, true],
    ['an empty body', '', true],
    ['an object naming no row', {}, true],
    ['the created row', { environmentvariablevalueid: id }, true],
    ['the created row with its id in upper case', { environmentvariablevalueid: id.toUpperCase() }, true],
    ['another row', { environmentvariablevalueid: OTHER_ID }, false],
    ['an array', [], false],
    ['an array holding the created row', [{ environmentvariablevalueid: id }], false],
    ['an error body', { error: { code: '0x80040216', message: 'failed' } }, false],
    ['an error body naming the created row', { error: { code: '0x80040216' }, environmentvariablevalueid: id }, false],
    ['a text answer', 'created', false],
    ['a number', 0, false],
    ['false', false, false],
  ];
  for (const [name, answer, accepted] of table) assert.equal(acceptResult(answer), accepted, name);
});

// The value record the shared factories are made for, as the completion records its claim: the attempt token, the plan,
// and the value row's key and id.
function recordOf(c) {
  const [claimed] = c.args.attempts;
  const valueRow = c.pending.rowProtocol.rows.find((r) => r.kind === VALUE_KIND);
  return { token: claimed.token, planned: c.planned, key: valueRow.key, id: valueRow.id };
}
const ownValuePost = (c) => c.seen.find((r) => r.method === 'POST' && /\/environmentvariablevalues\?/.test(r.url));

test('the shared value factories decide every request and answer exactly as the completing build\'s run does', async (t) => {
  const c = await captureValueRun(t);
  const { classify, acceptResult } = c.args;
  const recorded = recordOf(c);
  const own = ownValuePost(c);
  const d = c.realSet([{ token: recorded.token, planned: c.planned }])(own);
  const row = d.rows[0];
  const requests = [
    ...c.firstSeen, ...c.seen,
    { ...own, contentId: '1' },
    { ...own, headers: { ...own.headers, 'MSCRM.SolutionUniqueName': SOL } },
    { ...own, body: bodyLike(own.body, { ...jsonOf(own.body), environmentvariablevalueid: OTHER_ID }) },
    ...[{ token: `${recorded.token}-other` }, { rows: [{ ...row, key: `${row.key}-other` }] }, { rows: [{ ...row, id: OTHER_ID }] },
      { rows: [{ ...row, kind: 'environmentVariable' }] }, { rows: [{ ...row, id: row.id.toUpperCase() }] }, { rows: [row, { ...row }] }]
      .map((over) => forged({ ...d, ...over })),
    forged({ type: 'effect', token: recorded.token, kind: 'membership', id: recorded.id }),
  ];
  const fromFactory = E.classifierFor(recorded);
  const decisions = requests.map((req) => {
    const out = fromFactory(req);
    assert.deepEqual(out, classify(req), `${req.method || 'forged'} ${req.url || ''}`);
    return out !== null;
  });
  assert.ok(decisions.includes(true) && decisions.includes(false), 'the requests reach both decisions');
  const answers = [c.answer, { ...c.answer, body: { ...c.answer.body, environmentvariablevalueid: OTHER_ID } }, undefined, null, '', {},
    { environmentvariablevalueid: recorded.id }, { environmentvariablevalueid: recorded.id.toUpperCase() }, { environmentvariablevalueid: OTHER_ID },
    [], [{ environmentvariablevalueid: recorded.id }], { error: { code: '0x80040216' } }, { error: { code: '0x80040216' }, environmentvariablevalueid: recorded.id },
    'created', 0, false];
  const accept = E.acceptValueResult(recorded);
  for (const answer of answers) assert.equal(accept(answer), acceptResult(answer), JSON.stringify(answer));
});

test('each value record gets its own classifier and answer check, made from the record as it was when asked', async (t) => {
  const c = await captureValueRun(t);
  const recorded = recordOf(c);
  const own = ownValuePost(c);
  const other = { ...recorded, token: `${recorded.token}-b`, id: OTHER_ID };
  const mine = E.classifierFor(recorded);
  const theirs = E.classifierFor({ ...recorded, token: other.token });
  assert.equal(mine(own).token, recorded.token);
  assert.deepEqual(theirs(own), c.realSet([{ token: other.token, planned: c.planned }])(own), 'the second record\'s own create passes under its token');
  assert.equal(E.classifierFor(other)(own), null, 'a record of another id refuses this row');
  assert.equal(E.acceptValueResult(other)({ environmentvariablevalueid: OTHER_ID }), true);
  assert.equal(E.acceptValueResult(other)({ environmentvariablevalueid: recorded.id }), false);
  assert.equal(E.acceptValueResult(recorded)({ environmentvariablevalueid: OTHER_ID }), false);

  const live = { ...recorded };
  const classify = E.classifierFor(live);
  const accept = E.acceptValueResult(live);
  Object.assign(live, { token: other.token, key: `${recorded.key}-other`, id: OTHER_ID, planned: null });
  assert.equal(classify(own).token, recorded.token, 'a later change to the record changes no decision');
  assert.equal(accept({ environmentvariablevalueid: recorded.id }), true);
});

test('the value completion takes its classifier and answer check from the shared factories, made once for its claim', async (t) => {
  const made = { classifierFor: [], acceptValueResult: [] };
  for (const name of Object.keys(made)) {
    const real = E[name];
    t.mock.method(E, name, (recorded) => {
      const fn = real(recorded);
      made[name].push({ recorded, fn });
      return fn;
    });
  }
  const c = await captureValueRun(t);
  const recorded = recordOf(c);
  for (const [name, member] of [['classifierFor', 'classify'], ['acceptValueResult', 'acceptResult']]) {
    assert.equal(made[name].length, 1, name);
    assert.equal(c.args[member], made[name][0].fn, `the run's ${member} is the factory's`);
    assert.deepEqual(made[name][0].recorded, recorded);
    assert.equal(made[name][0].recorded.planned, c.planned, 'the plan the value POST is sent from');
  }
});
