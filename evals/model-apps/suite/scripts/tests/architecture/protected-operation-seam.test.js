'use strict'; // @test area=architecture layer=root kind=behaviour
// The per-operation seam of a protected configuration port (configuration-protected-sets.js protectedOperationSeam): a build
// root's driver runs the port's own create or exact edit with the operation's opener, which runs that operation's PRIMARY
// push set and hands its entry one grant. Only the primary set opens through it, once; the solution membership an edit
// still owes and a rule's publication are ordinary sets through the managed port (`ctx.managedPort.set`), never the opener.
// The seam is not on the port: the port's own `run` and `update` under a handed port are still refused unsent, whatever
// they are given, and with no port they are today's.

const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { API, configSpec, configHarness, withContext, configPass, shapeOf, savedUnpublishedRule } = require('../helpers/protected-config-harness.js');
const { withManagedCreateSetView } = require('../../../../../../plugins/model-apps/scripts/host/managed-create-transport.js');
const { sendingIn } = require('../helpers/sdk-views.js');
const { protectedOperationSeam, protectedLeasePort } = require('../../../../../../plugins/model-apps/scripts/host/configuration-protected-sets.js');
const { createEngineConfigurationRuntime } = require('../../../../../../plugins/model-apps/scripts/host/configuration-build.js');
const { checkedRunOf } = require('../../../../../../plugins/model-apps/scripts/host/managed-checked-run.js');

const ADDS_A_CHILD = { ...API, description: 'Adds two numbers', requestParameters: [...API.requestParameters, { uniqueName: 'B', type: 'string' }] };
const failureText = (err) => `${err && err.code} ${err && err.message} ${JSON.stringify(err)}`;
const writesOf = (requests) => requests.filter((r) => r.method !== 'GET').map((r) => `${r.method} ${r.path}`);

// A managed port whose ordinary sets run through the context's own run, handing the send a child of its own client (bound
// before anything watches the configuration step's connection). `sets`: each set's label and argument names; `sent`: its
// requests.
function portOver() {
  const own = {};
  const sets = [];
  const sent = [];
  const dataverse = {
    post: (p, ...rest) => { sent.push(`POST ${String(p).split('?')[0]}`); return own.post(p, ...rest); },
    patch: (p, ...rest) => { sent.push(`PATCH ${String(p).split('?')[0]}`); return own.patch(p, ...rest); },
  };
  return { sets, sent, make: (ctx, h) => {
    const base = { get: h.sdk.dataverse.get.bind(h.sdk.dataverse), post: h.sdk.dataverse.post.bind(h.sdk.dataverse), patch: h.sdk.dataverse.patch.bind(h.sdk.dataverse) };
    // The set's requests leave through the view its run hands (managed-create-context.js run), so they are in that set.
    return { set: (args, send) => { sets.push([args.label, Object.keys(args).sort().join(',')]); return ctx.run(args, (view) => { Object.assign(own, view(base)); return send({ dataverse }); }); } };
  } };
}
function watchConnection(h) {
  const writes = [];
  for (const m of ['post', 'patch', 'delete']) {
    const real = h.sdk.dataverse[m].bind(h.sdk.dataverse);
    h.sdk.dataverse[m] = (p, ...rest) => { writes.push(`${m.toUpperCase()} ${String(p).split('?')[0]}`); return real(p, ...rest); };
  }
  return writes;
}

// The operation's opener a root's driver would hand: it strips the link's private `artifact`, mints one grant, and runs the
// set through the context's one checked-set implementation with today's executor (`inSet`). `log.opens`: what each opening was given;
// `answer`, when a function, answers in the set's place (h, set, inner, grant).
// Today's executor: the set's view, carried by every view the body makes of the context's SDK while it runs.
const inSet = (h) => (set, fn) => withManagedCreateSetView(set, (view) => sendingIn(h.sdk, view, fn));
function opener(h, log, answer = null) {
  return (args, inner) => {
    const { artifact, ...set } = args;
    const grant = Object.freeze({ grant: log.opens.length + 1 });
    log.opens.push({ label: args.label, names: Object.keys(args).sort().join(','), artifact, grant, portThen: h.ctx.managedPort });
    if (typeof answer === 'function') return answer(h, set, inner, grant);
    if (answer) return answer;
    return checkedRunOf(h.ctx)(set, inSet(h), () => inner(grant));
  };
}
// The build's own configuration pass, with every protected create and edit driven through the seam of the port the pass
// selects (the same port as its preflight and resolve): `how` is 'seam', or 'public' to call the port's own method with an
// opener as an extra argument.
function driven(h, log, { how = 'seam', answer = null } = {}) {
  const pc = h.protectedConfiguration;
  const port = (a) => {
    const p = pc.port(a);
    log.ports.push(p);
    const seam = protectedOperationSeam(p);
    const enter = (fn) => (ids, g) => { log.enters.push({ ids, g, portThen: h.ctx.managedPort }); return fn(ids); };
    return new Proxy(p, { get(t, k) {
      if (k !== 'run' && k !== 'update') return Reflect.get(t, k);
      if (how === 'public') return (op, fn) => t[k](op, fn, opener(h, log, answer));
      return (op, fn) => seam[k](op, opener(h, log, answer), enter(fn));
    } });
  };
  return { ...h, protectedConfiguration: { ...pc, port } };
}
const newLog = () => ({ opens: [], enters: [], ports: [] });

async function today() {
  const h = await configHarness();
  const created = await configPass(h, configSpec());
  const edited = await configPass(h, configSpec({ customApis: [ADDS_A_CHILD] }));
  return shapeOf([...created, ...edited]);
}

