'use strict'; // @test area=build layer=root kind=behaviour

// The push of a build lease (scripts/host/build-create-drivers.js createConfigurationInput): the terminal authority hands it the
// one row it pushes and the parent the push is under — a plain create's or edit's parent token of the lease (engine/gates/
// build-operations.js leaseParent), or the child of the protected set the push belongs to — and the lease opens that parent and
// pushes beneath it, solution-scoped. A missing, foreign, closed or ended parent sends nothing, and no parent is looked up by row
// or falls back to the lease's own view.

// Today's executor is trapped before the context module is loaded (it keeps the function it was loaded with): a set the lease ran
// through it would be counted.
const MCT = require('../../../../../../plugins/model-apps/scripts/host/managed-create-transport.js');
const realSet = MCT.runWithManagedCreateSet;
let todayCalls = 0;
MCT.runWithManagedCreateSet = function runWithManagedCreateSet(...args) {
  todayCalls += 1;
  return realSet.apply(this, args);
};

require('../helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const G = require('../helpers/gate-pairs.js');
const B = require('../../../../../../plugins/model-apps/scripts/host/configuration-create-bindings.js');
const E = require('../../../../../../plugins/model-apps/scripts/host/configuration-value-entrance.js');
const { configSpec, configHarness, withContext, configPass } = require('../helpers/protected-config-harness.js');
const { createTerminalAuthority, TERMINAL_CODES } = require('../../../../../../plugins/model-apps/engine/gates/build-ports.js');
const { leaseParent, isLeaseParent } = require('../../../../../../plugins/model-apps/engine/gates/build-operations.js');
const { createConfigurationInput, familyAnswer, selectLeasePort } = require('../../../../../../plugins/model-apps/scripts/host/build-create-drivers.js');
const { createTerminalOpener } = require('../../../../../../plugins/model-apps/engine/build/apply-lease-ports.js');
const { protectedLeasePort } = require('../../../../../../plugins/model-apps/scripts/host/configuration-protected-sets.js');
const { engineBuildParts } = require('../../../../../../plugins/model-apps/scripts/host/engine-build-parts.js');
const { makeBuildBases } = require('../../../../../../plugins/model-apps/scripts/host/build-root-bases.js');
const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
const { witness, TERMINAL, failure } = require('../helpers/build-root-witness.js');

const ENV = 'https://contoso.crm.dynamics.com';
const SENT_NOTHING = Symbol.for('power-platform-skills.gate-refusal');
const writes = (seen) => seen.filter((s) => s.method !== 'GET');
const isApiPost = (line) => /^handoff POST \S+\/customapis\?/.test(line);

test('the build root: a plain create\'s one push reaches the wire under its own minted parent — one solution-scoped POST of the id it was handed, settled done; a writer kept past it sends nothing more, nor substituted in the next lease, whose own pair still pushes once under its own parent', async () => {
  const terminal = Object.freeze({ ...TERMINAL, plainCreates: () => engineBuildParts(ENV).terminal.plainCreates() });
  let bases;
  const w = await witness({ terminal, bases: async (...a) => (bases = await makeBuildBases(...a)), writeRootExtra: { barrier: createPublicationBarrier() } });
  try {
    let earlier = null;
    for (const n of [1, 2]) {
      await w.built.withAttempt('attempt', async () => {
        const input = w.counts.inputs.configuration.at(-1);
        let kept;
        let id;
        const answer = await input.creates.run({ kind: 'view', key: `v${n}` }, async (ids, grant, writer) => {
          id = ids.id;
          kept = writer;
          await bases.sdk.createArtifact('view', { id, name: `Probe ${n}`, entityLogicalName: 'contoso_item', columns: [{ name: 'contoso_name' }] });
          if (earlier) {
            const swapped = await failure(earlier.push(grant));
            assert.ok(swapped && swapped[SENT_NOTHING], 'the earlier lease\'s writer, substituted for this one, is refused unsent');
          }
          return writer.push(grant);
        });
        assert.equal(answer.settled, 'done', 'the push was answered');
        const sent = writes(w.server.seen);
        assert.equal(sent.length, n, 'one push for the create');
        const [post] = sent.slice(-1);
        assert.match(post.path, /^\/api\/data\/v9\.\d\/savedqueries\b/);
        assert.equal(post.headers['mscrm.solutionuniquename'], 'contoso', 'sent in the solution');
        assert.equal(JSON.parse(post.body).savedqueryid, id, 'the row the create was handed, and no other');
        const again = await failure(kept.push(undefined));
        assert.ok(again && again[SENT_NOTHING], 'a kept writer is refused unsent');
        assert.equal(writes(w.server.seen).length, n, 'and sends nothing');
        earlier = kept;
      });
    }
  } finally {
    await w.built.settle({ r: { ok: true }, thrown: null });
    await w.server.close();
  }
});

// A lease assembled as the root assembles it over one real gate run and one terminal authority, its terminal members observed on
// their way to the opener: `members` the lease's own (its push is the one under test), `pushes` each push the authority made.
// `wrap(desc, fn)` answers the [desc, work] each protected create of the pass runs with. `optIn` selects the port as the root does,
// so the pass's opted-in spec lets the lease edit exactly; without it the lease is protected-eligible but makes no exact edit.
async function assembled({ managed = false, optIn = false, h, spec, pc, ctx, wrap = (desc, fn) => [desc, fn] } = {}) {
  const mode = G.explicitMode({ sdk: 'real', managedCreate: true });
  const client = mode.createClient(h.org.origin, { getToken: () => G.TOKEN, request: h.org.request, sleep: async () => {}, random: () => 0, now: () => 0 });
  const run = mode.runOf(client);
  if (managed) run.bindManagedCreateStore(h.store);
  const view = mode.rootOf(client);
  const authority = createTerminalAuthority({ postValue: B.postPlannedVariableValue, deleteCode: B.DELETE_CODE });
  authority.bindValueEntrance({ classifierFor: E.classifierFor, acceptValueResult: E.acceptValueResult });
  const state = { live: true, members: null, pushes: [], children: [], args: null };
  const ready = () => state.live;
  const opener = createTerminalOpener({ port: (l) => authority.port(l), ready, store: () => (managed ? h.store : null), managed, context: { claimValue: (t, a) => ctx.claimValue(t, a) } });
  const terminal = {
    open: (members) => {
      state.members = members;
      return opener.open({
        ...members,
        openManagedSet: (op, args, inner) => members.openManagedSet(op, args, (child) => { state.children.push(child); return inner(child); }),
        push: (kind, id, parent) => { state.pushes.push({ kind, id, parent }); return members.push(kind, id, parent); },
      });
    },
  };
  const select = (given) => Object.freeze({ port: (optIn ? selectLeasePort : protectedLeasePort)(pc, state.args, given) });
  const input = createConfigurationInput({
    run, view, ready, provisionOf: (c) => c.sdk, solutionOf: (c) => c.sdk, terminal, protectedContext: () => (managed ? ctx : undefined), managed,
    plainCreates: () => engineBuildParts(ENV).terminal.plainCreates(), select,
  });
  // A configuration pass whose protected creates go through this lease's terminal port, as the configuration family's will.
  const port = (a) => {
    state.args = a;
    const p = pc.port(a);
    return new Proxy(p, { get(t, k) {
      if (k !== 'run') return Reflect.get(t, k);
      return async (desc, fn) => familyAnswer(await input.creates.run(...wrap(desc, fn)));
    } });
  };
  const pass = () => configPass({ ...h, ctx, sdk: view.sdk, protectedConfiguration: { ...pc, port } }, spec || configSpec());
  return { mode, view, state, input, pass, ready };
}

test('a lease\'s push opens only the parent it is handed: its own token beneath its bound view; a missing, null or look-alike parent, its view, the lease\'s liveness, another lease\'s token, or its own once the lease is over is refused unsent — never looked up by row, never the lease\'s view', async () => {
  const h = await configHarness();
  const a = await assembled({ h, ctx: {} });
  const b = await assembled({ h, ctx: {} });
  // The members exist once the terminal port is opened: a create's first entrance opens it.
  await failure(a.input.creates.run({ kind: 'view', key: 'never' }, async () => { throw new Error('stop'); }));
  await failure(b.input.creates.run({ kind: 'view', key: 'never' }, async () => { throw new Error('stop'); }));
  const { push } = a.state.members;
  const ROW = 'a1a1a1a1-0000-4000-8000-000000000001';
  const sent = h.org.requests.length;
  const own = leaseParent({ ready: a.ready });
  // The lease's own token opens a scope beneath its view and asks the SDK to push there: with no local artifact of that row the
  // SDK itself answers not-found, which is how this pin sees that the parent was opened, not refused.
  const answer = await failure(push('view', ROW, own));
  assert.equal(answer && answer.code, 'ARTIFACT_NOT_FOUND', 'the lease\'s own token is opened; the SDK answers the push');
  for (const [what, parent] of [
    ['missing', undefined], ['null', null], ['a look-alike', Object.freeze(Object.create(null))], ['the lease\'s view', a.view],
    ['the lease\'s liveness', a.ready], ['another lease\'s token', leaseParent({ ready: b.ready })],
  ]) {
    const e = await failure(push('view', ROW, parent));
    assert.equal(e && e.code, TERMINAL_CODES.REFUSED, what);
    assert.deepEqual(e[SENT_NOTHING], { sentBefore: 0 }, `${what}: marked as sending nothing`);
  }
  a.state.live = false;
  const closed = await failure(push('view', ROW, own));
  assert.equal(closed && closed.code, TERMINAL_CODES.REFUSED, 'a closed lease\'s own token');
  assert.equal(h.org.requests.length, sent, 'nothing was sent');
});

test('M→C on an assembled lease: a protected create pushes once beneath its own set\'s child, never the lease\'s view; that child, once its set has ended or handed to another lease, is refused unsent', async () => {
  const h = await configHarness();
  const next = withContext(h);
  const a = await assembled({ managed: true, h, pc: next.protectedConfiguration, ctx: next.ctx });
  const today = todayCalls;
  await a.pass();
  assert.equal(a.state.children.length, 1, 'one set for the operation');
  assert.equal(a.state.pushes.length, 1, 'one push');
  const [p] = a.state.pushes;
  assert.equal(p.kind, 'customApi');
  assert.equal(p.parent, a.state.children[0], 'beneath its own set\'s child');
  assert.notEqual(p.parent, a.view);
  assert.equal(a.mode.trace.filter(isApiPost).length, 1, 'the create left through the run, once');
  assert.equal(todayCalls, today, 'today\'s executor was never reached');
  assert.ok(h.store.readGroup('customApi', 'contoso_calc').committed, 'committed');
  const sent = h.org.requests.length;
  const ended = await failure(a.state.members.push(p.kind, p.id, p.parent));
  assert.equal(ended && ended.code, TERMINAL_CODES.REFUSED, 'a set child whose set has ended');
  const b = await assembled({ h, ctx: {} });
  await failure(b.input.creates.run({ kind: 'view', key: 'never' }, async () => { throw new Error('stop'); }));
  const foreign = await failure(b.state.members.push(p.kind, p.id, p.parent));
  assert.equal(foreign && foreign.code, TERMINAL_CODES.REFUSED, 'another lease\'s set child');
  assert.equal(h.org.requests.length, sent, 'nothing more was sent');
});

// A Custom API row the protected reader accepts at PARENT: an edit of it is proved by one exact read through the lease's selected port.
const PARENT = 'b2b2b2b2-0000-4000-8000-000000000001';
const PARENT_ROW = { customapiid: PARENT, uniquename: 'contoso_Parent', name: 'Parent', displayname: 'Parent', description: null, bindingtype: 0, boundentitylogicalname: null, isfunction: false, isprivate: false, allowedcustomprocessingsteptype: 0, workflowsdkstepenabled: false, executeprivilegename: null, _plugintypeid_value: null };
const parentRead = (req) => (req.method === 'GET' && req.path.toLowerCase().startsWith(`/customapis(${PARENT})`) ? { statusCode: 200, body: PARENT_ROW } : undefined);
const EDIT = Object.freeze({ kind: 'customApi', id: PARENT });

test('edits on an assembled lease push through the lease\'s own push: one covering a live protected set\'s creation once beneath that set\'s child, the same once its set has ended refused unsent — on a lease that edits a Custom API exactly, coverage comes first — and a plain one, on a lease that did not opt in, once beneath a fresh token of its lease each time', async () => {
  // The pass's protected create is made a child of PARENT (its identity names it as its parent), so an edit of PARENT covers it.
  const asChild = (desc) => ({ ...desc, identity: { ...(desc.identity || {}), parentId: PARENT } });
  const sentNothing = (e, what) => { assert.equal(e && e.code, TERMINAL_CODES.REFUSED, what); assert.deepEqual(e[SENT_NOTHING], { sentBefore: 0 }, what); };

  // Covered, inside the live set: the edit's one push is the creation's, beneath the set's child, opened through the lease's push.
  const h = await configHarness({ intercept: parentRead });
  const next = withContext(h);
  let covered;
  let notReady;
  const a = await assembled({ managed: true, optIn: true, h, pc: next.protectedConfiguration, ctx: next.ctx, wrap: (desc) => [asChild(desc), async () => {
    covered = await a.input.edits.run(EDIT, async (w, g) => failure(w.push(g)));
    // A set child stays live only while its lease is ready: the lease's push refuses it unsent once the lease is not.
    const [child] = a.state.children;
    a.state.live = false;
    notReady = await failure(a.state.members.push(EDIT.kind, EDIT.id, child));
    a.state.live = true;
  }] });
  await failure(a.pass());
  assert.equal(a.state.children.length, 1, 'the creation\'s one set');
  assert.equal(h.org.requests.filter((r) => r.method === 'GET' && r.path.toLowerCase().startsWith(`/customapis(${PARENT})`)).length, 1, 'one proof of the parent');
  assert.equal(a.state.pushes.length, 1, 'one push, the covering edit\'s');
  assert.deepEqual({ ...a.state.pushes[0], parent: undefined }, { kind: EDIT.kind, id: PARENT, parent: undefined });
  assert.equal(a.state.pushes[0].parent, a.state.children[0], 'beneath the set\'s child');
  assert.ok(covered.result && covered.result.code !== TERMINAL_CODES.REFUSED, `the child was opened and the SDK answered the push (${covered.result && covered.result.code})`);
  sentNothing(notReady, 'a live set child of a lease that is not ready');

  // The same covering edit once its set has ended, refused unsent before the lease's push is asked: entered while the set was live
  // (its row already proved, so it covers the creation at once) and pushed after; or entered after, its row read outliving the set.
  for (const [what, proved] of [['pushed once its set has ended', true], ['entered once its set has ended', false]]) {
    const hb = await configHarness({ intercept: parentRead });
    const nb = withContext(hb);
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    let late;
    const b = await assembled({ managed: true, optIn: true, h: hb, pc: nb.protectedConfiguration, ctx: nb.ctx, wrap: (desc) => [asChild(desc), async () => {
      if (proved) await b.state.members.readRow(EDIT.kind, EDIT.id);
      late = b.input.edits.run(EDIT, async (w, g) => { await held; return failure(w.push(g)); });
    }] });
    await failure(b.pass());
    release();
    // Refused at the writer's push (the edit answers that refusal) or, entered after the set ended, at the edit itself.
    sentNothing(await late.then((out) => out.result, (error) => error), `a covering edit ${what}`);
    assert.equal(b.state.pushes.length, 0, `${what}: the lease's push was never asked`);
  }

  // Plain: outside any set, each edit's push beneath a new parent token of its own lease. The lease did not opt in (an opted-in one
  // edits an uncovered Custom API exactly), so it is an ordinary edit of an existing row.
  const c = await assembled({ managed: true, h, pc: next.protectedConfiguration, ctx: next.ctx });
  c.state.args = a.state.args;
  const tokens = [];
  for (let i = 0; i < 2; i += 1) {
    const plain = await c.input.edits.run(EDIT, async (w, g) => { assert.equal(g, undefined); return failure(w.push(undefined)); });
    assert.ok(plain.result && plain.result.code !== TERMINAL_CODES.REFUSED, 'the token was opened and the SDK answered the push');
    const { parent } = c.state.pushes.at(-1);
    assert.ok(isLeaseParent(parent, c.ready), 'a parent token of this lease');
    assert.notEqual(parent, c.view);
    tokens.push(parent);
  }
  assert.equal(c.state.pushes.length, 2);
  assert.notEqual(tokens[0], tokens[1], 'a new token for each push');
});
