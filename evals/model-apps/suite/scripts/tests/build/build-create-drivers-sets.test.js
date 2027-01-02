'use strict'; // @test area=build layer=unit kind=behaviour
// The set drivers of the build root (scripts/host/build-create-drivers.js createSetDrivers) under the terminal authority
// (engine/gates/build-ports.js): every managed set of a lease is the lease context's one checked run (host/managed-checked-run.js)
// over the run's own set, opened from a view the drivers hold — never a view a caller hands, never the context's ambient `ctx.run`.
// C→M, the value path: claimed, judged, then the one value POST in a checked set beneath the lease's own configuration scope,
// handed only the private fixed send (`withoutSolution().post` over the set child's headerless connection), pinned at the wire.
// M→C, a protected create: the selected protected configuration port's own body, through its operation seam, for one minted
// operation with its own opener and continuation; the ids the family is handed are the operation's own.

// Today's executor is trapped before the context module is loaded (it keeps the function it was loaded with): a set the drivers
// ran through it would be counted.
const MCT = require('../../../../../../plugins/model-apps/scripts/host/managed-create-transport.js');
const realSet = MCT.runWithManagedCreateSet;
let todayCalls = 0;
MCT.runWithManagedCreateSet = function runWithManagedCreateSet(...args) {
  todayCalls += 1;
  return realSet.apply(this, args);
};

const test = require('node:test');
const assert = require('node:assert/strict');
const G = require('../helpers/gate-pairs.js');
const B = require('../../../../../../plugins/model-apps/scripts/host/configuration-create-bindings.js');
const E = require('../../../../../../plugins/model-apps/scripts/host/configuration-value-entrance.js');
const { readDeploymentBindings } = require('../../../../../../plugins/model-apps/scripts/host/configuration-artifacts.js');
const { configSpec, configHarness, withContext, configPass } = require('../helpers/protected-config-harness.js');
const { createTerminalAuthority, TERMINAL_CODES } = require('../../../../../../plugins/model-apps/engine/gates/build-ports.js');
const { createConfigurationOpener, createSetDrivers, familyAnswer } = require('../../../../../../plugins/model-apps/scripts/host/build-create-drivers.js');
const { sealOperationSeam } = require('../../../../../../plugins/model-apps/scripts/host/configuration-protected-sets.js');
const { mintOperation, enterOperation, leaseParent, isLeaseParent } = require('../../../../../../plugins/model-apps/engine/gates/build-operations.js');
const { checkedRunOf } = require('../../../../../../plugins/model-apps/scripts/host/managed-checked-run.js');

const KV = '/subscriptions/00000000-0000-4000-8000-000000000001/resourceGroups/rg/providers/Microsoft.KeyVault/vaults/vault-sample/secrets/key-sample';
const SPEC = configSpec({ customApis: [], environmentVariables: [{ schemaName: 'contoso_Key', type: 'secret' }] });
const bindings = () => ({ configurationBindings: readDeploymentBindings({ EnvironmentVariables: [{ SchemaName: 'contoso_Key', Value: KV }] }, SPEC) });
const completing = () => ({ ...bindings(), authorizedOverwrite: new Set(['environmentVariable:contoso_key']) });
const isValuePost = (r) => r.method === 'POST' && r.path.split('?')[0] === '/environmentvariablevalues';
const header = (r, name) => Object.entries(r.headers || {}).filter(([k]) => k.toLowerCase() === name.toLowerCase()).map(([, v]) => v);
const failure = (p) => Promise.resolve(p).then(() => null, (e) => e);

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

// A real gate run in its strict realm over the harness's org (helpers/gate-pairs.js explicitMode), its managed sets bound to
// `store` (none: unbound). Each view's `sdk` is the run's headerless SDK over that view.
function gateOver(h, { store = h.store } = {}) {
  const mode = G.explicitMode({ sdk: 'real', managedCreate: true });
  const client = mode.createClient(h.org.origin, { getToken: () => G.TOKEN, request: h.org.request, sleep: async () => {}, random: () => 0, now: () => 0 });
  const run = mode.runOf(client);
  if (store) run.bindManagedCreateStore(store);
  return { mode, run, view: mode.rootOf(client) };
}