test('under a handed port, a protected create and an edit push their primary set through the operation\'s opener with one grant each; the edit\'s membership is its own ordinary set through the port', async () => {
  const expected = await today();
  const h = await configHarness();
  const port = portOver();
  const later = withContext(h, port.make);
  const managedPort = later.ctx.managedPort;
  const log = newLog();
  const run = driven(later, log);
  const writes = watchConnection(later);
  const created = await configPass(run, configSpec());
  const edited = await configPass(run, configSpec({ customApis: [ADDS_A_CHILD] }));
  assert.deepEqual(h.org.unexpected, []);
  assert.deepEqual(shapeOf([...created, ...edited]), expected, 'the same requests, in the same order, as today');
  assert.deepEqual(log.opens.map((o) => [o.label, o.names, o.artifact.kind]), [
    ['configuration create customApi contoso_calc', 'acceptResult,artifact,attempts,classify,deleteCode,label', 'customApi'],
    ['configuration edit customApi contoso_calc', 'acceptResult,artifact,attempts,batch,classify,deleteCode,label', 'customApi'],
  ], 'one opening per operation: its primary set, with the link\'s artifact');
  const ids = log.enters.map((e) => e.ids.id).filter(Boolean);
  assert.equal(log.opens[0].artifact.id, ids[0], 'the create\'s artifact is its planned root id');
  assert.deepEqual(log.enters.map((e) => e.g), log.opens.map((o) => o.grant), 'each entry got its own opening\'s one grant, once');
  assert.ok(Object.keys(log.enters[1].ids.childIds).length > 0, 'the edit\'s entry gets its planned new child ids');
  assert.deepEqual(port.sets, [
    ['configuration create customApi contoso_calc', 'attempts,classify,deleteCode,label'],
    ['configuration edit customApi contoso_calc', 'attempts,batch,classify,deleteCode,label'],
  ], 'each membership is a later ordinary set of its own through the port, with no grant, link or result check');
  const members = writesOf([...created, ...edited]).filter((w) => w === 'POST /AddSolutionComponent');
  assert.ok(members.length >= 2);
  assert.deepEqual(port.sent, members, 'every membership request the passes made went through the port\'s child');
  assert.ok(!writes.includes('POST /AddSolutionComponent'), 'never on the configuration step\'s connection');
  assert.ok([...log.opens, ...log.enters].every((x) => x.portThen === managedPort), 'the context keeps its own port throughout');
  assert.equal(later.ctx.managedPort, managedPort);
});

test('the seam is not on the port: its own run and update under a handed port are refused unsent, whatever extra argument they get', async () => {
  for (const spec of [null, configSpec({ customApis: [ADDS_A_CHILD] })]) {
    const h = await configHarness();
    if (spec) await configPass(h, configSpec());
    const port = portOver();
    const later = withContext(h, port.make);
    const log = newLog();
    const writes = watchConnection(later);
    const mark = h.org.requests.length;
    let failure = null;
    await configPass(driven(later, log, { how: 'public' }), spec || configSpec()).catch((err) => { failure = err; });
    assert.match(failureText(failure), /\(create-port-set-unsupported\)/, failureText(failure));
    assert.deepEqual([log.opens, writesOf(h.org.requests.slice(mark)), writes, port.sets], [[], [], [], []], 'nothing opened or sent');
    const names = Object.getOwnPropertyNames(log.ports[0]);
    assert.deepEqual(Object.getOwnPropertySymbols(log.ports[0]), []);
    assert.ok(names.every((n) => !/seam|open|grant/i.test(n)), names.join(','));
  }
});

test('the seam refuses, unsent, a port it did not make, a missing opener or entry, and a context with no handed port', async () => {
  for (const notPort of [undefined, null, {}, { run() {}, update() {} }, 'port']) assert.throws(() => protectedOperationSeam(notPort), TypeError);
  const h = await configHarness();
  const cases = [
    ['no opener', withContext(h, portOver().make), (seam, fn) => seam.run({ kind: 'customApi', key: 'contoso_Calc' }, null, fn), TypeError],
    ['no entry', withContext(h, portOver().make), (seam) => seam.run({ kind: 'customApi', key: 'contoso_Calc' }, () => assert.fail('opened'), 'enter'), TypeError],
    ['no port', withContext(h, null), (seam, fn) => seam.run({ kind: 'customApi', key: 'contoso_Calc' }, () => assert.fail('opened'), fn), /create-port-seam-unhanded/],
  ];
  for (const [name, later, call, expected] of cases) {
    const mark = h.org.requests.length;
    let failure = null;
    const pc = later.protectedConfiguration;
    const seamed = (seam) => (op, fn) => call(seam, fn).catch((err) => { failure = err; throw err; });
    const run = { ...later, protectedConfiguration: { ...pc, port: (a) => { const p = pc.port(a); const seam = protectedOperationSeam(p); return new Proxy(p, { get: (t, k) => (k === 'run' ? seamed(seam) : Reflect.get(t, k)) }); } } };
    await configPass(run, configSpec()).catch(() => {});
    if (expected === TypeError) assert.ok(failure instanceof TypeError, `${name}: ${failureText(failure)}`);
    else assert.match(failureText(failure), expected, name);
    assert.deepEqual(writesOf(h.org.requests.slice(mark)), [], `${name}: nothing sent`);
  }
});

test('an opener whose answer is not a checked result this context ran stops the create typed; it is never taken for a created one', async () => {
  const forgedChecked = { value: undefined, error: null, localError: null, facts: [], checked: true };
  const copied = async (h, set, inner, grant) => ({ ...(await checkedRunOf(h.ctx)(set, inSet(h), () => inner(grant))) });
  // A checked result another context's own run produced (a set of no attempt, accepted): genuine, but not this context's.
  const another = (h) => checkedRunOf(withContext(h, null).ctx)({ attempts: [], label: 'another', acceptResult: () => true }, async () => ({ value: undefined, error: null, localError: null, facts: [] }), () => {});
  for (const answer of [Promise.resolve(undefined), Promise.resolve({ value: 1 }), Promise.resolve({ checked: 'true' }), Promise.resolve({ checked: true }), Promise.resolve(forgedChecked), copied, another]) {
    const h = await configHarness();
    const port = portOver();
    const later = withContext(h, port.make);
    const log = newLog();
    const mark = h.org.requests.length;
    let failure = null;
    await configPass(driven(later, log, { answer }), configSpec()).catch((err) => { failure = err; });
    assert.match(failureText(failure), /create-port-answer-invalid/, failureText(failure));
    assert.equal(log.opens.length, 1);
    assert.deepEqual(writesOf(h.org.requests.slice(mark)).filter((w) => w === 'POST /AddSolutionComponent'), [], 'no membership for a create nobody checked');
    assert.deepEqual(port.sets, []);
  }
});

