'use strict'; // @test area=engine-core layer=root kind=behaviour
// The membership callback's late sends (engine/gates/epoch-grants.js, engine/build/apply-lease-ports.js `membership`), through
// the physical port: after the attempt is `saved`, the strict exact-epoch hold refuses every write fenced by its window, except
// an unbatched AddSolutionComponent POST sent through the membership child the owner hands the feature's ensureMembership,
// while that callback runs, naming one of the attempt's own ids and its solution.
require('../helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const { createEpochGrants } = require('../../../../../../plugins/model-apps/engine/gates/epoch-grants.js');
const { createBuildDispatch } = require('../../../../../../plugins/model-apps/engine/gates/build-dispatch.js');
const L = require('../../../../../../plugins/model-apps/engine/context/scope-lineage.js');
const fs = require('node:fs');
const path = require('node:path');
const { grantLease, standInFeature, sent, settled, ENV, APP, MAIN, OTHER, SOL, H } = require('../helpers/epoch-grant-lease.js');
const { witness, reachable, TERMINAL } = require('../helpers/build-root-witness.js');
const { D_KIT } = require('../helpers/gate-pairs-dispatch.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { openManagedContext } = require('../../../../../../plugins/model-apps/scripts/host/managed-bindings.js');
const { runManagedFeature } = require('../../../../../../plugins/model-apps/scripts/host/managed-feature-contract.js');
const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');

const MEMBER = { componentId: MAIN, componentType: 60, solutionUniqueName: SOL };
const committed = (out) => !!(out && out.result && out.result.committed === true);
const phaseOf = (real) => real.snapshot().envelope.attempts.map((a) => a.phase);

test('the membership child sends its AddSolutionComponent once, in `saved`, and the attempt commits', async () => {
  await grantLease(async ({ runFeature, feature, real, seen }) => {
    const phases = [];
    const out = await settled(runFeature(feature({
      ensureMembership: async (arg, m) => {
        phases.push(...phaseOf(real));
        assert.deepEqual(Reflect.ownKeys(m), ['addSolutionComponent'], 'the child is exactly the one member');
        assert.equal(await settled(m.addSolutionComponent(MEMBER)), 204);
      },
    })));
    assert.equal(typeof out === 'string' ? out : 'ok', 'ok', String(out));
    assert.deepEqual(phases, ['saved']);
    assert.deepEqual(sent(seen), ['POST accounts', 'POST AddSolutionComponent']);
    assert.deepEqual(JSON.parse(seen[1].body), { ComponentId: MAIN, ComponentType: 60, SolutionUniqueName: SOL, AddRequiredComponents: false });
  });
});

test('nothing else leaves in `saved`: the own SDK, another component or solution, a $batch, or the child after its callback', async () => {
  const cases = {
    'the own SDK': async (arg, m, { view, url }) => view.dataverse.post(url('AddSolutionComponent'), { ComponentId: MAIN, ComponentType: 60, SolutionUniqueName: SOL }),
    'another component': async (arg, m) => m.addSolutionComponent({ ...MEMBER, componentId: OTHER }),
    'another solution': async (arg, m) => m.addSolutionComponent({ ...MEMBER, solutionUniqueName: 'fabrikam_solution' }),
  };
  for (const [name, send] of Object.entries(cases)) {
    await grantLease(async ({ runFeature, feature, view, url, seen }) => {
      let code = null;
      await settled(runFeature(feature({ ensureMembership: async (arg, m) => { code = await settled(send(arg, m, { view, url })); } })));
      assert.notEqual(code, 204, name);
      assert.deepEqual(sent(seen), ['POST accounts'], `${name}: ${code}`);
    });
  }
  // A $batch through the membership child's own client: the scope's lineage, but not an unbatched AddSolutionComponent.
  await grantLease(async ({ runFeature, feature, seen }) => {
    let code = null;
    await settled(runFeature(feature({ ensureMembership: async (arg, m) => { code = await settled(m.addSolutionComponent(MEMBER)); } })));
    assert.notEqual(code, 204);
    assert.deepEqual(sent(seen), ['POST accounts']);
  }, { path: '$batch' });
  // The child kept past its callback and used before the commit (still `saved`, the window still uncommitted): the grant ended
  // with the callback.
  await grantLease(async ({ runFeature, feature, seen }) => {
    let kept = null;
    let code = null;
    await settled(runFeature(feature({ ensureMembership: async (arg, m) => { kept = m; }, beforeCommit: async () => { code = await settled(kept.addSolutionComponent(MEMBER)); } })));
    assert.notEqual(code, 204);
    assert.notEqual(await settled(kept.addSolutionComponent(MEMBER)), 204, 'nor after the commit');
    assert.deepEqual(sent(seen), ['POST accounts']);
  });
});

test('after a failed commit or a thrown callback, the child kept from it sends nothing more', async () => {
  const disk = Object.assign(new Error('disk full'), { code: 'ENOSPC' });
  await grantLease(async ({ runFeature, feature, seen }) => {
    let kept = null;
    const out = await settled(runFeature(feature({ ensureMembership: async (arg, m) => { kept = m; } })));
    assert.notEqual(out, 'ok', 'the commit failed');
    assert.notEqual(await settled(kept.addSolutionComponent(MEMBER)), 204);
    assert.deepEqual(sent(seen), ['POST accounts']);
  }, { override: { commitGroup: () => { throw disk; } } });
  await grantLease(async ({ runFeature, feature, seen }) => {
    let kept = null;
    await settled(runFeature(feature({ ensureMembership: async (arg, m) => { kept = m; throw new Error('membership failed'); } })));
    assert.notEqual(await settled(kept.addSolutionComponent(MEMBER)), 204);
    assert.deepEqual(sent(seen), ['POST accounts']);
  });
});

// Another invocation of the same group on the same lease, and a write through the latched store itself: both reach the very
// handle the claiming invocation writes through, and neither is that invocation's. The membership POST after either is refused,
// and so is a second one: the first's own dispatch note (a later write of the claiming invocation) does not revive the grant. An
// unrelated attempt run whole on the same store writes between the claim and the send too; a refusal is what it gets.
test('a write for the attempt that is not the claiming invocation\'s own — another runFeature on the same lease, or the latched store directly — loses its membership: refused unsent', async () => {
  const note = (store, token) => store.noteSaved(token, { proof: { savedSha256: H('1') }, acknowledgedRoot: true });
  const cases = {
    'another runFeature on the same lease': async ({ runFeature, feature, store }) => {
      // Its recovery proves the attempt (writing its saved note through the store it holds) and stops before its commit.
      let proved = false;
      const b = await settled(runFeature(feature({ prove: async (arg) => { note(store, arg.token); proved = arg.recovering; throw Object.assign(new Error('stop'), { code: 'stopped-here' }); } })));
      assert.deepEqual([proved, b], [true, 'stopped-here']);
    },
    'the latched store directly': async ({ store, real }) => { note(store, real.snapshot().envelope.attempts[0].token); },
    'an unrelated attempt on the same store': async ({ runFeature, barrier }) => {
      const other = standInFeature({ barrier, apply: async () => ({ sent: true }), key: 'account/other', id: OTHER })();
      assert.equal(committed(await settled(runFeature(other))), true);
    },
  };
  for (const [name, gap] of Object.entries(cases)) {
    await grantLease(async (ctx) => {
      const codes = [];
      await settled(ctx.runFeature(ctx.feature({ ensureMembership: async (arg, m) => { await gap(ctx); codes.push(await settled(m.addSolutionComponent(MEMBER)), await settled(m.addSolutionComponent(MEMBER))); } })));
      assert.deepEqual(codes, ['gate-scope-refused', 'gate-scope-refused'], name);
      assert.deepEqual(sent(ctx.seen), ['POST accounts'], name);
    });
  }
});

// The matcher reads the request alone: a scope over this very window, an unbatched POST of AddSolutionComponent naming one of
// the scope's ids and a solution, and AddRequiredComponents exactly false — true would pull rows the attempt never made into the
// solution, so an absent or non-boolean value is not read as false.
test('the membership matcher grants only its window\'s own scope an AddSolutionComponent of its ids with AddRequiredComponents exactly false', () => {
  const owner = {};
  const win = (token) => ({ token, epoch: 1, fence: Object.freeze({ store: {}, token, epoch: 1 }) });
  const [w, v] = [win('attempt-1'), win('attempt-1')];
  const g = createEpochGrants({ owner, currentAttempt: () => 1, windows: new Set([w, v]) });
  const scope = (of) => {
    const t = L.takeHandle(g.methods.membershipGrant(g.own(of, Object.freeze({})), { ids: [MAIN], live: () => true }), owner, 1);
    return L.childLineage(L.rootLineage(owner), t.facet, t.value, 1);
  };
  const [mine, theirs] = [scope(w), scope(v)];
  const body = { ComponentId: MAIN, ComponentType: 60, SolutionUniqueName: SOL, AddRequiredComponents: false };
  const kind = ({ of = w, lineage = mine, path = 'AddSolutionComponent', ...extra } = {}) => {
    const o = { url: `${ENV}/api/data/v9.2/${path}`, body: JSON.stringify({ ...body, ...extra }) };
    return (g.fenceOf(of, { lineage, method: 'POST' }, o).grant || {}).kind || null;
  };
  assert.equal(kind(), 'membership');
  assert.equal(kind({ of: v, lineage: theirs }), 'membership', 'control: the other window through its own scope');
  for (const [name, value] of [['true', true], ['absent', undefined], ['the string "false"', 'false'], ['0', 0], ['null', null]]) {
    assert.equal(kind({ AddRequiredComponents: value }), null, `AddRequiredComponents ${name}`);
  }
  assert.equal(kind({ lineage: theirs }), null, 'a scope over another window of the same attempt');
  assert.equal(kind({ ComponentId: OTHER }), null, 'another component');
  assert.equal(kind({ SolutionUniqueName: '' }), null, 'no solution');
  assert.equal(kind({ path: '$batch' }), null, 'a $batch');
});

// The window's commit ends its membership grant. The lifecycle never commits inside the scope (its callback returns first), so
// this is the owner half used directly: the scope's lineage, the attempt, the window and the witness are all still live, and
// only the dispatch owner's own commit state refuses the add that follows.
test('an owner that commits its window inside the open membership scope ends the grant there: refused unsent', async () => {
  await grantLease(async ({ root, view, real, url, seen }) => {
    const K = Object.freeze({});
    const scope = { type: 'table', table: 'account' };
    const token = real.prepareAttempt({ family: 'form', key: 'account/main', baseGeneration: null, root: { kind: 'form', key: 'account/main', id: MAIN }, knownScopes: [scope], declarationSha256: H('e'), publication: { scope, state: 'owed' } });
    const expected = { proofVersion: 1, proofSchema: 'form-v1', rootId: MAIN, baseProofSha256: null, sentProjectionSha256: H('b'), preservationSha256: H('c'), baseObservation: null, children: [] };
    const { epoch } = real.markSending(token, expected, { observed: true, claim: 'first' }, K);
    const d = createBuildDispatch({ run: root.run, store: real, live: () => true });
    const handle = d.owner.window(token, epoch, Object.freeze({
      noteAttemptDispatch: (t, e) => real.noteAttemptDispatch(t, e, K),
      noteAttemptNotStarted: (t, e) => real.noteAttemptNotStarted(t, e, K),
      holdEpoch: (t, e, h, ...grant) => real.holdEpoch(t, e, h, ...(grant.length ? [grant[0], K] : [])),
    }));
    handle.close();
    real.noteSaved(token, { proof: { savedSha256: H('1') }, acknowledgedRoot: true }, K);
    const codes = [];
    await view.withScope(d.membershipGrant(handle, { ids: [MAIN] }), async (child) => {
      const add = () => settled(child.dataverse.post(url('AddSolutionComponent'), { ComponentId: MAIN, ComponentType: 60, SolutionUniqueName: SOL, AddRequiredComponents: false }));
      codes.push(await add());
      await d.owner.commit(handle, async () => { codes.push(await add()); });
      codes.push(await add());
    });
    assert.equal(codes[0], 204, 'control: the scope\'s add before the commit');
    assert.deepEqual(codes.slice(1).map((c) => c === 204), [false, false], `while and after the commit runs: ${codes}`);
    assert.deepEqual(sent(seen), ['POST AddSolutionComponent']);
  });
});

// The owner hands the feature one member of the scope's provision SDK, never the SDK: not its client, not another of its methods.
test('the membership child is exactly {addSolutionComponent}: nothing else of the provision SDK is reachable from it', async () => {
  let made = null;
  let walked = null;
  await grantLease(async ({ runFeature, feature, seen }) => {
    await settled(runFeature(feature({ ensureMembership: async (arg, m) => { walked = reachable(m); assert.equal(await settled(m.addSolutionComponent(MEMBER)), 204); } })));
    assert.deepEqual(sent(seen), ['POST accounts', 'POST AddSolutionComponent']);
  }, {
    provision: (child, standIn) => {
      const sdk = { ...standIn(child), publishXml: () => child.dataverse.post('PublishXml', {}), dataverse: child.dataverse };
      made = { sdk, child };
      return sdk;
    },
  });
  assert.ok(made && walked);
  for (const [name, v] of Object.entries({ sdk: made.sdk, own: made.sdk.addSolutionComponent, other: made.sdk.publishXml, child: made.child, client: made.child.dataverse })) {
    assert.equal(walked.has(v), false, `${name} is not reachable from the child`);
  }
});

test('a membership scope whose provision SDK has no addSolutionComponent refuses before the callback: membership-port-incomplete, nothing sent', async () => {
  for (const [name, provision] of Object.entries({ 'no SDK': () => null, 'no member': () => ({ publishXml: () => null }), 'not a function': () => ({ addSolutionComponent: 'add' }) })) {
    await grantLease(async ({ runFeature, feature, seen }) => {
      let ran = false;
      const out = await settled(runFeature(feature({ ensureMembership: async () => { ran = true; } })));
      assert.deepEqual([ran, out], [false, 'membership-port-incomplete'], name);
      assert.deepEqual(sent(seen), ['POST accounts'], name);
    }, { provision });
  }
});

// Another writer rewrites the store file between the membership request's dispatch note and its hand-off (two leases, so another
// process can): the attempt is still `saved`, in its epoch, at the very revision the claiming invocation's witness holds, but it
// now says it is based on a generation its group does not have — its group is quarantined, and a quarantined group is granted
// nothing. The control rewrites the same content, to show the rewrite alone keeps the grant.
test('a group the store file quarantines between the dispatch note and the hand-off is refused its membership: nothing sent', async () => {
  const cases = { 'the same content': () => {}, quarantined: (a) => { a.baseGeneration = '33333333-3333-4333-8333-333333333333'; } };
  for (const [name, edit] of Object.entries(cases)) {
    const at = { real: null, dir: null, membership: false };
    const rewrite = () => {
      const file = fs.readdirSync(at.dir, { recursive: true }).map((f) => path.join(at.dir, f)).find((f) => fs.statSync(f).isFile() && /"attempts"/.test(fs.readFileSync(f, 'utf8')));
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      edit(data.attempts[0]);
      fs.writeFileSync(file, JSON.stringify(data, null, 2));
    };
    const noteAttemptDispatch = (...a) => { const r = at.real.noteAttemptDispatch(...a); if (at.membership) rewrite(); return r; };
    await grantLease(async ({ runFeature, feature, real, dir, seen }) => {
      Object.assign(at, { real, dir });
      let code = null;
      await settled(runFeature(feature({ ensureMembership: async (arg, m) => { at.membership = true; code = await settled(m.addSolutionComponent(MEMBER)); } })));
      assert.equal(code === 204, name === 'the same content', `${name}: ${code}`);
      assert.deepEqual(sent(seen), name === 'the same content' ? ['POST accounts', 'POST AddSolutionComponent'] : ['POST accounts'], name);
    }, { override: { noteAttemptDispatch } });
  }
});
// The build root over the loopback witness, with the production lease composition (scripts/host/build-root-leases.js) and the real
// runManagedFeature: `features(barrier)` are run one after another through the lifecycle's bound runner of one base, in one attempt.
async function onRoot(features) {
  const w = await witness({ writeRootExtra: { dispatch: D_KIT }, terminal: Object.freeze({ ...TERMINAL, runManagedFeature }) });
  const outs = [];
  let store = null;
  let ended = null;
  try {
    const barrier = createPublicationBarrier();
    store = openManagedContext({ workspaceDir: makeTempDir('epoch-grant-sdk-'), environment: ENV, appUniqueName: APP, solutionUniqueName: SOL, barrier }).store;
    w.built.latchBindingGroups({ store });
    await w.built.withAttempt('attempt', async () => {
      const run = w.counts.sealed.at(-1).ref.bound.runners('provision');
      for (const feature of features(barrier)) outs.push(await settled(run(feature)));
    });
  } finally {
    ended = await w.built.settle({ r: { ok: true }, thrown: null });
    await w.server.close();
  }
  return { outs, seen: w.server.seen, store, ended };
}

// The production composition: the root lease's own provisionOf over the membership scope, and the vendored SDK's
// addSolutionComponent, through the lifecycle's bound runner. What reaches the server is exactly the request the membership
// matcher admits: an unbatched POST of AddSolutionComponent, no If-Match, the attempt's id, AddRequiredComponents false.
test('the production provision SDK\'s own addSolutionComponent leaves through the grant, as the matcher admits it', async () => {
  const added = [];
  const { outs, seen } = await onRoot((barrier) => [standInFeature({ barrier, apply: async () => ({ sent: true }) })({
    ensureMembership: async (arg, m) => { added.push(Reflect.ownKeys(m), await settled(m.addSolutionComponent(MEMBER))); },
  })]);
  assert.deepEqual(added, [['addSolutionComponent'], undefined], 'the SDK add resolves, answering nothing');
  assert.equal(committed(outs[0]), true, JSON.stringify(outs));
  assert.equal(seen.length, 1);
  const [request] = seen;
  assert.deepEqual([request.method, request.path], ['POST', '/api/data/v9.0/AddSolutionComponent']);
  assert.deepEqual(JSON.parse(request.body.toString('utf8')), { ComponentId: MAIN, ComponentType: 60, SolutionUniqueName: SOL, AddRequiredComponents: false });
  assert.deepEqual(Object.keys(request.headers).sort(), ['accept', 'authorization', 'connection', 'content-length', 'content-type', 'host', 'odata-maxversion', 'odata-version']);
  assert.equal(request.headers['content-type'], 'application/json; charset=utf-8');
});

// Two attempts on one base, one after the other through the bound runner: each invocation claims its own attempt with its own key,
// so the first's witness does not stand in the second's way, and both memberships leave and both commit.
test('a build of two attempts on one base, one after the other, sends both memberships and completes', async () => {
  const roots = [['account/main', MAIN], ['account/other', OTHER]];
  const { outs, seen, store, ended } = await onRoot((barrier) => roots.map(([key, id]) => standInFeature({ barrier, apply: async () => ({ sent: true }), key, id })({
    ensureMembership: async (arg, m) => { await m.addSolutionComponent({ ...MEMBER, componentId: id }); },
  })));
  assert.deepEqual(outs.map(committed), [true, true], JSON.stringify(outs));
  assert.deepEqual(seen.map((r) => JSON.parse(r.body.toString('utf8')).ComponentId), [MAIN, OTHER]);
  assert.deepEqual(store.snapshot().envelope.groups.map((g) => g.key).sort(), ['account/main', 'account/other']);
  assert.deepEqual(store.snapshot().envelope.attempts, []);
  assert.deepEqual([ended.status, ended.error], ['ok', null]);
});