// The lease's set drivers over that run, and the configuration port the real authority composes over them. `handed`: the
// connection each value POST was handed; `opened`: each configuration scope the lease's unary open opened.
function leaseOver(next, gate, { store = () => next.store, drivers = null } = {}) {
  const handed = [];
  const opened = [];
  const authority = createTerminalAuthority({ postValue: (dataverse, planned) => { handed.push(dataverse); return B.postPlannedVariableValue(dataverse, planned); }, deleteCode: B.DELETE_CODE });
  authority.bindValueEntrance({ classifierFor: E.classifierFor, acceptValueResult: E.acceptValueResult });
  const ready = () => true;
  const own = drivers || createSetDrivers({ opener: createConfigurationOpener({ run: gate.run, view: gate.view, ready }), ctx: next.ctx, provisionOf: (child) => child.sdk });
  const lease = {
    ready,
    store,
    managed: true,
    context: { claimValue: (token, asked) => next.ctx.claimValue(token, asked) },
    open: (fn) => own.open((cv) => { opened.push(cv); return fn(cv); }),
    valueSet: own.valueSet,
  };
  return { drivers: own, handed, opened, view: gate.view, parent: leaseParent(lease), port: authority.port(lease) };
}

test('C→M: the value is claimed, judged, then POSTed once in a checked set of the run beneath the lease\'s own configuration scope, through the fixed send — with Prefer and no solution header', async () => {
  const { h, pending } = await owedValue();
  const next = withContext(h);
  const gate = gateOver(h);
  const froms = [];
  const run = {
    configurationWrite: (...a) => gate.run.configurationWrite(...a),
    runManagedCreateSet: (from, set, fn) => { froms.push(from); return gate.run.runManagedCreateSet(from, set, fn); },
  };
  const { handed, opened, port } = leaseOver(next, { ...gate, run });
  next.ctx.configurationPort = { claimValue: port.claimValue, valueWrite: port.valueWrite };
  const today = todayCalls;
  const requests = await configPass(next, SPEC, completing());
  assert.equal(opened.length, 1);
  assert.deepEqual(froms, [opened[0]], 'the value set was opened beneath the lease\'s own configuration scope');

  const posts = requests.filter(isValuePost);
  assert.equal(posts.length, 1, 'the value, once');
  assert.deepEqual(header(posts[0], 'Prefer'), ['return=representation']);
  assert.deepEqual(header(posts[0], 'MSCRM.SolutionUniqueName'), [], 'the value row is never sent in the solution');
  const handoffs = gate.mode.trace.filter((l) => /^handoff POST \S+\/environmentvariablevalues\?/.test(l));
  assert.equal(handoffs.length, 1, 'the value POST left through the run\'s own connection, admitted by its set');
  assert.equal(todayCalls, today, 'today\'s executor was never reached');
  assert.equal(handed.length, 1);
  assert.deepEqual(Reflect.ownKeys(handed[0]), ['withoutSolution'], 'the send is handed the fixed connection only');
  assert.deepEqual(Reflect.ownKeys(handed[0].withoutSolution()), ['post']);
  assert.equal(h.store.readGroup('environmentVariable', 'contoso_key').pending, null, 'the attempt committed');
  assert.ok(next.ctx.facts(pending.token).some((f) => f.kind === 'environmentVariableValue' && f.outcome === 'acknowledged'), 'with the context\'s own recorded facts');
  const sent = h.org.requests.length;
  const kept = await failure(handed[0].withoutSolution().post('environmentvariablevalues', { value: 'kept' }));
  assert.equal(kept && kept.code, TERMINAL_CODES.REFUSED, 'a send kept past its value set');
  assert.equal(h.org.requests.length, sent, 'and nothing was sent');
});

