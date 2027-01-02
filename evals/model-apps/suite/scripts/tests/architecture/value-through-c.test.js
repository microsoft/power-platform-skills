'use strict'; // @test area=architecture layer=root kind=behaviour
// A value-only completion (configuration-protected.js completeValueOnce) through a handed configuration port
// (`ctx.configurationPort`, the port a build root composes in engine/gates/build-ports.js): the value is claimed through the
// port, judged again from a fresh read, and its one POST is sent by the port's value write, inside the port's own
// configuration scope and value set, with the classifier and answer check the port makes from the claim it recorded. The
// completion hands the port nothing to decide with but a label. With no port handed, today's route is unchanged
// (configuration-value-entrance.test.js and configuration-protected.test.js pin it).
//
// The port here is the real terminal authority over a test lease: its value set is the completion's own managed run (the
// checked set the build already has), and its send is the private fixed one — the headerless value connection, offering
// only `withoutSolution().post` — as a build root hands it.

// The completion takes withConfigurationWrite when its module is first loaded, so the count is installed before anything
// requires it: a call made from the completion on the port's route is a scope the completion opened itself.
const T = require('../../../../../../plugins/model-apps/scripts/host/configuration-transport.js');
const realWrite = T.withConfigurationWrite;
const writesFromCompletion = [];
T.withConfigurationWrite = function withConfigurationWrite(...args) {
  if (/completeValueOnce/.test(new Error().stack)) writesFromCompletion.push(args);
  return realWrite.apply(this, args);
};

const test = require('node:test');
const assert = require('node:assert/strict');
const { readDeploymentBindings } = require('../../../../../../plugins/model-apps/scripts/host/configuration-artifacts.js');
const { createTerminalAuthority } = require('../../../../../../plugins/model-apps/engine/gates/build-ports.js');
const B = require('../../../../../../plugins/model-apps/scripts/host/configuration-create-bindings.js');
const E = require('../../../../../../plugins/model-apps/scripts/host/configuration-value-entrance.js');
const { configSpec, configHarness, withContext, configPass, shapeOf } = require('../helpers/protected-config-harness.js');
const { withManagedCreateSetView } = require('../../../../../../plugins/model-apps/scripts/host/managed-create-transport.js');
const { checkedRunOf } = require('../../../../../../plugins/model-apps/scripts/host/managed-checked-run.js');
const { protectedLeasePort } = require('../../../../../../plugins/model-apps/scripts/host/configuration-protected-sets.js');

const KV = '/subscriptions/00000000-0000-4000-8000-000000000001/resourceGroups/rg/providers/Microsoft.KeyVault/vaults/vault-sample/secrets/key-sample';
const SPEC = configSpec({ customApis: [], environmentVariables: [{ schemaName: 'contoso_Key', type: 'secret' }] });
const bindings = () => ({ configurationBindings: readDeploymentBindings({ EnvironmentVariables: [{ SchemaName: 'contoso_Key', Value: KV }] }, SPEC) });
// The failed push left the workspace copy as the SDK wrote it, so the completing build carries the maker's overwrite approval.
const completing = () => ({ ...bindings(), authorizedOverwrite: new Set(['environmentVariable:contoso_key']) });
const isValuePost = (r) => r.method === 'POST' && r.path.split('?')[0] === '/environmentvariablevalues';
const header = (r, name) => Object.entries(r.headers || {}).filter(([k]) => k.toLowerCase() === name.toLowerCase()).map(([, v]) => v);
const REAL_ENTRANCE = { classifierFor: E.classifierFor, acceptValueResult: E.acceptValueResult };

// A first build whose value POST the service refuses: the definition landed, and the attempt stays pending owing its value.
async function owedValue() {
  let refuse = true;
  const h = await configHarness({ intercept: (req) => (refuse && isValuePost(req) ? { statusCode: 400, body: { error: { code: '0x80072040', message: 'the Key Vault reference was refused' } } } : undefined) });
  await assert.rejects(configPass(h, SPEC, bindings()), (e) => e.code === 'configuration-incomplete');
  const pending = h.store.readGroup('environmentVariable', 'contoso_key').pending;
  assert.ok(pending, 'the value is owed');
  refuse = false;
  return { h, pending };
}