// An opener that throws or rejects ran no set: its failure is the push's local error, so the create's own refused path
// releases the attempt (nothing is left durably sending) and nothing is sent.
test('an opener that throws or rejects is the push\'s local failure: the attempt is released, not left sending, and nothing is sent', async () => {
  const broke = () => Object.assign(new Error('the opener broke'), { code: 'opener-broke' });
  for (const answer of [() => { throw broke(); }, () => Promise.reject(broke())]) {
    const h = await configHarness();
    const port = portOver();
    const later = withContext(h, port.make);
    const log = newLog();
    const mark = h.org.requests.length;
    let failure = null;
    await configPass(driven(later, log, { answer }), configSpec()).catch((err) => { failure = err; });
    assert.ok(failure, 'the create does not succeed');
    assert.equal(log.opens.length, 1);
    assert.deepEqual(writesOf(h.org.requests.slice(mark)), [], 'nothing sent');
    assert.doesNotMatch(JSON.stringify(h.store.snapshot()), /"phase":"sending"/, 'the attempt was released');
    assert.deepEqual(port.sets, []);
  }
});

test('the entry the opener is handed runs once, only while that opener is pending: a second or a late call is refused and sends nothing', async () => {
  // A second call inside the set.
  {
    const h = await configHarness();
    const later = withContext(h, portOver().make);
    const log = newLog();
    let second = null;
    const answer = (hh, set, inner, grant) => checkedRunOf(hh.ctx)(set, inSet(hh), async () => {
      const first = await inner(grant);
      second = await Promise.resolve().then(() => inner(grant)).then(() => 'entered again', (err) => err.code);
      return first;
    });
    await configPass(driven(later, log, { answer }), configSpec());
    assert.equal(second, 'create-port-opener-spent');
    assert.equal(log.enters.length, 1);
  }
  // A call after the opener settled (it never entered).
  {
    const h = await configHarness();
    const later = withContext(h, portOver().make);
    const log = newLog();
    let saved = null;
    const answer = (hh, set, inner) => { saved = inner; return checkedRunOf(hh.ctx)(set, inSet(hh), () => undefined); };
    await configPass(driven(later, log, { answer }), configSpec()).catch(() => {});
    const mark = h.org.requests.length;
    const late = await Promise.resolve().then(() => saved({ grant: 'late' })).then(() => 'entered late', (err) => err.code);
    assert.equal(late, 'create-port-opener-spent');
    assert.deepEqual([log.enters.length, writesOf(h.org.requests.slice(mark))], [0, []], 'no entry and nothing sent');
  }
});

test('an operation\'s opener is spent once: a second opening is refused and only one push runs', async () => {
  const { sealOperationSeam } = require('../../../../../../plugins/model-apps/scripts/host/configuration-protected-sets.js');
  const port = {};
  let current = null;
  const opened = [];
  sealOperationSeam(port, { managedPort: {} }, {
    run: (op, enter) => { const open = current; return [open({ label: 'first' }, enter), open({ label: 'second' }, enter)]; },
    update: () => assert.fail('not this body'),
  }, (open) => { current = open; });
  const [first, second] = protectedOperationSeam(port).run({}, (args) => { opened.push(args.label); return undefined; }, () => {});
  await assert.rejects(second, (err) => err.code === 'create-port-opener-spent');
  assert.equal((await first).localError.code, 'create-port-answer-invalid');
  assert.deepEqual(opened, ['first']);
  assert.equal(current, null, 'the body\'s opener is taken back once it returns');
});

test('after a seam call, the port\'s own run is refused unsent again: the opener is never left behind for it', async () => {
  const h = await configHarness();
  const later = withContext(h, portOver().make);
  const log = newLog();
  await configPass(driven(later, log), configSpec());
  assert.equal(log.opens.length, 1);
  const mark = h.org.requests.length;
  let failure = null;
  await Promise.resolve().then(() => log.ports[0].run({ kind: 'customApi', key: 'contoso_Calc' }, () => assert.fail('entered'))).catch((err) => { failure = err; });
  assert.match(failureText(failure), /create-port-set-unsupported/, failureText(failure));
  assert.equal(log.opens.length, 1);
  assert.deepEqual(writesOf(h.org.requests.slice(mark)), []);
});
// A build lease's own bindings, as its root hands them to the port it selects (protectedLeasePort): the managed port's
// ordinary sets through a child of the harness's client (portOver), and a configuration port that this create / edit never
// reaches. The shared context keeps the port it was given (`ctxPort`, possibly none), which no lease's work may use.
function leaseOver(h) {
  const port = portOver();
  const set = port.make(h.ctx, h).set;
  const value = () => assert.fail('the lease\'s value port is not this operation\'s');
  return { ...port, bindings: { configurationPort: { claimValue: value, valueWrite: value }, managedPort: { set } } };
}
// One configuration pass whose port is the lease's (selected through the private accessor), every protected create and edit
// driven through that port's seam; `sink`, when given, is the edit's proof sink.
// `make(pc, a)`, when given, makes the port in the accessor's place.
function leased(h, log, bindings, { answer = null, sink, make = (pc, a) => protectedLeasePort(pc, a, bindings) } = {}) {
  const pc = h.protectedConfiguration;
  const port = (a) => {
    const p = make(pc, a);
    log.ports.push(p);
    const seam = protectedOperationSeam(p);
    const enter = (fn) => (ids, g) => { log.enters.push({ ids, g, portThen: h.ctx.managedPort }); return fn(ids); };
    return new Proxy(p, { get(t, k) {
      if (k === 'run') return (op, fn) => seam.run(op, opener(h, log, answer), enter(fn));
      if (k === 'update') return (op, fn) => seam.update(op, opener(h, log, answer), enter(fn), sink);
      return Reflect.get(t, k);
    } });
  };
  return { ...h, protectedConfiguration: { ...pc, port } };
}
const ownShape = (o) => Reflect.ownKeys(o).map((k) => [k, Object.getOwnPropertyDescriptor(o, k)]);