test('C→M refusals before the value POST: another lease\'s scope, a retained scope, a set child stand-in, a run bound to another store or to none', async () => {
  // At the drivers: a scope they did not open, or one that has ended, is refused unsent; nothing is asked of the run.
  {
    const { h } = await owedValue();
    const next = withContext(h);
    const a = leaseOver(next, gateOver(h));
    const b = leaseOver(next, gateOver(h));
    let retained = null;
    const sent = h.org.requests.length;
    const never = () => { throw new Error('the set ran'); };
    const crossed = await failure(b.drivers.openC(a.parent, never));
    assert.equal(crossed && crossed.code, TERMINAL_CODES.REFUSED, 'another lease\'s parent is not this lease\'s parent');
    await a.drivers.openC(a.parent, async (cv) => {
      retained = cv;
      const other = await failure(b.drivers.valueSet(cv, {}, never));
      assert.equal(other && other.code, TERMINAL_CODES.REFUSED, 'a scope another lease\'s drivers opened');
    });
    for (const cv of [retained, {}, null, { dataverse: { post: never, patch: never } }]) {
      const e = await failure(a.drivers.valueSet(cv, {}, never));
      assert.equal(e && e.code, TERMINAL_CODES.REFUSED, 'a retained or foreign scope');
    }
    assert.equal(h.org.requests.length, sent, 'nothing was sent');
  }
  // Through the port: a run bound to another store, or to none, opens no set and sends no value.
  for (const which of ['another store', 'no store']) {
    const { h } = await owedValue();
    const other = which === 'another store' ? (await configHarness()).store : null;
    const next = withContext(h);
    const { port } = leaseOver(next, gateOver(h, { store: other }));
    next.ctx.configurationPort = { claimValue: port.claimValue, valueWrite: port.valueWrite };
    const mark = h.org.requests.length;
    await assert.rejects(configPass(next, SPEC, completing()));
    assert.deepEqual(h.org.requests.slice(mark).filter(isValuePost), [], `${which}: no value POST`);
    assert.ok(h.store.readGroup('environmentVariable', 'contoso_key').pending, `${which}: the value is still owed`);
  }
});

