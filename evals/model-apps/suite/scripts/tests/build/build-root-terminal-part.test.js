'use strict'; // @test area=build layer=root kind=behaviour
// The build root's terminal authority: made once per root from the composition's terminal part, its value entrance bound once with
// the part's two per-record factories before any lease is handed out. The authority is reachable neither from the build nor from a
// lease, so these tests observe it at the one place it is made: `createTerminalAuthority` is wrapped on the gate module's exports
// before the root is loaded (each test file runs in its own process, and the root reads the export when it loads). The wrapper
// hands back the real authority; it only records what each root made.
//
// The managed side of a value write is a test double, as in build-root-terminals.test.js: the managed create context is composed by
// the configuration family. Its value set applies the bound classifier to every request the planned POST would send, and refuses
// unsent what that classifier does not own.

const test = require('node:test');
const assert = require('node:assert/strict');
const ports = require('../../../../../../plugins/model-apps/engine/gates/build-ports.js');

const made = [];
const realAuthority = ports.createTerminalAuthority;
ports.createTerminalAuthority = (parts) => {
  const authority = realAuthority(parts);
  const entry = { parts, authority, binds: [], ports: [] };
  made.push(entry);
  // The real authority is frozen; the record is a frozen stand-in over it so each binding the root makes, and each lease it opens a
  // port over, is counted.
  entry.held = Object.freeze({
    bindValueEntrance: (entrance) => { entry.binds.push(entrance); return authority.bindValueEntrance(entrance); },
    port: (lease) => { entry.ports.push(lease); return authority.port(lease); },
  });
  return entry.held;
};

const { TERMINAL_CODES } = ports;
// Every loopback org the witness opens is recorded with whether it was closed; the probe's export is wrapped before the witness
// loads, for the same reason as the authority above.
const probe = require('../helpers/write-root-probe.js');
const opened = [];
const realServe = probe.serve;
probe.serve = async (answer) => {
  const server = await realServe(answer);
  const entry = { closed: false };
  opened.push(entry);
  const close = server.close;
  return Object.assign(server, { close: () => { entry.closed = true; return close(); } });
};
const { witness, RESULTS, failure, reachable, noDryCreate, noRootReads, noManagedRun, TERMINAL } = require('../helpers/build-root-witness.js');
const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
const { createTerminalOpener } = require('../../../../../../plugins/model-apps/engine/build/apply-lease-ports.js');
const { evidencedRoot } = probe;

const TOKEN = 'eyJ0eXAiOiJKV1QiLCJhbGciOiJSUzI1NiJ9.build-root-terminal-part';
const DELETE_CODE = 'configuration-protected-removal-unsupported';
const codeOf = (p) => failure(p).then((e) => (e && e.code) || (e && e.message) || e);
// The build is settled when one was made, and the loopback org is closed either way, so a refused make fails its test rather than
// leaving the server open and the run hanging.
const done = async (w) => { try { if (w.built) await w.built.settle({ r: { ok: true }, thrown: null }); } finally { await w.server.close(); } };

// The terminal part of these tests: the planned POST to the URL the plan names, a classifier that owns only the value table's rows,
// and a result check. Each factory records the record it was made for, so a write is seen to classify with this part's factories.
function terminalPart() {
  const seen = { classifierFor: [], acceptValueResult: [] };
  const terminal = Object.freeze({
    postValue: (dataverse, planned) => dataverse.post(planned.url, planned.body),
    deleteCode: DELETE_CODE,
    classifierFor: (recorded) => {
      seen.classifierFor.push(recorded);
      return Object.assign((request) => (request.method === 'POST' && /\/environmentvariablevalues$/.test(request.url) ? 'value-row' : null), { recorded });
    },
    acceptValueResult: (recorded) => { seen.acceptValueResult.push(recorded); return () => true; },
    runManagedFeature: noManagedRun,
    protectedConfigurationFor: () => { throw new Error('no protected hookup is made in these tests'); },
    plainCreates: TERMINAL.plainCreates,
    consumeOrdinaryClaim: () => false,
  });
  return { terminal, seen };
}

