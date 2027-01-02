'use strict'; // @test area=build layer=root kind=behaviour
// A protected exact edit through the build root's edit terminal (engine/gates/edit-writer.js `edits.run`), over the real terminal
// authority, the real set drivers and configuration input (scripts/host/build-create-drivers.js) and the real protected
// configuration port a lease selects (selectLeasePort, as the root's hookup does), against a loopback org.
//
// An edit is exact only when no live creation of the lease is covered by it, the spec opted in (configurationIdentity
// "stable-v1"), and the selected port answers that it updates the kind itself (`exact` and `updates(kind)`): never a caller's flag,
// a key or a grant.
// Such an edit is ONE operation the authority mints and the protected driver runs: the port's own update reads the bound rows,
// the driver proves the row by those reads (else one keyed GET by the lease), and only then does the authority's one set open and
// the family's work get the writer, that set's grant and the plan's child ids. The writer's one push goes under the set's live
// child, never under a parent token of the lease. A row nothing proves is `target-absent`, and nothing is pushed.

require('../helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const G = require('../helpers/gate-pairs.js');
const B = require('../../../../../../plugins/model-apps/scripts/host/configuration-create-bindings.js');
const E = require('../../../../../../plugins/model-apps/scripts/host/configuration-value-entrance.js');
const { readDeploymentBindings } = require('../../../../../../plugins/model-apps/scripts/host/configuration-artifacts.js');
const { SOL, configSpec, configHarness, withContext, configPass } = require('../helpers/protected-config-harness.js');
const { createTerminalAuthority, TERMINAL_CODES } = require('../../../../../../plugins/model-apps/engine/gates/build-ports.js');
const { isLeaseParent } = require('../../../../../../plugins/model-apps/engine/gates/build-operations.js');
const { createConfigurationInput, selectedViewOf, selectLeasePort } = require('../../../../../../plugins/model-apps/scripts/host/build-create-drivers.js');
const { createTerminalOpener } = require('../../../../../../plugins/model-apps/engine/build/apply-lease-ports.js');

const GATE_REFUSAL = Symbol.for('power-platform-skills.gate-refusal');
const failure = (p) => Promise.resolve(p).then(() => null, (e) => e);
const unsent = (e) => { try { return !!e && !!e[GATE_REFUSAL] && e[GATE_REFUSAL].sentBefore === 0; } catch { return false; } };

// A string variable bound with no value: giving it its first value is an edit whose plan creates one new child (`value`).
const SPEC = configSpec({ customApis: [], environmentVariables: [{ schemaName: 'contoso_Flag', type: 'string' }] });
const withValue = () => readDeploymentBindings({ EnvironmentVariables: [{ SchemaName: 'contoso_Flag', Value: 'on' }] }, SPEC);
const KIND = 'environmentVariable';
// The same declarations with no opt-in: a managed (debt-eligible) lease whose spec never chose stable-v1 makes no exact edit.
const { configurationIdentity: _optIn, ...NOT_OPTED_IN } = SPEC;
const isRootRead = (id) => (r) => r.method === 'GET' && r.path.toLowerCase().startsWith(`/environmentvariabledefinitions(${id})`);
const writes = (requests) => requests.filter((r) => r.method !== 'GET');
const GONE = Object.freeze({ statusCode: 404, body: { error: { code: '0x80040217', message: 'Does Not Exist' } } });

// The variable bound with no value, by an ordinary protected pass; then one lease as the root assembles it, over one real gate run
// and one terminal authority. `pushes` and `children` record, at the lease the authority is handed, each push's parent and each
// operation set's child; the lease's own `rowSeen` / `readRow` (its row proof) stay reachable as `lease()`.
async function boundVariable({ intercept, optIn = true } = {}) {
  let hook = null;
  const h = await configHarness({ intercept: (req) => (hook ? hook(req) : intercept ? intercept(req) : undefined) });
  await configPass(h, SPEC, {});
  const group = h.store.readGroup(KIND, 'contoso_flag');
  assert.ok(group.committed && !group.pending, 'the variable is bound');
  const root = group.committed.records.find((r) => r.kind === KIND);
  const next = withContext(h);
  const mode = G.explicitMode({ sdk: 'real', managedCreate: true });
  const client = mode.createClient(h.org.origin, { getToken: () => G.TOKEN, request: h.org.request, sleep: async () => {}, random: () => 0, now: () => 0 });
  const run = mode.runOf(client);
  run.bindManagedCreateStore(h.store);
  const view = mode.rootOf(client);
  const authority = createTerminalAuthority({ postValue: B.postPlannedVariableValue, deleteCode: B.DELETE_CODE });
  authority.bindValueEntrance({ classifierFor: E.classifierFor, acceptValueResult: E.acceptValueResult });
  const state = { live: true };
  const ready = () => state.live;
  const pushes = [];
  const children = [];
  let lease = null;
  const port = (l) => {
    lease = Object.freeze({
      ...l,
      push: (kind, id, parent) => { pushes.push({ kind, id, parent }); return l.push(kind, id, parent); },
      openManagedSet: (op, args, inner) => l.openManagedSet(op, args, (child) => { children.push(child); return inner(child); }),
    });
    return authority.port(lease);
  };
  const terminal = createTerminalOpener({ port, ready, store: () => h.store, managed: true, context: { claimValue: (t, a) => next.ctx.claimValue(t, a) } });
  const pc = next.protectedConfiguration;
  const select = (given) => Object.freeze({ port: selectLeasePort(pc, { spec: optIn ? SPEC : NOT_OPTED_IN, dataverse: h.sdk.dataverse, solution: SOL, bindings: withValue(), sdk: h.sdk }, given), preflight: pc.preflight, sweep: pc.sweep, obligations: pc.obligations, publicationHint: pc.publicationHint });
  const input = createConfigurationInput({ run, view, ready, provisionOf: (c) => c.sdk, solutionOf: (c) => c.sdk, terminal, protectedContext: () => next.ctx, managed: true, plainCreates: () => assert.fail('a protected lease asks for no plain port'), select });
  const id = root.id.toLowerCase();
  // The family's own copy of the row, in the run's workspace, as the configuration maker holds it before it edits.
  await view.sdk.fetchArtifact(KIND, id, { overwrite: true });
  const target = { kind: KIND, key: root.key, id };
  const hooked = (fn) => { hook = fn; };
  return { h, input, view, id, target, pushes, children, state, ready, lease: () => lease, hooked };
}

// The family's work as the configuration maker does it: the new child at the id the plan derived, then the writer's one push.
const giveValue = (t, works, before = async () => {}) => async (writer, grant, ids) => {
  works.push({ writer, grant, ids });
  await before(writer, grant);
  await t.view.sdk.updateElement(KIND, t.id, '/currentValue', { id: ids.childIds.value, value: 'on' });
  return writer.push(grant);
};

test('an exact edit with a planned new child: one operation set, one grant and the plan\'s child ids to one writer, its one push under that set\'s live child; a copied writer, a missing or foreign grant and a second push are refused unsent; the answer is { result } after the driver settles', async () => {
  const t = await boundVariable();
  const mark = t.h.org.requests.length;
  const works = [];
  const refusals = {};
  let late = null;
  // A caller's flag says "not exact": the port's own answer decides, so it is ignored.
  const answer = await t.input.edits.run({ ...t.target, exact: false }, giveValue(t, works, async (writer, grant) => {
    refusals.copied = await failure({ ...writer }.push(grant));
    refusals.none = await failure(writer.push(undefined));
    refusals.foreign = await failure(writer.push(Object.freeze(Object.create(null))));
    late = { writer, grant };
  }));
  assert.deepEqual(Reflect.ownKeys(answer), ['result'], 'the outward answer is { result }');
  assert.equal(works.length, 1, 'one work, one writer');
  const [{ grant, ids }] = works;
  assert.ok(grant && Object.isFrozen(grant) && Object.getPrototypeOf(grant) === null, 'the set\'s one grant');
  assert.deepEqual(Reflect.ownKeys(ids), ['childIds']);
  assert.deepEqual(Object.keys(ids.childIds), ['value'], 'the plan\'s new child, no other writer');
  for (const [what, e] of Object.entries(refusals)) {
    assert.equal(e && e.code, TERMINAL_CODES.REFUSED, what);
    assert.ok(unsent(e), `${what}: marked as sending nothing`);
  }
  const second = await failure(late.writer.push(late.grant));
  assert.ok(second && second.code === TERMINAL_CODES.SPENT && unsent(second), 'a second push, unsent');
  assert.equal(t.pushes.length, 1, 'one push');
  assert.equal(t.children.length, 1, 'one operation set');
  assert.equal(t.pushes[0].parent, t.children[0], 'pushed under that set\'s child');
  assert.equal(isLeaseParent(t.pushes[0].parent, t.ready), false, 'never under a parent token of the lease');
  const group = t.h.store.readGroup(KIND, 'contoso_flag');
  assert.equal(group.pending, null, 'the edit settled');
  const value = group.committed.records.find((r) => r.kind === 'environmentVariableValue');
  assert.equal(value && value.id.toLowerCase(), ids.childIds.value.toLowerCase(), 'the child took the id the plan derived');
  const sent = writes(t.h.org.requests.slice(mark));
  assert.ok(sent.length > 0, 'the edit was sent');
  assert.equal(t.h.org.requests.slice(mark).filter(isRootRead(t.id)).length >= 1, true);
});

test('the row is proved by the operation\'s own exact reads: no extra GET when they found it; a newer read that found it gone leaves one keyed GET, and a present answer to it is the proof', async () => {
  const t = await boundVariable();
  // Proved by its own read: every keyed read of the root before the push is the port's own (one, locating the bound item).
  let mark = t.h.org.requests.length;
  await t.input.edits.run(t.target, giveValue(t, []));
  let before = t.h.org.requests.slice(mark);
  before = before.slice(0, before.findIndex((r) => r.method !== 'GET'));
  assert.equal(before.filter(isRootRead(t.id)).length, 1, 'one exact read of the row, the port\'s own');

  // Another lineage's proof does not stand for this operation's: once a newer read found the row gone (removing every proof issued
  // before it) and the lease's own read found it again, the operation still makes its own one keyed GET.
  const u = await boundVariable();
  let armed = true;
  let gone = false;
  u.hooked(async (req) => {
    if (armed && req.method === 'GET' && req.path.startsWith('/environmentvariablevalues')) {
      armed = false;
      gone = true;
      assert.equal((await u.lease().readRow(KIND, u.id)).status, 404);
      gone = false;
      assert.equal((await u.lease().readRow(KIND, u.id)).status, 200);
      assert.equal(u.lease().rowSeen(KIND, u.id), true, 'the lease\'s own lineage holds a proof');
    }
    return gone && isRootRead(u.id)(req) ? GONE : undefined;
  });
  mark = u.h.org.requests.length;
  await u.input.edits.run(u.target, giveValue(u, []));
  assert.equal(armed, false, 'the interleaving ran');
  before = u.h.org.requests.slice(mark);
  before = before.slice(0, before.findIndex((r) => r.method !== 'GET'));
  assert.equal(before.filter(isRootRead(u.id)).length, 4, 'the port\'s read, the two reads of the other lineage, and the operation\'s own GET');
  assert.equal(u.pushes.length, 1);
});

test('a row the operation cannot prove is target-absent, unsent: gone or unreadable at its one keyed GET, nothing is pushed and the work never runs', async () => {
  for (const [what, answer] of [['gone', GONE], ['unreadable', { statusCode: 500, body: { error: { code: '0x80040216', message: 'unavailable' } } }]]) {
    const t = await boundVariable();
    let armed = true;
    // After the port's own reads: a newer read (the lease's) finds the row gone, which removes the operation's proof of it; the
    // operation's one keyed GET is then answered `answer` (each retry of it too).
    const answers = [];
    t.hooked(async (req) => {
      if (armed && req.method === 'GET' && req.path.startsWith('/environmentvariablevalues')) {
        armed = false;
        answers.push(GONE, answer);
        assert.equal((await t.lease().readRow(KIND, t.id)).status, 404);
        return undefined;
      }
      // The last answer stands: the client retries a 5xx, and an unreadable row stays unreadable.
      return answers.length && isRootRead(t.id)(req) ? (answers.length > 1 ? answers.shift() : answers[0]) : undefined;
    });
    const mark = t.h.org.requests.length;
    const works = [];
    const e = await failure(t.input.edits.run(t.target, giveValue(t, works)));
    assert.equal(e && e.code, TERMINAL_CODES.ABSENT, what);
    assert.ok(unsent(e), `${what}: marked as sending nothing`);
    assert.equal(works.length, 0, `${what}: the work never ran`);
    assert.equal(t.pushes.length, 0, `${what}: nothing pushed`);
    assert.equal(t.children.length, 0, `${what}: no operation set opened`);
    assert.deepEqual(writes(t.h.org.requests.slice(mark)), [], `${what}: nothing sent`);
  }
});

test('eligibility is the selected port\'s: a kind it does not edit exactly stays a plain edit whatever the caller\'s flag says, and a caller that wraps the port\'s own update in its work is refused unsent', async () => {
  const t = await boundVariable();
  // A duplicate rule is not one the port updates: a flag on the target does not make it exact. Its plain route proves the row by the
  // lease's one keyed GET (it is not there: target-absent) and never opens an operation set.
  const rule = { kind: 'duplicateRule', key: 'email', id: 'a1a1a1a1-0000-4000-8000-000000000001', exact: true };
  const e = await failure(t.input.edits.run(rule, async () => assert.fail('the work ran')));
  assert.equal(e && e.code, TERMINAL_CODES.ABSENT);
  assert.equal(t.children.length, 0, 'no operation set');

  // The port's own update called from inside the work (an exact update the caller drives itself) is not an operation the driver
  // runs: the port refuses it unsent, the outer edit pushes nothing, and its attempt is not left pending.
  const port = selectedViewOf(t.input).port;
  const mark = t.h.org.requests.length;
  let nested = null;
  const outer = await failure(t.input.edits.run(t.target, async (writer, grant, ids) => {
    nested = await failure(port.update({ kind: KIND, key: t.target.key, id: t.id }, async () => writer.push(grant)));
    throw nested;
  }));
  assert.equal(nested && nested.code, 'create-port-set-unsupported', 'the port runs no update that is not the driver\'s operation');
  assert.equal(outer, nested);
  assert.equal(t.pushes.length, 0, 'nothing pushed');
  assert.deepEqual(writes(t.h.org.requests.slice(mark)), [], 'nothing sent');
  assert.equal(t.h.store.readGroup(KIND, 'contoso_flag').pending, null, 'no attempt left pending');
});

test('an opted-in exact edit needs its own data key: a missing, blank, inherited or accessor key is refused unsent before the driver, any read, a set or the work; a well-formed key or id the port has not bound keeps the port\'s own refusal', async () => {
  const t = await boundVariable();
  let got = 0;
  const accessor = Object.defineProperty({ kind: KIND, id: t.id }, 'key', { get: () => { got += 1; return t.target.key; }, enumerable: true });
  const inherited = Object.assign(Object.create({ key: t.target.key }), { kind: KIND, id: t.id });
  for (const [what, target] of [['missing', { kind: KIND, id: t.id }], ['blank', { ...t.target, key: '  ' }], ['inherited', inherited], ['an accessor', accessor]]) {
    const mark = t.h.org.requests.length;
    const e = await failure(t.input.edits.run(target, async () => assert.fail(`${what}: the work ran`)));
    assert.equal(e && e.code, TERMINAL_CODES.REFUSED, what);
    assert.ok(unsent(e), `${what}: marked as sending nothing`);
    assert.equal(t.h.org.requests.length, mark, `${what}: not even a read`);
  }
  assert.equal(got, 0, 'the accessor was never run');
  for (const [what, target, code] of [['a key it does not declare', { ...t.target, key: 'contoso_other' }, 'CONFIGURATION_INTENT_NOT_FOUND'], ['an id it has not bound', { ...t.target, id: 'a1a1a1a1-0000-4000-8000-000000000001' }, 'create-identity-unverified']]) {
    const e = await failure(t.input.edits.run(target, async () => assert.fail(`${what}: the work ran`)));
    assert.equal(e && e.code, code, what);
  }
  assert.equal(t.pushes.length + t.children.length, 0, 'nothing pushed, no set opened');
});

test('eligibility is captured when the port is selected: members swapped on the selected port before or between edits leave an opted-in edit exact, and its answer is exactly its work\'s value', async () => {
  const t = await boundVariable();
  const port = selectedViewOf(t.input).port;
  port.exact = false;
  port.updates = () => false;
  const works = [];
  let pushed;
  // The port acknowledges an edit by its push's answer, so that answer is the work's value here.
  const answer = await t.input.edits.run(t.target, async (writer, grant, ids) => { pushed = await giveValue(t, works)(writer, grant, ids); return pushed; });
  assert.deepEqual(Reflect.ownKeys(answer), ['result']);
  assert.ok(pushed !== undefined && answer.result === pushed, 'exactly the work\'s value');
  Object.defineProperty(port, 'exact', { get: () => false, configurable: true });
  try { Object.defineProperty(port, 'updates', { value: () => false }); } catch { /* the port keeps its methods unconfigurable */ }
  await failure(t.input.edits.run(t.target, async (writer, grant, ids) => { works.push({ writer, grant, ids }); return writer.push(grant); }));
  assert.equal(works.length, 2);
  for (const { grant, ids } of works) assert.ok(grant && ids && ids.childIds, 'a set\'s grant and the plan\'s child ids');
  assert.deepEqual(t.pushes.map((p) => p.parent), t.children, 'each push under its own set\'s child');
  assert.equal(t.children.length, 2);
});

test('an exact edit takes its id already normalized: an upper-case or braced id is refused unsent before any read, set or work', async () => {
  const t = await boundVariable();
  for (const id of [t.id.toUpperCase(), `{${t.id}}`]) {
    const mark = t.h.org.requests.length;
    const e = await failure(t.input.edits.run({ ...t.target, id }, async () => assert.fail('the work ran')));
    assert.ok(e && e.code === TERMINAL_CODES.REFUSED && unsent(e), `${id}: refused, unsent`);
    assert.equal(t.h.org.requests.length, mark, `${id}: not even a read`);
  }
  assert.equal(t.pushes.length + t.children.length, 0);
});

test('a later exact edit cannot be redirected: an earlier edit\'s writer and grant are refused unsent and spend nothing, so its own writer still pushes once under its own set\'s child', async () => {
  const t = await boundVariable();
  let late = null;
  await t.input.edits.run(t.target, giveValue(t, [], async (writer, grant) => { late = { writer, grant }; }));
  const refusals = {};
  await failure(t.input.edits.run(t.target, async (writer, grant) => {
    refusals.staleWriter = await failure(late.writer.push(grant));
    refusals.staleGrant = await failure(writer.push(late.grant));
    assert.notEqual(grant, late.grant, 'a set of its own');
    return writer.push(grant);
  }));
  assert.ok(refusals.staleWriter && refusals.staleWriter.code === TERMINAL_CODES.SPENT && unsent(refusals.staleWriter), 'the earlier writer, spent');
  assert.ok(refusals.staleGrant && refusals.staleGrant.code === TERMINAL_CODES.REFUSED && unsent(refusals.staleGrant), 'the earlier set\'s grant');
  assert.equal(t.pushes.length, 2, 'one push per edit: nothing more for the refused ones');
  assert.deepEqual(t.pushes.map((p) => p.parent), t.children, 'each under its own set\'s child');
});

test('a lease whose spec did not opt in edits an existing row as an ordinary edit, whatever the target says: a flag or a key on it opens no set, hands no grant or child ids, and its push goes under a parent token of the lease', async () => {
  const t = await boundVariable({ optIn: false });
  const answer = await t.input.edits.run({ ...t.target, exact: true }, async (writer, grant, ids) => {
    assert.equal(grant, undefined);
    assert.equal(ids, undefined);
    return failure(writer.push(undefined));
  });
  assert.ok(answer.result === null || answer.result.code !== TERMINAL_CODES.REFUSED, 'pushed');
  assert.equal(t.children.length, 0, 'no operation set');
  assert.equal(t.pushes.length, 1);
  assert.equal(isLeaseParent(t.pushes[0].parent, t.ready), true, 'under a parent token of the lease');
});

// The route choice alone, over a lease double: its protected driver says every kind is exact (as an opted-in lease's would) and
// runs any operation through one set of its own, and its row read is held until the test answers it.
const PARENT = 'b2b2b2b2-0000-4000-8000-000000000001';
const CHILD = 'b2b2b2b2-0000-4000-8000-000000000002';
function double(kind = 'customApiRequestParameter', drive = null) {
  const seen = { ops: [], pushes: [], children: [], reads: [], grants: [] };
  const lease = {
    live: true,
    ready: () => lease.live,
    store: () => Object.freeze({ name: 'store' }),
    managed: true,
    context: { claimValue: () => { throw new Error('no claim here'); } },
    open: async (fn) => fn(Object.freeze({})),
    openManagedSet: async (_op, _args, inner) => { const child = Object.freeze({ n: seen.children.length }); seen.children.push(child); return inner(child); },
    push: async (kind, id, parent) => { seen.pushes.push({ kind, id, parent }); },
    plainDriver: (_op, fn) => fn({ id: CHILD, childIds: {} }, undefined),
    rowSeen: () => false,
    readRow: (kind, id) => new Promise((resolve) => { seen.reads.push({ kind, id, resolve }); }),
  };
  lease.protectedDriver = Object.defineProperty(drive ? (op, openSet, fn) => { seen.ops.push(op); return drive(op, openSet, fn); } : (op, openSet, fn) => {
    seen.ops.push(op);
    return openSet({ artifact: { kind, id: CHILD } }, (g) => { seen.grants.push(g); return fn({ id: CHILD, childIds: {} }, g); });
  }, 'exact', { value: () => true });
  const port = createTerminalAuthority({ postValue: () => Promise.reject(new Error('unused')), deleteCode: 'unused' }).port(lease);
  const answer = (status) => seen.reads.at(-1).resolve({ status });
  return { lease, port, seen, answer };
}
const tick = () => new Promise((resolve) => setImmediate(resolve));
const underParent = { kind: 'customApiRequestParameter', key: 'contoso_p', identity: { parentId: PARENT } };
const API = { kind: 'customApi', key: 'contoso_api', id: PARENT };

test('a covered edit comes first: an edit of a live creation\'s parent row is that creation\'s push under its own set\'s child, after one proof of the parent, even of a kind the lease edits exactly; a missing parent is target-absent with nothing pushed', async () => {
  for (const status of [200, 404]) {
    const d = double();
    let edit;
    await d.port.creates.run(underParent, async () => {
      edit = failure(d.port.edits.run(API, (w, g) => w.push(g)));
      await tick();
      d.answer(status);
      await edit;
    });
    const e = await edit;
    assert.equal(d.seen.ops.length, 1, `${status}: the creation's operation only, no exact edit`);
    assert.equal(d.seen.reads.length, 1, `${status}: one proof of the parent`);
    if (status === 200) {
      assert.equal(e, null);
      assert.deepEqual(d.seen.pushes, [{ kind: 'customApi', id: PARENT, parent: d.seen.children[0] }], 'once, under the creation\'s set\'s child');
    } else {
      assert.ok(e && e.code === TERMINAL_CODES.ABSENT && unsent(e), 'a missing parent');
      assert.equal(d.seen.pushes.length, 0, 'nothing pushed');
    }
  }
});

test('the covered creation is fixed before the proof: a creation that ended while the parent was read is refused unsent, and one entered meanwhile is not taken in its place', async () => {
  const d = double();
  let edit;
  await d.port.creates.run(underParent, async () => {
    edit = failure(d.port.edits.run(API, (w, g) => w.push(g)));
    await tick();
  });
  let own = null;
  await d.port.creates.run(underParent, async (ids, grant, writer) => {
    d.answer(200);
    const e = await edit;
    assert.ok(e && e.code === TERMINAL_CODES.REFUSED && unsent(e), 'the covered creation is gone: refused, unsent');
    own = await failure(writer.push(grant));
  });
  assert.equal(own, null, 'the later creation\'s own writer still pushes');
  assert.deepEqual(d.seen.pushes.map((p) => p.kind), ['customApiRequestParameter'], 'only the later creation\'s own push');
});

test('coverage is by recorded parent, not row: a live creation whose own row is the edited one covers nothing, and the edit is its own exact operation under its own set', async () => {
  const d = double('customApi');
  let own;
  await d.port.creates.run({ kind: 'customApi', key: 'contoso_api', identity: {} }, async (ids, grant, writer) => {
    const edit = failure(d.port.edits.run({ kind: 'customApi', key: 'contoso_api', id: CHILD }, (w, g) => w.push(g)));
    assert.equal(await edit, null);
    own = await failure(writer.push(grant));
  });
  assert.equal(own, null, 'the creation was not covered: its own writer still pushes');
  assert.equal(d.seen.ops.length, 2, 'the creation\'s operation and the edit\'s own');
  assert.deepEqual(d.seen.pushes, [{ kind: 'customApi', id: CHILD, parent: d.seen.children[1] }, { kind: 'customApi', id: CHILD, parent: d.seen.children[0] }], 'the edit under its own set\'s child, then the creation\'s own push under its own');
});

test('a covering creation that pushed for itself while its parent was being proved is refused unsent, nothing pushed for the edit', async () => {
  const d = double();
  let edit;
  await d.port.creates.run(underParent, async (ids, grant, writer) => {
    edit = failure(d.port.edits.run(API, (w, g) => w.push(g)));
    await tick();
    assert.equal(await failure(writer.push(grant)), null, 'the creation\'s own push');
    d.answer(200);
    const e = await edit;
    assert.ok(e && e.code === TERMINAL_CODES.REFUSED && unsent(e), 'refused, unsent');
  });
  assert.deepEqual(d.seen.pushes.map((p) => p.kind), ['customApiRequestParameter'], 'the creation\'s own push only');
});

test('the covers are fixed before the proof: a creation of the same parent entered while it is read is neither covered nor spent, and the edit pushes under the first creation\'s set; the answer is exactly the work\'s value', async () => {
  const d = double();
  const value = Object.freeze({ answered: true });
  let answer;
  let own;
  await d.port.creates.run(underParent, async () => {
    const edit = d.port.edits.run(API, async (w, g) => { await w.push(g); return value; });
    await tick();
    await d.port.creates.run(underParent, async (ids, grant, writer) => {
      d.answer(200);
      answer = await edit;
      own = await failure(writer.push(grant));
    });
  });
  assert.deepEqual(answer, { result: value });
  assert.equal(answer.result, value);
  assert.equal(own, null, 'the later creation was not spent: its own writer pushes');
  assert.deepEqual(d.seen.pushes.map((p) => p.parent), [d.seen.children[0], d.seen.children[1]], 'the edit under the first set, the later creation under its own');
});

test('an exact edit\'s work gets the grant its one set minted; its operation lives only as long as the edit, and its writer pushes nothing before that set opens', async () => {
  const d = double('customApi');
  const value = Object.freeze({ answered: true });
  let got;
  const answer = await d.port.edits.run(API, async (w, g) => { got = g; await w.push(g); return value; });
  assert.equal(got, d.seen.grants[0], 'the set\'s own grant');
  assert.equal(d.seen.grants.length, 1);
  assert.deepEqual(answer, { result: undefined }, 'a driver that answers nothing: no result');

  // A driver that keeps the opener past the edit: once the edit has settled, its operation is no longer live.
  let late = null;
  const e = double('customApi', async (op, openSet) => { late = openSet; });
  await e.port.edits.run(API, async () => assert.fail('the work ran'));
  const refused = await failure(late({ artifact: { kind: 'customApi', id: CHILD } }, async () => assert.fail('the set opened')));
  assert.equal(refused && refused.code, TERMINAL_CODES.REFUSED, 'the operation ended with its edit');
  assert.equal(e.seen.children.length, 0);

  // A driver that runs the work without opening the set: the writer has no scope to push under.
  const f = double('customApi', async (op, openSet, fn) => fn({ id: CHILD, childIds: {} }, undefined));
  let unscoped;
  await f.port.edits.run(API, async (w) => { unscoped = await failure(w.push(undefined)); });
  assert.ok(unscoped && unscoped.code === TERMINAL_CODES.REFUSED && unsent(unscoped), 'refused, unsent');
  assert.equal(f.seen.pushes.length, 0, 'nothing pushed');
});

test('no edit is entered while an exact edit\'s work runs: a nested exact, ordinary or covered edit is refused unsent and opens nothing; the outer edit goes on, and the lease is released however the work ends', async () => {
  const t = await boundVariable();
  const nested = [];
  const rule = { kind: 'duplicateRule', key: 'email', id: 'a1a1a1a1-0000-4000-8000-000000000001' };
  const answer = await t.input.edits.run(t.target, giveValue(t, [], async () => {
    const mark = t.h.org.requests.length;
    for (const target of [t.target, rule]) nested.push(await failure(t.input.edits.run(target, async () => assert.fail('the nested work ran'))));
    assert.equal(t.h.org.requests.length, mark, 'not even a read');
  }));
  assert.ok(answer.result === undefined || answer.result === null || !answer.result.code, 'the outer edit pushed');
  for (const e of nested) assert.ok(e && e.code === TERMINAL_CODES.REFUSED && unsent(e), 'a nested edit, refused unsent');
  assert.equal(t.children.length, 1, 'one set');
  assert.deepEqual(t.pushes.map((p) => p.parent), t.children, 'the outer edit\'s one push');

  // Covered, on a lease double: a creation entered inside the work, and an edit of its parent inside it.
  const d = double();
  let inner;
  await d.port.edits.run(API, async (w, g) => {
    await d.port.creates.run(underParent, async () => { inner = await failure(d.port.edits.run(API, (w2, g2) => w2.push(g2))); });
    return w.push(g);
  });
  assert.ok(inner && inner.code === TERMINAL_CODES.REFUSED && unsent(inner), 'the nested covered edit, refused unsent');
  assert.equal(d.seen.reads.length, 0, 'no proof read');

  // Released after a work that throws, and after one whose promise has its `then` overridden.
  for (const work of [async () => { throw new Error('the work failed'); }, () => Object.assign(Promise.resolve('done'), { then: () => {} })]) {
    const e = double('customApi');
    await failure(e.port.edits.run(API, work));
    assert.equal(await failure(e.port.edits.run(API, (w, g) => w.push(g))), null, 'the next edit runs');
  }
});