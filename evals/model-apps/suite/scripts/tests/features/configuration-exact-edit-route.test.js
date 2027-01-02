'use strict'; // @test area=features layer=root kind=behaviour
// The edit terminal's exact route: a protected exact edit (the selected protected port edits the kind itself) on the engine route. The configuration
// writer (configuration-artifacts.js) hands the lease's edit terminal (engine/gates/edit-writer.js `edits.run`) the item's
// `{kind, key, id}`, the id normalized, and never calls the port's own update itself: the terminal's exact route mints the
// operation, the protected driver runs the port's update and proves the row, and the writer's work places the plan's child ids,
// edits the workspace and makes its ONE push through `writer.push(grant)`, under the operation set's child. Driven here through
// the real runtime (configuration-build.js createEngineConfigurationRuntime), the real protected port as a lease selects it, the
// real set drivers and the real terminal authority, against a loopback org. Today's route is locked by exact-edit-route-lock.test.js.

require('../helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const G = require('../helpers/gate-pairs.js');
const B = require('../../../../../../plugins/model-apps/scripts/host/configuration-create-bindings.js');
const E = require('../../../../../../plugins/model-apps/scripts/host/configuration-value-entrance.js');
const { exactEditOf } = require('../../../../../../plugins/model-apps/engine/features/configuration/configuration-exact-edit.js');
const { createEngineConfigurationRuntime, createConfigurationRuntime } = require('../../../../../../plugins/model-apps/scripts/host/configuration-build.js');
const { API, SOL, configSpec, configHarness, configPass, shapeOf } = require('../helpers/protected-config-harness.js');
const { createTerminalAuthority } = require('../../../../../../plugins/model-apps/engine/gates/build-ports.js');
const { isLeaseParent } = require('../../../../../../plugins/model-apps/engine/gates/build-operations.js');
const { createConfigurationInput, selectedViewOf, selectLeasePort } = require('../../../../../../plugins/model-apps/scripts/host/build-create-drivers.js');
const { createTerminalOpener } = require('../../../../../../plugins/model-apps/engine/build/apply-lease-ports.js');

const GATE_REFUSAL = Symbol.for('power-platform-skills.gate-refusal');
const writes = (requests) => requests.filter((r) => r.method !== 'GET');
const guidless = (value) => JSON.parse(JSON.stringify(value).replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '<id>'));
const GONE = Object.freeze({ statusCode: 404, body: { error: { code: '0x80040217', message: 'Does Not Exist' } } });
const UNREADABLE = Object.freeze({ statusCode: 500, body: { error: { code: '0x80040216', message: 'unavailable' } } });
const described = (over = {}) => configSpec({ customApis: [{ ...API, description: 'Adds two numbers', ...over }] });
const withChild = () => described({ requestParameters: [...API.requestParameters, { uniqueName: 'B', type: 'string' }] });

// The Custom API bound by today's protected pass; then one root run over the same org and store, and `leaseOver` makes a lease of
// it as the root assembles one (exact-edit-authority.test.js boundVariable): its configuration input over one terminal authority,
// its protected port selected through the input once. `pushes` and `children` record each push's parent and each operation set's
// child at the lease the authority is handed; `ownPushes` each push the context's own SDK made.
async function bound({ intercept } = {}) {
  let hook = null;
  const h = await configHarness({ intercept: (req) => (hook ? hook(req) : intercept ? intercept(req) : undefined) });
  await configPass(h, configSpec());
  const mode = G.explicitMode({ sdk: 'real', managedCreate: true, solution: SOL });
  const client = mode.createClient(h.org.origin, { getToken: () => G.TOKEN, request: h.org.request, sleep: async () => {}, random: () => 0, now: () => 0 });
  const run = mode.runOf(client);
  run.bindManagedCreateStore(h.store);
  const root = mode.rootOf(client);
  const ownPushes = [];
  // The build body's SDK, the lease's: a push it makes itself (not the edit writer's) is recorded.
  const sdk = Object.create(root.sdk, { pushArtifact: { value: (...args) => { ownPushes.push(args); return root.sdk.pushArtifact(...args); } } });
  const leaseOver = (spec) => {
    const authority = createTerminalAuthority({ postValue: B.postPlannedVariableValue, deleteCode: B.DELETE_CODE });
    authority.bindValueEntrance({ classifierFor: E.classifierFor, acceptValueResult: E.acceptValueResult });
    const ready = () => true;
    const made = { pushes: [], children: [], lease: null };
    const port = (l) => {
      made.lease = Object.freeze({
        ...l,
        push: (kind, id, parent) => { made.pushes.push({ kind, id, parent }); return l.push(kind, id, parent); },
        openManagedSet: (op, args, inner) => l.openManagedSet(op, args, (child) => { made.children.push(child); return inner(child); }),
      });
      return authority.port(made.lease);
    };
    const terminal = createTerminalOpener({ port, ready, store: () => h.store, managed: true, context: { claimValue: (t, a) => h.ctx.claimValue(t, a) } });
    const pc = h.protectedConfiguration;
    const select = (given) => Object.freeze({ port: selectLeasePort(pc, { spec, dataverse: sdk.dataverse, solution: SOL, sdk }, given), preflight: pc.preflight, sweep: pc.sweep, obligations: pc.obligations, publicationHint: pc.publicationHint });
    made.input = createConfigurationInput({ run, view: root, ready, provisionOf: (c) => c.sdk, solutionOf: (c) => c.sdk, terminal, protectedContext: () => h.ctx, managed: true, plainCreates: () => assert.fail('a protected lease asks for no plain port'), select });
    made.ready = ready;
    return made;
  };
  // One data-model pass of the engine body's runtime over the lease: its selected view, its write scope and its edit terminal.
  const engine = async (spec, made = leaseOver(spec), entered = () => {}) => {
    const mark = h.org.requests.length;
    const runtime = createEngineConfigurationRuntime({ spec, sdk, opts: {}, appUniqueName: 'contoso_configured' }, selectedViewOf(made.input), { write: made.input.runC, edits: Object.freeze({ run: (target, work) => { entered(target); return made.input.edits.run(target, work); } }) });
    await runtime.preflight();
    const result = await runtime.apply('data-model');
    return { made, result, sent: h.org.requests.slice(mark) };
  };
  return { h, sdk, ownPushes, leaseOver, engine, hooked: (fn) => { hook = fn; } };
}