test('a lease\'s port runs its create and exact edit through that lease\'s own bindings, taken as it is made: the shared context keeps its own port, is never written, and a retry in another lease sees only its own', async () => {
  const expected = await today();
  const h = await configHarness();
  const ctxPort = portOver();
  const later = withContext(h, ctxPort.make);
  const before = ownShape(later.ctx);
  const [a, broken, b] = [leaseOver(later), leaseOver(later), leaseOver(later)];
  const log = newLog();
  const created = await configPass(leased(later, log, a.bindings), configSpec());
  // A later change to the lease's own objects is not seen by the port already made from them.
  a.bindings.managedPort.set = () => assert.fail('the lease\'s object was read again');
  const fail = () => Promise.reject(Object.assign(new Error('the opener broke'), { code: 'opener-broke' }));
  await assert.rejects(configPass(leased(later, log, broken.bindings, { answer: fail }), configSpec({ customApis: [ADDS_A_CHILD] })));
  const edited = await configPass(leased(later, log, b.bindings), configSpec({ customApis: [ADDS_A_CHILD] }));
  assert.deepEqual(h.org.unexpected, []);
  assert.deepEqual(shapeOf(created), expected.slice(0, shapeOf(created).length), 'the create sends what today\'s does');
  assert.deepEqual(a.sets.map(([label]) => label), ['configuration create customApi contoso_calc'], 'the create\'s membership through its own lease');
  assert.deepEqual(broken.sets, [], 'the failed edit sent no membership');
  assert.deepEqual(b.sets.map(([label]) => label), ['configuration edit customApi contoso_calc'], 'the retried edit\'s membership through its own lease');
  assert.ok(writesOf(edited).includes('POST /AddSolutionComponent'));
  assert.deepEqual(ctxPort.sets, [], 'the context\'s own port is never used while a lease\'s is given');
  assert.deepEqual(ownShape(later.ctx), before, 'nothing was written onto the shared context');
});

test('lease bindings of any other shape are refused typed as the port is made, with the context\'s port at hand: nothing falls back to it and nothing is sent', async () => {
  const h = await configHarness();
  const later = withContext(h, portOver().make);
  const fn = () => {};
  const good = () => ({ configurationPort: { claimValue: fn, valueWrite: fn }, managedPort: { set: fn } });
  const getter = { configurationPort: { claimValue: fn, valueWrite: fn }, managedPort: {} };
  Object.defineProperty(getter.managedPort, 'set', { enumerable: true, get: () => fn });
  const bad = [
    null, 'lease', [], {}, { configurationPort: good().configurationPort }, { managedPort: good().managedPort },
    { ...good(), extra: 1 }, { ...good(), managedPort: {} }, { ...good(), managedPort: { set: fn, run: fn } }, { ...good(), managedPort: { set: 'set' } },
    { ...good(), configurationPort: { claimValue: fn } }, { ...good(), configurationPort: null }, getter,
  ];
  const mark = h.org.requests.length;
  const args = { spec: configSpec(), dataverse: h.sdk.dataverse, solution: 'ContosoSol', bindings: undefined, sdk: h.sdk };
  for (const given of bad) assert.throws(() => protectedLeasePort(later.protectedConfiguration, args, given), (err) => err.code === 'create-port-lease-incomplete' && err.nothingCreated === true, JSON.stringify(given));
  for (const notHookup of [undefined, null, {}, { ...later.protectedConfiguration }]) assert.throws(() => protectedLeasePort(notHookup, args, good()), TypeError);
  assert.ok(protectedOperationSeam(protectedLeasePort(later.protectedConfiguration, args, good())), 'well-formed bindings make a sealed port');
  assert.deepEqual(h.org.requests.slice(mark), []);
});

test('the module\'s exported port maker takes one argument: lease bindings handed beside it are ignored, so only the sealed accessor makes a lease\'s port', async () => {
  const P = require('../../../../../../plugins/model-apps/scripts/host/configuration-protected.js');
  const h = await configHarness();
  const ctxPort = portOver();
  const later = withContext(h, ctxPort.make);
  const lease = leaseOver(later);
  const make = (pc, a) => P.protectedConfigurationPort({ ...a, store: h.store, ctx: later.ctx }, lease.bindings);
  await configPass(leased(later, newLog(), lease.bindings, { make }), configSpec());
  assert.deepEqual(lease.sets, [], 'the bindings handed to the export were never used');
  assert.deepEqual(ctxPort.sets.map(([label]) => label), ['configuration create customApi contoso_calc'], 'the port is the context\'s, as today\'s');
  assert.doesNotThrow(() => P.protectedConfigurationPort({ spec: configSpec(), store: h.store, ctx: later.ctx, dataverse: h.sdk.dataverse, solution: 'ContosoSol' }, 'not bindings'), 'a second argument is not even looked at');
});

const leaseArgs = (h) => ({ spec: configSpec(), dataverse: h.sdk.dataverse, solution: 'ContosoSol', bindings: undefined, sdk: h.sdk });

test('a retained lease port keeps its own bindings after another lease\'s port is made over the same context', async () => {
  const h = await configHarness();
  const ctxPort = portOver();
  const later = withContext(h, ctxPort.make);
  const before = ownShape(later.ctx);
  const [a, b] = [leaseOver(later), leaseOver(later)];
  const kept = protectedLeasePort(later.protectedConfiguration, leaseArgs(h), a.bindings);
  protectedLeasePort(later.protectedConfiguration, leaseArgs(h), b.bindings);
  await configPass(leased(later, newLog(), a.bindings, { make: () => kept }), configSpec());
  assert.deepEqual(a.sets.map(([label]) => label), ['configuration create customApi contoso_calc'], 'the retained port\'s own lease');
  assert.deepEqual([b.sets, ctxPort.sets], [[], []], 'never the newer lease\'s, never the context\'s');
  assert.deepEqual(ownShape(later.ctx), before, 'nothing was written onto the shared context');
});

test('two leases\' creates interleaved across awaits on one context each run through their own bindings, and nothing is written onto the context meanwhile', async () => {
  const OTHER = { ...API, uniqueName: 'contoso_Other' };
  const h = await configHarness();
  const ctxPort = portOver();
  const later = withContext(h, ctxPort.make);
  const before = ownShape(later.ctx);
  const [a, b] = [leaseOver(later), leaseOver(later)];
  const timeline = [];
  let reachB;
  const bReached = new Promise((resolve) => { reachB = resolve; });
  const through = (who) => async (hh, set, inner, grant) => {
    timeline.push(`${who} opens`);
    if (who === 'a') await bReached;
    else reachB();
    assert.deepEqual(ownShape(later.ctx), before, `nothing written onto the context while ${who} pushes`);
    const answered = await checkedRunOf(hh.ctx)(set, inSet(hh), () => inner(grant));
    timeline.push(`${who} pushed`);
    return answered;
  };
  await Promise.all([
    configPass(leased(later, newLog(), a.bindings, { answer: through('a') }), configSpec()),
    configPass(leased(later, newLog(), b.bindings, { answer: through('b') }), configSpec({ customApis: [OTHER] })),
  ]);
  assert.deepEqual(h.org.unexpected, []);
  assert.deepEqual(timeline.slice(0, 2), ['a opens', 'b opens'], 'the first lease waited inside its push until the second had begun its own');
  assert.deepEqual(a.sets.map(([label]) => label), ['configuration create customApi contoso_calc']);
  assert.deepEqual(b.sets.map(([label]) => label), ['configuration create customApi contoso_other']);
  assert.deepEqual(ctxPort.sets, []);
  assert.deepEqual(ownShape(later.ctx), before);
});

