'use strict'; // @test area=features layer=root kind=behaviour
// The configuration runtime's third argument: the write scope and edit terminal a build root's lease hands the engine body.
// Given, the runtime's context carries them (`write`, `edits`), so an edit of an existing row pushes through the lease's own
// terminal instead of the ambient scope (a default build refuses new child rows mixed with an edit, so the edit route that
// adds children is reached only under a create port: configuration-create-mixed-edit); omitted (today's route), nothing
// about the context or the requests changes. A
// view of literal null is the engine body on a plain lease: the build's options are never asked for a protected hookup.

const test = require('node:test');
const assert = require('node:assert/strict');
const { createConfigurationRuntime } = require('../../../../../../plugins/model-apps/scripts/host/configuration-build.js');
const { withConfigurationWrite } = require('../../../../../../plugins/model-apps/scripts/host/configuration-transport.js');
const { writeThroughChild } = require('../helpers/configuration-write-view.js');
const { API, configSpec, configHarness, shapeOf } = require('../helpers/protected-config-harness.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');

const { configurationIdentity: _optIn, ...PLAIN } = configSpec();
const plainSpec = (over = {}) => ({ ...PLAIN, ...over });
const DESCRIBED = { ...API, description: 'Adds two numbers' };

// A scope whose every read and use is noted: `write` runs its function in a send-once view, handing it the
// configuration-write child a lease's scope hands (its client: a new row posts through it); `edits.run` hands the
// pusher a writer that pushes the artifact, answering `{ result }` as the edit terminal does.
function scopeOver(h) {
  const log = [];
  const child = Object.freeze({ dataverse: h.sdk.dataverse.httpClient });
  const write = (fn) => { log.push('write'); return writeThroughChild(child, fn); };
  const edits = { run: (grant, through) => { log.push(`edit ${grant.kind} ${grant.key}`); return through({ push: () => h.sdk.pushArtifact(grant.kind, grant.id) }, grant).then((result) => ({ result })); } };
  const read = [];
  const scope = new Proxy({ write, edits }, { get(t, k) { read.push(k); return Reflect.get(t, k); } });
  return { log, read, scope, write, edits };
}
// Under a scope the create receipt's workspace comes from the build's options, never from the SDK's bridge.
const leaseOpts = (over = {}) => ({ workspaceDir: makeTempDir('engine-scope-'), ...over });
async function pass(h, spec, view, scope, opts = scope ? leaseOpts() : {}) {
  const mark = h.org.requests.length;
  const runtime = createConfigurationRuntime({ spec, sdk: h.sdk, opts, appUniqueName: 'contoso_configured' }, view, scope);
  await runtime.preflight();
  runtime.throwIfIncomplete(await runtime.apply('data-model'));
  return { runtime, requests: h.org.requests.slice(mark) };
}
const writesOf = (requests) => requests.filter((r) => r.method !== 'GET');
const edits = (requests) => shapeOf(writesOf(requests));

// Today's requests for an edit pass after a create pass, and the same two passes with the edit pass under a noted scope.
async function editPass(edit, scope) {
  const h = await configHarness();
  await pass(h, plainSpec(), undefined, undefined);
  return pass(h, plainSpec({ customApis: [edit] }), scope ? null : undefined, scope ? scope(h) : undefined);
}

test('under a given scope, an edit of an existing row pushes through the scope\'s edit terminal, with the requests today\'s route sends', async () => {
  const expected = edits((await editPass(DESCRIBED)).requests);
  let s;
  const { requests } = await editPass(DESCRIBED, (h) => (s = scopeOver(h)).scope);
  assert.deepEqual(s.log.filter((l) => l.startsWith('edit')), ['edit customApi contoso_calc']);
  assert.ok(s.log.includes('write'), 'its other writes run in the given scope');
  assert.deepEqual(edits(requests), expected);
  assert.deepEqual(s.read, ['write', 'edits'], 'each member read once, at the runtime\'s making');
});

test('under a given scope without an edit terminal, an edit is refused with nothing sent, never pushed in the scope alone', async () => {
  const h = await configHarness();
  await pass(h, plainSpec(), undefined, undefined);
  const mark = h.org.requests.length;
  const runtime = createConfigurationRuntime({ spec: plainSpec({ customApis: [DESCRIBED] }), sdk: h.sdk, opts: {}, appUniqueName: 'contoso_configured' }, null, { write: (fn) => writeThroughChild({ dataverse: h.sdk.dataverse.httpClient }, fn), edits: undefined });
  await runtime.preflight();
  const outcome = await runtime.apply('data-model');
  assert.deepEqual(outcome.outcome.refused.map((r) => `${r.kind} ${r.key} ${r.code}`), ['customApi contoso_Calc GATE_SCOPE_REFUSED']);
  assert.deepEqual(writesOf(h.org.requests.slice(mark)), []);
});

// The ambient scope handed as a build's own is not a scope of its own: that build, and every later one in the process, keeps
// today's route (an edit is pushed as today, never refused for want of an edit terminal).
test('handed the ambient scope as its own, a build keeps today\'s route, and so does a later build in the process', async () => {
  const expected = edits((await editPass(DESCRIBED)).requests);
  assert.deepEqual(edits((await editPass(DESCRIBED, () => ({ write: withConfigurationWrite, edits: undefined }))).requests), expected);
  assert.deepEqual(edits((await editPass(DESCRIBED)).requests), expected, 'a later build without a scope');
});