// The configuration port over a test lease of the completing build `next`; every step it takes is pushed to `events`.
function configurationPort(next, events, { send, claim } = {}) {
  const authority = createTerminalAuthority({ postValue: (dataverse, planned) => B.postPlannedVariableValue(dataverse, planned), deleteCode: B.DELETE_CODE });
  authority.bindValueEntrance(REAL_ENTRANCE);
  const scope = Object.freeze({ scope: 'configuration' });
  // The value's send leaves through the set's view of the build's SDK (withManagedCreateSetView), so the set rides on the request.
  const fixed = (view) => send || { dataverse: { withoutSolution: () => ({ post: (...a) => view(next.sdk).dataverse.withoutSolution().post(...a) }) } };
  // The scope's own configuration view (withConfigurationWriteView): the set's view is made over it, so a value request carries both.
  let writeView = null;
  const lease = {
    ready: () => true,
    store: () => next.store,
    managed: true,
    context: { claimValue: (token, asked) => { events.push('claim'); return claim ? claim(token, asked) : next.ctx.claimValue(token, asked); } },
    open: (fn) => { events.push('scope'); return T.withConfigurationWriteView((view) => { writeView = view; return fn(scope); }); },
    valueSet: (cv, args, sendFn) => {
      events.push(cv === scope ? 'set' : 'set outside the scope');
      return checkedRunOf(next.ctx)(args, withManagedCreateSetView, (view) => sendFn(fixed((target) => view(writeView(target))))).finally(() => events.push('set end'));
    },
  };
  const port = authority.port(lease);
  return Object.freeze({
    claimValue: port.claimValue,
    valueWrite: (claimed, terminal, opts) => { events.push(`write ${Reflect.ownKeys(opts).join(',')}`); return port.valueWrite(claimed, terminal, opts); },
  });
}

function watch(t, events) {
  const made = { byCaller: 0 };
  for (const name of ['classifierFor', 'acceptValueResult']) t.mock.method(E, name, (...a) => { made.byCaller += 1; return REAL_ENTRANCE[name](...a); });
  const observe = B.observe;
  t.mock.method(B, 'observe', function (...a) { events.push('observe'); return Reflect.apply(observe, this, a); });
  const post = B.postPlannedVariableValue;
  t.mock.method(B, 'postPlannedVariableValue', function (...a) { events.push('post'); return Reflect.apply(post, this, a); });
  return made;
}

// The halt of one configuration pass, with the typed stop of the item inside it.
async function haltOf(next) {
  const mark = next.org.requests.length;
  const halt = await configPass(next, SPEC, completing()).then(() => null, (e) => e);
  return { halt, text: halt ? `${halt.code} ${halt.message} ${JSON.stringify(halt.detail || halt.halt || {})}` : '', sent: next.org.requests.slice(mark).filter((r) => r.method !== 'GET') };
}

test('through a handed configuration port the value is claimed, judged again, then sent once by the port\'s value write inside its own scope and set', async (t) => {
  const { h, pending } = await owedValue();
  const events = [];
  const made = watch(t, events);
  const next = withContext(h);
  next.ctx.configurationPort = configurationPort(next, events);
  const writes = writesFromCompletion.length;
  const requests = await configPass(next, SPEC, completing());
  const at = events.indexOf('claim');
  assert.equal(events[at - 1], 'observe', 'judged from a fresh read before the claim');
  assert.deepEqual(events.slice(at), ['claim', 'observe', 'write label', 'scope', 'set', 'post', 'set end', 'observe'],
    'claimed, judged again, written by the port (handed only a label) inside its scope and value set, then observed to settle');
  assert.equal(made.byCaller, 0, 'the completion makes no classifier or answer check of its own on the port\'s route');
  assert.equal(writesFromCompletion.length, writes, 'nor opens a configuration scope of its own');
  const posts = requests.filter(isValuePost);
  assert.equal(posts.length, 1, 'the value, once');
  assert.deepEqual(header(posts[0], 'Prefer'), ['return=representation']);
  assert.deepEqual(header(posts[0], 'MSCRM.SolutionUniqueName'), [], 'the value row is never sent in the solution');
  assert.equal(h.store.readGroup('environmentVariable', 'contoso_key').pending, null, 'the attempt committed');
  assert.ok(next.ctx.facts(pending.token).some((f) => f.kind === 'environmentVariableValue' && f.outcome === 'acknowledged'), 'its facts are the context\'s');

  // Today's route over the same owed value sends the same requests in the same order.
  const today = await owedValue();
  const ambient = await configPass(withContext(today.h), SPEC, completing());
  assert.deepEqual(shapeOf(requests), shapeOf(ambient));
});