// The members a family supplies for a lease's terminal port, on a write root of their own over the same loopback org. The value set
// wraps the child session's POST so the bound classifier sees each request first.
function membersOver(origin) {
  const root = evidencedRoot(origin, { dataverse: { audience: 'dataverse', getToken: () => TOKEN } });
  root.connect('dataverse');
  const top = root.views();
  const sets = [];
  let epoch = 0;
  const members = {
    context: { claimValue: (token) => { epoch += 1; return { family: 'environmentVariable', key: `key-${token}`, token, epoch, expected: null }; } },
    valueSet: (cv, args, send) => {
      sets.push(args);
      const child = Object.freeze({ dataverse: Object.freeze({
        post: (url, body) => {
          if (!args.classify({ method: 'POST', url })) return Promise.reject(Object.assign(new Error('not this value set\'s request'), { code: 'value-set-refused' }));
          return cv.dataverse.post(url, body);
        },
      }) });
      return send(child).then((value) => ({ value, error: null, localError: null, facts: [], checked: args.acceptResult(value) }));
    },
    open: (fn) => top.withScope(root.run.configurationWrite(), fn),
    openManagedSet: (_op, _args, inner) => top.withScope(root.run.configurationWrite(), inner),
    push: () => { throw new Error('no protected create in these tests'); },
    protectedDriver: () => { throw new Error('no protected create in these tests'); },
    plainDriver: (_op, fn) => fn({ id: 'plain-1', childIds: {} }, undefined),
  };
  return { members, sets };
}

// A lease the authority's port is composed over directly, with the liveness, store and managed flag the root would fix.
function leaseOver(origin) {
  const { members, sets } = membersOver(origin);
  const store = Object.freeze({ name: 'store' });
  return { lease: { ready: () => true, store: () => store, managed: true, ...members }, sets };
}

// Members whose every function fails its test if run: for the opens that must be refused before any member is used.
const unusedMembers = () => {
  const never = () => { throw new Error('a member of a refused open was run'); };
  return { valueSet: never, open: never, protectedDriver: never, plainDriver: never, openManagedSet: never, push: never, rowSeen: never, readRow: never };
};
const viewOf = (w) => w.counts.inputs.configuration[w.counts.inputs.configuration.length - 1];
const throwsCode = (fn) => { try { fn(); return null; } catch (e) { return (e && e.code) || (e && e.message) || e; } };

const claimFor = (port, token, planned) => port.claimValue(token, { id: `${token}-row`, parentId: `${token}-def`, capture: null, declarationSha256: 'sha' }, { planned, key: `${token}-value` });
const posted = (server, table) => server.seen.filter((s) => s.method === 'POST' && s.path.endsWith(`/${table}`));

test('each root makes one terminal authority from its composed part and binds the value entrance once, before any lease is handed out', async () => {
  made.length = 0;
  const { terminal } = terminalPart();
  const w = await witness({ terminal });
  try {
    assert.equal(w.error, null);
    assert.equal(made.length, 1, 'one authority for the root');
    assert.equal(made[0].parts.postValue, terminal.postValue, 'made with the part\'s value POST');
    assert.equal(made[0].parts.deleteCode, DELETE_CODE, 'and the part\'s removal code');
    assert.equal(made[0].binds.length, 1, 'its value entrance bound once, at make');
    assert.equal(made[0].binds[0].classifierFor, terminal.classifierFor);
    assert.equal(made[0].binds[0].acceptValueResult, terminal.acceptValueResult);
    assert.equal(Object.values(w.counts.makers).reduce((a, b) => a + b, 0), 0, 'bound before any lease was opened');
    assert.equal(await codeOf(Promise.resolve().then(() => made[0].held.bindValueEntrance({ classifierFor: () => () => 'value-row', acceptValueResult: () => () => true }))), TERMINAL_CODES.REFUSED, 'a second binding is refused');
  } finally { await done(w); }
});