test('a lease port uses the bindings captured as it was made: a member swapped on the lease\'s objects, or those objects replaced, before its work is never seen', async () => {
  for (const change of ['a member swapped', 'the objects replaced']) {
    const h = await configHarness();
    const ctxPort = portOver();
    const later = withContext(h, ctxPort.make);
    const a = leaseOver(later);
    const port = protectedLeasePort(later.protectedConfiguration, leaseArgs(h), a.bindings);
    const swapped = [];
    const swap = (...x) => { swapped.push(x); throw new Error('the lease\'s objects were read again'); };
    if (change === 'a member swapped') a.bindings.managedPort.set = swap;
    else Object.assign(a.bindings, { managedPort: { set: swap }, configurationPort: { claimValue: swap, valueWrite: swap } });
    await configPass(leased(later, newLog(), a.bindings, { make: () => port }), configSpec());
    assert.deepEqual(swapped, [], change);
    assert.deepEqual(a.sets.map(([label]) => label), ['configuration create customApi contoso_calc'], `${change}: the member captured at construction ran`);
    assert.deepEqual(ctxPort.sets, [], change);
  }
});

test('a lease\'s port reaches no store, context, gate or hookup through anything it holds', async () => {
  const h = await configHarness();
  const later = withContext(h, portOver().make);
  const lease = leaseOver(later);
  const port = protectedLeasePort(later.protectedConfiguration, { spec: configSpec(), dataverse: h.sdk.dataverse, solution: 'ContosoSol', bindings: undefined, sdk: h.sdk }, lease.bindings);
  const reached = new Set();
  const walk = (v) => {
    if (v === null || (typeof v !== 'object' && typeof v !== 'function') || reached.has(v)) return;
    reached.add(v);
    for (const k of Reflect.ownKeys(v)) {
      const d = Object.getOwnPropertyDescriptor(v, k);
      walk('value' in d ? d.value : d.get && d.get.call(v));
    }
  };
  walk(port);
  for (const [name, held] of [['store', h.store], ['context', later.ctx], ['gate', h.gate], ['hookup', later.protectedConfiguration], ['bindings', lease.bindings]]) assert.ok(!reached.has(held), name);
});

test('an edit\'s proof sink is called once after each exact read of its bound rows, with the kind, normalized id and state; never for a namesake, list or settle read, never once the edit settled, and never without a seam', async () => {
  const h = await configHarness();
  await configPass(h, configSpec());
  const later = withContext(h, null);
  const records = h.store.readGroup('customApi', 'contoso_calc').committed.records;
  const root = records.find((r) => r.kind === 'customApi');
  const expected = [root, ...records.filter((r) => r !== root && r.kind !== 'customApi')].map((r) => [r.kind, r.id.toLowerCase(), 'present']);
  const lease = leaseOver(later);
  const calls = [];
  const sink = (...a) => { calls.push({ a, at: h.org.requests.length }); };
  const mark = h.org.requests.length;
  await configPass(leased(later, newLog(), lease.bindings, { sink }), configSpec({ customApis: [ADDS_A_CHILD] }));
  assert.deepEqual(calls.map((c) => c.a), expected, 'the root, then each child it still declares, once each');
  for (const { a: [, id], at } of calls) {
    const req = h.org.requests[at - 1];
    assert.ok(req.method === 'GET' && new RegExp(`^/[a-z]+\\(${id}\\)\\?\\$select=`, 'i').test(req.path), `called right after its exact read: ${req.method} ${req.path}`);
  }
  assert.ok(h.org.requests.slice(mark).some((r) => r.method === 'GET' && /\$filter=/.test(r.path)), 'the pass made list reads, none of which reached the sink');
  // Later edits, with no sink: through a lease's seam, and today's route.
  const again = (description) => configSpec({ customApis: [{ ...ADDS_A_CHILD, description }] });
  assert.ok(writesOf(await configPass(leased(withContext(h, null), newLog(), leaseOver(later).bindings), again('Adds two numbers again'))).some((w) => w.startsWith('PATCH ')));
  assert.ok(writesOf(await configPass(withContext(h, null), again('Adds two numbers once more'))).some((w) => w.startsWith('PATCH ')));
  assert.equal(calls.length, expected.length, 'nothing more reached it');
  const port = protectedLeasePort(later.protectedConfiguration, { spec: configSpec(), dataverse: h.sdk.dataverse, solution: 'ContosoSol', bindings: undefined, sdk: h.sdk }, lease.bindings);
  const sent = h.org.requests.length;
  await assert.rejects(protectedOperationSeam(port).update({ kind: 'customApi', key: 'contoso_Calc', id: root.id }, () => assert.fail('opened'), () => assert.fail('entered'), 'sink'), TypeError);
  assert.equal(h.org.requests.length, sent, 'a sink that is not a function: nothing read or sent');
});

