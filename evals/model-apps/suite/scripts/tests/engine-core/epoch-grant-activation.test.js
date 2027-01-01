'use strict'; // @test area=engine-core layer=root kind=behaviour
// The workflow activation's late send (engine/gates/epoch-grants.js, engine/gates/build-dispatch.js `window`), through the
// physical port: once the attempt is `state-pending`, the strict exact-epoch hold refuses every write fenced by its window,
// except its own `state` effect, still dispatching, sent through the lease's workflow port as a PATCH of its own row with
// If-Match equal to the version it recorded, while the window its owner opened (and armed) is open.
require('../helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const { createLeaseWorkflow } = require('../../../../../../plugins/model-apps/engine/build/apply-lease-ports.js');
const { openManagedBindings } = require('../../../../../../plugins/model-apps/scripts/host/managed-bindings.js');
const { createEpochGrants } = require('../../../../../../plugins/model-apps/engine/gates/epoch-grants.js');
const L = require('../../../../../../plugins/model-apps/engine/context/scope-lineage.js');
const { TERMINAL_CODES } = require('../../../../../../plugins/model-apps/engine/gates/build-ports.js');
const { grantLease, standInFeature, sent, settled, ENV, APP, MAIN, OTHER, SOL, H } = require('../helpers/epoch-grant-lease.js');

const VERSION = 'W/"7"';
const ACTIVE = Object.freeze({ statecode: 1, statuscode: 2 });
const ROW = (id) => `PATCH workflows(${id})`;
const KEY = 'account/hide';
// A business rule's attempt (only a workflow family's attempt records workflow effects): its own row, no publication.
const RULE = Object.freeze({
  family: 'rule', key: KEY, knownScopes: [],
  plan: async () => ({ root: { kind: 'business-rule', key: KEY, id: MAIN }, expected: { proofVersion: 1, proofSchema: 'business-rule/declared-1', rootId: MAIN, baseProofSha256: null, sentProjectionSha256: H('b'), preservationSha256: H('c'), baseObservation: null, children: [] }, declarationSha256: H('e') }),
});

// The lease's workflow port as root leases compose it (build-root-leases.js), its provision SDK a stand-in over the scope's own
// client, so the child's PATCH is the scope's request.
const portOf = (ctx) => createLeaseWorkflow({ run: ctx.root.run, view: ctx.view, ready: () => true, provisionOf: (child) => ({ dataverse: { httpClient: child.dataverse } }), bindLatched: () => false });
const patch = (ctx, rec, { row = MAIN, etag = VERSION } = {}) => portOf(ctx).runEffect(rec, (child) => child.raw.patchIfMatch(ctx.url(`workflows(${row})`), ACTIVE, etag));
// The same PATCH through an apply's keyed effect entrance; a refusal thrown at the call is settled as a rejection is.
const keyedPatch = (ctx) => (rec, keyed) => settled(Promise.resolve().then(() => keyed.effect(rec, (child) => child.raw.patchIfMatch(ctx.url(`workflows(${MAIN})`), ACTIVE, VERSION))));
const REFUSED = TERMINAL_CODES.REFUSED;
const PENDING = Object.freeze({ proof: null, acknowledgedRoot: true, phase: 'state-pending' });
// The attempt's own `state` effect, recorded as a workflow family records it before it sends (through `via`, the store it writes).
function record(real, token, o = {}, via = real) {
  const a = real.snapshot().envelope.attempts.find((x) => x.token === token);
  return via.recordWorkflowEffect({ attemptToken: token, baseGeneration: a.baseGeneration, family: 'rule', key: KEY, rowId: MAIN, effect: 'state', request: { method: 'PATCH', shape: 'workflow-patch' }, desiredState: 'Active', expectedVersion: VERSION, ...o });
}

// A stand-in apply, as a workflow family's: its own POST while `sending` (unless `post` is false), then its `state` effect recorded and the attempt moved to
// `state-pending` (noteSaved, after `before(token)`), then the send — inside `apply`, or (`inProve`) from prove, after the window closed. `keyed`: the
// note, the record and the send go through the apply's keyed facet (`keyed.store`, `keyed.effect`), else through the family's own store handle and the
// lease's workflow port. `out.keyed` is the facet the apply was given.
async function activate(ctx, { effect, before, send, inProve = false, post = true, keyed: viaKeyed = false, feature = {} } = {}) {
  const out = { code: null, phases: [] };
  const sender = send || (viaKeyed ? keyedPatch(ctx) : (rec) => patch(ctx, rec));
  const go = async () => { out.phases.push(...ctx.real.snapshot().envelope.attempts.filter((a) => a.token === out.rec.attemptToken).map((a) => a.phase)); out.code = await settled(sender(out.rec, out.keyed)); };
  const base = ctx.feature();
  out.result = await settled(ctx.runFeature(ctx.feature({
    ...RULE,
    apply: async ({ token }, keyed) => {
      out.keyed = keyed;
      const via = viaKeyed ? keyed.store : ctx.real;
      if (post) await ctx.view.dataverse.post(ctx.url('accounts'), { name: 'a' });
      out.rec = record(ctx.real, token, effect, via);
      if (before) await before(token, out);
      via.noteSaved(token, { ...PENDING });
      if (!inProve) await go();
      return { sent: true };
    },
    prove: async (arg) => { if (inProve) await go(); return base.prove(arg); },
    ...feature,
  })));
  return out;
}

// A family whose `state-pending` note and effect writes go through its own store handle instead of the apply's keyed facet
// breaks the claiming invocation's continuity: its activation fails closed, refused unsent. The declared rule and process-flow
// settlements write through the facet, and their activation leaves (workflow-engine-build.test.js).
test('the state effect of an attempt noted `state-pending` through the family\'s own store handle is refused unsent', async () => {
  await grantLease(async (ctx) => {
    const out = await activate(ctx);
    assert.deepEqual(out.phases, ['state-pending']);
    assert.notEqual(out.code, 204, String(out.code));
    assert.deepEqual(sent(ctx.seen), ['POST accounts']);
  });
});

// The keyed facet a lease's apply is given for its own claimed window: the note, the record and the send carry the claiming
// invocation's key, so the activation the family-handle route above refuses is granted.
test('through the apply\'s keyed facet, its own state effect PATCHes its row once, in `state-pending`, with the version it recorded', async () => {
  await grantLease(async (ctx) => {
    const out = await activate(ctx, { keyed: true });
    assert.deepEqual(Reflect.ownKeys(out.keyed), ['store', 'effect']);
    assert.deepEqual(Reflect.ownKeys(out.keyed.store), ['readGroup', 'noteSaved', 'recordWorkflowEffect', 'recordFulfilledEffect', 'confirmEffect', 'noteEffectOutcome']);
    assert.ok(Object.isFrozen(out.keyed) && Object.isFrozen(out.keyed.store));
    assert.deepEqual(out.phases, ['state-pending']);
    assert.equal(out.code, 204, String(out.code));
    assert.deepEqual(sent(ctx.seen), ['POST accounts', ROW(MAIN)]);
    assert.equal(ctx.seen[1].ifMatch, VERSION);
    assert.deepEqual(JSON.parse(ctx.seen[1].body), ACTIVE);
    const effect = ctx.real.snapshot().envelope.workflowEffects.find((e) => e.token === out.rec.token);
    assert.equal(effect && effect.state, 'dispatching', 'the gate marked it through the facet\'s ingress');
  });
});

test('the keyed store takes only its own group, its acknowledged create noted `state-pending` and its own attempt\'s effects; its refusals write nothing', async () => {
  await grantLease(async (ctx) => {
    const codes = {};
    const out = await activate(ctx, { keyed: true, before: async (token, o) => {
      const k = o.keyed.store;
      const run = (name, fn) => { try { fn(); codes[name] = 'ok'; } catch (e) { codes[name] = e.code; } };
      run('its own group', () => k.readGroup('rule', KEY));
      run('another group', () => k.readGroup('rule', 'account/other'));
      run('another family', () => k.readGroup('form', KEY));
      run('a saved note', () => k.noteSaved(token, { ...PENDING, phase: 'saved' }));
      run('a note with a proof', () => k.noteSaved(token, { ...PENDING, proof: { savedSha256: H('1') } }));
      run('a note naming an epoch', () => k.noteSaved(token, { ...PENDING, epoch: 9 }));
      run('another attempt\'s note', () => k.noteSaved('another-token', { ...PENDING }));
      run('another attempt\'s effect', () => k.recordWorkflowEffect({ ...o.rec, attemptToken: 'another-token' }));
      run('another group\'s effect', () => k.recordFulfilledEffect({ ...o.rec, key: 'account/other' }, { observedState: 'Active', observedVersion: VERSION }));
      run('an unconfirmed note', () => k.noteEffectOutcome(o.rec.token, 'unconfirmed'));
      run('a no-start note of an effect it does not hold', () => k.noteEffectOutcome('no-such-effect', 'definite-no-start'));
      run('an effect it does not hold', () => k.confirmEffect('no-such-effect', { observedState: 'Active' }));
    } });
    const refusals = Object.fromEntries(Object.keys(codes).filter((k) => k !== 'its own group').map((k) => [k, REFUSED]));
    assert.deepEqual(codes, { 'its own group': 'ok', ...refusals });
    assert.equal(out.code, 204, 'no refusal wrote: the continuity held');
  });
});

test('a keyed facet kept past its apply (into its prove or after its commit), or used after its lease retired, refuses every member before it reads an argument; nothing leaves', async () => {
  const trap = new Proxy({}, { get() { throw new Error('an argument was read'); }, ownKeys() { throw new Error('an argument was read'); } });
  await grantLease(async (ctx) => {
    const out = await activate(ctx, { keyed: true });
    assert.equal(out.code, 204);
    const k = out.keyed;
    for (const [name, fn] of Object.entries({
      readGroup: () => k.store.readGroup(trap, trap), noteSaved: () => k.store.noteSaved(trap, trap), recordWorkflowEffect: () => k.store.recordWorkflowEffect(trap),
      recordFulfilledEffect: () => k.store.recordFulfilledEffect(trap, trap), confirmEffect: () => k.store.confirmEffect(trap, trap),
      noteEffectOutcome: () => k.store.noteEffectOutcome(trap, trap), effect: () => k.effect(trap, trap),
    })) assert.throws(fn, { code: REFUSED }, name);
    assert.deepEqual(sent(ctx.seen), ['POST accounts', ROW(MAIN)]);
  });
  await grantLease(async (ctx) => {
    const out = await activate(ctx, { keyed: true, send: (rec, keyed) => { ctx.lc.retire(); return keyedPatch(ctx)(rec, keyed); } });
    assert.equal(out.code, REFUSED);
    assert.deepEqual(sent(ctx.seen), ['POST accounts']);
  });
  // Kept into `prove`: its window has closed, its commit not yet begun.
  await grantLease(async (ctx) => {
    const out = await activate(ctx, { keyed: true, inProve: true });
    assert.equal(out.code, REFUSED);
    assert.deepEqual(sent(ctx.seen), ['POST accounts']);
  });
});

// The gate's dispatch-qualified note goes through the facet's ingress too: a 412 to the first PATCH (the version did not match, so
// nothing was applied) is noted under the claim, and the same effect sent again leaves.
test('a 412 to its own send is noted through the facet: the same effect, sent again under the claim, leaves', async () => {
  let patches = 0;
  await grantLease(async (ctx) => {
    const out = await activate(ctx, { keyed: true, send: async (rec, keyed) => [await keyedPatch(ctx)(rec, keyed), await keyedPatch(ctx)(rec, keyed)] });
    assert.notEqual(out.code[0], 204, String(out.code));
    assert.equal(out.code[1], 204, String(out.code));
    assert.deepEqual(sent(ctx.seen), ['POST accounts', ROW(MAIN), ROW(MAIN)]);
  }, { answer: (req) => (req.method === 'PATCH' && patches++ === 0 ? 412 : 204) });
});

// Entered while the apply ran and not awaited, its work sends only after the apply settled: the gate's mark through the
// facet's ingress is refused, so the record is not marked dispatching for a write that never left.
test('an effect its apply did not wait for is not marked once the apply settled: refused, its record still unsent', async () => {
  await grantLease(async (ctx) => {
    let late = null;
    const slow = async (child) => { await new Promise((resolve) => { setTimeout(resolve, 20); }); return child.raw.patchIfMatch(ctx.url(`workflows(${MAIN})`), ACTIVE, VERSION); };
    await activate(ctx, { keyed: true, send: async (rec, keyed) => { late = settled(keyed.effect(rec, slow)); } });
    assert.notEqual(await late, 204);
    assert.equal(ctx.real.snapshot().envelope.workflowEffects[0].state, 'definitely-unsent');
    assert.deepEqual(sent(ctx.seen), ['POST accounts']);
  }, { ends: 'failed' }); // the refused mark is the run's failure
});

// The record handed to `keyed.effect` is read once: one whose token reads as its own effect's first and another attempt's
// after cannot have the gate mark that other attempt's effect under this claim.
test('a record whose token changes between reads is sent as first read: another attempt\'s effect is never marked under the claim', async () => {
  await grantLease(async (ctx) => {
    let other = null;
    await activate(ctx, { keyed: true, before: async () => {
      const token = ctx.real.prepareAttempt({ family: 'rule', key: 'account/other', baseGeneration: null, root: { kind: 'business-rule', key: 'account/other', id: OTHER }, knownScopes: [], declarationSha256: H('e') });
      other = ctx.real.recordWorkflowEffect({ attemptToken: token, baseGeneration: null, family: 'rule', key: 'account/other', rowId: OTHER, effect: 'state', request: { method: 'PATCH', shape: 'workflow-patch' }, desiredState: 'Active', expectedVersion: VERSION });
    }, send: (rec, keyed) => {
      let reads = 0;
      const shifty = Object.defineProperty({ ...other }, 'token', { enumerable: true, get: () => (reads++ === 0 ? rec.token : other.token) });
      return settled(Promise.resolve().then(() => keyed.effect(shifty, (child) => child.raw.patchIfMatch(ctx.url(`workflows(${OTHER})`), ACTIVE, VERSION))));
    } });
    assert.equal(ctx.real.snapshot().envelope.workflowEffects.find((e) => e.token === other.token).state, 'definitely-unsent');
    assert.deepEqual(sent(ctx.seen), ['POST accounts']);
  });
});

// Continuity of the activation's claim: a write for the attempt that is not the claiming invocation's own reaches
// the very handle it writes through. Its PATCH is refused, a second one too, and a later keyed note of its own (or another
// keyed send) does not revive it. An ordinary replay of its record through the lease's workflow port borrows no key either.
test('a write for the attempt that is not the claiming invocation\'s own loses its activation, twice; its later keyed notes do not revive it', async () => {
  const cases = {
    'another runFeature on the same lease': async (ctx) => {
      const b = await settled(ctx.runFeature(ctx.feature({ ...RULE, prove: async (arg) => { ctx.store.noteSaved(arg.token, { ...PENDING }); throw Object.assign(new Error('stop'), { code: 'stopped-here' }); } })));
      return b;
    },
    'the latched store directly': async (ctx, rec) => { ctx.store.noteSaved(rec.attemptToken, { ...PENDING }); return 'written'; },
    'an ordinary replay of its record through the workflow port': async (ctx, rec) => settled(patch(ctx, rec)),
  };
  for (const [name, gap] of Object.entries(cases)) {
    await grantLease(async (ctx) => {
      const codes = [];
      let gapped = null;
      await activate(ctx, { keyed: true, send: async (rec, keyed) => {
        gapped = await gap(ctx, rec);
        // Each refused send leaves the effect unconfirmed; the apply's own keyed note makes it unsent again (as a proving read
        // would), so the second send is refused by the hold itself, not by the record's state.
        for (let i = 0; i < 2; i += 1) {
          if (i > 0 || name.startsWith('an ordinary replay')) keyed.store.noteEffectOutcome(rec.token, 'definite-no-start');
          keyed.store.noteSaved(rec.attemptToken, { ...PENDING });
          codes.push(await keyedPatch(ctx)(rec, keyed));
        }
      } });
      assert.deepEqual(codes, ['gate-scope-refused', 'gate-scope-refused'], `${name} after ${JSON.stringify(gapped)}`);
      assert.deepEqual(sent(ctx.seen), ['POST accounts'], name);
    }, { ends: 'failed' }); // its mark is refused under the store's lease, with nothing written: the run's failure
  }
});

test('another invocation\'s effect, or the facet of an apply that settled, sends nothing in a later apply', async () => {
  await grantLease(async (ctx) => {
    const a = await activate(ctx, { keyed: true });
    assert.equal(a.code, 204);
    const codes = {};
    // A business rule's attempt of its own (another group), so its apply is handed a keyed facet of its own.
    const plan = await RULE.plan();
    const later = standInFeature({ barrier: ctx.barrier, key: 'account/other', id: OTHER, apply: async (arg, keyed) => {
      codes.foreign = await keyedPatch(ctx)(a.rec, keyed);
      codes.kept = await keyedPatch(ctx)(a.rec, a.keyed);
      return { sent: true };
    } })({ ...RULE, key: 'account/other', plan: async () => ({ ...plan, root: { ...plan.root, key: 'account/other', id: OTHER }, expected: { ...plan.expected, rootId: OTHER } }) });
    await settled(ctx.runFeature(later));
    assert.deepEqual(codes, { foreign: REFUSED, kept: REFUSED });
    assert.deepEqual(sent(ctx.seen), ['POST accounts', ROW(MAIN)]);
  });
});

test('nothing else leaves in `state-pending`: a create effect, another row, no or another version, after the window closed', async () => {
  const cases = {
    'a create effect': { effect: { effect: 'create', request: { method: 'POST', shape: 'rule-create' }, desiredSha256: H('d'), desiredState: null, expectedVersion: null } },
    'another row': { send: (ctx) => (rec) => patch(ctx, rec, { row: OTHER }) },
    'no If-Match': { send: (ctx) => (rec) => portOf(ctx).runEffect(rec, (child) => ctx.view.dataverse.patch(ctx.url(`workflows(${MAIN})`), ACTIVE)) },
    'another version': { send: (ctx) => (rec) => patch(ctx, rec, { etag: 'W/"8"' }) },
    'after the window closed': { inProve: true },
  };
  for (const [name, c] of Object.entries(cases)) {
    await grantLease(async (ctx) => {
      const out = await activate(ctx, { ...c, send: c.send ? c.send(ctx) : undefined });
      assert.deepEqual(out.phases, ['state-pending'], name);
      assert.notEqual(out.code, 204, name);
      assert.deepEqual(sent(ctx.seen), ['POST accounts'], name);
    });
  }
});

test('another run\'s claim of the attempt, or another run\'s write without one, loses the activation: refused unsent', async () => {
  const other = (dir) => openManagedBindings({ workspaceDir: dir, environment: ENV, appUniqueName: APP, solutionUniqueName: SOL, deps: { lease: { attempts: 1, sleep() {} } } });
  const cases = {
    'claimed since': (ctx) => async (token) => { other(ctx.dir).markSending(token, ctx.real.snapshot().envelope.attempts[0].expected, { observed: true, claim: 'continue' }); },
    'written since': (ctx) => async () => {
      const scope = { type: 'table', table: 'contact' };
      other(ctx.dir).prepareAttempt({ family: 'form', key: 'contact/main', baseGeneration: null, root: { kind: 'form', key: 'contact/main', id: OTHER }, knownScopes: [scope], declarationSha256: H('e'), publication: { scope, state: 'owed' } });
    },
  };
  for (const [name, before] of Object.entries(cases)) {
    await grantLease(async (ctx) => {
      // No POST first: another run may claim an attempt only while it still proves nothing it sent was carried out.
      const out = await activate(ctx, { before: before(ctx), post: false });
      assert.deepEqual(out.phases, ['state-pending'], name);
      assert.notEqual(out.code, 204, name);
      assert.deepEqual(sent(ctx.seen), [], name);
    }, { ends: name === 'claimed since' ? 'failed' : 'ok' }); // the epoch hold's refusal is the run's failure
  }
});

test('a window its owner did not open is never armed: the run\'s own window over the same attempt grants no activation', async () => {
  await grantLease(async (ctx) => {
    const token = ctx.real.prepareAttempt({ family: 'rule', key: KEY, baseGeneration: null, root: { kind: 'business-rule', key: KEY, id: MAIN }, knownScopes: [], declarationSha256: H('e') });
    const { epoch } = ctx.real.markSending(token, (await RULE.plan()).expected, { observed: true, claim: 'first' });
    const win = ctx.root.run.openAttemptWindow(ctx.real, token, epoch);
    const rec = record(ctx.real, token);
    ctx.real.noteSaved(token, { proof: null, acknowledgedRoot: true, phase: 'state-pending' });
    assert.notEqual(await settled(patch(ctx, rec)), 204);
    win.close();
    assert.deepEqual(sent(ctx.seen), []);
  });
});
test('the matcher grants only an armed, unended window\'s own state effect whose record is still dispatching under its mark', () => {
  const w = { token: 'attempt-1', epoch: 1, fence: Object.freeze({ store: {}, token: 'attempt-1', epoch: 1 }) };
  const windows = new Set([w]);
  const g = createEpochGrants({ owner: {}, currentAttempt: () => 1, windows });
  const handle = g.own(w, Object.freeze({}));
  const now = { state: 'dispatching', dispatchToken: 'd1' };
  const admission = { lineage: L.rootLineage({}), method: 'PATCH', conn: { gate: { effectRecord: () => now } },
    own: { token: 'e1', dispatchToken: 'd1', effect: { effect: 'state', attemptToken: 'attempt-1', rowId: MAIN, expectedVersion: VERSION } } };
  const o = { url: `https://contoso.crm.dynamics.com/api/data/v9.2/workflows(${MAIN})`, headers: { 'If-Match': VERSION } };
  const kind = () => (g.fenceOf(w, admission, o).grant || {}).kind || null;
  assert.equal(kind(), null, 'not armed');
  const revoke = g.methods.armActivation(handle);
  assert.equal(kind(), 'activation');
  now.state = 'unconfirmed';
  assert.equal(kind(), null, 'a record no longer dispatching');
  Object.assign(now, { state: 'dispatching', dispatchToken: 'd2' });
  assert.equal(kind(), null, 'a record holding another dispatch');
  now.dispatchToken = 'd1';
  assert.equal(kind(), 'activation');
  for (const headers of [{ 'If-Match': 'W/"8"' }, {}, { 'If-Match': '*' }]) {
    const was = o.headers;
    o.headers = headers;
    assert.equal(kind(), null, `If-Match ${JSON.stringify(headers)}`);
    o.headers = was;
  }
  assert.equal(kind(), 'activation', 'control: its own version again');
  for (const [field, value] of [['effect', 'create'], ['attemptToken', 'attempt-2'], ['rowId', OTHER], ['expectedVersion', null]]) {
    const was = admission.own.effect;
    admission.own = { ...admission.own, effect: { ...was, [field]: value } };
    assert.equal(kind(), null, `the effect's ${field} is ${value}`);
    admission.own = { ...admission.own, effect: was };
  }
  assert.equal(g.fenceOf({ ...w, epoch: null }, admission, o), w.fence, 'no epoch: the plain fence');
  revoke();
  assert.equal(kind(), null, 'revoked');
});