test('a value write through the root\'s authority classifies with the bound factories: the value row is created once and a definition POST is refused unsent', async () => {
  made.length = 0;
  const { terminal, seen } = terminalPart();
  const w = await witness({ terminal });
  try {
    assert.equal(made.length, 1);
    const { lease, sets } = leaseOver(w.server.origin);
    const port = made[0].authority.port(lease);
    const url = (table) => `${w.server.origin}/api/data/v9.2/${table}`;
    const value = await claimFor(port, 'tV', { url: url('environmentvariablevalues'), body: { value: 'V' } });
    const out = await port.valueWrite(value.claimed, value.terminal, { label: 'configuration value' });
    assert.equal(out.checked, true);
    assert.equal(posted(w.server, 'environmentvariablevalues').length, 1, 'the value row\'s own create, sent once');
    const definition = await claimFor(port, 'tD', { url: url('environmentvariabledefinitions'), body: { schemaname: 'contoso_d' } });
    assert.equal(await codeOf(port.valueWrite(definition.claimed, definition.terminal, { label: 'configuration value' })), 'value-set-refused');
    assert.equal(posted(w.server, 'environmentvariabledefinitions').length, 0, 'the definition POST was refused unsent');
    assert.deepEqual(sets.map((s) => [s.deleteCode, s.classify.recorded.token]), [[DELETE_CODE, 'tV'], [DELETE_CODE, 'tD']], 'each set classified with the part\'s factory, for its own record');
    assert.deepEqual(seen.classifierFor.map((r) => r.token), ['tV', 'tD']);
    assert.deepEqual(seen.acceptValueResult.map((r) => r.token), ['tV', 'tD']);
  } finally { await done(w); }
});

test('two roots of one host get two authorities, each bound once', async () => {
  made.length = 0;
  const { terminal } = terminalPart();
  const w = await witness({ terminal });
  let second;
  try {
    second = await w.host.make(w.input);
    assert.equal(made.length, 2, 'one authority per root');
    assert.notEqual(made[0].authority, made[1].authority);
    assert.deepEqual(made.map((m) => m.binds.length), [1, 1]);
  } finally {
    try { if (second) await second.settle({ r: { ok: true }, thrown: null }); } finally { await done(w); }
  }
});

test('the authority is reachable neither from the build, its bootstrap, a lease, the input any of its makers is handed, the port it opens nor the lease\'s page backend or isolated session', async () => {
  made.length = 0;
  const readers = { isolatedReader: () => async () => ({ sdk: { read: () => null }, dispose: () => {} }), genpage: async () => ({ read: () => null, dispose: () => ({ left: [] }) }), dryCreate: noDryCreate, ...noRootReads };
  const w = await witness({ readers, writeRootExtra: { barrier: createPublicationBarrier() } });
  try {
    let leaseSeen;
    let backend;
    let session;
    await w.built.withAttempt('attempt', async (lease) => {
      leaseSeen = lease;
      await failure(viewOf(w).valueWrite({}, {}, { label: 'x' }));
      backend = await lease.genpage();
      session = await lease.isolatedReader();
    });
    assert.ok(w.counts.inputs.configuration.length >= 1, 'an input was handed to the configuration maker');
    assert.equal(made[0].ports.length, 1, 'the port was opened');
    const inputs = Object.values(w.counts.inputs).flat();
    const all = reachable(w.built, w.built.bootstrap, leaseSeen, ...inputs, backend, session);
    for (const m of made) {
      for (const held of [m.authority, m.held]) {
        assert.equal(all.has(held), false, 'the authority');
        assert.equal(all.has(held.port), false, 'its port maker');
        assert.equal(all.has(held.bindValueEntrance), false, 'its binding');
      }
      assert.equal(all.has(m.ports[0]), false, 'the lease the root opened the port over');
    }
    for (const value of all) assert.ok(!Object.hasOwn(value, 'bindValueEntrance') && !Object.hasOwn(value, 'port'), 'nothing reachable is shaped like the authority');
    assert.equal(made.length, 1);
  } finally { await done(w); }
});