test('a lease\'s port made with its own configuration port completes the value through it, never through the context\'s, which it does not write', async (t) => {
  const { h } = await owedValue();
  const events = [];
  watch(t, events);
  const next = withContext(h);
  const trap = () => assert.fail('the context\'s configuration port was used');
  next.ctx.configurationPort = Object.freeze({ claimValue: trap, valueWrite: trap });
  const before = Reflect.ownKeys(next.ctx).map((k) => [k, Object.getOwnPropertyDescriptor(next.ctx, k)]);
  const bindings = { configurationPort: configurationPort(next, events), managedPort: { set: () => assert.fail('no ordinary set is owed') } };
  const pc = next.protectedConfiguration;
  const requests = await configPass({ ...next, protectedConfiguration: { ...pc, port: (a) => protectedLeasePort(pc, a, bindings) } }, SPEC, completing());
  assert.deepEqual(events.slice(events.indexOf('claim')), ['claim', 'observe', 'write label', 'scope', 'set', 'post', 'set end', 'observe']);
  assert.equal(requests.filter(isValuePost).length, 1);
  assert.equal(h.store.readGroup('environmentVariable', 'contoso_key').pending, null, 'the attempt committed');
  assert.deepEqual(Reflect.ownKeys(next.ctx).map((k) => [k, Object.getOwnPropertyDescriptor(next.ctx, k)]), before, 'nothing was written onto the context');
});
test('a claim the port refuses sends nothing: no scope, no set, no value POST, and the attempt stays pending', async (t) => {
  const { h, pending } = await owedValue();
  const events = [];
  watch(t, events);
  const next = withContext(h);
  next.ctx.configurationPort = configurationPort(next, events, { claim: () => { throw Object.assign(new Error('the value was, or may have been, sent'), { code: 'managed-settlement-pending' }); } });
  const { halt, sent } = await haltOf(next);
  assert.ok(halt, 'the pass halts');
  assert.deepEqual(events.filter((e) => e !== 'observe'), ['claim']);
  assert.deepEqual(sent.filter(isValuePost), []);
  assert.equal(h.store.readGroup('environmentVariable', 'contoso_key').pending.token, pending.token);
});

test('an incomplete configuration port is refused typed before anything is claimed or sent, never falling back to today\'s route', async (t) => {
  for (const [name, make] of [
    ['no members', () => ({})],
    ['no value write', (port) => ({ claimValue: port.claimValue })],
    ['no claim', (port) => ({ valueWrite: port.valueWrite })],
    ['not an object', () => 1],
  ]) {
    // eslint-disable-next-line no-await-in-loop
    const { h } = await owedValue();
    const events = [];
    const next = withContext(h);
    const claims = [];
    t.mock.method(next.ctx, 'claimValue', () => { claims.push(name); throw new Error('claimed outside the port'); });
    next.ctx.configurationPort = make(configurationPort(next, events));
    // eslint-disable-next-line no-await-in-loop
    const { halt, text, sent } = await haltOf(next);
    assert.ok(halt, name);
    assert.match(text, /create-port-value-incomplete/, name);
    assert.deepEqual(events, [], `${name}: the port is not used`);
    assert.deepEqual(claims, [], `${name}: nor today's claim`);
    assert.deepEqual(sent.filter(isValuePost), [], name);
  }
});