test('the seam\'s read is the port\'s own exact-id reader over the solution reader the port was made with, its answer unchanged', async () => {
  const B = require('../../../../../../plugins/model-apps/scripts/host/configuration-create-bindings.js');
  const h = await configHarness();
  await configPass(h, configSpec());
  const later = withContext(h, null);
  const id = h.store.readGroup('customApi', 'contoso_calc').committed.records.find((r) => r.kind === 'customApi').id;
  const gets = [];
  const dataverse = { get: (p, ...rest) => { gets.push(p); return h.sdk.dataverse.get(p, ...rest); } };
  const port = protectedLeasePort(later.protectedConfiguration, { spec: configSpec(), dataverse, solution: 'ContosoSol', bindings: undefined, sdk: h.sdk }, leaseOver(later).bindings);
  const { read } = protectedOperationSeam(port);
  assert.deepEqual(await read('customApi', id.toUpperCase()), await B.readConfigurationRow(h.sdk.dataverse, 'customApi', id));
  assert.deepEqual(await read('customApi', '00000000-0000-4000-8000-0000000000aa'), { state: 'absent' });
  assert.equal(gets.length, 2);
  assert.match(gets[0], new RegExp(`^/customapis\\(${id.toLowerCase()}\\)\\?\\$select=customapiid,`));
});
test('a rule\'s owed publication runs as an ordinary set through the lease\'s own managed port, never the context\'s', async () => {
  const h = await configHarness();
  const { spec } = await savedUnpublishedRule(h);
  const ctxPort = portOver();
  const later = withContext(h, ctxPort.make);
  const lease = leaseOver(later);
  await configPass(leased(later, newLog(), lease.bindings), spec);
  assert.deepEqual(lease.sets.map(([label]) => label), ['configuration publish duplicateRule email']);
  assert.equal(lease.sent.length, 1);
  assert.match(lease.sent[0], /^POST \/duplicaterules\([0-9a-f-]+\)\/Microsoft\.Dynamics\.CRM\.PublishDuplicateRule$/);
  assert.deepEqual(ctxPort.sets, []);
});
// The engine body's runtime over one lease's selected port and the five members of its originating hookup.
test('the engine\'s configuration runtime runs a whole pass over the selected port and the hookup\'s own members it was handed: no port is made again and the build\'s options never supply a hookup', async () => {
  const expected = shapeOf(await configPass(await configHarness(), configSpec()));
  const h = await configHarness();
  const pc = h.protectedConfiguration;
  const port = protectedLeasePort(pc, { spec: configSpec(), dataverse: h.sdk.dataverse, solution: 'ContosoSol', bindings: undefined, sdk: h.sdk });
  const made = [], realPort = pc.port;
  pc.port = (...a) => { made.push(a); return realPort(...a); };
  const used = [];
  const view = Object.fromEntries(['preflight', 'sweep', 'obligations', 'publicationHint'].map((k) => [k, (...a) => { used.push(k); return pc[k](...a); }]));
  const hookupRead = [];
  const opts = new Proxy({ protectedConfiguration: pc }, { get(t, k) { if (k === 'protectedConfiguration') hookupRead.push(k); return Reflect.get(t, k); } });
  const mark = h.org.requests.length;
  const runtime = createEngineConfigurationRuntime({ spec: configSpec(), sdk: h.sdk, opts, appUniqueName: 'contoso_configured' }, { port, ...view });
  await runtime.preflight();
  runtime.throwIfIncomplete(await runtime.apply('data-model'));
  assert.deepEqual(shapeOf(h.org.requests.slice(mark)), expected, 'the same requests as today\'s pass');
  assert.deepEqual(used, ['sweep', 'preflight']);
  assert.deepEqual(made, [], 'no port() call');
  assert.deepEqual(hookupRead, [], 'the build\'s options are never asked for a hookup');
  assert.equal(runtime.ctx.creates, port, 'the selected port is the one the body runs');
});

test('the engine\'s configuration runtime refuses a view that is not exactly its five members, typed, before anything is read or sent', async () => {
  const h = await configHarness();
  const pc = h.protectedConfiguration;
  const port = protectedLeasePort(pc, { spec: configSpec(), dataverse: h.sdk.dataverse, solution: 'ContosoSol', bindings: undefined, sdk: h.sdk });
  const good = () => ({ port, preflight: pc.preflight, sweep: pc.sweep, obligations: pc.obligations, publicationHint: pc.publicationHint });
  const getter = good();
  Object.defineProperty(getter, 'sweep', { enumerable: true, get: () => pc.sweep });
  const { port: _p, ...noPort } = good();
  const { publicationHint: _h, ...noHint } = good();
  const trap = new Proxy({ protectedConfiguration: pc }, { get: () => assert.fail('the build\'s options were read') });
  const mark = h.org.requests.length;
  for (const view of [undefined, null, {}, noPort, noHint, { ...good(), extra: 1 }, { ...good(), port: null }, { ...good(), sweep: 'sweep' }, getter, Object.assign(Object.create(good()), {})]) {
    assert.throws(() => createEngineConfigurationRuntime({ spec: configSpec(), sdk: h.sdk, opts: trap, appUniqueName: 'contoso_configured' }, view),
      (err) => err.code === 'configuration-view-incomplete', String(view && Object.keys(view)));
  }
  assert.deepEqual(h.org.requests.slice(mark), []);
});

test('the engine\'s configuration runtime reads each member of its view once, so the member it checked is the one it runs', async () => {
  const h = await configHarness();
  const pc = h.protectedConfiguration;
  const port = protectedLeasePort(pc, leaseArgs(h));
  const swept = [];
  const target = { port, preflight: pc.preflight, sweep: (...a) => { swept.push('checked'); return pc.sweep(...a); }, obligations: pc.obligations, publicationHint: pc.publicationHint };
  const asked = new Map();
  // A view that answers a second read of `sweep` with another function.
  const view = new Proxy(target, { getOwnPropertyDescriptor(t, k) {
    asked.set(k, (asked.get(k) || 0) + 1);
    const d = Reflect.getOwnPropertyDescriptor(t, k);
    return k === 'sweep' && asked.get(k) > 1 ? { ...d, value: (...a) => { swept.push('answered later'); return pc.sweep(...a); } } : d;
  } });
  const runtime = createEngineConfigurationRuntime({ spec: configSpec(), sdk: h.sdk, opts: {}, appUniqueName: 'contoso_configured' }, view);
  await runtime.preflight();
  assert.deepEqual(Object.fromEntries(asked), { port: 1, preflight: 1, sweep: 1, obligations: 1, publicationHint: 1 });
  assert.deepEqual(swept, ['checked']);
});

test('an edit\'s proof sink that throws, or answers a promise, stops that edit before anything is sent, with nothing left pending; a rejected answer is never left unhandled', async () => {
  const cases = [['throws', () => { throw new Error('the sink broke'); }], ['answers a rejected promise', () => Promise.reject(new Error('the sink rejected'))]];
  for (const [what, sink] of cases) {
    const h = await configHarness();
    await configPass(h, configSpec());
    const later = withContext(h, null);
    const unhandled = [];
    const note = (err) => { unhandled.push(String(err && err.message)); };
    process.on('unhandledRejection', note);
    const mark = h.org.requests.length;
    try {
      await assert.rejects(configPass(leased(later, newLog(), leaseOver(later).bindings, { sink }), configSpec({ customApis: [ADDS_A_CHILD] })), (err) => err.code === 'configuration-incomplete', what);
      await new Promise((resolve) => setImmediate(resolve));
    } finally {
      process.off('unhandledRejection', note);
    }
    assert.deepEqual(writesOf(h.org.requests.slice(mark)), [], `${what}: nothing sent`);
    assert.equal(h.store.readGroup('customApi', 'contoso_calc').pending, null, `${what}: nothing pending`);
    assert.deepEqual(unhandled, [], what);
  }
});