test('a lease opens its terminal port once, at the first call of an entrance, over the members, liveness, store, managed flag and context the root fixes; a plain build\'s context claims nothing', async () => {
  made.length = 0;
  const w = await witness();
  try {
    let view;
    await w.built.withAttempt('attempt', async () => {
      view = viewOf(w);
      assert.equal(made[0].ports.length, 0, 'nothing is opened while the lease is made');
      const create = await view.creates.run({ kind: 'webresource', key: 'k' }, async () => 'x');
      assert.equal(made[0].ports.length, 1);
      const handed = made[0].ports[0];
      assert.ok(Object.isFrozen(handed), 'the authority is handed a frozen copy, so what was checked is what it reads');
      assert.deepEqual(Reflect.ownKeys(handed).sort(), ['context', 'managed', 'open', 'openManagedSet', 'plainDriver', 'protectedDriver', 'push', 'readRow', 'ready', 'rowSeen', 'store', 'valueSet']);
      assert.deepEqual([handed.managed, handed.store(), handed.ready()], [false, null, true], 'not protected-eligible, no store latched, the lease ready');
      assert.equal(handed.open, view.runC, 'the lease\'s configuration scope is the family\'s runC');
      assert.ok(Object.isFrozen(handed.context) && Reflect.ownKeys(handed.context).join() === 'claimValue', 'the root\'s context, frozen, its claim only');
      assert.equal(throwsCode(() => handed.context.claimValue('tC', {})), TERMINAL_CODES.STORE_MISSING, 'a plain build\'s context claims nothing');
      assert.deepEqual([create.result.outcome, create.result.result], ['created', 'x'], 'a plain build\'s create runs through the plain creation port');
      await failure(view.edits.run({ kind: 'webresource', key: 'k', id: '00000000-0000-0000-0000-000000000001' }, async () => 'x'));
      await failure(view.claimValue('tC', {}, {}));
      assert.equal(made[0].ports.length, 1, 'the later entrances use the one port');
    });
    const sent = w.server.seen.length;
    assert.equal(made[0].ports[0].ready(), false, 'the lease\'s liveness ends with it');
    for (const call of [() => view.creates.run({ kind: 'webresource', key: 'k' }, async () => 'x'), () => view.valueWrite({}, {}, {}), () => view.claimValue('t', {}, {}), () => view.edits.run({}, async () => 'x')]) {
      assert.equal(await codeOf(call()), TERMINAL_CODES.LEASE, 'an entrance kept past its lease refuses');
    }
    assert.equal(w.server.seen.length, sent, 'unsent');
    assert.equal(made[0].ports.length, 1);
  } finally { await done(w); }
});

test('an entrance called while the lease is being made, or after it finished, is refused lease-finished before the authority is asked, and opens nothing', async () => {
  made.length = 0;
  const atMint = [];
  const w = await witness({ makers: { configuration: (view) => { atMint.push(codeOf(view.valueWrite({}, {}, {}))); return RESULTS.configuration(); } } });
  try {
    let kept;
    await w.built.withAttempt('attempt', async () => {
      kept = viewOf(w);
      assert.deepEqual(await Promise.all(atMint), [TERMINAL_CODES.LEASE], 'an entrance called while the lease is minted is refused');
      assert.equal(made[0].ports.length, 0);
      await failure(kept.valueWrite({}, {}, {}));
      assert.equal(made[0].ports.length, 1, 'the refused call did not spend the opener');
    });
    await w.built.withAttempt('post', async () => {
      assert.equal(await codeOf(kept.valueWrite({}, {}, {})), TERMINAL_CODES.LEASE, 'an earlier lease\'s entrance is refused while a later lease works');
    });
    const fresh = viewOf(w);
    assert.equal(await codeOf(fresh.creates.run({}, async () => 'x')), TERMINAL_CODES.LEASE, 'a finished lease\'s entrance that was never used is refused');
    assert.equal(made[0].ports.length, 1, 'nothing more reached the authority');
  } finally { await done(w); }
});