// A protected configuration pass over the run of `h`: its every protected create runs through the real authority over this lease's
// set drivers and the port the pass selects; the push is the lease's fixed push, a configuration scope opened beneath the
// operation's own set child, through the run's SDK there. The membership a create still owes is an ordinary set of the managed
// port, the same checked run over the run's set (its child offers post and patch). `altered(desc)` changes what the family's
// create hands the authority; `during(entry)` runs in the family's work before its own; `again`: the set opening is asked to
// open a second set for its operation. `log`: each set the authority opened, each push and its
// parent, each work the family was handed. The family is handed the driver's own answer (familyAnswer), as the configuration
// maker will hand it.
function protectedLease(h, { altered = (desc) => desc, during = null, again = false } = {}) {
  const gate = gateOver(h);
  const own = (child) => ({ dataverse: { post: (...a) => child.sdk.dataverse.post(...a), patch: (...a) => child.sdk.dataverse.patch(...a) } });
  const next = withContext(h, (ctx) => ({ set: (args, send) => checkedRunOf(ctx)(args, (set, fn) => gate.run.runManagedCreateSet(gate.view, set, fn), (child) => send(own(child))) }));
  const log = { opens: [], pushes: [], works: [], descs: [], again: [] };
  const authority = createTerminalAuthority({ postValue: B.postPlannedVariableValue, deleteCode: B.DELETE_CODE });
  let drivers = null;
  const lease = {
    live: true,
    ready: () => lease.live,
    store: () => h.store,
    managed: true,
    context: { claimValue: (token, asked) => next.ctx.claimValue(token, asked) },
    open: (fn) => drivers.open(fn),
    valueSet: (...a) => drivers.valueSet(...a),
    plainDriver: () => { throw new Error('a protected lease is never driven plain'); },
    protectedDriver: (op, opener, enter) => drivers.protectedDriver(op, opener, enter),
    openManagedSet: async (op, args, inner) => {
      log.opens.push(op);
      const first = drivers.openManagedSet(op, args, inner);
      if (again) log.again.push(await failure(drivers.openManagedSet(op, args, () => { throw new Error('a second set ran'); })));
      return first;
    },
    push: async (kind, id, parent) => {
      log.pushes.push({ kind, id, parent });
      return drivers.openC(parent, (cv) => cv.sdk.pushArtifact(kind, id));
    },
  };
  const terminal = authority.port(lease);
  const pc = next.protectedConfiguration;
  const port = (a) => {
    const p = pc.port(a);
    drivers = createSetDrivers({ opener: createConfigurationOpener({ run: gate.run, view: gate.view, ready: lease.ready }), ctx: next.ctx, provisionOf: (child) => child.sdk, port: p });
    return new Proxy(p, { get(t, k) {
      if (k !== 'run') return Reflect.get(t, k);
      return async (desc, fn) => {
        log.descs.push(desc);
        return familyAnswer(await terminal.creates.run(altered(desc), async (ids, grant, writer) => {
          const entry = { ids, grant, writer };
          log.works.push(entry);
          if (during) await during(entry);
          return fn(ids, grant, writer);
        }));
      };
    } });
  };
  const build = { ...next, sdk: gate.view.sdk, protectedConfiguration: { ...pc, port } };
  return { gate, next, log, lease, terminal, drivers: () => drivers, pass: (spec = configSpec()) => configPass(build, spec) };
}
test('a plain build composes its configuration opener and opens C with no managed create context; the checked drivers compose without one and refuse it not-composed at use, unsent, the operation unspent', async () => {
  const h = await configHarness();
  const gate = gateOver(h, { store: null });
  const lease = { ready: () => true };
  const opener = createConfigurationOpener({ run: gate.run, view: gate.view, ready: lease.ready });
  const sent = h.org.requests.length;
  assert.equal(await opener.openC(leaseParent(lease), async (cv) => (cv.sdk ? 'opened' : 'no sdk')), 'opened', 'C opens with no context at all');
  const port = {};
  sealOperationSeam(port, { managedPort: {} }, { run: () => { throw new Error('the seam ran'); }, update: () => { throw new Error('the seam ran'); } }, () => {});
  for (const ctx of [undefined, null, {}]) {
    const drivers = createSetDrivers({ opener, ctx, provisionOf: (child) => child.sdk, port });
    const never = () => { throw new Error('ran'); };
    await opener.openC(leaseParent(lease), async (cv) => {
      const e = await failure(drivers.valueSet(cv, {}, never));
      assert.equal(e && e.code, TERMINAL_CODES.NOT_COMPOSED, 'the value set');
    });
    const { op, pair } = mintOperation({ operation: 'create', mode: 'protected', lease, parent: lease, desc: { kind: 'customApi', key: 'k', childKeys: [] }, alive: () => true });
    const opener2 = pair('opener', never);
    const enter = pair('continuation', never);
    for (const call of [() => drivers.openManagedSet(op, {}, never), () => drivers.protectedDriver(op, opener2, enter)]) {
      const e = await failure(call());
      assert.equal(e && e.code, TERMINAL_CODES.NOT_COMPOSED);
    }
    assert.ok(enterOperation(op, { mode: 'protected', opener: opener2, continuation: enter }), 'the operation was not spent');
  }
  assert.equal(h.org.requests.length, sent, 'nothing was sent');
});