test('the scope lands on the context as its own non-enumerable `write` and `edits`, and never as its create port: the default build keeps its own new-row writer', async () => {
  const h = await configHarness();
  const s = scopeOver(h);
  const { runtime } = await pass(h, plainSpec(), null, s.scope);
  const { ctx } = runtime;
  for (const k of ['write', 'edits']) {
    const d = Object.getOwnPropertyDescriptor(ctx, k);
    assert.ok(d && 'value' in d && d.enumerable === false, k);
  }
  assert.deepEqual([ctx.write, ctx.edits], [s.write, s.edits]);
  assert.equal(ctx.creates, undefined, 'the scope is never the create port');
  assert.ok(ctx.createUnits, 'the default build keeps its stable-id create writer');
  assert.deepEqual(s.log.filter((l) => l.startsWith('edit')), [], 'a create is not an edit');
});

test('without a scope the context is today\'s: no `write`, no `edits`, the same requests', async () => {
  const h = await configHarness();
  const { runtime } = await pass(h, plainSpec(), undefined, undefined);
  assert.deepEqual(['write', 'edits'].filter((k) => Object.prototype.hasOwnProperty.call(runtime.ctx, k)), []);
  const other = await configHarness();
  const { runtime: given } = await pass(other, plainSpec(), null, scopeOver(other).scope);
  assert.deepEqual(Object.keys(given.ctx), Object.keys(runtime.ctx), 'the enumerable shape is today\'s');
});

test('the scope is the third argument only: the build\'s options are never asked for one, even when they carry one', async () => {
  const h = await configHarness();
  const s = scopeOver(h);
  for (const scope of [s.scope, undefined]) {
    const read = [];
    const opts = new Proxy(leaseOpts({ scope: s.scope, write: s.write, edits: s.edits }), { get(t, k) { read.push(k); return Reflect.get(t, k); } });
    const { runtime } = await pass(h, plainSpec(), scope ? null : undefined, scope, opts);
    assert.deepEqual(read.filter((k) => /scope|write|edits/i.test(String(k))), [], read.join(','));
    assert.equal(Object.prototype.hasOwnProperty.call(runtime.ctx, 'edits'), scope !== undefined);
  }
});

test('a view of null (the engine body on a plain lease) never asks the build\'s options for a protected hookup, its sweep or its obligations', async () => {
  const h = await configHarness();
  const trap = { port: () => assert.fail('a port was made'), sweep: () => assert.fail('the options\' sweep ran'), obligations: () => assert.fail('the options\' obligations were asked'), preflight: () => assert.fail('the options\' preflight ran') };
  const read = [];
  const opts = new Proxy(leaseOpts({ protectedConfiguration: trap }), { get(t, k) { read.push(k); return Reflect.get(t, k); } });
  const s = scopeOver(h);
  const { runtime } = await pass(h, plainSpec(), null, s.scope, opts);
  assert.ok(!read.includes('protectedConfiguration'), read.join(','));
  assert.ok(runtime.ctx.createUnits, 'the default build keeps its stable-id create writer');
  const mark = h.org.requests.length;
  const optedIn = createConfigurationRuntime({ spec: configSpec(), sdk: h.sdk, opts, appUniqueName: 'contoso_configured' }, null, s.scope);
  await assert.rejects(optedIn.preflight(), (err) => err.code === 'create-identity-unverified', 'an opted-in App Spec on a plain lease stops: nothing protected can be proved');
  assert.ok(!read.includes('protectedConfiguration'), read.join(','));
  assert.deepEqual(h.org.requests.slice(mark).filter((r) => r.method !== 'GET'), []);
});

// A write scope is the engine body's and comes with the view its lease carries (null on a plain lease, or the selected one). Handed
// alone, with no view, the runtime is refused before it reads anything of its parts or the build's options: it never falls back to the
// options' protected hookup under a lease's scope.
test('a scope handed with no view is refused before any part or option is read; null and no scope still make the runtime', async () => {
  const h = await configHarness();
  const s = scopeOver(h);
  const read = [];
  const noted = (label, target) => new Proxy(target, { get(t, k, r) { read.push(`${label}.${String(k)}`); return Reflect.get(t, k, r); }, has(t, k) { read.push(`${label} has ${String(k)}`); return Reflect.has(t, k); }, ownKeys(t) { read.push(`${label} keys`); return Reflect.ownKeys(t); } });
  const opts = noted('opts', leaseOpts());
  const parts = () => noted('parts', { spec: plainSpec(), sdk: h.sdk, opts, appUniqueName: 'contoso_configured' });
  assert.throws(() => createConfigurationRuntime(parts(), undefined, s.scope), (e) => e instanceof TypeError && e.code === 'not-composed' && /scope/.test(e.message));
  assert.deepEqual(read, [], 'nothing of the parts or the options read');
  assert.deepEqual(s.read, [], 'nor of the scope');
  createConfigurationRuntime(parts(), null, s.scope);
  assert.deepEqual(s.read, ['write', 'edits'], 'a plain lease\'s null view takes its scope');
  read.length = 0;
  createConfigurationRuntime(parts());
  assert.deepEqual(read.slice(0, 5), ['parts.spec', 'parts.sdk', 'parts.provision', 'parts.opts', 'parts.appUniqueName'], 'today\'s call is made as before');
  assert.throws(() => createConfigurationRuntime(undefined, undefined, s.scope), TypeError, 'with no parts either');
});