test('the terminal opener takes exactly the six members as own data, and the context from the root only: the root\'s own fields, an unknown or missing member, a wrong type or a getter is refused not-composed without spending the opener', async () => {
  const handed = [];
  const context = Object.freeze({ claimValue: () => 'the root\'s' });
  const parts = { port: (lease) => { handed.push(lease); return {}; }, ready: () => true, store: () => null, managed: false };
  for (const given of [{ ...parts }, { ...parts, context: null }, { ...parts, context: {} }]) assert.equal(throwsCode(() => createTerminalOpener(given)), TERMINAL_CODES.NOT_COMPOSED, 'an opener with no root context');
  const terminal = createTerminalOpener({ ...parts, context });
  let ran = false;
  const getter = Object.defineProperty(unusedMembers(), 'push', { get: () => { ran = true; return () => {}; }, enumerable: true });
  const omit = (name) => { const m = unusedMembers(); delete m[name]; return m; };
  const refusals = [
    null, [], 'members', Object.create({ ...unusedMembers() }),
    { ...unusedMembers(), ready: () => true }, { ...unusedMembers(), store: () => null }, { ...unusedMembers(), managed: true },
    { ...unusedMembers(), context: { claimValue: () => 'the family\'s' } },
    { ...unusedMembers(), extra: () => {} }, { ...unusedMembers(), [Symbol('x')]: () => {} }, omit('valueSet'),
    { ...unusedMembers(), plainDriver: 'f' }, getter,
  ].map((m) => throwsCode(() => terminal.open(m)));
  assert.deepEqual(refusals, Array(refusals.length).fill(TERMINAL_CODES.NOT_COMPOSED));
  assert.equal(ran, false, 'the getter was not run');
  assert.equal(handed.length, 0, 'the authority was not asked');
  terminal.open(unusedMembers());
  assert.equal(handed.length, 1, 'the refused opens left the opener unspent');
  assert.equal(handed[0].context, context, 'the context is the root\'s, as it was given');
});

test('a protected-eligible build with no store latched, or one its run refused to bind, refuses every entrance protected-store-missing before the opener is taken', async () => {
  made.length = 0;
  const w = await witness({ managed: true });
  const store = Object.freeze({ snapshot: () => ({}) });
  const entrances = (view) => [view.creates.run({ kind: 'webresource', key: 'k' }, async () => 'x'), view.edits.run({}, async () => 'x'), view.claimValue('t', {}, {}), view.valueWrite({}, {}, {})];
  try {
    await w.built.withAttempt('attempt', async () => {
      assert.deepEqual(await Promise.all(entrances(viewOf(w)).map(codeOf)), Array(4).fill(TERMINAL_CODES.STORE_MISSING), 'never a plain create');
    });
    assert.throws(() => w.built.latchBindingGroups(undefined), TypeError, 'the gate\'s own refusal');
    assert.throws(() => w.built.latchBindingGroups({ store: {} }), TypeError, 'a store the gate refuses is not latched either');
    let reads = 0;
    // A store read through a getter answers another object on a later read: the root must hold the one the gate latched.
    w.built.latchBindingGroups({ get store() { reads += 1; return reads === 1 ? store : Object.freeze({ snapshot: () => ({}) }); } });
    assert.equal(reads, 1, 'the groups\' store is read once');
    assert.throws(() => w.built.latchBindingGroups({ store: Object.freeze({ snapshot: () => ({}) }) }), (e) => e.code !== undefined, 'latched once');
    await w.built.withAttempt('post', async () => {
      // This store has no row seal, so the run refuses to bind it: the first protected use answers that, and still opens nothing.
      assert.deepEqual(await Promise.all(entrances(viewOf(w)).map(codeOf)), Array(4).fill(TERMINAL_CODES.STORE_MISSING));
    });
    assert.equal(made[0].ports.length, 0, 'the authority was never asked for a port');
  } finally { await done(w); }
});
test('an input whose protected eligibility is not a boolean is refused before the root is made', async () => {
  made.length = 0;
  for (const managed of [null, 'true', 1]) {
    const w = await witness({ managed });
    try {
      assert.equal(w.error && w.error.code, 'build-host-refused');
      assert.equal(made.length, 0, 'no authority was made');
    } finally { await done(w); }
  }
});

test('a composition the factory refuses leaves no loopback server open behind the witness', async () => {
  opened.length = 0;
  await assert.rejects(witness({ terminal: Object.freeze({}) }), (e) => e.code === 'not-composed');
  assert.deepEqual(opened, [{ closed: true }], 'the server opened for the refused composition was closed');
});