test('the plain parent: openC accepts the lease\'s own token while the lease is ready, beneath its bound view, and refuses unsent the lease itself, its view, a missing, foreign or closed parent — no fallback to the lease top', async () => {
  const h = await configHarness();
  const gate = gateOver(h, { store: null });
  const lease = { live: true, ready: () => lease.live };
  const other = { ready: () => true };
  const opener = createConfigurationOpener({ run: gate.run, view: gate.view, ready: lease.ready });
  const sent = h.org.requests.length;
  const token = leaseParent(lease);
  assert.ok(isLeaseParent(leaseParent(lease), lease.ready) && !isLeaseParent(token, () => true), 'a token is known by its own lease\'s liveness alone');
  const scopes = [];
  assert.equal(await opener.openC(token, async (cv) => { scopes.push(cv); return 'opened'; }), 'opened');
  assert.equal(await opener.open(async (cv) => { scopes.push(cv); return 'bound'; }), 'bound', 'the unary open is the same bound view');
  assert.ok(scopes.every((cv) => cv.sdk), 'a configuration scope of the run');
  const never = () => { throw new Error('the scope ran'); };
  for (const [what, from] of [['the lease', lease], ['its view', gate.view], ['missing', undefined], ['null', null], ['another lease\'s token', leaseParent(other)], ['a look-alike', Object.freeze(Object.create(null))]]) {
    const e = await failure(opener.openC(from, never));
    assert.equal(e && e.code, TERMINAL_CODES.REFUSED, what);
  }
  lease.live = false;
  for (const call of [() => opener.openC(token, never), () => opener.open(never)]) {
    const e = await failure(call());
    assert.equal(e && e.code, TERMINAL_CODES.REFUSED, 'a closed lease\'s parent');
  }
  assert.equal(h.org.requests.length, sent, 'nothing was sent');
});

const isApiPost = (line) => /^handoff POST \S+\/customapis\?/.test(line);

test('M→C: a protected create is the selected port\'s own body through its seam — one set of the run for its operation, one push beneath that set\'s own child, committed', async () => {
  const h = await configHarness();
  const l = protectedLease(h);
  const today = todayCalls;
  await l.pass();
  assert.equal(l.log.opens.length, 1, 'one set for the operation');
  assert.equal(l.log.pushes.length, 1, 'one push');
  assert.deepEqual(l.log.pushes.map((p) => p.kind), ['customApi']);
  assert.equal(l.log.pushes[0].id, l.log.works[0].ids.id, 'its target is the id the family was handed');
  assert.notEqual(l.log.pushes[0].parent, l.gate.view, 'beneath the set\'s child, never the lease\'s view');
  assert.equal(l.gate.mode.trace.filter(isApiPost).length, 1, 'the create left through the run, once');
  assert.equal(todayCalls, today, 'today\'s executor was never reached');
  const group = h.store.readGroup('customApi', 'contoso_calc');
  assert.equal(group.pending, null, 'the attempt committed');
  assert.ok(group.committed, 'and committed');
});

test('M→C: two same-row creates in two lineages interleave; an exchanged writer or grant is refused unsent, each genuine pair pushes once in its own set child, and neither acts again', async () => {
  const hs = [await configHarness(), await configHarness()];
  let release;
  const both = new Promise((resolve) => { release = resolve; });
  let entered = 0;
  const crossed = [];
  const leases = [];
  const during = (other) => async (entry) => {
    entered += 1;
    if (entered === 2) release();
    await both;
    const theirs = leases[other].log.works[0];
    for (const [writer, grant] of [[entry.writer, theirs.grant], [theirs.writer, entry.grant]]) crossed.push(await failure(writer.push(grant)));
  };
  leases.push(protectedLease(hs[0], { during: during(1) }), protectedLease(hs[1], { during: during(0) }));
  await Promise.all(leases.map((l) => l.pass()));
  assert.equal(crossed.length, 4);
  for (const e of crossed) assert.equal(e && e.code, TERMINAL_CODES.REFUSED, 'another operation\'s writer or grant');
  for (const [i, l] of leases.entries()) {
    assert.equal(l.log.opens.length, 1, 'one set each');
    assert.equal(l.log.pushes.length, 1, 'one push each');
    assert.equal(l.gate.mode.trace.filter(isApiPost).length, 1, 'each create left once, through its own run');
    assert.equal(hs[i].store.readGroup('customApi', 'contoso_calc').pending, null);
  }
  assert.notEqual(leases[0].log.pushes[0].parent, leases[1].log.pushes[0].parent, 'each in its own set child');
  assert.notEqual(leases[0].log.opens[0], leases[1].log.opens[0], 'each its own operation');
  // Retained after its operation: the writer and its grant, and the lease once it has ended.
  const [{ writer, grant }] = leases[0].log.works;
  assert.equal((await failure(writer.push(grant))).code, TERMINAL_CODES.REFUSED, 'a retained writer');
  leases[0].lease.live = false;
  const late = await failure(leases[0].terminal.creates.run(leases[0].log.descs[0], () => { throw new Error('ran'); }));
  assert.equal(late && late.code, TERMINAL_CODES.LEASE, 'an ended lease');
  assert.equal(leases[0].gate.mode.trace.filter(isApiPost).length, 1, 'nothing more left');
});

