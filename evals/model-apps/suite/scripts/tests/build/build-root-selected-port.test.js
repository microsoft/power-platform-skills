'use strict'; // @test area=build layer=root kind=behaviour

// The protected configuration port each build lease selects (scripts/host/build-create-drivers.js createConfigurationInput): made
// once per ready lease, at its first use, through the hookup's private lease-port maker with that lease's own bindings — its value
// claim and write are the lease's terminal port, its ordinary sets the lease's checked run — and handed both to the lease's set
// drivers and, through the sealer's private record only, to the build body as a frozen view of the hookup's own members. A port a
// lease selected refuses once that lease is over, unsent, while the next lease's port writes; nothing is written onto the
// hookup's context, and the checked results the port is answered with are that one context's.

require('../helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const G = require('../helpers/gate-pairs.js');
const B = require('../../../../../../plugins/model-apps/scripts/host/configuration-create-bindings.js');
const E = require('../../../../../../plugins/model-apps/scripts/host/configuration-value-entrance.js');
const { readDeploymentBindings } = require('../../../../../../plugins/model-apps/scripts/host/configuration-artifacts.js');
const { SOL, configSpec, configHarness, withContext, configPass, savedUnpublishedRule } = require('../helpers/protected-config-harness.js');
const { createTerminalAuthority, TERMINAL_CODES } = require('../../../../../../plugins/model-apps/engine/gates/build-ports.js');
const { createConfigurationInput, selectedViewOf, managedSetOf } = require('../../../../../../plugins/model-apps/scripts/host/build-create-drivers.js');
const { createTerminalOpener } = require('../../../../../../plugins/model-apps/engine/build/apply-lease-ports.js');
const { protectedLeasePort, protectedOperationSeam } = require('../../../../../../plugins/model-apps/scripts/host/configuration-protected-sets.js');
const { engineBuildParts } = require('../../../../../../plugins/model-apps/scripts/host/engine-build-parts.js');
const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
const { openManagedContext } = require('../../../../../../plugins/model-apps/scripts/host/managed-bindings.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { witness, TERMINAL, failure, reachable, answer: emptyAnswer } = require('../helpers/build-root-witness.js');

const KV = '/subscriptions/00000000-0000-4000-8000-000000000001/resourceGroups/rg/providers/Microsoft.KeyVault/vaults/vault-sample/secrets/key-sample';
const SPEC = configSpec({ customApis: [], environmentVariables: [{ schemaName: 'contoso_Key', type: 'secret' }] });
const bindings = () => ({ configurationBindings: readDeploymentBindings({ EnvironmentVariables: [{ SchemaName: 'contoso_Key', Value: KV }] }, SPEC) });
const completing = () => ({ ...bindings(), authorizedOverwrite: new Set(['environmentVariable:contoso_key']) });
const isValuePost = (r) => r.method === 'POST' && r.path.split('?')[0] === '/environmentvariablevalues';
const VIEW = ['port', 'preflight', 'sweep', 'obligations', 'publicationHint'];

// A first build whose value POST the service refuses: the definition landed, and the attempt stays pending owing its value.
async function owedValue() {
  let refuse = true;
  const h = await configHarness({ intercept: (req) => (refuse && isValuePost(req) ? { statusCode: 400, body: { error: { code: '0x80072040', message: 'the Key Vault reference was refused' } } } : undefined) });
  await assert.rejects(configPass(h, SPEC, bindings()), (e) => e.code === 'configuration-incomplete');
  assert.ok(h.store.readGroup('environmentVariable', 'contoso_key').pending, 'the value is owed');
  refuse = false;
  return h;
}

// Leases assembled as the root assembles them, over one real gate run, one terminal authority and the completing build's one
// hookup: each lease's configuration input over its own liveness and terminal opener, its selection made through the hookup's
// lease-port maker with the bindings the input hands it. `selections` counts each lease's selections, with the bindings handed;
// `sets` (when given) keeps each set the run is asked to open.
function assembledOver(h, { sets = null } = {}) {
  const next = withContext(h);
  const mode = G.explicitMode({ sdk: 'real', managedCreate: true });
  const client = mode.createClient(h.org.origin, { getToken: () => G.TOKEN, request: h.org.request, sleep: async () => {}, random: () => 0, now: () => 0 });
  const run = mode.runOf(client);
  run.bindManagedCreateStore(h.store);
  const view = mode.rootOf(client);
  const opening = sets && new Proxy(run, { get: (t, k) => (k === 'runManagedCreateSet' ? (...a) => { sets.push(a[1]); return Reflect.apply(t[k], t, a); } : Reflect.get(t, k)) });
  const authority = createTerminalAuthority({ postValue: B.postPlannedVariableValue, deleteCode: B.DELETE_CODE });
  authority.bindValueEntrance({ classifierFor: E.classifierFor, acceptValueResult: E.acceptValueResult });
  const pc = next.protectedConfiguration;
  const selections = [];
  const lease = (spec = SPEC) => {
    const state = { live: true };
    const ready = () => state.live;
    const terminal = createTerminalOpener({ port: (l) => authority.port(l), ready, store: () => next.store, managed: true, context: { claimValue: (t, a) => next.ctx.claimValue(t, a) } });
    const select = (given) => {
      selections.push(given);
      return Object.freeze({ port: protectedLeasePort(pc, { spec, dataverse: h.sdk.dataverse, solution: SOL, bindings: completing().configurationBindings, sdk: h.sdk }, given), preflight: pc.preflight, sweep: pc.sweep, obligations: pc.obligations, publicationHint: pc.publicationHint });
    };
    const input = createConfigurationInput({ run: opening || run, view, ready, provisionOf: (c) => c.sdk, solutionOf: (c) => c.sdk, terminal, protectedContext: () => next.ctx, managed: true, plainCreates: () => assert.fail('a protected lease asks for no plain port'), select });
    return { state, input };
  };
  // One configuration pass through `port`, a port a lease selected (kept, it is used whether or not its lease is still ready).
  const pass = (port, spec = SPEC, opts = completing()) => configPass({ ...next, protectedConfiguration: { ...pc, port: () => port } }, spec, opts);
  return { next, lease, selections, pass };
}

test('a lease\'s selected port completes an owed value through that lease\'s own terminal port, its checked set the hookup context\'s; a port a finished lease selected refuses unsent while the next lease\'s writes, and nothing is written onto the context', async () => {
  const h = await owedValue();
  const { next, lease, selections, pass } = assembledOver(h);
  const before = Reflect.ownKeys(next.ctx).map((k) => [k, Object.getOwnPropertyDescriptor(next.ctx, k)]);
  const a = lease();
  const viewA = selectedViewOf(a.input);
  assert.ok(Object.isFrozen(viewA));
  assert.deepEqual(Reflect.ownKeys(viewA), VIEW);
  assert.ok(protectedOperationSeam(viewA.port), 'a sealed protected port');
  assert.equal(selectedViewOf(a.input), viewA, 'selected once for the lease');
  const b = lease();
  a.state.live = false;
  // The port lease A selected, used while lease B is ready: its bindings are lease A's, so its value claim is refused unsent.
  const mark = h.org.requests.length;
  await assert.rejects(pass(viewA.port));
  assert.deepEqual(h.org.requests.slice(mark).filter((r) => r.method !== 'GET'), [], 'lease A\'s port sent nothing');
  assert.ok(h.store.readGroup('environmentVariable', 'contoso_key').pending, 'and the value is still owed');
  const leaseA = await failure(Promise.resolve().then(() => selectedViewOf(a.input)));
  assert.equal(leaseA && leaseA.code, TERMINAL_CODES.LEASE, 'a finished lease selects nothing');
  // Lease B's port completes it: claimed, then its one POST sent in the lease's value set, answered by the context's checked run.
  const requests = await pass(selectedViewOf(b.input).port);
  assert.equal(requests.filter(isValuePost).length, 1, 'the value, once');
  assert.equal(h.store.readGroup('environmentVariable', 'contoso_key').pending, null, 'the attempt committed');
  assert.equal(selectedViewOf(b.input), selectedViewOf(b.input));
  assert.notEqual(selectedViewOf(b.input).port, viewA.port, 'each lease its own port');
  assert.equal(selections.length, 2, 'one selection per lease');
  for (const given of selections) assert.deepEqual(Reflect.ownKeys(given), ['configurationPort', 'managedPort']);
  assert.notEqual(selections[0].configurationPort, selections[1].configurationPort);
  assert.deepEqual(Reflect.ownKeys(next.ctx).map((k) => [k, Object.getOwnPropertyDescriptor(next.ctx, k)]), before, 'nothing was written onto the context');
});

test('a lease\'s selected port runs an ordinary set it owes through the lease\'s managed port: one checked set over the lease\'s view, its send through that set\'s own child only', async () => {
  const h = await configHarness();
  const { spec } = await savedUnpublishedRule(h);
  const { lease, pass } = assembledOver(h);
  const isPublish = (r) => r.method === 'POST' && /PublishDuplicateRule/.test(r.path);
  const l = lease(spec);
  const requests = await pass(selectedViewOf(l.input).port, spec, {});
  assert.equal(requests.filter(isPublish).length, 1, 'the owed publication, once');
  assert.equal(h.store.readGroup('duplicateRule', 'email').pending, null, 'settled');
});

test('the lease\'s ordinary set: through its selected port\'s binding, a value terminal, a look-alike record, a misshapen entry or an `artifact` in any form is refused typed and unsent before any argument is read, and an admitted set runs the snapshot that was checked; the managed maker\'s set admits no claim at all', async () => {
  const h = await owedValue();
  const sets = [];
  const { lease, selections } = assembledOver(h, { sets });
  const l = lease();
  selectedViewOf(l.input);
  const given = selections.at(-1);
  const reads = { label: 0, attempts: 0, artifact: 0, sends: 0 };
  const { token } = h.store.readGroup('environmentVariable', 'contoso_key').pending;
  const claim = () => ({ family: 'environmentVariable', key: 'contoso_key', token, epoch: 1 });
  const ordinary = (attempts) => ({ attempts, classify: () => 'ok', deleteCode: B.DELETE_CODE, get label() { reads.label += 1; return 'ordinary'; } });
  const terminal = Object.freeze(Object.create(null));
  const inner = () => { reads.sends += 1; };
  const sent = h.org.requests.length;
  const before = JSON.stringify(h.store.readGroup('environmentVariable', 'contoso_key'));
  const refusals = [];
  for (const [what, args] of [
    ['a value terminal as the arguments', terminal], ['a value terminal as an entry', ordinary([terminal])], ['a list mixing one in', ordinary([claim(), terminal])],
    ['an empty record', {}], ['no record', null], ['a string', 'attempts'], ['a list as the arguments', [claim()]], ['no entries', ordinary([])],
    ['a hole', ordinary([claim(), , claim()])], ['an empty token', ordinary([{ ...claim(), token: '' }])],
    ['an accessor token', ordinary([Object.defineProperty(claim(), 'token', { get: () => token, enumerable: true })])],
    ['entries behind an accessor', Object.defineProperty(ordinary([]), 'attempts', { get: () => { reads.attempts += 1; return [claim()]; } })],
    ['a throwing trap', ordinary(new Proxy([claim()], { getOwnPropertyDescriptor: () => { throw new Error('trap'); } }))],
    ['an artifact, undefined', Object.assign(ordinary([claim()]), { artifact: undefined })],
    ['an artifact, non-enumerable', Object.defineProperty(ordinary([claim()]), 'artifact', { value: terminal })],
    ['an artifact, an accessor', Object.defineProperty(ordinary([claim()]), 'artifact', { get: () => { reads.artifact += 1; return terminal; } })],
    ['an artifact, inherited', Object.create({ artifact: terminal }, Object.getOwnPropertyDescriptors(ordinary([claim()])))],
    // A proxy whose `has` hides `artifact` while `ownKeys` lists it (configurable, so the trap keeps the proxy's invariants).
    ['an artifact a proxy hides from `in`', new Proxy(Object.defineProperty(ordinary([claim()]), 'artifact', { get: () => { reads.artifact += 1; return terminal; }, enumerable: true, configurable: true }), { has: (t, k) => k !== 'artifact' && Reflect.has(t, k) })],
  ]) refusals.push([what, await failure(given.managedPort.set(args, inner))]);
  // The managed maker's set: a claim of the right shape (the owed value's own token and epoch) is still no claim it was handed.
  refusals.push(['the managed maker\'s set', await failure(managedSetOf(l.input)(ordinary([claim()]), inner))]);
  for (const [what, e] of refusals) {
    assert.equal(e && e.code, TERMINAL_CODES.REFUSED, what);
    assert.deepEqual(e[Symbol.for('power-platform-skills.gate-refusal')], { sentBefore: 0 }, `${what}: marked unsent`);
  }
  assert.deepEqual(reads, { label: 0, attempts: 0, artifact: 0, sends: 0 }, 'nothing was read or run');
  assert.deepEqual(sets, [], 'the run was never asked for a set');
  assert.equal(h.org.requests.length, sent, 'nothing was sent');
  assert.equal(JSON.stringify(h.store.readGroup('environmentVariable', 'contoso_key')), before, 'nothing was marked');
  // Admitted, the label is read once, after the check: what it changes on the caller's objects does not reach the set.
  const entry = { ...claim(), token: 'token-sample' };
  const list = [entry];
  const args = { attempts: list, classify: () => 'ok', deleteCode: B.DELETE_CODE, get label() { reads.label += 1; entry.token = 'swapped'; list.push(terminal); return 'ordinary'; } };
  await failure(given.managedPort.set(args, inner));
  assert.equal(reads.label, 1, 'the label, read once');
  assert.equal(sets.length, 1, 'one set');
  assert.deepEqual(sets[0].entries, [{ token: 'token-sample', epoch: 1 }], 'the entries that were checked');
  // An admission is the one call the port made: the very same arguments and `inner`, handed again to the managed maker's set once
  // that call has settled, are refused unsent; nothing is read and no set opens.
  const once = ordinary([{ ...claim(), token: 'token-once' }]);
  await failure(given.managedPort.set(once, inner));
  assert.equal(reads.label, 2, 'the admitted call read its label');
  assert.equal(sets.length, 2, 'and opened its set');
  const again = await failure(managedSetOf(l.input)(once, inner));
  assert.equal(again && again.code, TERMINAL_CODES.REFUSED, 'the same call again');
  assert.deepEqual(again[Symbol.for('power-platform-skills.gate-refusal')], { sentBefore: 0 }, 'marked unsent');
  assert.equal(reads.label, 2, 'its label not read again');
  assert.equal(sets.length, 2, 'no set opened');
});
// The root: a build over the real terminal part's hookup maker, counted, with the managed create kit and the carrier.
const ENV = 'https://contoso.crm.dynamics.com';
const CONFIGURATION = Object.freeze({ approvals: Object.freeze([]), retirements: Object.freeze([]), bindings: null });
async function world(serverAnswer) {
  const made = [];
  const real = engineBuildParts(ENV).terminal.protectedConfigurationFor;
  const terminal = Object.freeze({ ...TERMINAL, protectedConfigurationFor: (...args) => { const hookup = real(...args); made.push(hookup); return hookup; } });
  const w = await witness({ managed: true, terminal, configuration: CONFIGURATION, writeRootExtra: { barrier: createPublicationBarrier(), managedCreate: G.MC_KIT }, ...(serverAnswer ? { serverAnswer } : {}) });
  const store = openManagedContext({ workspaceDir: makeTempDir('root-selected-port-'), environment: ENV, appUniqueName: 'contoso_app', solutionUniqueName: 'contoso', barrier: createPublicationBarrier() }).store;
  const done = async () => { try { await w.built.settle({ r: { ok: true }, thrown: null }); } finally { await w.server.close(); } };
  return { w, store, made, done };
}
const boundOf = (w) => w.counts.sealed[w.counts.sealed.length - 1].ref.bound;
const sent = (w) => w.server.seen.length;

test('the build body is handed each ready lease\'s selected port through the sealer\'s record only: a frozen view of the hookup\'s own members, selected at first use, never at the lease\'s mint, and refused once its lease is over', async () => {
  const { w, store, made, done } = await world();
  try {
    w.built.latchBindingGroups({ store });
    const views = [];
    let keptBound;
    for (const kind of ['attempt', 'post']) {
      await w.built.withAttempt(kind, async () => {
        const bound = boundOf(w);
        keptBound = keptBound || bound;
        assert.equal(typeof bound.configurationView, 'function');
        assert.equal(made.length, kind === 'attempt' ? 0 : 1, 'nothing is made while a lease is minted');
        const v = bound.configurationView();
        views.push(v);
        assert.ok(Object.isFrozen(v));
        assert.deepEqual(Reflect.ownKeys(v), VIEW);
        for (const name of VIEW.slice(1)) assert.equal(v[name], made[0][name], `the hookup's own ${name}`);
        assert.ok(protectedOperationSeam(v.port), 'a sealed protected port');
        assert.equal(bound.configurationView(), v, 'one selection for the lease');
        if (kind === 'post') {
          const e = await failure(Promise.resolve().then(() => keptBound.configurationView()));
          assert.equal(e && e.code, TERMINAL_CODES.LEASE, 'the first lease\'s channel, kept');
          // The first lease's port reads through its own lease's fenced reader: refused, unsent. This lease's port reads.
          const mark = sent(w);
          await failure(Promise.resolve().then(() => protectedOperationSeam(views[0].port).read('customApi', '11111111-2222-4333-8444-555555555555')));
          assert.equal(sent(w), mark, 'a retained port sends nothing');
          await failure(Promise.resolve().then(() => protectedOperationSeam(v.port).read('customApi', '11111111-2222-4333-8444-555555555555')));
          assert.equal(sent(w), mark + 1, 'the ready lease\'s port reads');
        }
      });
    }
    assert.equal(made.length, 1, 'one hookup across both leases');
    assert.notEqual(views[0].port, views[1].port);
    assert.equal(Object.hasOwn(made[0].ctx, 'managedPort') || Object.hasOwn(made[0].ctx, 'configurationPort'), false, 'nothing is written onto the hookup\'s context');
    const all = reachable(...w.counts.inputs.configuration, ...views);
    for (const held of [store, made[0], made[0].ctx]) assert.equal(all.has(held), false, 'the hookup itself is reachable from neither the maker\'s input nor the selected view');
  } finally { await done(); }
});

// A Custom API row as the protected reader selects it: every mapped column, the implementation lookup included. The default (plain)
// reader leaves that lookup out of its $select, which is how a read of the row here is told apart as the seam's or the plain one.
const API_ID = 'a1a1a1a1-0000-4000-8000-000000000009';
const OTHER_ID = 'a1a1a1a1-0000-4000-8000-00000000000a';
const API_ROW = { customapiid: API_ID, uniquename: 'contoso_Calc', name: 'Calc', displayname: 'Calc', description: null, bindingtype: 0, boundentitylogicalname: null, isfunction: false, isprivate: false, allowedcustomprocessingsteptype: 0, workflowsdkstepenabled: false, executeprivilegename: null, _plugintypeid_value: null };
const { _plugintypeid_value: _lookup, ...API_ROW_PLAIN } = API_ROW;
const codeOf = (p) => failure(p).then((e) => (e && e.code) || e);

// The witness's spec does not opt in (no configurationIdentity "stable-v1"), so its managed lease is protected (debt) eligible but
// makes no exact edit: an existing row's edit here is an ordinary one, proved through the selected port's own exact read.
test('a protected-eligible lease whose spec did not opt in edits an existing row as an ordinary edit, proved through its selected port\'s own exact read only: present → one read, then its push; unknown or another row → target-absent, nothing pushed, no plain read; the row found gone in a later lease → target-absent', async () => {
  let reply = null;
  const reads = { seam: 0, plain: 0 };
  const serverAnswer = (s) => {
    if (s.method === 'GET' && s.path.toLowerCase().includes(`/customapis(${API_ID})`)) {
      if (s.path.includes('_plugintypeid_value')) reads.seam += 1; else reads.plain += 1;
      return reply;
    }
    return emptyAnswer(s);
  };
  const { w, store, done } = await world(serverAnswer);
  try {
    w.built.latchBindingGroups({ store });
    const target = { kind: 'customApi', id: API_ID };
    for (const [what, answer, present] of [
      ['present', { status: 200, body: API_ROW }, true],
      ['unknown: the implementation lookup left out (a row the plain reader would take)', { status: 200, body: API_ROW_PLAIN }, false],
      ['unknown: a 404 that is not Dataverse\'s "does not exist"', { status: 404, body: {} }, false],
      ['another row', { status: 200, body: { ...API_ROW, customapiid: OTHER_ID } }, false],
      ['gone, after it was present in an earlier lease', { status: 404, body: { error: { code: '0x80040217' } } }, false],
    ]) {
      reply = answer;
      await w.built.withAttempt('attempt', async () => {
        const input = w.counts.inputs.configuration.at(-1);
        const before = reads.seam;
        const writes = w.server.seen.filter((s) => s.method !== 'GET').length;
        let ran = 0;
        const run = input.edits.run(target, async (writer) => { ran += 1; return failure(writer.push(undefined)); });
        if (present) {
          const { result } = await run;
          // Its push opened the lease's own parent and reached the solution SDK, which answers it (no local artifact of that row).
          assert.ok(result && ![TERMINAL_CODES.REFUSED, TERMINAL_CODES.ABSENT, TERMINAL_CODES.LEASE].includes(result.code), `${what}: pushed (${result && result.code})`);
          assert.equal(ran, 1, what);
          await input.edits.run(target, async () => { ran += 1; });
          assert.equal(ran, 2, 'the lease\'s next edit of the row is proved by that read');
        } else {
          assert.equal(await codeOf(run), TERMINAL_CODES.ABSENT, what);
          assert.equal(ran, 0, `${what}: the work never ran`);
          assert.equal(w.server.seen.filter((s) => s.method !== 'GET').length, writes, `${what}: nothing was sent`);
        }
        assert.equal(reads.seam - before, 1, `${what}: one exact read, through the selected port\'s own reader`);
      });
    }
    assert.equal(reads.plain, 0, 'never the plain reader');
  } finally { await done(); }
});