// Today's route for the same edit, on its own org: the requests it sends and its checked result.
async function today(spec) {
  const h = await configHarness();
  await configPass(h, configSpec());
  const mark = h.org.requests.length;
  const runtime = createConfigurationRuntime({ spec, sdk: h.sdk, opts: { protectedConfiguration: h.protectedConfiguration }, appUniqueName: 'contoso_configured' });
  await runtime.preflight();
  const result = await runtime.apply('data-model');
  return { result, sent: h.org.requests.slice(mark) };
}
const isRootRead = (id) => (r) => r.method === 'GET' && r.path.toLowerCase().startsWith(`/customapis(${id})`);
const beforeFirstWrite = (sent) => sent.slice(0, sent.findIndex((r) => r.method !== 'GET'));

test('the edit terminal\'s exact route: a protected exact edit on the engine route is ONE push through the edit writer, under its operation set\'s child, never the context\'s own push; it sends what today\'s route sends and keeps its checked result', async () => {
  for (const [label, spec] of [['root', described()], ['root and child', withChild()]]) {
    const t = await bound();
    const { made, result, sent } = await t.engine(spec);
    const was = await today(spec);
    assert.deepEqual(guidless(result.outcome), guidless(was.result.outcome), `${label}: the checked result`);
    assert.equal(result.outcome.saved.length, 1, label);
    assert.deepEqual(t.ownPushes, [], `${label}: the context's own push is never reached`);
    assert.equal(made.pushes.length, 1, `${label}: one push`);
    assert.equal(made.children.length, 1, `${label}: one operation set`);
    assert.equal(made.pushes[0].parent, made.children[0], `${label}: under that set's child`);
    assert.equal(isLeaseParent(made.pushes[0].parent, made.ready), false, `${label}: never under a parent token of the lease`);
    assert.deepEqual(shapeOf(writes(sent)), shapeOf(writes(was.sent)), `${label}: the writes today's route sends`);
    const id = result.outcome.saved[0].id.toLowerCase();
    // Proved by the port's own exact read: no GET of the row beyond the reads today's route makes.
    assert.equal(beforeFirstWrite(sent).filter(isRootRead(id)).length, beforeFirstWrite(was.sent).filter(isRootRead(id)).length, `${label}: no extra GET`);
  }
});