// The build's options as a Proxy that notes every key read, and fails the test if it is asked for a hookup's member.
const optsNoting = (pc) => {
  const read = [];
  return { read, opts: new Proxy({ protectedConfiguration: pc }, { get(t, k) { read.push(k); return Reflect.get(t, k); } }) };
};

test('the engine\'s configuration runtime takes the obligations of an App Spec that left the opt-in from the view it was handed, never from the build\'s options', async () => {
  const h = await configHarness();
  await configPass(h, configSpec());
  const later = withContext(h, null);
  const pc = later.protectedConfiguration;
  const { configurationIdentity: _optIn, ...plain } = configSpec();
  const port = protectedLeasePort(pc, leaseArgs(h));
  const used = [];
  const view = Object.fromEntries(['preflight', 'sweep', 'obligations', 'publicationHint'].map((k) => [k, (...a) => { used.push(k); return pc[k](...a); }]));
  const { read, opts } = optsNoting(pc);
  const mark = h.org.requests.length;
  const runtime = createEngineConfigurationRuntime({ spec: plain, sdk: h.sdk, opts, appUniqueName: 'contoso_configured' }, { port, ...view });
  await assert.rejects(runtime.preflight(), (err) => /customApi contoso_Calc: .*configurationIdentity "stable-v1" was removed/.test(err.message), 'the bound item the view\'s obligations hold stops the build');
  assert.deepEqual(used, ['sweep', 'obligations']);
  assert.ok(!read.includes('protectedConfiguration'), `the build's options were asked for a hookup: ${read.join(',')}`);
  assert.deepEqual(h.org.requests.slice(mark).filter((r) => r.method !== 'GET'), []);
});

test('the engine\'s configuration runtime explains a preflight stop with the publication hint of the view it was handed, never one from the build\'s options', async () => {
  const h = await configHarness();
  await configPass(h, configSpec());
  const later = withContext(h, null);
  const pc = later.protectedConfiguration;
  const port = protectedLeasePort(pc, leaseArgs(h));
  const asked = [];
  const view = { preflight: pc.preflight, sweep: pc.sweep, obligations: pc.obligations, publicationHint: (q) => { asked.push(q.code); return 'advice from the view'; } };
  const { read, opts } = optsNoting({ ...pc, publicationHint: () => assert.fail('the options\' hint was asked') });
  const edited = configSpec({ customApis: [{ ...API, requestParameters: [{ ...API.requestParameters[0], type: 'string' }] }] });
  const runtime = createEngineConfigurationRuntime({ spec: edited, sdk: h.sdk, opts, appUniqueName: 'contoso_configured' }, { port, ...view });
  await assert.rejects(runtime.preflight(), (err) => err.message.includes('(advice from the view)'), 'the view\'s hint explains the stop');
  assert.deepEqual(asked, ['configuration-edit-unsupported']);
  assert.ok(!read.includes('protectedConfiguration'), read.join(','));
});

// The create drivers lend the accessor on to exactly one module, the root's hookup cell, which holds the raw hookup it takes: so the
// lending function is scanned like the accessor itself, and every requirer of the drivers' module takes named members it lists, so
// the name scan sees every reach of it. The drivers' root-only reader of a configuration input's managed checked set, which turns any
// such input into a lease's checked set, is scanned the same way: the root's leases module, which hands that set to its own lease's
// managed maker, is the one other file that may name it.
test('only the protected configuration step and the root\'s create drivers name the lease-port accessor, and only the root\'s hookup cell the drivers\' function lending it, and only the root\'s leases the drivers\' managed set reader; only the protected configuration step seals it', () => {
  const root = path.join(PLUGIN_ROOT);
  const found = { protectedLeasePort: [], sealLeasePorts: [], leaseBindingsOf: [], selectLeasePort: [], managedSetOf: [] };
  const drivers = 'scripts/host/build-create-drivers.js';
  const whole = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) { if (!['node_modules', 'tests', 'vendor'].includes(e.name)) walk(full); continue; }
      if (!/\.(c|m)?js$/.test(e.name)) continue;
      const text = fs.readFileSync(full, 'utf8');
      const rel = path.relative(root, full).split(path.sep).join('/');
      for (const name of Object.keys(found)) if (text.includes(name)) found[name].push(rel);
      for (const m of text.matchAll(/(const\s*\{[^}]*\}\s*=\s*)?require\(\s*['"][^'"]*build-create-drivers(?:\.js)?['"]\s*\)/g)) if (!m[1]) whole.push(rel);
    }
  };
  for (const dir of ['scripts', 'engine', 'hooks']) if (fs.existsSync(path.join(root, dir))) walk(path.join(root, dir));
  // The seam's rules (where the accessor and the sealer are defined) and its Node binding at the path the plugin always loaded.
  const seam = 'scripts/host/configuration-protected-sets.js';
  const rules = 'engine/features/configuration/configuration-protected-sets.js';
  // The create drivers' rules, the hookup cell's and the leases' are each made over a host by the Node binding at the path the plugin
  // always loaded (named here beside it): the rules name what they are handed, and require none of it.
  const driversRules = 'engine/build/apply-create-drivers.js';
  const hookup = ['scripts/host/build-protected-hookup.js', 'engine/build/apply-protected-hookup.js'];
  const leases = ['scripts/host/build-root-leases.js', 'engine/build/apply-root-leases.js'];
  // The protected configuration step's rules, and its Node binding, which hands them the seam's functions.
  const step = ['scripts/host/configuration-protected.js', 'engine/features/configuration/configuration-protected.js'];
  const allowed = new Set([seam, rules, ...step, drivers, driversRules]);
  assert.deepEqual(found.protectedLeasePort.filter((f) => !allowed.has(f)), [], found.protectedLeasePort.join(','));
  assert.deepEqual(found.sealLeasePorts.sort(), [rules, seam, ...step].sort());
  assert.deepEqual(found.leaseBindingsOf.sort(), [rules, seam, ...step].sort());
  assert.deepEqual(found.selectLeasePort.sort(), [drivers, driversRules, ...hookup].sort(), 'the lending function: its definer and the hookup cell only');
  assert.deepEqual(found.managedSetOf.sort(), [drivers, driversRules, ...leases].sort(), 'the managed set reader: its definer and the root\'s leases only');
  for (const file of [driversRules, hookup[1], leases[1]]) assert.doesNotMatch(fs.readFileSync(path.join(root, file), 'utf8'), /require\([^)]*(?:build-create-drivers|managed-checked-run|configuration-protected-sets)/, file);
  assert.deepEqual(whole, [], 'a requirer that keeps the whole create drivers module could reach the lending function unnamed');
});