// Today's claim and run, watched: on the port's route neither may be reached, whatever the port answers.
function todayWatched(t, next) {
  const today = [];
  t.mock.method(next.ctx, 'claimValue', () => { today.push('claim'); throw new Error('claimed outside the port'); });
  const run = next.ctx.run;
  t.mock.method(next.ctx, 'run', function (...a) { today.push('run'); return Reflect.apply(run, this, a); });
  return today;
}

test('a claim answer that is not the claimed record and its terminal is refused typed: nothing falls back to today\'s claim, nothing is written or sent', async (t) => {
  for (const [name, answer] of [['nothing', undefined], ['null', null], ['empty', {}], ['claimed only', { claimed: { token: 'x' } }], ['terminal only', { terminal: {} }], ['not an object', 'claimed']]) {
    // eslint-disable-next-line no-await-in-loop
    const { h } = await owedValue();
    const next = withContext(h);
    const today = todayWatched(t, next);
    const asked = [];
    next.ctx.configurationPort = { claimValue: () => { asked.push('claim'); return answer; }, valueWrite: () => { asked.push('write'); return assert.fail('written'); } };
    // eslint-disable-next-line no-await-in-loop
    const { halt, text, sent } = await haltOf(next);
    assert.ok(halt, name);
    assert.match(text, /create-port-value-incomplete/, `${name}: ${text}`);
    assert.deepEqual([asked, today, sent.filter(isValuePost)], [['claim'], [], []], name);
  }
});

test('a value write answer that is not this context\'s own checked result is refused typed: never today\'s run, and no value is sent', async (t) => {
  const answers = [
    ['nothing', () => undefined],
    ['a look-alike', () => ({ value: undefined, error: null, localError: null, facts: [], checked: true })],
    ['a copy', (next) => checkedRunOf(next.ctx)({ attempts: [], label: 'other', acceptResult: () => true }, async () => ({ value: undefined, error: null, localError: null, facts: [] }), () => {}).then((a) => ({ ...a }))],
    ['another context\'s', (next) => checkedRunOf(withContext(next).ctx)({ attempts: [], label: 'other', acceptResult: () => true }, async () => ({ value: undefined, error: null, localError: null, facts: [] }), () => {})],
  ];
  for (const [name, answer] of answers) {
    // eslint-disable-next-line no-await-in-loop
    const { h } = await owedValue();
    const events = [];
    const next = withContext(h);
    const claimToday = next.ctx.claimValue;
    const port = configurationPort(next, events, { claim: (token, asked) => claimToday(token, asked) });
    const today = todayWatched(t, next);
    next.ctx.configurationPort = { claimValue: port.claimValue, valueWrite: () => { events.push('write'); return answer(next); } };
    // eslint-disable-next-line no-await-in-loop
    const { halt, text, sent } = await haltOf(next);
    assert.ok(halt, name);
    assert.match(text, /create-port-answer-invalid/, `${name}: ${text}`);
    assert.deepEqual([events, today, sent.filter(isValuePost)], [['claim', 'write'], [], []], name);
  }
});

test('the value is sent only through the private fixed send: a send offering a plain post and patch is refused and nothing leaves', async (t) => {
  const { h } = await owedValue();
  const events = [];
  watch(t, events);
  const next = withContext(h);
  const dv = next.sdk.dataverse;
  next.ctx.configurationPort = configurationPort(next, events, { send: { dataverse: { post: (...a) => dv.withoutSolution().post(...a), patch: (...a) => dv.patch(...a) } } });
  const { halt, sent } = await haltOf(next);
  assert.ok(halt);
  assert.deepEqual(sent.filter(isValuePost), []);
});

test('the build\'s managed create context never carries a configuration port of its own', async () => {
  const h = await configHarness();
  assert.equal('configurationPort' in h.ctx, false);
});