// After the port's own reads (at its first read of a child table), a newer read by the lease finds the row gone, removing every
// proof issued before it; then `reproof` decides who reads it again. The operation's own one keyed GET is then answered `answer`.
async function interleaved({ reproof, answer }) {
  const t = await bound();
  const spec = described();
  const made = t.leaseOver(spec);
  const sibling = t.leaseOver(spec);
  // Armed as the writer enters the edit terminal, so the interleaving runs inside the operation, after the port's own root read.
  let armed = false;
  let ran = false;
  let gone = false;
  let id = null;
  let from = null;
  const answers = [];
  t.hooked(async (req) => {
    if (armed && req.method === 'GET' && /^\/customapi(requestparameters|responseproperties)/i.test(req.path)) {
      armed = false;
      ran = true;
      gone = true;
      assert.equal((await made.lease.readRow('customApi', id)).status, 404);
      gone = false;
      if (reproof) {
        const by = reproof === 'own lease' ? made : sibling;
        assert.equal((await by.lease.readRow('customApi', id)).status, 200);
        assert.equal(by.lease.rowSeen('customApi', id), true, `the ${reproof}'s lineage holds a proof`);
      }
      if (answer) answers.push(answer);
    }
    if (gone && isRootRead(id)(req)) return GONE;
    return answers.length && isRootRead(id)(req) ? answers[0] : undefined;
  });
  // The sibling lease's terminal port opens at its first entrance; its row proof is then reachable as its lease's.
  await sibling.input.edits.run({ kind: 'noKind', id: '' }, async () => {}).catch(() => {});
  const r = await t.engine(spec, made, (target) => { id = target.id; armed = true; from = t.h.org.requests.length; });
  assert.equal(ran, true, 'the interleaving ran');
  return { t, made, id, ...r, inside: t.h.org.requests.slice(from) };
}

test('the edit terminal\'s exact route with no proof of its own makes exactly one keyed GET: a proof held by its lease\'s own lineage or by a sibling lease suppresses nothing', async () => {
  for (const reproof of ['own lease', 'sibling lease']) {
    const { t, made, id, result, inside } = await interleaved({ reproof });
    assert.equal(result.outcome.saved.length, 1, reproof);
    assert.equal(beforeFirstWrite(inside).filter(isRootRead(id)).length, 4, `${reproof}: the port's read, the newer absent read, the re-read and the operation's own GET`);
    assert.equal(made.pushes.length, 1, reproof);
    assert.deepEqual(t.ownPushes, [], reproof);
  }
});

test('the edit terminal\'s exact route on a row nothing proves is refused unsent: gone or unreadable at its one keyed GET, the item is refused, nothing is pushed or written', async () => {
  for (const [what, answer] of [['gone', GONE], ['unreadable', UNREADABLE], ['re-proved only by a sibling lease, then gone', GONE]]) {
    const { t, made, result, sent } = await interleaved({ answer, reproof: what.startsWith('re-proved') ? 'sibling lease' : null });
    assert.deepEqual(guidless(result.outcome.refused), [{ kind: 'customApi', key: 'contoso_Calc', id: '<id>', code: 'GATE_SCOPE_REFUSED' }], what);
    assert.deepEqual(result.outcome.unknown, [], what);
    assert.equal(made.pushes.length + made.children.length, 0, `${what}: no push, no set`);
    assert.deepEqual(t.ownPushes, [], what);
    assert.deepEqual(writes(sent), [], `${what}: nothing written`);
  }
});

// The only pin on the id's normalization (real ids already arrive lowercase, so the loopback tests above cannot see it): keep it.
test('the edit terminal\'s exact route hands the terminal the item\'s own key and its normalized id, and the work gets the push only from an exact route\'s plan', async () => {
  const pass = { pushThrough: (writer, grant) => writer.push(grant), unsentAsGate: (e) => e, refuseUnsent: (m) => { throw Object.defineProperty(Object.assign(new Error(m), { code: 'GATE_SCOPE_REFUSED' }), GATE_REFUSAL, { value: { sentBefore: 0 } }); } };
  const targets = [];
  const grants = [];
  const exact = { run: async (target, work) => { targets.push(target); return { result: await work({ push: (g) => { grants.push(g); return 'pushed'; } }, 'g', Object.freeze({ childIds: { b: 'x' } })) }; } };
  const seen = [];
  const answer = await exactEditOf(exact, pass).update({ kind: 'customApi', key: 'contoso_Calc', id: '{3A1702CB-1136-59C6-96B3-52696E89C8A3}' }, async (plan, push) => { seen.push(plan); return push(); });
  assert.deepEqual(targets, [{ kind: 'customApi', key: 'contoso_Calc', id: '3a1702cb-1136-59c6-96b3-52696e89c8a3' }]);
  assert.deepEqual([answer, grants, seen], [{ result: 'pushed' }, ['g'], [{ childIds: { b: 'x' } }]]);
  // A terminal that took its ordinary route (no plan) is refused unsent: the work never pushes without the operation's plan.
  const ordinary = { run: async (target, work) => ({ result: await work({ push: () => assert.fail('pushed') }, undefined) }) };
  const e = await exactEditOf(ordinary, pass).update({ kind: 'customApi', key: 'contoso_Calc', id: 'not-a-guid' }, async () => assert.fail('the work ran')).then(() => null, (error) => error);
  assert.equal(e && e.code, 'GATE_SCOPE_REFUSED');
});