// The engine body's configuration entry runs over a view only a build root's lease selects (its port and its hookup's own
// members); the root's create drivers, which select that port, are the one file besides its own that may name it. Every
// other requirer of the module takes named members it lists, so a name scan sees every reach.
test('only the configuration runtime\'s own module and the root\'s create drivers name the engine\'s configuration entry; every other requirer takes listed members', () => {
  const root = path.join(PLUGIN_ROOT);
  const own = 'scripts/host/configuration-build.js';
  const allowed = new Set([own, 'engine/features/configuration/configuration-build.js', 'scripts/host/build-create-drivers.js']);
  const naming = [];
  const whole = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) { if (!['node_modules', 'tests', 'vendor'].includes(e.name)) walk(full); continue; }
      if (!/\.(c|m)?js$/.test(e.name)) continue;
      const rel = path.relative(root, full).split(path.sep).join('/');
      const text = fs.readFileSync(full, 'utf8');
      if (text.includes('createEngineConfigurationRuntime')) naming.push(rel);
      for (const m of text.matchAll(/(const\s*\{[^}]*\}\s*=\s*)?require\(\s*['"][^'"]*configuration-build(?:\.js)?['"]\s*\)/g)) if (!m[1]) whole.push(rel);
    }
  };
  for (const dir of ['scripts', 'engine', 'hooks']) if (fs.existsSync(path.join(root, dir))) walk(path.join(root, dir));
  assert.ok(naming.includes(own));
  assert.deepEqual(naming.filter((f) => !allowed.has(f)), [], naming.join(','));
  assert.deepEqual(whole.filter((f) => !allowed.has(f)), [], 'a requirer that keeps the whole module could reach the entry unnamed');
});

test('only the protected configuration step requires the seam\'s and the checked run\'s modules (and the root\'s create drivers, once they exist); the context\'s own module only seals its checked run', () => {
  const root = path.join(PLUGIN_ROOT);
  // The create drivers' and the hookup cell's rules (made over a host by the Node binding at each path the plugin always loaded) name the
  // seam and the checked run in their prose and as host ports only: they require neither, and are handed the checked run's brand.
  const ruleFiles = ['engine/build/apply-create-drivers.js', 'engine/build/apply-protected-hookup.js'];
  const allowed = new Set(['scripts/host/configuration-protected.js', 'engine/features/configuration/configuration-protected.js', 'scripts/host/build-create-drivers.js', 'scripts/host/build-protected-hookup.js', ...ruleFiles]);
  const found = [];
  const runModule = [];
  const checked = [];
  const makers = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      const rel = path.relative(root, full).split(path.sep).join('/');
      if (e.isDirectory()) { if (!['node_modules', 'tests', 'vendor'].includes(e.name)) walk(full); continue; }
      if (!/\.(c|m)?js$/.test(e.name)) continue;
      const text = fs.readFileSync(full, 'utf8');
      if (/configuration-protected-sets/.test(text)) found.push(rel);
      if (/managed-checked-run/.test(text)) runModule.push(rel);
      if (/checkedRunOf/.test(text)) checked.push(rel);
      if (/require\([^)]*managed\/checked-run\.js/.test(text)) makers.push(rel);
    }
  };
  for (const dir of ['scripts', 'engine', 'hooks']) if (fs.existsSync(path.join(root, dir))) walk(path.join(root, dir));
  const sealer = 'scripts/host/managed-create-context.js';
  const seam = 'scripts/host/configuration-protected-sets.js';
  // The seam's rules name the checked run in their prose only: they require nothing of it, and are handed the answer check.
  const rules = 'engine/features/configuration/configuration-protected-sets.js';
  const home = 'scripts/host/managed-checked-run.js';
  // The engine makes registries and holds none: only the home makes this process's one registry from it.
  const maker = 'engine/managed/checked-run.js';
  assert.deepEqual(makers, [home], 'only the checked run\'s home makes a registry');
  allowed.add(maker);
  assert.doesNotMatch(fs.readFileSync(path.join(root, rules), 'utf8'), /require\([^)]*managed-checked-run/);
  allowed.add(rules);
  for (const file of ruleFiles) assert.doesNotMatch(fs.readFileSync(path.join(root, file), 'utf8'), /require\([^)]*(?:managed-checked-run|configuration-protected-sets)/, file);
  assert.deepEqual(found.filter((f) => f !== seam && !allowed.has(f)), [], found.join(','));
  assert.ok(found.includes('scripts/host/configuration-protected.js'));
  assert.deepEqual(runModule.filter((f) => f !== home && f !== sealer && f !== seam && !allowed.has(f)), [], runModule.join(','));
  const sealerText = fs.readFileSync(path.join(root, sealer), 'utf8');
  assert.deepEqual(sealerText.match(/managed-checked-run/g), ['managed-checked-run'], 'the context\'s module names the checked run\'s module once');
  assert.match(sealerText, /const \{ sealCheckedRun \} = require\('(?:\.\/|\.\.\/lib\/)managed-checked-run\.js'\);/, 'and takes only the sealer from it');
  assert.doesNotMatch(sealerText, /checkedRunOf|answeredBy/);
  const seamText = fs.readFileSync(path.join(root, seam), 'utf8');
  assert.deepEqual(seamText.match(/require\('(?:\.\/|\.\.\/lib\/)managed-checked-run\.js'\)/g), ["require('./managed-checked-run.js')"]);
  assert.match(seamText, /const \{ answeredBy \} = require\('(?:\.\/|\.\.\/lib\/)managed-checked-run\.js'\);/, 'the seam takes only the answer check');
  assert.deepEqual(checked.filter((f) => f !== home && f !== seam && !allowed.has(f)), [], `the checked run is reached only by ${[...allowed].join(', ')}: ${checked.join(',')}`);
});