test('M→C: one set per operation; ids the operation does not own are refused before the family\'s work and nothing is pushed', async () => {
  {
    const h = await configHarness();
    const l = protectedLease(h, { again: true });
    await l.pass();
    assert.equal(l.log.again.length, 1);
    assert.equal(l.log.again[0] && l.log.again[0].code, TERMINAL_CODES.REFUSED, 'a second set for the operation');
    assert.equal(l.log.pushes.length, 1);
  }
  for (const altered of [(desc) => ({ ...desc, childKeys: [] }), (desc) => ({ ...desc, childKeys: [...(desc.childKeys || []), 'contoso_extra'] })]) {
    const h = await configHarness();
    const l = protectedLease(h, { altered });
    await assert.rejects(l.pass(), (e) => e.code === 'configuration-incomplete');
    assert.deepEqual(l.log.works, [], 'the family\'s work never ran');
    assert.deepEqual(l.log.pushes, []);
    assert.equal(l.gate.mode.trace.filter(isApiPost).length, 0, 'nothing was created');
  }
});

test('M→C at the driver: an exchanged opener or continuation is refused at entry and both stay unspent; a set for an operation not being driven is refused', async () => {
  const h = await configHarness();
  const l = protectedLease(h);
  await l.pass();
  const drivers = l.drivers();
  const lease = { ready: () => true };
  const ran = [];
  const mint = (name) => {
    const { op, pair } = mintOperation({ operation: 'create', mode: 'protected', lease, parent: lease, desc: l.log.descs[0], alive: () => true });
    return { op, opener: pair('opener', async () => { ran.push(`${name} opener`); }), continuation: pair('continuation', async () => { ran.push(`${name} continuation`); }) };
  };
  const a = mint('a');
  const b = mint('b');
  for (const [opener, continuation] of [[b.opener, a.continuation], [a.opener, b.continuation]]) {
    const e = await failure(drivers.protectedDriver(a.op, opener, continuation));
    assert.equal(e && e.code, TERMINAL_CODES.REFUSED);
  }
  assert.deepEqual(ran, [], 'nothing ran');
  assert.ok(enterOperation(a.op, { mode: 'protected', opener: a.opener, continuation: a.continuation }), 'the operation was not spent');
  await b.opener();
  await a.continuation();
  assert.deepEqual(ran, ['b opener', 'a continuation'], 'neither function was spent');
  const e = await failure(drivers.openManagedSet(b.op, {}, () => { throw new Error('ran'); }));
  assert.equal(e && e.code, TERMINAL_CODES.REFUSED, 'an operation that is not being driven');
});

test('the family is handed the protected driver\'s own answer, unnested, only for a push known done', () => {
  const result = { outcome: 'created', id: '3a1702cb-1136-59c6-96b3-52696e89c8a3', childIds: {}, result: {} };
  assert.equal(familyAnswer({ result, settled: 'done' }), result);
  for (const settled of ['nothing', 'unknown', undefined]) {
    assert.throws(() => familyAnswer({ result, settled }), (e) => e.code === 'create-outcome-unknown', String(settled));
  }
  for (const answer of [null, undefined, { settled: 'done' }, { result: null, settled: 'done' }]) {
    assert.throws(() => familyAnswer(answer), (e) => e.code === 'create-outcome-unknown');
  }
});
